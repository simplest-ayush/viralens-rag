'use client';

import { memo, useMemo, useState } from 'react';
import { AlertCircle, Check, Copy, FileText, Square } from 'lucide-react';
import { FileIcon, fileTypeLabel } from '@/components/documents/status-badge';
import { LogoMark } from '@/components/layout/logo';
import { Tip } from '@/components/ui/popover';
import { formatBytes } from '@/lib/utils';
import type { ChatMessage, Citation } from '@/types';
import { Markdown, markersIn, stripMarkers } from './markdown';

function TypingIndicator() {
  return (
    <div className="flex h-7 items-center gap-1" role="status" aria-label="ViralLens is thinking">
      <span className="typing-dot bg-muted-foreground size-1.5 rounded-full" />
      <span className="typing-dot bg-muted-foreground size-1.5 rounded-full" />
      <span className="typing-dot bg-muted-foreground size-1.5 rounded-full" />
    </div>
  );
}

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  return (
    <Tip label={copied ? 'Copied' : 'Copy answer'}>
      <button
        type="button"
        onClick={copy}
        aria-label={copied ? 'Copied' : 'Copy answer'}
        className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring rounded-md p-1.5 transition-colors outline-none focus-visible:ring-2"
      >
        {copied ? <Check className="text-success size-3.5" /> : <Copy className="size-3.5" />}
      </button>
    </Tip>
  );
}

interface MessageItemProps {
  message: ChatMessage;
  /** What retrieval returned for the answer currently streaming (fallback for unresolved markers). */
  fallbackSources?: Citation[];
  onCite: (citation: Citation) => void;
}

export const MessageItem = memo(function MessageItem({ message, fallbackSources, onCite }: MessageItemProps) {
  const citations = useMemo(() => {
    const map = new Map<string, Citation>();
    for (const source of fallbackSources ?? []) map.set(source.marker, source);
    for (const citation of message.citations) map.set(citation.marker, citation);
    return map;
  }, [message.citations, fallbackSources]);

  const cited = useMemo(
    () =>
      message.role === 'assistant'
        ? markersIn(message.content).flatMap((marker) => {
            const citation = citations.get(marker);
            return citation ? [citation] : [];
          })
        : [],
    [message.role, message.content, citations],
  );

  if (message.role === 'user') {
    return (
      <div className="flex flex-col items-end gap-2">
        {message.attachments?.map((attachment) => (
          <div key={attachment.id} className="bg-card flex max-w-[85%] items-center gap-3 rounded-xl border py-2.5 pr-5 pl-3 shadow-soft sm:max-w-[75%]">
            <span className="bg-muted flex size-9 shrink-0 items-center justify-center rounded-lg">
              <FileIcon type={attachment.fileType} className="size-5" />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-sm font-medium" title={attachment.name}>
                {attachment.name}
              </span>
              <span className="text-muted-foreground block text-xs">
                {fileTypeLabel(attachment.fileType)} · {formatBytes(attachment.sizeBytes)}
              </span>
            </span>
          </div>
        ))}
        {message.content.trim() !== '' && (
          <div className="bg-primary text-primary-foreground max-w-[85%] rounded-2xl rounded-br-md px-4 py-2.5 text-[15px] leading-relaxed break-words whitespace-pre-wrap shadow-soft sm:max-w-[75%]">
            {message.content}
          </div>
        )}
      </div>
    );
  }

  const empty = message.content.trim() === '';

  return (
    <div className="group/message flex gap-3">
      <LogoMark className="mt-0.5" />
      <div className="min-w-0 flex-1">
        {empty && message.pending ? (
          <TypingIndicator />
        ) : (
          !empty && (
            <div aria-live={message.pending ? 'off' : undefined}>
              <Markdown content={message.content} citations={citations} onCite={onCite} />
              {message.pending && <span className="bg-foreground/70 ml-0.5 inline-block h-4 w-[2px] animate-pulse align-middle" aria-hidden="true" />}
            </div>
          )
        )}

        {message.status === 'STOPPED' && !message.pending && (
          <p className="text-muted-foreground mt-2 inline-flex items-center gap-1.5 text-xs">
            <Square className="size-3 fill-current" />
            Generation stopped
          </p>
        )}

        {message.status === 'ERROR' && !message.pending && (
          <div role="alert" className="border-destructive/25 bg-destructive/10 text-destructive mt-2 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
            <AlertCircle className="mt-0.5 size-4 shrink-0" />
            <span>{message.errorText ?? 'This answer could not be completed.'}</span>
          </div>
        )}

        {!message.pending && cited.length > 0 && (
          <div className="mt-3">
            <p className="text-muted-foreground mb-1.5 text-xs font-medium">Sources</p>
            <ul className="flex flex-wrap gap-1.5">
              {cited.map((citation, index) => (
                <li key={citation.marker} className="max-w-full">
                  <button
                    type="button"
                    onClick={() => onCite(citation)}
                    title={citation.snippet}
                    className="bg-card hover:border-primary/40 hover:bg-accent/50 focus-visible:ring-ring inline-flex max-w-full items-center gap-1.5 rounded-lg border py-1 pr-2.5 pl-1.5 text-xs shadow-soft transition-colors outline-none focus-visible:ring-2"
                  >
                    <span className="bg-primary/10 text-primary inline-flex size-[18px] shrink-0 items-center justify-center rounded-md text-[11px] font-semibold tabular-nums">
                      {index + 1}
                    </span>
                    <FileText className="text-muted-foreground size-3.5 shrink-0" />
                    <span className="truncate">[{citation.label}]</span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        {!message.pending && !empty && (
          <div className="mt-1.5 -ml-1.5 flex items-center opacity-0 transition-opacity group-hover/message:opacity-100 focus-within:opacity-100 max-md:opacity-100">
            <CopyButton text={stripMarkers(message.content)} />
          </div>
        )}
      </div>
    </div>
  );
});
