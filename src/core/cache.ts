/**
 结果缓存（LRU + TTL）。
 agent 研究一个主题时常重复相似 query，缓存能省 50%+ 成本。
 key 用 normalized query + source + depth。
 */
interface CacheEntry<T> {
  value: T;
  expireAt: number;
}

export class ResultCache<T> {
  private store = new Map<string, CacheEntry<T>>();
  private readonly maxKeys: number;
  private readonly ttlMs: number;

  constructor(maxKeys: number, ttlMs: number) {
    this.maxKeys = maxKeys;
    this.ttlMs = ttlMs;
  }

  get(key: string): T | undefined {
    const entry = this.store.get(key);
    if (!entry) return undefined;
    if (Date.now() > entry.expireAt) {
      this.store.delete(key);
      return undefined;
    }
    // LRU：访问后移到末尾（Map 保持插入序，delete+set 实现移动）
    this.store.delete(key);
    this.store.set(key, entry);
    return entry.value;
  }

  set(key: string, value: T): void {
    if (this.ttlMs <= 0 || this.maxKeys <= 0) return;
    // 淘汰最旧
    while (this.store.size >= this.maxKeys) {
      const oldest = this.store.keys().next().value;
      if (oldest === undefined) break;
      this.store.delete(oldest);
    }
    this.store.set(key, { value, expireAt: Date.now() + this.ttlMs });
  }

  clear(): void {
    this.store.clear();
  }

  get size(): number {
    return this.store.size;
  }
}

/** 规范化缓存 key：小写 + 折叠空白 + source + depth */
export function cacheKey(query: string, source: string, depth: string): string {
  const q = query.trim().toLowerCase().replace(/\s+/g, ' ');
  return `${depth}|${source}|${q}`;
}
