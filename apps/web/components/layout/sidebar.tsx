'use client';

import { useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { ChevronsUpDown, FileText, LayoutDashboard, LogOut, MessageSquare, MoreHorizontal, Pencil, Plus, Settings, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/card';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/hooks/use-auth';
import { useConversations } from '@/hooks/use-conversations';
import { errorText } from '@/lib/api';
import { cn, initials } from '@/lib/utils';
import type { Conversation } from '@/types';
import { Logo } from './logo';

const NAV = [
  { href: '/dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { href: '/documents', label: 'Documents', icon: FileText },
];

function NavLink({ href, label, icon: Icon, active, onNavigate }: { href: string; label: string; icon: typeof FileText; active: boolean; onNavigate?: () => void }) {
  return (
    <Link
      href={href}
      onClick={onNavigate}
      aria-current={active ? 'page' : undefined}
      className={cn(
        'focus-visible:ring-ring flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium transition-colors outline-none focus-visible:ring-2',
        active ? 'bg-card text-foreground shadow-soft ring-border ring-1' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      )}
    >
      <Icon className="size-4" />
      {label}
    </Link>
  );
}

function RenameDialog({ conversation, onClose }: { conversation: Conversation | null; onClose: () => void }) {
  const { rename } = useConversations();
  const [title, setTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [lastId, setLastId] = useState<string | null>(null);

  if (conversation && conversation.id !== lastId) {
    setLastId(conversation.id);
    setTitle(conversation.title);
  }
  if (!conversation && lastId) setLastId(null);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!conversation || !title.trim()) return;
    setBusy(true);
    try {
      await rename(conversation.id, title.trim());
      onClose();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={Boolean(conversation)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent>
        <form onSubmit={submit} className="grid grid-cols-1 gap-4">
          <DialogHeader>
            <DialogTitle>Rename conversation</DialogTitle>
            <DialogDescription>Give this conversation a name you will recognise later.</DialogDescription>
          </DialogHeader>
          <Input value={title} onChange={(event) => setTitle(event.target.value)} maxLength={120} autoFocus aria-label="Conversation title" />
          <DialogFooter>
            <Button variant="outline" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !title.trim()}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function SidebarContent({ onNavigate }: { onNavigate?: () => void }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, logout } = useAuth();
  const { conversations, loading, remove, startNewChat } = useConversations();
  const [renaming, setRenaming] = useState<Conversation | null>(null);
  const [deleting, setDeleting] = useState<Conversation | null>(null);

  const newChat = () => {
    startNewChat();
    router.push('/chat');
    onNavigate?.();
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await remove(deleting.id);
      toast.success('Conversation deleted');
      if (pathname === `/chat/${deleting.id}`) newChat();
    } catch (cause) {
      toast.error(errorText(cause));
      throw cause;
    }
  };

  return (
    <div className="bg-sidebar flex h-full flex-col">
      <div className="flex h-14 items-center px-4">
        <Link href="/dashboard" onClick={onNavigate} className="focus-visible:ring-ring rounded-lg outline-none focus-visible:ring-2" aria-label="ViralLens home">
          <Logo />
        </Link>
      </div>

      <div className="px-3">
        <Button className="w-full justify-start" onClick={newChat}>
          <Plus />
          New chat
        </Button>
      </div>

      <nav className="mt-4 grid grid-cols-1 gap-0.5 px-3" aria-label="Main">
        {NAV.map((item) => (
          <NavLink key={item.href} {...item} active={pathname.startsWith(item.href)} onNavigate={onNavigate} />
        ))}
      </nav>

      <div className="mt-6 flex min-h-0 flex-1 flex-col">
        <p className="text-muted-foreground px-5 pb-1.5 text-xs font-medium tracking-wide uppercase">Recent conversations</p>
        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-3 pb-2">
          {loading ? (
            <div className="grid grid-cols-1 gap-2 px-2 pt-1">
              {[70, 55, 80].map((width) => (
                <Skeleton key={width} className="h-4" style={{ width: `${width}%` }} />
              ))}
            </div>
          ) : conversations.length === 0 ? (
            <p className="text-muted-foreground px-2.5 py-2 text-sm">No conversations yet.</p>
          ) : (
            <ul className="grid grid-cols-1 gap-0.5">
              {conversations.map((conversation) => {
                const active = pathname === `/chat/${conversation.id}`;
                return (
                  <li key={conversation.id} className="group relative">
                    <Link
                      href={`/chat/${conversation.id}`}
                      onClick={onNavigate}
                      aria-current={active ? 'page' : undefined}
                      title={conversation.title}
                      className={cn(
                        'focus-visible:ring-ring flex items-center gap-2 rounded-lg py-1.5 pr-8 pl-2.5 text-sm transition-colors outline-none focus-visible:ring-2',
                        active ? 'bg-accent text-foreground font-medium' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
                      )}
                    >
                      <MessageSquare className="size-3.5 shrink-0 opacity-70" />
                      <span className="truncate">{conversation.title}</span>
                    </Link>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild>
                        <button
                          type="button"
                          aria-label={`Options for ${conversation.title}`}
                          className="text-muted-foreground hover:bg-background hover:text-foreground focus-visible:ring-ring absolute top-1/2 right-1 -translate-y-1/2 rounded-md p-1 opacity-0 outline-none group-hover:opacity-100 focus-visible:opacity-100 focus-visible:ring-2 data-[state=open]:opacity-100 max-md:opacity-100"
                        >
                          <MoreHorizontal className="size-4" />
                        </button>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="start">
                        <DropdownMenuItem onSelect={() => setRenaming(conversation)}>
                          <Pencil />
                          Rename
                        </DropdownMenuItem>
                        <DropdownMenuItem destructive onSelect={() => setDeleting(conversation)}>
                          <Trash2 />
                          Delete
                        </DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 gap-0.5 border-t p-3">
        <NavLink href="/settings" label="Settings" icon={Settings} active={pathname.startsWith('/settings')} onNavigate={onNavigate} />
        {user && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="hover:bg-accent focus-visible:ring-ring mt-1 flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 text-left outline-none focus-visible:ring-2"
                aria-label="Account menu"
              >
                <span className="bg-primary/10 text-primary flex size-8 shrink-0 items-center justify-center rounded-full text-xs font-semibold">
                  {initials(user.name)}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{user.name}</span>
                  <span className="text-muted-foreground block truncate text-xs">{user.email}</span>
                </span>
                <ChevronsUpDown className="text-muted-foreground size-4" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" side="top" className="w-56">
              <DropdownMenuLabel>
                <span className="block truncate font-medium">{user.name}</span>
                <span className="text-muted-foreground block truncate text-xs">{user.email}</span>
              </DropdownMenuLabel>
              <DropdownMenuSeparator />
              <DropdownMenuItem asChild>
                <Link href="/settings" onClick={onNavigate}>
                  <Settings />
                  Settings
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void logout()}>
                <LogOut />
                Sign out
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>

      <RenameDialog conversation={renaming} onClose={() => setRenaming(null)} />
      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete conversation?"
        description={
          <>
            <span className="text-foreground font-medium">{deleting?.title}</span> and all of its messages will be permanently deleted.
          </>
        }
        confirmLabel="Delete"
        destructive
        onConfirm={confirmDelete}
      />
    </div>
  );
}
