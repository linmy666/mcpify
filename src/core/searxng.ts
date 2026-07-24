/**
 SearXNG HTTP 客户端。
 SearXNG 是元搜索引擎，聚合 Google/Bing/DuckDuckGo 等 70+ 源，对外提供
 /search?format=json 接口。这是 visitproject 召回层的基础。
 */
import { loadConfig } from '../config';

export interface SearxngSearchOptions {
  categories?: string[];
  engines?: string[];
  language?: string;
  pageno?: number;
}

export interface SearxngRawResult {
  title: string;
  url: string;
  content?: string;
  img_src?: string;
  thumbnail_src?: string;
  thumbnail?: string;
  author?: string;
}

export const searchSearxng = async (
  query: string,
  opts?: SearxngSearchOptions,
): Promise<{ results: SearxngRawResult[]; suggestions: string[] }> => {
  const { searxngURL } = loadConfig();

  const url = new URL(`${searxngURL}/search?format=json`);
  url.searchParams.append('q', query);

  if (opts) {
    (Object.keys(opts) as (keyof SearxngSearchOptions)[]).forEach((key) => {
      const value = opts[key];
      if (value === undefined) return;
      if (Array.isArray(value)) {
        url.searchParams.append(key, value.join(','));
      } else {
        url.searchParams.append(key, String(value));
      }
    });
  }

  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), 10000);

  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) {
      throw new Error(`SearXNG 请求失败: ${res.status} ${res.statusText}`);
    }
    const data = await res.json();
    return {
      results: data.results ?? [],
      suggestions: data.suggestions ?? [],
    };
  } catch (err: any) {
    if (err.name === 'AbortError') {
      throw new Error('SearXNG 搜索超时（10s）');
    }
    throw err;
  } finally {
    clearTimeout(timeoutId);
  }
};

/** 各 source 对应的 SearXNG 引擎预设 */
export const ENGINE_PRESETS: Record<string, SearxngSearchOptions> = {
  academic: { engines: ['arxiv', 'google scholar', 'pubmed'] },
  discussions: { engines: ['reddit'] },
  // web 用 SearXNG 默认引擎，不传 engines
};
