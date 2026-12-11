import cookieParser from 'cookie-parser';
import cors from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import { env } from './config/env';
import { errorHandler, notFoundHandler } from './middleware/error';
import { globalLimiter } from './middleware/rateLimit';
import { apiRouter } from './routes';
import { AppError } from './utils/errors';

/**
 * Defence in depth against CSRF on top of the SameSite=Lax cookie: a browser
 * always sends Origin on cross-origin state-changing requests, so reject any
 * that is not one of ours. (Non-browser clients send no Origin and carry no
 * ambient cookies.)
 */
function verifyOrigin(req: Request, _res: Response, next: NextFunction) {
  const safe = req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS';
  const origin = req.headers.origin;
  if (!safe && origin && !env.webOrigins.includes(origin)) {
    next(new AppError(403, 'FORBIDDEN_ORIGIN', 'Requests from this origin are not allowed'));
    return;
  }
  next();
}

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  if (env.isProd) app.set('trust proxy', 1);

  app.use(helmet());
  app.use(
    cors({
      origin: env.webOrigins,
      credentials: true,
      methods: ['GET', 'POST', 'PATCH', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    }),
  );
  app.use(verifyOrigin);
  app.use(globalLimiter);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  app.use('/api', apiRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
