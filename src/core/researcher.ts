/**
 Researcher：agentic 多轮搜索循环。
 这是 visitproject "deep" 模式的核心。流程：
   LLM 决定搜什么(query 数组) → executeSearch 执行 → 结果作为 observation 回填给 LLM
   → LLM 决定继续搜还是 done → ... 最多 maxIterations 轮
 最后把所有轮次的结果按 URL 聚合去重，返回统一的 Chunk[]。

 相比上游，完全去掉了 session.emitBlock / updateBlock 的 UI 推送，
 researcher 是纯逻辑：跑完一次性返回全部发现。
 */
import z from 'zod';
import crypto from 'crypto';
import BaseLLM from '../models/base/llm';
import BaseEmbedding from '../models/base/embedding';
import { executeSearch } from './pipeline';
import { ENGINE_PRESETS } from './searxng';
import { getResearcherPrompt } from '../prompts/researcher';
import { loadConfig } from '../config';
import { createLogger } from '../utils/logger';
import {
  ChatMessage,
  Chunk,
  SearchSource,
  ToolCall,
  VisitTool,
} from '../types';

const logger = createLogger('researcher');

/** 单轮搜索后的进度回调，用于流式推送中间结果 */
export type ResearchProgress = (data: {
  iteration: number;
  totalIterations: number;
  resultsSoFar: number;
  newResults: Chunk[];
}) => void;

export interface ResearcherInput {
  query: string;
  source: SearchSource;
  llm: BaseLLM<any>;
  embedding: BaseEmbedding<any>;
  maxIterations?: number;
  /** 流式进度回调（每轮搜索后触发） */
  onProgress?: ResearchProgress;
}

/** 一个研究动作（工具）的定义 */
interface ResearchAction {
  name: string;
  description: string;
  schema: z.ZodObject<any>;
  buildSearchConfig: () => { engines?: string[] };
}

/** 三种 source 对应的动作 */
function buildActions(source: SearchSource): ResearchAction[] {
  const make = (
    name: string,
    description: string,
    cfg: () => { engines?: string[] },
  ): ResearchAction => ({
    name,
    description,
    schema: z.object({
      queries: z
        .array(z.string())
        .describe('搜索查询数组（SEO 友好的关键词，最多 3 个）'),
    }),
    buildSearchConfig: cfg,
  });

  const actions: ResearchAction[] = [];

  if (source === 'web') {
    actions.push(make('web_search', '对网络执行通用搜索。', () => ({})));
  }
  if (source === 'academic') {
    actions.push(
      make('academic_search', '搜索学术论文（arxiv/google scholar/pubmed）。', () => ENGINE_PRESETS.academic),
    );
  }
  if (source === 'discussions') {
    actions.push(
      make('social_search', '搜索社交媒体讨论（reddit）。', () => ENGINE_PRESETS.discussions),
    );
  }

  // done + 推理前置（让模型先思考再行动）
  actions.push({
    name: 'done',
    description: '当你认为已收集到足够信息时调用，结束研究。',
    schema: z.object({ summary: z.string().optional() }),
    buildSearchConfig: () => ({}),
  });
  actions.push({
    name: '__reasoning_preamble',
    description: '在行动前先输出你的思考计划。',
    schema: z.object({ plan: z.string().describe('你的思考与计划') }),
    buildSearchConfig: () => ({}),
  });

  return actions;
}

function toVisitTools(actions: ResearchAction[]): VisitTool[] {
  return actions.map((a) => ({
    name: a.name,
    description: a.description,
    schema: a.schema,
  }));
}

function describeActions(actions: ResearchAction[]): string {
  return actions
    .map((a) => `<tool name="${a.name}">\n${a.description}\n</tool>`)
    .join('\n\n');
}

export async function runResearcher(input: ResearcherInput): Promise<Chunk[]> {
  const cfg = loadConfig();
  const maxIterations = input.maxIterations ?? cfg.maxIterations;
  const actions = buildActions(input.source);
  const actionMap = new Map(actions.map((a) => [a.name, a]));
  const tools = toVisitTools(actions);
  const toolsDescription = describeActions(actions);

  // 成本护栏预算（researcher 自身的 streamText + picker/extractor + scrape 共享）
  const llmBudget = { remaining: cfg.maxLLMCalls };
  const scrapeBudget = { remaining: cfg.maxScrapeURLs };

  const messageHistory: ChatMessage[] = [
    {
      role: 'user',
      content: `<user_query>${input.query}</user_query>`,
    },
  ];

  const allChunks: Chunk[] = [];
  const scrapedURLs = new Set<string>();
  const searchedQueries = new Set<string>(); // P0-1 死循环防护：记录已搜过的 query
  let consecutiveNoNewQueries = 0; // 连续多少轮没有新 query 了
  const scrapeErrors: string[] = []; // P0-4 收集抓取错误

  for (let i = 0; i < maxIterations; i++) {
    // 预算耗尽则强制停止
    if (llmBudget.remaining <= 0) {
      console.warn('[researcher] LLM 预算耗尽，提前结束');
      break;
    }

    const systemPrompt = getResearcherPrompt(toolsDescription, 'deep', i, maxIterations);

    // 用 streamText 拿 tool_calls（兼容更多端点）
    let toolCalls: ToolCall[] = [];
    const stream = input.llm.streamText({
      messages: [{ role: 'system', content: systemPrompt }, ...messageHistory],
      tools,
    });

    // P0-2 修复：用 tool name 做稳定 key（流式分片可能首片无 id），
    // 同名工具只会合并参数，不会重复。忽略无 name 的孤儿分片。
    const accum = new Map<string, ToolCall>();
    for await (const chunk of stream) {
      for (const tc of chunk.toolCallChunk) {
        if (!tc.name) continue;
        const existing = accum.get(tc.name);
        if (existing) {
          existing.arguments = { ...existing.arguments, ...tc.arguments };
        } else {
          accum.set(tc.name, { ...tc });
        }
      }
    }
    toolCalls = Array.from(accum.values());

    // researcher 自身的这一轮推理计 1 次 LLM 调用
    llmBudget.remaining -= 1;

    // 没有 tool call 或最后一个不是 search → 结束
    if (toolCalls.length === 0) break;
    if (toolCalls.some((tc) => tc.name === 'done')) break;

    // 记录 assistant 的 tool_calls
    messageHistory.push({
      role: 'assistant',
      content: '',
      tool_calls: toolCalls.filter((tc) => tc.name !== '__reasoning_preamble'),
    });

    // 执行每个搜索类 tool call
    const searchCalls = toolCalls.filter((tc) =>
      ['web_search', 'academic_search', 'social_search'].includes(tc.name),
    );

    // P0-1 死循环防护：本轮所有 query 是否都已搜过？
    const norm = (s: string) =>
      Array.isArray(s) ? s.join(' ') : String(s);
    const thisRoundQueries = searchCalls.flatMap((tc) =>
      (Array.isArray(tc.arguments.queries)
        ? tc.arguments.queries
        : [tc.arguments.queries]
      ).map(norm),
    );
    const allDup =
      thisRoundQueries.length > 0 &&
      thisRoundQueries.every((q) => searchedQueries.has(q.trim().toLowerCase()));
    if (allDup) {
      consecutiveNoNewQueries += 1;
      if (consecutiveNoNewQueries >= 2) {
        logger.warn('连续 2 轮无新 query，判定死循环，强制结束', {
          iteration: i + 1,
        });
        break;
      }
      // 还有新 query 就重置计数器
    } else {
      consecutiveNoNewQueries = 0;
      thisRoundQueries.forEach((q) => searchedQueries.add(q.trim().toLowerCase()));
    }

    const resultsPerCall = await Promise.all(
      searchCalls.map(async (tc) => {
        const action = actionMap.get(tc.name)!;
        const queries: string[] = Array.isArray(tc.arguments.queries)
          ? tc.arguments.queries
          : [tc.arguments.queries];
        const chunks = await executeSearch({
          queries: queries.slice(0, 3),
          mode: 'deep',
          searchConfig: action.buildSearchConfig(),
          llm: input.llm,
          embedding: input.embedding,
          alreadyScrapedURLs: Array.from(scrapedURLs),
          llmBudget,
          scrapeBudget,
          scrapeConcurrency: cfg.scrapeConcurrency,
          scrapeErrors,
        });
        // 记录本轮抓过的 URL，下轮避免重复抓
        chunks.forEach((c) => scrapedURLs.add(c.metadata.url));
        return { call: tc, chunks };
      }),
    );

    // 流式进度：把本轮新增结果推给调用方（MCP 可转成 progress notification）
    const newThisRound = resultsPerCall.flatMap((r) => r.chunks);
    allChunks.push(...newThisRound);
    if (input.onProgress) {
      try {
        input.onProgress({
          iteration: i + 1,
          totalIterations: maxIterations,
          resultsSoFar: allChunks.length,
          newResults: newThisRound,
        });
      } catch {
        /* 进度回调失败不影响主流程 */
      }
    }

    // 把 observation 回填进对话
    resultsPerCall.forEach(({ call, chunks }) => {
      messageHistory.push({
        role: 'tool',
        id: call.id,
        name: call.name,
        content: JSON.stringify(
          chunks.map((c) => ({
            title: c.metadata.title,
            url: c.metadata.url,
            content: c.content.slice(0, 800),
          })),
        ),
      });
    });

    // __reasoning_preamble 的内容不执行，但也回填（让模型知道自己想过）
    const reasoning = toolCalls.find((tc) => tc.name === '__reasoning_preamble');
    if (reasoning) {
      messageHistory.push({
        role: 'tool',
        id: reasoning.id,
        name: '__reasoning_preamble',
        content: JSON.stringify({ acknowledged: true }),
      });
    }
  }

  // P0-4 汇总抓取错误日志（生产可观测）
  if (scrapeErrors.length > 0) {
    logger.warn(`本轮研究共 ${scrapeErrors.length} 次抓取失败`, {
      errors: scrapeErrors,
      budgetRemaining: { llm: llmBudget.remaining, scrape: scrapeBudget.remaining },
    });
  }

  // 按 URL 聚合去重：同 URL 的内容合并
  const byURL = new Map<string, Chunk>();
  for (const c of allChunks) {
    const existing = byURL.get(c.metadata.url);
    if (existing) {
      existing.content += `\n\n${c.content}`;
    } else {
      byURL.set(c.metadata.url, { ...c, metadata: { ...c.metadata } });
    }
  }

  logger.info('研究完成', {
    query: input.query,
    sources: byURL.size,
    llmBudgetUsed: cfg.maxLLMCalls - llmBudget.remaining,
    scrapeBudgetUsed: cfg.maxScrapeURLs - scrapeBudget.remaining,
  });

  return Array.from(byURL.values());
}
