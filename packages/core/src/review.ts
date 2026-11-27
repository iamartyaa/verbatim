import type { Progress, ReviewAction, ReviewState } from "./types.js";

/**
 * A value's state from its newest review:
 * none -> "pending"; copied from an earlier version -> "carried_over"; else "approved" or "corrected".
 */
export function reviewState(
  newestReview: {
    action: ReviewAction;
    carriedFromReviewId: string | null;
  } | null,
): ReviewState {
  if (!newestReview) return "pending";
  if (newestReview.carriedFromReviewId !== null) return "carried_over";
  return newestReview.action === "approve" ? "approved" : "corrected";
}

/** The corrected value when the newest review is a correction, else the LLM's value. */
export function effectiveValue(
  value: string | null,
  newestReview: {
    action: ReviewAction;
    correctedValue: string | null;
  } | null,
): string | null {
  return newestReview?.action === "correct"
    ? newestReview.correctedValue
    : value;
}

/** Counts states into the four buckets. They never overlap and add up to total. */
export function countProgress(states: ReviewState[]): Progress {
  const progress: Progress = {
    total: states.length,
    pending: 0,
    approved: 0,
    corrected: 0,
    carried_over: 0,
  };
  // Each ReviewState is also a bucket name in Progress, so the state picks its own bucket.
  for (const state of states) progress[state]++;
  return progress;
}
