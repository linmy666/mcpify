/**
 computeSimilarity 单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { computeSimilarity } from '../src/utils/similarity';

test('相同向量相似度为 1', () => {
  const v = [1, 2, 3];
  assert.equal(Number(computeSimilarity(v, v).toFixed(6)), 1);
});

test('正交向量相似度为 0', () => {
  assert.ok(Math.abs(computeSimilarity([1, 0], [0, 1])) < 1e-9);
});

test('零向量返回 0', () => {
  assert.equal(computeSimilarity([0, 0, 0], [1, 2, 3]), 0);
});

test('相似度在 [-1, 1]', () => {
  const a = [1, 2, 3, 4];
  const b = [4, 3, 2, 1];
  const s = computeSimilarity(a, b);
  assert.ok(s >= -1 && s <= 1);
});

test('长度不一致抛错', () => {
  assert.throws(() => computeSimilarity([1, 2], [1, 2, 3]));
});

test('空向量返回 0（不抛错）', () => {
  assert.equal(computeSimilarity([], []), 0);
});
