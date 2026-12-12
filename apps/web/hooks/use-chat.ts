'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import { api, ApiError, API_URL, errorFromResponse, errorText } from '@/lib/api';
import { readSse } from '@/lib/sse';
import type { Attachment, ChatMessage, Citation, Conversation, Message } from '@/types';

interface UseChatOptions {
  /** Existing conversation to load; omit for a brand-new chat. */
  conversationId?: string;
  /** Fired once, when the server creates the conversation for a new chat. */
  onCreated?: (conversation: Conversation) => void;
  /** Fired when the conversation changes (new message, rename, scope). */
  onUpdated?: (conversation: Conversation) => void;
}

interface ConversationResponse {
  conversation: Conversation & { messages: Message[] };
}

let tempCounter = 0;
const tempId = (prefix: string) => `tmp-${prefix}-${Date.now()}-${++tempCounter}`;

/**
 * State for one chat thread: history, streaming, stop, document scope.
 * The hook instance outlives the "/chat" -> "/chat/:id" URL change of a new
 * conversation, so the stream is never interrupted by navigation.
 */
export function useChat(options: UseChatOptions) {
  const [conversation, setConversation] = useState<Conversation | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [documentIds, setDocumentIds] = useState<string[]>([]);
  const [streamSources, setStreamSources] = useState<Citation[]>([]);
  const [loading, setLoading] = useState(Boolean(options.conversationId));
  const [loadError, setLoadError] = useState<{ notFound: boolean; message: string } | null>(null);
  const [streaming, setStreaming] = useState(false);

  const conversationRef = useRef<Conversation | null>(null);
  const controllerRef = useRef<AbortController | null>(null);
  const streamingRef = useRef(false);
  const optionsRef = useRef(options);
  optionsRef.current = options;

  const applyConversation = useCallback((next: Conversation) => {
    conversationRef.current = next;
    setConversation(next);
  }, []);

  // Load an existing conversation.
  const { conversationId } = options;
  useEffect(() => {
    if (!conversationId) return;
    let cancelled = false;
    setLoading(true);
    setLoadError(null);
    api<ConversationResponse>(`/api/conversations/${conversationId}`)
      .then(({ conversation: loaded }) => {
        if (cancelled) return;
        const { messages: history, ...rest } = loaded;
        applyConversation(rest);
        setDocumentIds(rest.documentIds);
        setMessages(history);
      })
      .catch((cause) => {
        if (cancelled) return;
        setLoadError({ notFound: cause instanceof ApiError && cause.status === 404, message: errorText(cause) });
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [conversationId, applyConversation]);

  // Leaving the page stops generation (the server keeps the partial answer).
  useEffect(() => () => controllerRef.current?.abort(), []);

  const patchMessage = useCallback((id: string, update: (message: ChatMessage) => ChatMessage | null) => {
    setMessages((current) =>
      current.flatMap((message) => {
        if (message.id !== id) return [message];
        const next = update(message);
        return next ? [next] : [];
      }),
    );
  }, []);

  const send = useCallback(
    async (rawText: string, attachments: Attachment[] = []) => {
      const text = rawText.trim();
      if ((!text && attachments.length === 0) || streamingRef.current) return;

      const now = new Date().toISOString();
      const userId = tempId('user');
      const assistantId = tempId('assistant');
      setMessages((current) => [
        ...current,
        { id: userId, role: 'user', content: text, citations: [], attachments, status: 'COMPLETE', createdAt: now },
        { id: assistantId, role: 'assistant', content: '', citations: [], status: 'COMPLETE', createdAt: now, pending: true },
      ]);
      setStreamSources([]);
      setStreaming(true);
      streamingRef.current = true;

      const controller = new AbortController();
      controllerRef.current = controller;
      const existing = conversationRef.current;
      let finished = false;

      try {
        const response = await fetch(`${API_URL}/api/chat`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json', Accept: 'text/event-stream' },
          body: JSON.stringify({
            message: text,
            // Documents attached with this message join the chat; earlier ones stay attached on the server.
            ...(existing ? { conversationId: existing.id } : {}),
            ...(attachments.length > 0 ? { documentIds: attachments.map((attachment) => attachment.id) } : {}),
          }),
          signal: controller.signal,
        });
        if (!response.ok || !response.body) throw await errorFromResponse(response, '/api/chat');

        for await (const { event, data } of readSse(response.body)) {
          if (event === 'meta') {
            const meta = data as { conversation: Conversation; userMessage: Message };
            applyConversation(meta.conversation);
            setDocumentIds(meta.conversation.documentIds);
            patchMessage(userId, () => meta.userMessage);
            if (!existing) optionsRef.current.onCreated?.(meta.conversation);
            else optionsRef.current.onUpdated?.(meta.conversation);
          } else if (event === 'sources') {
            setStreamSources((data as { sources: Citation[] }).sources);
          } else if (event === 'token') {
            const { text: delta } = data as { text: string };
            patchMessage(assistantId, (message) => ({ ...message, content: message.content + delta }));
          } else if (event === 'done') {
            finished = true;
            const { assistantMessage } = data as { assistantMessage: Message | null };
            patchMessage(assistantId, (message) =>
              assistantMessage ? assistantMessage : message.content.trim() ? { ...message, pending: false } : null,
            );
          } else if (event === 'error') {
            finished = true;
            const failure = data as { message: string | null; assistantMessage: Message | null };
            patchMessage(assistantId, (message) => ({
              ...(failure.assistantMessage ?? message),
              pending: false,
              status: 'ERROR',
              errorText: failure.message ?? 'The answer could not be generated.',
            }));
          }
        }
        if (!finished) {
          // Stream closed without a terminal event (connection dropped).
          patchMessage(assistantId, (message) => ({
            ...message,
            pending: false,
            status: 'ERROR',
            errorText: 'The connection was interrupted. Please try again.',
          }));
        }
      } catch (cause) {
        if (controller.signal.aborted) {
          patchMessage(assistantId, (message) => ({ ...message, pending: false, status: 'STOPPED' }));
        } else {
          const message = errorText(cause);
          patchMessage(assistantId, (current) => ({ ...current, pending: false, status: 'ERROR', errorText: message }));
          if (cause instanceof ApiError && cause.status === 429) toast.error(message);
        }
      } finally {
        streamingRef.current = false;
        controllerRef.current = null;
        setStreaming(false);
      }
    },
    [applyConversation, patchMessage],
  );

  const stop = useCallback(() => controllerRef.current?.abort(), []);

  const rename = useCallback(
    async (title: string) => {
      const current = conversationRef.current;
      if (!current) return;
      const response = await api<{ conversation: Conversation }>(`/api/conversations/${current.id}`, {
        method: 'PATCH',
        body: { title },
      });
      applyConversation(response.conversation);
      optionsRef.current.onUpdated?.(response.conversation);
    },
    [applyConversation],
  );

  /** Keep the header in sync when the conversation is renamed elsewhere (sidebar). */
  const syncTitle = useCallback((title: string) => {
    const current = conversationRef.current;
    if (!current || current.title === title) return;
    const next = { ...current, title };
    conversationRef.current = next;
    setConversation(next);
  }, []);

  return {
    conversation,
    messages,
    documentIds,
    streamSources,
    loading,
    loadError,
    streaming,
    send,
    stop,
    rename,
    syncTitle,
  };
}
