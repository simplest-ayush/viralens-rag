import { env } from '../../config/env';
import { LocalAiProvider } from './local';
import { OpenAiProvider } from './openai';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

/**
 * Everything the RAG pipeline needs from a model vendor. Swapping vendors (or
 * using the deterministic offline provider in tests) never touches the pipeline.
 */
export interface AiProvider {
  readonly name: string;
  /** Stored with every document version so vectors from different models are never compared. */
  readonly embeddingModel: string;
  embed(texts: string[]): Promise<number[][]>;
  streamChat(messages: ChatMessage[], options?: { signal?: AbortSignal }): AsyncIterable<string>;
  /** Optional single-shot completion, used to rewrite follow-up questions into standalone search queries. */
  complete?(messages: ChatMessage[]): Promise<string>;
}

let provider: AiProvider | undefined;

export function getAiProvider(): AiProvider {
  if (!provider) {
    provider =
      env.AI_PROVIDER === 'local'
        ? new LocalAiProvider()
        : new OpenAiProvider({
            apiKey: env.OPENAI_API_KEY!,
            chatModel: env.OPENAI_MODEL,
            embeddingModel: env.OPENAI_EMBEDDING_MODEL,
            temperature: env.OPENAI_TEMPERATURE,
          });
  }
  return provider;
}

/** Test seam. */
export function setAiProvider(next: AiProvider | undefined) {
  provider = next;
}
