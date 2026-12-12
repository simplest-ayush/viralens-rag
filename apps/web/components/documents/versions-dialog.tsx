'use client';

import { useCallback, useEffect, useState } from 'react';
import { ExternalLink, Loader2, RotateCcw } from 'lucide-react';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/card';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api, documentFileUrl, errorText } from '@/lib/api';
import { formatBytes, formatDate } from '@/lib/utils';
import type { Doc, DocVersion } from '@/types';

interface VersionsDialogProps {
  document: Doc | null;
  onClose: () => void;
  onChanged: () => void;
}

export function VersionsDialog({ document, onClose, onChanged }: VersionsDialogProps) {
  const [versions, setVersions] = useState<DocVersion[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState<string | null>(null);
  const documentId = document?.id;

  const load = useCallback(async () => {
    if (!documentId) return;
    try {
      const response = await api<{ versions: DocVersion[] }>(`/api/documents/${documentId}/versions`);
      setVersions(response.versions);
      setError(null);
    } catch (cause) {
      setError(errorText(cause));
    }
  }, [documentId]);

  useEffect(() => {
    setVersions(null);
    setError(null);
    void load();
  }, [load]);

  const restore = async (version: DocVersion) => {
    if (!documentId) return;
    setRestoring(version.id);
    try {
      await api(`/api/documents/${documentId}/versions/${version.id}/activate`, { method: 'POST' });
      toast.success(`Version ${version.version} is now active`);
      await load();
      onChanged();
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setRestoring(null);
    }
  };

  return (
    <Dialog open={Boolean(document)} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>Version history</DialogTitle>
          <DialogDescription className="truncate">
            {document?.name} — answers only ever use the active version.
          </DialogDescription>
        </DialogHeader>

        {error ? (
          <p className="text-destructive text-sm">{error}</p>
        ) : !versions ? (
          <div className="grid grid-cols-1 gap-2">
            <Skeleton className="h-16 rounded-lg" />
            <Skeleton className="h-16 rounded-lg" />
          </div>
        ) : (
          <ul className="grid grid-cols-1 gap-2">
            {versions.map((version) => (
              <li key={version.id} className="flex items-center gap-3 rounded-lg border p-3">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-medium">Version {version.version}</span>
                    {version.isActive ? (
                      <Badge variant="success">Active</Badge>
                    ) : version.status === 'READY' ? (
                      <Badge variant="neutral">Inactive</Badge>
                    ) : version.status === 'FAILED' ? (
                      <Badge variant="destructive">Failed</Badge>
                    ) : (
                      <Badge variant="info">
                        <Loader2 className="animate-spin" />
                        Processing
                      </Badge>
                    )}
                  </div>
                  <p className="text-muted-foreground mt-1 truncate text-xs">
                    {version.originalName} · {formatBytes(version.sizeBytes)} · {formatDate(version.createdAt)}
                    {version.pageCount ? ` · ${version.pageCount} pages` : ''}
                  </p>
                  {version.status === 'FAILED' && version.error && <p className="text-destructive mt-1 text-xs">{version.error}</p>}
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button asChild variant="ghost" size="icon-sm" aria-label={`Open version ${version.version}`}>
                    <a href={documentFileUrl(documentId ?? '', { versionId: version.id })} target="_blank" rel="noopener noreferrer">
                      <ExternalLink />
                    </a>
                  </Button>
                  {!version.isActive && version.status === 'READY' && (
                    <Button variant="outline" size="sm" onClick={() => void restore(version)} disabled={restoring !== null}>
                      {restoring === version.id ? <Loader2 className="animate-spin" /> : <RotateCcw />}
                      Restore
                    </Button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </DialogContent>
    </Dialog>
  );
}
