import { beforeAll, describe, expect, it } from 'vitest';
import { retrieve } from '../src/services/retrieval.service';
import { CONTRACT_PAGES, SECRET_TEXT } from './fixtures';
import { app, ask, createUser, makePdf, prisma, request, uploadAndProcess, type TestUser } from './helpers';

/**
 * User isolation: Bob owns a confidential document and a conversation about it.
 * Alice must not be able to see, search, cite, modify or delete any of it —
 * through any endpoint, even when she knows the exact ids.
 */
describe('user isolation', () => {
  let alice: TestUser;
  let bob: TestUser;
  let bobDocument: { id: string; activeVersionId: string };
  let aliceDocument: { id: string };
  let bobChunkId: string;
  let bobConversationId: string;

  beforeAll(async () => {
    alice = await createUser('Alice');
    bob = await createUser('Bob');
    bobDocument = await uploadAndProcess(bob, 'board-memo.txt', SECRET_TEXT);
    aliceDocument = await uploadAndProcess(alice, 'contract.pdf', await makePdf(CONTRACT_PAGES));

    const chat = await ask(bob, { message: 'What is the zebra acquisition budget?', documentIds: [bobDocument.id] });
    bobConversationId = chat.conversation!.id;
    bobChunkId = chat.answer!.citations[0]!.chunkId;
    expect(chat.answer!.content).toContain('seven million dollars');
  });

  it("User A cannot retrieve User B's documents through search or chat", async () => {
    // Direct retrieval with Bob's exact wording returns only Alice's own chunks.
    const chunks = await retrieve({ userId: alice.id, query: SECRET_TEXT, topK: 20 });
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((chunk) => chunk.documentName === 'contract.pdf')).toBe(true);

    // Even when explicitly scoped to Bob's document id.
    expect(await retrieve({ userId: alice.id, query: SECRET_TEXT, documentIds: [bobDocument.id] })).toEqual([]);

    const answer = await ask(alice, { message: 'What is the zebra acquisition budget and the launch codename?', documentIds: [aliceDocument.id] });
    expect(answer.status).toBe(200);
    const everything = JSON.stringify(answer.events);
    expect(everything).not.toMatch(/seven million|Saffron Falcon|Nightingale|board-memo/i);
    expect(answer.sources.every((source) => source.documentName === 'contract.pdf')).toBe(true);
  });

  it("User A cannot scope a chat to User B's documents or post into User B's conversation", async () => {
    const scoped = await ask(alice, { message: 'Summarise this', documentIds: [bobDocument.id] });
    expect(scoped.status).toBe(400);

    const hijack = await ask(alice, { message: 'What did we discuss?', conversationId: bobConversationId });
    expect(hijack.status).toBe(404);

    const create = await request(app).post('/api/conversations').set('Cookie', alice.cookie).send({ documentIds: [bobDocument.id] });
    expect(create.status).toBe(400);
  });

  it("User A cannot read, list, replace or delete User B's documents", async () => {
    const list = await request(app).get('/api/documents').set('Cookie', alice.cookie);
    expect(list.body.documents.map((document: { name: string }) => document.name)).toEqual(['contract.pdf']);

    const id = bobDocument.id;
    const attempts = [
      request(app).get(`/api/documents/${id}`),
      request(app).get(`/api/documents/${id}/status`),
      request(app).get(`/api/documents/${id}/versions`),
      request(app).get(`/api/documents/${id}/file`),
      request(app).delete(`/api/documents/${id}`),
      request(app).post(`/api/documents/${id}/retry`),
      request(app).post(`/api/documents/${id}/versions/${bobDocument.activeVersionId}/activate`),
      request(app).post(`/api/documents/${id}/replace`).attach('file', Buffer.from('overwritten'), { filename: 'x.txt', contentType: 'text/plain' }),
      request(app).get(`/api/sources/${bobChunkId}`),
    ];
    for (const attempt of attempts) {
      const response = await attempt.set('Cookie', alice.cookie);
      // 404, not 403: the API does not even confirm the resource exists.
      expect(response.status, `${response.request.method} ${response.request.url}`).toBe(404);
    }

    // Nothing of Bob's was touched.
    expect(await prisma.document.count({ where: { id } })).toBe(1);
    expect(await prisma.documentVersion.count({ where: { documentId: id } })).toBe(1);
    const own = await request(app).get(`/api/sources/${bobChunkId}`).set('Cookie', bob.cookie);
    expect(own.status).toBe(200);
    expect(own.body.source.content).toContain('seven million dollars');
  });

  it("User A cannot read, rename or delete User B's conversations", async () => {
    const list = await request(app).get('/api/conversations').set('Cookie', alice.cookie);
    expect(list.body.conversations.some((conversation: { id: string }) => conversation.id === bobConversationId)).toBe(false);

    const attempts = [
      request(app).get(`/api/conversations/${bobConversationId}`),
      request(app).get(`/api/chat/${bobConversationId}/messages`),
      request(app).patch(`/api/conversations/${bobConversationId}`).send({ title: 'pwned' }),
      request(app).delete(`/api/conversations/${bobConversationId}`),
    ];
    for (const attempt of attempts) {
      const response = await attempt.set('Cookie', alice.cookie);
      expect(response.status, `${response.request.method} ${response.request.url}`).toBe(404);
    }

    const intact = await request(app).get(`/api/conversations/${bobConversationId}`).set('Cookie', bob.cookie);
    expect(intact.status).toBe(200);
    expect(intact.body.conversation.title).not.toBe('pwned');
    expect(intact.body.conversation.messages).toHaveLength(2);
  });

  it('ignores a client-supplied user id', async () => {
    const response = await request(app).get(`/api/documents?userId=${bob.id}`).set('Cookie', alice.cookie).set('X-User-Id', bob.id);
    expect(response.body.documents.map((document: { name: string }) => document.name)).toEqual(['contract.pdf']);
  });
});
