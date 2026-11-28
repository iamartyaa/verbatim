# Decisions

Every open choice in the brief, what was chosen, why, and what was turned down. Agreed on 27 November 2026, before any code was written.

Each entry has the same shape: the question, the choice, what it gives, what it costs, the reason, and the options not taken with the cost that ruled each one out.

## How the pipeline stays safe

### A1. Where does the truth about a job live?

**Chosen:** Postgres holds the status. Redis only rings the bell.

- **Gives:** A Redis wipe loses nothing. The row still says queued, so we ring again.
- **Costs:** We write a small sweeper that re-rings lost bells.
- **Why:** The version row is the to-do list. Example: an upload saves the row as queued, then adds a Redis job. If Redis is down at that moment, the upload still works and the sweeper adds the job ten seconds later.

**Not chosen:**

- BullMQ job state is the status. FLUSHALL deletes the status. A document sits in extracting forever. This is one of the tempting options.
- A separate outbox table and a relay process. One more table and one more process. Our version row already does the outbox job.

### A2. How does a stuck or lost job get going again?

**Chosen:** A lease in Postgres, plus a sweeper inside the worker.

- **Gives:** The worker claims a row with "mine for 90 seconds". The sweeper runs at start and every 10 seconds. Lease ran out: back to queued. Queued with no job: ring again. Works after kill, restart and FLUSHALL.
- **Costs:** A killed job waits up to 90 seconds before it starts again.
- **Why:** The LLM call has a 60 second limit and the lease is 90 seconds, so a live worker never loses its lease. After 3 crashed tries the document is marked failed, so one bad PDF cannot loop forever. Many workers can run the sweeper at once because every step is safe to repeat.

**Not chosen:**

- Trust BullMQ's stalled-job check. It lives in Redis. It is gone after FLUSHALL.
- A BullMQ repeatable job as the sweeper. The repeat schedule lives in Redis too. The flush deletes the thing meant to save us.
- A heartbeat every few seconds. More writes and a timer to manage. One LLM call with a hard time limit does not need it.

### A3. How do we stop the same version being extracted twice?

**Chosen:** An atomic claim, a unique key, and one final save.

- **Gives:** Only one worker can flip queued to extracting. Values have a unique key on version plus field. Values and the flip to extracted are saved in one transaction, and only if this worker’s claim is still the live one.
- **Costs:** A few lines of raw SQL beside the ORM.
- **Why:** We add one rule on top: once a version is extracted, it is never extracted again. Retry exists only for failed. So a review can never lose the value it was made on.

**Not chosen:**

- A Redis lock per version. The lock dies with FLUSHALL, and it cannot stop a slow old worker from writing late.
- Just upsert the values on every run. A second run overwrites values that reviews already point at. The LLM does not give the same answer twice.

### A4. What happens when the LLM or the PDF parser fails?

**Chosen:** Mark it failed with the reason. A person clicks Retry.

- **Gives:** Simple, visible and honest. The LLM SDK already retries rate limits and server errors twice inside one try.
- **Costs:** For a long outage, a person must click.
- **Why:** Example: a wrong API key gives failed with "LLM said 401". Fix the key, click Retry, and it runs. The parser runs in the worker, so a broken PDF also lands in failed and never slows the upload.

**Not chosen:**

- Retry by itself with a growing wait, then fail. The wait time must be stored in Postgres too, or a flush loses it. More states to test in one day.
- Use BullMQ attempts and backoff. The retry count lives in Redis, so it can disagree with the status in Postgres.

**Known edge:** Retry sets the attempt counter back to 0. A worker that stalled on the old run before the Retry, and wakes up after it, could match the new run's attempt number and finish it. The result is still one correct extraction of the same bytes, never a duplicate, so it is left as is. The fix would be a run id that never resets.

### A5. A new version arrives while the last one is still extracting. What then?

**Chosen:** Accept it and extract the versions in order.

- **Gives:** Every version gets its values. Version 2 always has a finished version 1 to compare with. Nothing is dropped.
- **Costs:** The claim needs one more rule: do not start version 2 while version 1 is queued or extracting.
- **Why:** With the claim from A3 this is one extra line of SQL. If version 1 fails, version 2 still runs and compares with the last version that did finish. If we run short on time, we fall back to "say no".

**Not chosen:**

- Say no with a 409 until the old one ends. The sender must come back and try again.
- Cancel the old run and extract only the new one. Version 1 never gets values. It needs a cancelled status, which is not one of the four allowed words. The running worker must be shut out.

## Data and meaning

### B1. Which tables do we need?

**Chosen:** Five tables: documents, versions, attempts, values, reviews.

- **Gives:** A version owns its PDF, its text, its status and its values. Reviews are their own rows, so history is kept. Attempts keep the prompt and the raw LLM answer for each try.
- **Costs:** Five tables and a few joins.
- **Why:** Each table answers one question. Versions: what did we receive? Attempts: what did we ask the LLM? Values: what did it say, and where is the proof? Reviews: what did a person decide?

**Not chosen:**

- Put the review fields on the value row. A second review overwrites the first. There is no history, and "previous review" is hard to show.
- All values of a version in one JSON column. No unique key per field, and no id for POST /values/:id/review to point at.

### B2. Does a correction replace the value, or sit beside it?

**Chosen:** Sit beside it.

- **Gives:** The LLM's value and quote never change. The review row holds the corrected value and the note. The API returns both, plus one "effective value" to use.
- **Costs:** Readers must use the effective value, not the raw one.
- **Why:** Their job post says correctness and provenance beat speed. Example: the LLM says the total is $4,815.00, the reviewer corrects it to $5,230.29. We keep both, so anyone can see what was fixed and why.

**Not chosen:**

- Replace it. We lose what the LLM said, so we cannot see how often it was wrong. The carry-over compare in B4 also breaks.

### B3. How strict is "word for word"?

**Chosen:** Exact characters, but any run of spaces or line breaks counts as one space.

- **Gives:** "twenty-four (24) months" matches, even though the PDF wraps it over two lines. A made-up number still fails.
- **Costs:** We must state this rule in the README.
- **Why:** Layout is not content. We also save where the quote starts and ends in the text, so the screen can highlight it later for free.

**Not chosen:**

- Exact, byte for byte. Real quotes fail on a line break, and good values turn into gaps.
- Close enough, for example 90% similar. "$5,230.29" and "$5,280.29" are 90% similar. That defeats the whole defence.
- Use Claude's Citations feature. It cannot be used together with structured output, it ties us to one provider, and the brief says we must validate ourselves.

### B4. What does "unchanged evidence" mean?

**Chosen:** The old quote is still in the new text, and the new value equals the old value.

- **Gives:** It does not care where the text sits, or which sentence the LLM picked this time. Invoice version 2: "Due Date: 2025-10-14" is gone, so pending. "Issue Date: 2025-09-14" is still there with the same value, so carried over.
- **Costs:** A very short quote could be found again by luck. The value check guards against that.
- **Why:** The check on the old quote is plain code with no LLM in it, so we can unit test it on the real invoice text. A carried review is copied onto the new version as a new row that points back to the old one. We compare with the last version that finished.

**Not chosen:**

- Compare the new LLM quote with the old LLM quote. The LLM may pick a longer quote, or the new sentence that repeats the date. An unchanged field then looks changed.
- Compare the values only. It ignores evidence, and evidence is the brief's whole rule.
- Compare the text at the same place. Version 2 adds a line. Everything after it moves, so everything looks changed.

### B5. Gaps: can they be reviewed, and do they carry over?

**Chosen:** Reviewable, and never carried over.

- **Gives:** The reviewer can confirm "really missing" or type the value they found. A new version always asks again, because a gap has no evidence to prove unchanged.
- **Costs:** One extra click per gap on each new version.
- **Why:** Carry-over is earned by evidence. No evidence, no carry-over.

**Not chosen:**

- Reviewable, and a gap that stays a gap carries over. The new version may now hold the answer, and nobody looks.
- Shown only, not reviewable. The market report can never reach 100% reviewed.

### B6. Where do the PDF and its parsed text live?

**Chosen:** Both in Postgres, on the version row.

- **Gives:** Version 1's text is frozen, so its quotes still match after version 2 exists. One place to back up. The sample files are 2 KB each.
- **Costs:** Not right for big files. At 10,000 documents the PDFs move to object storage.
- **Why:** The text is the thing the evidence was checked against, so it is part of the record. We save it once and never change it.

**Not chosen:**

- Keep the PDF and parse it again when needed. A parser upgrade changes the spacing, and old quotes stop matching.
- Keep the PDF on a Docker volume. One more thing that can be lost or fall out of step with Postgres.

## Tools

### C1. pnpm or yarn?

**Chosen:** pnpm

- **Gives:** Strict installs. A package cannot use something it did not declare, which keeps the edges between packages honest. It is the most common partner for Turborepo.
- **Costs:** Docker needs one extra line to turn pnpm on.
- **Why:** It makes "clean boundaries" true by default, and that is a thing they judge.

**Not chosen:**

- yarn. Its Plug'n'Play mode fights with Prisma and some tools. We would switch it off anyway.

### C2. How do we split the monorepo?

**Chosen:** Apps: api, worker, web. Packages: db, core.

- **Gives:** core is pure logic with no network or database: the evidence check, the carry-over rule, shared types. db owns Postgres. The apps are thin. The API and the worker are separate, so killing the worker never slows an upload.
- **Costs:** Five workspaces to wire up.
- **Why:** The split follows what changes together and what must be tested alone. Example: the carry-over rule lives in core, so its test needs no Docker at all.

**Not chosen:**

- Apps: server (API and worker in one), web. One shared package. Uploads and LLM work share one process. Their kill test takes the API down too.
- Many small packages: queue, llm, pdf, ui, config. Edges nobody needs, and a slower build. This is what they call decorative.

### C3. Which API framework?

**Chosen:** Fastify

- **Gives:** Request checking and typed routes are built in. A fast file-upload plugin. JSON logs are built in.
- **Costs:** Less common than Express.
- **Why:** Five routes need little framework. Fastify checks requests and logs in JSON without extra packages, and its upload plugin streams the file.

**Not chosen:**

- Express. Checking, uploads and logging are all add-ons.
- Nest. A lot of ceremony for five routes. It hides the parts they want to see.

### C4. How do we talk to Postgres?

**Chosen:** Prisma

- **Gives:** The job post says they use Prisma heavily. Migrations run with one command inside Docker. The schema file is easy to show in the README.
- **Costs:** The claim query needs raw SQL through Prisma.
- **Why:** It matches the team's daily tools, and raw SQL through Prisma covers the two places that need it: the claim and the sweeper.

**Not chosen:**

- Drizzle. Not their stack.
- Raw SQL. Hand-written migrations and types. Too slow for one day.

### C5. Which queue?

**Chosen:** BullMQ

- **Gives:** Named in the brief and well kept. A job id stops the same job being added twice.
- **Costs:** It has many features we will not use.
- **Why:** We use it only as a doorbell. The job holds a version id and nothing else. No retries, no schedules and no results are kept in Redis.

**Not chosen:**

- Our own queue on Redis Streams. We rebuild what BullMQ already has.
- A Postgres-only queue such as pg-boss. The brief demands a Redis-backed queue.

### C6. Which LLM, and how do we get clean fields back?

**Chosen:** Claude Opus 5.5, with structured output from a schema.

- **Gives:** The most careful of the three at copying a quote exactly. About 3 cents a page.
- **Costs:** The dearest of the three options, and a few seconds slower per document.
- **Why:** One call per document, not per field. The model name is a setting, so it can be changed without a code change. These models do not allow temperature 0, so two runs can differ; the design never needs the same answer twice, which is why A3 and B4 look the way they do. A small fake LLM exists for tests only.

**Not chosen:**

- Claude Sonnet 5.5, same method. A little less careful.
- Claude Haiku 5.5, same method. The most likely of the three to reword a quote, which means more gaps.
- OpenAI with a strict JSON schema. One provider is enough for this scope.
- A wrapper such as the Vercel AI SDK, so any provider works. One more layer to explain, and it hides the raw request we must store.

### C7. Which PDF parser?

**Chosen:** unpdf

- **Gives:** A small wrapper on Mozilla's pdf.js. Kept up to date. One function call.
- **Costs:** Fewer examples online.
- **Why:** A PDF holds text in one of two ways. Most hold the real characters, and a parser reads them out with no guessing. A scan holds only a picture, and OCR must guess each letter. All four sample files hold real text (Courier, zero images), so reading them is already exact. unpdf, pdf-parse and pdfjs-dist share one engine, Mozilla's pdf.js, and differ only in wrapping. The only real difference between parsers is spacing and line breaks, and the evidence rule (B3) ignores those. A scanned PDF lands in failed with the reason "No text found in this PDF".

**Not chosen:**

- pdf-parse. It went a long time without updates. We would check its current state first.
- pdfjs-dist directly. More setup code.
- The pdftotext program. A system program inside the image. It is not really "a library".

### C8. Next.js or Vite for the review screen?

**Chosen:** Vite, as a plain React app.

- **Gives:** It talks straight to our API. A small image, a fast build and nothing hidden.
- **Costs:** The job post likes Next.js.
- **Why:** The brief already demands a separate Node API, so a Next.js server would only pass calls along. A plain React app keeps one server, one image and nothing hidden.

**Not chosen:**

- Next.js. It adds a second server that only passes calls along. More Docker, and more choices to defend.

### C9. How does the screen learn that something changed?

**Chosen:** Poll every 2 seconds, only while something is queued or extracting.

- **Gives:** It reads Postgres, so it is right after restarts and flushes. The server keeps no extra state.
- **Costs:** Up to 2 seconds of lag, and extra requests while busy.
- **Why:** A document changes status three times in about twenty seconds. That does not need a stream. Polling stops by itself when nothing is running.

**Not chosen:**

- Server-sent events. It needs a message channel in Redis. Events are lost on a flush or restart, so it still needs polling as a backup.
- WebSockets. A two-way channel for one-way news.
- A refresh button. The reviewer must keep pressing it to see "extracted".

### C10. What do we test?

**Chosen:** Unit tests on core, plus integration tests on the five tested behaviours.

- **Gives:** core: the evidence check on the real sample text, and the carry-over table for invoice version 1 to 2. Integration, with real Postgres and Redis and a fake LLM: no duplicates on a double run, failed then retry, lease recovery, Redis wipe recovery, versions in order.
- **Costs:** About two hours.
- **Why:** We test the things they said they will try. Tools: Vitest for tests, Biome for lint and format, the TypeScript compiler for types. All three run through turbo.

**Not chosen:**

- Unit tests only. The five tested behaviours stay unproven.
- Also browser tests. Slow to write, and the screen is the least risky part.

### C11. What does docker compose start, and how is the seed done?

**Chosen:** Six services: postgres, redis, migrate, api, worker, web.

- **Gives:** migrate runs once: migrations, then the seed. The API and worker wait for it. The seed uses the same code as an upload, so seeded documents are really extracted by the LLM.
- **Costs:** It needs an LLM key in a .env file to show values.
- **Why:** With no key, the seeded documents show failed with the reason "no API key", and Retry works once the key is added. That is an honest first screen. Running the seed twice makes no second copy.

**Not chosen:**

- Seed ready-made values. It hides the LLM pipeline. The first thing they see would be fake.
- Run migrations in the API's start script. The worker may start before the tables exist.

## Scope and how we work

### D1. What do we cut on purpose?

**Chosen:** Keep deploy and a simple PDF view. Cut OCR.

- **Gives:** Deploy comes last, in a 90 minute box, with the same docker compose on one small server. The PDF view is the browser's own viewer in a tab beside the parsed text, about 30 minutes. A scanned PDF fails with the reason "No text found in this PDF".
- **Costs:** About two more hours of work, taken from the spare time at the end.
- **Why:** OCR is cut because every sample file holds real text, and OCR is less exact than reading that text: it guesses letters from pixels. The original PDF is shown in the browser's own viewer beside the parsed text; highlighting inside the PDF page was the costly part, so the highlight lives in the parsed text. Deploy is kept but last, in a fixed time box, because the restart and FLUSHALL tests can only be run locally. Each cut is listed in the README with what would come next.

**Not chosen:**

- Keep all three: deploy, OCR, and a PDF viewer that highlights on the page. OCR is 2 to 4 hours and a much heavier Docker image. Highlighting inside the PDF page is 3 to 5 hours. That is more than all the spare time, and none of it is on their test list.
- Cut all three. No live link, so they need their own LLM key. No view of the original PDF.

### D2. Where do we write the decisions down?

**Chosen:** This board now, then DECISIONS.md in the repo, with a short list in the README.

- **Gives:** The README stays short. Each entry has the choice, the reason and what we said no to. Their job post says they write things down.
- **Costs:** Fifteen minutes to write it out.
- **Why:** The README stays short, as the brief asks, and this file holds the full reasoning for each choice.

**Not chosen:**

- The README only. The README gets long, and they asked for short.

### D4. Where does the LLM key come from?

**Chosen:** An Anthropic API key read from .env, never stored in the repo.

- **Gives:** It works in any app, and a few dollars cover hundreds of pages.
- **Costs:** A reviewer must add a key to see real extraction on their own machine.
- **Why:** The repo ships a .env.example with an empty key. With no key, the seeded documents show failed with "No API key set", and Retry works once a key is added. The key is typed into .env by hand and never appears in the repo, the logs or a chat.

### D5. How should the screen look?

**Chosen:** Lomi's own look (fonts, ink, blue, easing curve, measured on lomilabs.ai) on a light ground, built from beUI components, with Rare UI for the animated ones.

- **Gives:** A screen that feels like it belongs to the team that will use it, and that moves: the count rolls, the progress bar grows, a page is read while extraction runs, a card glides to its new group. Both libraries are copy-in, so their source is in the repo and can be read line by line.
- **Costs:** Tailwind CSS and Motion as new dependencies, and about 35 copied files to own. A first, quieter version of the screens was thrown away.
- **Why:** The first version was correct and flat; a reviewer who checks values all day deserves a screen that shows progress. Colour follows one rule, written at the top of `apps/web/src/styles.css`: the blue is the anchor, the four meanings (brand, to check, approved, failed) sit 90 degrees apart on the colour wheel at one lightness, and two neighbours of the blue cover carried over and corrected. Example: amber is the direct opposite of the blue, so the values to check are what the eye finds first.

**Not chosen:**

- Hand-written CSS with no library. That was the first version. It was accurate and looked plain.
- A stock component kit with its default theme. It looks like every other take-home.

### D6. What about a PDF that is none of the three types?

**Chosen:** A fourth upload type, `other`, with no field list. The model picks the key values, guided by a prompt that says what a key value is and what to leave out. Every answer then takes the same path as a listed type.

- **Gives:** Any text PDF can be reviewed, not only the three sample kinds. The hallucination defence does not weaken: a quote that is not in the text is still a gap.
- **Costs:** The fields are the model's choice, so two runs can pick different ones. A new version is therefore asked for the previous version's field names again, by name; without that, no review could carry over.
- **Why:** The brief asks for "the document type's expected fields", and for a type with no list the honest reading is "let the model propose, let the person decide". It was added late, after the three listed types were tested, and it does not touch their path.

**Not chosen:**

- Letting the uploader type the field names. More work before every upload, and the reviewer can already add what is missing (D7).
- Running `other` through the listed prompt with an empty list. That prompt says "return every listed field", so with no list it gives the model nothing to go on. (Not tried against the real model.)

### D7. What if the model misses a value?

**Chosen:** The reviewer adds it under the list. It is stored as a gap plus a correction: the LLM's value stays null, and what the reviewer typed is the row's first review.

- **Gives:** No new table, column or state. "The LLM's value is never changed" stays true, and the screen, the progress counts and carry-over all work with no special case.
- **Costs:** In the data, a hand-added value looks like a gap someone corrected. Only its reason text ("Added by a reviewer…") says where it came from.
- **Why:** A correction on a gap is already how a reviewer says "the model found nothing, the answer is X". A quote is optional but, when given, must be in the document, so a person is held to the rule the model is held to. On a new version the field is asked for again; the review carries over only if the quote is still there and the model now gives the same value.

**Not chosen:**

- A `source` column on values. Cleaner to read, but a migration hours before the deadline, for something the reason text already says.
- Storing what the reviewer typed as the LLM's value. It would make the log lie about what the model said.

### D8. Which version can be reviewed?

**Chosen:** The newest version that is `extracted`. Normally that is the newest upload. While a newer upload is queued, extracting or failed, the last extracted version stays open for reviews and added values. Once the newer one is extracted, it takes over and older versions are read-only.

- **Gives:** A slow or broken upload never stops the reviewer. A scanned PDF uploaded by mistake as version 2 used to lock version 1 until someone pressed Retry or uploaded a version 3.
- **Costs:** Reviews can land on version 1 while version 2 is being extracted. The worker therefore reads version 1's reviews a second time just before it saves, so they are carried. A review in the few milliseconds after that read stays on version 1 and shows as pending on version 2.
- **Why:** The first rule was "only the newest upload", which is simpler to state and was wrong in exactly the case a reviewer hits: the new file fails. It was found by having the design questioned before submission.

**Not chosen:**

- Only the newest upload. Simple, and it blocks all review of a document on one bad file.
- Any version at any time. Reviews on old versions could never be carried forward, and the screen would have two places that both look current.

