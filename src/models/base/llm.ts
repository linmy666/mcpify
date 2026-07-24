/**
 LLM 抽象基类。visitproject 的 researcher 循环、picker、extractor 都依赖这套接口。
 只保留实际用到的方法：generateText / streamText / generateObject。
 */
import {
  GenerateObjectInput,
  GenerateTextInput,
  GenerateTextOutput,
  StreamTextOutput,
} from '../../types';

export abstract class BaseLLM<CONFIG> {
  constructor(protected config: CONFIG) {}
  abstract generateText(input: GenerateTextInput): Promise<GenerateTextOutput>;
  abstract streamText(input: GenerateTextInput): AsyncGenerator<StreamTextOutput>;
  abstract generateObject<T>(input: GenerateObjectInput): Promise<T>;
}

export default BaseLLM;
