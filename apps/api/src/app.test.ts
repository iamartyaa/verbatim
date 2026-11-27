import { afterAll, expect, test } from "vitest";
import { buildApp } from "./app.js";

// No database here: these routes never query it, and the pg pool connects lazily.
// GET /documents is checked against real Postgres by the compose run.
const app = buildApp({ logger: false });
afterAll(() => app.close());

test("GET /health answers ok", async () => {
  const response = await app.inject({ method: "GET", url: "/health" });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual({ status: "ok" });
});

test("an unknown route is a JSON error in plain words", async () => {
  const response = await app.inject({ method: "GET", url: "/nope" });
  expect(response.statusCode).toBe(404);
  expect(response.json()).toEqual({ error: "Not found" });
});
