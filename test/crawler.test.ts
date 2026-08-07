/**
 crawler URL 过滤单测（纯函数，不依赖网络）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isSameDomain, isCrawlableURL } from '../src/indexer/crawler';

test('isSameDomain 同域', () => {
  assert.ok(isSameDomain('https://a.com/x', 'https://a.com/y'));
  assert.ok(isSameDomain('https://a.com', 'https://a.com/'));
});

test('isSameDomain 跨域', () => {
  assert.equal(isSameDomain('https://a.com', 'https://b.com'), false);
  assert.equal(isSameDomain('http://a.com', 'https://a.com'), false); // 协议不同
});

test('isSameDomain 非法 URL', () => {
  assert.equal(isSameDomain('not a url', 'https://a.com'), false);
});

test('isCrawlableURL http/https 通过', () => {
  assert.ok(isCrawlableURL('https://example.com/page'));
  assert.ok(isCrawlableURL('http://example.com/page'));
});

test('isCrawlableURL 排除非页面资源', () => {
  assert.equal(isCrawlableURL('https://a.com/img.png'), false);
  assert.equal(isCrawlableURL('https://a.com/style.css'), false);
  assert.equal(isCrawlableURL('https://a.com/script.js'), false);
  assert.equal(isCrawlableURL('https://a.com/doc.pdf'), false);
  assert.equal(isCrawlableURL('https://a.com/video.mp4'), false);
});

test('isCrawlableURL 排除特殊 scheme', () => {
  assert.equal(isCrawlableURL('mailto:a@b.com'), false);
  assert.equal(isCrawlableURL('javascript:void(0)'), false);
  assert.equal(isCrawlableURL('tel:+123'), false);
});

test('isCrawlableURL 空和相对路径', () => {
  assert.equal(isCrawlableURL(''), false);
  assert.equal(isCrawlableURL('/relative/path'), false);
  assert.equal(isCrawlableURL('#anchor'), false);
});

test('isCrawlableURL 带查询参数的页面通过', () => {
  assert.ok(isCrawlableURL('https://a.com/page?id=1&ref=x'));
});
