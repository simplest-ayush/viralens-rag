import { EMBEDDING_DIMENSIONS } from '../../config/env';
import { REFUSAL_MESSAGE } from '../prompt';
import type { AiProvider, ChatMessage } from './provider';

/**
 * Deterministic, dependency-free provider used by the automated tests and for
 * running the app without an OpenAI key (AI_PROVIDER=local).
 *
 *  - Embeddings: hashed bag-of-words vectors (the "hashing trick"). Texts that
 *    share vocabulary get a high cosine similarity, so pgvector retrieval
 *    behaves realistically — just lexically rather than semantically.
 *  - Chat: extractive. It never writes prose of its own; it quotes the
 *    retrieved sentences that best match the question and cites them.
 *
 * It is NOT a substitute for a real LLM; it exists so the whole pipeline
 * (ingest -> pgvector -> retrieve -> stream -> cite) can run end-to-end offline.
 */

const STOP_WORDS = new Set(
  `a an and are as at be but by do does for from has have how i if in into is it its of on or our so than that the
   their them then there these they this to was we were what when where which who why will with you your about can
   could should would not no yes all any each more most other some such only own same too very s t just also may
   say says said document documents`.split(/\s+/),
);

function stem(word: string): string {
  if (word.length > 7 && word.endsWith('ation')) return word.slice(0, -5);
  if (word.length > 6 && word.endsWith('ate')) return word.slice(0, -3);
  if (word.length > 5 && word.endsWith('ing')) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith('ed')) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith('es')) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith('s') && !word.endsWith('ss')) return word.slice(0, -1);
  return word;
}

export function terms(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9]+/g) ?? []).filter((word) => word.length > 1 && !STOP_WORDS.has(word)).map(stem);
}

function fnv1a(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

export function hashEmbedding(text: string, dimensions = EMBEDDING_DIMENSIONS): number[] {
  const counts = new Map<string, number>();
  for (const term of terms(text)) counts.set(term, (counts.get(term) ?? 0) + 1);

  const vector = new Array<number>(dimensions).fill(0);
  for (const [term, count] of counts) {
    const hash = fnv1a(term);
    const sign = fnv1a(`${term}#`) & 1 ? 1 : -1;
    vector[hash % dimensions]! += sign * (1 + Math.log(count));
  }
  let norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (norm === 0) {
    // Cosine distance is undefined for the zero vector.
    vector[0] = 1;
    norm = 1;
  }
  return vector.map((value) => value / norm);
}

interface SourceBlock {
  id: string;
  text: string;
}

function parsePrompt(messages: ChatMessage[]): { question: string; sources: SourceBlock[] } {
  const prompt = [...messages].reverse().find((message) => message.role === 'user')?.content ?? '';
  const sources: SourceBlock[] = [];
  for (const match of prompt.matchAll(/<source id="(S\d+)"[^>]*>\n([\s\S]*?)\n<\/source>/g)) {
    sources.push({ id: match[1]!, text: match[2]! });
  }
  const question = prompt.slice(prompt.lastIndexOf('Question:') + 'Question:'.length).trim();
  return { question, sources };
}

function extractiveAnswer(question: string, sources: SourceBlock[]): string {
  const questionTerms = new Set(terms(question));
  const candidates: { id: string; sentence: string; score: number }[] = [];

  for (const source of sources) {
    for (const raw of source.text.split(/(?<=[.!?])\s+|\n{2,}/)) {
      const sentence = raw.replace(/\s+/g, ' ').trim();
      if (sentence.length < 30) continue; // skip headings and fragments
      const sentenceTerms = new Set(terms(sentence));
      let overlap = 0;
      for (const term of questionTerms) if (sentenceTerms.has(term)) overlap++;
      if (overlap > 0) candidates.push({ id: source.id, sentence: sentence.slice(0, 400), score: overlap / Math.sqrt(sentenceTerms.size) });
    }
  }
  if (candidates.length === 0) return REFUSAL_MESSAGE;

  const best = candidates.sort((a, b) => b.score - a.score).slice(0, 4);
  const bullets = best.map((item) => `- "${item.sentence}" [${item.id}]`).join('\n');
  return `Here is what your documents say (direct quotes):\n\n${bullets}\n\n*Offline extractive mode — no language model was used. Set \`OPENAI_API_KEY\` for generated answers.*`;
}

export class LocalAiProvider implements AiProvider {
  readonly name = 'local';
  readonly embeddingModel = 'local-hash-v1';

  constructor(private readonly tokenDelayMs = process.env.NODE_ENV === 'test' ? 0 : 12) {}

  async embed(texts: string[]): Promise<number[][]> {
    return texts.map((text) => hashEmbedding(text));
  }

  async *streamChat(messages: ChatMessage[], options: { signal?: AbortSignal } = {}): AsyncIterable<string> {
    const { question, sources } = parsePrompt(messages);
    const answer = extractiveAnswer(question, sources);
    for (const token of answer.match(/\S+\s*/g) ?? []) {
      if (options.signal?.aborted) return;
      if (this.tokenDelayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.tokenDelayMs));
      yield token;
    }
  }
}
