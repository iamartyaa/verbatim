import path from "node:path";
import multipart from "@fastify/multipart";
import {
  addValueRequestSchema,
  EXTRACT_QUEUE,
  type ExtractJob,
  extractJobOptions,
  OTHER_TYPE,
  reviewRequestSchema,
} from "@verbatim/core";
import {
  addReview,
  addValue,
  createDocument,
  createVersion,
  getDocument,
  getProgress,
  getVersionFile,
  listDocuments,
  prisma,
  readExpectedFields,
  retryVersion,
  type Upload,
} from "@verbatim/db";
import { Queue } from "bullmq";
import Fastify, { type FastifyBaseLogger, type FastifyRequest } from "fastify";
import { Redis } from "ioredis";

const MAX_FILE_BYTES = 10 * 1024 * 1024;
// The doorbell may take this long at most. The row is already safe in Postgres.
const RING_TIMEOUT_MS = 2000;

/** Everything the routes call outside this file. Tests swap in fakes; the defaults are the real ones. */
export type Deps = {
  createDocument: typeof createDocument;
  createVersion: typeof createVersion;
  getDocument: typeof getDocument;
  getProgress: typeof getProgress;
  getVersionFile: typeof getVersionFile;
  addReview: typeof addReview;
  addValue: typeof addValue;
  retryVersion: typeof retryVersion;
  listDocuments: typeof listDocuments;
  readExpectedFields: typeof readExpectedFields;
  /** Adds the Redis job that tells a worker to go look at this version. */
  ring: (versionId: string) => Promise<unknown>;
};

/** An error the handler below turns into { error } with this status. */
function httpError(statusCode: number, message: string) {
  return Object.assign(new Error(message), { statusCode });
}

/** "3" -> 3. Anything that is not a positive whole number is a 400. */
function parseVersion(raw: string) {
  if (!/^[1-9]\d*$/.test(raw)) {
    throw httpError(400, "The version must be a positive whole number.");
  }
  return Number(raw);
}

/** Reads every multipart part. The file is buffered: it is at most 10 MB and goes into Postgres whole. */
async function readUpload(request: FastifyRequest) {
  const fields: Record<string, string> = {};
  let upload: Upload | undefined;
  try {
    for await (const part of request.parts()) {
      if (part.type === "file") {
        upload = { fileName: part.filename, fileBytes: await part.toBuffer() };
      } else {
        fields[part.fieldname] = String(part.value);
      }
    }
  } catch (error) {
    if (
      error instanceof request.server.multipartErrors.RequestFileTooLargeError
    ) {
      throw httpError(413, "The file is over 10 MB.");
    }
    throw error;
  }
  if (!upload) throw httpError(400, "The upload needs a file.");
  // Checked by the bytes, not the name or the declared type: both are whatever the sender says.
  if (!upload.fileBytes.subarray(0, 4).equals(Buffer.from("%PDF"))) {
    throw httpError(400, "The file is not a PDF.");
  }
  return { fields, upload };
}

/**
 * Rings the doorbell, but never fails or slows the request: the version is committed as
 * queued, and the worker's sweeper rings again within seconds if this one is lost.
 * Callers do not await it. With Redis down, BullMQ's add() waits for a connection, and
 * the upload must answer at once either way; the timer only turns that wait into a log line.
 */
async function ringSafely(
  ring: Deps["ring"],
  versionId: string,
  log: FastifyBaseLogger,
) {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      ring(versionId),
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("Redis did not answer in time")),
          RING_TIMEOUT_MS,
        );
      }),
    ]);
  } catch (error) {
    log.warn(
      { err: error, versionId },
      "Job not added; the sweeper will add it",
    );
  } finally {
    clearTimeout(timer);
  }
}

/** Builds the server without listening, so tests can call routes with app.inject(). */
export function buildApp({
  logger = true,
  deps = {},
}: {
  logger?: boolean;
  deps?: Partial<Deps>;
} = {}) {
  const app = Fastify({ logger });

  // Made on the first ring, not here, so building the app (and every test) never touches Redis.
  let queue: Queue<ExtractJob> | undefined;
  let redis: Redis | undefined;
  const ring = (versionId: string) => {
    if (!queue) {
      // Our own client, the same way the worker builds its queue, so both ends of the
      // doorbell connect to Redis in one way. enableOfflineQueue false is BullMQ's advice
      // for producers: with Redis down, commands fail instead of piling up in memory.
      redis = new Redis(process.env.REDIS_URL ?? "redis://localhost:6379", {
        enableOfflineQueue: false,
      });
      redis.on("error", (error) => app.log.warn({ err: error }, "Redis error"));
      queue = new Queue<ExtractJob>(EXTRACT_QUEUE, { connection: redis });
      // Without a listener an 'error' event crashes the process. A lost ring is not worth that.
      queue.on("error", (error) => app.log.warn({ err: error }, "Redis error"));
    }
    return queue.add("extract", { versionId }, extractJobOptions(versionId));
  };
  const d: Deps = {
    createDocument,
    createVersion,
    getDocument,
    getProgress,
    getVersionFile,
    addReview,
    addValue,
    retryVersion,
    listDocuments,
    readExpectedFields,
    ring,
    ...deps,
  };

  // Closing the server also closes the database pool. Without this an idle
  // connection keeps the process alive for ten seconds after SIGTERM.
  app.addHook("onClose", async () => {
    // A queue that never connected can throw on close; that must not skip the pool.
    try {
      await queue?.close();
      // BullMQ does not close a client it was handed.
      redis?.disconnect();
    } catch (error) {
      app.log.warn({ err: error }, "Queue did not close cleanly");
    }
    await prisma.$disconnect();
  });

  // files: 1, because a second file would silently replace the first.
  app.register(multipart, { limits: { fileSize: MAX_FILE_BYTES, files: 1 } });

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/documents", async () => d.listDocuments());

  app.post("/documents", async (request, reply) => {
    const { fields, upload } = await readUpload(request);
    const type = fields.type ?? "";
    // hasOwn, not `in`, so "toString" is not a document type. "other" has no field list:
    // the model picks the key values for it.
    if (type !== OTHER_TYPE && !Object.hasOwn(d.readExpectedFields(), type)) {
      throw httpError(400, `Unknown document type "${type}".`);
    }
    const title = fields.title?.trim() || path.parse(upload.fileName).name;
    const created = await d.createDocument({ type, title, ...upload });
    void ringSafely(d.ring, created.versionId, request.log);
    // 202: stored and queued, not extracted yet.
    return reply.code(202).send(await d.getDocument(created.documentId));
  });

  app.post<{ Params: { id: string } }>(
    "/documents/:id/versions",
    async (request, reply) => {
      const { upload } = await readUpload(request);
      const created = await d.createVersion(request.params.id, upload);
      if (!created) throw httpError(404, "No such document.");
      void ringSafely(d.ring, created.versionId, request.log);
      return reply
        .code(202)
        .send(await d.getDocument(request.params.id, created.version));
    },
  );

  app.get<{ Params: { id: string }; Querystring: { version?: string } }>(
    "/documents/:id",
    async (request) => {
      const { version } = request.query;
      const document = await d.getDocument(
        request.params.id,
        version === undefined ? undefined : parseVersion(version),
      );
      if (!document) throw httpError(404, "No such document or version.");
      return document;
    },
  );

  app.get<{ Params: { id: string } }>(
    "/documents/:id/progress",
    async (request) => {
      const progress = await d.getProgress(request.params.id);
      if (!progress) throw httpError(404, "No such document.");
      return progress;
    },
  );

  app.post<{ Params: { id: string } }>(
    "/values/:id/review",
    async (request) => {
      const parsed = reviewRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        throw httpError(400, parsed.error.issues[0]?.message ?? "Bad review.");
      }
      const result = await d.addReview(request.params.id, parsed.data);
      if (result === "not_found") throw httpError(404, "No such value.");
      if (result === "not_current") {
        throw httpError(
          409,
          "This value belongs to an older version, which is read-only.",
        );
      }
      return result;
    },
  );

  // A value the model missed, typed in by a reviewer. Not in the brief; see docs/spec.md section 6.
  const ADD_VALUE_ERRORS = {
    not_found: [404, "No such document."],
    not_ready: [409, "Values can be added once the document is extracted."],
    bad_name: [400, "The name needs at least one letter or digit."],
    exists: [
      409,
      "This document already has a value with that name. Correct that one instead.",
    ],
    bad_value: [
      400,
      "The value does not fit its type. Dates are YYYY-MM-DD; money, percent and number are plain digits like 5230.29.",
    ],
    bad_quote: [400, "The quote was not found in the document text."],
  } as const;

  app.post<{ Params: { id: string } }>(
    "/documents/:id/values",
    async (request, reply) => {
      const parsed = addValueRequestSchema.safeParse(request.body);
      if (!parsed.success) {
        throw httpError(400, parsed.error.issues[0]?.message ?? "Bad value.");
      }
      const result = await d.addValue(request.params.id, parsed.data);
      if (typeof result === "string") {
        const [status, message] = ADD_VALUE_ERRORS[result];
        throw httpError(status, message);
      }
      return reply.code(201).send(result);
    },
  );

  app.post<{ Params: { id: string } }>(
    "/documents/:id/retry",
    async (request, reply) => {
      const result = await d.retryVersion(request.params.id);
      if (result === "not_found") throw httpError(404, "No such document.");
      if (result === "not_failed") {
        throw httpError(409, "Only a failed document can be retried.");
      }
      void ringSafely(d.ring, result.versionId, request.log);
      return reply.code(202).send(await d.getDocument(request.params.id));
    },
  );

  app.get<{ Params: { id: string; n: string } }>(
    "/documents/:id/versions/:n/file",
    async (request, reply) => {
      const file = await d.getVersionFile(
        request.params.id,
        parseVersion(request.params.n),
      );
      if (!file) throw httpError(404, "No such document or version.");
      // A header must be plain ASCII, and a quote would end the filename early.
      const safeName = file.fileName.replace(/[^\x20-\x7e]|["\\]/g, "_");
      return reply
        .type("application/pdf")
        .header("Content-Disposition", `inline; filename="${safeName}"`)
        .send(file.fileBytes);
    },
  );

  // Every error leaves as { "error": "plain words" }.
  app.setNotFoundHandler((_request, reply) =>
    reply.code(404).send({ error: "Not found" }),
  );
  app.setErrorHandler(
    (error: { statusCode?: number; message: string }, request, reply) => {
      const status = error.statusCode ?? 500;
      // A 4xx message is about the request and safe to show. A 5xx is ours: log it, do not leak it.
      if (status >= 500) request.log.error(error);
      reply.code(status).send({
        error: status >= 500 ? "Something went wrong" : error.message,
      });
    },
  );

  return app;
}
