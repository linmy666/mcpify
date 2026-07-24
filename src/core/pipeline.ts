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
import Scraper from './scraper';
import { computeSimilarity } from '../utils/similarity';
import { splitText } from '../utils/chunker';
import { Chunk } from '../types';
import { PICKER_PROMPT, getExtractorPrompt } from '../prompts/researcher';

export interface ExecuteSearchParams {
  queries: string[];
  mode: 'quick' | 'deep';
  searchConfig?: SearxngSearchOptions;
  llm: BaseLLM<any>;
  embedding: BaseEmbedding<any>;
  /** 已经抓取过的 URL（跨调用去重，researcher 多轮时避免重复抓同一页） */
  alreadyScrapedURLs?: string[];
}

export async function executeSearch(
  input: ExecuteSearchParams,
): Promise<Chunk[]> {
  if (input.mode === 'quick') {
    return runQuickPipeline(input);
  }
  return runDeepPipeline(input);
}

// ---------- quick：召回 + embedding 去重 + 重排 ----------
async function runQuickPipeline(input: ExecuteSearchParams): Promise<Chunk[]> {
  const allResults: Array<Chunk & { _embedding: number[] }> = [];

  const searchOne = async (q: string) => {
    const res = await searchSearxng(q, input.searchConfig);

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

  // 两两去重：相似度 > 0.75 视为重复，保留先出现的
  const keepIndices = new Set<number>();
  for (let i = 0; i < allResults.length; i++) {
    let isDup = false;
    for (const j of keepIndices) {
      if (allResults[i]._embedding.length === 0 || allResults[j]._embedding.length === 0)
        continue;
      if (computeSimilarity(allResults[i]._embedding, allResults[j]._embedding) > 0.75) {
        isDup = true;
        break;
      }
    }
    if (!isDup) keepIndices.add(i);
  }

  return Array.from(keepIndices)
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
    const res = await searchSearxng(q, input.searchConfig);
    for (const r of res.results) {
      rawResults.push({
        content: r.content || r.title,
        metadata: { title: r.title, url: r.url, similarity: 1 },
      });
    }
  };
  await Promise.all(input.queries.map(searchOne));

  if (rawResults.length === 0) return [];

  // 2. LLM picker 选 2-3 个最值得抓取的
  const pickerSchema = z.object({
    picked_indices: z
      .array(z.number())
      .describe('被选中要抓取的结果索引数组'),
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

  const picked = (pickerResponse.picked_indices || [])
    .slice(0, 3)
    .map((i: number) => rawResults[i])
    .filter((r: Chunk | undefined): r is Chunk => r !== undefined);

  // 3. 过滤掉已经抓过的 URL
  const already = input.alreadyScrapedURLs ?? [];
  const toScrape = picked.filter((r) => !already.includes(r.metadata.url));

  // 4. 抓正文 + 分块 + LLM 抽取事实
  const extractorSchema = z.object({
    extracted_facts: z.string().describe('与查询相关的事实要点，bullet 形式'),
  });
  type ExtractorOutput = z.infer<typeof extractorSchema>;
  const extractorPrompt = getExtractorPrompt();

  const extracted: Chunk[] = [];

  await Promise.all(
    toScrape.map(async (result: Chunk) => {
      try {
        const scraped = await Scraper.scrape(result.metadata.url);
        const chunks = splitText(scraped.content, 4000, 500);
        if (chunks.length === 0) return;

        const facts = await Promise.all(
          chunks.map(async (chunk: string) => {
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
              console.warn(`[pipeline] 抽取失败 ${result.metadata.url}:`, err);
              return '';
            }
          }),
        );

        const merged = facts.filter(Boolean).join('\n');
        if (merged.trim()) {
          extracted.push({
            content: merged,
            metadata: { title: result.metadata.title, url: result.metadata.url },
          });
        }
      } catch (err) {
        console.warn(`[pipeline] 抓取/抽取失败 ${result.metadata.url}:`, err);
      }
    }),
  );

  return extracted;
}
