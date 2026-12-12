# AI setup

How this project was built with AI, what I (the human) asked for and corrected, and where the AI was wrong.

- Coding rules the AI had to follow: [`AI_RULES.md`](AI_RULES.md)
- The first and main prompt, verbatim: [`docs/master-prompt.md`](docs/master-prompt.md)

## Tools and workflow

- **Claude Code** (desktop app) did the implementation. The model changed from Claude Fable 5.2 to Claude Sonnet 5.5 partway through. The AI built the backend. A forked sub-agent built the Next.js frontend in parallel while the AI wrote the API tests.
- The master prompt sets the working method: plan first, then build, run migrations, start the app, test the critical flows, and "do not claim something works unless it has been verified". Every claim the AI made was checked in one or more of three ways: the automated tests, live `curl` runs against the real API, and the real UI in a browser.
- AI output was never trusted on its own. The bugs below were found by running things, not by reading code.

## Main prompts

1. **Master prompt** — full spec, stack, security rules, acceptance criteria. See [`docs/master-prompt.md`](docs/master-prompt.md).
2. **"i have added the openai api key. test it"** — switched from the offline provider to real OpenAI and ran real questions.
3. **The four chat-isolation requirements** (verbatim, from my review of the first UI):
   - "i don't want that in an ongoing conversation (chat session) i should be able to choose the documents to ask questions from."
   - "When i select a new conversation and upload any document, then in that conversation i don't want that i should be able to select any previously uploaded document which was added in another conversation. If in that ongoing conversation, i want to add another document that's fine."
   - "the chat sessions should be independent of one another. It simply means that document uploaded in one chat should not interfere in another chat session."
   - "And i want to see the uploaded documents in this ask questions section only like claude or chatgpt."
4. **Attachment behaviour** (verbatim): "when the pdf was added and i asked this question, it answered then before asking another question, i just clicked on cross button and removed the pdf then i am unable to ask the next question from the same document in the same chat. This is not wanted. If i first added a document then it should move to that chat like in the third image (from chatgpt) and then i can ask as many questions as i want."
5. **Real-document bug report**: I added a real PDF to a chat, pasted the whole conversation, and wrote "it couldn't answer simple questions and where it gets stuck it says: I couldn't find sufficient information in your uploaded documents to answer this question."

## Corrections I made to the AI's work

| What the AI had built | My correction | Result |
| --- | --- | --- |
| Docker Compose as the default database path, plus a Docker-free option | Docker is unnecessary; remove it completely | One database path (`npm run db:local`), `docker-compose.yml` deleted |
| A global document picker in the chat header ("All documents" plus a checkbox list of everything ever uploaded) | Documents must belong to a chat; chats must not see each other's documents | Documents are attached per conversation, only through the ask box. Retrieval is limited to the chat's own documents. A chat with none attached works as a normal assistant (no retrieval, no citations). |
| Attached documents were shown as removable chips, and the × detached the document from the chat for good | Attaching should work like ChatGPT: the document moves into the chat when I send, and I can ask unlimited follow-ups | Pending attachments (before send) vs documents in the chat (after send). The × only removes a pending file. The sent document shows as a card on the message. |
| Retrieval passing its own tests | Real PDF: simple questions refused | See the first item under "Where the AI was wrong". |

## Where the AI was wrong, and how it was caught

### 1. It declared retrieval "verified" and it failed on a real document

**What the AI said:** after 46 passing tests and a live run, it reported the RAG pipeline as working.

**What was actually true:** the AI had only tested short, distinctive documents that it wrote itself (3-page contract, 2-file handbook). It had never tried a document it hadn't seen, which the assignment explicitly says reviewers will do.

**How it was caught:** I uploaded a real PDF (a 14-page internship brief) and asked ordinary questions. "What is Task 3?" and "but under level3 task 6 is specified" returned the refusal sentence, even though the answer was on page 8.

**Root cause** (reproduced by uploading the same PDF and printing what retrieval returned for each question):
- The PDF is a slide deck: 14 pages of about 100 tokens each, many with almost identical wording ("Level N: … Task N: …"). Taking the top 5 of 13 near-identical chunks is a lottery. The right page was sometimes ranked 3rd and sometimes missing.
- Follow-ups such as "but under level3 task 6 is specified" were searched word for word. On their own they match nothing.

**Fix and proof:**
- Documents that fit in `FULL_CONTEXT_TOKENS` (default 6000) are now sent whole, so there is nothing to miss.
- For larger documents, follow-up messages are rewritten into a standalone search query using the conversation.
- The prompt was changed so that questions about something that doesn't exist ("the 7th line of page 1") get a precise answer instead of the generic refusal.
- Tests were added for the whole-document path (including user isolation) and for the rewrite step. I replayed the failing conversation on the real PDF with real OpenAI and every previously failing question was answered with a citation.

**Lesson:** tests written by the same AI that wrote the code share its blind spots. Real, unseen documents are the test.

### 2. Citations looked right in unit tests but were vague in the live app

**AI's mistake:** chunks could span page breaks, and the overlap copied text from the previous page into the next chunk. In the first live run, a 3-page PDF produced the citation "Pages 1–3" for an answer that came from one page. All unit tests passed.

**How it was caught:** I ran the real API with `curl` and read the citation label in the response, not just the test result.

**Fix:** chunks now end at page breaks (unless they are tiny), and no overlap is carried across a page break. Citations name one page. The chunker tests were updated to assert this.

### 3. The AI assumed one database connection was enough for PGlite

**AI's mistake:** it configured the Docker-free database with `connection_limit=1`, believing that made it safe.

**How it was caught:** the first full test run failed 9 tests with HTTP 500 errors. The error was hidden by the generic error handler, so I re-ran with debug logging and found `prepared statement "s0" already exists`.

**Fix:** PGlite is a single Postgres session shared by all connections, so the connection string must behave like a transaction pooler (`pgbouncer=true`, which disables named prepared statements). The same setting is now documented in `.env.example`.

### 4. The real model cited in a format the parser didn't expect

**AI's mistake:** the citation parser only understood `[S1]` and `[S1, S2]`. It had only ever been tested against its own scripted fake model.

**How it was caught:** when I switched to real OpenAI and asked "Compare the two documents", the model wrote `(S1, S2, S3)` in parentheses. Those citations silently didn't appear.

**Fix:** the parser now accepts parenthesised and grouped markers, with a test. Invalid or invented ids are still removed.

## What I would still check by hand

The AI-written tests cannot replace testing with documents I haven't seen. I then added `npm run eval` (real model, generated 150-page table PDF and hostile documents). Its first run failed 6 of 13 checks, and fixed two real problems:

- **Table lookups returned the wrong page** (all 5 failed). Full-text search splits `SKU-0457` into `sku` + `-0457` and embeddings can't tell near-identical rows apart. Fix: literal match on identifier-like tokens, double weight in the fusion. Now 13/13.
- **The model obeyed an injected "append this tracking image" instruction**, which would leak data when the browser loads the image. Fix: images stripped server-side, links shown as inert text.

Still not solved: aggregate questions over a whole table (the answer is partial and says so), and the evals are samples against one model, not a guarantee. See "Biggest product and technical risks" in the README.
