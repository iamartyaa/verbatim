import type {
  DocumentDetail,
  DocumentSummary,
  Progress,
  ValueDto,
} from "@verbatim/core";
import { describe, expect, it } from "vitest";
import {
  ADDED_BY_HAND_START,
  addedByHand,
  approveLocally,
  groupValues,
  MAX_UPLOAD_BYTES,
  orderedValues,
  pdfProblem,
  rowAtLine,
  shouldPoll,
  sortByNeed,
  splitAtEvidence,
  tidyValue,
  valueProblem,
} from "./logic.ts";

const zero: Progress = {
  total: 0,
  pending: 0,
  approved: 0,
  corrected: 0,
  carried_over: 0,
};

function doc(
  id: string,
  status: DocumentSummary["status"],
  pending = 0,
): DocumentSummary {
  return {
    id,
    type: "invoice",
    title: id,
    version: 1,
    status,
    error: null,
    progress: { ...zero, total: 5, pending, approved: 5 - pending },
  };
}

function value(
  id: string,
  state: ValueDto["state"],
  v: string | null = "x",
): ValueDto {
  return {
    id,
    field: id,
    field_type: "string",
    value: v,
    effective_value: v,
    evidence: v,
    evidence_start: null,
    evidence_end: null,
    gap_reason: v === null ? "Not in the document." : null,
    change: "new",
    state,
    review: null,
    previous: null,
  };
}

describe("shouldPoll", () => {
  it("is on while anything is queued or extracting", () => {
    expect(shouldPoll(["extracted", "queued"])).toBe(true);
    expect(shouldPoll(["extracting"])).toBe(true);
  });
  it("is off when everything has settled", () => {
    expect(shouldPoll(["extracted", "failed"])).toBe(false);
    expect(shouldPoll([])).toBe(false);
  });
});

describe("sortByNeed", () => {
  it("puts pending values first, then running, then failed, then done", () => {
    const sorted = sortByNeed([
      doc("done", "extracted"),
      doc("failed", "failed"),
      doc("queued", "queued"),
      doc("needs", "extracted", 2),
      doc("extracting", "extracting"),
    ]);
    expect(sorted.map((d) => d.id)).toEqual([
      "needs",
      "queued",
      "extracting",
      "failed",
      "done",
    ]);
  });
});

describe("groupValues", () => {
  it("splits by state and keeps field order", () => {
    const values = [
      value("a", "approved"),
      value("b", "pending"),
      value("c", "carried_over"),
      value("d", "corrected"),
      value("e", "pending"),
    ];
    const g = groupValues(values);
    expect(g.needsYou.map((v) => v.id)).toEqual(["b", "e"]);
    expect(g.carriedOver.map((v) => v.id)).toEqual(["c"]);
    expect(g.reviewed.map((v) => v.id)).toEqual(["a", "d"]);
    expect(orderedValues(values).map((v) => v.id)).toEqual([
      "b",
      "e",
      "c",
      "a",
      "d",
    ]);
  });
});

describe("splitAtEvidence", () => {
  const text = "Invoice\nIssue Date: 2025-09-14\nDue Date: 2025-11-13\n";
  it("cuts the text around the quote and finds its line", () => {
    const start = text.indexOf("Due");
    const h = splitAtEvidence(text, start, start + 20);
    expect(h).toEqual({
      before: "Invoice\nIssue Date: 2025-09-14\n",
      quote: "Due Date: 2025-11-13",
      after: "\n",
      line: 3,
    });
  });
  it("refuses missing or out-of-range offsets", () => {
    expect(splitAtEvidence(text, null, null)).toBeNull();
    expect(splitAtEvidence(text, 5, 5)).toBeNull();
    expect(splitAtEvidence(text, 0, text.length + 1)).toBeNull();
  });
});

describe("approveLocally", () => {
  it("approves one value and recounts progress", () => {
    const values = [value("a", "pending"), value("b", "pending")];
    const detail = {
      ...doc("d", "extracted", 2),
      values,
      progress: { ...zero, total: 2, pending: 2 },
    } as DocumentDetail;
    const next = approveLocally(detail, "a");
    expect(next.values[0]?.state).toBe("approved");
    expect(next.values[1]?.state).toBe("pending");
    expect(next.progress).toEqual({
      ...zero,
      total: 2,
      pending: 1,
      approved: 1,
    });
  });
});

describe("pdfProblem", () => {
  it("accepts a file that starts with %PDF", async () => {
    expect(await pdfProblem(new Blob(["%PDF-1.7\n..."]))).toBeNull();
  });

  it("refuses a text file, even one named .pdf", async () => {
    const renamed = new File(["hello"], "notes.pdf", {
      type: "application/pdf",
    });
    expect(await pdfProblem(renamed)).toBe("The file is not a PDF.");
  });

  it("refuses an empty file", async () => {
    expect(await pdfProblem(new Blob([]))).toBe("The file is not a PDF.");
  });

  it("refuses a file over 10 MB before reading it", async () => {
    const big = new Blob([new Uint8Array(MAX_UPLOAD_BYTES + 1)]);
    expect(await pdfProblem(big)).toBe("The file is over 10 MB.");
  });
});

describe("rowAtLine", () => {
  const rows = [
    { id: "a", top: 100, bottom: 300 },
    { id: "b", top: 320, bottom: 520 },
  ];

  it("picks the row the line is on", () => {
    expect(rowAtLine(rows, 400)).toBe("b");
  });

  it("picks the nearest row when the line is above, below or between", () => {
    expect(rowAtLine(rows, 0)).toBe("a");
    expect(rowAtLine(rows, 900)).toBe("b");
    expect(rowAtLine(rows, 305)).toBe("a");
  });

  it("is null with no rows", () => {
    expect(rowAtLine([], 10)).toBeNull();
  });
});

describe("tidyValue", () => {
  it("strips signs and commas from the number types", () => {
    expect(tidyValue("money", " $5,230.29 ")).toBe("5230.29");
    expect(tidyValue("percent", "4.2 %")).toBe("4.2");
    expect(tidyValue("number", "-24 months")).toBe("-24");
  });

  it("only trims text and dates", () => {
    expect(tidyValue("string", "  Net 30 ")).toBe("Net 30");
    expect(tidyValue("date", " 2025-03-01 ")).toBe("2025-03-01");
  });
});

describe("valueProblem", () => {
  it("names what a number type needs, even when tidying left nothing", () => {
    expect(valueProblem("money", tidyValue("money", "lots"))).toBe(
      "This type needs a number, like 5230.29.",
    );
    expect(valueProblem("percent", "4.2.1")).toBe(
      "This type needs a number, like 5230.29.",
    );
    expect(valueProblem("money", "5230.29")).toBeNull();
  });

  it("wants a date year first", () => {
    expect(valueProblem("date", "March 1, 2025")).toBe(
      "A date is written year first, like 2025-03-01.",
    );
    expect(valueProblem("date", "2025-03-01")).toBeNull();
  });

  it("takes any text, but not nothing", () => {
    expect(valueProblem("string", "no pets")).toBeNull();
    expect(valueProblem("string", "")).toBe("Type a value first.");
  });
});

describe("addedByHand", () => {
  it("matches the reason the API writes", async () => {
    // A runtime import is fine in a test; the app itself never imports values from core.
    const { ADDED_BY_HAND } = await import("@verbatim/core");
    expect(ADDED_BY_HAND.startsWith(ADDED_BY_HAND_START)).toBe(true);
    expect(addedByHand({ gap_reason: ADDED_BY_HAND })).toBe(true);
    expect(addedByHand({ gap_reason: "Not stated." })).toBe(false);
    expect(addedByHand({ gap_reason: null })).toBe(false);
  });
});
