# Verbatim

PDFs go in, an LLM pulls out the key values, and a person checks each value against the exact line it came from. When a revised document arrives, reviews whose evidence did not change are carried over.

This is a take-home assignment for Lomi Labs. The brief is at [Lomi-Labs/take-home-assignment](https://github.com/Lomi-Labs/take-home-assignment).

## Status

The work is built in blocks. This table is updated as each block lands and is removed when the last one does.

| Block | What | State |
| --- | --- | --- |
| 1 | Monorepo, schema, migration, seed, compose, `GET /documents` | Done. The block 1 check script (since replaced by `scripts/e2e.mjs`) passed on Docker Desktop: clean build, seed, second seed, restart. |
| 2 | Upload, queue, claim, sweeper, failure and retry | Built; awaiting the Docker end-to-end run |
| 3 | PDF parsing, LLM extraction, evidence check | Built; awaiting the Docker end-to-end run |
| 4 | Reviews, progress, carry-over between versions | Built; awaiting the Docker end-to-end run |
| 5 | Review screen | Built; awaiting the Docker end-to-end run |

Block 1 check, 27 November 2026, from a fresh clone on Windows 11 with Docker Desktop (engine 29.9, compose v5.7):

- The block 1 check script: all 27 checks pass. Three documents seeded as version 1 `queued` with the manifest ids, the invoice's version 2 not seeded, a second seed adds nothing, and `docker compose restart` loses nothing.
- `pnpm turbo run lint typecheck test`, run inside the built image: 20 of 20 tasks pass, 5 tests in `db` and `api`.
- `GET /health` and `GET /documents` answer. Every other route is 404 until its block lands, and there is no screen until block 5.
- Known gap: `core`, `worker` and `web` run `vitest --passWithNoTests` with no test files yet. Their tests come with blocks 2 to 5.

Everything below that belongs to a later block describes the agreed design, not running code. [docs/spec.md](docs/spec.md) has the full design and [DECISIONS.md](DECISIONS.md) has the reason for each choice.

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
apps/web        The review screen.
packages/core   Pure logic, no I/O: evidence check, carry-over rule, shared types.
packages/db     Prisma schema, migrations, client, seed, and the raw SQL.
design/         Design tokens and the one stylesheet the web app uses.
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
