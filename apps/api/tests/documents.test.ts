import { existsSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { LocalAiProvider } from '../src/services/ai/local';
import { setAiProvider, type AiProvider } from '../src/services/ai/provider';
import { retrieve } from '../src/services/retrieval.service';
import { CONTRACT_PAGES, HANDBOOK_TEXT } from './fixtures';
import { app, ask, createUser, ingestionQueue, makeDocx, makePdf, prisma, request, uploadAndProcess, uploadFile } from './helpers';

const storagePath = (key: string) => path.join(process.env.STORAGE_DIR!, key);

afterEach(() => setAiProvider(undefined));

describe('document upload and ingestion', () => {
  it('uploads a PDF, processes it in the background and stores chunks with embeddings', async () => {
    const user = await createUser();
    const response = await uploadFile(user, 'Employment Contract.pdf', await makePdf(CONTRACT_PAGES));

    // The upload returns immediately; processing happens in the background.
    expect(response.status).toBe(201);
    const created = response.body.documents[0];
    expect(created).toMatchObject({ name: 'Employment Contract.pdf', fileType: 'pdf', version: 1 });
    expect(['UPLOADED', 'PROCESSING', 'READY']).toContain(created.status);
    expect(created.sizeBytes).toBeGreaterThan(500);

    await ingestionQueue.onIdle();

    const status = await request(app).get(`/api/documents/${created.id}/status`).set('Cookie', user.cookie);
    expect(status.body).toMatchObject({ status: 'READY', pageCount: 3, chunkCount: 3, pending: null });

    const chunks = await prisma.documentChunk.findMany({ where: { documentId: created.id }, orderBy: { chunkIndex: 'asc' } });
    expect(chunks.map((chunk) => [chunk.pageStart, chunk.pageEnd])).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
    expect(chunks.every((chunk) => chunk.userId === user.id)).toBe(true);
    expect(chunks[1]!.content.replace(/\s+/g, ' ')).toContain('thirty days written notice');

    const [vectors] = await prisma.$queryRaw<{ count: number; dims: number }[]>`
      SELECT count(*)::int AS count, min(vector_dims("embedding"))::int AS dims
      FROM "DocumentChunk" WHERE "documentId" = ${created.id} AND "embedding" IS NOT NULL`;
    expect(vectors).toEqual({ count: 3, dims: 1536 });

    const version = await prisma.documentVersion.findFirstOrThrow({ where: { documentId: created.id } });
    expect(version).toMatchObject({ status: 'READY', embeddingModel: 'local-hash-v1', chunkCount: 3, pageCount: 3 });
    expect(existsSync(storagePath(version.storageKey))).toBe(true);
  });

  it('accepts several files of different types in one request', async () => {
    const user = await createUser();
    const response = await request(app)
      .post('/api/documents/upload')
      .set('Cookie', user.cookie)
      .attach('files', await makePdf(CONTRACT_PAGES), { filename: 'contract.pdf', contentType: 'application/pdf' })
      .attach('files', await makeDocx(['Quarterly revenue grew by twelve percent.']), {
        filename: 'report.docx',
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      })
      .attach('files', Buffer.from(HANDBOOK_TEXT), { filename: 'handbook.md', contentType: 'text/markdown' })
      .attach('files', Buffer.from('Plain meeting notes about the offsite.'), { filename: 'notes.txt', contentType: 'text/plain' });

    expect(response.status).toBe(201);
    expect(response.body.documents).toHaveLength(4);
    await ingestionQueue.onIdle();

    const list = await request(app).get('/api/documents').set('Cookie', user.cookie);
    expect(list.body.documents).toHaveLength(4);
    expect(list.body.documents.every((document: { status: string }) => document.status === 'READY')).toBe(true);

    const search = await request(app).get('/api/documents?q=HAND').set('Cookie', user.cookie);
    expect(search.body.documents.map((document: { name: string }) => document.name)).toEqual(['handbook.md']);
  });

  it('rejects unsupported, disguised and oversized-field uploads', async () => {
    const user = await createUser();

    const exe = await uploadFile(user, 'malware.exe', Buffer.from('MZ'), 'application/octet-stream');
    expect(exe.status).toBe(415);
    expect(exe.body.error.code).toBe('UNSUPPORTED_FILE');

    const disguised = await uploadFile(user, 'fake.pdf', Buffer.from('<html><script>alert(1)</script></html>'), 'application/pdf');
    expect(disguised.status).toBe(415);

    const none = await request(app).post('/api/documents/upload').set('Cookie', user.cookie);
    expect(none.status).toBe(400);

    // A mixed batch keeps the good file and reports the bad one.
    const mixed = await request(app)
      .post('/api/documents/upload')
      .set('Cookie', user.cookie)
      .attach('files', Buffer.from('fine'), { filename: 'ok.txt', contentType: 'text/plain' })
      .attach('files', Buffer.from('GIF89a'), { filename: 'image.gif', contentType: 'image/gif' });
    expect(mixed.status).toBe(201);
    expect(mixed.body.documents).toHaveLength(1);
    expect(mixed.body.rejected).toEqual([expect.objectContaining({ name: 'image.gif' })]);

    await ingestionQueue.onIdle();
    expect(await prisma.document.count({ where: { userId: user.id } })).toBe(1);
  });

  it('marks malformed documents as FAILED with a readable reason, without retrying', async () => {
    const user = await createUser();
    const document = await uploadAndProcess(user, 'broken.pdf', Buffer.from('%PDF-1.7\nthis is not a real pdf body'));
    expect(document.status).toBe('FAILED');

    const status = await request(app).get(`/api/documents/${document.id}/status`).set('Cookie', user.cookie);
    expect(status.body.error).toMatch(/could not be opened|extract/i);
    const version = await prisma.documentVersion.findFirstOrThrow({ where: { documentId: document.id } });
    expect(version.attempts).toBe(1);
    expect(await prisma.documentChunk.count({ where: { documentId: document.id } })).toBe(0);
  });

  it('retries transient failures and supports a manual retry after giving up', async () => {
    const user = await createUser();
    const real = new LocalAiProvider();
    let failures = 2;
    const flaky: AiProvider = {
      name: 'flaky',
      embeddingModel: real.embeddingModel,
      embed: async (texts) => {
        if (failures-- > 0) throw new Error('503 upstream unavailable');
        return real.embed(texts);
      },
      streamChat: (messages, options) => real.streamChat(messages, options),
    };
    setAiProvider(flaky);

    // Fails twice, succeeds on the third automatic attempt.
    const recovered = await uploadAndProcess(user, 'notes.txt', 'The offsite takes place in Porto in October.');
    expect(recovered.status).toBe('READY');
    const version = await prisma.documentVersion.findFirstOrThrow({ where: { documentId: recovered.id } });
    expect(version.attempts).toBe(3);

    // Always failing: gives up after INGEST_MAX_ATTEMPTS and reports FAILED.
    failures = Number.POSITIVE_INFINITY;
    const failed = await uploadAndProcess(user, 'later.txt', 'Budget planning starts in November.');
    expect(failed.status).toBe('FAILED');

    // Manual retry once the provider is healthy again.
    failures = 0;
    const retry = await request(app).post(`/api/documents/${failed.id}/retry`).set('Cookie', user.cookie);
    expect(retry.status).toBe(202);
    await ingestionQueue.onIdle();
    const after = await request(app).get(`/api/documents/${failed.id}`).set('Cookie', user.cookie);
    expect(after.body.document.status).toBe('READY');
  });

  it('recovers interrupted jobs after a restart', async () => {
    const user = await createUser();
    const document = await uploadAndProcess(user, 'notes.txt', 'Server restarts must not lose queued work.');
    // Simulate a crash mid-processing: status stuck in PROCESSING, nothing in memory.
    await prisma.documentChunk.deleteMany({ where: { documentId: document.id } });
    await prisma.document.update({ where: { id: document.id }, data: { activeVersionId: null } });
    await prisma.documentVersion.updateMany({ where: { documentId: document.id }, data: { status: 'PROCESSING' } });

    await ingestionQueue.recover();
    await ingestionQueue.onIdle();

    const after = await request(app).get(`/api/documents/${document.id}`).set('Cookie', user.cookie);
    expect(after.body.document.status).toBe('READY');
    expect(await prisma.documentChunk.count({ where: { documentId: document.id } })).toBe(1);
  });
});

describe('document deletion', () => {
  it('removes the file, chunks, embeddings and versions — and the document is no longer retrievable', async () => {
    const user = await createUser();
    const keep = await uploadAndProcess(user, 'handbook.md', HANDBOOK_TEXT);
    const doomed = await uploadAndProcess(user, 'contract.pdf', await makePdf(CONTRACT_PAGES));
    const version = await prisma.documentVersion.findFirstOrThrow({ where: { documentId: doomed.id } });

    // Before: the contract answers the question.
    const before = await ask(user, { message: 'What are the termination conditions?', documentIds: [keep.id, doomed.id] });
    expect(before.sources.some((source) => source.documentId === doomed.id)).toBe(true);
    const citedChunk = before.answer!.citations.find((citation) => citation.documentId === doomed.id)!;
    expect(citedChunk).toBeDefined();

    const deleted = await request(app).delete(`/api/documents/${doomed.id}`).set('Cookie', user.cookie);
    expect(deleted.status).toBe(204);

    // Rows and file are gone.
    expect(await prisma.document.count({ where: { id: doomed.id } })).toBe(0);
    expect(await prisma.documentVersion.count({ where: { documentId: doomed.id } })).toBe(0);
    expect(await prisma.documentChunk.count({ where: { documentId: doomed.id } })).toBe(0);
    expect(existsSync(storagePath(version.storageKey))).toBe(false);

    // API no longer serves it…
    for (const url of [`/api/documents/${doomed.id}`, `/api/documents/${doomed.id}/file`, `/api/sources/${citedChunk.chunkId}`]) {
      expect((await request(app).get(url).set('Cookie', user.cookie)).status, url).toBe(404);
    }

    // …and retrieval cannot return it, by vector or by keyword, scoped or not.
    const chunks = await retrieve({ userId: user.id, query: 'termination conditions thirty days written notice', topK: 20 });
    expect(chunks.every((chunk) => chunk.documentId === keep.id)).toBe(true);
    expect(await retrieve({ userId: user.id, query: 'termination notice', documentIds: [doomed.id] })).toEqual([]);

    // Same conversation: deleting the document also detached it from the chat.
    const chat = await request(app).get('/api/conversations/' + before.conversation!.id).set('Cookie', user.cookie);
    expect(chat.body.conversation.documentIds).toEqual([keep.id]);
    const after = await ask(user, { message: 'What are the termination conditions?', conversationId: before.conversation!.id });
    expect(after.sources.every((source) => source.documentId === keep.id)).toBe(true);
    expect(after.answer!.content).not.toContain('thirty days');

    // Deleting again is a clean 404.
    expect((await request(app).delete(`/api/documents/${doomed.id}`).set('Cookie', user.cookie)).status).toBe(404);
  });
});

describe('document versioning', () => {
  const V1 = 'Refund policy version one. Customers may request a refund within fourteen days of purchase.';
  const V2 = 'Refund policy version two. Customers may request a refund within sixty days of purchase.';

  it('serves the old version until the replacement is ready, then switches atomically with no stale chunks', async () => {
    const user = await createUser();
    const document = await uploadAndProcess(user, 'refund-policy.txt', V1);
    const v1Id = document.activeVersionId;

    // Hold the replacement inside the embedding step so we can observe the in-between state.
    const real = new LocalAiProvider();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let gated = true;
    setAiProvider({
      name: 'gated',
      embeddingModel: real.embeddingModel,
      embed: async (texts) => {
        // Only document ingestion is held back; question embeddings pass straight through.
        if (gated && texts.some((text) => text.includes('version two'))) await gate;
        return real.embed(texts);
      },
      streamChat: (messages, options) => real.streamChat(messages, options),
    });

    const replace = await request(app)
      .post(`/api/documents/${document.id}/replace`)
      .set('Cookie', user.cookie)
      .attach('file', Buffer.from(V2), { filename: 'refund-policy-2026.txt', contentType: 'text/plain' });
    expect(replace.status).toBe(202);
    expect(replace.body.document).toMatchObject({ status: 'READY', version: 1, activeVersionId: v1Id });
    expect(replace.body.document.pending).toMatchObject({ version: 2 });

    // While v2 is processing, answers still come from v1 only.
    const during = await retrieve({ userId: user.id, query: 'refund days of purchase' });
    expect(during).toHaveLength(1);
    expect(during[0]).toMatchObject({ versionId: v1Id, version: 1 });
    expect(during[0]!.content).toContain('fourteen days');

    // A second replacement while one is in flight is refused.
    const concurrent = await request(app)
      .post(`/api/documents/${document.id}/replace`)
      .set('Cookie', user.cookie)
      .attach('file', Buffer.from('another'), { filename: 'x.txt', contentType: 'text/plain' });
    expect(concurrent.status).toBe(409);

    gated = false;
    release();
    await ingestionQueue.onIdle();

    const after = await request(app).get(`/api/documents/${document.id}`).set('Cookie', user.cookie);
    expect(after.body.document).toMatchObject({ status: 'READY', version: 2, versionCount: 2, name: 'refund-policy-2026.txt', pending: null });
    expect(after.body.document.activeVersionId).not.toBe(v1Id);

    // Old chunks still exist (for rollback) but are excluded from retrieval: no mixing of versions.
    expect(await prisma.documentChunk.count({ where: { versionId: v1Id } })).toBe(1);
    const now = await retrieve({ userId: user.id, query: 'refund days of purchase fourteen sixty', topK: 20 });
    expect(now).toHaveLength(1);
    expect(now[0]!.version).toBe(2);
    expect(now[0]!.content).toContain('sixty days');

    const answer = await ask(user, { message: 'Within how many days may customers request a refund?', documentIds: [document.id] });
    expect(answer.answer!.content).toContain('sixty days');
    expect(answer.answer!.content).not.toContain('fourteen days');
    expect(answer.answer!.citations[0]).toMatchObject({ documentName: 'refund-policy-2026.txt', version: 2 });
  });

  it('keeps the current version live when a replacement fails, and lists version history', async () => {
    const user = await createUser();
    const document = await uploadAndProcess(user, 'refund-policy.txt', V1);

    const replace = await request(app)
      .post(`/api/documents/${document.id}/replace`)
      .set('Cookie', user.cookie)
      .attach('file', Buffer.from('%PDF-1.7 corrupt'), { filename: 'refund-policy.pdf', contentType: 'application/pdf' });
    expect(replace.status).toBe(202);
    await ingestionQueue.onIdle();

    const after = await request(app).get(`/api/documents/${document.id}`).set('Cookie', user.cookie);
    expect(after.body.document).toMatchObject({ status: 'READY', version: 1, name: 'refund-policy.txt', activeVersionId: document.activeVersionId });
    expect(after.body.document.pending).toMatchObject({ version: 2, status: 'FAILED' });

    const chunks = await retrieve({ userId: user.id, query: 'refund fourteen days' });
    expect(chunks[0]!.content).toContain('fourteen days');

    const versions = await request(app).get(`/api/documents/${document.id}/versions`).set('Cookie', user.cookie);
    expect(versions.body.versions.map((v: { version: number; status: string; isActive: boolean }) => [v.version, v.status, v.isActive])).toEqual([
      [2, 'FAILED', false],
      [1, 'READY', true],
    ]);
  });

  it('can roll back to a previous version', async () => {
    const user = await createUser();
    const document = await uploadAndProcess(user, 'refund-policy.txt', V1);
    await request(app)
      .post(`/api/documents/${document.id}/replace`)
      .set('Cookie', user.cookie)
      .attach('file', Buffer.from(V2), { filename: 'refund-policy.txt', contentType: 'text/plain' });
    await ingestionQueue.onIdle();

    const rollback = await request(app)
      .post(`/api/documents/${document.id}/versions/${document.activeVersionId}/activate`)
      .set('Cookie', user.cookie);
    expect(rollback.status).toBe(200);
    expect(rollback.body.document).toMatchObject({ version: 1, activeVersionId: document.activeVersionId, pending: null });

    const chunks = await retrieve({ userId: user.id, query: 'refund days of purchase', topK: 20 });
    expect(chunks).toHaveLength(1);
    expect(chunks[0]!.content).toContain('fourteen days');
  });
});
