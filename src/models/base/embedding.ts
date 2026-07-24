/** Embedding 抽象基类。用于 quick 模式的相似度过滤与去重。 */
export abstract class BaseEmbedding<CONFIG> {
  constructor(protected config: CONFIG) {}
  abstract embedText(texts: string[]): Promise<number[][]>;
}

export default BaseEmbedding;
