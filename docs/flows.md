# How data moves through Verbatim

Eleven flows, one diagram each. Every diagram shows which part talks to which, in order. Under each one: what Postgres and Redis hold, what the reviewer sees, how to try it yourself, and where the code is.

The last two sections are the questions a reviewer is likely to ask, with honest answers, and a list of what a test proves and what was only read from the code.

**The one rule behind all of it:** Postgres holds the truth. Redis only rings a bell. A job in Redis carries a version id and nothing else, so losing Redis loses nothing.

- [The parts](#the-parts)
- [The life of one version](#the-life-of-one-version)
- [1. First start](#1-first-start)
- [2. Upload a PDF](#2-upload-a-pdf)
- [3. Extraction](#3-extraction)
- [4. Approve or correct a value](#4-approve-or-correct-a-value)
- [5. A revised document and carry-over](#5-a-revised-document-and-carry-over)
- [6. A new version while the last one is still extracting](#6-a-new-version-while-the-last-one-is-still-extracting)
- [7. A failure, and Retry](#7-a-failure-and-retry)
- [8. A killed worker, or a restart](#8-a-killed-worker-or-a-restart)
- [9. Redis is down, or wiped](#9-redis-is-down-or-wiped)
- [10. The "other" type](#10-the-other-type)
- [11. A value added by hand](#11-a-value-added-by-hand)
- [Questions a reviewer might ask](#questions-a-reviewer-might-ask)
- [What a test proves, and what was only read from the code](#what-a-test-proves-and-what-was-only-read-from-the-code)

## The parts

```mermaid
flowchart LR
  B[Browser<br/>the two screens] -->|every request, one origin| N[web<br/>nginx: static files, /api proxy]
  N -->|/api/...| A[API<br/>Fastify]
  A -->|reads and writes| P[(Postgres<br/>the truth)]
  A -.->|rings: a job with a version id| R[(Redis<br/>a doorbell)]
  R -.->|job| W[Worker<br/>consumer and sweeper]
  W -->|claim, save, sweep| P
  W -.->|rings for queued rows| R
  W -->|one call per document| L[LLM<br/>Anthropic]
  M[migrate<br/>runs once: tables and seed] --> P
```

Solid lines carry data that must survive. Dotted lines are the bell: they can be lost and are sent again.

| Part | Its one job | Code |
| --- | --- | --- |
| Browser | Show what needs a decision, and send the decision | `apps/web/src` |
| web | Serve the built screens and pass `/api` to the API, so there is one origin and no CORS | `docker/nginx.conf` |
| API | Validate, write Postgres, answer. Never calls the LLM | `apps/api/src/app.ts` |
| Postgres | Documents, versions, values, reviews, every prompt and raw answer | `packages/db` |
| Redis | A queue of version ids. Nothing else | `packages/core/src/queue.ts` |
| Worker | Claim a version, parse, ask the LLM, check, save. Its sweeper repairs anything left behind | `apps/worker/src` |
| LLM | Return each field with a value, a quote and a reason | `apps/worker/src/llm.ts` |

## The life of one version

A document has many versions. Each version has exactly one status, stored in Postgres. These are the only moves, and each one is a single `UPDATE` that names the status it expects to find.

```mermaid
stateDiagram-v2
  [*] --> queued: upload, or the seed
  queued --> extracting: a worker claims it (attempts + 1, 90 s lease)
  extracting --> extracted: values saved, same transaction
  extracting --> failed: an error with a reason, or the lease ran out 3 times
  extracting --> queued: lease ran out (sweeper)
  failed --> queued: a person presses Retry (attempts back to 0)
  extracted --> [*]
```

`extracted` is final. That is half of why a second run can never duplicate values. The other half is the unique key on (`version_id`, `field`).

Retry acts on a document's current version only. A failed version that has since been followed by a newer one stays `failed` in the history; the newer version is the one to fix.

## 1. First start

`docker compose up` with a key in `.env`, or with `LLM_MODE=fake`. Three sample documents appear and extract by themselves. With neither, the stack still starts and the three documents show `failed` with "No API key set", which is flow 7.

```mermaid
sequenceDiagram
  autonumber
  participant M as migrate
  participant P as Postgres
  participant W as Worker
  participant R as Redis
  participant A as API
  participant B as Browser
  M->>P: prisma migrate deploy (five tables)
  M->>P: seed: 3 documents, version 1 each, status queued
  Note over M: exits with code 0. API and worker wait for that.
  W->>P: sweeper at start: which versions are queued?
  P-->>W: 3 version ids
  W-->>R: add 3 jobs (job id = version id)
  Note over W,R: each one now follows flow 3
  B->>A: GET /documents every 2 s
  A->>P: read the list
  Note over B: asking stops when nothing is queued or extracting
```

| | Before | After |
| --- | --- | --- |
| Postgres | empty | 3 documents, 3 versions `extracted`, 16 values (one of them a gap, on the sample files) |
| Redis | empty | no jobs: finished ones are removed |
| Screen | nothing | three cards, a count of values to check |

The seed never rings Redis. It does not need to: the sweeper rings for every `queued` row. Running `docker compose up` a second time adds no second copy, because the seed uses the fixed ids from `fixtures/documents.json` and skips a document that already has a version. The invoice's second file is never seeded.

Code: `packages/db/src/seed.ts`, `sweep()` in `packages/db/src/pipeline.ts`, `apps/worker/src/worker.ts`.

## 2. Upload a PDF

The brief: "An upload must never wait for the LLM." The upload only writes Postgres.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant P as Postgres
  participant R as Redis
  B->>A: POST /documents (type, file)
  A->>A: known type? starts with %PDF? 10 MB or less?
  A->>P: INSERT document and version 1 as queued (one transaction)
  P-->>A: committed
  A-->>R: add job with the version id (not waited for)
  A->>B: 202 Accepted, with the document
  B->>A: GET /documents/:id every 2 s
```

| | After step 3 | After step 6 |
| --- | --- | --- |
| Postgres | the version row, `queued`, with the PDF bytes | the same |
| Redis | nothing yet | one job, or none if Redis is down |
| Screen | the dialog | the document page: "In the queue" |

After the commit in step 4 the work is safe. Step 5 can fail and nothing is lost: the row says `queued`, and the sweeper rings again within 10 seconds. A bad request is answered in step 2 with 400 or 413 and a plain reason, and nothing is saved.

Try it: `curl -s -w "\n%{http_code} %{time_total}s\n" -F type=lease -F file=@fixtures/documents/lease-excerpt-001.pdf http://localhost:3000/documents`. On the Docker test run this took 55 ms. The end-to-end script requires under 2 seconds.

Code: `POST /documents` and `ringSafely()` in `apps/api/src/app.ts`, `createDocument()` in `packages/db/src/pipeline.ts`.

## 3. Extraction

A job is only a hint. The worker trusts Postgres, not the job.

```mermaid
sequenceDiagram
  autonumber
  participant R as Redis
  participant W as Worker
  participant P as Postgres
  participant L as LLM
  R-->>W: job with a version id
  W->>P: claim: UPDATE queued to extracting, attempts + 1, lease 90 s
  P-->>W: the row, or nothing (then the job is dropped)
  W->>W: unpdf: PDF bytes to text
  W->>P: load the previous extracted version's values and reviews
  W->>L: the rules, the fields for this type, the whole text (60 s limit)
  L-->>W: per field: value, quote, reason
  W->>W: check every value, then the carry-over rule
  W->>P: one transaction: values, carried reviews, prompt, raw answer, parsed text, status extracted
  Note over W,P: the status UPDATE needs status = extracting AND attempts = mine
```

The checks in step 8, in order. The first one that fails turns the value into a **gap**: `value: null` with a reason, never a guess.

1. The field is missing from the answer.
2. The model said it could not find it. Its own reason is kept.
3. The value does not fit its type. A date must be `YYYY-MM-DD` and a real day; money, percent and number are plain digits, with an optional minus and decimal part.
4. There is no quote, the quote has fewer than 3 characters that are not spaces, or the quote is not in this version's parsed text. Word for word, except that any run of spaces or line breaks counts as one space, so a phrase that wraps onto the next line still matches and a changed digit does not.

A quote that passes is stored as the document's own text with its start and end offsets, not as the model's copy.

| | During | After |
| --- | --- | --- |
| Postgres | version `extracting`, `attempts` 1, a lease time | version `extracted`, values, one `extraction_attempts` row |
| Redis | the job, active | nothing: the finished job is removed |
| Screen | "Reading PDF", a page being scanned | the values, each beside its quote |

Code: `claimVersion()` and `finishVersion()` in `packages/db/src/pipeline.ts`, `processVersion()` in `apps/worker/src/process.ts`, `checkExtraction()` in `packages/core/src/checks.ts`, `findEvidence()` in `packages/core/src/evidence.ts`.

## 4. Approve or correct a value

A review is a new row every time. The LLM's value is never changed. Redis plays no part.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant P as Postgres
  B->>A: POST /values/:id/review (action approve)
  A->>P: is this value on the version that takes reviews?
  A->>P: INSERT one review row
  A->>B: 200, the value with its new state
  B->>A: POST /values/:id/review (action correct, value, note)
  A->>P: INSERT one more review row
  A->>B: 200, the LLM's value and the corrected value, both
  B->>A: GET /documents/:id/progress
  A->>B: pending, approved, corrected, carried_over
```

| | After an approve | After a correction |
| --- | --- | --- |
| Postgres | 1 review row | 1 more review row. The value row is untouched |
| Redis | not involved | not involved |
| Screen | the card moves to "Checked", the count rolls down | the new value, with the LLM's value struck through and the note |

A value's state is never stored. It is worked out from its newest review each time it is read, so it cannot drift. The four progress counts never overlap and always add up to the total. A correction with no value is 400.

**Which version takes reviews:** the newest one that is `extracted`. That is normally the newest upload. While a newer upload is still queued, extracting or failed, the last extracted version stays open, so a slow or broken upload never stops the reviewer. Once the newer one is extracted it takes over, and a review on the older one is 409: it is read-only history from then on.

Code: `POST /values/:id/review` in `apps/api/src/app.ts`, `addReview()` in `packages/db/src/queries.ts`, `reviewState()` in `packages/core/src/review.ts`.

## 5. A revised document and carry-over

The brief: "after uploading it, a reviewer should have exactly the changed values to re-review."

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant P as Postgres
  participant W as Worker
  participant L as LLM
  B->>A: POST /documents/:id/versions (invoice-001.v2.pdf)
  A->>P: INSERT version 2 as queued. Version 1 is not touched
  A->>B: 202
  W->>P: claim version 2
  W->>P: load version 1's values (their names shape the question)
  W->>L: version 2's text
  L-->>W: values and quotes
  W->>W: check each quote against version 2's text
  W->>P: load version 1's values again, with reviews made while the LLM worked
  W->>W: per field: is the OLD quote still in the NEW text, and is the value the same?
  W->>P: one transaction: values, a copy of each carried review, status extracted
  B->>A: GET /documents/:id
  A->>B: 2 pending with the old value beside them, 3 carried over
```

That count assumes all five values were reviewed on version 1, as in the brief's own test. An unchanged value that was never reviewed has no review to copy, so it stays pending; it is not marked as changed.

The rule in step 10, in `packages/core/src/carryover.ts`:

- **Unchanged:** the previous quote is still found in the new text, and the new value equals the previous value. The review is copied onto the new value and marked as carried from the old one.
- **Changed:** anything else. No review, so it is pending again. It points at the previous value, so the screen can show what version 1 said and how it was reviewed.
- **Gap to gap:** unchanged, but nothing is carried. A gap has no evidence, so it is asked again.

Why it holds up when the whole text moves: nothing is matched by position. Version 2 of the invoice adds a heading and a sentence, so every later line shifts. The rule searches for the old quote anywhere in the new text. It also searches for the *old* quote, not the model's new one, so the model picking a different sentence this time does not look like a change.

| | Version 1 | Version 2 |
| --- | --- | --- |
| Postgres | 5 values, 5 reviews, still there | 5 values, 3 copied reviews that point back at version 1's |
| Screen | read-only through the version switch, once version 2 is extracted | `due_date` and `total_amount` to check, 3 under "Carried over" |

Code: `carryOver()` in `packages/core/src/carryover.ts`, `loadPreviousValues()` and `finishVersion()` in `packages/db/src/pipeline.ts`.

## 6. A new version while the last one is still extracting

The brief: "Decide what happens: reject, queue, supersede. We will try it." It is accepted and queued. Versions of one document extract in order.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant P as Postgres
  participant R as Redis
  participant W as Worker
  Note over W: version 1 is extracting, waiting for the LLM
  B->>A: POST /documents/:id/versions
  A->>P: INSERT version 2 as queued
  A-->>R: add job for version 2
  A->>B: 202
  Note over R,W: the worker takes one job at a time, so version 2's job waits in Redis
  W->>P: version 1 finishes: extracted
  W-->>R: ring for every queued row, at once
  R-->>W: job for version 2
  W->>P: claim version 2: succeeds, because no older version is queued or extracting
  Note over W,P: carry-over compares with the finished version 1
```

With the one worker that `docker compose up` starts, the order already follows from taking one job at a time. That is not what the design relies on. The order is enforced inside the claim's `UPDATE`: `NOT EXISTS` an older version of the same document that is `queued` or `extracting`. So it also holds in the two cases where version 2's job *is* picked up early:

- **A second worker.** Its claim on version 2 returns zero rows and it drops the job.
- **Version 1 held by a dead worker** (flow 8). The new worker's claim on version 2 is refused until version 1's lease runs out and version 1 has been extracted again.

A refused claim does not ring the bell again. The sweeper rings for the still-queued version on its next tick, so a waiting version costs one refused `UPDATE` every 10 seconds, not a tight loop.

Why not reject: the reviewer would have to upload again later, for no gain. Why not supersede: it would throw away an extraction that is already paid for and leave a version in the history that never got values. Queueing costs only a wait.

Try it: put `LLM_MODE=fake` and `FAKE_LLM_DELAY_MS=20000` in `.env`, run `docker compose up -d worker`, upload a PDF, then "Add new version" straight away.

Code: `claimVersion()` in `packages/db/src/pipeline.ts`, the job handler in `apps/worker/src/worker.ts`.

## 7. A failure, and Retry

The brief: "A failure is a state, not an exception."

```mermaid
sequenceDiagram
  autonumber
  participant W as Worker
  participant L as LLM
  participant P as Postgres
  participant B as Browser
  participant A as API
  participant R as Redis
  W->>L: the call
  L--xW: an error, a refusal, a cut-off answer, or nothing for 60 s
  W->>P: UPDATE status failed, with the reason (same fence as a success)
  W->>P: INSERT the attempt row: the prompt and the error (when the LLM was called)
  B->>A: GET /documents
  A->>B: failed, with the reason
  Note over B: the card shows the reason and a Retry button
  B->>A: POST /documents/:id/retry
  A->>P: UPDATE failed to queued, attempts 0, error cleared
  A-->>R: add job
  A->>B: 202
```

A parsing or LLM problem after the claim ends the same way, with its own words: no text in the PDF ("No text found in this PDF"), no key ("No API key set. Add ANTHROPIC_API_KEY to .env, run `docker compose up -d worker`, then press Retry."), a refused or cut-off answer, an answer in the wrong shape, an HTTP error ("LLM said 401."). The attempt row is written only when the LLM was actually called.

Postgres itself failing during the save is handled apart. The database's own words go to the worker's log, and the reviewer sees "Could not save the result to the database. Press Retry." The LLM's answer is kept on the attempt row. If Postgres is still down, not even that can be written: the row stays `extracting`, its lease runs out, and flow 8 takes over.

Reading the PDF has a 20 second limit. Past it the version is `failed` with "Reading this PDF took too long", and the worker moves on to the next document.

Nothing retries by itself after a failure. The SDK already tries twice more inside one call. Past that, a person decides, so a broken key cannot spend money in a loop. Retry on a version that is not `failed` is 409. Two clicks at once are safe: the `UPDATE` names `status = 'failed'`, so the second one changes nothing.

Try it: put `LLM_MODE=fake` and `FAKE_LLM_FAIL=1` in `.env`, run `docker compose up -d worker`, upload, see Failed. Then set `FAKE_LLM_FAIL=` (empty), run `docker compose up -d worker` again, and press Retry. The switches go in `.env` because the worker reads them from its environment, and every later `docker compose up` would otherwise make the worker again without them.

Code: `failVersion()` and `retryVersion()` in `packages/db/src/pipeline.ts`, the `catch` in `processVersion()`.

## 8. A killed worker, or a restart

The brief: "never stuck in `extracting` forever, never silently lost."

```mermaid
sequenceDiagram
  autonumber
  participant W1 as Worker (killed)
  participant P as Postgres
  participant W2 as Worker (new)
  participant R as Redis
  W1->>P: claim: extracting, attempts 1, lease until T + 90 s
  Note over W1: killed here. Nothing was saved
  Note over P: the row still says extracting, with a lease that will run out
  W2->>P: sweeper, every 10 s: any extracting row with a lease in the past?
  P-->>W2: not yet
  Note over P: T + 90 s passes
  W2->>P: sweeper: UPDATE that row back to queued
  W2-->>R: add a job for every queued row
  R-->>W2: job
  W2->>P: claim again: attempts 2, a new lease
  W2->>P: save, fenced on attempts = 2
  Note over W1,P: if the old worker ever wakes, its save asks for attempts = 1 and changes 0 rows
```

The wait is at most the lease plus one sweep: about 100 seconds. The lease has to outlast one LLM call (60 seconds), or a slow call would be taken for a dead worker. A clean stop does not need any of this. On SIGTERM (`docker compose restart`, `stop`, `down`) the worker takes no new job and finishes the one it is on. Docker's default wait is 10 seconds, shorter than one LLM call, so the worker is given 75 (`stop_grace_period` in `docker-compose.yml`): enough for the 60 second call limit plus the save. The job ends, no lease is left, and the restart loses nothing. Only a real kill leaves a lease.

Three crashes in a row end as `failed` with "Worker stopped 3 times while extracting", so a PDF that kills the worker every time does not loop forever.

| | Just after the kill | After recovery |
| --- | --- | --- |
| Postgres | `extracting`, `attempts` 1, lease in the future | `extracted`, `attempts` 2, values exactly once |
| Redis | the dead worker's job, still marked active | no jobs |
| Screen | "Reading PDF" | the values |

Try it: put `LLM_MODE=fake` and `FAKE_LLM_DELAY_MS=20000` in `.env`, run `docker compose up -d worker`, upload, then `docker compose kill worker && docker compose up -d worker`. Expect up to about 100 seconds on "Reading PDF" before it finishes.

Code: `sweep()` and `fence()` in `packages/db/src/pipeline.ts`, `ring()` in `apps/worker/src/worker.ts`.

## 9. Redis is down, or wiped

The brief: "If we run `FLUSHALL` on Redis and restart the stack, no extracted value, review, or visible job outcome is lost. We will do this."

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant P as Postgres
  participant R as Redis
  participant W as Worker
  Note over R: FLUSHALL: every job is gone
  Note over P: untouched: every value, review, status and error
  W->>P: sweeper, within 10 s: which versions are queued?
  W-->>R: add their jobs again
  Note over R: now Redis is stopped altogether
  B->>A: POST /documents
  A->>P: INSERT as queued, commit
  A--xR: add job: fails, or the API stops waiting after 2 s. Logged
  A->>B: 202, as fast as ever
  W--xR: sweeper: the add fails or waits. Nothing is lost either way
  Note over R: Redis comes back
  W-->>R: sweeper: add the job for the queued row
  R-->>W: job
  W->>P: claim, extract, save
```

What each case does:

| You do | What happens | Why |
| --- | --- | --- |
| `FLUSHALL` while idle | Nothing visible | Redis held nothing that mattered |
| `FLUSHALL` with versions `queued` | Their jobs are back within 10 seconds | The sweeper rings for every `queued` row |
| `FLUSHALL` in the middle of an extraction | It still finishes | The worker already holds the claim in Postgres, and saves to Postgres. Only its "job done" note to Redis is lost |
| `FLUSHALL`, then `docker compose restart` | Everything is there; unfinished work finishes | As above, plus flow 8 if a worker died mid-job |
| Stop Redis, then upload | 202 as usual; the card says "In the queue" | The ring is not awaited. The API stops waiting for it after 2 seconds and logs |
| Start Redis again | The queued document extracts within about 10 seconds | The sweeper's next tick |

The worker keeps two Redis clients on purpose: a blocking one that waits out an outage and carries on by itself when Redis returns, and an adding one that fails fast instead of piling commands up in memory. The API has one adding client, plus a 2 second timer, because an add on a client that has never connected waits instead of failing. Either way a request never waits on Redis. Every client has an error listener, so an outage is a log line, not a crash.

While Redis is down the sweeper can stall on its add. That is harmless: with no Redis no job could be delivered anyway, and the rows keep their state. When Redis returns the sweeper carries on, and lease expiry runs again.

Try it:

```sh
docker compose exec redis redis-cli FLUSHALL     # wipe it
docker compose restart                           # the brief's own test
docker compose stop redis                        # or take it away
# upload a PDF now: it answers 202 and waits as queued
docker compose start redis                       # it extracts within about 10 seconds
```

Code: `ringSafely()` in `apps/api/src/app.ts`, the two Redis clients and `ring()` in `apps/worker/src/worker.ts`, `extractJobOptions()` in `packages/core/src/queue.ts`.

## 10. The "other" type

Not in the brief. For a PDF that is not an invoice, a lease or a market report there is no field list, so the model picks the key values. Everything after its answer is the same path as flow 3.

```mermaid
sequenceDiagram
  autonumber
  participant W as Worker
  participant P as Postgres
  participant L as LLM
  W->>P: claim (type is other)
  W->>P: load the previous version's fields, if there is one
  W->>L: the open prompt, the fields to keep by name, the text
  L-->>W: per field: name, type, value, quote, reason
  W->>W: tidy the names, one of each, at most 20 new ones
  W->>W: the same four checks as flow 3
  W->>W: the same carry-over rule as flow 5
  W->>P: the same single transaction
```

The open prompt says what a key value is (who, identifiers, dates, money, rates and quantities, short terms), what to leave out (rows of a table, boilerplate, anything worked out), how many to return (3 to 15), and how to name them. The hallucination defence is unchanged: a quote that is not in the text is still a gap.

A second version is asked for the first version's field names again, by name. Without that the model could pick new names each time, and no review could carry over.

Code: `OPEN_SYSTEM` and `processVersion()` in `apps/worker/src/process.ts`, `readOpenAnswer()` in `packages/core/src/checks.ts`.

## 11. A value added by hand

Not in the brief. When the model misses something, the reviewer adds it.

```mermaid
sequenceDiagram
  autonumber
  participant B as Browser
  participant A as API
  participant P as Postgres
  B->>A: POST /documents/:id/values (field, value, type, quote, note)
  A->>P: the version that takes reviews: what is its text?
  A->>A: does the value fit its type? is the quote in the text?
  A->>P: one transaction: INSERT a value with no LLM value, and a review that holds what was typed
  A->>B: 201, the value, state corrected
```

It is stored as a gap plus a correction. So the LLM's own value stays empty (the model really did not return it), the rule "the LLM's value is never changed" holds, and no table, column or state was added. The quote is optional, but when given it must be in the document: a person is held to the rule the model is held to.

On the next version the field is asked for again, by name. What happens then:

| On the next version | Result |
| --- | --- |
| The reviewer gave a quote, it is still in the text, and the model now returns the same value | Carried over |
| The model returns a different value | Pending, with what the reviewer typed beside it |
| The model still cannot find it | A gap again, pending. The reviewer sets the value on that gap; adding it a second time is refused, because the name is taken |
| The reviewer gave no quote | Never carried: no evidence, no carry-over |

On the screen a value added by hand can be changed but not approved. Approving means "the LLM's value is right", and there is none.

| Request | Answer |
| --- | --- |
| No version of the document is extracted yet | 409 |
| The name already exists on this version | 409 (the unique key on version and field, so a race is safe too) |
| The value does not fit its type | 400 |
| A quote that is not in the document | 400 |

Code: `POST /documents/:id/values` in `apps/api/src/app.ts`, `addValue()` in `packages/db/src/queries.ts`, the hand-added rule in `packages/core/src/carryover.ts`.

## Questions a reviewer might ask

**Two workers get the same job. What stops both from extracting it?**
The claim is one `UPDATE ... WHERE status = 'queued'`. Postgres locks the row, so one worker changes it and the other gets zero rows and drops the job. Integration tests run two claims at once, and two whole extractions of one version at once, against real Postgres. Exactly one wins, and the values exist once.

**The worker calls the LLM, gets the answer, and dies before it saves. What then?**
Nothing was written, because the save is one transaction. The row says `extracting` with a lease. The lease runs out, the sweeper puts it back to `queued`, and it is extracted again from the start. The cost is one repeated LLM call.

**A worker is slow, its lease runs out, another worker takes over, and then the slow one finishes. Who wins?**
The new one. Every save is fenced: `WHERE status = 'extracting' AND attempts = <my attempt>`. The takeover raised `attempts`, so the slow worker's `UPDATE` changes zero rows, its transaction writes nothing, and it logs that it was taken over.

**The API commits the row and crashes before it rings Redis. Is the upload lost?**
No. The row is `queued` in Postgres. The sweeper asks for every `queued` row every 10 seconds and rings for it. The seed relies on the same thing and never rings Redis at all.

**Can the same version be extracted twice and leave duplicate values?**
No, for three separate reasons. A claim needs `status = 'queued'`, and `extracted` is final. The save is fenced on the attempt number. And (`version_id`, `field`) is a unique key, so a second insert would fail the whole transaction.

**Why is a job's id the version id?**
So the same version cannot be waiting twice, however often the sweeper rings. A finished job is removed, which frees the id for a Retry. If a Retry lands in the few milliseconds before the removal, its ring adds nothing, and the sweeper rings within 10 seconds.

**Why does a killed worker take up to 100 seconds to recover? Is that not "stuck"?**
It is bounded, not stuck. The lease has to be longer than the longest honest LLM call, or a slow call would be mistaken for a crash and run twice. 60 seconds for the call, 90 for the lease, 10 for the sweep. Both numbers are settings (`LEASE_SECONDS`, `SWEEP_SECONDS`).

**What exactly does "the evidence is unchanged" mean?**
The previous version's quote is still in the new version's text, and the new value equals the previous value. Position does not matter. Which sentence the model quoted this time does not matter.

**The model quotes a sentence that is not in the document. What is stored?**
A gap: `value: null`, with the reason "The quote was not found in the document text." The value is never kept. The fake LLM has a switch for this, `FAKE_LLM_BAD_QUOTE`, and the end-to-end script uses it.

**Is version 1 still checked against version 1's text after version 2 exists?**
Yes. Each version row stores its own parsed text and its values store offsets into it. `GET /documents/:id?version=1` returns version 1's text, values and reviews.

**What is in Redis that is not in Postgres?**
Nothing that matters. A job holds a version id. The status, the attempts, the lease, the error, the values and the reviews are all rows.

**A version is extracting and someone presses Retry. Can that steal it from the worker?**
No. Retry's `UPDATE` requires `status = 'failed'`, so the API answers 409 "Only a failed document can be retried."

**The previous version failed. What does the next one compare with?**
The newest earlier version that is `extracted`. Failed ones are skipped, so version 3 compares with version 1 when version 2 failed.

**Two new versions of one document are uploaded at the same instant. What happens?**
Each reads the highest number; all but one hit the unique key on (`document_id`, `version`), read the new highest and try again, up to five times. An integration test sends five at once and each gets its own number.

**The worker's clock and Postgres's clock disagree. Does a lease break?**
No. The lease is set and checked with Postgres's own `now()`, on both sides.

**A review is sent for version 1 at the moment version 2 is created. Is it lost?**
No. Version 1 keeps taking reviews until version 2 is extracted, and version 2's worker reads version 1's reviews a second time just before it saves, so a review made while the LLM was working is carried too. A review that lands in the few milliseconds between that read and the save stays on version 1, and the value shows as pending on version 2. A row lock on the document would close even that.

**The model returns the same field twice. Which one is stored?**
The first. The checks walk the expected list, not the answer, so a second copy is never looked at and no duplicate row can be made.

**What does BullMQ itself do with the job of a killed worker?**
It marks the job stalled and hands it to a worker again after its 30 second lock. That run asks Postgres for the claim, finds the row still `extracting` under a live lease, and drops the job. The recovery that counts is the sweeper's, from Postgres.

**What happens to the job that is running when Redis is flushed?**
The worker carries on and commits to Postgres. Its "job done" message to Redis fails, because the job's keys are gone, and that is logged. The `extracted` status stands.

**What does the reviewer see while a dead worker's lease runs out?**
"Reading PDF" for up to about 100 seconds, then "In the queue" for a moment, then "Reading PDF" again. Nothing on the screen says a worker died. That is a known limit: the screen shows the row's status, and the row does not know yet.

**Version 2 is queued, extracting or failed. Can version 1 still be reviewed meanwhile?**
Yes. Reviews go to the newest *extracted* version, so version 1 stays open until version 2 is extracted. A version 2 that fails, for example a scanned PDF, blocks nothing: the screen says so and links back to version 1. What is checked there is carried over when a later version is extracted.

**Two reviewers decide on the same value at once. Who wins?**
The newer review. Reviews are append-only, so both are kept and nothing is overwritten, but there is no warning and no login. "Login and reviewer identity" is under "Cut on purpose" in the README.

**Postgres restarts in the middle of an extraction. What then?**
The save fails. If Postgres is back in time, the version becomes `failed` with "Could not save the result to the database. Press Retry.", the database's own words go to the worker's log, and the LLM's answer is kept on the attempt row. If Postgres is still down, nothing can be written: the row stays `extracting`, its lease runs out, and it is extracted again by itself.

**The same PDF is uploaded again as a new version. Is the LLM called again?**
Yes. The file's SHA-256 is stored but not used to skip work. If the model gives the same answers, every reviewed value is carried over.

**A PDF makes the parser hang. What happens?**
Reading a PDF has a 20 second limit. Past it the version is `failed` with a plain reason and the worker takes the next document. One case is not covered: a parser stuck in a tight loop that never yields cannot be interrupted by a timer. That needs the parse in its own thread, and is not done.

**What would break first at 10,000 documents?**
The PDF bytes living in Postgres, and the list screen loading every document. The README's "At 10,000 documents" section lists the changes in order.

## What a test proves, and what was only read from the code

Stated plainly, so nobody has to find out by trying.

| Claim | Proven by |
| --- | --- |
| Two claims at once: one wins | Integration test, real Postgres |
| Two extractions of one version at once: values exist once | Integration test |
| A taken-over worker's save changes nothing (the fence) | Integration test |
| Three leases run out: `failed` with the reason | Integration test |
| Redis emptied while a version is `queued`: a worker's sweeper adds the job back | Integration test (a worker started after the flush) |
| A new version mid-extraction: both extract, in order | Integration test and end-to-end script, one worker |
| The last extracted version keeps taking reviews and added values while a newer upload is queued, then turns read-only | Integration test, real Postgres |
| Five uploads of a new version at the same instant each get their own number | Integration test |
| A database error during the save: a plain reason is stored, the real one logged, the LLM's answer kept | Worker unit test |
| A PDF that takes too long to read: failed with a plain reason, the worker moves on | Worker unit test |
| Reviews made while the LLM worked are carried | Worker unit test (the previous values are read twice) |
| A killed worker, `docker compose restart`, `FLUSHALL` then restart: all recover | End-to-end script in Docker, with a 15 second lease and an 8 second job so it runs quickly |
| No (`version_id`, `field`) pair twice, nothing left `queued` or `extracting` | End-to-end script, by SQL |
| Invoice version 2: exactly `due_date` and `total_amount` pending, three carried | Unit test on the real fixture text, integration test, end-to-end script |
| A made-up quote becomes a gap | Unit tests, end-to-end script |
| An upload answers 202 in under 2 seconds | End-to-end script |
| An upload still answers 202 when the ring throws or never answers | API unit tests, with a stand-in for the ring |

Read from the code, with no test that runs it:

- The default timings, in the automated tests. They use short leases. Timed by hand on 28 November with the defaults (90 and 10), a killed worker's version was extracted 104 seconds after the kill; see [test-report.md](test-report.md).
- The 75 second stop grace period. It is a Docker setting; no test restarts a worker in the middle of a long real call.
- Stopping the real Redis container, uploading, and starting it again.
- `FLUSHALL` while a worker is running and not restarted, including in the middle of an extraction.
- A second worker container. Concurrency is tested with calls in one process.
- The real SDK's error wording: "LLM said 401.", the 60 second limit, a refusal.
- What the two screens show. There are no browser tests; this is listed under "Cut on purpose".
