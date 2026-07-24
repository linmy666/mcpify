/**
 dedup 工具单测：URL 规范化、Jaccard、dedupIndices。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeURL,
  tokenize,
  jaccard,
  dedupIndices,
} from '../src/utils/dedup';

test('normalizeURL 去掉 fragment', () => {
  assert.equal(normalizeURL('https://a.com/x#section'), 'https://a.com/x');
});

test('normalizeURL 去掉 utm 参数', () => {
  const u = normalizeURL('https://a.com/x?utm_source=foo&id=1');
  assert.ok(u.includes('id=1'));
  assert.ok(!u.includes('utm_source'));
});

test('normalizeURL 去掉末尾斜杠', () => {
  assert.equal(normalizeURL('https://a.com/'), 'https://a.com');
});

test('normalizeURL 非法输入降级为小写', () => {
  assert.equal(normalizeURL('Not A URL'), 'not a url');
});

test('tokenize 去停用词和标点', () => {
  const tokens = tokenize('The quick, brown fox!');
  assert.ok(tokens.has('quick'));
  assert.ok(tokens.has('brown'));
  assert.ok(tokens.has('fox'));
  assert.ok(!tokens.has('the')); // 停用词
});

test('jaccard 相同集合为 1', () => {
  const s = tokenize('apple banana cherry');
  assert.equal(Number(jaccard(s, s).toFixed(6)), 1);
});

test('jaccard 不相交集合为 0', () => {
  const a = new Set(['x', 'y']);
  const b = new Set(['z', 'w']);
  assert.equal(jaccard(a, b), 0);
});

test('dedupIndices 按 URL 去重', () => {
  const items = [
    { url: 'https://a.com/1', title: 'A' },
    { url: 'https://a.com/1#x', title: 'A2' }, // 同 URL（去 fragment 后）
    { url: 'https://b.com/2', title: 'B' },
  ];
  const keep = dedupIndices(items);
  assert.equal(keep.length, 2);
  assert.deepEqual(keep, [0, 2]);
});

test('dedupIndices 按标题 Jaccard 去重', () => {
  const items = [
    { url: 'https://a.com/1', title: 'GPT-5 new features release date' },
    { url: 'https://a.com/2', title: 'GPT-5 new features release date specs' }, // 高度相似
    { url: 'https://b.com/3', title: 'completely different topic weather' },
  ];
  const keep = dedupIndices(items, { jaccardThreshold: 0.6 });
  assert.equal(keep.length, 2);
});

test('dedupIndices 按 embedding 相似度去重', () => {
  // 两个接近相同的向量 + 一个不同的
  const items = [
    { url: 'https://a.com/1', title: 'A', embedding: [1, 0, 0] },
    { url: 'https://a.com/2', title: 'B', embedding: [0.99, 0.01, 0.01] },
    { url: 'https://a.com/3', title: 'C', embedding: [0, 1, 0] },
  ];
  const keep = dedupIndices(items, { embThreshold: 0.75 });
  assert.equal(keep.length, 2);
});
