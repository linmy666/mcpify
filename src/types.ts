/**
 visitproject 共享类型。
 相比上游，这里移除了所有 UI block / session 相关类型，只保留搜索管线需要的纯数据。
 */

export interface Chunk {
  content: string;
  metadata: {
    title: string;
    url: string;
    /** 0-1，与 query 的相似度；quick 模式用于排序，deep 模式不填 */
    similarity?: number;
  };
}

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  id?: string;
  name?: string;
  tool_calls?: ToolCall[];
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, any>;
}

export interface GenerateOptions {
  temperature?: number;
  maxTokens?: number;
  topP?: number;
}

export interface GenerateTextInput {
  messages: ChatMessage[];
  tools?: VisitTool[];
  options?: GenerateOptions;
}

export interface GenerateTextOutput {
  content: string;
  toolCalls: ToolCall[];
}

export interface StreamTextOutput {
  contentChunk: string;
  toolCallChunk: ToolCall[];
  done?: boolean;
}

export interface GenerateObjectInput {
  schema: any; // zod schema
  messages: ChatMessage[];
  options?: GenerateOptions;
}

/** MCP 暴露给 LLM 的工具描述 */
export interface VisitTool {
  name: string;
  description: string;
  schema: any; // zod schema
}

/** search 工具的 source 参数 */
export type SearchSource = 'web' | 'academic' | 'discussions';

/** search 工具返回给调用方的单条结果 */
export interface SearchResult {
  title: string;
  url: string;
  content: string;
  score: number;
}

/** search 工具的入参 */
export interface SearchParams {
  query: string;
  source?: SearchSource;
  depth?: 'quick' | 'deep';
  maxResults?: number;
}
