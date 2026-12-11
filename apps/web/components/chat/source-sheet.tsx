'use client';

import { useEffect, useState } from 'react';
import { ExternalLink, FileX2, History, Quote } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/card';
import { Sheet, SheetContent, SheetDescription, SheetTitle } from '@/components/ui/sheet';
import { api, ApiError, documentFileUrl, errorText } from '@/lib/api';
import type { Citation, SourceDetail } from '@/types';

type State = { status: 'loading' } | { status: 'ready'; source: SourceDetail } | { status: 'gone' } | { status: 'error'; message: string };

function pageText(source: Pick<SourceDetail, 'pageStart' | 'pageEnd'>): string | null {
  if (source.pageStart === null) return null;
  return source.pageEnd !== null && source.pageEnd !== source.pageStart ? `Pages ${source.pageStart}–${source.pageEnd}` : `Page ${source.pageStart}`;
}

/** Slide-over showing the exact passage behind a citation, fetched fresh from the server. */
export function SourceSheet({ citation, onClose }: { citation: Citation | null; onClose: () => void }) {
  const [state, setState] = useState<State>({ status: 'loading' });
  const chunkId = citation?.chunkId;

  useEffect(() => {
    if (!chunkId) return;
    const controller = new AbortController();
    setState({ status: 'loading' });
    api<{ source: SourceDetail }>(`/api/sources/${encodeURIComponent(chunkId)}`, { signal: controller.signal })
      .then((response) => setState({ status: 'ready', source: response.source }))
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (cause instanceof ApiError && cause.status === 404) setState({ status: 'gone' });
        else setState({ status: 'error', message: errorText(cause) });
      });
    return () => controller.abort();
  }, [chunkId]);

  const source = state.status === 'ready' ? state.source : null;
  const page = source ? pageText(source) : null;

  return (
    <Sheet open={Boolean(citation)} onOpenChange={(open) => !open && onClose()}>
      <SheetContent side="right">
        <div className="border-b px-6 pt-5 pb-4 pr-12">
          <p className="text-muted-foreground text-xs font-medium tracking-wide uppercase">Source</p>
          <SheetTitle className="mt-1 text-base leading-snug font-semibold break-words">
            {source?.documentName ?? citation?.documentName ?? 'Source'}
          </SheetTitle>
          <SheetDescription className="sr-only">The passage this answer cited</SheetDescription>
          <div className="mt-2 flex flex-wrap items-center gap-1.5">
            {source ? (
              <>
                {page && <Badge variant="info">{page}{source.pageCount ? ` of ${source.pageCount}` : ''}</Badge>}
                {!page && <Badge variant="info">Section {source.chunkIndex + 1}</Badge>}
                <Badge variant="outline">Version {source.version}</Badge>
              </>
            ) : (
              citation && <Badge variant="outline">{citation.label.slice(citation.documentName.length).replace(/^,\s*/, '') || 'Passage'}</Badge>
            )}
          </div>
        </div>

        <div className="scroll-thin min-h-0 flex-1 overflow-y-auto px-6 py-5">
          {state.status === 'loading' && (
            <div className="grid gap-2" role="status" aria-label="Loading source">
              {[100, 96, 92, 98, 70].map((width, index) => (
                <Skeleton key={index} className="h-4" style={{ width: `${width}%` }} />
              ))}
            </div>
          )}

          {state.status === 'gone' && (
            <div className="flex flex-col items-center py-10 text-center">
              <span className="bg-muted text-muted-foreground flex size-10 items-center justify-center rounded-full">
                <FileX2 className="size-5" />
              </span>
              <p className="mt-3 text-sm font-medium">This source is no longer available</p>
              <p className="text-muted-foreground mt-1 max-w-xs text-sm">The document was deleted, so its content can no longer be shown.</p>
              {citation?.snippet && (
                <p className="text-muted-foreground mt-4 text-xs">The answer was generated while the document still existed.</p>
              )}
            </div>
          )}

          {state.status === 'error' && <p className="text-destructive text-sm">{state.message}</p>}

          {source && (
            <>
              {!source.isCurrentVersion && (
                <div className="border-warning/25 bg-warning/10 mb-4 flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
                  <History className="text-warning mt-0.5 size-4 shrink-0" />
                  <span>
                    This passage comes from version {source.version}, which has since been <strong>replaced by a newer version</strong>. New
                    answers no longer use it.
                  </span>
                </div>
              )}
              <p className="text-muted-foreground mb-2 inline-flex items-center gap-1.5 text-xs font-medium">
                <Quote className="size-3.5" />
                Cited passage
              </p>
              <blockquote className="bg-highlight/60 border-warning/60 rounded-r-lg border-l-[3px] px-4 py-3 text-sm leading-relaxed break-words whitespace-pre-wrap">
                {source.content}
              </blockquote>
            </>
          )}
        </div>

        {source && (
          <div className="border-t px-6 py-4">
            <Button asChild className="w-full">
              <a
                href={documentFileUrl(source.documentId, { versionId: source.versionId, page: source.pageStart, isPdf: source.fileType === 'pdf' })}
                target="_blank"
                rel="noopener noreferrer"
              >
                <ExternalLink />
                Open document{page && source.fileType === 'pdf' ? ` at ${page.toLowerCase().replace('pages', 'page').replace(/–.*/, '')}` : ''}
              </a>
            </Button>
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
