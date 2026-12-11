import { Router } from 'express';
import * as controller from '../controllers/document.controller';
import { requireAuth } from '../middleware/auth';
import { uploadLimiter } from '../middleware/rateLimit';
import { MAX_FILES_PER_UPLOAD, upload } from '../middleware/upload';

export const documentRouter = Router();

// Authentication runs before the multipart parser: anonymous uploads are rejected unread.
documentRouter.use(requireAuth);

documentRouter.post('/upload', uploadLimiter, upload.array('files', MAX_FILES_PER_UPLOAD), controller.upload);
documentRouter.get('/', controller.list);
documentRouter.get('/:id', controller.get);
documentRouter.delete('/:id', controller.remove);
documentRouter.post('/:id/replace', uploadLimiter, upload.single('file'), controller.replace);
documentRouter.post('/:id/retry', uploadLimiter, controller.retry);
documentRouter.get('/:id/status', controller.status);
documentRouter.get('/:id/versions', controller.versions);
documentRouter.post('/:id/versions/:versionId/activate', controller.activateVersion);
documentRouter.get('/:id/file', controller.file);
