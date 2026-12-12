'use client';

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AlertCircle, ArrowUp, Loader2, Paperclip, Square, X } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { FileIcon } from '@/components/documents/status-badge';
import { Tip } from '@/components/ui/popover';
import { useUpload } from '@/hooks/use-upload';
import { ACCEPT_ATTRIBUTE, cn, isBusy } from '@/lib/utils';
import type { Doc } from '@/types';

const MAX_LENGTH = 4000;
const MAX_HEIGHT_PX = 200;

interface ComposerProps {
  onSend: (text: string) => void;
  onStop: () => void;
  streaming: boolean;
  disabled?: boolean;
  /** Documents attached to the message being written (not sent yet). Sending moves them into the chat. */
  attached: Doc[];
  /** Called with the documents the server accepted after an upload from the composer. */
  onAttach: (documents: Doc[]) => void;
  onDetach: (documentId: string) => void;
  /** Sending needs at least one attached document that finished processing. */
  hasReadyDocument: boolean;
  /** Nothing attached or in the chat: questions go to the model as a normal chat (no citations). */
  noDocuments?: boolean;
  initialValue?: string;
}

export function Composer({ onSend, onStop, streaming, disabled, attached, onAttach, onDetach, hasReadyDocument, noDocuments = false, initialValue = '' }: ComposerProps) {
  const [value, setValue] = useState(initialValue);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const { items, upload, uploading } = useUpload(onAttach);
  const inFlight = items.filter((item) => item.status === 'uploading');

  // Auto-grow up to a maximum height, then scroll.
  useLayoutEffect(() => {
    const element = textareaRef.current;
    if (!element) return;
    element.style.height = 'auto';
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT_PX)}px`;
    element.style.overflowY = element.scrollHeight > MAX_HEIGHT_PX ? 'auto' : 'hidden';
  }, [value]);

  useEffect(() => {
    if (!disabled) textareaRef.current?.focus();
  }, [disabled]);

  const canSend = (value.trim().length > 0 || attached.length > 0) && !streaming && !disabled && (hasReadyDocument || noDocuments);

  const submit = () => {
    if (!canSend) return;
    onSend(value);
    setValue('');
  };

  const attach = async (list: FileList | null) => {
    const files = list ? Array.from(list) : [];
    if (files.length === 0) return;
    const pending = toast.loading(files.length === 1 ? `Uploading "${files[0]!.name}"…` : `Uploading ${files.length} files…`);
    const { uploaded, failed } = await upload(files);
    if (uploaded.length > 0) {
      toast.success(uploaded.length === 1 ? `"${uploaded[0]!.name}" uploaded` : `${uploaded.length} documents uploaded`, {
        id: pending,
        description: 'Send your message to add it to this chat. You can ask questions once processing finishes.',
      });
    } else {
      toast.dismiss(pending);
    }
    for (const failure of failed.slice(0, 3)) toast.error(`${failure.name}: ${failure.reason}`);
  };

  return (
    <div className="mx-auto w-full max-w-3xl px-4 pb-4 sm:px-6">
      <div
        className={cn(
          'bg-card focus-within:border-ring/60 focus-within:ring-ring/15 rounded-2xl border shadow-soft transition-shadow focus-within:ring-4',
          disabled && 'opacity-60',
        )}
      >
        {(attached.length > 0 || inFlight.length > 0) && (
          <ul className="flex flex-wrap gap-2 px-3 pt-3" aria-label="Documents attached to your next message">
            {attached.map((document) => (
              <li key={document.id} className="bg-muted/60 flex max-w-full items-center gap-2 rounded-lg border py-1 pr-1 pl-2 text-xs">
                <FileIcon type={document.fileType} className="size-4 shrink-0" />
                <span className="max-w-[14rem] truncate font-medium" title={document.name}>
                  {document.name}
                </span>
                {isBusy(document) && (
                  <span className="text-muted-foreground flex items-center gap-1">
                    <Loader2 className="size-3 animate-spin" /> Processing
                  </span>
                )}
                {document.status === 'FAILED' && (
                  <span className="text-destructive flex items-center gap-1" title={document.error ?? undefined}>
                    <AlertCircle className="size-3" /> Failed
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => onDetach(document.id)}
                  disabled={streaming}
                  aria-label={'Remove ' + document.name}
                  className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring rounded-md p-1 outline-none focus-visible:ring-2 disabled:opacity-40"
                >
                  <X className="size-3.5" />
                </button>
              </li>
            ))}
            {inFlight.map((item) => (
              <li key={item.id} className="bg-muted/60 flex items-center gap-2 rounded-lg border px-2 py-1 text-xs">
                <Loader2 className="text-muted-foreground size-3.5 animate-spin" />
                <span className="max-w-[14rem] truncate font-medium">{item.name}</span>
                <span className="text-muted-foreground tabular-nums">{item.progress}%</span>
              </li>
            ))}
          </ul>
        )}
        <label htmlFor="chat-input" className="sr-only">
          Ask a question about your documents
        </label>
        <textarea
          id="chat-input"
          ref={textareaRef}
          value={value}
          onChange={(event) => setValue(event.target.value.slice(0, MAX_LENGTH))}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault();
              submit();
            }
          }}
          placeholder={noDocuments ? 'Ask anything, or attach a document…' : hasReadyDocument ? 'Ask a question about your documents…' : 'Waiting for your document to finish processing…'}
          rows={1}
          disabled={disabled}
          className="placeholder:text-muted-foreground scroll-thin block w-full resize-none bg-transparent px-4 pt-3.5 pb-1 text-[15px] leading-relaxed outline-none"
        />
        <div className="flex items-center justify-between gap-2 px-2.5 pt-1 pb-2.5">
          <div className="flex items-center gap-1">
            <Tip label="Attach documents (PDF, DOCX, TXT, MD)">
              <Button variant="ghost" size="icon-sm" className="size-8" onClick={() => fileRef.current?.click()} disabled={disabled || uploading} aria-label="Attach documents">
                {uploading ? <Loader2 className="animate-spin" /> : <Paperclip />}
              </Button>
            </Tip>
            <input
              ref={fileRef}
              type="file"
              multiple
              accept={ACCEPT_ATTRIBUTE}
              className="sr-only"
              tabIndex={-1}
              aria-hidden="true"
              onChange={(event) => {
                void attach(event.target.files);
                event.target.value = '';
              }}
            />
            {value.length > MAX_LENGTH * 0.9 && (
              <span className="text-muted-foreground text-xs tabular-nums">
                {value.length}/{MAX_LENGTH}
              </span>
            )}
          </div>

          {streaming ? (
            <Tip label="Stop generating">
              <Button size="icon-sm" variant="secondary" className="size-8 rounded-full" onClick={onStop} aria-label="Stop generating">
                <Square className="size-3 fill-current" />
              </Button>
            </Tip>
          ) : (
            <Tip label={hasReadyDocument || noDocuments ? 'Send (Enter)' : 'Wait until your document is processed'}>
              <Button size="icon-sm" className="size-8 rounded-full" onClick={submit} disabled={!canSend} aria-label="Send message">
                <ArrowUp />
              </Button>
            </Tip>
          )}
        </div>
      </div>
      <p className="text-muted-foreground mt-2 hidden text-center text-xs sm:block">
        <kbd className="font-sans font-medium">Enter</kbd> to send · <kbd className="font-sans font-medium">Shift + Enter</kbd> for a new line ·
        Answers from documents are cited; general answers are not. Verify important details.
      </p>
    </div>
  );
}
