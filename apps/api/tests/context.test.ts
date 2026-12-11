import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { LocalAiProvider } from '../src/services/ai/local';
import { setAiProvider, type ChatMessage } from '../src/services/ai/provider';
import { standaloneQuery } from '../src/services/chat.service';
import { loadWholeIfSmall } from '../src/services/retrieval.service';
import { CONTRACT_PAGES, HANDBOOK_TEXT, SECRET_TEXT } from './fixtures';
import { createUser, makePdf, uploadAndProcess, type TestUser } from './helpers';

afterEach(() => setAiProvider(undefined));

describe('small documents are read whole', () => {
  let user: TestUser;
  let other: TestUser;
  let contract: { id: string };
  let handbook: { id: string };

  beforeAll(async () => {
    user = await createUser();
    other = await createUser();
    contract = await uploadAndProcess(user, 'Employment Contract.pdf', await makePdf(CONTRACT_PAGES));
    handbook = await uploadAndProcess(user, 'handbook.md', HANDBOOK_TEXT);
    await uploadAndProcess(other, 'secret.txt', SECRET_TEXT);
  });

  it('returns every chunk of the attached documents in page order when they fit the budget', async () => {
    const chunks = await loadWholeIfSmall({ userId: user.id, documentIds: [contract.id], maxTokens: 5000 });
    expect(chunks!.map((chunk) => chunk.pageStart)).toEqual([1, 2, 3]);
    expect(chunks!.every((chunk) => chunk.documentId === contract.id)).toBe(true);

    const both = await loadWholeIfSmall({ userId: user.id, documentIds: [contract.id, handbook.id], maxTokens: 5000 });
    expect(new Set(both!.map((chunk) => chunk.documentId))).toEqual(new Set([contract.id, handbook.id]));
  });

  it('falls back to top-K retrieval when the documents are too big, or when disabled', async () => {
    expect(await loadWholeIfSmall({ userId: user.id, documentIds: [contract.id], maxTokens: 50 })).toBeNull();
    expect(await loadWholeIfSmall({ userId: user.id, documentIds: [contract.id], maxTokens: 0 })).toBeNull();
    expect(await loadWholeIfSmall({ userId: user.id, documentIds: [], maxTokens: 5000 })).toBeNull();
  });

  it("never returns another user's documents, even when asked for them by id", async () => {
    const secret = await uploadAndProcess(other, 'memo.txt', SECRET_TEXT);
    expect(await loadWholeIfSmall({ userId: user.id, documentIds: [secret.id], maxTokens: 5000 })).toBeNull();
  });
});

describe('follow-up questions', () => {
  const history = [
    { role: 'user' as const, content: 'What is level 2?' },
    { role: 'assistant' as const, content: 'Level 2 is Intermediate, with Tasks 3 and 4 [S1].' },
  ];

  it('are rewritten into standalone queries using the conversation', async () => {
    const seen: ChatMessage[][] = [];
    setAiProvider({
      ...new LocalAiProvider(),
      name: 'rewriter',
      embeddingModel: 'local-hash-v1',
      embed: async () => [],
      streamChat: async function* () {},
      complete: async (messages: ChatMessage[]) => {
        seen.push(messages);
        return '"Task 3 under Level 2: Intermediate"';
      },
    });

    expect(await standaloneQuery('and task 3?', history)).toBe('Task 3 under Level 2: Intermediate');
    expect(seen[0]![1]!.content).toContain('User: What is level 2?');
    expect(seen[0]![1]!.content).not.toContain('[S1]'); // stale source ids are stripped
    expect(seen[0]![1]!.content).toContain('Latest message: and task 3?');
  });

  it('keep the original question when there is no history, no rewriter, or the rewriter fails', async () => {
    expect(await standaloneQuery('What is task 3?', [])).toBe('What is task 3?');
    expect(await standaloneQuery('and task 3?', history)).toBe('and task 3?'); // local provider cannot rewrite

    setAiProvider({
      ...new LocalAiProvider(),
      name: 'broken',
      embeddingModel: 'local-hash-v1',
      embed: async () => [],
      streamChat: async function* () {},
      complete: async () => {
        throw new Error('503');
      },
    });
    expect(await standaloneQuery('and task 3?', history)).toBe('and task 3?');
  });
});
