// Pure functions behind both screens. No React and no fetch here, so each one is tested in logic.test.ts.
// Types only: `import type` keeps zod and the rest of core out of the browser bundle.
import type {
  DocumentDetail,
  DocumentSummary,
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

function valuesWord(n: number): string {
  return n === 1 ? "1 value needs you" : `${n} values need you`;
}

/** The list screen's one display sentence. */
export function listHeadline(pending: number): string {
  return pending === 0 ? "Nothing needs you" : valuesWord(pending);
}

/** The review screen's one display sentence. Ends on "All N reviewed" (peak-end rule). */
export function reviewHeadline(progress: Progress): string {
  return progress.pending === 0
    ? `All ${progress.total} reviewed`
    : valuesWord(progress.pending);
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

/** Meter cells, done first then pending, so the bar fills from the left. */
export type Cell = "done" | "pending" | "gap";

export function cellsFromValues(values: ValueDto[]): Cell[] {
  const done = values.filter((v) => v.state !== "pending").length;
  const pending = values.filter((v) => v.state === "pending");
  return [
    ...Array<Cell>(done).fill("done"),
    ...pending.filter((v) => v.value !== null).map((): Cell => "pending"),
    ...pending.filter((v) => v.value === null).map((): Cell => "gap"),
  ];
}

export function cellsFromProgress(p: Progress): Cell[] {
  // The list only has counts, so it cannot tell gaps apart; they show as pending.
  return [
    ...Array<Cell>(p.total - p.pending).fill("done"),
    ...Array<Cell>(p.pending).fill("pending"),
  ];
}
