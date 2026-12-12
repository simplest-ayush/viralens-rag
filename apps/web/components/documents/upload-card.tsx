'use client';

import { useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Loader2, UploadCloud, X } from 'lucide-react';
import { toast } from 'sonner';
import { Card } from '@/components/ui/card';
import { useUpload } from '@/hooks/use-upload';
import { ACCEPT_ATTRIBUTE, cn, formatBytes, MAX_FILE_SIZE_MB } from '@/lib/utils';
import type { Doc } from '@/types';

interface UploadCardProps {
  onUploaded?: (documents: Doc[]) => void;
  compact?: boolean;
}

export function UploadCard({ onUploaded, compact }: UploadCardProps) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const dragDepth = useRef(0);
  const { items, upload, dismiss } = useUpload(onUploaded);

  const handleFiles = async (list: FileList | File[] | null) => {
    const files = list ? Array.from(list) : [];
    if (files.length === 0) return;
    const { uploaded, failed } = await upload(files);
    if (uploaded.length > 0) {
      toast.success(uploaded.length === 1 ? `"${uploaded[0]!.name}" uploaded` : `${uploaded.length} documents uploaded`, {
        description: 'Processing started. They will be ready to chat with shortly.',
      });
    }
    for (const failure of failed.slice(0, 3)) toast.error(`${failure.name}: ${failure.reason}`);
  };

  return (
    <div className="grid grid-cols-1 gap-3">
      <Card
        role="button"
        tabIndex={0}
        aria-label="Upload documents. Drag and drop files here or press Enter to browse."
        onClick={() => inputRef.current?.click()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragEnter={(event) => {
          event.preventDefault();
          dragDepth.current++;
          setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={() => {
          dragDepth.current = Math.max(0, dragDepth.current - 1);
          if (dragDepth.current === 0) setDragging(false);
        }}
        onDrop={(event) => {
          event.preventDefault();
          dragDepth.current = 0;
          setDragging(false);
          void handleFiles(event.dataTransfer.files);
        }}
        className={cn(
          'focus-visible:ring-ring flex cursor-pointer flex-col items-center justify-center border-dashed text-center transition-colors outline-none focus-visible:ring-2',
          compact ? 'gap-2 px-4 py-6' : 'gap-3 px-6 py-10',
          dragging ? 'border-primary bg-primary/5' : 'hover:border-primary/40 hover:bg-accent/40',
        )}
      >
        <span className={cn('flex items-center justify-center rounded-full transition-colors', compact ? 'size-10' : 'size-12', dragging ? 'bg-primary text-primary-foreground' : 'bg-primary/10 text-primary')}>
          <UploadCloud className={compact ? 'size-5' : 'size-6'} />
        </span>
        <div>
          <p className="text-sm font-medium">{dragging ? 'Drop to upload' : 'Drag & drop documents, or click to browse'}</p>
          <p className="text-muted-foreground mt-1 text-xs">PDF, DOCX, TXT or Markdown · up to {MAX_FILE_SIZE_MB} MB each · multiple files supported</p>
        </div>
        <input
          ref={inputRef}
          type="file"
          multiple
          accept={ACCEPT_ATTRIBUTE}
          className="sr-only"
          tabIndex={-1}
          aria-hidden="true"
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => {
            void handleFiles(event.target.files);
            event.target.value = '';
          }}
        />
      </Card>

      {items.length > 0 && (
        <ul className="grid grid-cols-1 gap-2" aria-label="Uploads" aria-live="polite">
          {items.map((item) => (
            <li key={item.id} className="bg-card flex items-center gap-3 rounded-lg border px-3 py-2 shadow-soft">
              {item.status === 'uploading' ? (
                <Loader2 className="text-primary size-4 shrink-0 animate-spin" />
              ) : item.status === 'done' ? (
                <CheckCircle2 className="text-success size-4 shrink-0" />
              ) : (
                <AlertCircle className="text-destructive size-4 shrink-0" />
              )}
              <div className="min-w-0 flex-1">
                <div className="flex items-baseline justify-between gap-3">
                  <p className="truncate text-sm font-medium">{item.name}</p>
                  <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                    {item.status === 'uploading' ? `${item.progress}%` : formatBytes(item.size)}
                  </span>
                </div>
                {item.status === 'uploading' ? (
                  <div
                    className="bg-muted mt-1.5 h-1 overflow-hidden rounded-full"
                    role="progressbar"
                    aria-valuenow={item.progress}
                    aria-valuemin={0}
                    aria-valuemax={100}
                    aria-label={`Uploading ${item.name}`}
                  >
                    <div className="bg-primary h-full rounded-full transition-[width] duration-200" style={{ width: `${item.progress}%` }} />
                  </div>
                ) : (
                  <p className={cn('mt-0.5 truncate text-xs', item.status === 'error' ? 'text-destructive' : 'text-muted-foreground')}>
                    {item.status === 'error' ? item.error : 'Uploaded — processing in the background'}
                  </p>
                )}
              </div>
              {item.status !== 'uploading' && (
                <button
                  type="button"
                  onClick={() => dismiss(item.id)}
                  className="text-muted-foreground hover:text-foreground focus-visible:ring-ring rounded p-0.5 outline-none focus-visible:ring-2"
                  aria-label={`Dismiss ${item.name}`}
                >
                  <X className="size-3.5" />
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
