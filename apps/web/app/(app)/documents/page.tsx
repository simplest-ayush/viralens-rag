'use client';

import { useState } from 'react';
import { FileSearch, FileText, Search, Upload, X } from 'lucide-react';
import { DocumentList } from '@/components/documents/document-list';
import { UploadCard } from '@/components/documents/upload-card';
import { EmptyState } from '@/components/empty-state';
import { PageContainer, PageHeader } from '@/components/layout/app-shell';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { useDebounce, useDocuments } from '@/hooks/use-documents';

export default function DocumentsPage() {
  const [search, setSearch] = useState('');
  const [showUpload, setShowUpload] = useState(false);
  const query = useDebounce(search.trim(), 300);
  const { documents, loading, error, refresh } = useDocuments(query);

  return (
    <PageContainer>
      <PageHeader
        title="Documents"
        description="Everything you have uploaded. Only documents marked Ready are used to answer questions."
        actions={
          <Button onClick={() => setShowUpload((open) => !open)} aria-expanded={showUpload}>
            <Upload />
            Upload
          </Button>
        }
      />

      {showUpload && (
        <div className="mb-6">
          <UploadCard onUploaded={() => void refresh()} compact />
        </div>
      )}

      <div className="relative mb-4 max-w-sm">
        <Search className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2" />
        <Input
          type="search"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search documents…"
          aria-label="Search documents by name"
          className="px-9 [&::-webkit-search-cancel-button]:hidden"
        />
        {search && (
          <button
            type="button"
            onClick={() => setSearch('')}
            aria-label="Clear search"
            className="text-muted-foreground hover:text-foreground focus-visible:ring-ring absolute top-1/2 right-2.5 -translate-y-1/2 rounded p-0.5 outline-none focus-visible:ring-2"
          >
            <X className="size-3.5" />
          </button>
        )}
      </div>

      {loading ? (
        <div className="grid gap-2" role="status" aria-label="Loading documents">
          {[0, 1, 2, 3].map((index) => (
            <Skeleton key={index} className="h-[62px] rounded-xl" />
          ))}
        </div>
      ) : error ? (
        <EmptyState
          icon={FileText}
          title="Could not load documents"
          description={error}
          action={
            <Button variant="outline" onClick={() => void refresh()}>
              Retry
            </Button>
          }
        />
      ) : documents.length === 0 ? (
        query ? (
          <EmptyState icon={FileSearch} title={`No documents match "${query}"`} description="Try a different name, or clear the search." />
        ) : (
          <EmptyState
            icon={FileText}
            title="No documents yet"
            description="Upload a PDF, DOCX, TXT or Markdown file to start chatting with it."
            action={
              <Button onClick={() => setShowUpload(true)}>
                <Upload />
                Upload a document
              </Button>
            }
          />
        )
      ) : (
        <>
          <DocumentList documents={documents} onChanged={refresh} />
          <p className="text-muted-foreground mt-3 text-xs">
            {documents.length} document{documents.length === 1 ? '' : 's'}
            {query ? ` matching "${query}"` : ''}
          </p>
        </>
      )}
    </PageContainer>
  );
}
