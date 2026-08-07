/**
 BFS 同域爬虫。
 从一个根 URL 出发，广度优先遍历同域链接，用 Scraper 抓正文。
 限制：最大深度、最大页数、同域过滤、并发上限、限速。

 设计为"礼貌爬虫"：每个页面间留间隔，不压垮目标站。
 */
import { URL } from 'node:url';
import Scraper from '../core/scraper';
import { createLogger } from '../utils/logger';

const logger = createLogger('crawler');

/** 单个数据源的抓取结果 */
export interface CrawledPage {
  url: string;
  title: string;
  content: string;
  source: string;
}

/** 数据源配置（来自 sources.json） */
export interface CrawlSource {
  name: string;
  url: string;
  /** BFS 最大深度（根页面深度 0） */
  maxDepth?: number;
  /** 该源最多抓多少页 */
  maxPages?: number;
}

const DEFAULT_MAX_DEPTH = 1;
const DEFAULT_MAX_PAGES = 50;
/** 抓取间隔（毫秒），礼貌限速 */
const CRAWL_DELAY_MS = 500;
/** 最大并发抓取数 */
const MAX_CONCURRENCY = 3;

/** 判断 url 是否和 base 同域（同 protocol + host） */
export function isSameDomain(url: string, base: string): boolean {
  try {
    const u = new URL(url);
    const b = new URL(base);
    return u.protocol === b.protocol && u.hostname === b.hostname;
  } catch {
    return false;
  }
}

/** 判断 url 是否值得抓（http/https，非锚点/非媒体/非邮件等） */
export function isCrawlableURL(href: string): boolean {
  if (!href) return false;
  const lower = href.toLowerCase();
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) return false;
  // 排除常见非页面资源
  if (/\.(png|jpe?g|gif|svg|webp|ico|css|js|json|xml|pdf|zip|tar|gz|mp[34]|wav|avi|mov)(\?|#|$)/.test(lower))
    return false;
  if (lower.startsWith('mailto:') || lower.startsWith('javascript:') || lower.startsWith('tel:'))
    return false;
  return true;
}

/** 从 HTML 里提取所有同域链接 */
function extractLinks(html: string, baseUrl: string): string[] {
  const links = new Set<string>();
  // 匹配 href="..."（宽松，容忍单引号/无引号）
  const re = /href\s*=\s*["']?([^"'\s>]+)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const href = m[1];
    if (!isCrawlableURL(href)) continue;
    try {
      const abs = new URL(href, baseUrl).toString();
      if (isSameDomain(abs, baseUrl) && isCrawlableURL(abs)) {
        links.add(abs.split('#')[0]); // 去 fragment
      }
    } catch {
      /* 非法 URL 跳过 */
    }
  }
  return Array.from(links);
}

/**
 抓单个数据源。BFS，逐层深入直到 maxDepth。
 返回抓到的所有页面（含正文）。
 */
export async function crawlSource(source: CrawlSource): Promise<CrawledPage[]> {
  const maxDepth = source.maxDepth ?? DEFAULT_MAX_DEPTH;
  const maxPages = source.maxPages ?? DEFAULT_MAX_PAGES;
  const results: CrawledPage[] = [];
  const visited = new Set<string>();
  const queue: Array<{ url: string; depth: number }> = [
    { url: source.url, depth: 0 },
  ];

  logger.info(`开始爬取 [${source.name}] ${source.url}`, { maxDepth, maxPages });

  while (queue.length > 0 && results.length < maxPages) {
    // 取一批，受并发限制
    const batch: Array<{ url: string; depth: number }> = [];
    while (
      batch.length < MAX_CONCURRENCY &&
      queue.length > 0 &&
      results.length + batch.length < maxPages
    ) {
      const item = queue.shift()!;
      if (visited.has(item.url)) continue;
      visited.add(item.url);
      batch.push(item);
    }
    if (batch.length === 0) break;

    // 并发抓取这一批
    const batchResults = await Promise.all(
      batch.map(async (item) => {
        // 限速
        await sleep(CRAWL_DELAY_MS);
        try {
          const scraped = await Scraper.scrape(item.url);
          // 如果还没到最大深度，从页面里提取下一层链接
          // 注意：Scraper 用 Playwright 加载后拿 content（已含渲染后 HTML），
          // 但它返回的是 Readability 处理后的纯文本，没有 a 标签了。
          // 所以链接提取用 page.content() —— 这里需要直接拿原始 HTML。
          // 为了不重写 Scraper，我们单独再请求一次页面拿链接（仅深度内需要时）。
          let childLinks: string[] = [];
          if (item.depth < maxDepth) {
            childLinks = await extractLinksFromPage(item.url);
          }
          return {
            page: {
              url: item.url,
              title: scraped.title,
              content: scraped.content,
              source: source.name,
            },
            childLinks,
            depth: item.depth,
          };
        } catch (err) {
          logger.warn(`抓取失败 ${item.url}`, { err: (err as Error).message });
          return null;
        }
      }),
    );

    for (const r of batchResults) {
      if (!r) continue;
      results.push(r.page);
      // 把子链接（未访问、同域）加入队列
      for (const link of r.childLinks) {
        if (!visited.has(link) && r.depth + 1 <= maxDepth) {
          queue.push({ url: link, depth: r.depth + 1 });
        }
      }
    }

    logger.info(`[${source.name}] 进度`, { crawled: results.length, queueLeft: queue.length });
  }

  logger.info(`[${source.name}] 爬取完成`, { pages: results.length });
  return results.slice(0, maxPages);
}

/** 用 Playwright 直接拿页面原始 HTML 提取链接（不复用 Scraper 的纯文本输出） */
async function extractLinksFromPage(url: string): Promise<string[]> {
  // 复用 Scraper 的浏览器实例（它内部懒加载 + 空闲关闭）
  // 但 Scraper.scrape 只返回纯文本。为了拿链接，这里独立 fetch 一次 HTML。
  // 对静态页面足够；纯 JS 渲染的页面链接可能不全，但深度爬取场景够用。
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent':
          'Mozilla/5.0 (compatible; visitproject-crawler/0.4; +https://github.com/linmy666/visitproject)',
      },
    });
    clearTimeout(timeout);
    if (!res.ok) return [];
    const html = await res.text();
    return extractLinks(html, url);
  } catch {
    return [];
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
