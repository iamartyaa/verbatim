import { buildApp } from "./app.js";

const app = buildApp();

// Node as PID 1 in a container ignores SIGTERM unless told otherwise,
// and `docker compose restart` would then wait ten seconds before killing it.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.on(signal, () => void app.close());
}

// 0.0.0.0, not Fastify's default localhost, so the port is reachable from outside the container.
await app.listen({ port: Number(process.env.PORT ?? 3000), host: "0.0.0.0" });
