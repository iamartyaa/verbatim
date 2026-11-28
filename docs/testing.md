# Testing guide

How to check the whole app on a machine with Docker. The last section has the results so far.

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
$env:API_PORT = "3001"; $env:WEB_PORT = "8081"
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

> Read AGENTS.md and docs/testing.md. Run `node scripts/e2e.mjs` and read `verify-report.txt`. For each failed check, find the root cause, fix it on a branch with the smallest change, and run the script again. Do not weaken a check to make it pass. When everything passes, update the results at the end of docs/testing.md and the Tested section of README.md with the date, the machine, and the result, then tell me what you changed and why. Ask before you commit.

## Results so far

### Test run, 27 November 2026

A fresh clone of `main`, on Windows 11 with Docker Desktop (engine 29.9, compose v5.7).

- **`node scripts/e2e.mjs --real --keep`: all 61 checks pass.** The fake LLM pass covers the seed, an upload answering 202 in 55 ms, an LLM failure ending `failed` and Retry fixing it, a made-up quote becoming a gap, approve and correct, invoice version 2 leaving exactly `due_date` and `total_amount` pending with three carried over, version 1 still readable and read-only, a killed worker, `docker compose restart`, Redis `FLUSHALL` plus restart, a second version uploaded mid-extraction, and no duplicate values. The real LLM pass extracts all three documents within 3 minutes, every quote sits at its stored offsets, and the market report's only gap is `median_household_income`.
- **Unit tests, lint and typecheck** (`pnpm turbo run lint typecheck test`, inside the built image): 20 of 20 tasks, 112 tests (core 55, api 27, worker 17, web 10, db 3).
- **Integration tests** (`docker compose --profile test run --rm tests`): 15 pass (db 10, worker 5).
- **Real LLM (`claude-opus-5-5`) by hand:** all 16 values match the sample files, and the model skips every decoy (Subtotal, the landlord, last quarter's 4.9% vacancy). The lease's "twenty-four (24) months" quote spans a line break and still matches. Approving all five invoice values and uploading `invoice-001.v2.pdf` gives 2 pending and 3 carried over. The issue date carries over although every line below the new heading has moved. The model returns the vendor as "MERIDIAN OFFICE SUPPLIES LLC", as the PDF heading prints it.
- **API errors by hand:** a non-PDF is 400, an unknown type is 400, a version for a missing document is 404, a correction with no value is 400, and the file route serves `application/pdf`.

### The review screen was reworked, 28 November 2026

That test run found seven problems in the first version of the screens. Both screens were then rebuilt (see D5 in [DECISIONS.md](../DECISIONS.md)). Each problem was checked again by hand in a browser at 375, 800 and 1280 px.

| Problem found on 27 November | Now |
| --- | --- |
| Phone width (375 px) was broken: columns cut off, nothing stacked. | Fixed. The list is one card per document. The review page is one column under 1024 px. Nothing runs off the screen. |
| The value column was too narrow on a desktop. | Fixed. A quote box is 538 px wide at 1280 px, so "Invoice Number: INV-2025-0847" stays on one line and `median_household_income` fits in its chip. |
| The parsed text did not wrap. | Fixed. Long lines wrap. There is no sideways scrollbar. |
| The Original PDF tab was unreadable. | Better. The page now fills the panel's width and the viewer's thumbnail strip is hidden. "Open full size" opens the PDF in a new tab. |
| Everything was loud. | Fixed. A plain pending value has no badge; the "To check" heading says it. A badge now means something extra: a gap, or a value that changed in this version. The version switch and the document tabs are a soft tint. The one filled button on the page is Approve. |
| Rows jumped when selected or when the Correct form opened. | Fixed. The quote box stays where it is in both cases. |
| The tab labels wrapped at 800 px. | Fixed. Each label is one line. |

What this check does not cover:

- It ran against a small stand-in API on a laptop with no Docker. The stand-in runs this repo's own parse, check and carry-over code with the fake LLM. (The run of 28 November, below, covers the `web` image in Docker and the real LLM.)
- Under 1024 px the document sits below the values. Choosing a value there does not scroll to its line in the document. The quote inside the value's own card is still next to the value.
- The unit test count is now 109, not 112: helpers that the new screens no longer use were removed with their three tests.

### Test run, 28 November 2026

`main` at `53f8711`, after the screens were rebuilt. Windows 11 with Docker Desktop, the same machine as the 27 November run.

- **`node scripts/e2e.mjs --real --keep`: all 61 checks pass.** This is the first Docker build of the `web` image with Tailwind CSS and Motion.
- **Unit tests, lint and typecheck** (`pnpm turbo run lint typecheck test --force`, inside the built image): 20 of 20 tasks, 109 tests (core 55, api 27, worker 17, web 7, db 3). The web build warns that its one script file is 577 KB (183 KB gzipped).
- **Integration tests:** 15 pass (db 10, worker 5).
- **The fields against the brief.** `fixtures/expected-fields.json` and `fixtures/documents.json` have the same content as the brief's copies, and the four PDFs are byte for byte the same. The worker asks for every field in that file and stores exactly one row per field, so a field the model leaves out becomes a gap and cannot be dropped.
- **Real LLM (`claude-opus-5-5`) against the PDFs, read by hand:**

  | Document | Values |
  | --- | --- |
  | Invoice | `INV-2025-0847`, `2025-09-14`, `2025-10-14`, `MERIDIAN OFFICE SUPPLIES LLC`, `5230.29` |
  | Lease | `Dana Okafor`, `2350.00`, `3525.00`, `2025-03-01`, `24` |
  | Market report | `Q3 2025`, `Eastport-Harborview Submarket`, `4.2`, `1985`, `3.8`; `median_household_income` is a gap: "The document does not state a median household income." |

  All 16 match the PDFs. Every quote is in the parsed text at its stored offsets. The decoys (Subtotal, the landlord, last quarter's 4.9%, the two-bedroom rent) are skipped.
- **Invoice version 2 with the real LLM:** all five v1 values approved, then `invoice-001.v2.pdf` uploaded (202 in 110 ms). `due_date` (2025-11-13) and `total_amount` (6126.45) go back to pending, each with its v1 value and approval beside it. The other three are carried over. A review on a v1 value is refused with 409.
- **The screens by hand, in Docker, at 375, 800 and 1280 px:** every row of the step 3 table works. The A and C keys, an empty correction blocked, a correction saved beside the LLM's value with its note, confetti on the last value, the read-only v1 view, the gap with its reason, the PDF tab with "Open full size", and an upload through the dialog: a text file is refused inside the dialog, and a PDF uploaded as a lease extracts by itself with all five values right. No page scrolls sideways at any width, and the tab labels stay on one line at 800 px.

Small problems found, none of them blocking:

- **The headline count rolls up from 0.** When a page opens, the big number passes through smaller values before it lands, for example "3 values to check" beside "6 pending" on the market report. Timed in a visible tab, it settles in about 0.8 seconds, on a full page load and on a move inside the app. A first look had put it at three to four seconds, but those screenshots came from a browser pane that was off screen, where the animation pauses. It is well inside the brief's five seconds, so the screen is left as it is.
- **The upload dialog showed a green tick on any file,** a text file included, until the server refused it. After that refusal, the error stayed when a PDF was chosen, until Try again was pressed. **Fixed the same day:** the screen now checks a picked file with the API's own two rules (it starts with `%PDF`, it is at most 10 MB) before it shows the tick. A file that fails gets a red cross, the reason, and a disabled Upload button, and "Add new version" refuses it without uploading. Every new pick clears the last error. Checked in Docker with a text file, a text file named `.pdf`, and a real PDF. Four unit tests cover the check, so there are now 113 unit tests (web 11).
- **The version switch did not say which version is selected** to a screen reader. **Fixed the same day:** the selected button now has `aria-pressed="true"` and the others `"false"`. Checked in a browser against the stand-in API, not in Docker.

### Added after that run, 28 November 2026, evening

This was built on a laptop with no Docker and first checked there with unit tests (140: core 64, api 31, worker 22, web 20, db 3) and in a browser against the stand-in API, which runs this repo's own parse, check and carry-over code with the fake LLM.

- **The `other` upload type** (docs/spec.md section 7). Unit tests cover the open answer reader, the prompt, the worker's path and the fake model's open mode. The real model has not been asked an open question yet.
- **Values added by hand**, `POST /documents/:id/values`. Unit tests cover the route's statuses and the carry-over rule. The database function `addValue` has no integration test yet.
- **`scripts/e2e.mjs` step 13b**: six new checks for the two points above, so a full run now has 67. They passed in Docker later that evening; see the next section.
- **Screens:** documents on the left and the progress on the right with a rope between them; the selection follows the reviewer's own scroll on the review screen; a footer; a retry icon on "Try again"; a tick on a document only once all of its values are checked.
- **Fixes from a first-time-user walk-through:** a bad Money value now gets "This type needs a number, like 5230.29." instead of "The value cannot be empty"; a selected row stops clear of the header and footer; an old version is headed "Version N, read-only"; a value added by hand is labelled "Added by hand".
- **Fixes from a review against common UX rules:** keys no longer act behind the upload dialog; the version switch and the document tabs show keyboard focus; a failed save shows its error on its own row; a wheel inside the document text no longer scrolls the page; the "Extracted" badge and tick are neutral, because green means approved; the waiting text is readable; the key hints sit above the list; tabbing onto a row selects it; switching version no longer blanks the screen.

### Test run, 28 November 2026, evening

`main` at `997857b`, on the same Windows 11 machine with Docker Desktop.

- **`node scripts/e2e.mjs --real`: all 67 checks pass.** This is the first Docker run of step 13b: an upload of type `other` is extracted, a value added by hand answers 201 as `corrected` with the LLM's value left empty, the same name again is 409, a quote that is not in the document is 400, version 2 asks for the same two fields by name, and the hand-added value is carried over once the model agrees with it.
- **It also found a fault in the setup.** Postgres and Redis had been moved to host ports 54320 and 63790 that evening. After a reboot `docker compose up` failed with "ports are not available ... forbidden by its access permissions": Windows with Hyper-V or WSL reserves blocks of ports inside 49152 to 65535 and moves them at every boot. The defaults are now 15432 and 16379, below the range any desktop system hands out.

### Added later the same evening, after the design was questioned

These came after that run. All of them have since run in Docker with the real model; see [test-report.md](test-report.md). They were first checked with 144 unit tests (worker 26) and 12 database integration tests against a real local Postgres.

- **The last extracted version keeps taking reviews** while a newer upload is queued, extracting or failed. Before, one bad upload locked the whole document. Database integration test.
- **A database error during the save** stores "Could not save the result to the database. Press Retry." and logs the real words. Worker unit test.
- **Reading a PDF has a 20 second limit.** Worker unit test.
- **A stopping worker is given 75 seconds** to finish its job (`stop_grace_period`), so a restart during a real LLM call loses nothing. A Docker setting; not run.
- **A refused claim no longer rings the bell again**, which had made a waiting version spin. Worker unit test for the return value; the loop itself was found by reading the code.
- **Five uploads of a new version at the same instant** each get a number. Database integration test.

