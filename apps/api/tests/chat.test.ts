import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LocalAiProvider } from '../src/services/ai/local';
import { setAiProvider, type AiProvider, type ChatMessage } from '../src/services/ai/provider';
import { prepareTurn, runTurn } from '../src/services/chat.service';
import { REFUSAL_MESSAGE, SYSTEM_PROMPT } from '../src/services/prompt';
import { GENERAL_SYSTEM_PROMPT } from '../src/services/prompt';
import { retrieve } from '../src/services/retrieval.service';
import { CONTRACT_PAGES, HANDBOOK_TEXT } from './fixtures';
import { app, ask, createUser, makePdf, prisma, request, uploadAndProcess, type TestUser } from './helpers';

/** A scripted "LLM" so tests can assert exactly what the pipeline does with model output. */
function scriptedProvider(script: (messages: ChatMessage[]) => string[], onStart?: () => void): AiProvider & { calls: ChatMessage[][] } {
  const real = new LocalAiProvider();
  const calls: ChatMessage[][] = [];
  return {
    name: 'scripted',
    embeddingModel: real.embeddingModel,
    calls,
    embed: (texts) => real.embed(texts),
    async *streamChat(messages, options) {
      calls.push(messages);
      onStart?.();
      for (const token of script(messages)) {
        if (options?.signal?.aborted) return;
        await new Promise((resolve) => setTimeout(resolve, 5));
        yield token;
      }
    },
  };
}

describe('retrieval and chat', () => {
  let user: TestUser;
  let contract: { id: string };
  let handbook: { id: string };

  beforeAll(async () => {
    user = await createUser();
    contract = await uploadAndProcess(user, 'Employment Contract.pdf', await makePdf(CONTRACT_PAGES));
    handbook = await uploadAndProcess(user, 'handbook.md', HANDBOOK_TEXT);
  });

  afterEach(() => setAiProvider(undefined));

  it('retrieves the relevant chunk first (vector + keyword), honouring top-K and document filters', async () => {
    const termination = await retrieve({ userId: user.id, query: 'What are the termination conditions?' });
    expect(termination.length).toBeLessThanOrEqual(5);
    expect(termination[0]).toMatchObject({ documentName: 'Employment Contract.pdf', pageStart: 2, pageEnd: 2 });
    expect(termination[0]!.similarity).toBeGreaterThan(0.2);

    const payment = await retrieve({ userId: user.id, query: 'What does the document say about salary payment deadlines?' });
    expect(payment[0]).toMatchObject({ documentId: contract.id, pageStart: 3 });

    const stipend = await retrieve({ userId: user.id, query: 'home office stipend for remote employees' });
    expect(stipend[0]).toMatchObject({ documentId: handbook.id, pageStart: null });

    expect((await retrieve({ userId: user.id, query: 'termination', topK: 1 })).length).toBe(1);

    const filtered = await retrieve({ userId: user.id, query: 'termination conditions notice', documentIds: [handbook.id] });
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((chunk) => chunk.documentId === handbook.id)).toBe(true);

    // Comparing two selected documents: both are represented.
    const both = await retrieve({ userId: user.id, query: 'termination conditions notice', documentIds: [contract.id, handbook.id], topK: 2 });
    expect(new Set(both.map((chunk) => chunk.documentId)).size).toBe(2);
  });

  it('streams a grounded answer whose citations are exactly the retrieved chunks and pages', async () => {
    const result = await ask(user, { message: 'What are the termination conditions?', documentIds: [contract.id, handbook.id] });

    expect(result.status).toBe(200);
    expect(result.events.map((event) => event.event).filter((name) => name !== 'token')).toEqual(['meta', 'sources', 'done']);
    expect(result.events.filter((event) => event.event === 'token').length).toBeGreaterThan(5); // really streamed

    const answer = result.answer!;
    expect(answer.status).toBe('COMPLETE');
    expect(answer.content.replace(/\s+/g, ' ')).toContain('thirty days written notice');
    expect(answer.content).toMatch(/\[S\d\]/);
    expect(result.streamed.replace(/\s+/g, ' ')).toContain('thirty days written notice');

    // Every citation is one of the chunks retrieval returned for THIS question…
    expect(answer.citations.length).toBeGreaterThan(0);
    for (const citation of answer.citations) {
      const source = result.sources.find((item) => item.chunkId === citation.chunkId);
      expect(source, citation.marker).toBeDefined();
      expect(answer.content).toContain(`[${citation.marker}]`);

      // …and its document + page match what is stored for that chunk.
      const stored = await prisma.documentChunk.findUniqueOrThrow({ where: { id: citation.chunkId } });
      expect(stored.userId).toBe(user.id);
      expect(citation.pageStart).toBe(stored.pageStart);
      expect(stored.content).toContain(citation.snippet.replace(/…$/, '').slice(0, 60));
    }
    expect(answer.citations[0]).toMatchObject({ documentName: 'Employment Contract.pdf', pageStart: 2, label: 'Employment Contract.pdf, Page 2' });

    // The cited source can be opened and shows the passage.
    const source = await request(app).get(`/api/sources/${answer.citations[0]!.chunkId}`).set('Cookie', user.cookie);
    expect(source.status).toBe(200);
    expect(source.body.source).toMatchObject({ documentId: contract.id, pageStart: 2, isCurrentVersion: true, label: 'Employment Contract.pdf, Page 2' });
    expect(source.body.source.content.replace(/\s+/g, ' ')).toContain('thirty days written notice');

    // The original file can be opened too.
    const file = await request(app).get(`/api/documents/${contract.id}/file`).set('Cookie', user.cookie);
    expect(file.status).toBe(200);
    expect(file.headers['content-type']).toBe('application/pdf');
  });

  it('sends the system prompt, fenced context and prior turns to the model', async () => {
    const provider = scriptedProvider(() => ['The notice period is thirty days [S1].']);
    setAiProvider(provider);

    const first = await ask(user, { message: 'What are the termination conditions?', documentIds: [contract.id, handbook.id] });
    await ask(user, { message: 'And what about payment deadlines?', conversationId: first.conversation!.id });

    const [firstCall, secondCall] = provider.calls;
    expect(firstCall![0]).toEqual({ role: 'system', content: SYSTEM_PROMPT });
    expect(firstCall!.at(-1)!.content).toMatch(/<source id="S1" document="Employment Contract\.pdf" page="2">/);
    expect(firstCall!.at(-1)!.content.trimEnd().endsWith('Question: What are the termination conditions?')).toBe(true);

    // Second turn carries the conversation history (without stale [S#] markers).
    expect(secondCall!.map((message) => message.role)).toEqual(['system', 'user', 'assistant', 'user']);
    expect(secondCall![1]!.content).toBe('What are the termination conditions?');
    expect(secondCall![2]!.content).toBe('The notice period is thirty days.');
  });

  it('strips citations the model invents and never fabricates page numbers', async () => {
    setAiProvider(scriptedProvider(() => ['Notice is thirty days [S1]. ', 'The CEO is Batman [S42]. ', '[Employment Contract.pdf, Page 99]']));
    const result = await ask(user, { message: 'What are the termination conditions?', documentIds: [contract.id, handbook.id] });
    const answer = result.answer!;

    expect(answer.content).toContain('[S1]');
    expect(answer.content).not.toContain('[S42]');
    expect(answer.citations).toHaveLength(1);
    expect(answer.citations[0]!.chunkId).toBe(result.sources[0]!.chunkId);
    // A page number the model typed itself never becomes a citation.
    expect(answer.citations.some((citation) => citation.pageStart === 99)).toBe(false);
  });

  it('refuses instead of guessing when the documents do not contain the answer', async () => {
    const offTopic = await ask(user, { message: 'Quantum chromodynamics lattice gauge?', documentIds: [contract.id, handbook.id] });
    expect(offTopic.answer!.content).toBe(REFUSAL_MESSAGE);
    expect(offTopic.answer!.citations).toEqual([]);
  });

  it('restricts answers to the selected documents and remembers the scope', async () => {
    const scoped = await ask(user, { message: 'What are the termination conditions?', documentIds: [handbook.id] });
    expect(scoped.sources.every((source) => source.documentId === handbook.id)).toBe(true);
    expect(scoped.answer!.content).not.toContain('thirty days');

    // Follow-up without documentIds keeps the conversation's scope.
    const followUp = await ask(user, { message: 'What about thirty days written notice?', conversationId: scoped.conversation!.id });
    expect(followUp.sources.every((source) => source.documentId === handbook.id)).toBe(true);
  });

  it('saves the partial answer when generation is stopped', async () => {
    const abort = new AbortController();
    setAiProvider(scriptedProvider(() => ['Either ', 'party ', 'may ', 'terminate ', '[S1] ', 'and ', 'much ', 'more ', 'text']));

    const turn = await prepareTurn(user.id, { message: 'What are the termination conditions?', documentIds: [contract.id] });
    const events: { event: string; data: any }[] = [];
    await runTurn(
      turn,
      (event, data) => {
        events.push({ event, data });
        if (events.filter((item) => item.event === 'token').length === 3) abort.abort();
      },
      abort.signal,
    );

    const done = events.at(-1)!;
    expect(done.event).toBe('done');
    expect(done.data.status).toBe('STOPPED');
    expect(done.data.assistantMessage.content).toBe('Either party may ');

    const stored = await prisma.message.findMany({ where: { conversationId: turn.conversation.id }, orderBy: { createdAt: 'asc' } });
    expect(stored.map((message) => [message.role, message.status])).toEqual([
      ['USER', 'COMPLETE'],
      ['ASSISTANT', 'STOPPED'],
    ]);
  });

  it('reports upstream model failures as an error event without crashing', async () => {
    const real = new LocalAiProvider();
    setAiProvider({
      name: 'down',
      embeddingModel: real.embeddingModel,
      embed: (texts) => real.embed(texts),
      // eslint-disable-next-line require-yield
      async *streamChat() {
        throw Object.assign(new Error('Incorrect API key'), { status: 401 });
      },
    });
    const result = await ask(user, { message: 'What are the termination conditions?', documentIds: [contract.id, handbook.id] });
    const error = result.events.at(-1)!;
    expect(error.event).toBe('error');
    expect(error.data.message).toMatch(/API key/);
    expect(error.data.message).not.toMatch(/Incorrect/); // raw upstream text is not leaked
  });

  it('accepts a document sent without any text, but rejects a completely empty message', async () => {
    const provider = scriptedProvider(() => ['Summary [S1].']);
    setAiProvider(provider);

    const empty = await ask(user, { message: '' });
    expect(empty.status).toBe(400);

    const sent = await ask(user, { message: '', documentIds: [contract.id] });
    expect(sent.status).toBe(200);
    expect(sent.sources.length).toBeGreaterThan(0);
    expect(sent.conversation!.title).not.toBe('');
    expect(JSON.stringify(provider.calls[0])).toContain('summary of the attached');
    setAiProvider(undefined);
  });

  it('uses only the documents attached to the chat, never the rest of the library', async () => {
    const provider = scriptedProvider(() => ['Paris [S1].']);
    setAiProvider(provider);

    // Nothing attached: a normal assistant. No retrieval, no sources, no citations, no document text in the prompt.
    const none = await ask(user, { message: 'What is the capital of France?' });
    expect(none.sources).toEqual([]);
    expect(none.answer!.citations).toEqual([]);
    expect(none.answer!.content).not.toMatch(/\[S\d+\]/);
    expect(provider.calls).toHaveLength(1);
    expect(provider.calls[0]![0]!.content).toBe(GENERAL_SYSTEM_PROMPT);
    expect(JSON.stringify(provider.calls[0])).not.toContain('<source');
    setAiProvider(undefined);

    // Two chats, two different attachments: fully independent.
    const chatA = await ask(user, { message: 'What are the termination conditions?', documentIds: [contract.id] });
    const chatB = await ask(user, { message: 'What are the termination conditions?', documentIds: [handbook.id] });
    expect(chatA.sources.every((source) => source.documentId === contract.id)).toBe(true);
    expect(chatB.sources.every((source) => source.documentId === handbook.id)).toBe(true);

    // Adding a document to a running chat widens only that chat.
    const widened = await request(app).patch('/api/conversations/' + chatB.conversation!.id).set('Cookie', user.cookie).send({ documentIds: [handbook.id, contract.id] });
    expect(widened.body.conversation.documentIds).toEqual([handbook.id, contract.id]);
    const again = await ask(user, { message: 'What are the termination conditions?', conversationId: chatB.conversation!.id });
    expect(again.sources.some((source) => source.documentId === contract.id)).toBe(true);
    const untouched = await request(app).get('/api/conversations/' + chatA.conversation!.id).set('Cookie', user.cookie);
    expect(untouched.body.conversation.documentIds).toEqual([contract.id]);
  });

  it('keeps a document attached after it is sent, for every follow-up question', async () => {
    const first = await ask(user, { message: 'What are the termination conditions?', documentIds: [contract.id] });
    const conversationId = first.conversation!.id;

    // The document is recorded on the message that carried it…
    const history = await request(app).get('/api/chat/' + conversationId + '/messages').set('Cookie', user.cookie);
    expect(history.body.messages[0].attachments).toEqual([expect.objectContaining({ id: contract.id, name: 'Employment Contract.pdf', fileType: 'pdf' })]);
    expect(history.body.messages[1].attachments).toEqual([]);

    // …and later questions, sent with no attachments at all, still use it.
    for (const message of ['And what about payment deadlines?', 'Who is the employer?']) {
      const next = await ask(user, { message, conversationId });
      expect(next.sources.length).toBeGreaterThan(0);
      expect(next.sources.every((source) => source.documentId === contract.id)).toBe(true);
    }

    // Attaching a second document later adds to the chat (and only that message shows it as new).
    const more = await ask(user, { message: 'How much is the stipend?', conversationId, documentIds: [contract.id, handbook.id] });
    expect(more.sources.some((source) => source.documentId === handbook.id)).toBe(true);
    const after = await request(app).get('/api/conversations/' + conversationId).set('Cookie', user.cookie);
    expect(after.body.conversation.documentIds.sort()).toEqual([contract.id, handbook.id].sort());
    const last = after.body.conversation.messages.filter((m: { role: string }) => m.role === 'user').at(-1);
    expect(last.attachments.map((a: { id: string }) => a.id)).toEqual([handbook.id]);
  });

  it('validates chat input', async () => {
    expect((await ask(user, { message: '   ' })).status).toBe(400);
    expect((await ask(user, { message: 'x'.repeat(4001) })).status).toBe(400);
    expect((await ask(user, { message: 'hi', conversationId: 'does-not-exist' })).status).toBe(404);
    expect((await ask(user, { message: 'hi', documentIds: ['does-not-exist'] })).status).toBe(400);
  });
});

describe('conversations', () => {
  it('persists history, supports rename, and deletes messages with the conversation', async () => {
    const user = await createUser();
    const handbook = await uploadAndProcess(user, 'handbook.md', HANDBOOK_TEXT);

    const first = await ask(user, { message: 'How much is the home office stipend?', documentIds: [handbook.id] });
    const conversationId = first.conversation!.id;
    expect(first.conversation!.title).toBe('How much is the home office stipend?');
    await ask(user, { message: 'When must lost devices be reported?', conversationId });

    const history = await request(app).get(`/api/chat/${conversationId}/messages`).set('Cookie', user.cookie);
    expect(history.body.messages.map((message: { role: string }) => message.role)).toEqual(['user', 'assistant', 'user', 'assistant']);
    expect(history.body.messages[1].content).toContain('five hundred dollars');
    expect(history.body.messages[1].citations[0].label).toBe('handbook.md, Section 1');

    const list = await request(app).get('/api/conversations').set('Cookie', user.cookie);
    expect(list.body.conversations).toHaveLength(1);

    const renamed = await request(app).patch(`/api/conversations/${conversationId}`).set('Cookie', user.cookie).send({ title: '  Stipend questions  ' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.conversation.title).toBe('Stipend questions');
    expect((await request(app).patch(`/api/conversations/${conversationId}`).set('Cookie', user.cookie).send({ title: '' })).status).toBe(400);

    const full = await request(app).get(`/api/conversations/${conversationId}`).set('Cookie', user.cookie);
    expect(full.body.conversation).toMatchObject({ title: 'Stipend questions' });
    expect(full.body.conversation.messages).toHaveLength(4);

    const deleted = await request(app).delete(`/api/conversations/${conversationId}`).set('Cookie', user.cookie);
    expect(deleted.status).toBe(204);
    expect(await prisma.message.count({ where: { conversationId } })).toBe(0);
    expect((await request(app).get(`/api/conversations/${conversationId}`).set('Cookie', user.cookie)).status).toBe(404);
  });

  it('creates an empty conversation with a document scope', async () => {
    const user = await createUser();
    const document = await uploadAndProcess(user, 'handbook.md', HANDBOOK_TEXT);
    const created = await request(app).post('/api/conversations').set('Cookie', user.cookie).send({ documentIds: [document.id] });
    expect(created.status).toBe(201);
    expect(created.body.conversation).toMatchObject({ title: 'New conversation', documentIds: [document.id] });
  });
});
