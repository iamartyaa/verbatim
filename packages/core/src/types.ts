import { z } from "zod";

// Shared shapes with no I/O. The db package returns them, the API sends them, the web app reads them.
// Wire shapes (what the API sends as JSON) use snake_case keys, like the routes in the brief.
// Shapes that stay inside the server use camelCase.

export const VERSION_STATUSES = [
  "queued",
  "extracting",
  "extracted",
  "failed",
] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const FIELD_TYPES = [
  "string",
  "date",
  "money",
  "percent",
  "number",
] as const;
export type FieldType = (typeof FIELD_TYPES)[number];

/** One entry of fixtures/expected-fields.json. */
export type ExpectedField = { field: string; type: FieldType };

/**
 * The one upload type with no list in expected-fields.json. For it the model picks the key
 * values itself (docs/spec.md section 7). Every answer still goes through the same checks.
 */
export const OTHER_TYPE = "other";

/**
 * The gap_reason of a value a reviewer added by hand. The LLM never returned that field, so its
 * `value` is null like any gap; what the reviewer typed is the row's first review, a correction.
 * The web app compares with this text to label the row.
 */
export const ADDED_BY_HAND =
  "Added by a reviewer. The model did not return this field.";

export type ValueChange = "new" | "unchanged" | "changed";
export type ReviewAction = "approve" | "correct";

/** Never stored. Worked out from a value's newest review; see reviewState(). */
export type ReviewState = "pending" | "approved" | "corrected" | "carried_over";

/** The four counts never overlap and always add up to `total`. */
export type Progress = {
  total: number;
  pending: number;
  approved: number;
  corrected: number;
  carried_over: number;
};

export type ReviewDto = {
  id: string;
  action: ReviewAction;
  corrected_value: string | null;
  note: string | null;
  /** Set when this review was copied from an earlier version's review. */
  carried_from_review_id: string | null;
  created_at: string;
};

/** What the same field held in the previous extracted version, shown beside a changed value. */
export type PreviousValueDto = {
  version: number;
  value: string | null;
  evidence: string | null;
  gap_reason: string | null;
  review: ReviewDto | null;
};

export type ValueDto = {
  id: string;
  field: string;
  field_type: FieldType;
  /** What the LLM said. Null means a gap; then gap_reason is set. Never changed after extraction. */
  value: string | null;
  /** The newest review's corrected value when it is a correction, else `value`. */
  effective_value: string | null;
  /** The quote exactly as it appears in this version's parsed text. */
  evidence: string | null;
  /** Offsets of the quote in parsed_text, for highlighting. */
  evidence_start: number | null;
  evidence_end: number | null;
  gap_reason: string | null;
  change: ValueChange;
  state: ReviewState;
  /** The newest review, or null when pending. */
  review: ReviewDto | null;
  previous: PreviousValueDto | null;
};

/** One row of GET /documents. version, status and error come from the document's current (highest) version. */
export type DocumentSummary = {
  id: string;
  type: string;
  title: string;
  version: number;
  status: VersionStatus;
  error: string | null;
  /** All zeros until the current version is extracted. */
  progress: Progress;
};

export type VersionSummary = {
  version: number;
  status: VersionStatus;
  created_at: string;
};

/**
 * GET /documents/:id. Describes ONE version: the current one, or the one asked for with ?version=n.
 * `version`, `status`, `error`, `progress`, `parsed_text` and `values` all belong to that version.
 */
export type DocumentDetail = DocumentSummary & {
  /** The highest version number: the newest upload, whatever its status. */
  current_version: number;
  /**
   * The newest version that is `extracted`, or null when none is yet. Reviews and values
   * added by hand are accepted on this version only. It equals `current_version` except
   * while a newer upload is still queued, extracting or failed: then the last extracted
   * version stays open, so a slow or broken upload never stops the reviewer working.
   */
  reviewable_version: number | null;
  versions: VersionSummary[];
  file_name: string;
  /** Null until the version has been parsed. */
  parsed_text: string | null;
  /** Empty until the version is extracted. In the order of expected-fields.json. */
  values: ValueDto[];
};

/**
 * Body of POST /values/:id/review. A correction needs a value; the note is optional.
 * Every message is written out, because the API shows the first one to the reviewer as it is.
 */
export const reviewRequestSchema = z.discriminatedUnion(
  "action",
  [
    z.object({ action: z.literal("approve") }),
    z.object({
      action: z.literal("correct"),
      value: z
        .string({ error: "A correction needs a value" })
        .trim()
        .min(1, "A correction needs a value"),
      note: z
        .string({ error: "The note must be text" })
        .trim()
        .max(2000, "The note is too long (2000 characters at most)")
        .optional(),
    }),
  ],
  { error: 'The action must be "approve" or "correct"' },
);
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

const answerSchema = z.object({
  field: z.string(),
  value: z.string().nullable(),
  evidence: z.string().nullable(),
  reason: z.string().nullable(),
});

/** What the LLM must return. Also the schema handed to the SDK for structured output. */
export const extractionOutputSchema = z.object({
  fields: z.array(answerSchema),
});
export type ExtractionOutput = z.infer<typeof extractionOutputSchema>;

/** The same answer for the "other" type, where the model also says each field's type. */
export const openExtractionOutputSchema = z.object({
  fields: z.array(answerSchema.extend({ type: z.enum(FIELD_TYPES) })),
});

/**
 * Body of POST /documents/:id/values: a value the model missed, typed in by a reviewer.
 * The quote is optional, but when given it must be in the document, like the model's quotes.
 */
export const addValueRequestSchema = z.object({
  field: z
    .string({ error: "The value needs a name" })
    .trim()
    .min(1, "The value needs a name")
    .max(60, "The name is too long (60 characters at most)"),
  type: z.enum(FIELD_TYPES, { error: "Unknown value type" }).default("string"),
  value: z
    .string({ error: "The value cannot be empty" })
    .trim()
    .min(1, "The value cannot be empty"),
  evidence: z.string({ error: "The quote must be text" }).trim().optional(),
  note: z
    .string({ error: "The note must be text" })
    .trim()
    .max(2000, "The note is too long (2000 characters at most)")
    .optional(),
});
export type AddValueRequest = z.infer<typeof addValueRequestSchema>;

/** Every error the API sends has this body. */
export type ApiError = { error: string };

// ---------- inside the server ----------

/** One value after the checks in checkExtraction(). A gap has value null and a gapReason. */
export type CheckedValue = {
  field: string;
  fieldType: FieldType;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  gapReason: string | null;
};

/** The newest review of a previous value, as carryOver() needs it. */
export type PreviousReview = {
  id: string;
  action: ReviewAction;
  correctedValue: string | null;
  note: string | null;
};

/** A value of the previous extracted version, as carryOver() needs it. */
export type PreviousValue = {
  id: string;
  field: string;
  /** Filled by the db. carryOver() does not read it; the worker uses it to ask for the field again. */
  fieldType?: FieldType;
  value: string | null;
  evidence: string | null;
  review: PreviousReview | null;
};

/** What gets saved for the new version: the checked value plus its relation to the previous version. */
export type ResolvedValue = CheckedValue & {
  change: ValueChange;
  previousValueId: string | null;
  /** Set only when change is "unchanged" and the previous value had a review: copy it onto the new value. */
  carriedReview: PreviousReview | null;
};
