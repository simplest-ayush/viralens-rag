import bcrypt from 'bcryptjs';
import type { CookieOptions } from 'express';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { prisma } from '@viral-lens/database';
import { env } from '../config/env';
import { AppError, conflict } from '../utils/errors';

export const AUTH_COOKIE = 'vl_token';
const JWT_ISSUER = 'viral-lens';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email('Enter a valid email address'));

export const signupSchema = z.object({
  name: z.string().trim().min(1, 'Name is required').max(80),
  email,
  password: z.string().min(8, 'Password must be at least 8 characters').max(128),
});

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required').max(128),
});

export function signToken(userId: string): string {
  return jwt.sign({}, env.JWT_SECRET, {
    subject: userId,
    issuer: JWT_ISSUER,
    algorithm: 'HS256',
    expiresIn: env.JWT_EXPIRES_IN as jwt.SignOptions['expiresIn'],
  });
}

export function verifyToken(token: string): { sub: string } | null {
  try {
    const payload = jwt.verify(token, env.JWT_SECRET, { issuer: JWT_ISSUER, algorithms: ['HS256'] });
    if (typeof payload === 'string' || typeof payload.sub !== 'string') return null;
    return { sub: payload.sub };
  } catch {
    return null;
  }
}

/** httpOnly so scripts cannot read the session; SameSite=Lax blocks cross-site POSTs. */
export function authCookieOptions(token?: string): CookieOptions {
  const options: CookieOptions = { httpOnly: true, secure: env.isProd, sameSite: 'lax', path: '/' };
  if (token) {
    const decoded = jwt.decode(token) as { exp?: number; iat?: number } | null;
    if (decoded?.exp && decoded.iat) options.maxAge = (decoded.exp - decoded.iat) * 1000;
  }
  return options;
}

export async function signup(input: z.infer<typeof signupSchema>) {
  const existing = await prisma.user.findUnique({ where: { email: input.email }, select: { id: true } });
  if (existing) throw conflict('An account with this email already exists');

  const passwordHash = await bcrypt.hash(input.password, env.BCRYPT_ROUNDS);
  const user = await prisma.user.create({
    data: { name: input.name, email: input.email, passwordHash },
    select: { id: true, email: true, name: true, createdAt: true },
  });
  return { user, token: signToken(user.id) };
}

// Compared against when the email is unknown, so response time does not reveal which emails exist.
const DUMMY_HASH = bcrypt.hashSync('viral-lens-dummy-password', env.BCRYPT_ROUNDS);

export async function login(input: z.infer<typeof loginSchema>) {
  const user = await prisma.user.findUnique({ where: { email: input.email } });
  const valid = await bcrypt.compare(input.password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !valid) throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password');

  return {
    user: { id: user.id, email: user.email, name: user.name, createdAt: user.createdAt },
    token: signToken(user.id),
  };
}
