/**
 MCP server：把搜索能力暴露为两个工具，供 MadCop / ZCode 等任何 MCP 客户端调用。

 工具：
 - search(query, source, depth)：主搜索入口。quick=单次召回+重排；deep=agentic 多轮研究
 - scrape(url)：抓取指定 URL 的正文（Playwright + Readability）

 入口在 index.ts，这里只定义 server 和工具处理器。
 */
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import z from 'zod';
import { createLLM, createEmbedding } from './models/factory';
import { executeSearch } from './core/pipeline';
import { runResearcher } from './core/researcher';
import { ENGINE_PRESETS } from './core/searxng';
import Scraper from './core/scraper';
import { loadConfig } from './config';
import { Chunk, SearchSource } from './types';

function chunkToResult(c: Chunk, index: number, max: number) {
  return {
    title: c.metadata.title,
    url: c.metadata.url,
    content: c.content,
    score: Number((1 - index / (max + 1)).toFixed(3)),
  };
}

export function buildServer(): McpServer {
  const server = new McpServer({
    name: 'visitproject',
    version: '0.1.0',
  });

  // ---------- search ----------
  server.tool(
    'search',
    `执行网络搜索。返回去重、重排后的结构化结果（标题+URL+正文片段+分数）。

参数：
- query（必需）：搜索问题
- source（可选）：web（默认，通用）/ academic（学术论文）/ discussions（reddit 讨论）
- depth（可选）：quick（单次召回+向量重排，快）/ deep（agentic 多轮研究+抓正文，质量高，默认）
- max_results（可选）：返回结果上限，默认 12

适合 agent 需要联网获取最新信息、核实事实、调研某个主题时调用。`,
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
    async (args) => {
      try {
        const cfg = loadConfig();
        const source = (args.source as SearchSource) ?? 'web';
        const depth = (args.depth as 'quick' | 'deep') ?? cfg.defaultDepth;
        const maxResults = args.max_results ?? cfg.maxResults;

        const llm = createLLM();
        const embedding = createEmbedding();

        let chunks: Chunk[];

        if (depth === 'deep') {
          chunks = await runResearcher({
            query: args.query,
            source,
            llm,
            embedding,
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

        const sliced = chunks.slice(0, maxResults);
        const results = sliced.map((c, i) => chunkToResult(c, i, sliced.length));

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
