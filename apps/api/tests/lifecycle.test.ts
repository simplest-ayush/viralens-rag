import { describe, expect, it } from 'vitest';
import { app, ask, createUser, ingestionQueue, prisma, request, uploadAndProcess, uploadFile } from './helpers';

describe('same-name uploads are new versions', () => {
  it('does not create a second document, and chats only see the newest text', async () => {
    const user = await createUser();
    const first = await uploadAndProcess(user, 'policy.txt', 'The notice period is thirty days. Zebrafish clause applies.');
    const second = await uploadFile(user, 'Policy.txt', 'The notice period is ninety days. Narwhal clause applies.');
    expect(second.status).toBe(201);
    expect(second.body.documents[0].id).toBe(first.id);
    await ingestionQueue.onIdle();

    const list = await request(app).get('/api/documents').set('Cookie', user.cookie);
    expect(list.body.documents).toHaveLength(1);
    expect(list.body.documents[0]).toMatchObject({ id: first.id, version: 2, versionCount: 2, status: 'READY' });

    const result = await ask(user, { message: 'What is the notice period?', documentIds: [first.id] });
    expect(result.sources.length).toBeGreaterThan(0);
    const chunks = await prisma.documentChunk.findMany({ where: { id: { in: result.sources.map((s) => s.chunkId) } } });
    const text = chunks.map((chunk) => chunk.content).join(' ');
    expect(text).toContain('Narwhal');
    expect(text).not.toContain('Zebrafish');
  });

  it('different names stay separate documents', async () => {
    const user = await createUser();
    await uploadAndProcess(user, 'a.txt', 'Alpha document text about apples.');
    await uploadAndProcess(user, 'b.txt', 'Beta document text about bananas.');
    const list = await request(app).get('/api/documents').set('Cookie', user.cookie);
    expect(list.body.documents).toHaveLength(2);
  });

  it('does not touch another user\'s document of the same name', async () => {
    const alice = await createUser();
    const bob = await createUser();
    const mine = await uploadAndProcess(alice, 'shared.txt', 'Alice private notes about quasars.');
    const theirs = await uploadAndProcess(bob, 'shared.txt', 'Bob private notes about pulsars.');
    expect(theirs.id).not.toBe(mine.id);
    expect(theirs.version).toBe(1);
  });
});

describe('deleting a document cleans old messages', () => {
  it('removes its cited snippets and attachment cards but keeps other documents', async () => {
    const user = await createUser();
    const doomed = await uploadAndProcess(user, 'doomed.txt', 'The doomed file mentions the secret code Quokka42.');
    const keeper = await uploadAndProcess(user, 'keeper.txt', 'The keeper file mentions the harmless word Marmot7.');

    const turn = await ask(user, { message: 'What do the files mention?', documentIds: [doomed.id, keeper.id] });
    expect(turn.answer!.citations.some((c) => c.documentId === doomed.id)).toBe(true);

    const deleted = await request(app).delete(`/api/documents/${doomed.id}`).set('Cookie', user.cookie);
    expect(deleted.status).toBe(204);

    const messages = await prisma.message.findMany({ where: { conversationId: turn.conversation!.id } });
    const dump = JSON.stringify(messages.map((m) => ({ c: m.citations, a: m.attachments })));
    expect(dump).not.toContain('Quokka42');
    expect(dump).not.toContain(doomed.id);

    const userMessage = messages.find((m) => m.role === 'USER')!;
    expect((userMessage.attachments as Array<{ id: string }>).map((a) => a.id)).toEqual([keeper.id]);
    const assistant = messages.find((m) => m.role === 'ASSISTANT')!;
    const remaining = assistant.citations as Array<{ documentId: string }>;
    expect(remaining.every((c) => c.documentId === keeper.id)).toBe(true);
  });
});
