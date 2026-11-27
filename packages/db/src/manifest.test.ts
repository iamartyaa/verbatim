import { readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "vitest";
import { readSeedDocuments } from "./manifest.js";

test("the seed plan is the three manifest documents with their own ids", () => {
  expect(readSeedDocuments().map((d) => [d.id, d.type])).toEqual([
    ["doc-invoice-001", "invoice"],
    ["doc-lease-001", "lease"],
    ["doc-report-001", "market_report"],
  ]);
});

test("only version 1 is seeded, never the invoice's version 2", () => {
  const files = readSeedDocuments().map((d) => path.basename(d.file));
  expect(files).toEqual([
    "invoice-001.pdf",
    "lease-excerpt-001.pdf",
    "market-report-excerpt-001.pdf",
  ]);
});

test("every seeded file is a real PDF on disk", () => {
  for (const document of readSeedDocuments()) {
    expect(readFileSync(document.file).subarray(0, 4).toString()).toBe("%PDF");
  }
});
