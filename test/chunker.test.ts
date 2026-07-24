/**
 splitText / getTokenCount 单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { splitText, getTokenCount } from '../src/utils/chunker';

test('空文本返回空数组', () => {
  assert.deepEqual(splitText(''), []);
  assert.deepEqual(splitText('   '), []);
});

test('短文本作为单个 chunk 返回', () => {
  const chunks = splitText('hello world', 100, 10);
  assert.equal(chunks.length, 1);
  assert.ok(chunks[0].includes('hello'));
});

test('长文本被切成多块', () => {
  // 造一个明显超过 maxTokens 的文本
  const sentences = Array.from({ length: 50 }, (_, i) => `This is sentence number ${i}. `);
  const text = sentences.join('');
  const chunks = splitText(text, 30, 5);
  assert.ok(chunks.length > 1, '应该切成多块');
  // 拼接后内容应覆盖原文的关键片段
  const joined = chunks.join('');
  assert.ok(joined.includes('sentence number 0'));
  assert.ok(joined.includes('sentence number 49'));
});

test('getTokenCount 对非空文本返回正数', () => {
  assert.ok(getTokenCount('hello world this is a test') > 0);
});

test('getTokenCount 对空文本返回 0', () => {
  assert.equal(getTokenCount(''), 0);
});
