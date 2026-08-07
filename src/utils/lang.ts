/**
 简单的语言检测，用于给 SearXNG 传 language 参数。
 不追求精确，只区分：中文 → zh，日文 → ja，韩文 → ko，否则 → en（默认）。
 */
export function detectLanguage(text: string): string {
  const sample = text.slice(0, 500);
  // 顺序很重要：先判独有的（假名=日、谚文=韩），再判共用的（汉字中日共用）
  if (/[\u3040-\u30ff]/.test(sample)) return 'ja'; // 平假名/片假名
  if (/[\uac00-\ud7af]/.test(sample)) return 'ko'; // 谚文
  if (/[\u4e00-\u9fff]/.test(sample)) return 'zh'; // 汉字
  return 'en';
}

/** SearXNG 的 language 参数值（all = 不限语言） */
export function searxngLanguage(text: string): string {
  return detectLanguage(text);
}
