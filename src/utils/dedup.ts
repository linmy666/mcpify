/**
 去重工具。
 - embedding 可用时：用余弦相似度（>0.75 视为重复）
 - embedding 不可用时降级：URL 规范化 + 标题 Jaccard 相似度
 */
import { computeSimilarity } from './similarity';

/** 规范化 URL：去 fragment、去常见 tracking 参数、小写 host */
export function normalizeURL(u: string): string {
  try {
    const url = new URL(u);
    // 去掉 fragment
    url.hash = '';
    // 去掉常见 tracking 参数
    const tracking = new Set([
      'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
      'gclid', 'fbclid', 'ref', 'ref_src', 'source',
    ]);
    [...url.searchParams.keys()].forEach((k) => {
      if (tracking.has(k.toLowerCase())) url.searchParams.delete(k);
    });
    // 小写 host，去末尾斜杠
    let s = url.toString();
    if (s.endsWith('/') && !url.search) s = s.slice(0, -1);
    return s;
  } catch {
    // 非 URL 字符串：直接小写 trim
    return u.toLowerCase().trim();
  }
}

/** 标题分词（用于 Jaccard）。去标点 + 停用词，按空白切。 */
const STOPWORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'and', 'or', 'is',
  'are', 'was', 'were', 'with', 'by', 'from', 'as', 'that', 'this', 'it',
  '的', '了', '是', '在', '和', '与', '为', '及', '等', '中',
]);

export function tokenize(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter((t) => t.length > 1 && !STOPWORDS.has(t)),
  );
}

/** Jaccard 相似度（两个词集的交并比） */
export function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  return inter / (a.size + b.size - inter);
}

export interface DedupItem {
  url: string;
  title: string;
  embedding?: number[];
}

/**
 通用去重。返回保留项在输入数组中的索引。
 - 若两两 embedding 都可用且相似度 > embThreshold → 重复
 - 否则若 URL 规范化后相同 → 重复
 - 否则若标题 Jaccard > jaccardThreshold → 重复
 */
export function dedupIndices<T extends DedupItem>(
  items: T[],
  opts: { embThreshold?: number; jaccardThreshold?: number } = {},
): number[] {
  const embTh = opts.embThreshold ?? 0.75;
  const jacTh = opts.jaccardThreshold ?? 0.7;

  const keep: number[] = [];
  const normURLs: string[] = items.map((it) => normalizeURL(it.url));
  const titleTokens = items.map((it) => tokenize(it.title));

  for (let i = 0; i < items.length; i++) {
    let dup = false;
    for (const j of keep) {
      // 1. URL 规范化相同
      if (normURLs[i] === normURLs[j]) {
        dup = true;
        break;
      }
      // 2. embedding 相似
      const ei = items[i].embedding;
      const ej = items[j].embedding;
      if (ei && ej && ei.length > 0 && ej.length > 0) {
        if (computeSimilarity(ei, ej) > embTh) {
          dup = true;
          break;
        }
      }
      // 3. 标题 Jaccard
      if (jaccard(titleTokens[i], titleTokens[j]) > jacTh) {
        dup = true;
        break;
      }
    }
    if (!dup) keep.push(i);
  }
  return keep;
}
