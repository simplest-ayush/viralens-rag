'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowRight, ArrowUpRight, FileText, MessageSquare, Sparkles } from 'lucide-react';
import { DocumentList } from '@/components/documents/document-list';
import { UploadCard } from '@/components/documents/upload-card';
import { EmptyState } from '@/components/empty-state';
import { PageContainer } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/card';
import { useUser } from '@/hooks/use-auth';
import { useConversations } from '@/hooks/use-conversations';
import { useDocuments } from '@/hooks/use-documents';
import { firstName, formatRelative, SUGGESTED_QUESTIONS } from '@/lib/utils';

function SectionHeading({ title, href, linkLabel }: { title: string; href?: string; linkLabel?: string }) {
  return (
    <div className="mb-3 flex items-center justify-between">
      <h2 className="text-sm font-semibold tracking-tight">{title}</h2>
      {href && (
        <Link href={href} className="text-muted-foreground hover:text-foreground inline-flex items-center gap-1 text-xs font-medium">
          {linkLabel}
          <ArrowRight className="size-3" />
        </Link>
      )}
    </div>
  );
}

export default function DashboardPage() {
  const user = useUser();
  const router = useRouter();
  const { documents, loading, error, refresh } = useDocuments();
  const { conversations, loading: conversationsLoading, startNewChat } = useConversations();

  const readyCount = documents.filter((document) => document.status === 'READY').length;

  const ask = (question: string) => {
    startNewChat();
    router.push(`/chat?q=${encodeURIComponent(question)}`);
  };

  return (
    <PageContainer>
      <div className="mb-8">
        <h1 className="text-2xl font-semibold tracking-tight sm:text-[28px]">Welcome back, {firstName(user.name)}</h1>
        <p className="text-muted-foreground mt-1.5 text-sm">
          {documents.length === 0 && !loading
            ? 'Upload your first document to start asking questions.'
            : `${documents.length} document${documents.length === 1 ? '' : 's'} · ${readyCount} ready to chat`}
        </p>
      </div>

      <div className="grid grid-cols-1 gap-10">
        <section aria-label="Upload documents">
          <UploadCard onUploaded={() => void refresh()} />
        </section>

        <section aria-label="Quick-start questions">
          <SectionHeading title="Quick start" />
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {SUGGESTED_QUESTIONS.map((question) => (
              <button
                key={question}
                type="button"
                onClick={() => ask(question)}
                disabled={readyCount === 0}
                className="bg-card hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-ring group flex items-start gap-2.5 rounded-xl border p-3.5 text-left text-sm shadow-soft transition-colors outline-none focus-visible:ring-2 disabled:cursor-not-allowed disabled:opacity-55"
              >
                <Sparkles className="text-primary mt-0.5 size-4 shrink-0" />
                <span className="flex-1">{question}</span>
                <ArrowUpRight className="text-muted-foreground size-4 shrink-0 opacity-0 transition-opacity group-hover:opacity-100" />
              </button>
            ))}
          </div>
          {readyCount === 0 && !loading && (
            <p className="text-muted-foreground mt-2 text-xs">Quick-start questions unlock once a document has finished processing.</p>
          )}
        </section>

        <div className="grid grid-cols-1 gap-10 lg:grid-cols-5">
          <section aria-label="Recent documents" className="lg:col-span-3">
            <SectionHeading title="Recent documents" href="/documents" linkLabel="View all" />
            {loading ? (
              <div className="grid grid-cols-1 gap-2">
                {[0, 1, 2].map((index) => (
                  <Skeleton key={index} className="h-[62px] rounded-xl" />
                ))}
              </div>
            ) : error ? (
              <EmptyState icon={FileText} title="Could not load documents" description={error} action={<Button variant="outline" onClick={() => void refresh()}>Retry</Button>} />
            ) : documents.length === 0 ? (
              <EmptyState icon={FileText} title="No documents yet" description="Drop a PDF, DOCX, TXT or Markdown file above. It is parsed, chunked and indexed automatically." />
            ) : (
              <DocumentList documents={documents.slice(0, 5)} onChanged={refresh} compact />
            )}
          </section>

          <section aria-label="Recent conversations" className="lg:col-span-2">
            <SectionHeading title="Recent conversations" />
            {conversationsLoading ? (
              <div className="grid grid-cols-1 gap-2">
                {[0, 1, 2].map((index) => (
                  <Skeleton key={index} className="h-[54px] rounded-xl" />
                ))}
              </div>
            ) : conversations.length === 0 ? (
              <EmptyState icon={MessageSquare} title="No conversations yet" description="Ask a question about your documents and it will show up here." />
            ) : (
              <ul className="bg-card divide-y overflow-hidden rounded-xl border shadow-soft">
                {conversations.slice(0, 5).map((conversation) => (
                  <li key={conversation.id}>
                    <Link href={`/chat/${conversation.id}`} className="hover:bg-accent/40 focus-visible:bg-accent/60 flex items-center gap-3 px-4 py-3 transition-colors outline-none">
                      <MessageSquare className="text-muted-foreground size-4 shrink-0" />
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-sm font-medium">{conversation.title}</span>
                        <span className="text-muted-foreground block text-xs">{formatRelative(conversation.updatedAt)}</span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      </div>
    </PageContainer>
  );
}
