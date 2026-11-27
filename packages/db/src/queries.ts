import type {
  DocumentDetail,
  ExpectedField,
  Progress,
  ReviewRequest,
  ValueDto,
} from "@verbatim/core";

// Everything the API reads, and the one write a reviewer makes. Shapes are in @verbatim/core.

/**
 * One version of a document with its values, reviews and progress. Without `version`, the
 * current (highest) one. Null when the document or that version does not exist.
 * Values come in the order of expected-fields.json for the document's type. A value with a
 * previous_value_id carries `previous`: that value's version, value, evidence and newest review.
 */
export function getDocument(
  _documentId: string,
  _version?: number,
): Promise<DocumentDetail | null> {
  throw new Error("not implemented");
}

/** Progress of the document's current version. Null when the document does not exist. */
export function getProgress(_documentId: string): Promise<Progress | null> {
  throw new Error("not implemented");
}

/** The original PDF of one version. */
export function getVersionFile(
  _documentId: string,
  _version: number,
): Promise<{ fileName: string; fileBytes: Buffer } | null> {
  throw new Error("not implemented");
}

/**
 * Appends a review and returns the value as it now reads. Reviews are append-only: the newest wins.
 * "not_found" when the value does not exist; "not_current" when it belongs to a version that is
 * not its document's current one (older versions are read-only history).
 */
export function addReview(
  _valueId: string,
  _request: ReviewRequest,
): Promise<ValueDto | "not_found" | "not_current"> {
  throw new Error("not implemented");
}

/** fixtures/expected-fields.json: document type -> its fields. The keys are the valid upload types. */
export function readExpectedFields(): Record<string, ExpectedField[]> {
  throw new Error("not implemented");
}
