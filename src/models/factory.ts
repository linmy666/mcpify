/**
 模型工厂。根据 loadConfig() 的 provider 字段构造对应的 LLM / Embedding 实例。
 新增 provider 只需在这里加一个分支。
 */
import { loadConfig } from '../config';
import BaseLLM from './base/llm';
import BaseEmbedding from './base/embedding';
import { createOpenAILLM, createOpenAIEmbedding } from './providers/openai';
import { createOllamaLLM, createOllamaEmbedding } from './providers/ollama';

export function createLLM(): BaseLLM<any> {
  const cfg = loadConfig();
  if (cfg.llm.provider === 'ollama') {
    return createOllamaLLM({ baseURL: cfg.llm.baseURL, model: cfg.llm.model });
  }
  return createOpenAILLM({
    apiKey: cfg.llm.apiKey,
    baseURL: cfg.llm.baseURL,
    model: cfg.llm.model,
  });
}

export function createEmbedding(): BaseEmbedding<any> {
  const cfg = loadConfig();
  if (cfg.embedding.provider === 'ollama') {
    return createOllamaEmbedding({
      baseURL: cfg.embedding.baseURL,
      model: cfg.embedding.model,
    });
  }
  return createOpenAIEmbedding({
    apiKey: cfg.embedding.apiKey,
    baseURL: cfg.embedding.baseURL,
    model: cfg.embedding.model,
  });
}
