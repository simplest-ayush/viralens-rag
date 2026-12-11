import rateLimit from 'express-rate-limit';
import { env } from '../config/env';

function limiter(windowMs: number, limit: number, message: string) {
  return rateLimit({
    windowMs,
    limit,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    skip: () => env.isTest,
    // Authenticated routes are limited per user, anonymous ones per IP.
    keyGenerator: (req) => req.user?.id ?? req.ip ?? 'unknown',
    handler: (_req, res) => {
      res.status(429).json({ error: { code: 'RATE_LIMITED', message } });
    },
  });
}

export const globalLimiter = limiter(60_000, 300, 'Too many requests. Please slow down.');
/** Brute-force protection for credential endpoints. */
export const authLimiter = limiter(15 * 60_000, 20, 'Too many attempts. Please try again in a few minutes.');
export const uploadLimiter = limiter(10 * 60_000, 40, 'Upload limit reached. Please try again shortly.');
/** Each chat request costs real LLM tokens. */
export const chatLimiter = limiter(60_000, 20, 'You are sending messages too quickly. Please wait a moment.');
