/**
 CJK tokenizer 单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cjkTokenize, cjkProcessTerm } from '../src/indexer/tokenizer';

test('中文按单字切分', () => {
  const tokens = cjkTokenize('人工智能技术');
  assert.deepEqual(tokens, ['人', '工', '智', '能', '技', '术']);
});

test('英文按空格/标点切分 + 小写化', () => {
  const tokens = cjkTokenize('Hello WORLD foo-bar');
  assert.ok(tokens.includes('hello'));
  assert.ok(tokens.includes('world'));
  assert.ok(tokens.includes('foo'));
  assert.ok(tokens.includes('bar'));
});

test('中英混排', () => {
  const tokens = cjkTokenize('GPT-5的能力怎么样');
  assert.ok(tokens.includes('gpt'));
  assert.ok(tokens.includes('5'));
  assert.ok(tokens.includes('能'));
  assert.ok(tokens.includes('力'));
});

test('空字符串返回空数组', () => {
  assert.deepEqual(cjkTokenize(''), []);
});

test('纯标点被过滤', () => {
  const tokens = cjkTokenize('!!! ??? ...');
  assert.deepEqual(tokens, []);
});

test('数字保留', () => {
  const tokens = cjkTokenize('version 123 test');
  assert.ok(tokens.includes('123'));
  assert.ok(tokens.includes('test'));
});

test('cjkProcessTerm 小写化', () => {
  assert.equal(cjkProcessTerm('Hello'), 'hello');
  assert.equal(cjkProcessTerm('中'), '中');
});

test('日文假名单字切分', () => {
  const tokens = cjkTokenize('GPTの機能');
  assert.ok(tokens.includes('の'));
  assert.ok(tokens.includes('機'));
  assert.ok(tokens.includes('能')); // 機能的"能"是汉字，会被单字切
  assert.ok(tokens.includes('gpt'));
});
