'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowDown, Check, Loader2, MessageSquareOff, Paperclip, Pencil, Sparkles, X } from 'lucide-react';
import { toast } from 'sonner';
import { LogoMark } from '@/components/layout/logo';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/card';
import { useChat } from '@/hooks/use-chat';
import { useConversations } from '@/hooks/use-conversations';
import { useDocuments } from '@/hooks/use-documents';
import { errorText } from '@/lib/api';
import { SUGGESTED_QUESTIONS } from '@/lib/utils';
import { isBusy } from '@/lib/utils';
import type { Citation, Conversation, Doc } from '@/types';
import { Composer } from './composer';
import { MessageItem } from './message';
import { SourceSheet } from './source-sheet';

interface ChatViewProps {
  conversationId?: string;
  /** Prefilled into the composer (dashboard quick-start chips). */
  initialQuestion?: string;
  /** Pre-selected document scope ("chat with this document"). */
  initialDocumentId?: string;
}

function EditableTitle({ title, onRename }: { title: string; onRename: (title: string) => Promise<void> }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(title);
  const [saving, setSaving] = useState(false);

  const save = async () => {
    const next = draft.trim();
    if (!next || next === title) {
      setEditing(false);
      return;
    }
    setSaving(true);
    try {
      await onRename(next);
      setEditing(false);
    } catch (cause) {
      toast.error(errorText(cause));
    } finally {
      setSaving(false);
    }
  };

  if (editing) {
    return (
      <form
        className="flex min-w-0 flex-1 items-center gap-1"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => event.key === 'Escape' && setEditing(false)}
          maxLength={120}
          autoFocus
          disabled={saving}
          aria-label="Conversation title"
          className="border-input bg-card focus-visible:border-ring focus-visible:ring-ring/25 h-8 min-w-0 flex-1 rounded-md border px-2 text-sm font-medium outline-none focus-visible:ring-[3px]"
        />
        <Button type="submit" variant="ghost" size="icon-sm" disabled={saving} aria-label="Save title">
          {saving ? <Loader2 className="animate-spin" /> : <Check />}
        </Button>
        <Button variant="ghost" size="icon-sm" onClick={() => setEditing(false)} disabled={saving} aria-label="Cancel renaming">
          <X />
        </Button>
      </form>
    );
  }

  return (
    <button
      type="button"
      onClick={() => {
        setDraft(title);
        setEditing(true);
      }}
      title="Rename conversation"
      className="group/title hover:bg-accent focus-visible:ring-ring -ml-2 flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-left outline-none focus-visible:ring-2"
    >
      <h1 className="truncate text-sm font-semibold">{title}</h1>
      <Pencil className="text-muted-foreground size-3.5 shrink-0 opacity-0 transition-opacity group-hover/title:opacity-100 group-focus-visible/title:opacity-100" />
    </button>
  );
}

export function ChatView({ conversationId, initialQuestion, initialDocumentId }: ChatViewProps) {
  const router = useRouter();
  const { conversations, upsert, startNewChat } = useConversations();
  const { documents, refresh: refreshDocuments } = useDocuments();
  // Documents uploaded here may not be in the polled list yet; remember them so their chip shows at once.
  const [justUploaded, setJustUploaded] = useState<Doc[]>([]);
  // Documents attached to the message being written. They move into the chat when it is sent.
  const [pendingIds, setPendingIds] = useState<string[]>(initialDocumentId ? [initialDocumentId] : []);
  const [activeCitation, setActiveCitation] = useState<Citation | null>(null);

  const onCreated = useCallback(
    (conversation: Conversation) => {
      upsert(conversation);
      // Update the URL without a navigation, so this component — and the stream — stay mounted.
      window.history.replaceState(null, '', `/chat/${conversation.id}`);
    },
    [upsert],
  );

  const chat = useChat({
    conversationId,
    onCreated,
    onUpdated: upsert,
  });
  const { conversation, messages, streaming, send, syncTitle } = chat;

  // A rename from the sidebar should show up in the header too.
  const currentId = conversation?.id;
  const sidebarTitle = conversations.find((item) => item.id === currentId)?.title;
  useEffect(() => {
    if (sidebarTitle) syncTitle(sidebarTitle);
  }, [sidebarTitle, syncTitle]);

  // ---- Auto-scroll: follow the stream unless the user scrolled up ----
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const scrollToBottom = useCallback((smooth = false) => {
    const element = scrollRef.current;
    if (element) element.scrollTo({ top: element.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
  }, []);

  const onScroll = () => {
    const element = scrollRef.current;
    if (!element) return;
    const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
    pinned.current = distance < 80;
    setShowJump(distance > 240);
  };

  useEffect(() => {
    if (pinned.current) scrollToBottom();
  }, [messages, scrollToBottom]);

  const handleSend = useCallback(
    (text: string) => {
      pinned.current = true;
      const attachments = pendingIds.flatMap((id) => {
        const document = lookup(id);
        return document ? [{ id: document.id, name: document.name, fileType: document.fileType, sizeBytes: document.sizeBytes }] : [];
      });
      setPendingIds([]);
      void send(text, attachments);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [send, pendingIds, documents, justUploaded],
  );

  const openCitation = useCallback((citation: Citation) => setActiveCitation(citation), []);

  const lookup = (id: string) => documents.find((document) => document.id === id) ?? justUploaded.find((document) => document.id === id);
  // Documents already in this chat (sent earlier) and documents waiting to be sent with the next message.
  const inChat = chat.documentIds.map(lookup).filter((document): document is Doc => Boolean(document));
  const pending = pendingIds.map(lookup).filter((document): document is Doc => Boolean(document));
  const readyCount = [...inChat, ...pending].filter((document) => document.status === 'READY').length;
  const totalDocuments = inChat.length + pending.length;
  const processing = [...inChat, ...pending].some(isBusy);

  const attach = useCallback(
    (uploaded: Doc[]) => {
      setJustUploaded((current) => [...current, ...uploaded]);
      setPendingIds((current) => [...new Set([...current, ...uploaded.map((document) => document.id)])]);
      void refreshDocuments();
    },
    [refreshDocuments],
  );
  const detach = useCallback((id: string) => setPendingIds((current) => current.filter((item) => item !== id)), []);
  const lastIndex = messages.length - 1;

  if (chat.loadError) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
        <span className="bg-muted text-muted-foreground flex size-12 items-center justify-center rounded-full">
          <MessageSquareOff className="size-5" />
        </span>
        <div>
          <h1 className="text-base font-semibold">{chat.loadError.notFound ? 'Conversation not found' : 'Could not load this conversation'}</h1>
          <p className="text-muted-foreground mt-1 max-w-sm text-sm">
            {chat.loadError.notFound ? 'It may have been deleted, or the link is incorrect.' : chat.loadError.message}
          </p>
        </div>
        <Button
          onClick={() => {
            startNewChat();
            router.push('/chat');
          }}
        >
          Start a new chat
        </Button>
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col">
      <header className="bg-background/80 flex h-14 shrink-0 items-center justify-between gap-3 border-b px-4 backdrop-blur sm:px-6">
        <div className="flex min-w-0 flex-1 items-center">
          {chat.loading ? (
            <Skeleton className="h-4 w-48" />
          ) : conversation ? (
            <EditableTitle title={conversation.title} onRename={chat.rename} />
          ) : (
            <h1 className="truncate text-sm font-semibold">New chat</h1>
          )}
        </div>
      </header>

      <div className="relative min-h-0 flex-1">
        <div ref={scrollRef} onScroll={onScroll} className="scroll-thin h-full overflow-y-auto">
          {chat.loading ? (
            <div className="mx-auto grid grid-cols-1 w-full max-w-3xl gap-6 px-4 py-8 sm:px-6" role="status" aria-label="Loading conversation">
              <Skeleton className="ml-auto h-10 w-2/5 rounded-2xl" />
              <div className="grid grid-cols-1 gap-2">
                <Skeleton className="h-4 w-11/12" />
                <Skeleton className="h-4 w-4/5" />
                <Skeleton className="h-4 w-3/5" />
              </div>
            </div>
          ) : messages.length === 0 ? (
            <div className="mx-auto flex min-h-full w-full max-w-2xl flex-col items-center justify-center px-4 py-10 text-center sm:px-6">
              <LogoMark className="size-12 rounded-2xl [&_svg]:size-6" />
              <h2 className="mt-5 text-xl font-semibold tracking-tight">
                {totalDocuments === 0 ? 'How can I help?' : 'Ask anything about your documents'}
              </h2>
              <p className="text-muted-foreground mt-1.5 max-w-md text-sm">
                {totalDocuments === 0 ? (
                  <>
                    Ask anything, or use the <Paperclip className="inline size-3.5 align-[-2px]" /> button below to attach PDF, DOCX, TXT or Markdown files
                    and get answers with citations from them. This chat only uses the documents attached to it.
                  </>
                ) : (
                  'Answers are grounded in the documents in this chat, and every claim links to the passage it came from.'
                )}
              </p>

              {totalDocuments > 0 && readyCount === 0 && processing && (
                <p className="text-muted-foreground mt-6 flex items-center gap-2 text-sm">
                  <Loader2 className="size-4 animate-spin" /> Processing your document — you can ask questions as soon as it is ready.
                </p>
              )}

              {readyCount > 0 && (
              <div className="mt-8 grid grid-cols-1 w-full gap-2 sm:grid-cols-2">
                {SUGGESTED_QUESTIONS.map((question) => (
                  <button
                    key={question}
                    type="button"
                    onClick={() => handleSend(question)}
                    disabled={streaming}
                    className="bg-card hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-ring flex items-start gap-2.5 rounded-xl border p-3.5 text-left text-sm shadow-soft transition-colors outline-none focus-visible:ring-2"
                  >
                    <Sparkles className="text-primary mt-0.5 size-4 shrink-0" />
                    {question}
                  </button>
                ))}
              </div>
              )}
            </div>
          ) : (
            <div className="mx-auto grid w-full max-w-3xl grid-cols-[minmax(0,1fr)] gap-7 px-4 py-8 sm:px-6" aria-label="Conversation" role="log">
              {messages.map((message, index) => (
                <MessageItem
                  key={message.id}
                  message={message}
                  fallbackSources={index === lastIndex ? chat.streamSources : undefined}
                  onCite={openCitation}
                />
              ))}
            </div>
          )}
        </div>

        {showJump && (
          <Button
            variant="outline"
            size="icon"
            className="absolute bottom-3 left-1/2 -translate-x-1/2 rounded-full shadow-lift"
            onClick={() => {
              pinned.current = true;
              scrollToBottom(true);
            }}
            aria-label="Scroll to latest message"
          >
            <ArrowDown />
          </Button>
        )}
      </div>

      <Composer
        onSend={handleSend}
        onStop={chat.stop}
        streaming={streaming}
        disabled={chat.loading}
        attached={pending}
        onAttach={attach}
        onDetach={detach}
        hasReadyDocument={readyCount > 0}
        noDocuments={totalDocuments === 0}
        initialValue={initialQuestion}
      />

      <SourceSheet citation={activeCitation} onClose={() => setActiveCitation(null)} />
    </div>
  );
}
