#!/usr/bin/env node
/**
 visitproject CLI。

 用法：
   node dist/cli.js index [--sources path] [--depth N] [--max-pages N]
     全量爬取 sources.json 里的数据源，建立本地索引。

 这是建索引的入口；搜索本身通过 MCP server（dist/index.js）对外提供。
 */
import { buildIndex } from './indexer/manager';
import { createLogger } from './utils/logger';

const logger = createLogger('cli');

function parseArgs(argv: string[]): Record<string, string> {
  const args: Record<string, string> = {};
  for (let i = 2; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[i + 1];
      if (val && !val.startsWith('--')) {
        args[key] = val;
        i++;
      } else {
        args[key] = 'true';
      }
    }
  }
  return args;
}

async function main() {
  const [command] = process.argv.slice(2);
  const args = parseArgs(process.argv);

  if (command === 'index') {
    logger.info('开始建索引...');
    const opts: { sourcesPath?: string; indexPath?: string } = {};
    if (args.sources) opts.sourcesPath = args.sources;
    // 注意：sources.json 里的 maxDepth/maxPages 是逐源配置；
    // CLI 的 --depth/--max-pages 只在 sources.json 不存在时作为默认模板用，
    // 当前实现优先用 sources.json，CLI 参数留作未来扩展占位。
    const result = await buildIndex(opts);
    console.log(JSON.stringify({ status: 'ok', ...result }, null, 2));
    process.exit(0);
  } else if (command === 'help' || !command) {
    console.log(`visitproject CLI

命令：
  index   全量爬取数据源并建立本地索引
          选项：--sources <path>  自定义数据源配置路径
                （数据源在 data/sources.json，每个源含 url/maxDepth/maxPages）

示例：
  npm run index
  node dist/cli.js index --sources ./my-sources.json

注意：
  搜索能力通过 MCP server（npm start）对外提供，不在 CLI 里。
  建完索引后，search 工具会自动优先查本地索引。`);
    process.exit(0);
  } else {
    console.error(`未知命令: ${command}。运行 'visitproject help' 查看用法。`);
    process.exit(1);
  }
}

main().catch((err) => {
  logger.error('CLI 执行失败', { err: (err as Error).message });
  process.exit(1);
});
