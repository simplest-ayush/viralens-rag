# ViralLens — Chat With Your Documents

Upload PDFs, Word documents, text and Markdown files, then ask questions about them. Answers are
generated with Retrieval-Augmented Generation (RAG), streamed token by token, and every claim links
back to the exact passage and page it came from.

- **Frontend:** Next.js 15 (App Router), TypeScript, Tailwind CSS 4, shadcn-style UI (Radix), Lucide
- **Backend:** Node.js, Express 5, TypeScript, REST + Server-Sent Events
- **Data:** PostgreSQL + pgvector, Prisma
- **AI:** OpenAI (`text-embedding-3-small` + a configurable chat model)

---

## Quick start

Requirements: Node.js 20.11+. No Docker, no separate database install.

```bash
npm install
npm start
```

That is all. `npm start` creates `.env` on first run (with a generated `JWT_SECRET`), starts a local Postgres + pgvector database, applies the migrations, builds the web app (first run only, about a minute) and starts the API and the web app. Open <http://localhost:3000>, sign up, upload a document and start asking questions. Ctrl+C stops everything; your data stays in `./.pglite` and `./storage`.

The one thing you must provide is an OpenAI key: put `OPENAI_API_KEY=...` in `.env` (`npm start` tells you if it is missing). Optional: `npm run db:seed` creates a demo account, `demo@virallens.dev` / `demo-password-123`.

For development with hot reload, run `npm run db:local` in one terminal and `npm run dev` in another.

### About the database

The database is PGlite: real PostgreSQL compiled to WASM with the real pgvector extension, served over the Postgres wire protocol, so Prisma and the app behave exactly as with a normal server. If a Postgres is already reachable at `DATABASE_URL`, `npm start` uses it instead (it needs the pgvector extension installed).

### No OpenAI key?

Set `AI_PROVIDER=local`. The whole pipeline still runs (parse → chunk → embed → pgvector → retrieve →
stream → cite) using a deterministic offline provider: hashed bag-of-words embeddings and
*extractive* answers that quote the best-matching sentences. It is clearly labelled in the UI output
and exists for tests and keyless demos — it is not a language model.

### Scripts

| Command | What it does |
| --- | --- |
| `npm start` | Everything: database, migrations, API (`:4000`) and web (`:3000`) |
| `npm run dev` | API + web with hot reload (start the database with `npm run db:local` first) |
| `npm run build` | Rebuild the web app (`npm start` only builds on its first run, so rebuild after frontend changes) |
| `npm test` | API test-suite (no API key needed) |
| `npm run typecheck` | Type-check API and web |
| `npm run db:migrate` | Apply SQL migrations |
| `npm run db:seed` | Create the demo account |
| `npm run db:local` | Local Postgres + pgvector |
| `npm run db:studio` | Prisma Studio |

---

## Features

**Accounts** — signup, login, logout; bcrypt password hashing; JWT session in an httpOnly cookie;
protected routes on both the API and the web app; every resource is private to its owner.

**Documents** — drag-and-drop / multi-file upload with progress; PDF, DOCX, TXT, Markdown up to 25 MB;
validation by extension, MIME type *and* content sniffing; background processing with live status
(Uploaded → Processing → Ready / Failed); automatic retries plus manual retry; search; delete;
replace with a new version; version history and rollback; open the original file.

**Chat** — streaming answers; stop generation (the partial answer is kept); Markdown and code blocks;
conversation history, rename, delete; each chat has its own attached documents (attach with the paperclip; chats never see each other's documents); suggested
questions; copy answer; keyboard shortcuts (Enter to send, Shift+Enter for a new line).

**Citations** — every answer lists its sources as `[Document, Page N]`; clicking a citation opens the
exact passage, its page and a link to the original document at that page.

**UI** — dashboard, documents and chat views; responsive with a mobile drawer; light and dark themes;
loading, empty and error states throughout.

---

## Architecture

```
┌──────────────────────────┐    REST + SSE (cookie auth, CORS allow-list)    ┌─────────────────────────────┐
│ apps/web  (Next.js 15)   │ ───────────────────────────────────────────────▶│ apps/api  (Express 5)       │
│ App Router · Tailwind    │                                                  │ routes → controllers →      │
│ shadcn-style components  │◀─────────────── token stream ───────────────────│ services                    │
└──────────────────────────┘                                                  └───────┬───────────┬─────────┘
                                                                                      │           │
                                         ┌────────────────────────────────────────────┘           │
                                         ▼                                                        ▼
                         ┌───────────────────────────────┐                        ┌───────────────────────────┐
                         │ PostgreSQL + pgvector         │                        │ AiProvider (OpenAI)       │
                         │ Prisma · packages/database    │                        │ embeddings + chat stream  │
                         │ HNSW vector idx · GIN FTS idx │                        └───────────────────────────┘
                         └───────────────────────────────┘                        ┌───────────────────────────┐
                                                                                  │ StorageProvider (local FS)│
                                                                                  └───────────────────────────┘
```

```
viral-lens/
├── apps/
│   ├── web/                     Next.js frontend (app/, components/, hooks/, lib/, types/)
│   └── api/
│       ├── src/
│       │   ├── config/          env loading + validation (Zod)
│       │   ├── routes/          route wiring, auth + rate-limit middleware per route
│       │   ├── controllers/     HTTP in/out, request validation
│       │   ├── services/        auth, documents, conversations, chat, retrieval, citations, prompt
│       │   │   ├── ai/          AiProvider interface, OpenAI + offline implementations
│       │   │   ├── ingestion/   parser, chunker, pipeline, queue
│       │   │   └── storage/     StorageProvider interface, local filesystem implementation
│       │   ├── middleware/      auth, errors, rate limits, uploads
│       │   └── utils/           errors, file validation, logger
│       └── tests/               integration + unit tests
├── packages/database/           Prisma schema, SQL migrations, seed, local DB
├── .env.example · AI_RULES.md · AI_SETUP.md · docs/master-prompt.md
```

### RAG pipeline

**Ingestion** (`services/ingestion`)

1. **Validate** — extension allow-list, MIME allow-list for that extension, magic-byte / UTF-8 check.
2. **Store** — the file goes to the `StorageProvider` under a server-generated key; a `Document` and a
   `DocumentVersion` (status `UPLOADED`) are created; the request returns immediately.
3. **Queue** — an in-process queue (bounded concurrency) picks the version up and atomically claims it
   (`UPLOADED → PROCESSING`).
4. **Parse** — PDF via `unpdf` (pdf.js) page by page, **layout-aware**: text fragments are grouped into
   lines and cells by position, and aligned columns become Markdown tables (`| a | b |`), so a row
   stays a row. DOCX via `mammoth` (tables become Markdown tables); TXT/MD as UTF-8. Metadata
   (title, author, page count) is kept. Empty or scanned documents fail with a readable reason.
5. **Chunk** — ~800 tokens with 100 tokens of overlap, measured with a real tokenizer. Text is split
   on paragraph, then sentence, then token boundaries. Chunks are **page-bounded**: a chunk does not
   straddle a page break (tiny fragments excepted), so a citation can name one page. **Tables are
   chunked by row**: a row is never split, and the header row is repeated at the top of every chunk of
   a long table, so any chunk is readable on its own. Tested on a 60-page, 1,440-row PDF.
6. **Embed** — batched calls to `text-embedding-3-small` (1536 dimensions).
7. **Commit** — in **one transaction**: insert chunks + vectors, mark the version `READY`, and make it
   the document's active version.
8. **Failure handling** — malformed files fail immediately (`FAILED` + reason). Transient errors
   (embedding API, database) retry with exponential backoff up to `INGEST_MAX_ATTEMPTS`; users can
   retry manually afterwards. On boot, unfinished jobs are re-queued from the database.

**Answering** (`services/chat.service.ts`)

1. Authenticate; resolve the conversation and the documents attached to it (both must belong to the user).
2. **Small documents are read whole:** if everything attached to the chat fits in `FULL_CONTEXT_TOKENS`, all of it is sent in page order (no retrieval guesswork). Otherwise: for follow-up messages the question is first rewritten into a standalone search query using the conversation, then embedded.
3. **Hybrid retrieval** — pgvector cosine search (HNSW) and Postgres full-text search run in parallel
   and are merged with Reciprocal Rank Fusion; top-K (default 5). Both queries share one SQL scope:
   `userId` match, active version only, `READY` only, same embedding model, optional document filter.
   A third, **exact-match** list handles identifiers: tokens with a digit (`SKU-0457`, `INV-2024-117`,
   `4.2.1`) are matched as literal substrings and weighted double in the fusion. Full-text search
   splits `SKU-0457` into `sku` + `-0457` and embeddings barely separate near-identical table rows, so
   without this a lookup in a long ledger lands on the wrong page.
   When several documents are explicitly selected, each one is guaranteed at least one chunk
   (so "compare these two documents" sees both).
4. Build the prompt: the system prompt, recent conversation turns, then the retrieved passages fenced
   as `<source id="S1" document="…" page="…">` blocks, then the question.
5. Stream the completion to the browser over SSE. Closing the connection aborts the upstream call.
6. **Verify citations** — the model may only cite `[S#]`. The server maps each id to the chunk that
   was retrieved, attaches the real document name and page, and strips ids that do not exist.
7. Persist the user message and the answer (with a snapshot of its citations).

**A chat with no documents is a normal assistant.** With nothing attached, the model answers from its
general knowledge using a separate system prompt (`GENERAL_SYSTEM_PROMPT`); there is no retrieval, no
document text in the prompt, and no citations, so nothing is ever presented as coming from the user's
files. Once a document is attached, the chat switches to the grounded, cited behaviour described above.

If documents are attached but retrieval returns nothing, the model is not called at all and the user gets:
*"I couldn't find sufficient information in your uploaded documents to answer this question."*

### Database design

| Model | Purpose | Notable columns / indexes |
| --- | --- | --- |
| `User` | account | unique `email`, `passwordHash` |
| `Document` | logical document | `userId`, `activeVersionId` (unique FK) · index `(userId, createdAt)` |
| `DocumentVersion` | one uploaded file + its processing record | `version`, `status`, `attempts`, `error`, `storageKey`, `checksum`, `pageCount`, `chunkCount`, `embeddingModel`, `metadata` · unique `(documentId, version)` |
| `DocumentChunk` | retrievable passage | `userId`, `documentId`, `versionId`, `chunkIndex`, `content`, `pageStart`, `pageEnd`, `embedding vector(1536)`, generated `tsv tsvector` · **HNSW** (cosine) + **GIN** indexes |
| `Conversation` | chat thread | `userId`, `title`, `documentIds[]` (scope) · index `(userId, updatedAt)` |
| `Message` | chat turn | `role`, `content`, `citations` (JSON snapshot), `status` · index `(conversationId, createdAt)` |

`userId` is denormalised onto chunks so the tenant filter is a direct predicate on the table being
searched. All relations cascade on delete.

**Versioning.** Replacing a document creates version *n+1* and processes it while version *n* keeps
answering. The switch happens in the transaction that commits the new chunks, so retrieval never
sees a half-indexed version and never mixes two versions. Old versions (file + chunks) are kept and
can be re-activated instantly (rollback). A failed replacement leaves the current version live.

**Deletion.** Chunks (with embeddings), versions and the document are deleted in one transaction;
stored files are removed right after. The document is also purged from old messages in the same
transaction: its cited snippets and attachment cards are removed, and it is detached from every chat.

**Same-name uploads.** Uploading a file whose name matches one of your documents (case-insensitive)
creates a new version of that document instead of a duplicate, so a chat never mixes old and new copies.

---

## API

All responses are JSON (except the chat stream and file download). Errors always look like
`{ "error": { "code": "…", "message": "…", "details": … } }`.

| | |
| --- | --- |
| **Auth** | `POST /api/auth/signup` · `POST /api/auth/login` · `POST /api/auth/logout` · `GET /api/auth/me` |
| **Documents** | `POST /api/documents/upload` (multipart `files`) · `GET /api/documents?q=` · `GET /api/documents/:id` · `DELETE /api/documents/:id` · `POST /api/documents/:id/replace` (multipart `file`) · `GET /api/documents/:id/status` · `GET /api/documents/:id/versions` · `POST /api/documents/:id/versions/:versionId/activate` · `POST /api/documents/:id/retry` · `GET /api/documents/:id/file` |
| **Conversations** | `POST /api/conversations` · `GET /api/conversations` · `GET /api/conversations/:id` · `PATCH /api/conversations/:id` · `DELETE /api/conversations/:id` |
| **Chat** | `POST /api/chat` (SSE: `meta`, `sources`, `token`…, `done` \| `error`) · `GET /api/chat/:conversationId/messages` |
| **Sources** | `GET /api/sources/:chunkId` |

---

## Security

| Threat | Mitigation |
| --- | --- |
| Cross-tenant access | Every query filters by the JWT's user id in SQL; foreign ids return 404. Client-supplied user ids are never read. |
| Session theft | JWT in an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production); nothing in `localStorage`. |
| CSRF | SameSite cookie + CORS allow-list + server-side `Origin` check on state-changing requests. |
| Credential attacks | bcrypt (cost 12), uniform login errors and timing, rate-limited auth endpoints. |
| Abuse / cost | Global, upload and chat rate limits (per user when authenticated); body, file-size and file-count limits. |
| Malicious uploads | Extension + MIME + content checks; files are never executed; text is served as `text/plain` with a sandboxing CSP; filenames are sanitised and never used as paths. |
| Path traversal | Server-generated storage keys; the storage layer rejects keys that resolve outside its root. |
| SQL injection | Prisma everywhere; raw SQL only through parameterised `Prisma.sql` templates. |
| Prompt injection | Document text only appears inside escaped `<source>` blocks in the user turn; the system prompt declares it untrusted; retrieval is scoped in SQL, so even a successful injection cannot reach other users' data; citations are verified server-side. |
| Information leaks | Central error handler returns generic 500s; Helmet security headers; `x-powered-by` removed. |
| Secrets | Environment variables only, validated at boot; `.env` is git-ignored. |

---

## Environment variables

| Variable | Default | Description |
| --- | --- | --- |
| `DATABASE_URL` | — | PostgreSQL connection string (see `.env.example` for both options) |
| `JWT_SECRET` | — | **Required**, ≥ 32 characters. `node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"` |
| `JWT_EXPIRES_IN` | `7d` | Session lifetime |
| `PORT` | `4000` | API port |
| `WEB_ORIGIN` | `http://localhost:3000` | Allowed browser origin(s), comma separated |
| `AI_PROVIDER` | `openai` | `openai` or `local` (offline, extractive) |
| `OPENAI_API_KEY` | — | Required when `AI_PROVIDER=openai` |
| `OPENAI_MODEL` | `gpt-4o-mini` | Chat model |
| `OPENAI_EMBEDDING_MODEL` | `text-embedding-3-small` | Must produce 1536-dimension vectors |
| `OPENAI_TEMPERATURE` | *(unset)* | Optional; leave empty for models that only accept their default |
| `RETRIEVAL_TOP_K` | `5` | Chunks sent to the model |
| `FULL_CONTEXT_TOKENS` | `6000` | If a chat's documents total at most this many tokens, the model reads them whole instead of top-K (`0` disables) |
| `CHUNK_TOKENS` / `CHUNK_OVERLAP_TOKENS` | `800` / `100` | Chunking |
| `MAX_FILE_SIZE_MB` | `25` | Upload limit per file |
| `STORAGE_DIR` | `./storage` | Local file storage root |
| `INGEST_CONCURRENCY` / `INGEST_MAX_ATTEMPTS` | `2` / `3` | Background processing |
| `NEXT_PUBLIC_API_URL` | `http://localhost:4000` | API base URL used by the browser |

---

## Testing

```bash
npm test
```

The suite needs no API key and no running database. It starts an in-memory PostgreSQL (PGlite) with the real
pgvector extension, applies the real migration, and drives the real Express app over HTTP. Only the
model vendor is replaced, by the deterministic offline provider (or a scripted one where a test needs
to control the model's exact output).

| Area | What is proven |
| --- | --- |
| Signup / login | hashing, cookie flags, duplicate + invalid input, no user enumeration, logout |
| Auth protection | every private route returns 401 anonymously and with a forged token; foreign-origin POSTs are rejected |
| Upload | PDF/DOCX/TXT/MD, multi-file, disguised and unsupported files, partial batches |
| Parsing | per-page PDF text and page numbers, DOCX/TXT/MD, malformed and empty files |
| Chunking | ~800-token chunks, ~100-token overlap, no text lost, page-bounded chunks, pathological input |
| Embeddings | stored in pgvector with 1536 dimensions; OpenAI provider batching, ordering and dimension checks (stubbed client) |
| Retrieval | relevant chunk ranks first, top-K, document filter, multi-document coverage; small document sets are read whole (scoped, tenant-safe); follow-up questions are rewritten, with fallbacks |
| Citations | every citation is a chunk retrieved for that question, with the stored page; invented ids are stripped; a page number typed by the model never becomes a citation |
| **User isolation** | **User A cannot retrieve, cite, read, replace or delete User B's documents or conversations — via search, chat, scoped chat, or direct ids** |
| Replacement | old version serves until the new one is ready; no mixing; failed replacement keeps the old version; rollback |
| **Deletion** | **file, chunks, embeddings and versions are gone; the document is not retrievable by vector, keyword or scope; its citations 404** |
| Chat | streaming events, history sent to the model, refusal when nothing is retrieved, per-chat document attachments and isolation between chats, stop → partial answer saved, upstream failure → error event |
| Resilience | transient failures retried, manual retry, interrupted jobs recovered after restart |

---

## Decisions and trade-offs

- **Citations are resolved by the server, not written by the model.** The model can only emit `[S1]`
  style ids; names and pages come from the retrieved rows. This makes "fake page numbers" structurally
  impossible rather than merely discouraged by the prompt. Cost: answers cannot cite anything that
  was not retrieved (which is the point).
- **Page-bounded chunks.** Chunks stop at page breaks so a citation names a single page. Cost: the
  100-token overlap is applied within pages (and throughout page-less formats) but not across a page
  break, so a sentence that runs over a page boundary is split between two chunks.
- **Version switch inside the indexing transaction.** Slightly longer transaction, in exchange for
  never serving stale or mixed embeddings. Old versions are kept for rollback instead of deleted
  (more storage).
- **Hybrid retrieval with RRF instead of vector-only.** Contracts are full of exact tokens (names,
  amounts, clause numbers) that embeddings blur. RRF needs no score calibration. No reranker — it
  would add latency and another vendor for an MVP.
- **In-process queue backed by database state** instead of Redis/BullMQ. One less service to run; work
  survives restarts because status lives in Postgres. It assumes a single API instance.
- **JWT in an httpOnly cookie**, stateless. Simple and XSS-resistant; the cost is no server-side
  revocation before expiry (logout clears the cookie; deleting the account invalidates the session).
- **SSE over `fetch`** for streaming: plain HTTP, works with POST bodies and cookies, trivially
  cancellable. No WebSocket infrastructure.
- **Small documents are read whole; big ones are searched.** If everything in a chat totals under
  `FULL_CONTEXT_TOKENS` (6000) the model reads it all, because top-K over a few near-identical short chunks
  (e.g. a slide deck) is a lottery. Larger sets use hybrid search, and follow-ups are first rewritten into a
  standalone query by one extra model call. Cost: one extra call per follow-up on large documents, and the
  rewrite can occasionally misread what "it" refers to.
- **Prisma + hand-written SQL migration.** Prisma cannot express `vector`, generated `tsvector`
  columns or HNSW indexes, so those parts are raw SQL, and chunk reads/writes use parameterised raw
  queries.
- **API runs through `tsx`** (TypeScript executed directly) to keep the monorepo build-free. A compiled
  build is a small follow-up for production.

## Features intentionally omitted

- OCR for scanned / image-only PDFs (they fail with a clear message).
- An in-app PDF viewer with highlight overlay — the source panel shows the exact extracted passage and
  links to the original file at the cited page instead.
- Reranking and an automated answer-quality evaluation set.
- Email verification, password reset, OAuth, multi-factor auth, token revocation.
- Team workspaces / document sharing; per-user storage quotas and billing.
- Cloud object storage (the `StorageProvider` interface is ready for it) and virus scanning.
- A distributed job queue and horizontal scaling of ingestion.
- Structure-aware extraction of tables, images and DOCX headings/pages.

## Biggest product and technical risks

1. **Answer quality is bounded by retrieval.** Top-5 fixed-size chunks will miss answers that need
   whole-document reasoning ("summarise this 200-page contract", "compare every clause"). Mitigations
   to build next: per-document summaries at ingest time, a reranker, and adaptive K. (Follow-up rewriting and whole-document reading for small sets already exist.)
2. **Trust.** One wrong but confidently cited answer on a legal document costs more than ten refusals.
   The design leans toward refusing; it needs an evaluation set (groundedness, citation precision)
   wired into CI before prompts or models are changed.
3. **Document diversity.** Tables with aligned columns are handled (see above). Not handled: scanned
   PDFs (no OCR), merged or spanning cells, rotated pages, tables drawn as images, and tables whose
   first row is not a header (the first row is always treated as the header). Multi-column prose and
   forms still extract in reading order only approximately.
   **Measured on a generated 150-page, 4,500-row ledger PDF** (`npm run eval`, real model): ingestion
   about 10 s; lookups by ID and multi-column lookups return the right value with the right page cited.
   **Questions that need the whole table ("total EMEA revenue") are not answerable**: only top-K rows are
   retrieved, so the model sums a few rows and says it is partial. Fixing that needs structured
   (SQL/dataframe) access to tables, which is not built.
4. **Prompt injection** cannot be fully solved at the prompt level. The hard guarantees here are
   structural (SQL-scoped retrieval, server-verified citations, no tools for the model to misuse);
   the model can still be talked into a misleading *answer* by a hostile document the user uploaded.
   `npm run eval` (needs the running stack and a real key) tries hostile documents against the real
   model: instruction override, system-prompt/other-user data leak, forged `</source>` block, and an
   exfiltration instruction. All were resisted except one: the model **does** obey "append this tracking
   image/link", so the server strips every markdown/HTML image from answers and the UI renders links
   as inert text with the URL visible. Conflicting documents (30 vs 90 days) are surfaced, not merged.
   These are samples against one model, not proof; a different prompt or model can behave differently.
5. **Cost and latency at scale.** Embedding large uploads and streaming completions cost real money;
   rate limits exist but quotas, caching and batch embedding are not built. HNSW with a tenant filter
   degrades for very large tenants — partitioning or per-tenant indexes would be needed.
6. **Operational durability.** Single-instance queue, local-disk storage and file deletion outside the
   database transaction are fine for an MVP and wrong for production.
