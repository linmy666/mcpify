/**
 CJK（中日韩）友好的分词器，给 MiniSearch 用。
 MiniSearch 默认按 Unicode 空格/标点切分，对中文不友好——
 "GPT的能力" 会被切成一整个 token，搜 "能力" 召回不到。

 策略：
 - CJK 字符（汉字/假名/谚文）按单字切，每个字是一个 token
 - 拉丁字符（含数字）按空格/标点切成词
 - 大写转小写
 - 过滤空 token

 这样 "GPT-5的能力怎么样" → ["gpt", "5", "的", "能", "力", "怎", "么", "样"]
 既能命中英文关键词，也能命中中文单字。
 */

const CJK_RANGE = /[\u3400-\u9fff\uf900-\ufaff\u3040-\u30ff\uac00-\ud7af]/;

/** 判断一个字符是否 CJK */
function isCJK(ch: string): boolean {
  return CJK_RANGE.test(ch);
}

/**
 主分词函数。签名兼容 MiniSearch 的 tokenize 选项。
 第二个参数 _fieldName 是 MiniSearch 传的字段名，这里不用。
 */
export function cjkTokenize(text: string, _fieldName?: string): string[] {
  if (!text) return [];
  const tokens: string[] = [];
  let buffer = '';

  const flushBuffer = () => {
    if (buffer.trim()) {
      // 拉丁词：进一步按非字母数字切，转小写
      buffer
        .toLowerCase()
        .split(/[^a-z0-9]+/)
        .filter(Boolean)
        .forEach((t) => t && tokens.push(t));
    }
    buffer = '';
  };

  for (const ch of text) {
    if (isCJK(ch)) {
      // 遇到 CJK：先 flush 拉丁缓冲区
      flushBuffer();
      // CJK 单字作为一个 token（过滤标点/空白）
      if (!/\s/.test(ch)) tokens.push(ch);
    } else {
      buffer += ch;
    }
  }
  flushBuffer();

  return tokens;
}

/** 给 MiniSearch 用的 processTerm：小写化 + 保留 CJK 单字 */
export function cjkProcessTerm(term: string): string {
  if (!term) return term;
  return term.toLowerCase();
}
