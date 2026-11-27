import type { PreviousValue, ResolvedValue } from "@verbatim/core";

// The extraction pipeline's writes. Postgres is the truth for job state (DECISIONS.md A1-A5);
// every function here is safe to call twice. SQL is in docs/spec.md section 5.

export type Upload = { fileName: string; fileBytes: Buffer };

/** What a worker holds after a successful claim. `attempt` is the fence for finish and fail. */
export type Claim = {
  versionId: string;
  documentId: string;
  documentType: string;
  version: number;
  attempt: number;
  fileBytes: Buffer;
};

/** One try's record for extraction_attempts. rawResponse is null when the call never returned. */
export type AttemptLog = {
  model: string;
  prompt: string;
  rawResponse: string | null;
};

/**
 * Inserts a document and its version 1 as `queued`, in one transaction.
 * The id is "doc-" plus 8 random lowercase letters and digits.
 */
export function createDocument(
  _input: { type: string; title: string } & Upload,
): Promise<{ documentId: string; versionId: string; version: number }> {
  throw new Error("not implemented");
}

/**
 * Inserts the next version (highest + 1) as `queued`. Null when the document does not exist.
 * Two uploads at once must not get the same number: retry once on the unique-key conflict.
 */
export function createVersion(
  _documentId: string,
  _upload: Upload,
): Promise<{ versionId: string; version: number } | null> {
  throw new Error("not implemented");
}

/**
 * The atomic claim: queued -> extracting, attempts + 1, lease set, error cleared. One UPDATE.
 * Null when the version is not `queued`, or an earlier version of the same document is still
 * `queued` or `extracting` (that is what makes versions extract in order).
 */
export function claimVersion(
  _versionId: string,
  _leaseSeconds = 90,
): Promise<Claim | null> {
  throw new Error("not implemented");
}

/**
 * Values of the newest earlier version with status `extracted`, each with its newest review.
 * Null when no earlier version was ever extracted.
 */
export function loadPreviousValues(
  _documentId: string,
  _beforeVersion: number,
): Promise<PreviousValue[] | null> {
  throw new Error("not implemented");
}

/**
 * One transaction: insert the values, insert a review for every value with a carriedReview
 * (same action, corrected value and note, carried_from_review_id set), insert the attempt row,
 * store parsed_text, and move the version to `extracted` -- but only
 * `WHERE status = 'extracting' AND attempts = claim.attempt`. If that update touches no row,
 * roll everything back and return false: another run took over.
 */
export function finishVersion(
  _claim: Claim,
  _result: { parsedText: string; values: ResolvedValue[]; attempt: AttemptLog },
): Promise<boolean> {
  throw new Error("not implemented");
}

/**
 * Same fence as finishVersion, to `failed` with a plain-words error. Stores parsed_text when
 * the PDF was parsed, and the attempt row when the LLM was called. False when fenced out.
 */
export function failVersion(
  _claim: Claim,
  _failure: {
    error: string;
    parsedText?: string | null;
    attempt?: AttemptLog;
  },
): Promise<boolean> {
  throw new Error("not implemented");
}

/**
 * Retry by a person: the document's current version, if `failed`, goes back to `queued`
 * with attempts 0 and the error cleared.
 */
export function retryVersion(
  _documentId: string,
): Promise<{ versionId: string } | "not_found" | "not_failed"> {
  throw new Error("not implemented");
}

/**
 * The sweeper's Postgres half. First, every `extracting` version whose lease ran out goes back
 * to `queued`, or to `failed` with "Worker stopped 3 times while extracting" when attempts >= 3.
 * Then returns the id of every `queued` version, oldest first, for the caller to ring in Redis.
 */
export function sweep(): Promise<{
  requeued: number;
  failed: number;
  queuedVersionIds: string[];
}> {
  throw new Error("not implemented");
}
