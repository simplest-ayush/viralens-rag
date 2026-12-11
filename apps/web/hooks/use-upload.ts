'use client';

import { useCallback, useRef, useState } from 'react';
import { errorText, uploadWithProgress } from '@/lib/api';
import { validateFile } from '@/lib/utils';
import type { Doc, RejectedUpload } from '@/types';

export interface UploadItem {
  id: string;
  name: string;
  size: number;
  /** 0-100 */
  progress: number;
  status: 'uploading' | 'done' | 'error';
  error?: string;
}

interface UploadResponse {
  documents: Doc[];
  rejected: RejectedUpload[];
}

export const MAX_FILES_PER_BATCH = 10;

/**
 * Uploads files one request each, so every file gets its own progress bar and
 * its own success / failure. Returns the documents the server accepted.
 */
export function useUpload(onUploaded?: (documents: Doc[]) => void) {
  const [items, setItems] = useState<UploadItem[]>([]);
  const counter = useRef(0);

  const patch = useCallback((id: string, changes: Partial<UploadItem>) => {
    setItems((current) => current.map((item) => (item.id === id ? { ...item, ...changes } : item)));
  }, []);

  const upload = useCallback(
    async (files: File[]): Promise<{ uploaded: Doc[]; failed: { name: string; reason: string }[] }> => {
      const batch = files.slice(0, MAX_FILES_PER_BATCH);
      const failed: { name: string; reason: string }[] = files
        .slice(MAX_FILES_PER_BATCH)
        .map((file) => ({ name: file.name, reason: `Only ${MAX_FILES_PER_BATCH} files can be uploaded at once.` }));

      const queued = batch.map((file) => {
        const invalid = validateFile(file);
        const item: UploadItem = {
          id: `upload-${++counter.current}`,
          name: file.name,
          size: file.size,
          progress: 0,
          status: invalid ? 'error' : 'uploading',
          error: invalid ?? undefined,
        };
        if (invalid) failed.push({ name: file.name, reason: invalid });
        return { file, item };
      });
      setItems((current) => [...queued.map((entry) => entry.item), ...current].slice(0, 30));

      const uploaded: Doc[] = [];
      await Promise.all(
        queued
          .filter((entry) => entry.item.status === 'uploading')
          .map(async ({ file, item }) => {
            const form = new FormData();
            form.append('files', file);
            try {
              const response = await uploadWithProgress<UploadResponse>('/api/documents/upload', form, (progress) =>
                patch(item.id, { progress }),
              );
              const document = response.documents[0];
              if (document) {
                uploaded.push(document);
                patch(item.id, { status: 'done', progress: 100 });
              } else {
                const reason = response.rejected[0]?.reason ?? 'Upload rejected';
                failed.push({ name: file.name, reason });
                patch(item.id, { status: 'error', error: reason });
              }
            } catch (cause) {
              const reason = errorText(cause);
              failed.push({ name: file.name, reason });
              patch(item.id, { status: 'error', error: reason });
            }
          }),
      );

      if (uploaded.length > 0) onUploaded?.(uploaded);
      return { uploaded, failed };
    },
    [onUploaded, patch],
  );

  const dismiss = useCallback((id: string) => setItems((current) => current.filter((item) => item.id !== id)), []);
  const clearFinished = useCallback(() => setItems((current) => current.filter((item) => item.status === 'uploading')), []);

  return { items, upload, dismiss, clearFinished, uploading: items.some((item) => item.status === 'uploading') };
}
