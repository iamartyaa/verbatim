# Verbatim

PDFs go in, an LLM pulls out the key values, and a person checks each value against the exact line it came from. When a revised document arrives, reviews whose evidence did not change are carried over.

This is a take-home assignment for Lomi Labs. The brief is at [Lomi-Labs/take-home-assignment](https://github.com/Lomi-Labs/take-home-assignment).

[docs/spec.md](docs/spec.md) has the full design, [DECISIONS.md](DECISIONS.md) has the reason for each choice, and [docs/flows.md](docs/flows.md) shows how data moves between the browser, the API, Postgres, Redis, the worker and the LLM, one diagram per flow.

## What it looks like

Screenshots of a local run on the three sample documents.

**Reviewing a revised invoice.** Version 2 of the invoice has just been extracted.

![The review screen for invoice version 2](docs/screens/2-review.png)

1. Every version stays readable. Older ones are read-only.
2. A value whose evidence changed is back to check, with what version 1 said and how it was reviewed.
3. The quote behind the selected value, highlighted in the document's own text.
4. Values whose evidence did not change keep their review and are marked carried over.
5. A new version is uploaded from here.

**The document list.**

![The document list](docs/screens/1-documents.png)

1. How many values need a person, across every document.
2. One bar for all of them: approved, corrected, carried over, pending.
3. One card per document: status, version, progress, and what to do next.
4. Upload a new document.

**A gap and a correction.** The market report never states a median household income.

![A gap with its reason, and a corrected value](docs/screens/3-gap-and-correction.png)

1. A field the model could not find is a gap with a reason. It is never hidden and never guessed.
2. A correction sits beside the LLM's value, which stays visible, with the reviewer's note.
3. The corrected value's quote, still shown in the text.

**Uploading.**

![The upload dialog](docs/screens/4-upload.png)

1. Drop a PDF. The file is checked before it is sent.
2. The three types from the brief, or Other, where the model picks the key values.

## Run it

You need Docker (Desktop, or Engine with Compose v2) and an Anthropic API key. Nothing else.

1. Clone the repo and go into it.
2. Make your `.env` and type the key after `ANTHROPIC_API_KEY=`:
   ```sh
   cp .env.example .env          # PowerShell: Copy-Item .env.example .env
   ```
3. Start everything:
   ```sh
   docker compose up
   ```
   The first build takes a few minutes. This starts Postgres, Redis, the migrations and seed, the API, the worker and the review screen. After a `git pull`, use `docker compose up --build`, so the images are built again from the new code.
4. Open `http://localhost:8080`. The three sample documents are there, and within about a minute each goes from Queued to Extracted by itself.

No key? Use the scripted fake LLM. It costs nothing and knows the three sample documents:

```sh
LLM_MODE=fake docker compose up              # macOS, Linux, Git Bash
$env:LLM_MODE = "fake"; docker compose up    # PowerShell
```

### What to click first

1. **The invoice.** Five values, each beside its source quote. Click a value: the quote is highlighted in the document on the right.
2. **Approve or correct.** Use the buttons, or the keys `A` and `C` (`J` and `K` move). A correction keeps the LLM's value beside it.
3. **A new version.** Approve all five, then "Add new version" with `fixtures/documents/invoice-001.v2.pdf`. Exactly two values come back to check, `due_date` and `total_amount`, each with its old value and review beside it. The other three are carried over. Switch to v1: it is still there, read-only.
4. **A gap.** Open the market report. `median_household_income` says Missing, with the reason. The report never states it.
5. **Upload.** "Upload PDF" in the top bar takes a new document of any of the three types, or Other.

### Try what the brief says it will test

To make "mid-extraction" easy to hit, slow the fake LLM down. In `.env`, set `LLM_MODE=fake` and `FAKE_LLM_DELAY_MS=20000`, then make the worker again so it reads them:

```sh
docker compose up -d worker
```

Put the switches in `.env`, not on the command line. The worker reads them from its environment, so a later `docker compose up` without them would quietly make it again in real-LLM mode.

| Test | Do this, right after an upload | What happens |
| --- | --- | --- |
| Upload is instant | Upload a PDF | The answer comes back at once; the card shows Queued, then Extracting |
| A restart loses no work | `docker compose restart` | The document ends Extracted. The restart waits for the job in hand to finish |
| A killed container | `docker compose kill worker`, then `docker compose up -d worker` | Extracted again within about 100 seconds: the dead worker's 90-second claim has to run out first |
| A clean stop | `docker compose stop worker`, then `docker compose start worker` | The worker finishes the job it is on before it stops (it is given 75 seconds), so nothing has to be recovered |
| A Redis flush | `docker compose exec redis redis-cli FLUSHALL`, then `docker compose restart` | No value, review or status is lost; anything unfinished finishes |
| Redis is down | `docker compose stop redis`, upload a PDF, then `docker compose start redis` | The upload still answers at once and waits as Queued. It extracts within about 10 seconds of Redis coming back |
| A failure is a state | Set `FAKE_LLM_FAIL=1` in `.env` the same way, then upload | Failed, with a reason and a Retry button. Empty the switch, `docker compose up -d worker`, press Retry: Extracted |
| A new version mid-extraction | "Add new version" while the first is still Extracting | Accepted and queued; the versions extract in order |

### Check it with one command

```sh
node scripts/e2e.mjs            # everything above and more, with the fake LLM; about 10 minutes
node scripts/e2e.mjs --real     # then a short pass with the real LLM (needs the key in .env)
node scripts/e2e.mjs --keep     # leave the stack running at the end
```

It needs only Node 22 and Docker. It **wipes this project's containers and database volume**, builds, runs 67 checks, then the integration tests. It writes `verify-report.txt` and exits 1 if anything failed. It never reads `.env`.

The integration tests alone, on a separate `verbatim_test` database and Redis database 1, so they never touch the seeded data or the real queue:

```sh
docker compose --profile test run --rm tests
```

### If something goes wrong

- **"port is already allocated", or on Windows "ports are not available".** Something else uses that port, or Windows has reserved it. Set `WEB_PORT`, `API_PORT`, `POSTGRES_PORT` or `REDIS_PORT` in `.env` to a free port below 32768 and start again.
- **The documents say Failed, "No API key set".** Add the key to `.env`, run `docker compose up -d worker` so the worker reads it, and press Retry on each card.
- **Failed, "LLM said 401." or "LLM said 404."** The key is wrong, or it cannot use the model. Set `ANTHROPIC_MODEL` in `.env`.
- **Stuck on Extracting after a kill.** Not stuck: see the 100 seconds in the table above.
- **Start over.** `docker compose down -v`, then `docker compose up`.
- **Logs.** `docker compose logs -f worker`. The prompt and the raw answer of every try are in the `extraction_attempts` table.

An AI agent can run and check all of this from [AGENTS.md](AGENTS.md), which has the commands, the expected output and a longer list of questions.

## Tested

- **28 November 2026, evening, Windows 11 with Docker Desktop, `main` at `997857b`:** all 67 checks of `node scripts/e2e.mjs --real` pass, with the fake LLM and with the real one. They cover the seed, an instant upload, a failure and Retry, a made-up quote, reviews, carry-over, a killed worker, `docker compose restart`, a Redis `FLUSHALL`, a new version uploaded mid-extraction, no duplicate values, the `other` type, a value added by hand, and the integration tests.
- **By hand with the real model (`claude-opus-5-5`), earlier that day at `53f8711`:** all 16 fields in `fixtures/expected-fields.json` come back, every value matches the PDF, and the one gap is `median_household_income`, which the report does not state. Every decoy is skipped. Invoice version 2 leaves exactly `due_date` and `total_amount` to check and carries 3 over.
- **The screens by hand, in Docker, at 375, 800 and 1280 px, also at `53f8711`:** every row of the table in [docs/testing.md](docs/testing.md) step 3 works, including an upload through the dialog. The layout changes made after that (documents on the left, the footer, the add-a-value form) were checked in a browser against a stand-in API, not in Docker.
- **Not yet run in Docker:** the five fixes that came after `997857b`: the last extracted version staying reviewable, the plain reason on a database error, the time limit on reading a PDF, the worker's 75 second stop grace, and the retry on clashing uploads. They have unit tests (144 in all), and the 12 database integration tests pass against a real local Postgres.

The full results are at the end of [docs/testing.md](docs/testing.md).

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
- **Which version takes reviews:** the newest extracted one. A new upload that is still queued, extracting or failed does not lock the version before it.
- **Screen updates:** polling every 2 seconds, only while something is queued or extracting.
- **Parsed text:** stored on the version row and never changed.

## Beyond the brief

Two small additions. Both go through the same checks as everything else, and neither changes how the three listed types are handled.

- **An `other` type.** For a PDF that is not an invoice, a lease or a market report, there is no field list, so the model picks the key values. Its prompt says what a key value is and what to leave out. Every quote is still checked against the text, and a new version asks for the same field names again, so reviews carry over.
- **A value added by hand.** When the model misses something, a reviewer can add it under the list. It is stored as a gap plus a correction, so the LLM's own value stays empty and nothing new was added to the schema. A quote is optional, but when given it must be in the document.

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

Needs Node 22 and pnpm 10 (`corepack enable`). No Docker and no services are needed for this:

```sh
pnpm install
pnpm turbo run build lint typecheck test   # 21 tasks, 144 unit tests
```

On Windows, clone into a short path such as `C:\code\verbatim`. Prisma's install script runs from a folder about 70 characters below the repo root, and once that path reaches Windows' 260-character limit `pnpm install` fails with "readStream must be readable". `docker compose up` is not affected: the install runs inside the Linux image.

## How this was built

With a coding agent, one session per build block, design agreed before any code. The session logs are linked in the submission.

## Credits

- Animated components (the sliding tab pill, the liquid button, the ring spinner, the scatter wordmark) are from [Rare UI](https://rareui.in), now published as [ShitUI](https://shitui.in), by Swapnil Kalambe. Source in `apps/web/src/components/rare`.
- Every other component (buttons, cards, badges, inputs, tabs, alert, number ticker, text reveal, confetti) is from [beUI](https://beui.dev), MIT. Source in `apps/web/src/components/motion` and `apps/web/src/lib`.
- Both are copy-in libraries: the source lives in this repo, with small edits for the theme's colours and corner sizes and for strict index checks.
- Fonts, ink, the blue and the easing curve were measured on lomilabs.ai. The screen copy was rewritten with Gemini.
