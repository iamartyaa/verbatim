import { carryOver, checkExtraction } from "@verbatim/core";
import {
  claimVersion,
  failVersion,
  finishVersion,
  loadPreviousValues,
  prisma,
  readExpectedFields,
  sweep,
} from "@verbatim/db";
import { llmFromEnv } from "./llm.js";
import { parsePdf } from "./process.js";
import { startWorker } from "./worker.js";

const worker = startWorker({
  redisUrl: process.env.REDIS_URL ?? "redis://localhost:6379",
  sweep,
  sweepSeconds: Number(process.env.SWEEP_SECONDS ?? 10),
  deps: {
    claimVersion,
    loadPreviousValues,
    finishVersion,
    failVersion,
    readExpectedFields,
    checkExtraction,
    carryOver,
    parsePdf,
    getLlm: llmFromEnv,
    leaseSeconds: Number(process.env.LEASE_SECONDS ?? 90),
  },
});
console.log(
  `worker: started (LLM_MODE=${process.env.LLM_MODE ?? "anthropic"})`,
);

async function stop(signal: string) {
  console.log(`worker: ${signal}, finishing the current job and stopping`);
  await worker.close();
  await prisma.$disconnect();
  process.exit(0);
}
process.once("SIGTERM", () => void stop("SIGTERM"));
process.once("SIGINT", () => void stop("SIGINT"));
