/**
 SearXNG 不可用时的 fallback 搜索。
 顺序：SearXNG（主）→ DuckDuckGo HTML（兜底1）→ Tavily API（兜底2）→ 空。
 返回结构统一为 { results, suggestions }，和 searxng.ts 一致。
 */
import { loadConfig } from '../config';
import { SearxngRawResult } from './searxng';

export interface FallbackSearchResult {
  results: SearxngRawResult[];
  suggestions: string[];
}

/** DuckDuckGo HTML lite 版解析（不依赖 API key） */
async function searchDuckDuckGo(query: string, opts?: { engines?: string[] }): Promise<FallbackSearchResult> {
  const url = `https://lite.duckduckgo.com/lite/?q=${encodeURIComponent(query)}&kl=wt-wt`;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/123.0.0.0 Safari/537.36',
      },
    });
    if (!res.ok) throw new Error(`DuckDuckGo ${res.status}`);
    const html = await res.text();

    // lite 版结果是 <a class="result-link" href="...">title</a> + <td class="result-snippet">...</td>
    const results: SearxngRawResult[] = [];
    const linkRe = /<a[^>]+class="result-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/g;
    const snippetRe = /<td[^>]*class="result-snippet"[^>]*>([\s\S]*?)<\/td>/g;
    const links: Array<{ url: string; title: string }> = [];
    let m: RegExpExecArray | null;
    while ((m = linkRe.exec(html)) !== null) {
      const u = m[1];
      const t = m[2].replace(/<[^>]+>/g, '').trim();
      // 跳过 DuckDuckGo 内部跳转链接
      if (u && !u.startsWith('//duckduckgo.com') && !u.startsWith('/l/')) {
        links.push({ url: u, title: t });
      }
    }
    const snippets: string[] = [];
    while ((m = snippetRe.exec(html)) !== null) {
      snippets.push(m[1].replace(/<[^>]+>/g, '').trim());
    }
    for (let i = 0; i < links.length; i++) {
      results.push({
        title: links[i].title,
        url: links[i].url,
        content: snippets[i] ?? '',
      });
    }
    return { results: results.slice(0, 20), suggestions: [] };
  } finally {
    clearTimeout(timeout);
  }
}

/** Tavily API（需要 TAVILY_API_KEY） */
async function searchTavily(query: string): Promise<FallbackSearchResult> {
  const cfg = loadConfig();
  if (!cfg.tavilyKey) throw new Error('未配置 TAVILY_API_KEY');
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch('https://api.tavily.com/search', {
      method: 'POST',
      signal: controller.signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: cfg.tavilyKey,
        query,
        max_results: 20,
        include_answer: false,
      }),
    });
    if (!res.ok) throw new Error(`Tavily ${res.status}`);
    const data = await res.json();
    const results: SearxngRawResult[] = (data.results || []).map(
      (r: any) => ({
        title: r.title ?? '',
        url: r.url ?? '',
        content: r.content ?? '',
      }),
    );
    return { results, suggestions: [] };
  } finally {
    clearTimeout(timeout);
  }
}

/**
 带完整 fallback 链的搜索。engine 由 config.fallbackEngine 控制（none=禁用 fallback）。
 各 fallback 独立 try/catch，某个挂了不影响下一个。
 */
export async function searchWithFallback(
  query: string,
  primarySearch: () => Promise<FallbackSearchResult>,
  opts?: { engines?: string[] },
): Promise<FallbackSearchResult> {
  const cfg = loadConfig();

  // 1. 主搜索（通常是 SearXNG）
  try {
    const res = await primarySearch();
    if (res.results.length > 0) return res;
    console.warn('[fallback] 主搜索返回空，尝试 fallback');
  } catch (err) {
    console.warn('[fallback] 主搜索失败:', err);
  }

  // 2. DuckDuckGo
  if (cfg.fallbackEngine === 'duckduckgo' || cfg.fallbackEngine === 'tavily') {
    try {
      const res = await searchDuckDuckGo(query, opts);
      if (res.results.length > 0) return res;
    } catch (err) {
      console.warn('[fallback] DuckDuckGo 失败:', err);
    }
  }

  // 3. Tavily
  if (cfg.fallbackEngine === 'tavily' || cfg.tavilyKey) {
    try {
      const res = await searchTavily(query);
      if (res.results.length > 0) return res;
    } catch (err) {
      console.warn('[fallback] Tavily 失败:', err);
    }
  }

  return { results: [], suggestions: [] };
}
