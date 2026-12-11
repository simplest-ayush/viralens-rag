import type { NextFunction, Request, Response } from 'express';
import { prisma } from '@viral-lens/database';
import { AUTH_COOKIE, verifyToken } from '../services/auth.service';
import { unauthorized } from '../utils/errors';

export interface AuthUser {
  id: string;
  email: string;
  name: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

function readToken(req: Request): string | undefined {
  const cookie = req.cookies?.[AUTH_COOKIE];
  if (typeof cookie === 'string' && cookie) return cookie;
  const header = req.headers.authorization;
  if (header?.startsWith('Bearer ')) return header.slice(7).trim() || undefined;
  return undefined;
}

/**
 * Authenticates the request. The user id comes ONLY from the verified JWT —
 * never from the body, query string or headers supplied by the client.
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = readToken(req);
  if (!token) throw unauthorized();

  const payload = verifyToken(token);
  if (!payload) throw unauthorized('Session expired or invalid. Please sign in again.');

  // Re-check the account still exists so deleted users lose access immediately.
  const user = await prisma.user.findUnique({
    where: { id: payload.sub },
    select: { id: true, email: true, name: true },
  });
  if (!user) throw unauthorized('Session expired or invalid. Please sign in again.');

  req.user = user;
  next();
}

/** The authenticated user; throws if `requireAuth` did not run. */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthorized();
  return req.user;
}
