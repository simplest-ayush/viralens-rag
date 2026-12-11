'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, API_URL, UNAUTHORIZED_EVENT } from '@/lib/api';
import type { User } from '@/types';

interface AuthContextValue {
  user: User | null;
  loading: boolean;
  /** Set when the API could not be reached at all. */
  error: string | null;
  retry: () => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const leaving = useRef(false);

  /** Clear the httpOnly cookie server-side, then hard-navigate so no state survives. */
  const logout = useCallback(async () => {
    if (leaving.current) return;
    leaving.current = true;
    try {
      await fetch(`${API_URL}/api/auth/logout`, { method: 'POST', credentials: 'include' });
    } catch {
      /* navigating away regardless */
    }
    window.location.assign('/login');
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    api<{ user: User }>('/api/auth/me')
      .then((response) => {
        if (!cancelled) setUser(response.user);
      })
      .catch((cause) => {
        if (cancelled) return;
        // 401 is handled by the UNAUTHORIZED_EVENT listener below.
        if (!(cause instanceof ApiError && cause.status === 401)) setError(cause instanceof Error ? cause.message : 'Failed to load your session');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [attempt]);

  useEffect(() => {
    const onUnauthorized = () => void logout();
    window.addEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
    return () => window.removeEventListener(UNAUTHORIZED_EVENT, onUnauthorized);
  }, [logout]);

  const value = useMemo(
    () => ({ user, loading, error, retry: () => setAttempt((n) => n + 1), logout }),
    [user, loading, error, logout],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}

/** The signed-in user; only call below the app shell, which renders after auth resolves. */
export function useUser(): User {
  const { user } = useAuth();
  if (!user) throw new Error('useUser called before authentication resolved');
  return user;
}
