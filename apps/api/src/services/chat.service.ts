import { z } from 'zod';
import { prisma } from '@viral-lens/database';
import { errorMessage, logger } from '../utils/logger';
import { getAiProvider } from './ai/provider';
import { resolveCitations, toCitation } from './citations';
import {
  assertOwnedDocuments,
  findOwnedConversation,
  serializeConversation,
  serializeMessage,
} from './conversation.service';
import { buildChatMessages, buildGeneralMessages, REFUSAL_MESSAGE, type HistoryTurn } from './prompt';
import { loadWholeIfSmall, retrieve, type RetrievedChunk } from './retrieval.service';
import { env } from '../config/env';

/** Used when a document is sent without any text (like dropping a file into ChatGPT). */
export const DEFAULT_DOCUMENT_QUESTION =
  'Give a short summary of the attached document(s), then suggest a few questions I could ask about them.';

export const chatSchema = z
  .object({
  conversationId: z.string().min(1).max(64).optional(),
  message: z.string().trim().max(4000, 'Message is too long (max 4000 characters)').default(''),
  /** Documents attached together with this message. They join the chat and stay available for every later question. */
  documentIds: z.array(z.string().min(1).max(64)).max(50).optional(),
  })
  .refine((input) => input.message.length > 0 || (input.documentIds?.length ?? 0) > 0, {
    message: 'Message cannot be empty',
    path: ['message'],
  });

const HISTORY_TURNS = 6;
const HISTORY_CHARS_PER_TURN = 2000;

export type ChatEvent = 'meta' | 'sources' | 'token' | 'done' | 'error';
export type SendEvent = (event: ChatEvent, data: unknown) => void;

export interface PreparedTurn {
  userId: string;
  question: string;
  conversation: ReturnType<typeof serializeConversation>;
  userMessage: ReturnType<typeof serializeMessage>;
  documentIds: string[];
  history: HistoryTurn[];
}

function titleFrom(question: string): string {
  const text = question.replace(/\s+/g, ' ').trim();
  return text.length > 60 ? `${text.slice(0, 57).trimEnd()}…` : text;
}

/**
 * Everything that can fail with a normal HTTP error (404 conversation, 400 bad
 * document scope) happens here — before the response switches to a stream.
 */
export async function prepareTurn(userId: string, input: z.infer<typeof chatSchema>): Promise<PreparedTurn> {
  const attaching = input.documentIds ? await assertOwnedDocuments(userId, input.documentIds) : [];

  const firstName = input.message ? undefined : (await describeAttachments(userId, attaching))[0]?.name;
  const question = input.message || DEFAULT_DOCUMENT_QUESTION;

  let conversation = input.conversationId
    ? await findOwnedConversation(userId, input.conversationId)
    : await prisma.conversation.create({ data: { userId, title: titleFrom(input.message || firstName || 'New conversation'), documentIds: attaching } });

  // Only documents that are new to this chat are shown as attachments on the message.
  const newlyAttached = input.conversationId ? attaching.filter((id) => !conversation.documentIds.includes(id)) : attaching;
  const merged = [...new Set([...conversation.documentIds, ...attaching])];
  const attachments = await describeAttachments(userId, newlyAttached);

  const previous = await prisma.message.findMany({
    where: { conversationId: conversation.id, userId, status: { not: 'ERROR' }, content: { not: '' } },
    orderBy: { createdAt: 'desc' },
    take: HISTORY_TURNS,
  });

  const isFirstMessage = previous.length === 0;
  const [userMessage, updated] = await prisma.$transaction([
    prisma.message.create({
      data: { conversationId: conversation.id, userId, role: 'USER', content: input.message, attachments: attachments as unknown as object[] },
    }),
    prisma.conversation.update({
      where: { id: conversation.id },
      data: {
        updatedAt: new Date(),
        documentIds: merged,
        ...(isFirstMessage && conversation.title === 'New conversation' ? { title: titleFrom(input.message || firstName || 'New conversation') } : {}),
      },
    }),
  ]);
  conversation = updated;

  return {
    userId,
    question,
    conversation: serializeConversation(conversation),
    userMessage: serializeMessage(userMessage),
    documentIds: conversation.documentIds,
    history: previous.reverse().map((message) => ({
      role: message.role === 'USER' ? 'user' : 'assistant',
      content: message.content.slice(0, HISTORY_CHARS_PER_TURN),
    })),
  };
}

/** Snapshot of the attached documents for display on the user's message. */
async function describeAttachments(userId: string, documentIds: string[]) {
  if (documentIds.length === 0) return [];
  const documents = await prisma.document.findMany({
    where: { userId, id: { in: documentIds } },
    include: { versions: { orderBy: { version: 'desc' }, take: 1, select: { sizeBytes: true } } },
  });
  return documentIds.flatMap((id) => {
    const document = documents.find((item) => item.id === id);
    return document ? [{ id, name: document.name, fileType: document.fileType, sizeBytes: document.versions[0]?.sizeBytes ?? 0 }] : [];
  });
}

const REWRITE_PROMPT = `You turn the user's latest chat message into ONE standalone search query for finding passages in their documents.
- Use the conversation to resolve references such as "it", "that", "the second one", "so what is task 3?".
- Keep every name, number, identifier and technical term exactly as written.
- If the message is already self-contained, return it unchanged.
- Output only the query text: no quotes, no explanation, never an answer.`;

/**
 * Follow-ups ("and the second one?", "but task 6 is specified") mean nothing to a vector
 * search on their own. Rewrite them using the conversation. Falls back to the raw
 * question on any problem, and is skipped for first messages and offline providers.
 */
export async function standaloneQuery(question: string, history: HistoryTurn[]): Promise<string> {
  const ai = getAiProvider();
  if (history.length === 0 || !ai.complete) return question;
  try {
    const transcript = history
      .slice(-4)
      .map((turn) => `${turn.role === 'user' ? 'User' : 'Assistant'}: ${turn.content.replace(/\[S\d+\]/g, '').slice(0, 500)}`)
      .join('\n');
    const rewritten = (
      await ai.complete([
        { role: 'system', content: REWRITE_PROMPT },
        { role: 'user', content: `Conversation so far:\n${transcript}\n\nLatest message: ${question}\n\nStandalone search query:` },
      ])
    )
      .trim()
      .replace(/^["']|["']$/g, '');
    return rewritten && rewritten.length <= 400 ? rewritten : question;
  } catch (error) {
    logger.warn('Query rewrite failed, using the original question', { error: errorMessage(error) });
    return question;
  }
}

function upstreamErrorMessage(error: unknown): string {
  const status = (error as { status?: number } | undefined)?.status;
  if (status === 401 || status === 403) return 'The AI provider rejected the configured API key. Check OPENAI_API_KEY.';
  if (status === 429) return 'The AI provider is rate limiting requests or the quota is exhausted. Please try again shortly.';
  if (status === 404) return 'The configured AI model was not found. Check OPENAI_MODEL.';
  return 'The AI service is temporarily unavailable. Please try again.';
}

/**
 * Retrieve -> generate (streaming) -> verify citations -> persist.
 * Emits: meta, sources, token*, then done | error.
 */
export async function runTurn(turn: PreparedTurn, send: SendEvent, signal: AbortSignal): Promise<void> {
  send('meta', { conversation: turn.conversation, userMessage: turn.userMessage });

  let chunks: RetrievedChunk[] = [];
  let answer = '';
  let status: 'COMPLETE' | 'STOPPED' | 'ERROR' = 'COMPLETE';
  let failure: string | null = null;

  try {
    // A conversation only ever sees the documents attached to it. Never fall back to
    // "all of the user's documents": chats must stay independent of one another.
    if (turn.documentIds.length > 0) {
      chunks =
        (await loadWholeIfSmall({ userId: turn.userId, documentIds: turn.documentIds, maxTokens: env.FULL_CONTEXT_TOKENS })) ??
        (await retrieve({ userId: turn.userId, query: await standaloneQuery(turn.question, turn.history), documentIds: turn.documentIds }));
    }
    send('sources', { sources: chunks.map(toCitation) });

    if (turn.documentIds.length === 0) {
      // No documents in this chat: behave like a normal assistant. No retrieval, no citations.
      const messages = buildGeneralMessages({ question: turn.question, history: turn.history });
      for await (const delta of getAiProvider().streamChat(messages, { signal })) {
        if (signal.aborted) break;
        answer += delta;
        send('token', { text: delta });
      }
    } else if (chunks.length === 0) {
      // Nothing retrievable (no ready documents in scope): do not ask the model to guess.
      answer = REFUSAL_MESSAGE;
      send('token', { text: answer });
    } else {
      const messages = buildChatMessages({ question: turn.question, chunks, history: turn.history });
      for await (const delta of getAiProvider().streamChat(messages, { signal })) {
        if (signal.aborted) break;
        answer += delta;
        send('token', { text: delta });
      }
    }
    if (signal.aborted) status = 'STOPPED';
  } catch (error) {
    if (signal.aborted) {
      status = 'STOPPED';
    } else {
      status = 'ERROR';
      failure = upstreamErrorMessage(error);
      logger.error('Chat generation failed', { conversationId: turn.conversation.id, error: errorMessage(error) });
    }
  }

  // Persist whatever was produced — including partial answers the user stopped.
  const { content, citations } = resolveCitations(answer, chunks);
  let saved: ReturnType<typeof serializeMessage> | null = null;
  if (content.trim() || status === 'COMPLETE') {
    try {
      const message = await prisma.message.create({
        data: {
          conversationId: turn.conversation.id,
          userId: turn.userId,
          role: 'ASSISTANT',
          content,
          citations: citations as unknown as object[],
          status,
        },
      });
      saved = serializeMessage(message);
    } catch (error) {
      // e.g. the conversation was deleted while the answer was streaming.
      logger.warn('Could not save assistant message', { error: errorMessage(error) });
    }
  }

  if (status === 'ERROR') send('error', { message: failure, assistantMessage: saved });
  else send('done', { assistantMessage: saved, status });
}
