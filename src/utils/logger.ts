/**
 结构化日志。全走 stderr（不污染 stdio 的 MCP 消息）。
 级别由 LOG_LEVEL 环境变量控制（debug/info/warn/error），默认 info。
 带时间戳、模块名、级别，便于生产定位。
 */
type Level = 'debug' | 'info' | 'warn' | 'error';
const LEVEL_ORDER: Record<Level, number> = { debug: 10, info: 20, warn: 30, error: 40 };

const currentLevel: Level =
  (process.env.LOG_LEVEL as Level) in LEVEL_ORDER
    ? (process.env.LOG_LEVEL as Level)
    : 'info';

function fmt(level: Level, module: string, msg: string, extra?: unknown): string {
  const ts = new Date().toISOString();
  const base = `${ts} [${level.toUpperCase()}] [${module}] ${msg}`;
  if (extra === undefined) return base;
  try {
    return `${base} ${JSON.stringify(extra)}`;
  } catch {
    return `${base} [unserializable]`;
  }
}

export function createLogger(module: string) {
  return {
    debug: (msg: string, extra?: unknown) => {
      if (LEVEL_ORDER[currentLevel] <= LEVEL_ORDER.debug)
        process.stderr.write(fmt('debug', module, msg, extra) + '\n');
    },
    info: (msg: string, extra?: unknown) => {
      if (LEVEL_ORDER[currentLevel] <= LEVEL_ORDER.info)
        process.stderr.write(fmt('info', module, msg, extra) + '\n');
    },
    warn: (msg: string, extra?: unknown) => {
      if (LEVEL_ORDER[currentLevel] <= LEVEL_ORDER.warn)
        process.stderr.write(fmt('warn', module, msg, extra) + '\n');
    },
    error: (msg: string, extra?: unknown) => {
      if (LEVEL_ORDER[currentLevel] <= LEVEL_ORDER.error)
        process.stderr.write(fmt('error', module, msg, extra) + '\n');
    },
  };
}

export const log = createLogger('visitproject');
