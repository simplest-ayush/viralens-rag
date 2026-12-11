import OpenAI from 'openai';
import { EMBEDDING_DIMENSIONS } from '../../config/env';
import type { AiProvider, ChatMessage } from './provider';

const EMBEDDING_BATCH_SIZE = 64;

export interface OpenAiProviderOptions {
  apiKey: string;
  chatModel: string;
  embeddingModel: string;
  temperature?: number;
  /** Injectable for tests. */
  client?: OpenAI;
}

export class OpenAiProvider implements AiProvider {
  readonly name = 'openai';
  readonly embeddingModel: string;
  private readonly client: OpenAI;

  constructor(private readonly options: OpenAiProviderOptions) {
    this.embeddingModel = options.embeddingModel;
    // The SDK retries 429s / 5xx / network errors with exponential backoff.
    this.client = options.client ?? new OpenAI({ apiKey: options.apiKey, maxRetries: 3, timeout: 60_000 });
  }

  async embed(texts: string[]): Promise<number[][]> {
    const vectors: number[][] = [];
    for (let start = 0; start < texts.length; start += EMBEDDING_BATCH_SIZE) {
      const batch = texts.slice(start, start + EMBEDDING_BATCH_SIZE);
      const response = await this.client.embeddings.create({
        model: this.embeddingModel,
        input: batch,
        encoding_format: 'float',
        // text-embedding-3-* can be shortened; pin the width to the pgvector column.
        ...(this.embeddingModel.startsWith('text-embedding-3') ? { dimensions: EMBEDDING_DIMENSIONS } : {}),
      });
      const ordered = [...response.data].sort((a, b) => a.index - b.index);
      if (ordered.length !== batch.length) throw new Error('Embedding API returned an unexpected number of vectors');
      for (const item of ordered) {
        if (item.embedding.length !== EMBEDDING_DIMENSIONS) {
          throw new Error(
            `Embedding model "${this.embeddingModel}" returned ${item.embedding.length} dimensions; the database expects ${EMBEDDING_DIMENSIONS}.`,
          );
        }
        vectors.push(item.embedding);
      }
    }
    return vectors;
  }

  async complete(messages: ChatMessage[]): Promise<string> {
    const response = await this.client.chat.completions.create({
      model: this.options.chatModel,
      messages,
      ...(this.options.temperature !== undefined ? { temperature: this.options.temperature } : {}),
    });
    return response.choices[0]?.message?.content ?? '';
  }

  async *streamChat(messages: ChatMessage[], options: { signal?: AbortSignal } = {}): AsyncIterable<string> {
    const stream = await this.client.chat.completions.create(
      {
        model: this.options.chatModel,
        messages,
        stream: true,
        ...(this.options.temperature !== undefined ? { temperature: this.options.temperature } : {}),
      },
      { signal: options.signal },
    );
    for await (const part of stream) {
      const delta = part.choices[0]?.delta?.content;
      if (delta) yield delta;
    }
  }
}
