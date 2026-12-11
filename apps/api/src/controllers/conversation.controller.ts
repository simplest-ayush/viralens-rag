import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../middleware/auth';
import * as conversations from '../services/conversation.service';

const idParam = z.object({ id: z.string().min(1).max(64) });

export async function create(req: Request, res: Response) {
  const input = conversations.createConversationSchema.parse(req.body ?? {});
  res.status(201).json({ conversation: await conversations.createConversation(currentUser(req).id, input) });
}

export async function list(req: Request, res: Response) {
  res.json({ conversations: await conversations.listConversations(currentUser(req).id) });
}

export async function get(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  res.json({ conversation: await conversations.getConversation(currentUser(req).id, id) });
}

export async function update(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  const input = conversations.updateConversationSchema.parse(req.body);
  res.json({ conversation: await conversations.updateConversation(currentUser(req).id, id, input) });
}

export async function remove(req: Request, res: Response) {
  const { id } = idParam.parse(req.params);
  await conversations.deleteConversation(currentUser(req).id, id);
  res.status(204).end();
}
