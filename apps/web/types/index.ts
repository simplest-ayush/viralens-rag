export interface User {
  id: string;
  email: string;
  name: string;
}

export type DocumentStatus = 'UPLOADED' | 'PROCESSING' | 'READY' | 'FAILED';
export type FileType = 'pdf' | 'docx' | 'txt' | 'md';

export interface PendingVersion {
  versionId: string;
  version: number;
  status: DocumentStatus;
  error: string | null;
}

export interface Doc {
  id: string;
  name: string;
  fileType: FileType;
  mimeType: string;
  sizeBytes: number;
  status: DocumentStatus;
  error: string | null;
  version: number;
  versionCount: number;
  activeVersionId: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  /** A replacement upload that is not live yet (or failed) while the old version still serves. */
  pending: PendingVersion | null;
  createdAt: string;
  updatedAt: string;
}

export interface DocVersion {
  id: string;
  version: number;
  originalName: string;
  fileType: FileType;
  sizeBytes: number;
  status: DocumentStatus;
  error: string | null;
  pageCount: number | null;
  chunkCount: number | null;
  isActive: boolean;
  createdAt: string;
  processedAt: string | null;
}

export interface RejectedUpload {
  name: string;
  reason: string;
}

export interface Conversation {
  id: string;
  title: string;
  documentIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface Citation {
  marker: string;
  chunkId: string;
  documentId: string;
  documentName: string;
  version: number;
  pageStart: number | null;
  pageEnd: number | null;
  label: string;
  snippet: string;
}

export type MessageStatus = 'COMPLETE' | 'STOPPED' | 'ERROR';

export interface Message {
  id: string;
  conversationId?: string;
  role: 'user' | 'assistant';
  content: string;
  citations: Citation[];
  /** Documents attached together with this message. */
  attachments?: Attachment[];
  status: MessageStatus;
  createdAt: string;
}

export interface Attachment {
  id: string;
  name: string;
  fileType: FileType;
  sizeBytes: number;
}

/** A message as shown in the UI (adds client-only streaming state). */
export interface ChatMessage extends Message {
  pending?: boolean;
  errorText?: string;
}

export interface SourceDetail {
  chunkId: string;
  documentId: string;
  documentName: string;
  fileType: FileType;
  versionId: string;
  version: number;
  isCurrentVersion: boolean;
  chunkIndex: number;
  pageStart: number | null;
  pageEnd: number | null;
  pageCount: number | null;
  label: string;
  content: string;
}
