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
  /** deep 模式 researcher 最大迭代轮数 */
  maxIterations: number;
  /** deep 模式单个请求的 LLM 调用次数硬上限（成本护栏） */
  maxLLMCalls: number;
  /** deep 模式单个请求的最大抓取 URL 数（成本护栏） */
  maxScrapeURLs: number;
  /** 结果缓存 TTL（毫秒）；0 = 禁用缓存 */
  cacheTTL: number;
  /** 结果缓存容量（条数） */
  cacheSize: number;
  /** SearXNG 超时后备用的引擎：duckduckgo / tavily / none */
  fallbackEngine: 'duckduckgo' | 'tavily' | 'none';
  /** Tavily API key（fallback 用） */
  tavilyKey?: string;
  /** 抓取并发上限 */
  scrapeConcurrency: number;
  /** 本地索引文件路径（MiniSearch 持久化） */
  indexPath: string;
  /** 数据源配置路径（sources.json） */
  sourcesPath: string;
  /** 本地索引召回数量（命中后直接返回，不再走 SearXNG） */
  indexTopK: number;
  /** 本地索引命中多少条才认为"够用"，不再 fallback SearXNG */
  indexMinHits: number;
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
    maxIterations: Number(optional('VISIT_MAX_ITERATIONS', '6')),
    maxLLMCalls: Number(optional('VISIT_MAX_LLM_CALLS', '20')),
    maxScrapeURLs: Number(optional('VISIT_MAX_SCRAPE_URLS', '8')),
    cacheTTL: Number(optional('VISIT_CACHE_TTL', '3600000')),
    cacheSize: Number(optional('VISIT_CACHE_SIZE', '64')),
    fallbackEngine: (optional('VISIT_FALLBACK', 'duckduckgo') as 'duckduckgo' | 'tavily' | 'none'),
    tavilyKey: optional('TAVILY_API_KEY') || undefined,
    scrapeConcurrency: Number(optional('VISIT_SCRAPE_CONCURRENCY', '3')),
    indexPath: optional('VISIT_INDEX_PATH', './data/index.json'),
    sourcesPath: optional('VISIT_SOURCES_PATH', './data/sources.json'),
    indexTopK: Number(optional('VISIT_INDEX_TOP_K', '5')),
    indexMinHits: Number(optional('VISIT_INDEX_MIN_HITS', '3')),
  };

  return cached;
}
