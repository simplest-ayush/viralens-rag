'use client';

import { useState } from 'react';
import Link from 'next/link';
import { AlertCircle, Loader2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input, Label } from '@/components/ui/input';
import { api, ApiError, errorText } from '@/lib/api';
import type { User } from '@/types';

type Mode = 'login' | 'signup';
type Fields = { name: string; email: string; password: string };
type FieldErrors = Partial<Record<keyof Fields, string>>;

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function validate(mode: Mode, values: Fields): FieldErrors {
  const errors: FieldErrors = {};
  if (mode === 'signup' && !values.name.trim()) errors.name = 'Name is required';
  if (!values.email.trim()) errors.email = 'Email is required';
  else if (!EMAIL_PATTERN.test(values.email.trim())) errors.email = 'Enter a valid email address';
  if (!values.password) errors.password = 'Password is required';
  else if (mode === 'signup' && values.password.length < 8) errors.password = 'Password must be at least 8 characters';
  return errors;
}

/** Only same-site relative paths are accepted as a post-login destination. */
function safeNext(): string {
  const next = new URLSearchParams(window.location.search).get('next');
  return next && next.startsWith('/') && !next.startsWith('//') && !next.startsWith('/\\') ? next : '/dashboard';
}

export function AuthForm({ mode }: { mode: Mode }) {
  const [values, setValues] = useState<Fields>({ name: '', email: '', password: '' });
  const [errors, setErrors] = useState<FieldErrors>({});
  const [formError, setFormError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isSignup = mode === 'signup';

  const set = (field: keyof Fields) => (event: React.ChangeEvent<HTMLInputElement>) => {
    setValues((current) => ({ ...current, [field]: event.target.value }));
    if (errors[field]) setErrors((current) => ({ ...current, [field]: undefined }));
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const found = validate(mode, values);
    setErrors(found);
    setFormError(null);
    if (Object.keys(found).length > 0) return;

    setBusy(true);
    try {
      await api<{ user: User }>(`/api/auth/${mode}`, {
        method: 'POST',
        body: isSignup
          ? { name: values.name.trim(), email: values.email.trim(), password: values.password }
          : { email: values.email.trim(), password: values.password },
      });
      // Full navigation so the middleware sees the new session cookie.
      window.location.assign(safeNext());
    } catch (cause) {
      if (cause instanceof ApiError && Array.isArray(cause.details)) {
        const fromServer: FieldErrors = {};
        for (const detail of cause.details as { path?: string; message?: string }[]) {
          if (detail.path === 'name' || detail.path === 'email' || detail.path === 'password') fromServer[detail.path] ??= detail.message;
        }
        if (Object.keys(fromServer).length > 0) {
          setErrors(fromServer);
          setBusy(false);
          return;
        }
      }
      setFormError(errorText(cause));
      setBusy(false);
    }
  };

  const field = (name: keyof Fields, label: string, props: React.ComponentProps<typeof Input>) => (
    <div className="grid gap-1.5">
      <Label htmlFor={name}>{label}</Label>
      <Input
        id={name}
        name={name}
        value={values[name]}
        onChange={set(name)}
        aria-invalid={Boolean(errors[name])}
        aria-describedby={errors[name] ? `${name}-error` : undefined}
        disabled={busy}
        {...props}
      />
      {errors[name] && (
        <p id={`${name}-error`} className="text-destructive text-xs">
          {errors[name]}
        </p>
      )}
    </div>
  );

  return (
    <Card className="shadow-lift">
      <CardContent className="p-6 sm:p-7">
        <div className="mb-6 text-center">
          <h1 className="text-xl font-semibold tracking-tight">{isSignup ? 'Create your account' : 'Welcome back'}</h1>
          <p className="text-muted-foreground mt-1 text-sm">
            {isSignup ? 'Start chatting with your documents in minutes.' : 'Sign in to continue to ViralLens.'}
          </p>
        </div>

        <form onSubmit={submit} className="grid gap-4" noValidate>
          {formError && (
            <div role="alert" className="border-destructive/25 bg-destructive/10 text-destructive flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
              <AlertCircle className="mt-0.5 size-4 shrink-0" />
              <span>{formError}</span>
            </div>
          )}
          {isSignup && field('name', 'Name', { autoComplete: 'name', placeholder: 'Ada Lovelace', autoFocus: true, maxLength: 80 })}
          {field('email', 'Email', { type: 'email', autoComplete: 'email', placeholder: 'you@company.com', autoFocus: !isSignup })}
          {field('password', 'Password', {
            type: 'password',
            autoComplete: isSignup ? 'new-password' : 'current-password',
            placeholder: isSignup ? 'At least 8 characters' : '••••••••',
            maxLength: 128,
          })}
          <Button type="submit" size="lg" className="mt-1 w-full" disabled={busy}>
            {busy && <Loader2 className="animate-spin" />}
            {isSignup ? 'Create account' : 'Sign in'}
          </Button>
        </form>

        <p className="text-muted-foreground mt-6 text-center text-sm">
          {isSignup ? 'Already have an account? ' : 'New to ViralLens? '}
          <Link href={isSignup ? '/login' : '/signup'} className="text-primary font-medium underline-offset-4 hover:underline">
            {isSignup ? 'Sign in' : 'Create an account'}
          </Link>
        </p>
      </CardContent>
    </Card>
  );
}
