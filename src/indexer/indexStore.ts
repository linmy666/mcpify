/**
 MiniSearch 索引封装。
 - 建索引：把抓取的文档（{id,title,url,content}）加入 MiniSearch
 - 查询：搜索 query，返回按相关性排序的命中
 - 持久化：toJSON → 写文件 / loadJSON → 读文件（反序列化必须用相同 options）

 索引文档结构：
   { id, title, url, content, source }
 其中 title/content 被索引（可搜），id/title/url/content/source 被存储（返回时带回）。
 */
import MiniSearch from 'minisearch';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { cjkTokenize, cjkProcessTerm } from './tokenizer';
import { createLogger } from '../utils/logger';

const logger = createLogger('indexStore');

/** 索引中的单篇文档 */
export interface IndexDocument {
  id: string;
  title: string;
  url: string;
  content: string;
  /** 数据源名称（哪个网站来的） */
  source?: string;
}

/** 查询命中结果 */
export interface IndexHit {
  id: string;
  title: string;
  url: string;
  content: string;
  source?: string;
  /** MiniSearch 的相关性分数 */
  score: number;
}

const INDEX_OPTIONS = {
  fields: ['title', 'content'] as const,
  storeFields: ['id', 'title', 'url', 'content', 'source'] as const,
  searchOptions: {
    boost: { title: 3 }, // 标题命中加权
    prefix: true,
    fuzzy: 0.2,
    combineWith: 'AND' as const,
  },
  tokenize: cjkTokenize,
  processTerm: cjkProcessTerm,
};

export class IndexStore {
  private ms: MiniSearch;

  constructor() {
    this.ms = new MiniSearch({
      fields: [...INDEX_OPTIONS.fields],
      storeFields: [...INDEX_OPTIONS.storeFields],
      searchOptions: {
        boost: { title: 3 },
        prefix: true,
        fuzzy: 0.2,
        combineWith: 'AND',
      },
      tokenize: cjkTokenize,
      processTerm: cjkProcessTerm,
    });
  }

  /** 批量加入文档（去重：相同 id 跳过） */
  addAll(docs: IndexDocument[]): { added: number; skipped: number } {
    let added = 0;
    let skipped = 0;
    for (const doc of docs) {
      if (this.ms.has(doc.id)) {
        skipped++;
        continue;
      }
      try {
        this.ms.add(doc);
        added++;
      } catch (err) {
        logger.warn(`文档索引失败 ${doc.id}`, { err: (err as Error).message });
        skipped++;
      }
    }
    return { added, skipped };
  }

  /**
   搜索。返回按相关性排序的命中。
   combineWith=AND 在多 token 时太严格（"GPT 能力" 要求两词都命中），
   所以这里对多 token 自动放宽为 OR，保证召回。
   */
  search(query: string, limit: number = 5): IndexHit[] {
    if (!query.trim()) return [];
    try {
      const results = this.ms.search(query, {
        prefix: true,
        fuzzy: 0.2,
        boost: { title: 3 },
        // 放宽匹配：任一 token 命中即可（提高召回，靠 score 排序）
        combineWith: 'OR',
      });
      return results.slice(0, limit).map((r: any) => ({
        id: r.id,
        title: r.title ?? '',
        url: r.url ?? '',
        content: r.content ?? '',
        source: r.source,
        score: r.score,
      }));
    } catch (err) {
      logger.warn(`查询失败 "${query}"`, { err: (err as Error).message });
      return [];
    }
  }

  /** 索引中的文档数 */
  get count(): number {
    return this.ms.documentCount;
  }

  /** 持久化到文件 */
  save(path: string): void {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    const json = JSON.stringify(this.ms.toJSON());
    writeFileSync(path, json, 'utf8');
    logger.info(`索引已保存到 ${path}`, { docs: this.count });
  }

  /**
   从文件加载。若文件不存在返回 false（调用方可决定是否重新建索引）。
   关键：loadJSON 必须传原始字符串，且 options 要和创建时一致。
   */
  load(path: string): boolean {
    if (!existsSync(path)) return false;
    try {
      const raw = readFileSync(path, 'utf8');
      // loadJSON 是静态方法，用相同的 options 重建实例
      this.ms = MiniSearch.loadJSON(raw, {
        fields: [...INDEX_OPTIONS.fields],
        storeFields: [...INDEX_OPTIONS.storeFields],
        searchOptions: {
          boost: { title: 3 },
          prefix: true,
          fuzzy: 0.2,
          combineWith: 'AND',
        },
        tokenize: cjkTokenize,
        processTerm: cjkProcessTerm,
      });
      logger.info(`索引已从 ${path} 加载`, { docs: this.count });
      return true;
    } catch (err) {
      logger.error(`索引加载失败 ${path}`, { err: (err as Error).message });
      return false;
    }
  }
}
