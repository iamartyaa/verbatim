// The whole contract between the API and the worker over Redis. A job is a doorbell:
// it carries a version id and nothing else. Postgres holds everything that matters.

export const EXTRACT_QUEUE = "extract";

export type ExtractJob = { versionId: string };

/**
 * Options for queue.add(). jobId is the version id, so a job that is already waiting or
 * running is not added twice. Finished jobs are removed at once, so the same version can
 * be rung again later (a retry, or the sweeper re-adding a lost job).
 */
export function extractJobOptions(versionId: string) {
  return {
    jobId: versionId,
    removeOnComplete: true,
    removeOnFail: true,
  } as const;
}
