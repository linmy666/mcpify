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

async function main() {
  const server = buildServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  // 日志走 stderr，不污染 stdio 的 MCP 消息
  console.error('[visitproject] MCP server 已启动，等待客户端连接...');
}

main().catch((err) => {
  console.error('[visitproject] 启动失败:', err);
  process.exit(1);
});
