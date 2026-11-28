# Verbatim: build spec

The design for the Lomi Labs take-home, agreed on 27 November 2026. `DECISIONS.md` says why each choice was made; this file says what to build. Where the two disagree, `DECISIONS.md` wins and this file gets fixed.

The brief is at `github.com/Lomi-Labs/take-home-assignment`. Its `fixtures/` folder is copied into this repo unchanged.

## 1. What it does

1. **Ingest** a PDF.
2. **Extract** the document type's fields with an LLM, each with the exact quote it came from.
3. **Review** each value beside its quote: approve it or correct it.
4. **Re-extract** when a new version arrives, carrying over reviews whose evidence did not change.

## 2. Stack

| Part | Choice |
| --- | --- |
| Monorepo | Turborepo on pnpm workspaces. Node 22. TypeScript everywhere. |
| API | Fastify |
| Database | Postgres 16 through Prisma. Raw SQL for the claim and the sweeper. |
| Queue | BullMQ on Redis 7, used only as a doorbell |
| LLM | Anthropic SDK, model from `ANTHROPIC_MODEL` (default `claude-opus-5-5`), structured output from a zod schema |
| PDF text | unpdf (try it on all four fixtures before relying on it) |
| Web | Vite, React, TanStack Query, React Router. Tailwind CSS 4 and Motion. Components copied from beUI, animated ones from Rare UI. The theme is `apps/web/src/styles.css`. |
| Tests | Vitest |
| Lint and format | Biome. `tsc --noEmit` for types. |

Check the current docs for Prisma, BullMQ, unpdf and the Anthropic TypeScript SDK before writing against them. Pin exact versions.

## 3. Layout

```
apps/api        Fastify routes. Thin: validate, call db, answer.
apps/worker     BullMQ consumer, the sweeper, the extraction steps.
apps/web        The review screen.
packages/core   Pure logic, no I/O: evidence check, carry-over rule, value checks, shared zod types, review-state and progress maths.
packages/db     Prisma schema, migrations, client, seed, and the SQL for claim / finish / fail / sweep.
fixtures/       The brief's sample files, unchanged
```

Why these edges: `core` can be tested with no Docker; `db` is the only package that knows SQL; the API and the worker are separate processes so killing the worker never slows an upload.

`turbo.json` wires `build`, `test`, `lint` and `typecheck`, and each one does real work in every package that has code.

## 4. Data model

Five tables. Names are Prisma models; columns are snake_case in SQL.

**Document** — `id` text PK (seeds keep the ids from `fixtures/documents.json`; uploads get `doc-` plus 8 random characters), `type` text, `title` text, `created_at`.

**DocumentVersion** — `id` uuid PK, `document_id` FK, `version` int, `file_name` text, `file_bytes` bytea, `sha256` text, `parsed_text` text null, `status` enum (`queued`, `extracting`, `extracted`, `failed`), `attempts` int default 0, `lease_expires_at` timestamptz null, `error` text null, `created_at`, `extracted_at` null. Unique (`document_id`, `version`).

**ExtractionAttempt** — `id` uuid PK, `version_id` FK, `attempt` int, `model` text, `prompt` text, `raw_response` text null, `error` text null, `started_at`, `finished_at` null. Unique (`version_id`, `attempt`). One row per try, written when the try ends and never updated. `attempt` is the next free number for that version, not the version's `attempts` counter: Retry resets that counter to 0, and the log must keep every try.

**ExtractedValue** — `id` uuid PK, `version_id` FK, `field` text, `field_type` text, `value` text null, `evidence` text null, `evidence_start` int null, `evidence_end` int null, `gap_reason` text null, `change` enum (`new`, `unchanged`, `changed`), `previous_value_id` uuid null (self FK). Unique (`version_id`, `field`). A gap is `value` null with a `gap_reason`. Rows are never updated.

**Review** — `id` uuid PK, `value_id` FK, `action` enum (`approve`, `correct`), `corrected_value` text null, `note` text null, `carried_from_review_id` uuid null, `created_at`. Append-only. The newest review of a value is the one that counts.

Derived, never stored:

- **Current version** of a document: the highest `version`.
- **Document status**: the current version's status.
- **Review state** of a value: no review → `pending`; newest review has `carried_from_review_id` → `carried_over`; else `approved` or `corrected`.
- **Effective value**: the newest review's `corrected_value` when its action is `correct`, else `value`.

## 5. The pipeline

Postgres holds the truth. A Redis job holds only `{ versionId }` and means "go look".

**Statuses:** `queued → extracting → extracted | failed`. `failed → queued` only by a person pressing Retry. `extracted` is final: a version is never extracted twice.

**Upload** (`POST /documents`, `POST /documents/:id/versions`): in one transaction insert the rows with status `queued`; commit; then try to add the Redis job. If Redis is down the request still succeeds. Answer `202` at once.

**Claim** (worker, on every job). One statement; zero rows back means "not mine, drop the job":

```sql
UPDATE document_versions v
SET status = 'extracting', attempts = attempts + 1,
    lease_expires_at = now() + interval '90 seconds', error = NULL
WHERE v.id = $1 AND v.status = 'queued'
  AND NOT EXISTS (
    SELECT 1 FROM document_versions o
    WHERE o.document_id = v.document_id AND o.version < v.version
      AND o.status IN ('queued', 'extracting'))
RETURNING v.attempts;
```

The `NOT EXISTS` is what makes versions run in order.

**Work:** parse the PDF → build the prompt → call the LLM (60 s limit) → check every value → work out carry-over.

**Finish.** One transaction: insert the values, insert carried reviews, close the attempt row, and

```sql
UPDATE document_versions
SET status = 'extracted', extracted_at = now(), lease_expires_at = NULL, parsed_text = $2
WHERE id = $1 AND status = 'extracting' AND attempts = $3;
```

If that update touches zero rows, another run took over: roll back and write nothing. `attempts = $3` is the fence against a slow old worker.

**Fail.** Any parse or LLM error: same fenced update to `failed` with a plain-words `error`, and the attempt row gets the error. No automatic retry beyond the SDK's own two retries inside the call.

**Sweeper.** Runs in the worker at start and every 10 seconds. Every step is safe to repeat, so many workers can run it:

1. Leases that ran out: `extracting` with `lease_expires_at < now()` goes back to `queued`, or to `failed` with "Worker stopped 3 times while extracting" when `attempts >= 3`.
2. Every `queued` version gets a Redis job with `jobId = versionId`, `removeOnComplete` and `removeOnFail` true, so a job already waiting is not added twice.

When a version finishes or fails, the worker also adds the job for the next queued version of the same document, so it does not wait for the sweeper.

**What each test from the brief hits:**

| Their test | What answers it |
| --- | --- |
| Upload feels instant | Upload only writes Postgres and returns 202 |
| Restart or kill mid-extraction | Lease runs out, sweeper re-queues, at most 3 tries then `failed` |
| Same version twice | Claim lets one run in; unique (`version_id`, `field`); `extracted` is final |
| Failure is a state | Fenced update to `failed` with a reason; Retry endpoint |
| `FLUSHALL` on Redis | Nothing lives only in Redis; sweeper re-adds jobs for `queued` rows |
| New version mid-extraction | Accepted and queued; the claim holds it until the earlier one ends |

## 6. API

All JSON. Errors are `{ "error": "plain words" }`.

| Route | Does |
| --- | --- |
| `POST /documents` | Multipart: `type`, `file`, optional `title`. The type is a key of `expected-fields.json`, or `other` (section 7). 400 if the type is unknown or the file does not start with `%PDF`; 413 over 10 MB. 202 with the document. |
| `POST /documents/:id/versions` | Multipart: `file`. Version is max + 1. 404 if no such document. 202. |
| `GET /documents` | Every document with current version, status, error and progress. Not in the brief; the list screen needs it. |
| `GET /documents/:id` | Current version, status, error, values once extracted, progress, and the list of versions. `?version=n` returns that version instead, with its own text, values and reviews. |
| `GET /documents/:id/progress` | `{ total, pending, approved, corrected, carried_over }`. The four counts never overlap and add up to `total`. |
| `POST /values/:id/review` | `{ "action": "approve" }` or `{ "action": "correct", "value": "…", "note": "…" }`. 400 if `correct` has no value. 409 if the value is not on the document's current version: older versions are read-only history. |
| `POST /documents/:id/values` | A value the model missed, typed in by a reviewer: `{ "field", "value", "type"?, "evidence"?, "note"? }`. Current version only, and only once it is extracted (409). The name becomes snake_case and must be new on this version (409). The value must fit its type (400). A quote, when given, must be in this version's text, by the same rule as the model's quotes (400). 201 with the value. Not in the brief. |
| `POST /documents/:id/retry` | Current version `failed` → `queued`, `attempts` 0, error cleared. 409 otherwise. Not in the brief; "retryable" needs it. |
| `GET /documents/:id/versions/:n/file` | The original PDF, `application/pdf`, inline. For the Original PDF tab. |

A value in a response carries: `id`, `field`, `field_type`, `value`, `effective_value`, `evidence`, `evidence_start`, `evidence_end`, `gap_reason`, `change`, `state`, `review` (newest, or null), and `previous` (`{ version, value, evidence, review }`) when it has a previous value.

## 7. Extraction

**Parse.** unpdf on the stored bytes, in the worker. No text or only whitespace → `failed` with "No text found in this PDF". There is no OCR.

**Prompt.** One call per document. System text states the rules; the user message carries the fields from `fixtures/expected-fields.json` for this type, and the parsed text. Rules given to the model:

- Return every listed field once.
- `evidence` is copied character for character from the document, the shortest passage that proves the value.
- If the document does not state the value: `value` null, `evidence` null, and a one-sentence `reason`. Never guess.
- Value formats: `date` as `YYYY-MM-DD`; `money`, `percent`, `number` as plain digits with a dot (`5230.29`, `4.2`, `24`), no symbols or commas; `string` as written.

**Output schema** (zod, used for structured output and reused in tests): `{ fields: [{ field, value: string | null, evidence: string | null, reason: string | null }] }`.

These models reject a forced tool choice and a temperature setting, so use the SDK's structured-output path, and never rely on two runs giving the same answer. A `refusal` stop reason is a failure with that reason. No key set → `failed` with "No API key set. Add ANTHROPIC_API_KEY to .env and press Retry."

**Check each value** (pure functions in `core`), in this order. Any failure makes the value a gap with the reason shown:

1. The field is missing from the output → "The model did not return this field."
2. `value` is null → the model's own `reason`.
3. The value does not fit its type → "The model returned … which is not a valid date."
4. The quote has fewer than 3 non-space characters, or is not found → "The quote was not found in the document text."

**Finding the quote.** Build a pattern from the quote: escape it, and turn every run of whitespace into `\s+`. Search the parsed text. On a hit, store the matched text from the document (not the model's copy) as `evidence`, with its start and end offsets. This is "word for word, ignoring layout": a made-up digit fails, a line break in the middle of a phrase does not.

**Log.** Each try writes an ExtractionAttempt with the full prompt and the raw response.

**The `other` type.** Not in the brief. A PDF that is not an invoice, a lease or a market report is uploaded as `other`, which has no list in `expected-fields.json`: the model picks the fields. It gets its own system text (`OPEN_SYSTEM` in `apps/worker/src/process.ts`), which says what a key value is (who, identifiers, dates, money, rates and quantities, short terms), what to leave out (table rows, boilerplate, anything worked out), how many to return (3 to 15) and how to name them (snake_case, one fact per field). The answer has one more key per field, `type`, one of the five. `readOpenAnswer` in `core` tidies the names, keeps each name once, stops at 20 fields, and drops a field the model added only to say it is missing. From there on the path is the same as for the listed types: the same four checks, the same carry-over, the same save. A quote that is not in the text is still a gap.

**Asking again.** A version's question is the type's listed fields plus every field the previous extracted version had beyond that list: all fields of an `other` document, and any value a reviewer added by hand. They are asked for by the same name, so their reviews can carry over. Without this an `other` document would get new names on every version and lose every review.

**Values added by hand.** Not in the brief. `POST /documents/:id/values` stores a gap (`value` null, `gap_reason` "Added by a reviewer. The model did not return this field.") and, in the same transaction, one review: a correction holding what the reviewer typed. So the rule "the LLM's value is never changed" holds, the value reads as `corrected`, and there is no new column or state. The reviewer's quote, if any, is stored as the evidence with its offsets.

**Fake LLM.** `LLM_MODE=fake` swaps in a scripted client. Tests only. Never the default, never used by the seed.

## 8. Carry-over

A pure function in `core`: `(previous values + their newest reviews, new checked values, new parsed text) → new values with change marks and carried reviews`. "Previous" is the newest earlier version with status `extracted`.

For each field in the new version, with `P` the previous value for that field:

- No previous version, or no `P` → `change = new`.
- `P` has evidence, that evidence is still found in the new text (same whitespace rule), and the new value equals `P.value` → `change = unchanged`. Keep `P`'s quote as the evidence, located in the new text. If `P` has a review, copy its newest review onto the new value with `carried_from_review_id` set.
- `P` was added by hand (no LLM value, but a quote and a correction): what the reviewer typed stands in for `P.value` in the rule above. So if the quote is still in the new text and the model now returns that same value, the review is carried over; if not, the value is pending with the reviewer's value beside it. A hand-added value with no quote is never carried: no evidence, no carry-over.
- Both are gaps → `change = unchanged`, nothing carried. A gap has no evidence, so it is asked again.
- Anything else → `change = changed`, no review, so it is pending.

`previous_value_id` is set whenever `P` exists. Values are compared as the LLM gave them, never as corrected.

Expected on the fixtures: after reviewing all five invoice values and uploading version 2, `due_date` and `total_amount` are pending and changed; `invoice_number`, `issue_date` and `vendor_name` are carried over. The market report's `median_household_income` is a gap.

## 9. Web

The look comes from lomilabs.ai (fonts, ink, the blue, the easing curve) on a light ground. `.impeccable.md` has the design context and `apps/web/src/styles.css` has the theme and the colour rule. Components are beUI; the animated tab pill, liquid button, spinner and wordmark are Rare UI.

- **Document list** (`/`): the documents on the left; on the right, a headline counting pending values above one progress bar for everything, which stays in place while the cards scroll; between the two, a rope that draws itself, leans toward a near pointer, and swings when the pointer crosses it. Under 1024 px it is one column with the count first and a plain line. One card per document with a small page that acts out its status, a status badge, version, progress bar and one action (Review, Retry or Open); sorted by need. An Upload button in the top bar opens the upload dialog: file, type (the three listed types and Other), button. A footer stuck to the bottom of the window names the author and links to the repo and to X.
- **Review** (`/documents/:id`): headline "N values to check"; "To check" group first, "Carried over" and "Checked" below; each card is value, quote, state and actions; Correct opens a form inside the row; gaps show their reason; changed values show the previous value and review. Right side: the parsed text with the selected quote highlighted, and an Original PDF tab (an iframe on the file route). A version switch shows older versions read-only. Keys: J/K move, A approve, C correct. Scrolling the page moves the selection too, so the quote on the right follows the value being read. Under the list, "Add a value the model missed" opens a short form: name, value, type, optional quote and note.
- Poll every 2 seconds while any document is `queued` or `extracting`; stop otherwise.
- Approve updates the row at once and saves behind it.
- One modal only: upload, which grows out of the Upload button and shrinks back into it. No side-stripe borders. Motion says what changed (a count rolls, a bar grows, a card glides to its new group) and stops for people who ask for less motion. Loops (the light on the rope, the ticking pages) run only while a value is still waiting. Green is kept for "a person approved this": an extracted document's badge and tick are neutral.

Money is stored as plain digits; show values as stored. The quote beside it carries the currency sign. (The drawings show a formatted amount; the stored form wins.)

## 10. Running it

`docker compose up` at the root starts six services: `postgres`, `redis`, `migrate` (runs once: `prisma migrate deploy`, then the seed), `api`, `worker`, `web`. The API and worker wait for `migrate` to finish. The web container serves the built app and proxies `/api/*` to the API with the prefix stripped, so there is one origin and the API keeps the brief's exact paths.

The seed reads `fixtures/documents.json`, creates each document with its manifest id, and inserts version 1 as `queued` if the document has no versions. It writes Postgres only; the sweeper rings Redis. It never seeds the invoice's version 2. Running it twice changes nothing.

`.env.example` lists `ANTHROPIC_API_KEY` (empty), `ANTHROPIC_MODEL`, `DATABASE_URL`, `REDIS_URL`. No key ever goes into the repo.

## 11. Tests

`core`, no Docker:

- Evidence check on the real fixture text: a true quote, a quote broken by a line break, a quote with wrong spacing, a made-up digit, a too-short quote.
- Value checks per type.
- Carry-over on invoice v1 → v2: exactly two changed. Also: the model quoting the new sentence that repeats the issue date still gives `unchanged`; gap → gap; no previous version.
- Review state and progress counts.

Integration, with real Postgres and Redis and the fake LLM. These run as their own turbo task (`test:int`) against the compose Postgres and Redis, on a separate database name, so `turbo test` stays runnable with nothing started:

- Two workers claim the same version: one wins, values exist once.
- LLM error → `failed` with a reason → Retry → `extracted`.
- Lease runs out → sweeper re-queues → finishes; three times → `failed`.
- Redis emptied while a version is `queued` → sweeper re-adds → finishes.
- Version 2 uploaded while version 1 is `extracting` → both extract, in order.

## 12. Cut on purpose

No OCR, no login, no second LLM provider, no browser tests, no highlighting inside the PDF page. Each goes in the README with what would come next. If time runs short, cut in this order: deploy, the Original PDF tab, versions-in-order (fall back to 409), screen polish, integration tests beyond the five above.

## 13. Build blocks

One session per block. A block is done only when its check passes.

1. **Skeleton** — repo, pnpm, turbo, five workspaces, compose with Postgres and Redis, schema, first migration, seed. *Check:* compose up shows three `queued` documents from `GET /documents`.
2. **Pipeline with the fake LLM** — upload, doorbell, claim, finish, fail, retry, sweeper, versions in order, the integration tests. *Check:* a kill, a restart and a `FLUSHALL` all recover with no help.
3. **Real extraction** — unpdf, prompt, structured output, checks, gaps, attempts log, `core` tests. *Check:* the three seeded documents extract and the market report shows one gap.
4. **Reviews and carry-over** — review route, progress, carry-over, old versions readable. *Check:* invoice version 2 leaves exactly two values pending.
5. **Web** — both screens from the design system. *Check:* a reviewer sees what needs them within five seconds.
6. **Dry run** — every row of the checklist's "Dry run before you send", from a fresh clone.
7. **README**, then video, then deploy in a 90-minute box, then submit. The README is short and covers what the brief lists: how to run it and what to click first; the monorepo layout and why; the schema and how versions, values and reviews relate; what lives in Redis and in Postgres and how they stay in step when one fails; the open decisions (a short list that links to `DECISIONS.md`); what was cut and what comes next; what changes at 10,000 documents. It also states the meaning of "unchanged", what happens to a new version mid-extraction, and why the screen polls.

## 14. Working rules

- The session logs are submitted in a public gist. No secrets, and nothing about other projects, in any session.
- The LLM key is typed into `.env` by hand. Never ask for it and never print it.
- Commits use the repo's local git identity. Check `git config user.email` before the first commit. Commit only when asked. Work on a branch, not `main`.
- Say why at each choice that is not obvious. Every line has to be explained in an interview.
- Build the smallest thing that meets this spec. No abstraction with one user.
- The requirement checklist is at `claude.ai/artifact/UqUYNAtqFW7Tmu2ct2T2rF`.
