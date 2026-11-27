import { describe, expect, it } from "vitest";
import { countProgress, effectiveValue, reviewState } from "./review.js";

describe("reviewState", () => {
  it("covers every state", () => {
    expect(reviewState(null)).toBe("pending");
    expect(reviewState({ action: "approve", carriedFromReviewId: null })).toBe(
      "approved",
    );
    expect(reviewState({ action: "correct", carriedFromReviewId: null })).toBe(
      "corrected",
    );
    expect(reviewState({ action: "approve", carriedFromReviewId: "r0" })).toBe(
      "carried_over",
    );
    expect(reviewState({ action: "correct", carriedFromReviewId: "r0" })).toBe(
      "carried_over",
    );
  });
});

describe("effectiveValue", () => {
  it("is the LLM's value with no review or an approval", () => {
    expect(effectiveValue("5230.29", null)).toBe("5230.29");
    expect(
      effectiveValue("5230.29", { action: "approve", correctedValue: null }),
    ).toBe("5230.29");
    expect(effectiveValue(null, null)).toBeNull();
  });

  it("is the corrected value with a correction, also for a gap", () => {
    expect(
      effectiveValue("5230.29", {
        action: "correct",
        correctedValue: "5230.30",
      }),
    ).toBe("5230.30");
    expect(
      effectiveValue(null, { action: "correct", correctedValue: "71000" }),
    ).toBe("71000");
  });
});

describe("countProgress", () => {
  it("counts each state once and adds up to total", () => {
    const p = countProgress([
      "pending",
      "approved",
      "corrected",
      "carried_over",
      "pending",
      "carried_over",
    ]);
    expect(p).toEqual({
      total: 6,
      pending: 2,
      approved: 1,
      corrected: 1,
      carried_over: 2,
    });
    expect(p.pending + p.approved + p.corrected + p.carried_over).toBe(p.total);
  });

  it("is all zeros for no values", () => {
    expect(countProgress([])).toEqual({
      total: 0,
      pending: 0,
      approved: 0,
      corrected: 0,
      carried_over: 0,
    });
  });
});
