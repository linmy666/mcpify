/**
 OpenAI 兼容 provider（同时支持任何 OpenAI 协议的端点：DeepSeek、智谱、
 NVIDIA NIM、通义等）。
 提供 LLM 和 Embedding 两个实现，researcher 循环 / picker / extractor / 去重都走这里。
 */
import OpenAI from 'openai';
import { zodResponseFormat } from 'openai/helpers/zod';
import z from 'zod';
import BaseLLM from '../base/llm';
import BaseEmbedding from '../base/embedding';
import {
  ChatMessage,
  GenerateObjectInput,
  GenerateTextInput,
  GenerateTextOutput,
  StreamTextOutput,
  VisitTool,
} from '../../types';

interface OpenAIConfig {
  apiKey?: string;
  baseURL: string;
  model: string;
}

// ---------- LLM ----------
class OpenAILLM extends BaseLLM<OpenAIConfig> {
  private client: OpenAI;

  constructor(config: OpenAIConfig) {
    super(config);
    this.client = new OpenAI({
      apiKey: config.apiKey || 'unused',
      baseURL: config.baseURL,
    });
  }

  private toOpenAIMessages(messages: ChatMessage[]): any[] {
    return messages.map((msg) => {
      if (msg.role === 'tool') {
        return { role: 'tool', tool_call_id: msg.id, content: msg.content };
      }
      if (msg.role === 'assistant') {
        return {
          role: 'assistant',
          content: msg.content,
          ...(msg.tool_calls && msg.tool_calls.length > 0
            ? {
                tool_calls: msg.tool_calls.map((tc) => ({
                  id: tc.id,
                  type: 'function',
                  function: {
                    name: tc.name,
                    arguments: JSON.stringify(tc.arguments),
                  },
                })),
              }
            : {}),
        };
      }
      return msg;
    });
  }

  private toOpenAITools(tools?: VisitTool[]) {
    if (!tools || tools.length === 0) return undefined;
    return tools.map((tool) => ({
      type: 'function' as const,
      function: {
        name: tool.name,
        description: tool.description,
        parameters: z.toJSONSchema(tool.schema),
      },
    }));
  }

  async generateText(input: GenerateTextInput): Promise<GenerateTextOutput> {
    const response = await this.client.chat.completions.create({
      model: this.config.model,
      messages: this.toOpenAIMessages(input.messages),
      tools: this.toOpenAITools(input.tools),
    });

    if (!response.choices?.length) throw new Error('OpenAI 无响应');

    const choice = response.choices[0];
    return {
      content: choice.message.content || '',
      toolCalls:
        choice.message.tool_calls
          ?.map((tc) =>
            tc.type === 'function'
              ? {
                  name: tc.function.name,
                  id: tc.id,
                  arguments: JSON.parse(tc.function.arguments),
                }
              : null,
          )
          .filter((tc): tc is NonNullable<typeof tc> => tc !== null) ?? [],
    };
  }

  async *streamText(input: GenerateTextInput): AsyncGenerator<StreamTextOutput> {
    const stream = await this.client.chat.completions.create({
      model: this.config.model,
      messages: this.toOpenAIMessages(input.messages),
      tools: this.toOpenAITools(input.tools),
      stream: true,
    });

    // 按 index 累积 tool_call 的 arguments 字符串
    const pending: Record<number, { name: string; id: string; arguments: string }> = {};

    for await (const chunk of stream) {
      if (!chunk.choices?.length) continue;
      const delta = chunk.choices[0].delta;
      const toolCalls = delta.tool_calls;

      if (toolCalls) {
        for (const tc of toolCalls) {
          if (!pending[tc.index]) {
            pending[tc.index] = {
              name: tc.function?.name || '',
              id: tc.id || '',
              arguments: '',
            };
          }
          pending[tc.index].arguments += tc.function?.arguments || '';
          // 即便 JSON 还没闭合，也尽量 parse 出部分字段
          let parsedArgs: Record<string, any> = {};
          try {
            parsedArgs = JSON.parse(pending[tc.index].arguments || '{}');
          } catch {
            /* 等下一片再 parse */
          }
          yield {
            contentChunk: '',
            toolCallChunk: [
              {
                id: pending[tc.index].id,
                name: pending[tc.index].name,
                arguments: parsedArgs,
              },
            ],
            done: chunk.choices[0].finish_reason !== null,
          };
        }
      } else {
        yield {
          contentChunk: delta.content || '',
          toolCallChunk: [],
          done: chunk.choices[0].finish_reason !== null,
        };
      }
    }
  }

  async generateObject<T>(input: GenerateObjectInput): Promise<T> {
    const response = await this.client.chat.completions.parse({
      model: this.config.model,
      messages: this.toOpenAIMessages(input.messages),
      response_format: zodResponseFormat(input.schema, 'object'),
    });

    if (!response.choices?.length) throw new Error('OpenAI 无响应');

    const msg: any = response.choices[0].message;
    // 优先用 SDK 解析好的 parsed；兜底手动 parse content
    if (msg.parsed) {
      return msg.parsed as T;
    }
    const content = (msg.content || '{}').replace(/^```json\s*|\s*```$/g, '').trim();
    return JSON.parse(content) as T;
  }
}

// ---------- Embedding ----------
class OpenAIEmbedding extends BaseEmbedding<OpenAIConfig> {
  private client: OpenAI;

  constructor(config: OpenAIConfig) {
    super(config);
    this.client = new OpenAI({
      apiKey: config.apiKey || 'unused',
      baseURL: config.baseURL,
    });
  }

  async embedText(texts: string[]): Promise<number[][]> {
    const response = await this.client.embeddings.create({
      model: this.config.model,
      input: texts,
    });
    return response.data.map((d) => d.embedding);
  }
}

export function createOpenAILLM(config: OpenAIConfig): OpenAILLM {
  return new OpenAILLM(config);
}

export function createOpenAIEmbedding(config: OpenAIConfig): OpenAIEmbedding {
  return new OpenAIEmbedding(config);
}
