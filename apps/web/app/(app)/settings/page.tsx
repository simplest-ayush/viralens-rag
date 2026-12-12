'use client';

import { useEffect, useState } from 'react';
import { useTheme } from 'next-themes';
import { LogOut, Monitor, Moon, Sun } from 'lucide-react';
import { PageContainer, PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useAuth, useUser } from '@/hooks/use-auth';
import { cn, initials } from '@/lib/utils';

const THEMES = [
  { value: 'light', label: 'Light', icon: Sun },
  { value: 'dark', label: 'Dark', icon: Moon },
  { value: 'system', label: 'System', icon: Monitor },
] as const;

export default function SettingsPage() {
  const user = useUser();
  const { logout } = useAuth();
  const { theme, setTheme } = useTheme();
  const [mounted, setMounted] = useState(false);
  const [signingOut, setSigningOut] = useState(false);

  // The stored theme is only known on the client.
  useEffect(() => setMounted(true), []);

  return (
    <PageContainer>
      <PageHeader title="Settings" description="Manage your profile and how ViralLens looks." />

      <div className="grid grid-cols-1 max-w-2xl gap-6">
        <Card>
          <CardHeader>
            <CardTitle>Profile</CardTitle>
            <CardDescription>The account you are signed in with.</CardDescription>
          </CardHeader>
          <CardContent className="flex items-center gap-4">
            <span className="bg-primary/10 text-primary flex size-12 shrink-0 items-center justify-center rounded-full text-sm font-semibold">
              {initials(user.name)}
            </span>
            <dl className="grid grid-cols-1 min-w-0 gap-0.5">
              <dt className="sr-only">Name</dt>
              <dd className="truncate text-sm font-medium">{user.name}</dd>
              <dt className="sr-only">Email</dt>
              <dd className="text-muted-foreground truncate text-sm">{user.email}</dd>
            </dl>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Appearance</CardTitle>
            <CardDescription>Choose a theme, or follow your system setting.</CardDescription>
          </CardHeader>
          <CardContent>
            <div role="radiogroup" aria-label="Theme" className="grid grid-cols-3 gap-2">
              {THEMES.map(({ value, label, icon: Icon }) => {
                const active = mounted && theme === value;
                return (
                  <button
                    key={value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setTheme(value)}
                    className={cn(
                      'focus-visible:ring-ring flex flex-col items-center gap-2 rounded-xl border px-3 py-4 text-sm font-medium transition-colors outline-none focus-visible:ring-2',
                      active ? 'border-primary bg-primary/5 text-primary' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                    )}
                  >
                    <Icon className="size-5" />
                    {label}
                  </button>
                );
              })}
            </div>
          </CardContent>
        </Card>

        <Card>
          <CardHeader>
            <CardTitle>Session</CardTitle>
            <CardDescription>Sign out of ViralLens on this device.</CardDescription>
          </CardHeader>
          <CardContent>
            <Button
              variant="outline"
              disabled={signingOut}
              onClick={() => {
                setSigningOut(true);
                void logout();
              }}
            >
              <LogOut />
              Sign out
            </Button>
          </CardContent>
        </Card>
      </div>
    </PageContainer>
  );
}
