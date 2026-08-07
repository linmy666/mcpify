/**
 语言检测单测。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { detectLanguage, searxngLanguage } from '../src/utils/lang';

test('中文检测', () => {
  assert.equal(detectLanguage('GPT-5.2 的能力怎么样'), 'zh');
  assert.equal(detectLanguage('你好世界'), 'zh');
});

test('英文检测', () => {
  assert.equal(detectLanguage('GPT-5.2 capabilities'), 'en');
});

test('日文检测', () => {
  assert.equal(detectLanguage('GPTの機能'), 'ja');
});

test('韩文检测', () => {
  assert.equal(detectLanguage('GPT 기능'), 'ko');
});

test('searxngLanguage 与 detectLanguage 一致', () => {
  assert.equal(searxngLanguage('测试中文'), 'zh');
});
