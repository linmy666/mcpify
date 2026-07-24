/**
 余弦相似度。用于 quick 模式的结果过滤（丢掉与 query 相似度 < 0.5 的）
 和去重（两两相似度 > 0.75 视为重复）。
 */
export const computeSimilarity = (x: number[], y: number[]): number => {
  if (x.length !== y.length) {
    throw new Error('向量长度不一致，无法计算相似度');
  }
  if (x.length === 0) return 0;

  let dotProduct = 0;
  let normA = 0;
  let normB = 0;

  for (let i = 0; i < x.length; i++) {
    dotProduct += x[i] * y[i];
    normA += x[i] * x[i];
    normB += y[i] * y[i];
  }

  if (normA === 0 || normB === 0) return 0;

  return dotProduct / (Math.sqrt(normA) * Math.sqrt(normB));
};
