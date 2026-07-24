/**
 Ollama provider（本地模型，零成本、零延迟、隐私友好）。
 当 MadCop 或其他客户端用本地 Ollama 时，researcher 和 embedding 都走这里。
 */
import z from 'zod';
import crypto from 'crypto';
import { Ollama, Tool as OllamaTool, Message as OllamaMessage } from 'ollama';
import BaseLLM from '../base/llm';
import BaseEmbedding from '../base/embedding';
import {
  ChatMessage,
  GenerateObjectInput,
  GenerateTextInput,
  GenerateTextOutput,
  StreamTextOutput,
  ToolCall,
  VisitTool,
} from '../../types';

interface OllamaConfig {
  baseURL: string;
  model: string;
}

// reasoning 模型需要关闭 thinking 字段
const REASONING_MODELS = [
  'gpt-oss', 'deepseek-r1', 'qwen3', 'deepseek-v3.1',
  'magistral', 'nemotron-3', 'nemotron-cascade-2', 'glm-4.7-flash',
];

class OllamaLLM extends BaseLLM<OllamaConfig> {
  private client: Ollama;

  constructor(config: OllamaConfig) {
    super(config);
    this.client = new Ollama({ host: config.baseURL || 'http://localhost:11434' });
  }

  private toOllamaMessages(messages: ChatMessage[]): OllamaMessage[] {
    return messages.map((msg) => {
      if (msg.role === 'tool') {
        return { role: 'tool', tool_name: msg.name, content: msg.content } as OllamaMessage;
      }
      if (msg.role === 'assistant') {
        return {
          role: 'assistant',
          content: msg.content,
          tool_calls:
            msg.tool_calls?.map((tc: ToolCall, i: number) => ({
              function: { index: i, name: tc.name, arguments: tc.arguments },
            })) || [],
        } as OllamaMessage;
      }
      return msg as OllamaMessage;
    });
  }

  private toOllamaTools(tools?: VisitTool[]): OllamaTool[] | undefined {
    if (!tools || tools.length === 0) return undefined;
    return tools.map((tool) => ({
      type: 'function',
      function: {
        name: tool.name,
        description: tool.description,
        parameters: z.toJSONSchema(tool.schema).properties,
      },
    }));
  }

  private isReasoning(): boolean {
    return REASONING_MODELS.some((m) => this.config.model.includes(m));
  }

  async generateText(input: GenerateTextInput): Promise<GenerateTextOutput> {
    const res = await this.client.chat({
      model: this.config.model,
      messages: this.toOllamaMessages(input.messages),
      tools: this.toOllamaTools(input.tools),
      ...(this.isReasoning() ? { think: false } : {}),
      options: { num_ctx: 32000 },
    });
    return {
      content: res.message.content,
      toolCalls:
        res.message.tool_calls?.map((tc) => ({
          id: crypto.randomUUID(),
          name: tc.function.name,
          arguments: tc.function.arguments,
        })) ?? [],
    };
  }

  async *streamText(input: GenerateTextInput): AsyncGenerator<StreamTextOutput> {
    const stream = await this.client.chat({
      model: this.config.model,
      messages: this.toOllamaMessages(input.messages),
      tools: this.toOllamaTools(input.tools),
      stream: true,
      ...(this.isReasoning() ? { think: false } : {}),
      options: { num_ctx: 32000 },
    });

    for await (const chunk of stream) {
      yield {
        contentChunk: chunk.message.content,
        toolCallChunk:
          chunk.message.tool_calls?.map((tc, i) => ({
            id: crypto
              .createHash('sha256')
              .update(`${i}-${tc.function.name}`)
              .digest('hex'),
            name: tc.function.name,
            arguments: tc.function.arguments,
          })) ?? [],
        done: chunk.done,
      };
    }
  }

  async generateObject<T>(input: GenerateObjectInput): Promise<T> {
    const res = await this.client.chat({
      model: this.config.model,
      messages: this.toOllamaMessages(input.messages),
      format: z.toJSONSchema(input.schema),
      ...(this.isReasoning() ? { think: false } : {}),
      options: { num_ctx: 32000 },
    });
    try {
      return input.schema.parse(JSON.parse(res.message.content || '{}')) as T;
    } catch (err) {
      throw new Error(`Ollama 对象响应解析失败: ${err}`);
    }
  }
}

class OllamaEmbedding extends BaseEmbedding<OllamaConfig> {
  private client: Ollama;

  constructor(config: OllamaConfig) {
    super(config);
    this.client = new Ollama({ host: config.baseURL || 'http://localhost:11434' });
  }

  async embedText(texts: string[]): Promise<number[][]> {
    const res = await this.client.embed({ input: texts, model: this.config.model });
    return res.embeddings;
  }
}

export function createOllamaLLM(config: OllamaConfig): OllamaLLM {
  return new OllamaLLM(config);
}

export function createOllamaEmbedding(config: OllamaConfig): OllamaEmbedding {
  return new OllamaEmbedding(config);
}
