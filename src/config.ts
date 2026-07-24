/**
 visitproject - 无头 agentic web 搜索服务。
 配置全部从环境变量读取，便于作为 MCP server 被 MadCop 等客户端挂载时注入。
 */

export interface VisitConfig {
  /** SearXNG 实例地址，例如 http://localhost:8080 */
  searxngURL: string;
  /** 用于 researcher 循环、picker、extractor 的 chat 模型 */
  llm: {
    provider: 'openai' | 'ollama';
    baseURL: string;
    apiKey?: string;
    model: string;
  };
  /** 用于去重 / 相似度过滤的 embedding 模型（可与 chat 同源） */
  embedding: {
    provider: 'openai' | 'ollama';
    baseURL: string;
    apiKey?: string;
    model: string;
  };
  /** 默认搜索深度：quick 单次召回+重排；deep agentic 多轮研究 */
  defaultDepth: 'quick' | 'deep';
  /** 返回结果上限 */
  maxResults: number;
}

const required = (key: string, fallback?: string): string => {
  const v = process.env[key] ?? fallback;
  if (!v) {
    throw new Error(
      `[visitproject] 缺少必需环境变量 ${key}。请在启动前设置。`,
    );
  }
  return v;
};

const optional = (key: string, fallback?: string): string =>
  process.env[key] ?? fallback ?? '';

let cached: VisitConfig | null = null;

/** 读取并缓存配置。每次调用复用同一实例。 */
export function loadConfig(): VisitConfig {
  if (cached) return cached;

  const llmProvider = (optional('LLM_PROVIDER', 'openai') as 'openai' | 'ollama');
  const embProvider = (optional(
    'EMBEDDING_PROVIDER',
    llmProvider,
  ) as 'openai' | 'ollama');

  const searxngURL = required('SEARXNG_URL', 'http://localhost:8080');

  cached = {
    searxngURL,
    llm: {
      provider: llmProvider,
      baseURL:
        optional('LLM_BASE_URL') ||
        (llmProvider === 'ollama'
          ? 'http://localhost:11434'
          : 'https://api.openai.com/v1'),
      apiKey: optional('LLM_API_KEY') || undefined,
      model: optional('LLM_MODEL', 'gpt-4o-mini'),
    },
    embedding: {
      provider: embProvider,
      baseURL:
        optional('EMBEDDING_BASE_URL') ||
        (embProvider === 'ollama'
          ? 'http://localhost:11434'
          : 'https://api.openai.com/v1'),
      apiKey: optional('EMBEDDING_API_KEY') || undefined,
      model: optional(
        'EMBEDDING_MODEL',
        embProvider === 'ollama' ? 'nomic-embed-text' : 'text-embedding-3-small',
      ),
    },
    defaultDepth: (optional('VISIT_DEPTH', 'deep') as 'quick' | 'deep'),
    maxResults: Number(optional('VISIT_MAX_RESULTS', '12')),
  };

  return cached;
}
