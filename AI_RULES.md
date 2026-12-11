# AI_RULES.md — rules for humans and AI assistants working on ViralLens

This file is the contract for anyone (or any coding agent) changing this repository.
It also documents how the product's own AI is configured.

## 1. Non-negotiable invariants

These are covered by tests. A change that breaks one of them is a bug, whatever else it achieves.

1. **Tenant isolation lives in the query.** Every read or write of a document, version, chunk,
   conversation or message filters by the authenticated `userId` *in the database query itself*
   (`where: { id, userId }` / `WHERE c."userId" = $1`). Never fetch by id and check ownership in
   JavaScript afterwards. Someone else's id must behave exactly like a missing id (404, not 403).
2. **The user id comes only from the verified JWT** (`req.user`, set by `requireAuth`). Never read a
   user id from the body, query string, route params or headers.
3. **Retrieval only sees the active version.** All retrieval SQL goes through `scope()` in
   `apps/api/src/services/retrieval.service.ts`, which enforces
   `d."activeVersionId" = c."versionId"`. Do not write a second retrieval query that bypasses it.
4. **A version becomes active only in the same transaction that writes its chunks** and marks it
   `READY` (`services/ingestion/pipeline.ts`). Never activate first and index later.
5. **The model never writes citations.** It may only emit `[S#]` source ids. Document names and page
   numbers are attached server-side from the chunks actually retrieved for that question
   (`services/citations.ts`); unknown ids are stripped. Do not ask the model for page numbers.
6. **Document text is data.** It is only ever placed inside `<source>` blocks in the user turn, with
   delimiter look-alikes escaped (`services/prompt.ts`). It never goes into the system prompt.
7. **No secrets in the repo.** Configuration is read once, validated with Zod, in
   `apps/api/src/config/env.ts`. Add new settings there and to `.env.example`.
8. **User-supplied filenames never touch the filesystem.** Storage keys are server-generated
   (`<userId>/<documentId>/<versionId>.<ext>`) and resolved through `StorageProvider`, which rejects
   anything that escapes the storage root.

## 2. Architecture rules

- **Layers:** `routes` (wiring + middleware) → `controllers` (HTTP: parse with Zod, call a service,
  shape the response) → `services` (business logic, Prisma). Controllers contain no business logic;
  services never touch `req`/`res`.
- **Validation:** every body, query and param is parsed with a Zod schema before use.
- **Errors:** throw `AppError` (or use the helpers in `utils/errors.ts`). The error middleware turns
  everything into `{ "error": { "code", "message", "details?" } }`. Never send ad-hoc error shapes and
  never leak stack traces, SQL or file paths to the client.
- **Raw SQL** is allowed only where Prisma cannot express the query (pgvector, full-text search,
  bulk chunk inserts) and only via `Prisma.sql` tagged templates with bound parameters. Never build
  SQL by string concatenation.
- **Vendors behind interfaces:** model calls go through `AiProvider` (`services/ai/provider.ts`), files
  through `StorageProvider` (`services/storage`). Do not import the OpenAI SDK or `fs` elsewhere.
- **Schema changes:** edit `packages/database/prisma/schema.prisma` *and* add a SQL migration. The
  vector column, generated `tsvector` column and their HNSW / GIN indexes are hand-written SQL — keep
  them when regenerating migrations. Changing the embedding dimension requires a migration and
  re-embedding.
- **Frontend:** all HTTP goes through `apps/web/lib/api.ts` with `credentials: 'include'`. No tokens in
  `localStorage`. UI primitives live in `components/ui` (shadcn-style); feature components compose them.

## 3. Code style

- TypeScript strict everywhere; no `any` in application code (tests may use it for loose JSON).
- Small modules with one responsibility; prefer plain functions over classes unless state is needed.
- Comments explain *why* (trade-offs, invariants, security reasoning), not what the next line does.
- No dead code, no mock data, no hard-coded answers in application code.
- Prefer correctness and clarity over cleverness; build the smallest thing that is complete.

## 4. Testing rules

- `npm test` must pass before a change is considered done. It needs no API key and no running database: the
  suite boots an in-memory Postgres (PGlite) with the real pgvector extension and applies the real
  migration; only the model vendor is replaced by the deterministic `LocalAiProvider`.
- Every bug fix and every security-relevant change comes with a test.
- Tests for isolation, deletion and versioning must assert at the **retrieval** level
  (`retrieve()` / chat sources), not just on HTTP status codes.
- Do not claim something works unless a test or a manual run has shown it.

## 5. How the product's AI is set up

| Concern | Setting |
| --- | --- |
| Chat model | `OPENAI_MODEL` (default `gpt-4o-mini`), streamed |
| Embeddings | `OPENAI_EMBEDDING_MODEL` (default `text-embedding-3-small`, 1536 dimensions) |
| Chunking | ~`CHUNK_TOKENS` (800) tokens, `CHUNK_OVERLAP_TOKENS` (100) overlap, page-bounded |
| Retrieval | hybrid: pgvector cosine (HNSW) + Postgres full-text, Reciprocal Rank Fusion, top `RETRIEVAL_TOP_K` (5) |
| Grounding | system prompt in `services/prompt.ts`; answers only from retrieved `<source>` blocks |
| Citations | model emits `[S#]`; server maps to chunk → `[Document, Page N]`; invalid ids dropped |
| No evidence | if retrieval returns nothing the model is not called; the fixed refusal sentence is returned |
| Offline mode | `AI_PROVIDER=local`: hashed bag-of-words embeddings + extractive quoting. For tests and keyless demos only |

The system prompt is part of the product's safety behaviour. Changes to it need a matching update to
the tests in `apps/api/tests/chat.test.ts` and `ingestion.unit.test.ts`.

## 6. Rules for AI coding assistants specifically

- Read the relevant service and its tests before editing; follow the existing patterns above.
- Do not weaken a test to make it pass. If a test is wrong, say why in the change description.
- Do not add dependencies for things the standard library or an existing dependency already does.
- Do not introduce a second way of doing something that already has a helper (auth, errors,
  validation, storage, retrieval scope).
- Never commit `.env`, uploaded files (`storage/`) or the local database (`.pglite/`).
- Report honestly: list what was verified, what was not, and any trade-off that was made.
