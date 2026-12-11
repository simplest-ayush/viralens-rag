'use client';

import { useState } from 'react';
import { Loader2, Menu, WifiOff } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { TooltipProvider } from '@/components/ui/popover';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { AuthProvider, useAuth } from '@/hooks/use-auth';
import { ConversationsProvider } from '@/hooks/use-conversations';
import { Logo, LogoMark } from './logo';
import { SidebarContent } from './sidebar';

function Shell({ children }: { children: React.ReactNode }) {
  const { user, loading, error, retry } = useAuth();
  const [mobileOpen, setMobileOpen] = useState(false);

  if (error && !user) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4 p-6 text-center">
        <span className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-full">
          <WifiOff className="size-5" />
        </span>
        <div>
          <h1 className="text-base font-semibold">Cannot reach ViralLens</h1>
          <p className="text-muted-foreground mt-1 max-w-sm text-sm">{error}</p>
        </div>
        <Button onClick={retry}>Try again</Button>
      </div>
    );
  }

  if (loading || !user) {
    return (
      <div className="flex h-dvh flex-col items-center justify-center gap-4" role="status" aria-label="Loading">
        <LogoMark className="size-10 rounded-xl [&_svg]:size-5" />
        <Loader2 className="text-muted-foreground size-4 animate-spin" />
      </div>
    );
  }

  return (
    <ConversationsProvider>
      <TooltipProvider delayDuration={250}>
        <div className="flex h-dvh overflow-hidden">
          <aside className="hidden w-64 shrink-0 border-r md:block">
            <SidebarContent />
          </aside>

          <div className="flex min-w-0 flex-1 flex-col">
            <header className="bg-background flex h-13 shrink-0 items-center gap-2 border-b px-3 py-2 md:hidden">
              <Button variant="ghost" size="icon" onClick={() => setMobileOpen(true)} aria-label="Open navigation">
                <Menu />
              </Button>
              <Logo />
            </header>
            <main className="min-h-0 flex-1 overflow-hidden">{children}</main>
          </div>

          <Sheet open={mobileOpen} onOpenChange={setMobileOpen}>
            <SheetContent side="left" hideClose className="p-0">
              <SheetTitle className="sr-only">Navigation</SheetTitle>
              <SheetDescription className="sr-only">Main navigation and recent conversations</SheetDescription>
              <SidebarContent onNavigate={() => setMobileOpen(false)} />
            </SheetContent>
          </Sheet>
        </div>
      </TooltipProvider>
    </ConversationsProvider>
  );
}

export function AppShell({ children }: { children: React.ReactNode }) {
  return (
    <AuthProvider>
      <Shell>{children}</Shell>
    </AuthProvider>
  );
}

/** Standard scrollable page with a centred column. */
export function PageContainer({ children }: { children: React.ReactNode }) {
  return (
    <div className="scroll-thin h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-5xl px-4 py-8 sm:px-8 sm:py-10">{children}</div>
    </div>
  );
}

export function PageHeader({ title, description, actions }: { title: string; description?: string; actions?: React.ReactNode }) {
  return (
    <div className="mb-8 flex flex-wrap items-end justify-between gap-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
        {description && <p className="text-muted-foreground mt-1 text-sm">{description}</p>}
      </div>
      {actions}
    </div>
  );
}
