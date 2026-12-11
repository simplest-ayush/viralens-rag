'use client';

import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import type { Conversation } from '@/types';

interface ConversationsContextValue {
  conversations: Conversation[];
  loading: boolean;
  refresh: () => Promise<void>;
  /** Insert or update a conversation locally and move it to the top. */
  upsert: (conversation: Conversation) => void;
  rename: (id: string, title: string) => Promise<Conversation>;
  remove: (id: string) => Promise<void>;
  /** Changes every time the user asks for a brand-new chat; used as a React key. */
  chatNonce: number;
  startNewChat: () => void;
}

const ConversationsContext = createContext<ConversationsContextValue | null>(null);

export function ConversationsProvider({ children }: { children: React.ReactNode }) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [chatNonce, setChatNonce] = useState(0);

  const refresh = useCallback(async () => {
    try {
      const response = await api<{ conversations: Conversation[] }>('/api/conversations');
      setConversations(response.conversations);
    } catch {
      /* keep the previous list; the next action will surface errors */
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const upsert = useCallback((conversation: Conversation) => {
    setConversations((current) => [conversation, ...current.filter((item) => item.id !== conversation.id)]);
  }, []);

  const rename = useCallback(async (id: string, title: string) => {
    const response = await api<{ conversation: Conversation }>(`/api/conversations/${id}`, { method: 'PATCH', body: { title } });
    setConversations((current) => current.map((item) => (item.id === id ? response.conversation : item)));
    return response.conversation;
  }, []);

  const remove = useCallback(async (id: string) => {
    await api<void>(`/api/conversations/${id}`, { method: 'DELETE' });
    setConversations((current) => current.filter((item) => item.id !== id));
  }, []);

  const startNewChat = useCallback(() => setChatNonce((n) => n + 1), []);

  const value = useMemo(
    () => ({ conversations, loading, refresh, upsert, rename, remove, chatNonce, startNewChat }),
    [conversations, loading, refresh, upsert, rename, remove, chatNonce, startNewChat],
  );
  return <ConversationsContext.Provider value={value}>{children}</ConversationsContext.Provider>;
}

export function useConversations() {
  const context = useContext(ConversationsContext);
  if (!context) throw new Error('useConversations must be used inside <ConversationsProvider>');
  return context;
}
