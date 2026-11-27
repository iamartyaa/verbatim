import { describe, expect, it } from "vitest";
import { findEvidence } from "./evidence.js";
import { INVOICE_V1, LEASE, MARKET_REPORT } from "./fixture-text.js";

describe("findEvidence", () => {
  it("finds a true quote and returns its offsets", () => {
    const match = findEvidence("Invoice Number: INV-2025-0847", INVOICE_V1);
    expect(match?.text).toBe("Invoice Number: INV-2025-0847");
    expect(INVOICE_V1.slice(match?.start ?? 0, match?.end ?? 0)).toBe(
      "Invoice Number: INV-2025-0847",
    );
  });

  it("finds a quote that wraps over two lines, and returns the document's line break", () => {
    const match = findEvidence("twenty-four (24) months", LEASE);
    expect(match?.text).toBe("twenty-four (24)\nmonths");
  });

  it("finds a quote whose spacing differs from the document", () => {
    // The printed invoice shows a wide gap; the model may copy it, the parser does not keep it.
    const match = findEvidence("Total Due:        $5,230.29", INVOICE_V1);
    expect(match?.text).toBe("Total Due: $5,230.29");
  });

  it("ignores spaces around the quote", () => {
    expect(
      findEvidence("  Reporting Period: Q3 2025 \n", MARKET_REPORT)?.text,
    ).toBe("Reporting Period: Q3 2025");
  });

  it("does not match a made-up digit", () => {
    expect(findEvidence("Total Due: $5,280.29", INVOICE_V1)).toBeNull();
  });

  it("does not match a quote with fewer than 3 non-space characters", () => {
    // "4B" is in the lease ("Unit 4B") but is too short to prove anything.
    expect(LEASE.includes("4B")).toBe(true);
    expect(findEvidence("4B", LEASE)).toBeNull();
    expect(findEvidence("   ", LEASE)).toBeNull();
    expect(findEvidence("", LEASE)).toBeNull();
  });

  it("treats regex characters in the quote as plain text", () => {
    expect(findEvidence("$5,230.29", INVOICE_V1)?.text).toBe("$5,230.29");
    expect(findEvidence("(24)", LEASE)?.text).toBe("(24)");
    expect(findEvidence("Sales Tax (8.625%):", INVOICE_V1)).not.toBeNull();
    // "." must not match any character: this would match if the dot were left unescaped.
    expect(findEvidence("$5,230x29", INVOICE_V1)).toBeNull();
  });
});
