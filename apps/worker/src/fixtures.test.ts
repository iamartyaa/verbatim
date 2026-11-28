import { readFileSync } from "node:fs";
import path from "node:path";
import {
  checkExtraction,
  type ExpectedField,
  readOpenAnswer,
} from "@verbatim/core";
import { afterEach, describe, expect, it } from "vitest";
import { fakeLlm } from "./llm.js";
import { buildPrompt, parsePdf } from "./process.js";

// unpdf on the four real fixtures, then the fake LLM on what it gives. The spec's
// "try unpdf on all four fixtures" step. What unpdf gives: one \n per PDF line, the
// table's column gaps collapsed to single spaces, no leading or trailing blanks.

const FIXTURES = path.join(import.meta.dirname, "../../../fixtures");
const expected: Record<string, ExpectedField[]> = JSON.parse(
  readFileSync(path.join(FIXTURES, "expected-fields.json"), "utf8"),
);

const parse = (file: string) =>
  parsePdf(readFileSync(path.join(FIXTURES, "documents", file)));
const collapse = (text: string) => text.replace(/\s+/g, " ");

async function extract(type: string, text: string) {
  const fields = expected[type] ?? [];
  const answer = await fakeLlm().extract({
    ...buildPrompt(fields, text),
    documentText: text,
    fields,
  });
  if (!answer.ok) throw new Error(answer.error);
  return Object.fromEntries(answer.output.fields.map((f) => [f.field, f]));
}

afterEach(() => {
  delete process.env.FAKE_LLM_BAD_QUOTE;
  delete process.env.FAKE_LLM_FAIL;
});

describe("unpdf on the fixtures", () => {
  it("invoice v1", async () => {
    const text = await parse("invoice-001.pdf");
    expect(text.startsWith("MERIDIAN OFFICE SUPPLIES LLC\n")).toBe(true);
    expect(text).toContain("Invoice Number: INV-2025-0847\nIssue Date:");
    expect(text).toContain("Total Due: $5,230.29");
    // Table columns come out separated by one space, not by the PDF's gaps.
    expect(text).toContain("Standing desk, model SD-400 4 $589.00 $2,356.00");
  });

  it("invoice v2", async () => {
    const text = collapse(await parse("invoice-001.v2.pdf"));
    expect(text).toContain("Invoice Number: INV-2025-0847");
    expect(text).toContain("Due Date: 2025-11-13");
    expect(text).toContain("Total Due: $6,126.45");
  });

  it("lease: the term wraps over two lines", async () => {
    const text = await parse("lease-excerpt-001.pdf");
    expect(text).toContain("twenty-four (24)\nmonths");
    expect(collapse(text)).toContain("twenty-four (24) months");
    expect(text).toContain('Dana Okafor ("Tenant")');
  });

  it("market report", async () => {
    const text = collapse(await parse("market-report-excerpt-001.pdf"));
    expect(text).toContain("Reporting Period: Q3 2025");
    expect(text).toContain("vacancy rate declined to 4.2%");
    expect(text).not.toMatch(/median household income/i);
  });
});

describe("fake LLM on the parsed fixtures", () => {
  it("invoice", async () => {
    const text = await parse("invoice-001.pdf");
    const f = await extract("invoice", text);
    expect(f.invoice_number?.value).toBe("INV-2025-0847");
    expect(f.issue_date?.value).toBe("2025-09-14");
    expect(f.due_date?.value).toBe("2025-10-14");
    expect(f.vendor_name?.value).toBe("MERIDIAN OFFICE SUPPLIES LLC");
    expect(f.total_amount?.value).toBe("5230.29");
    // Every quote really is in the text.
    for (const field of Object.values(f)) {
      expect(text).toContain(field.evidence);
    }
  });

  it("lease", async () => {
    const text = await parse("lease-excerpt-001.pdf");
    const f = await extract("lease", text);
    expect(f.tenant_name?.value).toBe("Dana Okafor");
    expect(f.monthly_rent?.value).toBe("2350.00");
    expect(f.security_deposit?.value).toBe("3525.00");
    expect(f.lease_start?.value).toBe("2025-03-01");
    expect(f.term_months?.value).toBe("24");
    expect(f.term_months?.evidence).toBe("(24)\nmonths");
  });

  it("market report, with the income as a gap", async () => {
    const text = await parse("market-report-excerpt-001.pdf");
    const f = await extract("market_report", text);
    expect(f.report_quarter?.value).toBe("Q3 2025");
    expect(f.market_area?.value).toBe("Eastport-Harborview Submarket");
    expect(f.vacancy_rate?.value).toBe("4.2");
    expect(f.average_rent_1br?.value).toBe("1985");
    expect(f.year_over_year_rent_growth?.value).toBe("3.8");
    expect(f.median_household_income).toEqual({
      field: "median_household_income",
      value: null,
      evidence: null,
      reason: "The fake model found nothing.",
    });
  });

  it("FAKE_LLM_BAD_QUOTE returns a quote that is not in the text", async () => {
    process.env.FAKE_LLM_BAD_QUOTE = "total_amount";
    const text = await parse("invoice-001.pdf");
    const f = await extract("invoice", text);
    expect(f.total_amount?.value).toBe("5230.29");
    expect(text).not.toContain(f.total_amount?.evidence);

    // And the real evidence check turns it into a gap.
    const total = checkExtraction(
      [{ field: "total_amount", type: "money" }],
      { fields: [f.total_amount!] },
      text,
    )[0];
    expect(total?.value).toBeNull();
    expect(total?.gapReason).toBe(
      "The quote was not found in the document text.",
    );
  });

  it("FAKE_LLM_FAIL throws", async () => {
    process.env.FAKE_LLM_FAIL = "1";
    await expect(extract("invoice", "x")).rejects.toThrow("Fake LLM failure");
  });

  it('open mode, for the "other" type: picks a field, keeps the asked ones, passes the checks', async () => {
    const text = await parse("lease-excerpt-001.pdf");
    const asked: ExpectedField[] = [{ field: "monthly_rent", type: "money" }];
    const answer = await fakeLlm().extract({
      ...buildPrompt(asked, text, true),
      documentText: text,
      fields: asked,
      open: true,
    });
    if (!answer.ok) throw new Error(answer.error);
    const read = readOpenAnswer(answer.output, asked);
    expect(read?.expected).toEqual([
      { field: "monthly_rent", type: "money" },
      { field: "first_line", type: "string" },
    ]);
    const checked = checkExtraction(read!.expected, read!.output, text);
    expect(checked.map((v) => [v.field, v.value, v.gapReason])).toEqual([
      ["monthly_rent", "2350.00", null],
      ["first_line", "RESIDENTIAL LEASE AGREEMENT (EXCERPT)", null],
    ]);
  });
});
