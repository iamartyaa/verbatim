import { describe, expect, it } from "vitest";
import { carryOver } from "./carryover.js";
import { checkExtraction } from "./checks.js";
import { INVOICE_V1, INVOICE_V2 } from "./fixture-text.js";
import type {
  CheckedValue,
  ExpectedField,
  ExtractionOutput,
  PreviousReview,
  PreviousValue,
} from "./types.js";

const INVOICE_FIELDS: ExpectedField[] = [
  { field: "invoice_number", type: "string" },
  { field: "issue_date", type: "date" },
  { field: "due_date", type: "date" },
  { field: "vendor_name", type: "string" },
  { field: "total_amount", type: "money" },
];

const v1Output: ExtractionOutput = {
  fields: [
    {
      field: "invoice_number",
      value: "INV-2025-0847",
      evidence: "Invoice Number: INV-2025-0847",
      reason: null,
    },
    {
      field: "issue_date",
      value: "2025-09-14",
      evidence: "Issue Date: 2025-09-14",
      reason: null,
    },
    {
      field: "due_date",
      value: "2025-10-14",
      evidence: "Due Date: 2025-10-14",
      reason: null,
    },
    {
      field: "vendor_name",
      value: "MERIDIAN OFFICE SUPPLIES LLC",
      evidence: "MERIDIAN OFFICE SUPPLIES LLC",
      reason: null,
    },
    {
      field: "total_amount",
      value: "5230.29",
      evidence: "Total Due: $5,230.29",
      reason: null,
    },
  ],
};

// On v2 the model quotes the new "supersedes" sentence for the issue date, not the header line.
const v2Output: ExtractionOutput = {
  fields: [
    {
      field: "invoice_number",
      value: "INV-2025-0847",
      evidence: "Invoice Number: INV-2025-0847",
      reason: null,
    },
    {
      field: "issue_date",
      value: "2025-09-14",
      evidence: "supersedes the version issued on 2025-09-14",
      reason: null,
    },
    {
      field: "due_date",
      value: "2025-11-13",
      evidence: "Due Date: 2025-11-13",
      reason: null,
    },
    {
      field: "vendor_name",
      value: "MERIDIAN OFFICE SUPPLIES LLC",
      evidence: "MERIDIAN OFFICE SUPPLIES LLC",
      reason: null,
    },
    {
      field: "total_amount",
      value: "6126.45",
      evidence: "Total Due: $6,126.45",
      reason: null,
    },
  ],
};

function approval(id: string): PreviousReview {
  return { id, action: "approve", correctedValue: null, note: null };
}

// What the database would hand back for v1: each checked value with an id and its newest review.
function asPrevious(checked: CheckedValue[]): PreviousValue[] {
  return checked.map((v) => ({
    id: `v1-${v.field}`,
    field: v.field,
    value: v.value,
    evidence: v.evidence,
    review: approval(`r-${v.field}`),
  }));
}

describe("carryOver on invoice v1 -> v2", () => {
  const previous = asPrevious(
    checkExtraction(INVOICE_FIELDS, v1Output, INVOICE_V1),
  );
  const checked = checkExtraction(INVOICE_FIELDS, v2Output, INVOICE_V2);
  const result = carryOver(previous, checked, INVOICE_V2);
  const byField = (field: string) =>
    must(result.find((v) => v.field === field));

  it("checks every v2 value passes first", () => {
    expect(checked.every((v) => v.gapReason === null)).toBe(true);
  });

  it("marks exactly due_date and total_amount as changed", () => {
    expect(result.map((v) => [v.field, v.change])).toEqual([
      ["invoice_number", "unchanged"],
      ["issue_date", "unchanged"],
      ["due_date", "changed"],
      ["vendor_name", "unchanged"],
      ["total_amount", "changed"],
    ]);
  });

  it("copies the review onto unchanged values only", () => {
    expect(byField("invoice_number").carriedReview).toEqual(
      approval("r-invoice_number"),
    );
    expect(byField("issue_date").carriedReview).toEqual(
      approval("r-issue_date"),
    );
    expect(byField("vendor_name").carriedReview).toEqual(
      approval("r-vendor_name"),
    );
    expect(byField("due_date").carriedReview).toBeNull();
    expect(byField("total_amount").carriedReview).toBeNull();
  });

  it("links every value to its previous value", () => {
    expect(result.map((v) => v.previousValueId)).toEqual(
      previous.map((p) => p.id),
    );
  });

  it("keeps the OLD quote for issue_date, located in the new text", () => {
    const issue = byField("issue_date");
    expect(issue.evidence).toBe("Issue Date: 2025-09-14");
    expect(
      INVOICE_V2.slice(issue.evidenceStart ?? 0, issue.evidenceEnd ?? 0),
    ).toBe("Issue Date: 2025-09-14");
  });

  it("keeps the new quote for a changed value", () => {
    expect(byField("total_amount").evidence).toBe("Total Due: $6,126.45");
  });

  it("carries nothing when the previous value had no review", () => {
    const unreviewed = previous.map((p) => ({ ...p, review: null }));
    const first = must(carryOver(unreviewed, checked, INVOICE_V2)[0]);
    expect(first.change).toBe("unchanged");
    expect(first.carriedReview).toBeNull();
  });
});

describe("carryOver edge cases", () => {
  const gap: CheckedValue = {
    field: "issue_date",
    fieldType: "date",
    value: null,
    evidence: null,
    evidenceStart: null,
    evidenceEnd: null,
    gapReason: "Not stated.",
  };
  const found = must(
    checkExtraction(
      [{ field: "issue_date", type: "date" }],
      { fields: v2Output.fields.slice(1, 2) },
      INVOICE_V2,
    )[0],
  );
  const prevValue: PreviousValue = {
    id: "p1",
    field: "issue_date",
    value: "2025-09-14",
    evidence: "Issue Date: 2025-09-14",
    review: approval("r1"),
  };
  const prevGap: PreviousValue = {
    id: "p1",
    field: "issue_date",
    value: null,
    evidence: null,
    review: approval("r1"),
  };

  it("gap -> gap is unchanged, carries nothing, keeps the new gap reason", () => {
    const v = must(carryOver([prevGap], [gap], INVOICE_V2)[0]);
    expect(v).toMatchObject({
      change: "unchanged",
      carriedReview: null,
      previousValueId: "p1",
      gapReason: "Not stated.",
    });
  });

  it("value -> gap is changed", () => {
    const v = must(carryOver([prevValue], [gap], INVOICE_V2)[0]);
    expect(v).toMatchObject({
      change: "changed",
      carriedReview: null,
      previousValueId: "p1",
    });
  });

  it("gap -> value is changed", () => {
    const v = must(carryOver([prevGap], [found], INVOICE_V2)[0]);
    expect(v).toMatchObject({
      change: "changed",
      carriedReview: null,
      previousValueId: "p1",
    });
  });

  it("no previous version gives new", () => {
    const v = must(carryOver(null, [found], INVOICE_V2)[0]);
    expect(v).toMatchObject({
      change: "new",
      carriedReview: null,
      previousValueId: null,
    });
    expect(v.evidence).toBe(found.evidence);
  });

  it("a field the previous version did not have gives new", () => {
    const other: PreviousValue = { ...prevValue, field: "due_date" };
    const v = must(carryOver([other], [found], INVOICE_V2)[0]);
    expect(v).toMatchObject({ change: "new", previousValueId: null });
  });

  it("compares the LLM's values, not a reviewer's correction", () => {
    const corrected: PreviousValue = {
      ...prevValue,
      review: {
        id: "r1",
        action: "correct",
        correctedValue: "2025-09-15",
        note: null,
      },
    };
    const v = must(carryOver([corrected], [found], INVOICE_V2)[0]);
    expect(v.change).toBe("unchanged");
    expect(v.carriedReview).toEqual(corrected.review);
  });
});

// The compiler checks array reads (noUncheckedIndexedAccess); a missing item fails the test here.
function must<T>(item: T | undefined): T {
  if (item === undefined) throw new Error("expected an item");
  return item;
}

describe("carryOver for a value a reviewer added by hand", () => {
  // Stored with no LLM value: the reviewer's quote is the evidence, what they typed is the review.
  const byHand: PreviousValue = {
    id: "p-terms",
    field: "payment_terms",
    value: null,
    evidence: "Payment Terms: Net 30",
    review: {
      id: "r-terms",
      action: "correct",
      correctedValue: "Net 30",
      note: null,
    },
  };
  const now = (
    value: string | null,
    evidence: string | null,
  ): CheckedValue => ({
    field: "payment_terms",
    fieldType: "string",
    value,
    evidence,
    evidenceStart: evidence === null ? null : 0,
    evidenceEnd: evidence === null ? null : evidence.length,
    gapReason: value === null ? "Not stated." : null,
  });

  it("carries the review when the quote is still there and the model now agrees", () => {
    const text = "Header\nPayment Terms: Net 30\n";
    const [out] = carryOver(
      [byHand],
      [now("Net 30", "Payment Terms: Net 30")],
      text,
    );
    expect(out?.change).toBe("unchanged");
    expect(out?.carriedReview?.id).toBe("r-terms");
  });

  it("goes back to pending when the document now says something else", () => {
    const text = "Header\nPayment Terms: Net 60\n";
    const [out] = carryOver(
      [byHand],
      [now("Net 60", "Payment Terms: Net 60")],
      text,
    );
    expect(out?.change).toBe("changed");
    expect(out?.carriedReview).toBeNull();
    expect(out?.previousValueId).toBe("p-terms");
  });

  it("an LLM gap with a correction is still never carried: it has no quote", () => {
    const gap: PreviousValue = { ...byHand, evidence: null };
    const [out] = carryOver(
      [gap],
      [now("Net 30", "Payment Terms: Net 30")],
      "Payment Terms: Net 30",
    );
    expect(out?.change).toBe("changed");
    expect(out?.carriedReview).toBeNull();
  });
});
