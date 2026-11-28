import { describe, expect, it } from "vitest";
import {
  checkExtraction,
  fieldName,
  MAX_OPEN_FIELDS,
  readOpenAnswer,
} from "./checks.js";
import { INVOICE_V1, LEASE, MARKET_REPORT } from "./fixture-text.js";
import type { ExpectedField, ExtractionOutput, FieldType } from "./types.js";

type Answer = ExtractionOutput["fields"][number];

function answer(
  field: string,
  value: string | null,
  evidence: string | null,
  reason: string | null = null,
): Answer {
  return { field, value, evidence, reason };
}

// Checks one field of a given type with one answer, against a given text.
function checkOne(type: FieldType, a: Answer | null, text: string) {
  const [checked] = checkExtraction(
    [{ field: "f", type }],
    { fields: a ? [{ ...a, field: "f" }] : [] },
    text,
  );
  // The compiler checks array reads (noUncheckedIndexedAccess); one field in, one value out.
  if (!checked) throw new Error("expected one value");
  return checked;
}

describe("checkExtraction gap reasons", () => {
  it("1. a field missing from the output", () => {
    const v = checkOne("string", null, INVOICE_V1);
    expect(v).toEqual({
      field: "f",
      fieldType: "string",
      value: null,
      evidence: null,
      evidenceStart: null,
      evidenceEnd: null,
      gapReason: "The model did not return this field.",
    });
  });

  it("2. a null value keeps the model's reason, or says it gave none", () => {
    const why = "The report does not state a median household income.";
    expect(
      checkOne("money", answer("f", null, null, why), MARKET_REPORT).gapReason,
    ).toBe(why);
    expect(
      checkOne("money", answer("f", null, null, null), MARKET_REPORT).gapReason,
    ).toBe("The model gave no reason.");
    expect(
      checkOne("money", answer("f", null, null, "  "), MARKET_REPORT).gapReason,
    ).toBe("The model gave no reason.");
  });

  it("3. a value that does not fit its type", () => {
    const v = checkOne(
      "money",
      answer("f", "$5,230.29", "Total Due: $5,230.29"),
      INVOICE_V1,
    );
    expect(v.value).toBeNull();
    expect(v.evidence).toBeNull();
    expect(v.gapReason).toBe(
      'The model returned "$5,230.29", which is not a valid money.',
    );
  });

  it("4. a quote that is missing or not in the document", () => {
    const reason = "The quote was not found in the document text.";
    expect(
      checkOne("money", answer("f", "5230.29", null), INVOICE_V1).gapReason,
    ).toBe(reason);
    expect(
      checkOne(
        "money",
        answer("f", "5230.29", "Total Due: $5,280.29"),
        INVOICE_V1,
      ).gapReason,
    ).toBe(reason);
    expect(
      checkOne("money", answer("f", "5230.29", "$5"), INVOICE_V1).gapReason,
    ).toBe(reason);
  });

  it("checks the type before the quote", () => {
    // Both are wrong; the type reason comes first.
    expect(
      checkOne("date", answer("f", "soon", "nowhere in the text"), INVOICE_V1)
        .gapReason,
    ).toBe('The model returned "soon", which is not a valid date.');
  });
});

describe("checkExtraction value types", () => {
  // Each quote is real lease text, so only the value decides.
  const quote = "monthly rent of $2,350.00";
  const cases: [FieldType, string, boolean][] = [
    ["string", "Dana Okafor", true],
    ["string", "   ", false],
    ["date", "2025-03-01", true],
    ["date", "2024-02-29", true],
    ["date", "2025-02-30", false],
    ["date", "2025-02-29", false],
    ["date", "2025-13-01", false],
    ["date", "March 1, 2025", false],
    ["date", "2025-3-1", false],
    ["money", "2350.00", true],
    ["money", "2350", true],
    ["money", "-75.00", true],
    ["money", "$2,350.00", false],
    ["money", "2,350.00", false],
    ["money", "2350.", false],
    ["percent", "4.2", true],
    ["percent", "4.2%", false],
    ["number", "24", true],
    ["number", "twenty-four", false],
    ["number", "", false],
  ];
  it.each(cases)("%s %j valid=%s", (type, value, valid) => {
    const v = checkOne(type, answer("f", value, quote), LEASE);
    if (valid) {
      expect(v.gapReason).toBeNull();
      expect(v.value).toBe(value);
    } else {
      expect(v.gapReason).toBe(
        `The model returned "${value}", which is not a valid ${type}.`,
      );
    }
  });

  it("stores the value trimmed", () => {
    expect(checkOne("number", answer("f", " 24 ", "(24)"), LEASE).value).toBe(
      "24",
    );
  });
});

describe("checkExtraction output", () => {
  const expected: ExpectedField[] = [
    { field: "tenant_name", type: "string" },
    { field: "monthly_rent", type: "money" },
    { field: "term_months", type: "number" },
  ];

  it("follows the order of expected and drops extra fields", () => {
    const out = checkExtraction(
      expected,
      {
        fields: [
          answer("term_months", "24", "twenty-four (24)"),
          answer(
            "landlord_name",
            "Harborview Residential LP",
            "Harborview Residential LP",
          ),
          answer("monthly_rent", "2350.00", "monthly rent of $2,350.00"),
          answer("tenant_name", "Dana Okafor", "Dana Okafor"),
        ],
      },
      LEASE,
    );
    expect(out.map((v) => v.field)).toEqual([
      "tenant_name",
      "monthly_rent",
      "term_months",
    ]);
    expect(out.map((v) => v.fieldType)).toEqual(["string", "money", "number"]);
  });

  it("stores the document's text and offsets as evidence, not the model's copy", () => {
    const term = checkOne(
      "number",
      answer("f", "24", "twenty-four   (24) months"),
      LEASE,
    );
    expect(term.evidence).toBe("twenty-four (24)\nmonths");
    expect(LEASE.slice(term.evidenceStart ?? 0, term.evidenceEnd ?? 0)).toBe(
      term.evidence,
    );
    expect(term.gapReason).toBeNull();
  });
});

describe("fieldName", () => {
  it("makes one snake_case spelling", () => {
    expect(fieldName("  Policy No. ")).toBe("policy_no");
    expect(fieldName("Total-Due (USD)")).toBe("total_due_usd");
    expect(fieldName("!!!")).toBe("");
  });
});

describe("readOpenAnswer", () => {
  const open = (
    field: string,
    type: string,
    value: string | null = "x",
  ): Record<string, unknown> => ({
    field,
    type,
    value,
    evidence: value,
    reason: value === null ? "Not stated." : null,
  });

  it("takes the model's fields with tidy names, each name once", () => {
    const read = readOpenAnswer(
      {
        fields: [
          open("Policy No.", "string"),
          open("premium", "money"),
          open("policy_no", "number"),
        ],
      },
      [],
    );
    expect(read?.expected).toEqual([
      { field: "policy_no", type: "string" },
      { field: "premium", type: "money" },
    ]);
    // checkExtraction takes the first answer for a name, so the repeat is harmless.
    expect(read?.output.fields.map((f) => f.field)).toEqual([
      "policy_no",
      "premium",
      "policy_no",
    ]);
  });

  it("keeps the asked fields first with their own types", () => {
    const read = readOpenAnswer(
      { fields: [open("extra", "date"), open("premium", "string")] },
      [{ field: "premium", type: "money" }],
    );
    expect(read?.expected).toEqual([
      { field: "premium", type: "money" },
      { field: "extra", type: "date" },
    ]);
  });

  it("drops a field the model added only to say it is missing", () => {
    const read = readOpenAnswer(
      {
        fields: [
          open("made_up", "string", null),
          open("asked", "string", null),
        ],
      },
      [{ field: "asked", type: "string" }],
    );
    expect(read?.expected.map((f) => f.field)).toEqual(["asked"]);
    expect(read?.output.fields.map((f) => f.field)).toEqual(["asked"]);
  });

  it("stops at the limit", () => {
    const many = Array.from({ length: MAX_OPEN_FIELDS + 5 }, (_, i) =>
      open(`f${i}`, "string"),
    );
    expect(readOpenAnswer({ fields: many }, [])?.expected).toHaveLength(
      MAX_OPEN_FIELDS,
    );
  });

  it("is null when a field has no type", () => {
    expect(
      readOpenAnswer(
        { fields: [{ field: "a", value: "x", evidence: "x", reason: null }] },
        [],
      ),
    ).toBeNull();
  });
});
