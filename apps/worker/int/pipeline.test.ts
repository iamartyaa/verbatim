import { readFileSync } from "node:fs";
import path from "node:path";
import { carryOver, checkExtraction } from "@verbatim/core";
import {
  claimVersion,
  createDocument,
  createVersion,
  failVersion,
  finishVersion,
  loadPreviousValues,
  prisma,
  readExpectedFields,
  retryVersion,
  sweep,
} from "@verbatim/db";
import { Redis } from "ioredis";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { llmFromEnv } from "../src/llm.js";
import { type Deps, parsePdf, processVersion } from "../src/process.js";
import { startWorker } from "../src/worker.js";

// The five pipeline tests from docs/spec.md section 11, against real Postgres and Redis
// (DATABASE_URL, REDIS_URL) with the fake LLM. Run with `pnpm test:int`, one file at a time.

const REDIS_URL = process.env.REDIS_URL ?? "redis://localhost:6379";
const FIXTURES = path.join(import.meta.dirname, "../../../fixtures/documents");
const redis = new Redis(REDIS_URL, { maxRetriesPerRequest: null });

const deps: Deps = {
  claimVersion,
  loadPreviousValues,
  finishVersion,
  failVersion,
  readExpectedFields,
  checkExtraction,
  carryOver,
  parsePdf,
  getLlm: llmFromEnv,
  leaseSeconds: 90,
};

let running: ReturnType<typeof startWorker> | null = null;
function start() {
  running = startWorker({ redisUrl: REDIS_URL, sweep, sweepSeconds: 1, deps });
  return running;
}

function upload(file = "invoice-001.pdf") {
  return createDocument({
    type: "invoice",
    title: "Office supplies",
    fileName: file,
    fileBytes: readFileSync(path.join(FIXTURES, file)),
  });
}

const version = (id: string) =>
  prisma.documentVersion.findUniqueOrThrow({ where: { id } });

async function waitFor(check: () => Promise<boolean>, ms = 20_000) {
  const until = Date.now() + ms;
  while (!(await check())) {
    if (Date.now() > until) throw new Error("timed out waiting");
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
const waitForStatus = (id: string, status: string) =>
  waitFor(async () => (await version(id)).status === status);

beforeEach(async () => {
  process.env.LLM_MODE = "fake";
  delete process.env.FAKE_LLM_FAIL;
  delete process.env.FAKE_LLM_DELAY_MS;
  await prisma.$executeRawUnsafe(
    "TRUNCATE documents, document_versions, extraction_attempts, extracted_values, reviews CASCADE",
  );
  await redis.flushdb();
});

afterEach(async () => {
  await running?.close();
  running = null;
});

afterAll(async () => {
  redis.disconnect();
  await prisma.$disconnect();
});

// The waits below can take a few seconds each; the default 5 second limit is too tight.
describe("pipeline", { timeout: 30_000 }, () => {
  it("two runs of one version leave the values exactly once", async () => {
    process.env.FAKE_LLM_DELAY_MS = "300";
    const { versionId } = await upload();
    // Both start before either finishes; the claim lets exactly one in.
    await Promise.all([
      processVersion(versionId, deps),
      processVersion(versionId, deps),
    ]);
    // And a late third run finds it extracted and does nothing.
    await processVersion(versionId, deps);

    const row = await version(versionId);
    expect(row.status).toBe("extracted");
    expect(row.attempts).toBe(1);
    expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(5);
    expect(await prisma.extractionAttempt.count({ where: { versionId } })).toBe(
      1,
    );
  });

  it("an LLM error gives failed with a reason, then Retry gives extracted", async () => {
    process.env.FAKE_LLM_FAIL = "1";
    const { documentId, versionId } = await upload();
    await processVersion(versionId, deps);

    let row = await version(versionId);
    expect(row.status).toBe("failed");
    expect(row.error).toBe("Fake LLM failure");
    const attempt = await prisma.extractionAttempt.findFirstOrThrow({
      where: { versionId },
    });
    expect(attempt.prompt).toContain("Invoice Number: INV-2025-0847");

    delete process.env.FAKE_LLM_FAIL;
    expect(await retryVersion(documentId)).toEqual({ versionId });
    await processVersion(versionId, deps);
    row = await version(versionId);
    expect(row.status).toBe("extracted");
    expect(row.error).toBeNull();
  });

  it("an expired lease is re-queued by the sweep and finishes; three expiries give failed", async () => {
    // A worker that claimed and died: a lease of 0 seconds is already over.
    const first = await upload();
    expect(await claimVersion(first.versionId, 0)).not.toBeNull();
    const sweptOnce = await sweep();
    expect(sweptOnce.requeued).toBe(1);
    expect(sweptOnce.queuedVersionIds).toContain(first.versionId);

    start();
    await waitForStatus(first.versionId, "extracted");
    expect((await version(first.versionId)).attempts).toBe(2);
    await running?.close();
    running = null;

    const second = await upload("lease-excerpt-001.pdf");
    for (let i = 0; i < 3; i++) {
      expect(await claimVersion(second.versionId, 0)).not.toBeNull();
      await new Promise((resolve) => setTimeout(resolve, 20));
      await sweep();
    }
    const row = await version(second.versionId);
    expect(row.status).toBe("failed");
    expect(row.error).toBe("Worker stopped 3 times while extracting");
  });

  it("a queue emptied while a version is queued is healed by the sweeper", async () => {
    // The upload rang Redis (or meant to); the flush loses the job. Postgres still says queued.
    const { versionId } = await upload();
    await redis.flushall();
    expect(await redis.dbsize()).toBe(0);

    start();
    await waitForStatus(versionId, "extracted");
  });

  it("version 2 created while version 1 is extracting ends with both extracted, in order", async () => {
    process.env.FAKE_LLM_DELAY_MS = "1500";
    const worker = start();
    const v1 = await upload();
    await worker.ring();
    await waitForStatus(v1.versionId, "extracting");

    const v2 = await createVersion(v1.documentId, {
      fileName: "invoice-001.v2.pdf",
      fileBytes: readFileSync(path.join(FIXTURES, "invoice-001.v2.pdf")),
    });
    expect(v2?.version).toBe(2);
    await worker.ring();

    await waitForStatus(v1.versionId, "extracted");
    await waitForStatus(v2!.versionId, "extracted");
    const [one, two] = await Promise.all([
      version(v1.versionId),
      version(v2!.versionId),
    ]);
    expect(one.extractedAt!.getTime()).toBeLessThanOrEqual(
      two.extractedAt!.getTime(),
    );

    // Version 2 was compared with version 1: the two fields that moved are changed.
    const changed = await prisma.extractedValue.findMany({
      where: { versionId: v2!.versionId, change: "changed" },
      orderBy: { field: "asc" },
    });
    expect(changed.map((v) => v.field)).toEqual(["due_date", "total_amount"]);
  });
});
