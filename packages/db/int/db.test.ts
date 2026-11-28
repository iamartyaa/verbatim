import type { ResolvedValue } from "@verbatim/core";
import { afterAll, beforeEach, expect, test, vi } from "vitest";
import { prisma } from "../src/client.js";
import { listDocuments } from "../src/documents.js";
import {
  type Claim,
  claimVersion,
  createDocument,
  createVersion,
  failVersion,
  finishVersion,
  loadPreviousValues,
  retryVersion,
  sweep,
} from "../src/pipeline.js";
import {
  addReview,
  addValue,
  getDocument,
  getProgress,
  getVersionFile,
} from "../src/queries.js";

// Against a real Postgres at DATABASE_URL, with the migrations applied.
// The three review helpers in core are written in another lane; these tests inline them
// (as spec section 4 defines them) so they test this package only.
vi.mock("@verbatim/core", async (importOriginal) => {
  type Review = {
    action: "approve" | "correct";
    carriedFromReviewId?: string | null;
    correctedValue?: string | null;
  } | null;
  return {
    ...(await importOriginal<object>()),
    reviewState: (r: Review) =>
      !r
        ? "pending"
        : r.carriedFromReviewId
          ? "carried_over"
          : r.action === "approve"
            ? "approved"
            : "corrected",
    effectiveValue: (value: string | null, r: Review) =>
      r?.action === "correct" ? (r.correctedValue ?? null) : value,
    countProgress: (states: string[]) => {
      const n = (s: string) => states.filter((x) => x === s).length;
      return {
        total: states.length,
        pending: n("pending"),
        approved: n("approved"),
        corrected: n("corrected"),
        carried_over: n("carried_over"),
      };
    },
  };
});

const PDF = Buffer.from("%PDF-1.4 test");
const ATTEMPT = { model: "fake", prompt: "p", rawResponse: "{}" };

beforeEach(async () => {
  await prisma.$executeRawUnsafe(
    "TRUNCATE documents, document_versions, extraction_attempts, extracted_values, reviews CASCADE",
  );
});
afterAll(() => prisma.$disconnect());

function upload() {
  return createDocument({
    type: "invoice",
    title: "Invoice",
    fileName: "a.pdf",
    fileBytes: PDF,
  });
}

function value(
  field: string,
  v: string | null,
  extra: Partial<ResolvedValue> = {},
): ResolvedValue {
  return {
    field,
    fieldType: "string",
    value: v,
    evidence: v,
    evidenceStart: v ? 0 : null,
    evidenceEnd: v ? v.length : null,
    gapReason: v ? null : "Not stated.",
    change: "new",
    previousValueId: null,
    carriedReview: null,
    ...extra,
  };
}

async function claimed(versionId: string): Promise<Claim> {
  const claim = await claimVersion(versionId);
  if (!claim) throw new Error("claim failed");
  return claim;
}

async function expireLease(versionId: string) {
  await prisma.$executeRaw`UPDATE document_versions
    SET lease_expires_at = now() - interval '1 second' WHERE id = ${versionId}::uuid`;
}

const status = async (id: string) =>
  (await prisma.documentVersion.findUniqueOrThrow({ where: { id } })).status;

test("createDocument makes a doc- id and a queued version 1", async () => {
  const { documentId, version, versionId } = await upload();
  expect(documentId).toMatch(/^doc-[a-z0-9]{8}$/);
  expect(version).toBe(1);
  expect(await status(versionId)).toBe("queued");
  const file = await getVersionFile(documentId, 1);
  expect(file?.fileBytes.equals(PDF)).toBe(true);
  expect(await getVersionFile(documentId, 2)).toBeNull();
});

test("createVersion numbers max + 1, also for two at once", async () => {
  const { documentId } = await upload();
  const both = await Promise.all([
    createVersion(documentId, { fileName: "b.pdf", fileBytes: PDF }),
    createVersion(documentId, { fileName: "c.pdf", fileBytes: PDF }),
  ]);
  expect(both.map((b) => b?.version).sort()).toEqual([2, 3]);
  expect(
    (await createVersion(documentId, { fileName: "d.pdf", fileBytes: PDF }))
      ?.version,
  ).toBe(4);
  expect(
    await createVersion("doc-missing", { fileName: "x.pdf", fileBytes: PDF }),
  ).toBeNull();
});

test("two concurrent claims: exactly one wins", async () => {
  const { versionId, documentId } = await upload();
  const [a, b] = await Promise.all([
    claimVersion(versionId),
    claimVersion(versionId),
  ]);
  const winners = [a, b].filter((c) => c !== null);
  expect(winners).toHaveLength(1);
  expect(winners[0]).toMatchObject({
    versionId,
    documentId,
    documentType: "invoice",
    version: 1,
    attempt: 1,
  });
  expect(winners[0]?.fileBytes.equals(PDF)).toBe(true);
  expect(await status(versionId)).toBe("extracting");
});

test("version 2 waits while version 1 is queued or extracting", async () => {
  const v1 = await upload();
  const v2 = await createVersion(v1.documentId, {
    fileName: "b.pdf",
    fileBytes: PDF,
  });
  if (!v2) throw new Error("no v2");
  expect(await claimVersion(v2.versionId)).toBeNull();
  const c1 = await claimed(v1.versionId);
  expect(await claimVersion(v2.versionId)).toBeNull();
  expect(
    await finishVersion(c1, { parsedText: "t", values: [], attempt: ATTEMPT }),
  ).toBe(true);
  expect(await claimVersion(v2.versionId)).not.toBeNull();
});

test("version 2 can be claimed once version 1 failed", async () => {
  const v1 = await upload();
  const v2 = await createVersion(v1.documentId, {
    fileName: "b.pdf",
    fileBytes: PDF,
  });
  if (!v2) throw new Error("no v2");
  await failVersion(await claimed(v1.versionId), { error: "bad" });
  expect(await claimVersion(v2.versionId)).not.toBeNull();
});

test("finishVersion writes values, carried reviews, attempt and text", async () => {
  const v1 = await upload();
  const c1 = await claimed(v1.versionId);
  await finishVersion(c1, {
    parsedText: "INV-1 Acme",
    values: [value("invoice_number", "INV-1"), value("vendor_name", "Acme")],
    attempt: ATTEMPT,
  });
  const prev = await loadPreviousValues(v1.documentId, 2);
  const inv = prev?.find((p) => p.field === "invoice_number");
  if (!inv) throw new Error("no previous value");
  const approved = await addReview(inv.id, { action: "approve" });
  if (typeof approved === "string") throw new Error(approved);

  const v2 = await createVersion(v1.documentId, {
    fileName: "b.pdf",
    fileBytes: PDF,
  });
  if (!v2) throw new Error("no v2");
  const c2 = await claimed(v2.versionId);
  const ok = await finishVersion(c2, {
    parsedText: "INV-1 Acme v2",
    values: [
      value("invoice_number", "INV-1", {
        change: "unchanged",
        previousValueId: inv.id,
        carriedReview: {
          id: approved.review?.id ?? "",
          action: "approve",
          correctedValue: null,
          note: null,
        },
      }),
    ],
    attempt: ATTEMPT,
  });
  expect(ok).toBe(true);

  const row = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: v2.versionId },
    include: {
      values: { include: { reviews: true } },
      extractionAttempts: true,
    },
  });
  expect(row.status).toBe("extracted");
  expect(row.extractedAt).not.toBeNull();
  expect(row.leaseExpiresAt).toBeNull();
  expect(row.parsedText).toBe("INV-1 Acme v2");
  expect(row.extractionAttempts.map((a) => a.attempt)).toEqual([1]);
  expect(row.values).toHaveLength(1);
  expect(row.values[0]?.reviews[0]?.carriedFromReviewId).toBe(
    approved.review?.id,
  );
});

test("a stale claim is fenced out and writes nothing", async () => {
  const { versionId } = await upload();
  const old = await claimed(versionId);
  await expireLease(versionId);
  expect((await sweep()).requeued).toBe(1);
  const fresh = await claimed(versionId);
  expect(fresh.attempt).toBe(2);

  const result = {
    parsedText: "old",
    values: [value("a", "x")],
    attempt: ATTEMPT,
  };
  expect(await finishVersion(old, result)).toBe(false);
  expect(await failVersion(old, { error: "late", attempt: ATTEMPT })).toBe(
    false,
  );
  expect(await prisma.extractedValue.count()).toBe(0);
  expect(await prisma.extractionAttempt.count()).toBe(0);
  expect(await status(versionId)).toBe("extracting");

  expect(await finishVersion(fresh, result)).toBe(true);
  // extracted is final: the same claim cannot finish twice.
  expect(await finishVersion(fresh, result)).toBe(false);
  expect(await prisma.extractedValue.count()).toBe(1);
});

test("failVersion, then retryVersion, then a second try extracts", async () => {
  const { documentId, versionId } = await upload();
  expect(await retryVersion(documentId)).toBe("not_failed");
  expect(await retryVersion("doc-missing")).toBe("not_found");

  const c1 = await claimed(versionId);
  expect(
    await failVersion(c1, {
      error: "LLM said 401",
      parsedText: "text",
      attempt: ATTEMPT,
    }),
  ).toBe(true);
  let row = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: versionId },
  });
  expect(row).toMatchObject({
    status: "failed",
    error: "LLM said 401",
    parsedText: "text",
  });

  expect(await retryVersion(documentId)).toEqual({ versionId });
  row = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: versionId },
  });
  expect(row).toMatchObject({ status: "queued", attempts: 0, error: null });
  expect(await retryVersion(documentId)).toBe("not_failed");

  // attempts restarted at 1; the log row still gets a fresh number.
  const c2 = await claimed(versionId);
  expect(c2.attempt).toBe(1);
  expect(
    await finishVersion(c2, {
      parsedText: "text",
      values: [],
      attempt: ATTEMPT,
    }),
  ).toBe(true);
  const attempts = await prisma.extractionAttempt.findMany({
    orderBy: { attempt: "asc" },
  });
  expect(attempts.map((a) => [a.attempt, a.error])).toEqual([
    [1, "LLM said 401"],
    [2, null],
  ]);
});

test("sweep re-queues, fails at 3 attempts, and lists queued ids oldest first", async () => {
  const a = await upload();
  const b = await upload();
  const c = await upload();
  await claimed(a.versionId);
  await expireLease(a.versionId);
  await claimed(b.versionId);
  await prisma.documentVersion.update({
    where: { id: b.versionId },
    data: { attempts: 3 },
  });
  await expireLease(b.versionId);

  expect(await sweep()).toEqual({
    requeued: 1,
    failed: 1,
    queuedVersionIds: [a.versionId, c.versionId],
  });
  const failed = await prisma.documentVersion.findUniqueOrThrow({
    where: { id: b.versionId },
  });
  expect(failed.error).toBe("Worker stopped 3 times while extracting");
  // Safe to repeat: nothing left to move.
  expect((await sweep()).requeued).toBe(0);
});

test("getDocument, addReview and progress across two versions", async () => {
  const v1 = await upload();
  await finishVersion(await claimed(v1.versionId), {
    parsedText: "v1 text",
    values: [
      value("total_amount", "100"),
      value("invoice_number", "INV-1"),
      value("vendor_name", null),
    ],
    attempt: ATTEMPT,
  });
  const d1 = await getDocument(v1.documentId);
  if (!d1) throw new Error("no doc");
  // expected-fields.json order, not insertion order.
  expect(d1.values.map((v) => v.field)).toEqual([
    "invoice_number",
    "vendor_name",
    "total_amount",
  ]);
  const [inv, , total] = d1.values;
  if (!inv || !total) throw new Error("missing values");

  expect(await addReview("not-a-uuid", { action: "approve" })).toBe(
    "not_found",
  );
  expect(
    await addReview("00000000-0000-0000-0000-000000000000", {
      action: "approve",
    }),
  ).toBe("not_found");
  await addReview(total.id, { action: "approve" });
  const corrected = await addReview(total.id, {
    action: "correct",
    value: "120",
    note: "typo",
  });
  // The newest review wins.
  expect(corrected).toMatchObject({
    state: "corrected",
    value: "100",
    effective_value: "120",
    review: { action: "correct", corrected_value: "120", note: "typo" },
  });
  await addReview(inv.id, { action: "approve" });
  expect(await getProgress(v1.documentId)).toEqual({
    total: 3,
    pending: 1,
    approved: 1,
    corrected: 1,
    carried_over: 0,
  });

  const v2 = await createVersion(v1.documentId, {
    fileName: "b.pdf",
    fileBytes: PDF,
  });
  if (!v2) throw new Error("no v2");
  // Before v2 is extracted, the current version is v2 with nothing in it.
  expect(await getProgress(v1.documentId)).toEqual({
    total: 0,
    pending: 0,
    approved: 0,
    corrected: 0,
    carried_over: 0,
  });
  // But version 1 is still the newest EXTRACTED version, so it still takes reviews: a queued
  // or failed upload must not stop the reviewer working on what is already there.
  expect((await getDocument(v1.documentId, 1))?.reviewable_version).toBe(1);
  expect(await addReview(inv.id, { action: "approve" })).toMatchObject({
    state: "approved",
  });

  await finishVersion(await claimed(v2.versionId), {
    parsedText: "v2 text",
    values: [
      value("invoice_number", "INV-1", {
        change: "unchanged",
        previousValueId: inv.id,
        carriedReview: {
          id: "00000000-0000-0000-0000-000000000001",
          action: "approve",
          correctedValue: null,
          note: null,
        },
      }),
      value("total_amount", "130", {
        change: "changed",
        previousValueId: total.id,
      }),
    ],
    attempt: ATTEMPT,
  });

  const d2 = await getDocument(v1.documentId);
  expect(d2).toMatchObject({
    version: 2,
    current_version: 2,
    reviewable_version: 2,
    parsed_text: "v2 text",
  });
  // Now that version 2 is extracted it takes over, and version 1 is read-only history.
  expect(await addReview(inv.id, { action: "approve" })).toBe("not_current");
  expect(d2?.versions.map((v) => [v.version, v.status])).toEqual([
    [1, "extracted"],
    [2, "extracted"],
  ]);
  const newTotal = d2?.values.find((v) => v.field === "total_amount");
  expect(newTotal).toMatchObject({
    change: "changed",
    state: "pending",
    previous: {
      version: 1,
      value: "100",
      evidence: "100",
      review: { action: "correct", corrected_value: "120" },
    },
  });
  expect(d2?.values.find((v) => v.field === "invoice_number")?.state).toBe(
    "carried_over",
  );
  expect(d2?.progress).toEqual({
    total: 2,
    pending: 1,
    approved: 0,
    corrected: 0,
    carried_over: 1,
  });

  const old = await getDocument(v1.documentId, 1);
  expect(old).toMatchObject({
    version: 1,
    current_version: 2,
    parsed_text: "v1 text",
  });
  expect(old?.values).toHaveLength(3);
  expect(await getDocument(v1.documentId, 9)).toBeNull();
  expect(await getDocument("doc-missing")).toBeNull();

  const [summary] = await listDocuments();
  expect(summary).toMatchObject({
    version: 2,
    status: "extracted",
    progress: d2?.progress,
  });
});

test("addValue: a gap plus a correction, on the version that takes reviews", async () => {
  const added = {
    field: "Payment terms",
    type: "string",
    value: "Net 30",
  } as const;
  expect(await addValue("doc-missing", added)).toBe("not_found");

  const v1 = await upload();
  // Nothing is extracted yet, so there is no text to check a quote against.
  expect(await addValue(v1.documentId, added)).toBe("not_ready");

  await finishVersion(await claimed(v1.versionId), {
    parsedText: "INVOICE\nPayment Terms:   Net 30\nTotal: 100",
    values: [value("total_amount", "100")],
    attempt: ATTEMPT,
  });

  const made = await addValue(v1.documentId, {
    ...added,
    // Spacing differs from the text; the quote check ignores runs of spaces, as for the model.
    evidence: "Payment Terms: Net 30",
    note: "Clause 2",
  });
  // The LLM's own value stays empty; what was typed is the first review, a correction.
  expect(made).toMatchObject({
    field: "payment_terms",
    value: null,
    effective_value: "Net 30",
    evidence: "Payment Terms:   Net 30",
    state: "corrected",
    review: { action: "correct", corrected_value: "Net 30", note: "Clause 2" },
  });
  expect(await getProgress(v1.documentId)).toMatchObject({
    total: 2,
    corrected: 1,
  });

  expect(
    await addValue(v1.documentId, { ...added, field: "payment_terms" }),
  ).toBe("exists");
  expect(
    await addValue(v1.documentId, {
      field: "pets",
      type: "string",
      value: "none",
      evidence: "no pets anywhere",
    }),
  ).toBe("bad_quote");
  expect(
    await addValue(v1.documentId, {
      field: "fee",
      type: "money",
      value: "lots",
    }),
  ).toBe("bad_value");
  expect(
    await addValue(v1.documentId, { field: "!!!", type: "string", value: "x" }),
  ).toBe("bad_name");

  // A newer upload that is not extracted yet does not close version 1.
  await createVersion(v1.documentId, { fileName: "b.pdf", fileBytes: PDF });
  expect(
    await addValue(v1.documentId, {
      field: "notes",
      type: "string",
      value: "late",
    }),
  ).toMatchObject({ field: "notes", state: "corrected" });
  expect((await getDocument(v1.documentId, 1))?.values).toHaveLength(3);
});

test("createVersion: five uploads at the same instant all get their own number", async () => {
  const v1 = await upload();
  const made = await Promise.all(
    Array.from({ length: 5 }, () =>
      createVersion(v1.documentId, { fileName: "b.pdf", fileBytes: PDF }),
    ),
  );
  expect(made.map((m) => m?.version).sort()).toEqual([2, 3, 4, 5, 6]);
});
