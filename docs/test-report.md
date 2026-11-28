# Test report, 28 November 2026

The final check before submission: the whole repo, on a Windows machine with Docker, with the real model. Every behaviour the brief says it will test passes. One portability bug was found and fixed during the run (section 4).

| | |
| --- | --- |
| Commit | `997857b` on `main` |
| Machine | Windows 11 Home, x64, Docker Desktop (engine 29.9.3, Compose 5.7.1), Node 24.11 |
| Model | `claude-opus-5-5`, through the Anthropic API |
| Not covered | A real Mac. See section 5 |

## 1. Summary

| Check | Result |
| --- | --- |
| `node scripts/e2e.mjs --real --keep` | **All 67 checks pass**: the fake LLM pass, then the real LLM pass |
| Build, lint, typecheck and unit tests (`pnpm turbo run build lint typecheck test --force`, inside the built image) | **21 of 21 tasks**, **140 tests** (core 64, api 31, web 20, worker 22, db 3) |
| Integration tests, run again with `--force` so nothing comes from turbo's cache | **15 pass** (db 10, worker 5), against real Postgres and Redis |
| Real model against the PDFs, read by hand | **16 of 16** values right; the one gap is the one the report does not state |
| Invoice version 2 with the real model | Exactly `due_date` and `total_amount` back to pending; 3 carried over |
| A fresh `git clone` of `main`, started with the README's PowerShell steps | Starts, seeds and extracts all three documents; no file checked out with CRLF |
| Screens, at 375 and 1280 px | Work; nothing scrolls sideways; no console errors |

## 2. The behaviours the brief says it will test

All from the e2e run on `997857b`, except where marked.

| Brief | What happened |
| --- | --- |
| Uploading feels instant | `POST /documents` answered `202` in 91 ms, while the document was still `queued`. By hand, 78 to 140 ms |
| A restart loses no work | `docker compose restart` mid-extraction: the document ends `extracted` |
| A killed container | `docker compose kill worker` mid-extraction, then `up`: the document ends `extracted` |
| A Redis `FLUSHALL` is not a disaster | After `FLUSHALL` and a restart, the in-flight document ends `extracted`, and the seeded invoice's counts are unchanged (5 total, 2 pending, 3 carried over, before and after) |
| No duplicate values | The e2e's duplicate check passes. By hand, `select version_id, field, count(*) from extracted_values group by 1,2 having count(*) > 1` returns 0 rows |
| A failure is a state | An LLM failure ends `failed` with a reason, and Retry ends `extracted` |
| Evidence must appear word for word | A made-up quote is stored as a gap with "The quote was not found in the document text." With the real model, every stored quote equals `parsed_text.slice(start, end)` |
| A field the model cannot find is a gap | `median_household_income` is a gap: "The document does not state a median household income." |
| A new version mid-extraction | Accepted with `202`; both versions end `extracted`, in order |
| Exactly the changed values to re-review | Invoice v2: `due_date` (2025-11-13, v1 was 2025-10-14) and `total_amount` (6126.45, v1 was 5230.29) are pending, each with its v1 value and approval. `invoice_number`, `issue_date` and `vendor_name` are carried over |
| Older versions stay readable | `?version=1` returns v1's values and reviews. A review on a v1 value answers `409` |
| The prompt and raw answer are kept | One `extraction_attempts` row per try, with the model, the prompt (1,700 to 3,300 characters) and the raw answer |

## 3. The real model against the sample files

Each value was compared by hand with the PDF.

| Document | Values |
| --- | --- |
| Invoice | `INV-2025-0847`, `2025-09-14`, `2025-10-14`, `MERIDIAN OFFICE SUPPLIES LLC`, `5230.29` |
| Lease | `Dana Okafor`, `2350.00`, `3525.00`, `2025-03-01`, `24` (its quote spans a line break and still matches) |
| Market report | `Q3 2025`, `Eastport-Harborview Submarket`, `4.2`, `1985`, `3.8`; `median_household_income` is a gap |

The decoys are skipped: the Subtotal, the landlord, Bill To, last quarter's 4.9%, and the two-bedroom rent.

**Added on the evening of 28 November, now run in Docker for the first time.** These were tried on `e77f85c` with the port fix; the two later commits do not touch them.

- **The `other` type with the real model.** The invoice uploaded as `other` came back with 12 fields the model chose (customer, due date, invoice number, issue date, late fee rate, payment method, payment terms, sales tax amount and rate, subtotal, total due, vendor). All 12 quotes are in the text at their stored offsets.
- **A value added by hand** (`POST /documents/:id/values`). `late_charge` 75.00 with the quote "a late charge of $75.00": `201`, stored as corrected, shown as "Added by hand". The same name again: `409`. A quote that is not in the document: `400`. "seventy five" as money: `400`, and the screen says "This type needs a number, like 5230.29."
- **The six new e2e checks (step 13b)** pass, including a hand-added value that is carried over once the model agrees with it.

**API errors.** A non-PDF `400`, an unknown type `400`, a version for a missing document `404`, a missing document `404`, an unknown route `404`, a correction with no value `400`. Every error is `{ "error": "plain words" }`. The file route serves `application/pdf`, and the screen's `/api/` proxy answers.

## 4. Runs on any machine

**Fixed: the default database ports could be refused on Windows.** The first e2e run on `e77f85c` stopped at `docker compose up`:

```
ports are not available: exposing port TCP 127.0.0.1:54320 ... bind: An attempt was made to access a socket in a way forbidden by its access permissions.
```

Windows with Hyper-V or WSL reserves blocks of ports in its dynamic range (49152 to 65535), and the blocks move at every boot. On this machine 54265 to 54364 was reserved, which holds 54320. Commit `997857b` moves the defaults to 15432 and 16379. Those are below where Windows, macOS and Linux hand out temporary ports, and off the 5432 and 6379 that a local Postgres or Redis would hold. The README and AGENTS.md now give the Windows error text and how to list reserved ports. All 67 checks pass after the change.

What else was checked:

- **Line endings.** `.gitattributes` keeps every text file LF on every system. A fresh clone on Windows has no file checked out with CRLF.
- **A fresh clone, the README's way.** `git clone`, then `$env:LLM_MODE = "fake"; docker compose up -d --build` in PowerShell: it starts, and all three documents reach `extracted`.
- **CPU architectures.** The base images (`node:22-slim`, `nginx:1.28-alpine`, `postgres:16-alpine`, `redis:7-alpine`) are published for x64 and arm64. The lockfile has the Linux x64 and arm64 builds of every native package (rolldown, lightningcss, Tailwind's oxide, Biome). Prisma's migration engine is downloaded inside the image for the image's own CPU.
- **An arm64 build, under emulation.** The app's images built for `linux/arm64` on this x64 machine. The stack could not be started that way: Redis checks the kernel for a known arm64 bug when it starts, and the check fails under x64-to-arm64 emulation. A real Apple Silicon Mac runs arm64 natively, so this is not expected there, but it is not proven either.
- **The host side.** Only `scripts/e2e.mjs` runs outside Docker. It uses Node's own modules and runs `docker` without a shell, so it is the same on every system.

## 5. Not covered, and small things found

- **A real Mac.** To be run on an Apple Silicon Mac: `git clone https://github.com/iamartyaa/verbatim.git && cd verbatim && LLM_MODE=fake docker compose up --build`, then `http://localhost:8080`.
- **The killed-worker timing.** The e2e proves a killed worker's document ends `extracted`. The "about 100 seconds" in the README is worked out from the 90 second lease and the 10 second sweep, not timed.
- **The phone footer.** At 375 px the footer stays pinned to the bottom and covers about 70 px of the page. The content can still be scrolled past it.
- **The e2e's integration step uses turbo's cache.** In the e2e run, turbo replayed 5 of its 7 tasks inside the `tests` container. That is why the 15 tests were run again on their own with `--force`, in the table in section 1.
