import { z } from 'zod';
import { Prisma, prisma } from '@viral-lens/database';
import { badRequest, notFound } from '../utils/errors';
import { filterOwnedDocumentIds } from './document.service';

const documentIds = z.array(z.string().min(1).max(64)).max(50);

export const createConversationSchema = z.object({
  title: z.string().trim().min(1).max(120).optional(),
  documentIds: documentIds.optional(),
});

export const updateConversationSchema = z
  .object({
    title: z.string().trim().min(1, 'Title cannot be empty').max(120).optional(),
    documentIds: documentIds.optional(),
  })
  .refine((value) => value.title !== undefined || value.documentIds !== undefined, { message: 'Nothing to update' });

export function serializeConversation(conversation: Prisma.ConversationGetPayload<object>) {
  return {
    id: conversation.id,
    title: conversation.title,
    documentIds: conversation.documentIds,
    createdAt: conversation.createdAt,
    updatedAt: conversation.updatedAt,
  };
}

export function serializeMessage(message: Prisma.MessageGetPayload<object>) {
  return {
    id: message.id,
    conversationId: message.conversationId,
    role: message.role === 'USER' ? ('user' as const) : ('assistant' as const),
    content: message.content,
    citations: (message.citations as unknown[] | null) ?? [],
    attachments: (message.attachments as unknown[] | null) ?? [],
    status: message.status,
    createdAt: message.createdAt,
  };
}

/** A document scope may only contain documents the user owns. */
export async function assertOwnedDocuments(userId: string, ids: string[]): Promise<string[]> {
  const unique = [...new Set(ids)];
  const owned = await filterOwnedDocumentIds(userId, unique);
  if (owned.length !== unique.length) throw badRequest('One or more selected documents do not exist.');
  return unique;
}

export async function findOwnedConversation(userId: string, conversationId: string) {
  const conversation = await prisma.conversation.findFirst({ where: { id: conversationId, userId } });
  if (!conversation) throw notFound('Conversation');
  return conversation;
}

export async function createConversation(userId: string, input: z.infer<typeof createConversationSchema>) {
  const ids = input.documentIds ? await assertOwnedDocuments(userId, input.documentIds) : [];
  const conversation = await prisma.conversation.create({
    data: { userId, title: input.title ?? 'New conversation', documentIds: ids },
  });
  return serializeConversation(conversation);
}

export async function listConversations(userId: string) {
  const conversations = await prisma.conversation.findMany({
    where: { userId },
    orderBy: { updatedAt: 'desc' },
    take: 100,
  });
  return conversations.map(serializeConversation);
}

export async function listMessages(userId: string, conversationId: string) {
  await findOwnedConversation(userId, conversationId);
  const messages = await prisma.message.findMany({
    where: { conversationId, userId },
    orderBy: { createdAt: 'asc' },
  });
  return messages.map(serializeMessage);
}

export async function getConversation(userId: string, conversationId: string) {
  const conversation = await findOwnedConversation(userId, conversationId);
  return { ...serializeConversation(conversation), messages: await listMessages(userId, conversationId) };
}

export async function updateConversation(userId: string, conversationId: string, input: z.infer<typeof updateConversationSchema>) {
  await findOwnedConversation(userId, conversationId);
  const ids = input.documentIds ? await assertOwnedDocuments(userId, input.documentIds) : undefined;
  const conversation = await prisma.conversation.update({
    where: { id: conversationId },
    data: { ...(input.title !== undefined ? { title: input.title } : {}), ...(ids ? { documentIds: ids } : {}) },
  });
  return serializeConversation(conversation);
}

/** Messages are removed with the conversation (ON DELETE CASCADE). */
export async function deleteConversation(userId: string, conversationId: string) {
  const deleted = await prisma.conversation.deleteMany({ where: { id: conversationId, userId } });
  if (deleted.count === 0) throw notFound('Conversation');
}
