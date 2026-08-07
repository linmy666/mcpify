/**
 索引管理器：编排整个建索引流程。
 被 CLI（cli.ts）调用：读 sources.json → 逐个爬取 → 提正文 → 建 MiniSearch 索引 → 存盘。

 也给 pipeline 提供"查询本地索引"的入口（loadIfNeeded + search）。
 */
import { existsSync, readFileSync } from 'node:fs';
import { IndexStore, IndexDocument, IndexHit } from './indexStore';
import { crawlSource, CrawlSource, CrawledPage } from './crawler';
import { truncateContent } from '../utils/truncate';
import { loadConfig } from '../config';
import { createLogger } from '../utils/logger';
import crypto from 'node:crypto';

const logger = createLogger('manager');

/** 单例索引：pipeline 多次查询复用同一实例 */
let store: IndexStore | null = null;
let loadAttempted = false;

/** 读取数据源配置文件 */
export function loadSources(path: string): CrawlSource[] {
  if (!existsSync(path)) {
    logger.warn(`数据源配置不存在 ${path}，返回空列表`);
    return [];
  }
  try {
    const raw = readFileSync(path, 'utf8');
    const sources = JSON.parse(raw);
    if (!Array.isArray(sources)) throw new Error('sources.json 应为数组');
    return sources;
  } catch (err) {
    logger.error(`数据源配置解析失败 ${path}`, { err: (err as Error).message });
    return [];
  }
}

/** 把抓取的页面转成索引文档 */
function pageToDoc(page: CrawledPage): IndexDocument {
  return {
    // 用 url 的 hash 作稳定 id（同一 url 重建索引后 id 不变）
    id: crypto.createHash('sha1').update(page.url).digest('hex').slice(0, 16),
    title: page.title || page.url,
    url: page.url,
    content: truncateContent(page.content, 4000),
    source: page.source,
  };
}

/**
 执行全量建索引。被 CLI 调用。
 读 sources → 逐源爬取 → 建索引 → 存盘。返回统计。
 */
export async function buildIndex(opts?: {
  sourcesPath?: string;
  indexPath?: string;
}): Promise<{ sources: number; pages: number; indexed: number; skipped: number }> {
  const cfg = loadConfig();
  const sourcesPath = opts?.sourcesPath ?? cfg.sourcesPath;
  const indexPath = opts?.indexPath ?? cfg.indexPath;

  const sources = loadSources(sourcesPath);
  if (sources.length === 0) {
    logger.warn('没有数据源，建索引中止');
    return { sources: 0, pages: 0, indexed: 0, skipped: 0 };
  }

  const store = new IndexStore();
  let totalPages = 0;

  for (const source of sources) {
    try {
      const pages = await crawlSource(source);
      totalPages += pages.length;
      const docs = pages.map(pageToDoc);
      const { added, skipped } = store.addAll(docs);
      logger.info(`[${source.name}] 索引完成`, { added, skipped });
    } catch (err) {
      logger.error(`数据源 [${source.name}] 处理失败`, { err: (err as Error).message });
    }
  }

  // 存盘
  store.save(indexPath);

  return {
    sources: sources.length,
    pages: totalPages,
    indexed: store.count,
    skipped: totalPages - store.count,
  };
}

/**
 查询本地索引（pipeline 用）。懒加载索引文件，加载失败则视为无索引。
 单例：整个进程只加载一次。
 */
export function searchLocalIndex(query: string, limit?: number): IndexHit[] {
  if (!loadAttempted) {
    loadAttempted = true;
    store = new IndexStore();
    const cfg = loadConfig();
    const ok = store.load(cfg.indexPath);
    if (!ok) {
      logger.info('本地索引不存在或加载失败，跳过本地召回（仅用 SearXNG）');
      store = null;
    }
  }
  if (!store || store.count === 0) return [];
  const cfg = loadConfig();
  return store.search(query, limit ?? cfg.indexTopK);
}
