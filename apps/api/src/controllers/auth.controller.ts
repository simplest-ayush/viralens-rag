import type { Request, Response } from 'express';
import { currentUser } from '../middleware/auth';
import * as auth from '../services/auth.service';

export async function signup(req: Request, res: Response) {
  const input = auth.signupSchema.parse(req.body);
  const { user, token } = await auth.signup(input);
  res.cookie(auth.AUTH_COOKIE, token, auth.authCookieOptions(token));
  res.status(201).json({ user });
}

export async function login(req: Request, res: Response) {
  const input = auth.loginSchema.parse(req.body);
  const { user, token } = await auth.login(input);
  res.cookie(auth.AUTH_COOKIE, token, auth.authCookieOptions(token));
  res.json({ user });
}

export async function logout(_req: Request, res: Response) {
  res.clearCookie(auth.AUTH_COOKIE, auth.authCookieOptions());
  res.json({ success: true });
}

export async function me(req: Request, res: Response) {
  res.json({ user: currentUser(req) });
}
