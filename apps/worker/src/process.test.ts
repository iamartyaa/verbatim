import type {
  CheckedValue,
  ExtractionOutput,
  ResolvedValue,
} from "@verbatim/core";
import type { Claim } from "@verbatim/db";
import { describe, expect, it, vi } from "vitest";
import type { LlmClient } from "./llm.js";
import {
  BAD_SHAPE,
  buildPrompt,
  type Deps,
  NO_KEY,
  NO_TEXT,
  PARSE_TOO_SLOW,
  processVersion,
  STORE_FAILED,
} from "./process.js";

// processVersion with every collaborator faked: these tests check the order of the steps
// and what lands in finish or fail, not the checks themselves (core tests those).

const claim: Claim = {
  versionId: "v-1",
  documentId: "doc-1",
  documentType: "invoice",
  version: 2,
  attempt: 1,
  fileBytes: Buffer.from("%PDF"),
};
const TEXT = "Invoice Number: INV-1";
const output: ExtractionOutput = {
  fields: [
    {
      field: "invoice_number",
      value: "INV-1",
      evidence: "Invoice Number: INV-1",
      reason: null,
    },
  ],
};
const checked: CheckedValue[] = [
  {
    field: "invoice_number",
    fieldType: "string",
    value: "INV-1",
    evidence: "Invoice Number: INV-1",
    evidenceStart: 0,
    evidenceEnd: 21,
    gapReason: null,
  },
];
const resolved: ResolvedValue[] = [
  { ...checked[0]!, change: "new", previousValueId: null, carriedReview: null },
];

function llm(extract: LlmClient["extract"]): LlmClient {
  return { model: "test-model", extract: vi.fn(extract) };
}

function makeDeps(overrides: Partial<Deps> = {}) {
  const deps = {
    claimVersion: vi.fn(async () => claim),
    loadPreviousValues: vi.fn(async () => null),
    finishVersion: vi.fn(async () => true),
    failVersion: vi.fn(async () => true),
    readExpectedFields: () => ({
      invoice: [{ field: "invoice_number", type: "string" as const }],
    }),
    checkExtraction: vi.fn(() => checked),
    carryOver: vi.fn(() => resolved),
    parsePdf: vi.fn(async () => TEXT),
    getLlm: () =>
      llm(async () => ({ ok: true, output, rawResponse: '{"raw":1}' })),
    leaseSeconds: 90,
    ...overrides,
  } satisfies Deps;
  return deps;
}

describe("processVersion", () => {
  it("success: checks, carries over and finishes with the attempt log", async () => {
    const deps = makeDeps();
    await processVersion("v-1", deps);

    expect(deps.claimVersion).toHaveBeenCalledWith("v-1", 90);
    expect(deps.checkExtraction).toHaveBeenCalledWith(
      [{ field: "invoice_number", type: "string" }],
      output,
      TEXT,
    );
    expect(deps.loadPreviousValues).toHaveBeenCalledWith("doc-1", 2);
    expect(deps.carryOver).toHaveBeenCalledWith(null, checked, TEXT);
    expect(deps.failVersion).not.toHaveBeenCalled();

    const [finishClaim, result] = vi.mocked(deps.finishVersion).mock.calls[0]!;
    expect(finishClaim).toBe(claim);
    expect(result.parsedText).toBe(TEXT);
    expect(result.values).toBe(resolved);
    expect(result.attempt.model).toBe("test-model");
    expect(result.attempt.rawResponse).toBe('{"raw":1}');
    // The full prompt: the rules, the field list and the document text.
    expect(result.attempt.prompt).toContain("character for character");
    expect(result.attempt.prompt).toContain("- invoice_number (string)");
    expect(result.attempt.prompt).toContain(TEXT);
  });

  it("not claimed: does nothing at all", async () => {
    const deps = makeDeps({ claimVersion: vi.fn(async () => null) });
    // False tells the worker not to ring again for a version it could not claim.
    await expect(processVersion("v-1", deps)).resolves.toBe(false);
    expect(deps.parsePdf).not.toHaveBeenCalled();
    expect(deps.finishVersion).not.toHaveBeenCalled();
    expect(deps.failVersion).not.toHaveBeenCalled();
  });

  it("no text: fails with the scanned-PDF reason and never calls the LLM", async () => {
    const getLlm = vi.fn(() => null);
    const deps = makeDeps({ parsePdf: vi.fn(async () => " \n\t "), getLlm });
    await processVersion("v-1", deps);
    expect(deps.failVersion).toHaveBeenCalledWith(claim, { error: NO_TEXT });
    expect(getLlm).not.toHaveBeenCalled();
  });

  it("no key: fails with the hint and keeps the parsed text", async () => {
    const deps = makeDeps({ getLlm: () => null });
    await processVersion("v-1", deps);
    expect(deps.failVersion).toHaveBeenCalledWith(claim, {
      error: NO_KEY,
      parsedText: TEXT,
    });
    expect(deps.finishVersion).not.toHaveBeenCalled();
  });

  it("LLM throws: fails with its message and the prompt in the attempt log", async () => {
    const deps = makeDeps({
      getLlm: () =>
        llm(async () => {
          throw new Error("Fake LLM failure");
        }),
    });
    await processVersion("v-1", deps);
    const [, failure] = vi.mocked(deps.failVersion).mock.calls[0]!;
    expect(failure.error).toBe("Fake LLM failure");
    expect(failure.parsedText).toBe(TEXT);
    expect(failure.attempt?.model).toBe("test-model");
    expect(failure.attempt?.prompt).toContain(TEXT);
    expect(failure.attempt?.rawResponse).toBeNull();
    expect(deps.finishVersion).not.toHaveBeenCalled();
  });

  it("refusal: fails with the reason and keeps the raw response", async () => {
    const deps = makeDeps({
      getLlm: () =>
        llm(async () => ({
          ok: false,
          error: "The model refused this document.",
          rawResponse: '{"stop_reason":"refusal"}',
        })),
    });
    await processVersion("v-1", deps);
    const [, failure] = vi.mocked(deps.failVersion).mock.calls[0]!;
    expect(failure.error).toBe("The model refused this document.");
    expect(failure.attempt?.rawResponse).toBe('{"stop_reason":"refusal"}');
    expect(deps.checkExtraction).not.toHaveBeenCalled();
  });

  it("fenced out: a false from finish is logged, not thrown, and not turned into a failure", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const deps = makeDeps({ finishVersion: vi.fn(async () => false) });
    await expect(processVersion("v-1", deps)).resolves.toBe(true);
    expect(deps.failVersion).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("taken over"));
    warn.mockRestore();
  });

  it("fenced out on fail: a false from fail is logged, not thrown", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const deps = makeDeps({
      getLlm: () => null,
      failVersion: vi.fn(async () => false),
    });
    await expect(processVersion("v-1", deps)).resolves.toBe(true);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("taken over"));
    warn.mockRestore();
  });

  it("a PDF that takes too long to read: fails with a plain reason and the worker moves on", async () => {
    const deps = makeDeps({
      parsePdf: vi.fn(() => new Promise<string>(() => {})), // never answers
      parseLimitMs: 10,
    });
    await expect(processVersion("v-1", deps)).resolves.toBe(true);
    expect(deps.failVersion).toHaveBeenCalledWith(
      claim,
      expect.objectContaining({ error: PARSE_TOO_SLOW }),
    );
    expect(deps.finishVersion).not.toHaveBeenCalled();
  });

  it("the database fails during the save: a plain reason is stored, the real one is logged", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const deps = makeDeps({
      finishVersion: vi.fn(async () => {
        throw new Error("Can't reach database server at `postgres:5432`");
      }),
    });
    await processVersion("v-1", deps);
    const failure = vi.mocked(deps.failVersion).mock.calls[0]?.[1];
    expect(failure?.error).toBe(STORE_FAILED);
    // The LLM's answer is kept with the failure, so the call was not wasted for debugging.
    expect(failure?.attempt?.rawResponse).toBe('{"raw":1}');
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("Can't reach database server"),
    );
    error.mockRestore();
  });

  it("the database is still down when the failure is recorded: no throw, left for the sweeper", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const down = async () => {
      throw new Error("Connection terminated");
    };
    const deps = makeDeps({
      finishVersion: vi.fn(down),
      failVersion: vi.fn(down),
    });
    await expect(processVersion("v-1", deps)).resolves.toBe(true);
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining("left for the sweeper"),
    );
    error.mockRestore();
  });

  it("carries reviews made while the LLM was working: the previous values are read again before the save", async () => {
    const reviewedMeanwhile = [
      {
        id: "p1",
        field: "invoice_number",
        fieldType: "string" as const,
        value: "INV-1",
        evidence: "Invoice Number: INV-1",
        review: {
          id: "r1",
          action: "approve" as const,
          correctedValue: null,
          note: null,
        },
      },
    ];
    const first = [{ ...reviewedMeanwhile[0]!, review: null }];
    const loadPreviousValues = vi
      .fn()
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(reviewedMeanwhile);
    const deps = makeDeps({ loadPreviousValues });
    await processVersion("v-1", deps);
    expect(loadPreviousValues).toHaveBeenCalledTimes(2);
    expect(deps.carryOver).toHaveBeenCalledWith(
      reviewedMeanwhile,
      checked,
      TEXT,
    );
  });

  it("asks again for a field the last version had outside the list", async () => {
    const extract = vi.fn(async () => ({
      ok: true as const,
      output,
      rawResponse: "{}",
    }));
    const deps = makeDeps({
      loadPreviousValues: vi.fn(async () => [
        {
          id: "p1",
          field: "payment_terms",
          fieldType: "string" as const,
          value: null,
          evidence: null,
          review: null,
        },
      ]),
      getLlm: () => ({ model: "test-model", extract }),
    });
    await processVersion("v-1", deps);

    const asked = [
      { field: "invoice_number", type: "string" },
      { field: "payment_terms", type: "string" },
    ];
    expect(extract).toHaveBeenCalledWith(
      expect.objectContaining({ fields: asked, open: false }),
    );
    expect(deps.checkExtraction).toHaveBeenCalledWith(asked, output, TEXT);
  });

  describe('the "other" type', () => {
    const other: Claim = { ...claim, documentType: "other" };
    const openOutput = {
      fields: [
        {
          field: "Policy No.",
          type: "string",
          value: "P-9",
          evidence: "Policy No. P-9",
          reason: null,
        },
      ],
    };

    it("lets the model pick the fields, then checks them like any others", async () => {
      const extract = vi.fn(async () => ({
        ok: true as const,
        output: openOutput,
        rawResponse: "{}",
      }));
      const deps = makeDeps({
        claimVersion: vi.fn(async () => other),
        getLlm: () => ({ model: "test-model", extract }),
      });
      await processVersion("v-1", deps);

      expect(extract).toHaveBeenCalledWith(
        expect.objectContaining({ fields: [], open: true }),
      );
      // The model's name is tidied, and its field becomes the list to check against.
      expect(deps.checkExtraction).toHaveBeenCalledWith(
        [{ field: "policy_no", type: "string" }],
        {
          fields: [
            { ...openOutput.fields[0], type: undefined, field: "policy_no" },
          ],
        },
        TEXT,
      );
      expect(deps.finishVersion).toHaveBeenCalled();
    });

    it("fails when the answer has no types", async () => {
      const deps = makeDeps({ claimVersion: vi.fn(async () => other) });
      await processVersion("v-1", deps);
      expect(deps.failVersion).toHaveBeenCalledWith(
        other,
        expect.objectContaining({ error: BAD_SHAPE }),
      );
      expect(deps.finishVersion).not.toHaveBeenCalled();
    });

    it("has its own prompt, which says what a key value is", () => {
      const first = buildPrompt([], "text", true);
      expect(first.system).toContain("you choose the fields");
      expect(first.user).toContain("Choose the key values yourself");
      const next = buildPrompt(
        [{ field: "policy_no", type: "string" }],
        "text",
        true,
      );
      expect(next.user).toContain(
        "Fields to keep, with these exact names:\n- policy_no (string)",
      );
      // The listed types are untouched.
      expect(buildPrompt([], "text").system).not.toContain("you choose");
    });
  });
});
