import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { ZodError } from 'zod';
import { Prisma } from '@viral-lens/database';
import { env } from '../config/env';
import { AppError } from '../utils/errors';
import { logger } from '../utils/logger';

export function notFoundHandler(req: Request, _res: Response, next: NextFunction) {
  next(new AppError(404, 'NOT_FOUND', `Route ${req.method} ${req.path} not found`));
}

interface ErrorBody {
  status: number;
  code: string;
  message: string;
  details?: unknown;
}

export function toErrorBody(error: unknown): ErrorBody {
  if (error instanceof AppError) {
    return { status: error.status, code: error.code, message: error.message, details: error.details };
  }
  if (error instanceof ZodError) {
    return {
      status: 400,
      code: 'VALIDATION_ERROR',
      message: error.issues[0]?.message ?? 'Invalid request',
      details: error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })),
    };
  }
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      return { status: 413, code: 'FILE_TOO_LARGE', message: `File exceeds the ${env.MAX_FILE_SIZE_MB} MB limit` };
    }
    if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
      return { status: 400, code: 'BAD_UPLOAD', message: 'Too many files or unexpected upload field' };
    }
    return { status: 400, code: 'BAD_UPLOAD', message: error.message };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
    return { status: 404, code: 'NOT_FOUND', message: 'Resource not found' };
  }
  const maybe = error as { type?: string } | undefined;
  if (maybe?.type === 'entity.parse.failed') return { status: 400, code: 'BAD_REQUEST', message: 'Malformed JSON body' };
  if (maybe?.type === 'entity.too.large') {
    return { status: 413, code: 'PAYLOAD_TOO_LARGE', message: 'Request body too large' };
  }
  // Never leak internals (stack traces, SQL, file paths) to the client.
  return { status: 500, code: 'INTERNAL_ERROR', message: 'Something went wrong. Please try again.' };
}

/** Every error leaves the API in the same shape: { error: { code, message, details? } }. */
export function errorHandler(error: unknown, req: Request, res: Response, _next: NextFunction) {
  const body = toErrorBody(error);
  if (body.status >= 500) {
    logger.error(`${req.method} ${req.path} failed`, { error: error instanceof Error ? error.stack : String(error) });
  }
  if (res.headersSent) {
    res.end();
    return;
  }
  res.status(body.status).json({ error: { code: body.code, message: body.message, details: body.details } });
}
