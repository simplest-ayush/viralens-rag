import type { Request, Response } from 'express';
import { z } from 'zod';
import { currentUser } from '../middleware/auth';
import * as chat from '../services/chat.service';
import { listMessages } from '../services/conversation.service';

/**
 * POST /api/chat — answers with a Server-Sent Events stream:
 *   event: meta     { conversation, userMessage }
 *   event: sources  { sources[] }            (what retrieval returned)
 *   event: token    { text }                 (repeated)
 *   event: done     { assistantMessage, status } | event: error { message }
 * Closing the connection (the "Stop" button) aborts generation upstream.
 */
export async function send(req: Request, res: Response) {
  const user = currentUser(req);
  const input = chat.chatSchema.parse(req.body);
  const turn = await chat.prepareTurn(user.id, input);

  res.writeHead(200, {
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no',
  });

  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abort.abort();
  });

  const sendEvent: chat.SendEvent = (event, data) => {
    if (!res.writableEnded && !res.destroyed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };

  await chat.runTurn(turn, sendEvent, abort.signal);
  if (!res.writableEnded) res.end();
}

const params = z.object({ conversationId: z.string().min(1).max(64) });

export async function messages(req: Request, res: Response) {
  const { conversationId } = params.parse(req.params);
  res.json({ messages: await listMessages(currentUser(req).id, conversationId) });
}
