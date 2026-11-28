import { findEvidence } from "./evidence.js";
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
 *    For a value a reviewer added by hand, P.value is null; what they typed stands in for it.
 *  - both are gaps (both values null)           -> change "unchanged", carriedReview null.
 *    A gap has no evidence, so it is asked again.
 *  - anything else                              -> change "changed", carriedReview null.
 *
 * previousValueId is P.id whenever P exists. Values are compared as the LLM gave them,
 * never as a reviewer corrected them. Output keeps the order of `checked`.
 */
export function carryOver(
  previous: PreviousValue[] | null,
  checked: CheckedValue[],
  newText: string,
): ResolvedValue[] {
  return checked.map((value): ResolvedValue => {
    const p = previous?.find((x) => x.field === value.field);
    if (!p) {
      return {
        ...value,
        change: "new",
        previousValueId: null,
        carriedReview: null,
      };
    }

    // The OLD quote is searched in the new text, not the model's new quote: the model may
    // pick a different sentence this time, and that alone must not look like a change.
    const located =
      p.evidence === null ? null : findEvidence(p.evidence, newText);
    // A value added by hand has no LLM value, only the reviewer's quote and what they typed.
    // An LLM gap never has a quote, so this cannot turn a gap into a match.
    const was =
      p.value ?? (located ? (p.review?.correctedValue ?? null) : null);
    if (located && value.value !== null && value.value === was) {
      return {
        ...value,
        evidence: located.text,
        evidenceStart: located.start,
        evidenceEnd: located.end,
        change: "unchanged",
        previousValueId: p.id,
        carriedReview: p.review,
      };
    }

    // Gap to gap is unchanged, but nothing is carried: no evidence, no carry-over (B5).
    const bothGaps = p.value === null && value.value === null;
    return {
      ...value,
      change: bothGaps ? "unchanged" : "changed",
      previousValueId: p.id,
      carriedReview: null,
    };
  });
}
