# Testing guide

How to check the whole app on a machine with Docker. Written for the first full run after blocks 2 to 5 were built on a machine that had no Docker, so some parts have never run. The last section lists them.

## Before you start

- Docker Desktop is open and says the engine is running.
- Node 22 is installed (`node --version`).
- The repo is cloned into a short path, such as `C:\code\verbatim` on Windows.
- You are on the latest `main` (`git pull`).

## Step 1: the automated check (free, about 10 minutes)

```sh
node scripts/e2e.mjs
```

It uses a scripted fake LLM, so it needs no key and spends nothing. It wipes this project's containers and database, builds the images, and then tries the things the brief says will be tested:

1. Docker works, the images build, the API and the screen answer.
2. The three sample documents are seeded and extract by themselves.
3. Every quote sits in the document text at the offsets stored with it. The market report's `median_household_income` is a gap with a reason.
4. An upload answers at once, while extraction is still running.
5. A failed extraction shows `failed` with a reason, and Retry fixes it.
6. A made-up quote becomes a gap.
7. Approve and correct work; a correction keeps the LLM's value beside it.
8. Invoice version 2 leaves exactly two values to review, and carries the other three over. Version 1 is still readable.
9. A killed worker, a full restart and a Redis `FLUSHALL` each recover with nothing lost.
10. A new version uploaded during an extraction: both versions extract, in order.
11. No value exists twice, and nothing is stuck.
12. The integration tests pass inside Docker.

It ends with one line per check, a summary, and exit code 1 if anything failed. The full report is written to `verify-report.txt` in the repo root. That file is ignored by git.

If it fails early with "port is already allocated", another program is using a port. Set others and run again:

```sh
# PowerShell
$env:API_PORT = "3001"; $env:WEB_PORT = "8081"; $env:POSTGRES_PORT = "5433"; $env:REDIS_PORT = "6380"
```

## Step 2: the real LLM

Put your Anthropic key in `.env` (copy `.env.example` first; type the key in by hand). Then either let the script do a short real pass after the fake one:

```sh
node scripts/e2e.mjs --real --keep
```

or just start the app:

```sh
docker compose up -d
```

The first real extraction of the three sample documents costs a few cents and takes under a minute.

## Step 3: look at it yourself

Open `http://localhost:8080`.

| Do this | You should see |
| --- | --- |
| Open the page | Three document cards. A big headline that counts the values to check, and one progress bar for all of them. |
| Click the invoice | Five values, each beside its quote. The selected quote is highlighted in the document text on the right. |
| Press `A` on a value, or click Approve | The card moves to Checked, the count rolls down and the bar grows, all at once. |
| Click Correct on one value | A form opens inside the card. Saving needs a value; the note is optional. The LLM's value stays visible, struck through. |
| Open the market report | Six rows. `median_household_income` says "Missing" and gives a reason. |
| Click "Original PDF" | The PDF itself, in the browser's viewer. |
| Approve all five invoice values, then "Add new version" with `fixtures/documents/invoice-001.v2.pdf` | A burst of confetti on the fifth approve. After the upload, the status goes Queued, Extracting, Extracted by itself, with a page being read. Then "2 values to check": due date and total, each showing the version 1 value struck through. Three cards under "Carried over". |
| Switch to v1 with the version switch | The five version 1 values and reviews, read-only. |
| Upload any PDF with no text, or a file that is not a PDF | Not a PDF: an error inside the upload dialog. No text: the document shows Failed with "No text found in this PDF". |

With no key in `.env` and the real LLM, the three documents show Failed with "No API key set". Add the key, run `docker compose up -d worker`, and press Retry.

## Step 4: send the result back

1. Paste the summary lines of `verify-report.txt` (the top of the file) into the chat, plus the detail block of any check that failed.
2. Say what you saw in step 3 that did not match the table.
3. Never paste `.env` or the key.

If a coding agent is helping on this machine, give it this:

> Read AGENTS.md and docs/testing.md. Run `node scripts/e2e.mjs` and read `verify-report.txt`. For each failed check, find the root cause, fix it on a branch with the smallest change, and run the script again. Do not weaken a check to make it pass. When everything passes, update the Status section of README.md with the date, the machine, and the result, then tell me what you changed and why. Ask before you commit.

## Never run before this

All of the items below ran on 27 November 2026 on Windows 11 with Docker Desktop, and passed: `node scripts/e2e.mjs --real` passed all 61 checks. The README's Status section has the results, and the problems found in the review screen.

These were written on a machine with no Docker and no Redis. A failure is most likely here:

- The `worker` and `web` images, the nginx proxy for `/api`, and the `tests` container.
- Anything that needs Redis: the doorbell from the API, the BullMQ consumer, the sweeper re-adding jobs.
- `prisma migrate deploy` creating the separate `verbatim_test` database.
- The worker's integration tests.
- The real Anthropic call. The fake LLM is the only one that has run.
- Timing: whether a killed worker recovers inside the script's waits with a 15 second lease.

What did run there: all unit tests, lint and type checks; the database integration tests against a local Postgres; the PDF parser on all four sample files; and the script's own logic against a stand-in API.
