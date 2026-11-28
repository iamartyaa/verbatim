import {
  EXTRACT_QUEUE,
  type ExtractJob,
  extractJobOptions,
} from "@verbatim/core";
import { Queue, Worker } from "bullmq";
import { Redis } from "ioredis";
import { type Deps, processVersion } from "./process.js";

export type WorkerOptions = {
  redisUrl: string;
  /** The Postgres half of the sweeper; @verbatim/db's sweep() in production. */
  sweep: () => Promise<{
    requeued: number;
    failed: number;
    queuedVersionIds: string[];
  }>;
  sweepSeconds: number;
  deps: Deps;
};

/**
 * The BullMQ consumer plus the sweeper. Split from main.ts so the integration tests can
 * start and stop a worker in-process.
 */
export function startWorker({
  redisUrl,
  sweep,
  sweepSeconds,
  deps,
}: WorkerOptions) {
  // Two clients, because the two sides want opposite things from a Redis outage.
  // The Worker blocks waiting for jobs, so BullMQ requires maxRetriesPerRequest null:
  // commands wait for Redis to come back instead of failing.
  // We build the clients ourselves: from an ES module BullMQ cannot load ioredis on its own.
  const workerRedis = new Redis(redisUrl, { maxRetriesPerRequest: null });
  // The sweeper's adds should fail fast, so a tick logs the outage and the next tick retries.
  const queueRedis = new Redis(redisUrl, { enableOfflineQueue: false });

  const queue = new Queue<ExtractJob>(EXTRACT_QUEUE, {
    connection: queueRedis,
  });
  // Without an "error" listener an EventEmitter throws, and a Redis outage would kill the process.
  queue.on("error", (error) => console.error("queue:", error.message));

  let ringing = false;
  let ringAgain = false;

  /**
   * Sweep Postgres, then ring Redis for every queued version. Safe to repeat: jobId is the
   * version id, so a job already waiting is not added twice. One ring at a time; a ring
   * asked for while one runs makes it go round once more, so a just-finished version's
   * successor is never missed.
   */
  async function ring(): Promise<void> {
    if (ringing) {
      ringAgain = true;
      return;
    }
    ringing = true;
    try {
      do {
        ringAgain = false;
        const result = await sweep();
        if (result.requeued || result.failed) {
          console.log(
            `sweeper: ${result.requeued} lease(s) re-queued, ${result.failed} failed`,
          );
        }
        for (const id of result.queuedVersionIds) {
          await queue.add("extract", { versionId: id }, extractJobOptions(id));
        }
      } while (ringAgain);
    } catch (error) {
      // Redis or Postgres is down. The rows still say queued; the next tick tries again.
      console.error(
        "sweeper: will try again next tick:",
        error instanceof Error ? error.message : error,
      );
    } finally {
      ringing = false;
    }
  }

  const worker = new Worker<ExtractJob>(
    EXTRACT_QUEUE,
    async (job) => {
      // True unless the claim was refused. A throw (Postgres down) counts as claimed:
      // something may have changed, so look again.
      let claimed = true;
      try {
        claimed = await processVersion(job.data.versionId, deps);
      } finally {
        // Ring at once so the next queued version of this document does not wait for the
        // timer. Not awaited: this job is done and should leave the active list.
        // But not after a refused claim. That version is still queued, so ringing would add
        // its job straight back, this worker would take it and be refused again, round and
        // round, for as long as an older version holds a lease (up to 90 seconds after a
        // crash). The timer rings for it every few seconds instead.
        if (claimed) void ring();
      }
    },
    // No attempts or backoff on the jobs (extractJobOptions sets none), so BullMQ never
    // retries by itself: Postgres owns retries (DECISIONS.md A4).
    { connection: workerRedis },
  );
  worker.on("error", (error) => console.error("worker:", error.message));
  worker.on("failed", (job, error) =>
    console.error(`worker: job ${job?.id} threw:`, error.message),
  );

  void ring();
  const timer = setInterval(() => void ring(), sweepSeconds * 1000);

  return {
    ring,
    async close() {
      clearInterval(timer);
      // close() waits for the running job to finish, so a clean stop never leaves a lease
      // behind. With Redis down it would wait forever for Redis instead, so force it then:
      // at worst a job's lease is left, and the sweeper picks that up (DECISIONS.md A2).
      await worker.close(workerRedis.status !== "ready");
      await queue.close();
      // BullMQ does not close clients it was handed, so we do.
      workerRedis.disconnect();
      queueRedis.disconnect();
    },
  };
}
