import { AlertTriangle, CheckCircle2, CircleDashed, FileCode2, FileText, FileType2, Loader2, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Tip } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import type { Doc, FileType } from '@/types';

const FILE_STYLES: Record<FileType, { icon: typeof FileText; className: string; label: string }> = {
  pdf: { icon: FileText, className: 'bg-red-500/10 text-red-600 dark:text-red-400', label: 'PDF' },
  docx: { icon: FileType2, className: 'bg-blue-500/10 text-blue-600 dark:text-blue-400', label: 'DOCX' },
  txt: { icon: FileText, className: 'bg-zinc-500/10 text-zinc-600 dark:text-zinc-300', label: 'TXT' },
  md: { icon: FileCode2, className: 'bg-violet-500/10 text-violet-600 dark:text-violet-400', label: 'Markdown' },
};

export const fileTypeLabel = (type: FileType) => FILE_STYLES[type]?.label ?? type.toUpperCase();

export function FileIcon({ type, className }: { type: FileType; className?: string }) {
  const style = FILE_STYLES[type] ?? FILE_STYLES.txt;
  const Icon = style.icon;
  return (
    <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg', style.className, className)} aria-hidden="true">
      <Icon className="size-4.5" />
    </span>
  );
}

/** Processing state of a document, including a replacement that is not live yet. */
export function StatusBadge({ document }: { document: Doc }) {
  const { status, pending } = document;

  if (status === 'READY' && pending) {
    if (pending.status === 'FAILED') {
      return (
        <Tip label={`Version ${pending.version} failed: ${pending.error ?? 'processing error'}. Still answering from version ${document.version}.`}>
          <Badge variant="warning" tabIndex={0}>
            <AlertTriangle />
            Update failed
          </Badge>
        </Tip>
      );
    }
    return (
      <Tip label={`Version ${pending.version} is being processed. Answers use version ${document.version} until it is ready.`}>
        <Badge variant="info" tabIndex={0}>
          <Loader2 className="animate-spin" />
          Updating
        </Badge>
      </Tip>
    );
  }

  switch (status) {
    case 'READY':
      return (
        <Badge variant="success">
          <CheckCircle2 />
          Ready
        </Badge>
      );
    case 'PROCESSING':
      return (
        <Badge variant="info">
          <Loader2 className="animate-spin" />
          Processing
        </Badge>
      );
    case 'UPLOADED':
      return (
        <Badge variant="neutral">
          <CircleDashed />
          Uploaded
        </Badge>
      );
    case 'FAILED':
      return (
        <Tip label={document.error ?? 'Processing failed'}>
          <Badge variant="destructive" tabIndex={0}>
            <XCircle />
            Failed
          </Badge>
        </Tip>
      );
  }
}
