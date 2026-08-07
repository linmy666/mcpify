/**
 MCP server：把搜索能力暴露为两个工具，供 MadCop / ZCode 等任何 MCP 客户端调用。

 工具：
 - search(query, source, depth)：主搜索入口。quick=单次召回+重排；deep=agentic 多轮研究
 - scrape(url)：抓取指定 URL 的正文（Playwright + Readability）

 支持：结果缓存（省 50%+ 成本）、成本护栏、流式中间结果（progress notification）。
 入口在 index.ts。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import z from 'zod';
import { createLLM, createEmbedding } from './models/factory';
import { executeSearch } from './core/pipeline';
import { runResearcher } from './core/researcher';
import { ENGINE_PRESETS } from './core/searxng';
import Scraper from './core/scraper';
import { ResultCache, cacheKey } from './core/cache';
import { loadConfig } from './config';
import { Chunk, SearchSource } from './types';

function chunkToResult(c: Chunk) {
  // score 用真实的相似度/打分：quick 模式来自 embedding，deep 模式来自 picker
  // 没有时回退到 0.5（中性），不再编造递减序列
  const score = c.metadata.similarity ?? 0.5;
  return {
    title: c.metadata.title,
    url: c.metadata.url,
    content: c.content,
    score: Number(score.toFixed(3)),
  };
}

export function buildServer(): McpServer {
  const server = new McpServer({
    name: 'visitproject',
    version: '0.3.0',
  });

  const cfg = loadConfig();
  const cache = new ResultCache<Chunk[]>(cfg.cacheSize, cfg.cacheTTL);

  // ---------- search ----------
  server.tool(
    'search',
    `执行网络搜索。返回去重、重排后的结构化结果（标题+URL+正文片段+分数）。

参数：
- query（必需）：搜索问题
- source（可选）：web（默认，通用）/ academic（学术论文）/ discussions（reddit 讨论）
- depth（可选）：quick（单次召回+向量重排，快）/ deep（agentic 多轮研究+抓正文，质量高，默认）
- max_results（可选）：返回结果上限，默认 12

适合 agent 需要联网获取最新信息、核实事实、调研某个主题时调用。
deep 模式会通过 progress notification 流式推送每轮的中间结果。`,
    {
      query: z.string().describe('要搜索的问题或关键词'),
      source: z
        .enum(['web', 'academic', 'discussions'])
        .default('web')
        .describe('搜索来源'),
      depth: z
        .enum(['quick', 'deep'])
        .default('deep')
        .describe('搜索深度：quick 快但浅，deep 慢但深入'),
      max_results: z.number().default(12).describe('返回结果上限'),
    },
    async (args, extra) => {
      try {
        const source = (args.source as SearchSource) ?? 'web';
        const depth = (args.depth as 'quick' | 'deep') ?? cfg.defaultDepth;
        const maxResults = args.max_results ?? cfg.maxResults;

        // 1. 查缓存（deep 模式因结果随研究过程变化，也缓存最终聚合结果）
        const key = cacheKey(args.query, source, depth);
        const cached = cache.get(key);
        if (cached) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify(
                  {
                    query: args.query,
                    source,
                    depth,
                    count: cached.slice(0, maxResults).length,
                    cached: true,
                    results: cached.slice(0, maxResults).map(chunkToResult),
                  },
                  null,
                  2,
                ),
              },
            ],
          };
        }

        const llm = createLLM();
        const embedding = createEmbedding();

        let chunks: Chunk[];

        if (depth === 'deep') {
          // deep 模式：每轮通过 progress notification 流式推送中间结果
          const sendProgress = async (p: {
            iteration: number;
            totalIterations: number;
            resultsSoFar: number;
            newResults: Chunk[];
          }) => {
            if (!extra?.sendNotification) return;
            try {
              await extra.sendNotification({
                method: 'notifications/progress',
                params: {
                  progress: p.resultsSoFar,
                  total: p.totalIterations,
                  progressToken: `deep-search-${key}`,
                  // 自定义扩展数据放 _meta（MCP 规范允许的扩展位）
                  _meta: {
                    message: `第 ${p.iteration}/${p.totalIterations} 轮，累计 ${p.resultsSoFar} 条结果`,
                    partialResults: p.newResults
                      .slice(0, 3)
                      .map((c) => ({ title: c.metadata.title, url: c.metadata.url })),
                  },
                },
              });
            } catch {
              /* notification 失败不影响主流程 */
            }
          };

          chunks = await runResearcher({
            query: args.query,
            source,
            llm,
            embedding,
            onProgress: sendProgress,
          });
        } else {
          const searchConfig =
            source === 'web' ? {} : ENGINE_PRESETS[source] ?? {};
          chunks = await executeSearch({
            queries: [args.query],
            mode: 'quick',
            searchConfig,
            llm,
            embedding,
          });
        }

        // 2. 写缓存
        cache.set(key, chunks);

        const sliced = chunks.slice(0, maxResults);
        const results = sliced.map((c) => chunkToResult(c));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  query: args.query,
                  source,
                  depth,
                  count: results.length,
                  cached: false,
                  results,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: any) {
        return {
          content: [{ type: 'text', text: `搜索失败: ${err.message}` }],
          isError: true,
        };
      }
    },
  );

  // ---------- scrape ----------
  server.tool(
    'scrape',
    `抓取指定 URL 的网页正文。用无头浏览器加载（支持 JS 渲染），再用 Readability 提取正文，剥离导航和广告。

参数：
- url（必需）：要抓取的网页地址

当 agent 已经知道具体 URL、想直接读其内容时调用（而不是 search）。`,
    {
      url: z.string().describe('要抓取正文的网页 URL'),
    },
    async (args) => {
      try {
        const scraped = await Scraper.scrape(args.url);
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  url: args.url,
                  title: scraped.title,
                  content: scraped.content,
                },
                null,
                2,
              ),
            },
          ],
        };
      } catch (err: any) {
        return {
          content: [{ type: 'text', text: `抓取失败: ${err.message}` }],
          isError: true,
        };
      }
    },
  );

  return server;
}
