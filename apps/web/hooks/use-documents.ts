'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { api, errorText } from '@/lib/api';
import { isBusy } from '@/lib/utils';
import type { Doc } from '@/types';

const POLL_INTERVAL_MS = 2000;

/**
 * The user's documents (optionally filtered by name). While anything is still
 * uploading/processing, the list re-fetches every 2s so statuses update live.
 */
export function useDocuments(query = '') {
  const [documents, setDocuments] = useState<Doc[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const requestId = useRef(0);

  const load = useCallback(
    async (silent = false) => {
      const id = ++requestId.current;
      if (!silent) setLoading(true);
      try {
        const suffix = query ? `?q=${encodeURIComponent(query)}` : '';
        const response = await api<{ documents: Doc[] }>(`/api/documents${suffix}`);
        if (id !== requestId.current) return; // a newer request superseded this one
        setDocuments(response.documents);
        setError(null);
      } catch (cause) {
        if (id !== requestId.current) return;
        if (!silent) setError(errorText(cause));
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [query],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const busy = documents.some(isBusy);
  useEffect(() => {
    if (!busy) return;
    const timer = setInterval(() => void load(true), POLL_INTERVAL_MS);
    return () => clearInterval(timer);
  }, [busy, load]);

  const refresh = useCallback(() => load(true), [load]);

  return { documents, loading, error, refresh, reload: load };
}

export function useDebounce<T>(value: T, delayMs = 300): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), delayMs);
    return () => clearTimeout(timer);
  }, [value, delayMs]);
  return debounced;
}
