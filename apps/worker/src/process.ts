import type { carryOver, checkExtraction, ExpectedField } from "@verbatim/core";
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
};

export const NO_TEXT = "No text found in this PDF";
export const NO_KEY =
  "No API key set. Add ANTHROPIC_API_KEY to .env and press Retry.";

/** unpdf on the stored bytes, all pages joined into one string (DECISIONS.md C7). */
export async function parsePdf(bytes: Buffer): Promise<string> {
  // pdf.js refuses a Node Buffer and may detach what it is given, so hand it a plain copy.
  const { text } = await extractText(new Uint8Array(bytes), {
    mergePages: true,
  });
  return text;
}

const SYSTEM = `You extract fields from a business document for a person to review.
Rules:
- Return every listed field exactly once, using the field name as given.
- "evidence" is copied character for character from the document: the shortest passage that proves the value. Never reword, fix or reformat it.
- If the document does not state the value, set "value" to null, "evidence" to null, and give a one-sentence "reason". Never guess or work a value out from other numbers.
- When a value is given, "reason" is null.
- Value formats by type:
  - date: YYYY-MM-DD
  - money, percent, number: plain digits with an optional dot, no symbols, units or commas (5230.29, 4.2, 24)
  - string: as written in the document`;

/** One call per document: the rules in the system text, the fields and the text in the user message. */
export function buildPrompt(fields: ExpectedField[], documentText: string) {
  const list = fields.map((f) => `- ${f.field} (${f.type})`).join("\n");
  const user = `Fields to extract:\n${list}\n\nDocument text:\n<document>\n${documentText}\n</document>`;
  return { system: SYSTEM, user };
}

/**
 * One extraction try for one version. Never throws for a known outcome: every error after
 * the claim lands in Postgres as `failed` with a reason. docs/spec.md sections 5 and 7.
 */
export async function processVersion(
  versionId: string,
  deps: Deps,
): Promise<void> {
  const claim = await deps.claimVersion(versionId, deps.leaseSeconds);
  // Not queued, or an earlier version is still in flight: someone else's job. Drop it.
  if (!claim) return;

  let parsedText: string | null = null;
  let attempt: AttemptLog | undefined;
  try {
    const text = await deps.parsePdf(claim.fileBytes);
    if (!text.trim()) return await fail(deps, claim, { error: NO_TEXT });
    parsedText = text;

    const llm = deps.getLlm();
    if (!llm) return await fail(deps, claim, { error: NO_KEY, parsedText });

    const fields = deps.readExpectedFields()[claim.documentType];
    if (!fields) {
      return await fail(deps, claim, {
        error: `Unknown document type "${claim.documentType}".`,
        parsedText,
      });
    }

    const prompt = buildPrompt(fields, text);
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
    });
    attempt.rawResponse = answer.rawResponse;
    if (!answer.ok) {
      return await fail(deps, claim, {
        error: answer.error,
        parsedText,
        attempt,
      });
    }

    const checked = deps.checkExtraction(fields, answer.output, text);
    const previous = await deps.loadPreviousValues(
      claim.documentId,
      claim.version,
    );
    const values = deps.carryOver(previous, checked, text);
    const finished = await deps.finishVersion(claim, {
      parsedText: text,
      values,
      attempt,
    });
    if (!finished) logFencedOut(claim);
  } catch (error) {
    await fail(deps, claim, {
      error: error instanceof Error ? error.message : String(error),
      parsedText,
      attempt,
    });
  }
}

async function fail(
  deps: Deps,
  claim: Claim,
  failure: Parameters<Deps["failVersion"]>[1],
): Promise<void> {
  if (!(await deps.failVersion(claim, failure))) logFencedOut(claim);
}

// A false from finish or fail means our lease ran out and a newer try owns the row.
// Not an error: the fence did its job.
function logFencedOut(claim: Claim) {
  console.warn(
    `worker: version ${claim.versionId} attempt ${claim.attempt} was taken over; nothing written`,
  );
}
