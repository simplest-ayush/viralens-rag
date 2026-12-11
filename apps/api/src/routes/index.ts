import { Router } from 'express';
import * as chatController from '../controllers/chat.controller';
import * as conversationController from '../controllers/conversation.controller';
import * as sourceController from '../controllers/source.controller';
import { requireAuth } from '../middleware/auth';
import { chatLimiter } from '../middleware/rateLimit';
import { authRouter } from './auth.routes';
import { documentRouter } from './document.routes';

export const apiRouter = Router();

apiRouter.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

apiRouter.use('/auth', authRouter);
apiRouter.use('/documents', documentRouter);

const conversationRouter = Router();
conversationRouter.use(requireAuth);
conversationRouter.post('/', conversationController.create);
conversationRouter.get('/', conversationController.list);
conversationRouter.get('/:id', conversationController.get);
conversationRouter.patch('/:id', conversationController.update);
conversationRouter.delete('/:id', conversationController.remove);
apiRouter.use('/conversations', conversationRouter);

const chatRouter = Router();
chatRouter.use(requireAuth);
chatRouter.post('/', chatLimiter, chatController.send);
chatRouter.get('/:conversationId/messages', chatController.messages);
apiRouter.use('/chat', chatRouter);

apiRouter.get('/sources/:chunkId', requireAuth, sourceController.get);
