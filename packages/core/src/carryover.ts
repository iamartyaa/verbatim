import type { CheckedValue, PreviousValue, ResolvedValue } from "./types.js";

/**
 * Decides, field by field, what a new version's values inherit from the previous extracted
 * version. Pure: no clock, no database. docs/spec.md section 8, DECISIONS.md B4 and B5.
 *
 * `previous` is null when no earlier version was ever extracted. For each checked value, with
 * P the previous value of the same field:
 *
 *  - previous is null, or there is no P        -> change "new", previousValueId null.
 *  - P has evidence, that evidence is still found in `newText` (findEvidence), and the new
 *    value equals P.value (both non-null)       -> change "unchanged". The evidence becomes P's
 *    quote as located in the new text, with the new offsets. carriedReview is P.review.
 *  - both are gaps (both values null)           -> change "unchanged", carriedReview null.
 *    A gap has no evidence, so it is asked again.
 *  - anything else                              -> change "changed", carriedReview null.
 *
 * previousValueId is P.id whenever P exists. Values are compared as the LLM gave them,
 * never as a reviewer corrected them. Output keeps the order of `checked`.
 */
export function carryOver(
  _previous: PreviousValue[] | null,
  _checked: CheckedValue[],
  _newText: string,
): ResolvedValue[] {
  throw new Error("not implemented");
}
