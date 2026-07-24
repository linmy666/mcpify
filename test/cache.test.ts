/**
 ResultCache 单测：LRU 淘汰、TTL 过期、cacheKey 规范化。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ResultCache, cacheKey } from '../src/core/cache';

test('set/get 基本存取', () => {
  const c = new ResultCache<string>(10, 60000);
  c.set('k', 'v');
  assert.equal(c.get('k'), 'v');
});

test('TTL 过期后返回 undefined', async () => {
  const c = new ResultCache<string>(10, 10); // 10ms TTL
  c.set('k', 'v');
  assert.equal(c.get('k'), 'v');
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(c.get('k'), undefined);
});

test('LRU 超容量淘汰最旧', () => {
  const c = new ResultCache<number>(2, 60000);
  c.set('a', 1);
  c.set('b', 2);
  c.set('c', 3); // a 应被淘汰
  assert.equal(c.get('a'), undefined);
  assert.equal(c.get('b'), 2);
  assert.equal(c.get('c'), 3);
});

test('LRU 访问后移到末尾（不被优先淘汰）', () => {
  const c = new ResultCache<number>(2, 60000);
  c.set('a', 1);
  c.set('b', 2);
  c.get('a'); // a 移到末尾
  c.set('c', 3); // 现在 b 最旧，应淘汰 b
  assert.equal(c.get('a'), 1);
  assert.equal(c.get('b'), undefined);
});

test('clear 清空', () => {
  const c = new ResultCache<string>(10, 60000);
  c.set('k', 'v');
  c.clear();
  assert.equal(c.size, 0);
  assert.equal(c.get('k'), undefined);
});

test('cacheKey 规范化：大小写与空白', () => {
  const k1 = cacheKey('  Hello   World  ', 'web', 'deep');
  const k2 = cacheKey('hello world', 'web', 'deep');
  assert.equal(k1, k2);
});

test('cacheKey 不同 source 不同', () => {
  assert.notEqual(
    cacheKey('q', 'web', 'deep'),
    cacheKey('q', 'academic', 'deep'),
  );
});

test('TTL=0 时禁用缓存', () => {
  const c = new ResultCache<string>(10, 0);
  c.set('k', 'v');
  assert.equal(c.get('k'), undefined);
});
