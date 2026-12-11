'use client';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ExternalLink, History, MessageSquare, MoreHorizontal, RefreshCw, RotateCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { ConfirmDialog } from '@/components/ui/confirm-dialog';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { Tip } from '@/components/ui/popover';
import { useConversations } from '@/hooks/use-conversations';
import { api, documentFileUrl, errorText, uploadWithProgress } from '@/lib/api';
import { ACCEPT_ATTRIBUTE, formatBytes, formatDate, isBusy, validateFile } from '@/lib/utils';
import type { Doc } from '@/types';
import { FileIcon, fileTypeLabel, StatusBadge } from './status-badge';
import { VersionsDialog } from './versions-dialog';

interface DocumentListProps {
  documents: Doc[];
  onChanged: () => void | Promise<void>;
  /** Dashboard variant: fewer columns. */
  compact?: boolean;
}

export function DocumentList({ documents, onChanged, compact }: DocumentListProps) {
  const router = useRouter();
  const { startNewChat } = useConversations();
  const replaceInput = useRef<HTMLInputElement>(null);
  const replaceTarget = useRef<Doc | null>(null);
  const [deleting, setDeleting] = useState<Doc | null>(null);
  const [history, setHistory] = useState<Doc | null>(null);

  const chatWith = (document: Doc) => {
    startNewChat();
    router.push(`/chat?doc=${encodeURIComponent(document.id)}`);
  };

  const pickReplacement = (document: Doc) => {
    replaceTarget.current = document;
    replaceInput.current?.click();
  };

  const replace = async (file: File | undefined) => {
    const target = replaceTarget.current;
    if (!file || !target) return;
    const invalid = validateFile(file);
    if (invalid) {
      toast.error(invalid);
      return;
    }
    const form = new FormData();
    form.append('file', file);
    const pending = toast.loading(`Uploading new version of "${target.name}"…`);
    try {
      await uploadWithProgress(`/api/documents/${target.id}/replace`, form);
      toast.success('New version uploaded', {
        id: pending,
        description: 'The current version keeps answering until the new one is ready.',
      });
      await onChanged();
    } catch (cause) {
      toast.error(errorText(cause), { id: pending });
    }
  };

  const retry = async (document: Doc) => {
    try {
      await api(`/api/documents/${document.id}/retry`, { method: 'POST' });
      toast.success('Processing restarted');
      await onChanged();
    } catch (cause) {
      toast.error(errorText(cause));
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    try {
      await api<void>(`/api/documents/${deleting.id}`, { method: 'DELETE' });
      toast.success(`"${deleting.name}" deleted`);
      await onChanged();
    } catch (cause) {
      toast.error(errorText(cause));
      throw cause;
    }
  };

  return (
    <>
      <ul className="bg-card divide-y overflow-hidden rounded-xl border shadow-soft">
        {documents.map((document) => {
          const failed = document.status === 'FAILED' || document.pending?.status === 'FAILED';
          const ready = document.status === 'READY';
          return (
            <li key={document.id} className="hover:bg-accent/40 flex items-center gap-3 px-4 py-3 transition-colors">
              <FileIcon type={document.fileType} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium" title={document.name}>
                  {document.name}
                </p>
                <p className="text-muted-foreground mt-0.5 truncate text-xs">
                  {fileTypeLabel(document.fileType)} · {formatBytes(document.sizeBytes)} · {formatDate(document.createdAt)}
                  {!compact && document.pageCount ? ` · ${document.pageCount} pages` : ''}
                  {document.versionCount > 1 ? ` · v${document.version}` : ''}
                </p>
                {document.status === 'FAILED' && document.error && (
                  <p className="text-destructive mt-1 line-clamp-2 text-xs">{document.error}</p>
                )}
              </div>

              <StatusBadge document={document} />

              <div className="flex shrink-0 items-center gap-0.5">
                {ready && !compact && (
                  <Tip label="Chat with this document">
                    <Button variant="ghost" size="icon-sm" className="hidden sm:inline-flex" onClick={() => chatWith(document)} aria-label={`Chat with ${document.name}`}>
                      <MessageSquare />
                    </Button>
                  </Tip>
                )}
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="icon-sm" aria-label={`Actions for ${document.name}`}>
                      <MoreHorizontal />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem disabled={!ready} onSelect={() => chatWith(document)}>
                      <MessageSquare />
                      Chat with document
                    </DropdownMenuItem>
                    <DropdownMenuItem asChild>
                      <a href={documentFileUrl(document.id)} target="_blank" rel="noopener noreferrer">
                        <ExternalLink />
                        Open original
                      </a>
                    </DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={isBusy(document)} onSelect={() => pickReplacement(document)}>
                      <RefreshCw />
                      Replace with new version
                    </DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => setHistory(document)}>
                      <History />
                      Version history
                    </DropdownMenuItem>
                    {failed && (
                      <DropdownMenuItem onSelect={() => void retry(document)}>
                        <RotateCw />
                        Retry processing
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem destructive onSelect={() => setDeleting(document)}>
                      <Trash2 />
                      Delete
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            </li>
          );
        })}
      </ul>

      <input
        ref={replaceInput}
        type="file"
        accept={ACCEPT_ATTRIBUTE}
        className="sr-only"
        tabIndex={-1}
        aria-hidden="true"
        onChange={(event) => {
          void replace(event.target.files?.[0]);
          event.target.value = '';
        }}
      />

      <VersionsDialog document={history} onClose={() => setHistory(null)} onChanged={() => void onChanged()} />

      <ConfirmDialog
        open={Boolean(deleting)}
        onOpenChange={(open) => !open && setDeleting(null)}
        title="Delete document?"
        description={
          <>
            <span className="text-foreground font-medium">{deleting?.name}</span>, all of its versions and its indexed content will be
            permanently deleted. Answers will no longer be able to cite it.
          </>
        }
        confirmLabel="Delete"
        destructive
        onConfirm={confirmDelete}
      />
    </>
  );
}
