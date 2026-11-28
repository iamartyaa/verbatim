# Verbatim: guide for AI agents

Read this first if you are an agent asked to run, test, review or change this repo. It is written so you can get from a fresh clone to a checked, running system without reading anything else.

**What it is.** PDFs go in. An LLM extracts values, each with the exact quote it came from. A person approves or corrects each value. When a new version of a document arrives, reviews whose evidence did not change are carried over. It is a take-home assignment; the brief is at `github.com/Lomi-Labs/take-home-assignment`.

**What you need.** Docker with Compose v2. Node 22 only for the end-to-end script and for local development. An Anthropic key only for real extraction; everything below also works with the scripted fake LLM, with no key and no cost.

## 1. Start it

No key, no cost (the fake LLM answers from patterns for the three sample documents):

```sh
LLM_MODE=fake docker compose up -d --build          # bash, zsh, Git Bash
$env:LLM_MODE = "fake"; docker compose up -d --build # PowerShell
```

With the real model: copy `.env.example` to `.env`, have the human type the key after `ANTHROPIC_API_KEY=`, then `docker compose up -d --build`.

It is up when both of these answer:

```sh
curl -s http://localhost:3000/health      # {"status":"ok"}
curl -s http://localhost:3000/documents   # three documents: doc-invoice-001, doc-lease-001, doc-report-001
```

If you started with `LLM_MODE=fake` on the command line, pass it on every later `docker compose up` too, or put it in `.env`.

The screen is at `http://localhost:8080`. The same API is behind it at `http://localhost:8080/api/`. Within about a minute each document's `status` goes `queued`, `extracting`, `extracted`.

Stop it with `docker compose down`. Add `-v` to also delete the database.

## 2. Prove it works

| Command | What it proves |
| --- | --- |
| `node scripts/e2e.mjs` | Everything the brief says it will test, with the fake LLM: seed, instant upload, failure and Retry, the evidence check, reviews, carry-over, a killed worker, a restart, a Redis `FLUSHALL`, a new version mid-extraction, no duplicates, the integration tests. 67 checks, about 10 minutes. |
| `node scripts/e2e.mjs --real` | The same, then a short pass with the real model. Needs the key in `.env`. Costs a few cents. |
| `docker compose --profile test run --rm tests` | 17 integration tests against real Postgres and Redis, on the `verbatim_test` database and Redis database 1. |
| `pnpm install && pnpm turbo run build lint typecheck test` | 21 turbo tasks, 144 unit tests. Needs no Docker and no services. |

`scripts/e2e.mjs` **wipes this project's containers and database volume** before it starts. It writes `verify-report.txt` (git-ignored) and exits 1 if any check failed. Add `--keep` to leave the stack running afterwards. It honours `API_PORT` and `WEB_PORT`.

## 3. Try one behaviour by hand

The fake LLM has three switches. Set them **in `.env`**, then make the worker again so it reads them: `docker compose up -d worker`. Do not pass them on the command line for one command only: the worker reads them from its environment, so a later `docker compose up` without them quietly makes it again in real-LLM mode.

| To see | Do | Expect |
| --- | --- | --- |
| An upload never waits for the LLM | `.env`: `LLM_MODE=fake`, `FAKE_LLM_DELAY_MS=20000`. `docker compose up -d worker`, then upload (section 4) | `202` in well under a second; `status` is `queued` or `extracting`; `extracted` about 20 s later |
| A restart loses no work | During those 20 s: `docker compose restart` | The restart waits for the job in hand (up to 75 s), then the document is `extracted` |
| A killed worker recovers | During those 20 s: `docker compose kill worker && docker compose up -d worker` | `extracted` again within about 100 s (the 90 s lease, plus one 10 s sweep) |
| A Redis flush is not a disaster | `docker compose exec redis redis-cli FLUSHALL`, then `docker compose restart` | Every value and review is still there; anything unfinished finishes |
| A failure is a state | `.env`: `LLM_MODE=fake`, `FAKE_LLM_FAIL=1`. `docker compose up -d worker`, upload | `failed` with an `error`. Empty the switch in `.env`, `docker compose up -d worker` again, `POST /documents/:id/retry`: `extracted` |
| A made-up quote becomes a gap | `.env`: `LLM_MODE=fake`, `FAKE_LLM_BAD_QUOTE=due_date`. `docker compose up -d worker`, upload an invoice | `due_date` has `value: null` and a `gap_reason` that says the quote was not found |
| No duplicate values, ever | `docker compose exec postgres psql -U verbatim -d verbatim -c "select version_id, field, count(*) from extracted_values group by 1,2 having count(*) > 1;"` | 0 rows |
| The prompt and raw answer are kept | `docker compose exec postgres psql -U verbatim -d verbatim -c "select attempt, model, length(prompt), length(raw_response), error from extraction_attempts order by started_at desc limit 5;"` | One row per try |

## 4. The API in six calls

```sh
# Upload. type is invoice, lease, market_report, or other (the model picks the fields).
curl -s -F type=invoice -F file=@fixtures/documents/invoice-001.pdf http://localhost:3000/documents
# One document: status, values with quotes, versions. Add ?version=1 for an older version.
curl -s http://localhost:3000/documents/doc-invoice-001
# Counts: pending, approved, corrected, carried_over. They add up to total.
curl -s http://localhost:3000/documents/doc-invoice-001/progress
# Approve a value, or correct it (a correction needs a value; the note is optional).
curl -s -X POST -H "Content-Type: application/json" -d '{"action":"approve"}' http://localhost:3000/values/VALUE_ID/review
curl -s -X POST -H "Content-Type: application/json" -d '{"action":"correct","value":"5230.30","note":"typo"}' http://localhost:3000/values/VALUE_ID/review
# A new version of an existing document. Expect exactly due_date and total_amount pending afterwards.
curl -s -F file=@fixtures/documents/invoice-001.v2.pdf http://localhost:3000/documents/doc-invoice-001/versions
```

Also: `GET /documents` (the list), `POST /documents/:id/retry` (a failed one), `POST /documents/:id/values` (a value the model missed), `GET /documents/:id/versions/:n/file` (the PDF). Every error is `{ "error": "plain words" }`. The full table is in `docs/spec.md` section 6.

## 5. Where things are

| Question | File |
| --- | --- |
| What was built, in full | `docs/spec.md` |
| Why each choice was made, and what was turned down | `DECISIONS.md` |
| The routes | `apps/api/src/app.ts` |
| The claim, the lease, finish, fail, the sweeper, all as SQL | `packages/db/src/pipeline.ts` |
| One extraction try, start to end, and both prompts | `apps/worker/src/process.ts` |
| The real and the fake LLM client | `apps/worker/src/llm.ts` |
| The queue consumer and the sweeper loop | `apps/worker/src/worker.ts` |
| The evidence check ("is this quote really in the text") | `packages/core/src/evidence.ts`, `checks.ts` |
| The carry-over rule | `packages/core/src/carryover.ts` |
| The schema | `packages/db/prisma/schema.prisma` |
| The two screens | `apps/web/src/DocumentList.tsx`, `Review.tsx` |
| The expected fields per document type | `fixtures/expected-fields.json` |

## 6. Settings

All optional. Set them in `.env` or in the shell; `docker-compose.yml` has the defaults.

| Name | Default | For |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | empty | Real extraction. Empty means documents fail with "No API key set" until one is added |
| `ANTHROPIC_MODEL` | `claude-opus-5-5` | Any Anthropic model with structured output |
| `LLM_MODE` | `anthropic` | `fake` for the scripted LLM |
| `FAKE_LLM_DELAY_MS`, `FAKE_LLM_FAIL`, `FAKE_LLM_BAD_QUOTE` | off | The fake LLM's switches, section 3 |
| `LEASE_SECONDS`, `SWEEP_SECONDS` | 90, 10 | How long a worker owns a version, and how often the sweeper looks |
| `WEB_PORT`, `API_PORT`, `POSTGRES_PORT`, `REDIS_PORT` | 8080, 3000, 15432, 16379 | Host ports, if one is taken |

## 7. Questions that come up

**The documents say `failed` with "No API key set".** There is no key and `LLM_MODE` is not `fake`. Add the key to `.env`, run `docker compose up -d worker` so the worker reads it, then press Retry on each card or `POST /documents/:id/retry`.

**`failed` with "LLM said 401." or "LLM said 404."** The key is wrong, or it cannot use the model in `ANTHROPIC_MODEL`.

**"port is already allocated", or on Windows "ports are not available ... forbidden by its access permissions".** Something on the machine uses that port, or Windows has reserved it (`netsh interface ipv4 show excludedportrange protocol=tcp` lists the reserved ranges). Set the matching `*_PORT` from section 6 to a free port below 32768 and start again.

**A document sits on `extracting` after I killed the worker.** That is the lease. The dead worker's claim runs out after 90 seconds, the sweeper puts the row back to `queued` within 10 more, and it extracts. Three crashes in a row end as `failed` with "Worker stopped 3 times while extracting".

**Does the fake LLM extract any PDF?** No. It knows the fields of the three sample types. For another PDF it returns gaps, and for the `other` type one field, `first_line`. Use the real model for real documents.

**A PDF fails with "No text found in this PDF".** It is a scan. There is no OCR; this is listed under "Cut on purpose" in the README.

**How do I start from nothing?** `docker compose down -v`, then `docker compose up`.

**Where are the logs?** `docker compose logs -f worker` (or `api`, `migrate`, `web`). The prompt and the model's raw answer for every try are in the `extraction_attempts` table.

**Which version can be reviewed?** The newest one that is `extracted` (`reviewable_version` in `GET /documents/:id`). While a newer upload is queued, extracting or failed, the last extracted version stays open. After that, older versions are read-only history and the API answers 409.

**Which machines has this run on?** The README's Tested section says, with dates.

## 8. If you change code

- `pnpm turbo run build lint typecheck test` must pass before a commit. `pnpm format` writes Biome's fixes.
- Do not weaken a check to make it pass. Find the cause.
- The smallest change that does the job. No abstraction with one user, no code for later.
- Say why. Each choice that is not obvious gets a comment with its reason.
- Prisma, BullMQ, unpdf and the Anthropic SDK change often. Read their docs before touching them, and keep versions pinned exactly.
- When a test run changes what is proven, update the README's Tested section and the results at the end of `docs/testing.md`.
- Screen work: read `.impeccable.md` for the design direction and the top of `apps/web/src/styles.css` for the colour rule.

**Never** ask for the LLM key, print it, or write it to a tracked file. The human types it into `.env`. Never paste `.env` anywhere.
