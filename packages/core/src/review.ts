import type { Progress, ReviewAction, ReviewState } from "./types.js";

/**
 * A value's state from its newest review:
 * none -> "pending"; copied from an earlier version -> "carried_over"; else "approved" or "corrected".
 */
export function reviewState(
  _newestReview: {
    action: ReviewAction;
    carriedFromReviewId: string | null;
  } | null,
): ReviewState {
  throw new Error("not implemented");
}

/** The corrected value when the newest review is a correction, else the LLM's value. */
export function effectiveValue(
  _value: string | null,
  _newestReview: {
    action: ReviewAction;
    correctedValue: string | null;
  } | null,
): string | null {
  throw new Error("not implemented");
}

/** Counts states into the four buckets. They never overlap and add up to total. */
export function countProgress(_states: ReviewState[]): Progress {
  throw new Error("not implemented");
}
