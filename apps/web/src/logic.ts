// Pure functions behind both screens. No React and no fetch here, so each one is tested in logic.test.ts.
// Types only: `import type` keeps zod and the rest of core out of the browser bundle.
import type {
  DocumentDetail,
  DocumentSummary,
  FieldType,
  Progress,
  ValueDto,
  VersionStatus,
} from "@verbatim/core";

/** Poll only while something on screen can still change by itself (decision C9). */
export function shouldPoll(statuses: VersionStatus[]): boolean {
  return statuses.some((s) => s === "queued" || s === "extracting");
}

// Lower rank sorts first: work for the reviewer, then work in progress, then failures, then done.
function needRank(d: DocumentSummary): number {
  if (d.progress.pending > 0) return 0;
  if (d.status === "queued" || d.status === "extracting") return 1;
  if (d.status === "failed") return 2;
  return 3;
}

/** Sort by need. Array.prototype.sort is stable, so the API's order survives inside each rank. */
export function sortByNeed(docs: DocumentSummary[]): DocumentSummary[] {
  return [...docs].sort((a, b) => needRank(a) - needRank(b));
}

export type Groups = {
  needsYou: ValueDto[];
  carriedOver: ValueDto[];
  reviewed: ValueDto[];
};

/** Chunk values by what the reviewer must do, keeping the API's field order inside each group. */
export function groupValues(values: ValueDto[]): Groups {
  return {
    needsYou: values.filter((v) => v.state === "pending"),
    carriedOver: values.filter((v) => v.state === "carried_over"),
    reviewed: values.filter(
      (v) => v.state === "approved" || v.state === "corrected",
    ),
  };
}

/** The order J and K walk through: the order the groups are drawn in. */
export function orderedValues(values: ValueDto[]): ValueDto[] {
  const g = groupValues(values);
  return [...g.needsYou, ...g.carriedOver, ...g.reviewed];
}

export type Highlight = {
  before: string;
  quote: string;
  after: string;
  /** 1-based line the quote starts on, for the "quote on line 9" label. */
  line: number;
};

/** Split the parsed text around a quote's offsets. Null when there is nothing valid to mark. */
export function splitAtEvidence(
  text: string,
  start: number | null,
  end: number | null,
): Highlight | null {
  // Offsets come from the server; refuse ones that do not fit the text rather than mark the wrong slice.
  if (start === null || end === null) return null;
  if (start < 0 || end <= start || end > text.length) return null;
  const before = text.slice(0, start);
  return {
    before,
    quote: text.slice(start, end),
    after: text.slice(end),
    line: before.split("\n").length,
  };
}

/** Counts worked out from the values, so an optimistic change keeps the meter and headline true. */
export function progressOf(values: ValueDto[]): Progress {
  const count = (s: ValueDto["state"]) =>
    values.filter((v) => v.state === s).length;
  return {
    total: values.length,
    pending: count("pending"),
    approved: count("approved"),
    corrected: count("corrected"),
    carried_over: count("carried_over"),
  };
}

/** The detail as it will look once an approve is saved. Used for the optimistic update. */
export function approveLocally(
  detail: DocumentDetail,
  valueId: string,
): DocumentDetail {
  const values = detail.values.map(
    (v): ValueDto =>
      v.id === valueId
        ? {
            ...v,
            state: "approved",
            effective_value: v.value,
            // A stand-in review until the server answers; onSettled refetches the real one.
            review: {
              id: "pending-save",
              action: "approve",
              corrected_value: null,
              note: null,
              carried_from_review_id: null,
              created_at: new Date().toISOString(),
            },
          }
        : v,
  );
  return { ...detail, values, progress: progressOf(values) };
}

/** The API's upload limit (apps/api/src/app.ts). */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/**
 * Why a picked file cannot be uploaded, or null when it can. The same two rules and words as the
 * API, checked before the dialog shows its tick, so a file the server will refuse never looks
 * accepted. The API still checks: this only answers sooner.
 */
export async function pdfProblem(file: Blob): Promise<string | null> {
  if (file.size > MAX_UPLOAD_BYTES) return "The file is over 10 MB.";
  // A PDF starts with "%PDF". The file's name and type are only claims, so read the bytes.
  const head = new Uint8Array(await file.slice(0, 4).arrayBuffer());
  return String.fromCharCode(...head) === "%PDF"
    ? null
    : "The file is not a PDF.";
}

/**
 * The row a reading line falls on, or the nearest one when it falls between rows.
 * `line`, `top` and `bottom` are all measured from the top of the window.
 */
export function rowAtLine(
  rows: { id: string; top: number; bottom: number }[],
  line: number,
): string | null {
  let best: string | null = null;
  let bestGap = Number.POSITIVE_INFINITY;
  for (const r of rows) {
    const gap =
      line < r.top ? r.top - line : line > r.bottom ? line - r.bottom : 0;
    if (gap < bestGap) {
      best = r.id;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * What a reviewer typed, in the form the API stores. People paste "$5,230.29" or "4.2 %";
 * for the three number types everything but digits, the dot and a leading minus is dropped.
 * Dates and text are only trimmed: guessing a date's order would be wrong half the time.
 */
export function tidyValue(type: FieldType, raw: string): string {
  const text = raw.trim();
  if (type === "string" || type === "date") return text;
  const digits = text.replace(/[^\d.]/g, "");
  return text.startsWith("-") ? `-${digits}` : digits;
}

/**
 * Why a typed value cannot be saved as this type, or null when it can. Run after tidyValue, so
 * "lots" as money has already become "" here. Says what the type needs, in the reviewer's words;
 * the API checks the same thing and would only answer "does not fit its type".
 */
export function valueProblem(type: FieldType, value: string): string | null {
  if (value === "") {
    return type === "string" || type === "date"
      ? "Type a value first."
      : "This type needs a number, like 5230.29.";
  }
  if (type === "date" && !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return "A date is written year first, like 2025-03-01.";
  }
  if (
    (type === "money" || type === "percent" || type === "number") &&
    !/^-?\d+(\.\d+)?$/.test(value)
  ) {
    return "This type needs a number, like 5230.29.";
  }
  return null;
}

/**
 * How the API marks a value a reviewer added by hand: the start of ADDED_BY_HAND in core.
 * Written out here because importing the constant would pull zod into the browser bundle;
 * a test in logic.test.ts fails if the two ever drift apart.
 */
export const ADDED_BY_HAND_START = "Added by a reviewer.";

export const addedByHand = (v: Pick<ValueDto, "gap_reason">) =>
  v.gap_reason?.startsWith(ADDED_BY_HAND_START) ?? false;
