# Verbatim

PDFs go in, an LLM pulls out the key values, and a person checks each value against the exact line it came from. When a revised document arrives, reviews whose evidence did not change are carried over.

This is a take-home assignment for Lomi Labs. The brief is at [Lomi-Labs/take-home-assignment](https://github.com/Lomi-Labs/take-home-assignment).

## Status

The work is built in blocks. This table is updated as each block lands and is removed when the last one does.

| Block | What | State |
| --- | --- | --- |
| 1 | Monorepo, schema, migration, seed, compose, `GET /documents` | Done. Passes the end-to-end check. |
| 2 | Upload, queue, claim, sweeper, failure and retry | Done. Passes the end-to-end check. |
| 3 | PDF parsing, LLM extraction, evidence check | Done. Passes with the fake LLM and with the real one. |
| 4 | Reviews, progress, carry-over between versions | Done. Passes with the fake LLM and with the real one. |
| 5 | Review screen | Works, but the design is not good enough. Needs a rework; see below. |

### Test run, 27 November 2026

A fresh clone of `main`, on Windows 11 with Docker Desktop (engine 29.9, compose v5.7).

- **`node scripts/e2e.mjs --real --keep`: all 61 checks pass.** The fake LLM pass covers the seed, an upload answering 202 in 55 ms, an LLM failure ending `failed` and Retry fixing it, a made-up quote becoming a gap, approve and correct, invoice version 2 leaving exactly `due_date` and `total_amount` pending with three carried over, version 1 still readable and read-only, a killed worker, `docker compose restart`, Redis `FLUSHALL` plus restart, a second version uploaded mid-extraction, and no duplicate values. The real LLM pass extracts all three documents within 3 minutes, every quote sits at its stored offsets, and the market report's only gap is `median_household_income`.
- **Unit tests, lint and typecheck** (`pnpm turbo run lint typecheck test`, inside the built image): 20 of 20 tasks, 112 tests (core 55, api 27, worker 17, web 10, db 3).
- **Integration tests** (`docker compose --profile test run --rm tests`): 15 pass (db 10, worker 5).
- **Real LLM (`claude-opus-5-5`) by hand:** all 16 values match the sample files, and the model skips every decoy (Subtotal, the landlord, last quarter's 4.9% vacancy). The lease's "twenty-four (24) months" quote spans a line break and still matches. Approving all five invoice values and uploading `invoice-001.v2.pdf` gives 2 pending and 3 carried over. The issue date carries over although every line below the new heading has moved. The model returns the vendor as "MERIDIAN OFFICE SUPPLIES LLC", as the PDF heading prints it.
- **API errors by hand:** a non-PDF is 400, an unknown type is 400, a version for a missing document is 404, a correction with no value is 400, and the file route serves `application/pdf`.

### The review screen needs a rework

The screen does its job: every flow in `docs/testing.md` works, the J/K/A/C keys work, and the counts update at once. But it looks unfinished, it breaks on a phone, and it does not meet `.impeccable.md`. Found by hand on 27 November 2026:

- **Phone width (375 px) is broken.** The document list cuts off every column after Type, so there is no status, progress or Review button. On the review page the two columns never stack: value rows shrink to a few characters ("Q 3" and a quote one letter wide), the title wraps to seven lines, and the progress bar runs off the screen.
- **The value column is too narrow on a desktop too.** Quotes wrap in the middle of a value ("INV-2025-" / "0847"), the vendor name takes three lines, and the field name `median_household_income` is cut off in its chip.
- **The parsed text panel does not wrap.** Long lines run off the right edge behind a horizontal scrollbar, so the market report's paragraphs cannot be read without scrolling sideways. That breaks "proof beside the claim".
- **The Original PDF tab is unreadable.** The PDF is scaled to the narrow panel, so the text is too small to check anything against.
- **Everything is loud.** Every pending row has the same blue "Pending" pill, so colour no longer points at anything. The "v1, current" version switch is a solid black block that reads like a second primary button, against the "one primary button" rule.
- **Rows jump.** Selecting a row, or opening its Correct form, moves the quote box sideways.
- **The tab labels wrap.** "Parsed text" and "Original PDF" break onto two lines in an 800 px window.

What a rework needs: stack the columns under about 900 px, give the value and quote the width, wrap the document text, use colour only for the row that needs attention, and make the version switch a quiet control.

[docs/spec.md](docs/spec.md) has the full design and [DECISIONS.md](DECISIONS.md) has the reason for each choice.

## Run it

```sh
cp .env.example .env   # then type your Anthropic key into .env
docker compose up
```

This starts Postgres, Redis, the migrations and seed, the API, the worker and the review screen. Open `http://localhost:8080`. The three sample documents are already there; click the invoice first, check each value against its highlighted quote, and approve or correct it. Then upload `fixtures/documents/invoice-001.v2.pdf` as a new version of it and see which reviews carry over.

With no key in `.env`, the seeded documents show `failed` with "No API key set". Add the key, run `docker compose up -d worker` so it reads the key, and press Retry.

To try it with no key and no cost, use the scripted fake LLM instead:

```sh
LLM_MODE=fake docker compose up              # macOS, Linux, Git Bash
$env:LLM_MODE = "fake"; docker compose up    # PowerShell
```

### Check it

```sh
node scripts/e2e.mjs            # from a clean state, with the fake LLM; takes several minutes
node scripts/e2e.mjs --real     # then a short pass with the real LLM (needs the key in .env)
node scripts/e2e.mjs --keep     # leave the stack running at the end
```

It needs only Node 22 and Docker. It wipes this project's containers and database volume, builds, and checks the seed, uploads, failure and Retry, the evidence check, reviews, carry-over, a killed worker, a restart, a Redis `FLUSHALL`, a new version mid-extraction and duplicates, then runs the integration tests. It writes `verify-report.txt` and exits 1 if anything failed. It never reads `.env`.

The integration tests alone, against a separate `verbatim_test` database and Redis database 1, so they never touch the seeded data or the real queue:

```sh
docker compose --profile test run --rm tests
```

## Layout

A Turborepo on pnpm workspaces. `build`, `test`, `lint` and `typecheck` run through `turbo.json` in every package.

```
apps/api        Fastify routes. Thin: validate, call the database, answer.
apps/worker     Queue consumer, the sweeper, the extraction steps.
apps/web        The two screens. src/styles.css is the whole theme; src/components and
                src/lib hold the copied beUI and Rare UI component source.
packages/core   Pure logic, no I/O: evidence check, carry-over rule, shared types.
packages/db     Prisma schema, migrations, client, seed, and the raw SQL.
fixtures/       The brief's sample files, unchanged.
```

Why these edges:

- `core` has no network and no database, so the rules most likely to break can be tested with nothing running.
- `db` is the only package that knows SQL.
- The API and the worker are separate processes, so killing the worker never slows an upload.

## Schema

Five tables.

| Table | Answers |
| --- | --- |
| `documents` | What is this document? |
| `document_versions` | What did we receive, what text did it hold, and where is its extraction? |
| `extraction_attempts` | What did we ask the LLM on each try, and what came back? |
| `extracted_values` | What did it say, and where is the proof? |
| `reviews` | What did a person decide? |

A document has many versions. A version owns its PDF, its parsed text, its status and its values, so version 1 can always be checked against version 1's text after version 2 exists. A value is never updated. A review is a new row each time, and the newest one counts, so a correction sits beside the LLM's value instead of replacing it. A review carried over from an earlier version is copied onto the new value and points back to the review it came from.

Unique keys do the safety work: (`document_id`, `version`) and (`version_id`, `field`). The second one is why extracting a version twice cannot duplicate values.

## Redis and Postgres

Postgres holds the truth. Redis only rings a bell.

- An upload saves the version as `queued` in Postgres, commits, and then adds a Redis job that holds nothing but the version id. If Redis is down, the upload still succeeds.
- The worker claims the row in Postgres with one `UPDATE`, taking a 90-second lease. Only one worker can win.
- Values and the move to `extracted` are saved in one transaction, and only if this worker's claim is still the live one.
- A sweeper in the worker runs at start and every 10 seconds. A lease that ran out goes back to `queued`. A `queued` row with no job gets a new one. After three crashed tries the version is `failed`.

So nothing lives only in Redis. After a restart, a killed worker or a `FLUSHALL`, the rows still say what is owed and the sweeper rings again.

## Decisions the brief left open

Short answers here; the reasoning and the options turned down are in [DECISIONS.md](DECISIONS.md).

- **Correction model:** a correction sits beside the LLM's value. Both are returned, with one effective value.
- **"Word for word":** exact characters, but any run of spaces or line breaks counts as one space.
- **"Unchanged" evidence:** the old quote is still in the new text and the new value equals the old one. It does not depend on where the text sits or which sentence the LLM quoted this time.
- **New version mid-extraction:** accepted and queued. Versions of one document extract in order.
- **Failures:** a version becomes `failed` with a reason, and a person presses Retry.
- **Screen updates:** polling every 2 seconds, only while something is queued or extracting.
- **Parsed text:** stored on the version row and never changed.

## Cut on purpose

- **OCR.** The sample files hold real text. A scanned PDF becomes `failed` with "No text found in this PDF". Next: an OCR step only when the text layer is empty.
- **Login and reviewer identity.** Next: a reviewer on each review row.
- **A second LLM provider.**
- **Browser tests.** The risky logic is covered below the screen.
- **Highlighting inside the PDF page.** The quote is highlighted in the parsed text; the original PDF opens beside it.

## At 10,000 documents

- Move PDF bytes to object storage and keep a key on the version row.
- Page the document list, and count review progress in SQL.
- Add partial indexes for the sweeper's two queries (`extracting` by lease, `queued`).
- Run several workers. The claim already allows it; add a per-provider rate limit.
- Send only the fields whose evidence changed to the LLM on a new version, and use the Batch API for backfills.
- Move old prompts and raw responses out of Postgres.

## Develop

Needs Node 22 and pnpm 10 (`corepack enable`).

```sh
pnpm install
pnpm turbo run build lint typecheck test
```

On Windows, clone into a short path such as `C:\code\verbatim`. Prisma's install script runs from a folder about 70 characters below the repo root, and once that path reaches Windows' 260-character limit `pnpm install` fails with "readStream must be readable". `docker compose up` is not affected: the install runs inside the Linux image.

## How this was built

With a coding agent, one session per build block, design agreed before any code. The session logs are linked in the submission.

## Credits

- Animated components (the sliding tab pill, the liquid button, the ring spinner, the scatter wordmark) are from [Rare UI](https://rareui.in), now published as [ShitUI](https://shitui.in), by Swapnil Kalambe. Source in `apps/web/src/components/rare`.
- Every other component (buttons, cards, badges, inputs, select, tabs, alert, number ticker, text reveal, confetti) is from [beUI](https://beui.dev), MIT. Source in `apps/web/src/components/motion` and `apps/web/src/lib`.
- Both are copy-in libraries: the source lives in this repo, with small edits for the theme's colours and corner sizes and for strict index checks.
- Fonts, ink, the blue and the easing curve were measured on lomilabs.ai. The screen copy was rewritten with Gemini.
