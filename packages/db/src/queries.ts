import { readFileSync } from "node:fs";
import path from "node:path";
import {
  countProgress,
  type DocumentDetail,
  type ExpectedField,
  effectiveValue,
  type FieldType,
  type Progress,
  type ReviewDto,
  type ReviewRequest,
  reviewState,
  type ValueDto,
} from "@verbatim/core";
import { prisma } from "./client.js";
import { FIXTURES_DIR } from "./manifest.js";

// Everything the API reads, and the one write a reviewer makes. Shapes are in @verbatim/core.

/**
 * "The newest review counts": latest created_at, then id so two reviews in the same
 * microsecond still give one stable answer. Reviews are never updated or deleted.
 * Served by the (value_id, created_at) index.
 */
export const NEWEST_REVIEW = {
  orderBy: [{ createdAt: "desc" as const }, { id: "desc" as const }],
  take: 1,
};

/** Progress from each value's newest review (an empty list is all zeros). */
export function progressOf(
  values: {
    reviews: {
      action: "approve" | "correct";
      carriedFromReviewId: string | null;
    }[];
  }[],
): Progress {
  return countProgress(values.map((v) => reviewState(v.reviews[0] ?? null)));
}

type ReviewRow = {
  id: string;
  action: "approve" | "correct";
  correctedValue: string | null;
  note: string | null;
  carriedFromReviewId: string | null;
  createdAt: Date;
};

function toReviewDto(review: ReviewRow | undefined): ReviewDto | null {
  if (!review) return null;
  return {
    id: review.id,
    action: review.action,
    corrected_value: review.correctedValue,
    note: review.note,
    carried_from_review_id: review.carriedFromReviewId,
    created_at: review.createdAt.toISOString(),
  };
}

// One include for a value as the API shows it, so getDocument and addReview read the same shape.
const VALUE_INCLUDE = {
  reviews: NEWEST_REVIEW,
  previousValue: {
    include: { reviews: NEWEST_REVIEW, version: { select: { version: true } } },
  },
};

type ValueRow = {
  id: string;
  field: string;
  fieldType: string;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
  change: "new" | "unchanged" | "changed";
  reviews: ReviewRow[];
  previousValue:
    | (Pick<ValueRow, "value" | "evidence" | "gapReason"> & {
        reviews: ReviewRow[];
        version: { version: number };
      })
    | null;
};

function toValueDto(row: ValueRow): ValueDto {
  const review = row.reviews[0] ?? null;
  const previous = row.previousValue;
  return {
    id: row.id,
    field: row.field,
    // Written by the worker from expected-fields.json, so it is always one of the five types.
    field_type: row.fieldType as FieldType,
    value: row.value,
    effective_value: effectiveValue(row.value, review),
    evidence: row.evidence,
    evidence_start: row.evidenceStart,
    evidence_end: row.evidenceEnd,
    gap_reason: row.gapReason,
    change: row.change,
    state: reviewState(review),
    review: toReviewDto(row.reviews[0]),
    previous: previous && {
      version: previous.version.version,
      value: previous.value,
      evidence: previous.evidence,
      gap_reason: previous.gapReason,
      review: toReviewDto(previous.reviews[0]),
    },
  };
}

/**
 * One version of a document with its values, reviews and progress. Without `version`, the
 * current (highest) one. Null when the document or that version does not exist.
 * Values come in the order of expected-fields.json for the document's type. A value with a
 * previous_value_id carries `previous`: that value's version, value, evidence and newest review.
 */
export async function getDocument(
  documentId: string,
  version?: number,
): Promise<DocumentDetail | null> {
  const document = await prisma.document.findUnique({
    where: { id: documentId },
    include: {
      versions: {
        orderBy: { version: "asc" },
        select: { version: true, status: true, createdAt: true },
      },
    },
  });
  const current = document?.versions.at(-1);
  if (!document || !current) return null;

  const row = await prisma.documentVersion.findUnique({
    where: {
      documentId_version: { documentId, version: version ?? current.version },
    },
    // Named columns only: file_bytes is served by its own route, never with the detail.
    select: {
      version: true,
      status: true,
      error: true,
      fileName: true,
      parsedText: true,
      values: { include: VALUE_INCLUDE },
    },
  });
  if (!row) return null;

  // Unknown fields (none today) sort last instead of disappearing.
  const order = (readExpectedFields()[document.type] ?? []).map((f) => f.field);
  const rank = (field: string) => {
    const i = order.indexOf(field);
    return i === -1 ? order.length : i;
  };
  const values = [...row.values].sort(
    (a, b) => rank(a.field) - rank(b.field) || a.field.localeCompare(b.field),
  );

  return {
    id: document.id,
    type: document.type,
    title: document.title,
    version: row.version,
    status: row.status,
    error: row.error,
    progress: progressOf(values),
    current_version: current.version,
    versions: document.versions.map((v) => ({
      version: v.version,
      status: v.status,
      created_at: v.createdAt.toISOString(),
    })),
    file_name: row.fileName,
    parsed_text: row.parsedText,
    values: values.map(toValueDto),
  };
}

/** Progress of the document's current version. Null when the document does not exist. */
export async function getProgress(
  documentId: string,
): Promise<Progress | null> {
  const current = await prisma.documentVersion.findFirst({
    where: { documentId },
    orderBy: { version: "desc" },
    select: {
      values: {
        select: {
          reviews: {
            ...NEWEST_REVIEW,
            select: { action: true, carriedFromReviewId: true },
          },
        },
      },
    },
  });
  return current ? progressOf(current.values) : null;
}

/** The original PDF of one version. */
export async function getVersionFile(
  documentId: string,
  version: number,
): Promise<{ fileName: string; fileBytes: Buffer } | null> {
  const row = await prisma.documentVersion.findUnique({
    where: { documentId_version: { documentId, version } },
    select: { fileName: true, fileBytes: true },
  });
  // Prisma hands bytea back as a Uint8Array; callers expect a Buffer.
  return (
    row && { fileName: row.fileName, fileBytes: Buffer.from(row.fileBytes) }
  );
}

// The id comes from a URL. Postgres throws on a malformed uuid, and that should read as "no such value".
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Appends a review and returns the value as it now reads. Reviews are append-only: the newest wins.
 * "not_found" when the value does not exist; "not_current" when it belongs to a version that is
 * not its document's current one (older versions are read-only history).
 */
export async function addReview(
  valueId: string,
  request: ReviewRequest,
): Promise<ValueDto | "not_found" | "not_current"> {
  if (!UUID.test(valueId)) return "not_found";
  const value = await prisma.extractedValue.findUnique({
    where: { id: valueId },
    select: { version: { select: { documentId: true, version: true } } },
  });
  if (!value) return "not_found";

  const newest = await prisma.documentVersion.findFirst({
    where: { documentId: value.version.documentId },
    orderBy: { version: "desc" },
    select: { version: true },
  });
  // ponytail: check-then-insert; a version uploaded in between lets one review land on the
  // old version. Harmless: that version is not yet extracted, so carry-over still sees it.
  if (newest?.version !== value.version.version) return "not_current";

  await prisma.review.create({
    data: {
      valueId,
      action: request.action,
      correctedValue: request.action === "correct" ? request.value : null,
      note: request.action === "correct" ? (request.note ?? null) : null,
    },
  });
  const row = await prisma.extractedValue.findUniqueOrThrow({
    where: { id: valueId },
    include: VALUE_INCLUDE,
  });
  return toValueDto(row);
}

/** fixtures/expected-fields.json: document type -> its fields. The keys are the valid upload types. */
export function readExpectedFields(): Record<string, ExpectedField[]> {
  return JSON.parse(
    readFileSync(path.join(FIXTURES_DIR, "expected-fields.json"), "utf8"),
  );
}
