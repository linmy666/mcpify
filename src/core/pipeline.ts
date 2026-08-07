/**
 搜索管线核心。这是整个服务最值钱的部分：
 - quick 模式：SearXNG 召回 → embedding 相似度过滤(>0.5) → 两两去重(>0.75) → 按相似度排序
 - deep 模式：SearXNG 召回 → LLM 选 2-3 个最佳 → 逐个抓正文 → 分块 → LLM 抽取事实

 相比上游实现，这里完全移除了 SessionManager / researchBlock 的 UI 副作用，
 管线是纯函数：输入 query + 配置，输出干净的 Chunk[]，调用方直接序列化即可。
 */
import z from 'zod';
import BaseLLM from '../models/base/llm';
import BaseEmbedding from '../models/base/embedding';
import { searchSearxng, SearxngSearchOptions, SearxngRawResult } from './searxng';
import { searchWithFallback } from './fallback';
import Scraper from './scraper';
import { computeSimilarity } from '../utils/similarity';
import { splitText } from '../utils/chunker';
import { dedupIndices } from '../utils/dedup';
import { searxngLanguage } from '../utils/lang';
import { truncateContent } from '../utils/truncate';
import { createLogger } from '../utils/logger';
import { searchLocalIndex } from '../indexer/manager';
import { loadConfig } from '../config';
import { Chunk } from '../types';
import { PICKER_PROMPT, getExtractorPrompt } from '../prompts/researcher';

const logger = createLogger('pipeline');

/**
 先查本地自建索引。命中数 ≥ indexMinHits 就直接返回（跳过 SearXNG），
 否则返回 null，调用方继续走 SearXNG fallback 链。
 返回的是 SearxngRawResult 形状，和 SearXNG 结果无缝合并。
 */
function tryLocalIndex(q: string): { results: SearxngRawResult[]; suggestions: string[] } | null {
  const cfg = loadConfig();
  const hits = searchLocalIndex(q, cfg.indexTopK);
  if (hits.length >= cfg.indexMinHits) {
    logger.info(`本地索引命中 ${hits.length} 条，跳过 SearXNG`, { query: q });
    return {
      results: hits.map((h) => ({
        title: h.title,
        url: h.url,
        content: h.content,
      })),
      suggestions: [],
    };
  }
  return null;
}

export interface ExecuteSearchParams {
  queries: string[];
  mode: 'quick' | 'deep';
  searchConfig?: SearxngSearchOptions;
  llm: BaseLLM<any>;
  embedding: BaseEmbedding<any>;
  /** 已经抓取过的 URL（跨调用去重，researcher 多轮时避免重复抓同一页） */
  alreadyScrapedURLs?: string[];
  /** 成本护栏：最多还能调多少次 LLM（picker/extractor 共用计数） */
  llmBudget?: { remaining: number };
  /** 成本护栏：最多还能抓多少个 URL */
  scrapeBudget?: { remaining: number };
  /** 抓取并发上限 */
  scrapeConcurrency?: number;
  /** scrape 失败收集器（调用方可用来回报错误给 agent） */
  scrapeErrors?: string[];
}

export async function executeSearch(
  input: ExecuteSearchParams,
): Promise<Chunk[]> {
  if (input.mode === 'quick') {
    return runQuickPipeline(input);
  }
  return runDeepPipeline(input);
}

/** 把检测到的语言并入 searchConfig（SearXNG 的 language 参数） */
function withLanguage(
  base: SearxngSearchOptions | undefined,
  query: string,
): SearxngSearchOptions {
  const lang = searxngLanguage(query);
  return { ...(base || {}), ...(lang !== 'en' ? { language: lang } : {}) };
}

// ---------- quick：召回 + embedding 去重 + 重排 ----------
async function runQuickPipeline(input: ExecuteSearchParams): Promise<Chunk[]> {
  const allResults: Array<Chunk & { _embedding: number[] }> = [];

  const searchOne = async (q: string) => {
    // 1. 先查本地自建索引（命中够多就跳过 SearXNG）
    let res = tryLocalIndex(q);
    if (!res) {
      const cfg = withLanguage(input.searchConfig, q);
      res = await searchWithFallback(q, () => searchSearxng(q, cfg), cfg);
    }

    let enriched: Array<Chunk & { _embedding: number[] }> = [];
    try {
      const queryEmb = (await input.embedding.embedText([q]))[0];
      const contents = res.results.map((r: SearxngRawResult) => r.content || r.title);
      const resultEmbs = await input.embedding.embedText(contents);

      enriched = res.results
        .map((r: SearxngRawResult, i: number) => ({
          content: contents[i],
          metadata: {
            title: r.title,
            url: r.url,
            similarity: computeSimilarity(queryEmb, resultEmbs[i]),
          },
          _embedding: resultEmbs[i],
        }))
        .filter((c) => (c.metadata.similarity ?? 0) > 0.5);
    } catch (err) {
      // embedding 失败时降级：全保留，相似度记 1（不做语义过滤）
      console.warn('[pipeline] embedding 失败，降级为不过滤:', err);
      enriched = res.results.map((r: SearxngRawResult) => ({
        content: r.content || r.title,
        metadata: { title: r.title, url: r.url, similarity: 1 },
        _embedding: [],
      }));
    }
    allResults.push(...enriched);
  };

  await Promise.all(input.queries.map(searchOne));

  // 按相似度降序
  allResults.sort(
    (a, b) => (b.metadata.similarity ?? 0) - (a.metadata.similarity ?? 0),
  );

  // 统一去重：embedding 可用时走相似度，不可用时自动降级到 URL+标题规则
  const keepIdx = dedupIndices(
    allResults.map((r) => ({
      url: r.metadata.url,
      title: r.metadata.title,
      embedding: r._embedding.length > 0 ? r._embedding : undefined,
    })),
  );

  return keepIdx
    .map((i) => {
      const { _embedding, ...chunk } = allResults[i];
      return chunk;
    })
    .slice(0, 20);
}

// ---------- deep：召回 + LLM 选 + 抓正文 + LLM 抽取 ----------
async function runDeepPipeline(input: ExecuteSearchParams): Promise<Chunk[]> {
  // 1. 召回所有查询的原始结果
  const rawResults: Chunk[] = [];
  const searchOne = async (q: string) => {
    // 1. 先查本地自建索引（命中够多就跳过 SearXNG）
    let res = tryLocalIndex(q);
    if (!res) {
      const cfg = withLanguage(input.searchConfig, q);
      res = await searchWithFallback(q, () => searchSearxng(q, cfg), cfg);
    }
    for (const r of res.results) {
      rawResults.push({
        content: r.content || r.title,
        metadata: { title: r.title, url: r.url, similarity: 1 },
      });
    }
  };
  await Promise.all(input.queries.map(searchOne));

  if (rawResults.length === 0) return [];

  // 2. LLM picker 选 2-3 个最值得抓取的，并给每个打分
  if (input.llmBudget && input.llmBudget.remaining <= 0) {
    // 预算耗尽，跳过 LLM 抓取环节，直接返回已召回的 snippet
    return rawResults.slice(0, 5);
  }
  if (input.llmBudget) input.llmBudget.remaining -= 1;

  const pickerSchema = z.object({
    picks: z
      .array(
        z.object({
          indice: z.number().describe('选中结果的 0-based 索引'),
          score: z.number().min(0).max(1).describe('相关性分数 0-1'),
        }),
      )
      .describe('被选中要抓取的结果及其相关性分数'),
  });
  type PickerOutput = z.infer<typeof pickerSchema>;

  const pickerResponse = await input.llm.generateObject<PickerOutput>({
    schema: pickerSchema,
    messages: [
      { role: 'system', content: PICKER_PROMPT },
      {
        role: 'user',
        content: `<queries>${input.queries.join(', ')}</queries>\n<search_results>${rawResults
          .map((r: Chunk, i: number) => `<result indice=${i}>${JSON.stringify({ title: r.metadata.title, url: r.metadata.url, snippet: r.content })}</result>`)
          .join('\n')}</search_results>`,
      },
    ],
  });

  // 把 picker 分数注入 rawResults 的 similarity 字段；保留前 3 个
  const picked = (pickerResponse.picks || [])
    .slice(0, 3)
    .map((p: { indice: number; score: number }) => {
      const r = rawResults[p.indice];
      if (!r) return undefined;
      r.metadata.similarity = p.score;
      return r;
    })
    .filter((r: Chunk | undefined): r is Chunk => r !== undefined);

  // P0-3 降级：picker 选空（LLM 没选中任何结果）时，直接返回 top-N snippet，
  // 不让用户拿到空结果。按 SearXNG 原始顺序取前 5。
  if (picked.length === 0) {
    logger.warn('picker 未选中任何结果，降级返回原始 snippet', {
      rawCount: rawResults.length,
    });
    return rawResults.slice(0, 5).map((r) => ({
      ...r,
      content: truncateContent(r.content),
    }));
  }

  // 3. 过滤掉已经抓过的 URL，并受 scrape 预算限制
  const already = input.alreadyScrapedURLs ?? [];
  let toScrape = picked.filter((r) => !already.includes(r.metadata.url));
  if (input.scrapeBudget) {
    toScrape = toScrape.slice(0, Math.max(0, input.scrapeBudget.remaining));
  }

  // 4. 抓正文 + 分块 + LLM 抽取事实
  const extractorSchema = z.object({
    extracted_facts: z.string().describe('与查询相关的事实要点，bullet 形式'),
  });
  type ExtractorOutput = z.infer<typeof extractorSchema>;
  const extractorPrompt = getExtractorPrompt();

  const extracted: Chunk[] = [];

  // 简单并发限制器：同一时刻最多 concurrency 个抓取在跑
  const concurrency = Math.max(1, input.scrapeConcurrency ?? 3);
  await runWithConcurrency(toScrape, concurrency, async (result: Chunk) => {
    // scrape 预算扣减
    if (input.scrapeBudget) input.scrapeBudget.remaining -= 1;
    try {
      const scraped = await Scraper.scrape(result.metadata.url);
      const chunks = splitText(scraped.content, 4000, 500);
      if (chunks.length === 0) return;

      const facts = await Promise.all(
        chunks.map(async (chunk: string) => {
          // extractor 预算耗尽则不再抽取（保留已抓正文片段）
          if (input.llmBudget && input.llmBudget.remaining <= 0) return chunk;
          if (input.llmBudget) input.llmBudget.remaining -= 1;
          try {
            const out = await input.llm.generateObject<ExtractorOutput>({
              schema: extractorSchema,
              messages: [
                { role: 'system', content: extractorPrompt },
                {
                  role: 'user',
                  content: `<queries>${input.queries.join(', ')}</queries>\n<scraped_data>${chunk}</scraped_data>`,
                },
              ],
            });
            return out.extracted_facts;
          } catch (err) {
            logger.warn(`抽取失败 ${result.metadata.url}`, { err: (err as Error).message });
            return '';
          }
        }),
      );

      const merged = facts.filter(Boolean).join('\n');
      if (merged.trim()) {
        extracted.push({
          content: truncateContent(merged),
          metadata: { title: result.metadata.title, url: result.metadata.url },
        });
      }
    } catch (err) {
      const errMsg = `抓取/抽取失败 ${result.metadata.url}: ${(err as Error).message}`;
      logger.warn(errMsg);
      if (input.scrapeErrors) input.scrapeErrors.push(errMsg);
    }
  });

  return extracted;
}

/**
 简单并发限制器：把 items 分批，同一时刻最多 limit 个 fn 在执行。
 fn 抛错不影响其他项（runWithConcurrency 内部 try/catch 由调用方负责，
 这里只负责并发控制）。
 */
async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  const workers: Promise<void>[] = [];
  const worker = async () => {
    while (cursor < items.length) {
      const idx = cursor++;
      await fn(items[idx]);
    }
  };
  for (let i = 0; i < Math.min(limit, items.length); i++) {
    workers.push(worker());
  }
  await Promise.all(workers);
}
