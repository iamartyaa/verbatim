import { listDocuments, prisma } from "@verbatim/db";
import Fastify from "fastify";

/** Builds the server without listening, so tests can call routes with app.inject(). */
export function buildApp({ logger = true } = {}) {
  const app = Fastify({ logger });

  // Closing the server also closes the database pool. Without this an idle
  // connection keeps the process alive for ten seconds after SIGTERM.
  app.addHook("onClose", () => prisma.$disconnect());

  app.get("/health", async () => ({ status: "ok" }));

  app.get("/documents", async () => listDocuments());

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
