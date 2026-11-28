import {
  type carryOver,
  type checkExtraction,
  type ExpectedField,
  OTHER_TYPE,
  readOpenAnswer,
} from "@verbatim/core";
import type {
  AttemptLog,
  Claim,
  claimVersion,
  failVersion,
  finishVersion,
  loadPreviousValues,
} from "@verbatim/db";
import { extractText } from "unpdf";
import type { LlmClient } from "./llm.js";

/** Everything processVersion touches, passed in so the unit tests can hand it fakes. */
export type Deps = {
  claimVersion: typeof claimVersion;
  loadPreviousValues: typeof loadPreviousValues;
  finishVersion: typeof finishVersion;
  failVersion: typeof failVersion;
  readExpectedFields: () => Record<string, ExpectedField[]>;
  checkExtraction: typeof checkExtraction;
  carryOver: typeof carryOver;
  parsePdf: (bytes: Buffer) => Promise<string>;
  /** Null means real mode with no API key. */
  getLlm: () => LlmClient | null;
  leaseSeconds: number;
  /** How long reading one PDF may take. Left out, it is PARSE_LIMIT_MS; tests shorten it. */
  parseLimitMs?: number;
};

// 20 seconds to read the PDF plus 60 for the LLM is 80, inside the 90 second lease.
const PARSE_LIMIT_MS = 20_000;
export const PARSE_TOO_SLOW =
  "Reading this PDF took too long, so it was stopped. Try a smaller or simpler file.";
// Shown to the reviewer instead of the database's own words, which go to the worker's log.
export const STORE_FAILED =
  "Could not save the result to the database. Press Retry.";

/** Marks an error that came from Postgres, not from the document or the LLM. */
class StoreError extends Error {}
const words = (error: unknown) =>
  error instanceof Error ? error.message : String(error);
const stored = <T>(call: Promise<T>): Promise<T> =>
  call.catch((error) => {
    throw new StoreError(words(error));
  });

/**
 * Rejects with `message` when `work` takes longer than `ms`. The slow work is not stopped,
 * only no longer waited for, so the worker can move on to the next document.
 * ponytail: this catches a parse that stalls between steps. A parser stuck in a tight loop
 * never lets the timer run; bounding that needs the parse in its own thread.
 */
function within<T>(ms: number, work: Promise<T>, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(message)), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export const NO_TEXT = "No text found in this PDF";
// The worker reads the key from its own environment, so a new key in .env needs the
// container made again before Retry can work. The message has to say so.
export const NO_KEY =
  "No API key set. Add ANTHROPIC_API_KEY to .env, run `docker compose up -d worker`, then press Retry.";

/** unpdf on the stored bytes, all pages joined into one string (DECISIONS.md C7). */
export async function parsePdf(bytes: Buffer): Promise<string> {
  // pdf.js refuses a Node Buffer and may detach what it is given, so hand it a plain copy.
  const { text } = await extractText(new Uint8Array(bytes), {
    mergePages: true,
  });
  return text;
}

// The rules both prompts share: how to quote, what to do when a value is not there, how to write it.
const ANSWER_RULES = `- "evidence" is copied character for character from the document: the shortest passage that proves the value. Never reword, fix or reformat it.
- If the document does not state the value, set "value" to null, "evidence" to null, and give a one-sentence "reason". Never guess or work a value out from other numbers.
- When a value is given, "reason" is null.
- Value formats by type:
  - date: YYYY-MM-DD
  - money, percent, number: plain digits with an optional dot, no symbols, units or commas (5230.29, 4.2, 24)
  - string: as written in the document`;

const SYSTEM = `You extract fields from a business document for a person to review.
Rules:
- Return every listed field exactly once, using the field name as given.
${ANSWER_RULES}`;

// For the "other" type there is no field list, so the prompt has to say what a key value is,
// what to leave out, how many to return and how to name them. Without that the model returns
// either three obvious fields or every number on the page.
const OPEN_SYSTEM = `You read a business document and pull out its key values for a person to review.
This document has no fixed field list, so you choose the fields.

A key value is a fact a reader would act on or would want to check. Look for:
- Who: each party and its role (issuer, recipient, vendor, customer, landlord, tenant, employer, employee, insurer, insured, lender, borrower).
- Identifiers: the document's own number and any reference it relies on (invoice, order, policy, account, contract, case or tax numbers).
- Dates: issued, effective, start, end, due, renewal, expiry, signature. One field per date.
- Money: totals, balances, deposits, fees, rent, salary, premiums, limits. One field per amount.
- Rates and quantities: percentages, interest or tax rates, counts, durations, areas.
- Terms stated as a short fact: payment terms, notice period, renewal or termination condition, governing law.

Leave out:
- Rows of a table. Keep the table's totals, not each line item.
- Boilerplate, page furniture, and addresses, phone numbers or emails, unless the document is about them.
- Anything you would have to work out, add up or infer. Only facts the document states.

Rules:
- Return the 3 to 15 most important key values, the most important first. A short document may have fewer.
- "field" is a short snake_case name that says what the value is: invoice_number, policy_start, monthly_premium. One fact per field, and no name twice.
- If fields are listed below, a person already reviewed them on an earlier version. Use exactly those names for those facts and return every one of them, then add any other key values.
- Never add a field just to say it is missing. Only a listed field may come back with a null value.
- "type" is one of: string, date, money, percent, number.
${ANSWER_RULES}`;

/**
 * One call per document: the rules in the system text, the fields and the text in the user message.
 * `open` is the "other" type: the model picks the fields, and `fields` only lists the ones to keep.
 */
export function buildPrompt(
  fields: ExpectedField[],
  documentText: string,
  open = false,
) {
  const list = fields.map((f) => `- ${f.field} (${f.type})`).join("\n");
  const asked = !open
    ? `Fields to extract:\n${list}`
    : fields.length > 0
      ? `Fields to keep, with these exact names:\n${list}`
      : "No fields are listed. Choose the key values yourself.";
  const user = `${asked}\n\nDocument text:\n<document>\n${documentText}\n</document>`;
  return { system: open ? OPEN_SYSTEM : SYSTEM, user };
}

export const BAD_SHAPE = "The model's answer did not match the expected shape.";

/**
 * One extraction try for one version. Never throws for a known outcome: every error after
 * the claim lands in Postgres as `failed` with a reason. docs/spec.md sections 5 and 7.
 *
 * Returns whether this call claimed the version. False means the job was only a hint that
 * did not apply: the version is not `queued`, or an earlier version is still in flight.
 * The caller uses it to decide whether to ring again (see worker.ts).
 */
export async function processVersion(
  versionId: string,
  deps: Deps,
): Promise<boolean> {
  const claim = await deps.claimVersion(versionId, deps.leaseSeconds);
  // Not queued, or an earlier version is still in flight: someone else's job. Drop it.
  if (!claim) return false;
  await extract(claim, deps);
  return true;
}

/** Everything after a successful claim: parse, ask, check, carry over, save. */
async function extract(claim: Claim, deps: Deps): Promise<void> {
  let parsedText: string | null = null;
  let attempt: AttemptLog | undefined;
  try {
    const text = await within(
      deps.parseLimitMs ?? PARSE_LIMIT_MS,
      deps.parsePdf(claim.fileBytes),
      PARSE_TOO_SLOW,
    );
    if (!text.trim()) return await fail(deps, claim, { error: NO_TEXT });
    parsedText = text;

    const llm = deps.getLlm();
    if (!llm) return await fail(deps, claim, { error: NO_KEY, parsedText });

    const open = claim.documentType === OTHER_TYPE;
    const listed = open ? [] : deps.readExpectedFields()[claim.documentType];
    if (!listed) {
      return await fail(deps, claim, {
        error: `Unknown document type "${claim.documentType}".`,
        parsedText,
      });
    }
    // Read before the LLM call, because the previous version's fields shape the question.
    const previous = await stored(
      deps.loadPreviousValues(claim.documentId, claim.version),
    );
    // Fields the last version had that the list does not: every field of an "other" document,
    // and any value a reviewer added by hand. They are asked for again, by the same name, so
    // their reviews can carry over like any other.
    const kept = (previous ?? [])
      .filter((p) => !listed.some((f) => f.field === p.field))
      .map((p) => ({ field: p.field, type: p.fieldType ?? "string" }));
    const fields = [...listed, ...kept];

    const prompt = buildPrompt(fields, text, open);
    // Written before the call, so a call that throws still leaves the prompt in the log.
    attempt = {
      model: llm.model,
      prompt: `${prompt.system}\n\n${prompt.user}`,
      rawResponse: null,
    };
    const answer = await llm.extract({
      ...prompt,
      documentText: text,
      fields,
      open,
    });
    attempt.rawResponse = answer.rawResponse;
    if (!answer.ok) {
      return await fail(deps, claim, {
        error: answer.error,
        parsedText,
        attempt,
      });
    }

    // For "other", the model's own fields join the list here. From this line on both kinds
    // of document take the same path: the same checks, the same carry-over, the same save.
    const read = open
      ? readOpenAnswer(answer.output, fields)
      : { expected: fields, output: answer.output };
    if (!read) {
      return await fail(deps, claim, { error: BAD_SHAPE, parsedText, attempt });
    }
    const checked = deps.checkExtraction(read.expected, read.output, text);
    // Read again, just before the save. The previous version stays reviewable until this one
    // is extracted, so a reviewer may have approved values while the LLM was working, and
    // those reviews must be carried too.
    const latest = await stored(
      deps.loadPreviousValues(claim.documentId, claim.version),
    );
    const values = deps.carryOver(latest, checked, text);
    const finished = await stored(
      deps.finishVersion(claim, { parsedText: text, values, attempt }),
    );
    if (!finished) logFencedOut(claim);
  } catch (error) {
    // A database error is not the document's fault and its wording is not for a reviewer:
    // log the real words, store a plain reason.
    const fromStore = error instanceof StoreError;
    if (fromStore) {
      console.error(
        `worker: version ${claim.versionId}: database error: ${error.message}`,
      );
    }
    try {
      await fail(deps, claim, {
        error: fromStore ? STORE_FAILED : words(error),
        parsedText,
        attempt,
      });
    } catch (again) {
      // Postgres is still down, so not even the failure can be written. The row keeps its
      // lease; when it runs out the sweeper puts the version back to queued and it is tried
      // again. Nothing is lost and nothing is stuck.
      console.error(
        `worker: version ${claim.versionId}: could not record the failure, left for the sweeper: ${words(again)}`,
      );
    }
  }
}

async function fail(
  deps: Deps,
  claim: Claim,
  failure: Parameters<Deps["failVersion"]>[1],
): Promise<void> {
  if (!(await stored(deps.failVersion(claim, failure)))) logFencedOut(claim);
}

// A false from finish or fail means our lease ran out and a newer try owns the row.
// Not an error: the fence did its job.
function logFencedOut(claim: Claim) {
  console.warn(
    `worker: version ${claim.versionId} attempt ${claim.attempt} was taken over; nothing written`,
  );
}
