/**
 截断单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { truncateContent } from '../src/utils/truncate';

test('短文本不截断', () => {
  assert.equal(truncateContent('short'), 'short');
});

test('超长文本截断到上限', () => {
  const long = 'a'.repeat(3000);
  const out = truncateContent(long, 1000);
  assert.ok(out.length < long.length);
  assert.ok(out.includes('已截断'));
  assert.ok(out.includes('3000'));
});

test('刚好等于上限不截断', () => {
  const exact = 'a'.repeat(1000);
  assert.equal(truncateContent(exact, 1000), exact);
});

test('默认上限 2000', () => {
  const long = 'a'.repeat(3000);
  const out = truncateContent(long);
  assert.ok(out.includes('已截断'));
});
