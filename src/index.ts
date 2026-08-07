#!/usr/bin/env node
/**
 visitproject 入口。
 作为 MCP server 通过 stdio 与客户端通信。MadCop / ZCode / Claude Desktop 等
 MCP 客户端启动本进程后，即可获得 search / scrape 两个工具。

 用法：
   node dist/index.js

 依赖环境变量（见 .env.example）：
   SEARXNG_URL         SearXNG 地址（必需）
   LLM_PROVIDER        openai | ollama
   LLM_BASE_URL / LLM_API_KEY / LLM_MODEL
   EMBEDDING_PROVIDER  默认同 LLM_PROVIDER
   EMBEDDING_BASE_URL / EMBEDDING_API_KEY / EMBEDDING_MODEL
 */
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer } from './server';
import Scraper from './core/scraper';

async function main() {
  // 配置全局 HTTP 代理（Node fetch / undici 自动使用）
  const proxy = process.env.HTTPS_PROXY || process.env.HTTP_PROXY;
  if (proxy) {
    try {
      const { setGlobalDispatcher, ProxyAgent } = await import('undici');
      setGlobalDispatcher(new ProxyAgent(proxy));
      console.error(`[visitproject] 已启用代理: ${proxy}`);
    } catch {
      console.warn('[visitproject] undici 不可用，fetch 不会走代理');
    }
  }

  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);

  // 后台预热浏览器，让首次 deep 搜索无需等冷启动（失败不影响主流程）
  Scraper.warmUp().catch(() => undefined);

  // 日志走 stderr，不污染 stdio 的 MCP 消息
  console.error('[visitproject] MCP server 已启动，等待客户端连接...');

  // 优雅退出：收到信号时关掉浏览器，避免进程泄漏
  const shutdown = async (sig: string) => {
    console.error(`[visitproject] 收到 ${sig}，正在关闭...`);
    await Scraper.shutdown().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[visitproject] 启动失败:', err);
  process.exit(1);
});
