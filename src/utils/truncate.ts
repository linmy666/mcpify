/**
 结果内容截断。防止单条 content 过长塞爆 agent 的 context window。
 默认上限 2000 字符（约 500 token），超出则截断并标注。
 */
const DEFAULT_MAX_CHARS = 2000;

export function truncateContent(content: string, maxChars: number = DEFAULT_MAX_CHARS): string {
  if (content.length <= maxChars) return content;
  return content.slice(0, maxChars) + `\n\n[...已截断，原文共 ${content.length} 字符]`;
}
