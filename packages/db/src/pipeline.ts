import { createHash, randomInt, randomUUID } from "node:crypto";
import type { FieldType, PreviousValue, ResolvedValue } from "@verbatim/core";
import { prisma } from "./client.js";
import { Prisma } from "./generated/prisma/client.js";
import { NEWEST_REVIEW } from "./queries.js";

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

type Tx = Prisma.TransactionClient;

const ID_CHARS = "abcdefghijklmnopqrstuvwxyz0123456789";

function versionRow(upload: Upload) {
  return {
    fileName: upload.fileName,
    // Prisma's Bytes type wants a Uint8Array over a plain ArrayBuffer; a Buffer may sit on a
    // shared one, so copy. At 10 MB max the copy costs nothing worth noticing.
    fileBytes: new Uint8Array(upload.fileBytes),
    sha256: createHash("sha256").update(upload.fileBytes).digest("hex"),
    status: "queued" as const,
  };
}

/**
 * Inserts a document and its version 1 as `queued`, in one transaction.
 * The id is "doc-" plus 8 random lowercase letters and digits.
 */
export async function createDocument(
  input: { type: string; title: string } & Upload,
): Promise<{ documentId: string; versionId: string; version: number }> {
  // randomInt is a crypto source with no modulo bias. 36^8 ids: a clash is not worth a retry.
  const id = `doc-${Array.from({ length: 8 }, () => ID_CHARS[randomInt(36)]).join("")}`;
  // A nested create is one transaction: never a document without its first version.
  const document = await prisma.document.create({
    data: {
      id,
      type: input.type,
      title: input.title,
      versions: { create: { version: 1, ...versionRow(input) } },
    },
    select: { versions: { select: { id: true } } },
  });
  // biome-ignore lint/style/noNonNullAssertion: the create above inserted exactly one version.
  return { documentId: id, versionId: document.versions[0]!.id, version: 1 };
}

async function insertNextVersion(documentId: string, upload: Upload) {
  const top = await prisma.documentVersion.aggregate({
    where: { documentId },
    _max: { version: true },
  });
  const version = (top._max.version ?? 0) + 1;
  const row = await prisma.documentVersion.create({
    data: { documentId, version, ...versionRow(upload) },
    select: { id: true },
  });
  return { versionId: row.id, version };
}

/**
 * Inserts the next version (highest + 1) as `queued`. Null when the document does not exist.
 * Uploads at once must not get the same number: on the unique-key conflict, read the new
 * highest and try again, a few times.
 */
export async function createVersion(
  documentId: string,
  upload: Upload,
): Promise<{ versionId: string; version: number } | null> {
  const exists = await prisma.document.count({ where: { id: documentId } });
  if (exists === 0) return null;
  // P2002 is the unique (document_id, version) key: another upload took this number first.
  // Each new try reads the new highest. Five tries cover five uploads in the same instant;
  // a sixth gets the error, which is honest for a document that is being hammered.
  for (let tries = 1; ; tries++) {
    try {
      return await insertNextVersion(documentId, upload);
    } catch (error) {
      const taken =
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === "P2002";
      if (!taken || tries === 5) throw error;
    }
  }
}

/**
 * The atomic claim: queued -> extracting, attempts + 1, lease set, error cleared. One UPDATE.
 * Null when the version is not `queued`, or an earlier version of the same document is still
 * `queued` or `extracting` (that is what makes versions extract in order).
 */
export async function claimVersion(
  versionId: string,
  leaseSeconds = 90,
): Promise<Claim | null> {
  // One UPDATE takes the row lock, so of two workers only one sees status = 'queued' and wins;
  // the other gets zero rows. NOT EXISTS holds version n until every earlier version has ended.
  // The join to documents only brings back the type, so the worker needs no second query.
  const rows = await prisma.$queryRaw<
    {
      document_id: string;
      type: string;
      version: number;
      attempts: number;
      file_bytes: Uint8Array;
    }[]
  >`
    UPDATE document_versions v
    SET status = 'extracting', attempts = v.attempts + 1,
        lease_expires_at = now() + make_interval(secs => ${leaseSeconds}), error = NULL
    FROM documents d
    WHERE v.id = ${versionId}::uuid AND v.status = 'queued' AND d.id = v.document_id
      AND NOT EXISTS (
        SELECT 1 FROM document_versions o
        WHERE o.document_id = v.document_id AND o.version < v.version
          AND o.status IN ('queued', 'extracting'))
    RETURNING v.document_id, d.type, v.version, v.attempts, v.file_bytes`;
  const row = rows[0];
  if (!row) return null;
  return {
    versionId,
    documentId: row.document_id,
    documentType: row.type,
    version: row.version,
    attempt: row.attempts,
    fileBytes: Buffer.from(row.file_bytes),
  };
}

/**
 * Values of the newest earlier version with status `extracted`, each with its newest review.
 * Null when no earlier version was ever extracted.
 */
export async function loadPreviousValues(
  documentId: string,
  beforeVersion: number,
): Promise<PreviousValue[] | null> {
  // Skips failed versions: version 3 compares with version 1 when version 2 failed (A5).
  const previous = await prisma.documentVersion.findFirst({
    where: { documentId, version: { lt: beforeVersion }, status: "extracted" },
    orderBy: { version: "desc" },
    select: { values: { include: { reviews: NEWEST_REVIEW } } },
  });
  if (!previous) return null;
  return previous.values.map((v) => {
    const review = v.reviews[0];
    return {
      id: v.id,
      field: v.field,
      // Always one of the five types: the worker and addValue() are the only writers.
      fieldType: v.fieldType as FieldType,
      value: v.value,
      evidence: v.evidence,
      review: review
        ? {
            id: review.id,
            action: review.action,
            correctedValue: review.correctedValue,
            note: review.note,
          }
        : null,
    };
  });
}

/**
 * The fenced status change shared by finish and fail. `attempts = claim.attempt` shuts out a
 * slow old worker whose lease ran out and whose version was claimed again. The UPDATE runs
 * first in the transaction, so it also holds the row lock until commit: nobody else can move
 * this version while we write its values. Zero rows means another run took over.
 */
async function fence(
  tx: Tx,
  claim: Claim,
  status: "extracted" | "failed",
  error: string | null,
  parsedText: string | null,
): Promise<boolean> {
  // COALESCE keeps text saved by an earlier try when this try never got as far as parsing.
  const changed = await tx.$executeRaw`
    UPDATE document_versions
    SET status = ${status}::version_status, error = ${error},
        parsed_text = COALESCE(${parsedText}, parsed_text),
        lease_expires_at = NULL,
        extracted_at = CASE WHEN ${status} = 'extracted' THEN now() ELSE NULL END
    WHERE id = ${claim.versionId}::uuid AND status = 'extracting' AND attempts = ${claim.attempt}`;
  return changed === 1;
}

/**
 * The attempt log row. Its number is the next free one for the version, not claim.attempt:
 * Retry resets `attempts` to 0, so the counter repeats and unique (version_id, attempt) would
 * reject the second try's row. No race: the fence above holds the version row lock.
 */
async function logAttempt(
  tx: Tx,
  claim: Claim,
  attempt: AttemptLog,
  error: string | null,
) {
  const top = await tx.extractionAttempt.aggregate({
    where: { versionId: claim.versionId },
    _max: { attempt: true },
  });
  await tx.extractionAttempt.create({
    data: {
      versionId: claim.versionId,
      attempt: (top._max.attempt ?? 0) + 1,
      model: attempt.model,
      prompt: attempt.prompt,
      rawResponse: attempt.rawResponse,
      error,
      finishedAt: new Date(),
    },
  });
}

/**
 * One transaction: insert the values, insert a review for every value with a carriedReview
 * (same action, corrected value and note, carried_from_review_id set), insert the attempt row,
 * store parsed_text, and move the version to `extracted` -- but only
 * `WHERE status = 'extracting' AND attempts = claim.attempt`. If that update touches no row,
 * roll everything back and return false: another run took over.
 */
export function finishVersion(
  claim: Claim,
  result: { parsedText: string; values: ResolvedValue[]; attempt: AttemptLog },
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    // Fence first: when it fails nothing has been written, so there is nothing to undo.
    if (!(await fence(tx, claim, "extracted", null, result.parsedText)))
      return false;

    // Ids made here so the carried reviews can point at their values in one createMany each.
    const values = result.values.map((v) => ({ ...v, id: randomUUID() }));
    await tx.extractedValue.createMany({
      data: values.map((v) => ({
        id: v.id,
        versionId: claim.versionId,
        field: v.field,
        fieldType: v.fieldType,
        value: v.value,
        evidence: v.evidence,
        evidenceStart: v.evidenceStart,
        evidenceEnd: v.evidenceEnd,
        gapReason: v.gapReason,
        change: v.change,
        previousValueId: v.previousValueId,
      })),
    });
    await tx.review.createMany({
      data: values.flatMap((v) =>
        v.carriedReview
          ? [
              {
                valueId: v.id,
                action: v.carriedReview.action,
                correctedValue: v.carriedReview.correctedValue,
                note: v.carriedReview.note,
                carriedFromReviewId: v.carriedReview.id,
              },
            ]
          : [],
      ),
    });
    await logAttempt(tx, claim, result.attempt, null);
    return true;
  });
}

/**
 * Same fence as finishVersion, to `failed` with a plain-words error. Stores parsed_text when
 * the PDF was parsed, and the attempt row when the LLM was called. False when fenced out.
 */
export function failVersion(
  claim: Claim,
  failure: {
    error: string;
    parsedText?: string | null;
    attempt?: AttemptLog;
  },
): Promise<boolean> {
  return prisma.$transaction(async (tx) => {
    if (
      !(await fence(
        tx,
        claim,
        "failed",
        failure.error,
        failure.parsedText ?? null,
      ))
    )
      return false;
    if (failure.attempt)
      await logAttempt(tx, claim, failure.attempt, failure.error);
    return true;
  });
}

/**
 * Retry by a person: the document's current version, if `failed`, goes back to `queued`
 * with attempts 0 and the error cleared.
 */
export async function retryVersion(
  documentId: string,
): Promise<{ versionId: string } | "not_found" | "not_failed"> {
  const current = await prisma.documentVersion.findFirst({
    where: { documentId },
    orderBy: { version: "desc" },
    select: { id: true, status: true },
  });
  if (!current) return "not_found";
  // The status in WHERE makes two clicks at once safe: the second one changes nothing.
  const { count } = await prisma.documentVersion.updateMany({
    where: { id: current.id, status: "failed" },
    data: { status: "queued", attempts: 0, error: null, leaseExpiresAt: null },
  });
  return count === 1 ? { versionId: current.id } : "not_failed";
}

/**
 * The sweeper's Postgres half. First, every `extracting` version whose lease ran out goes back
 * to `queued`, or to `failed` with "Worker stopped 3 times while extracting" when attempts >= 3.
 * Then returns the id of every `queued` version, oldest first, for the caller to ring in Redis.
 */
export async function sweep(): Promise<{
  requeued: number;
  failed: number;
  queuedVersionIds: string[];
}> {
  // One UPDATE for both outcomes. Each row is locked and rechecked, so two sweepers at once
  // move a version once, and a worker that finished in the meantime is left alone.
  const expired = await prisma.$queryRaw<{ status: string }[]>`
    UPDATE document_versions
    SET status = CASE WHEN attempts >= 3 THEN 'failed'::version_status
                      ELSE 'queued'::version_status END,
        error = CASE WHEN attempts >= 3 THEN 'Worker stopped 3 times while extracting'
                     ELSE NULL END,
        lease_expires_at = NULL
    WHERE status = 'extracting' AND lease_expires_at < now()
    RETURNING status::text`;
  const queued = await prisma.documentVersion.findMany({
    where: { status: "queued" },
    orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    select: { id: true },
  });
  const failed = expired.filter((r) => r.status === "failed").length;
  return {
    requeued: expired.length - failed,
    failed,
    queuedVersionIds: queued.map((q) => q.id),
  };
}
