import type { DocumentDetail, Progress, ValueDto } from "@verbatim/core";
import { afterEach, expect, test, vi } from "vitest";
import { buildApp, type Deps } from "./app.js";

// Every route against fake db functions and a fake doorbell. No Postgres, no Redis.
// The real functions are checked against the compose services.

const detail = { id: "doc-abc12345", version: 1 } as DocumentDetail;
const progress: Progress = {
  total: 2,
  pending: 1,
  approved: 1,
  corrected: 0,
  carried_over: 0,
};
const value = { id: "val-1", state: "approved" } as ValueDto;
const pdf = Buffer.from("%PDF-1.7 fake body");

function fakes(overrides: Partial<Deps> = {}): Deps {
  return {
    createDocument: vi.fn(async () => ({
      documentId: "doc-abc12345",
      versionId: "ver-1",
      version: 1,
    })),
    createVersion: vi.fn(async () => ({ versionId: "ver-2", version: 2 })),
    getDocument: vi.fn(async () => detail),
    getProgress: vi.fn(async () => progress),
    getVersionFile: vi.fn(async () => ({
      fileName: "lease.pdf",
      fileBytes: pdf,
    })),
    addReview: vi.fn(async () => value),
    addValue: vi.fn(async () => value),
    retryVersion: vi.fn(async () => ({ versionId: "ver-1" })),
    listDocuments: vi.fn(async () => []),
    readExpectedFields: vi.fn(() => ({ lease: [] })),
    ring: vi.fn(async () => undefined),
    ...overrides,
  };
}

const apps: ReturnType<typeof buildApp>[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
});

function start(deps: Deps) {
  const app = buildApp({ logger: false, deps });
  apps.push(app);
  return app;
}

function form(
  fields: Record<string, string>,
  file?: Buffer,
  name = "lease.pdf",
) {
  const body = new FormData();
  for (const [key, text] of Object.entries(fields)) body.append(key, text);
  if (file) body.append("file", new Blob([new Uint8Array(file)]), name);
  return body;
}

// light-my-request (behind app.inject) encodes a FormData payload as multipart itself.
const upload = (deps: Deps, body: FormData) =>
  start(deps).inject({ method: "POST", url: "/documents", payload: body });

test("POST /documents stores, rings and answers 202 with the document", async () => {
  const deps = fakes();
  const response = await upload(
    deps,
    form({ type: "lease" }, pdf, "My Lease.v2.pdf"),
  );
  expect(response.statusCode).toBe(202);
  expect(response.json()).toEqual(detail);
  expect(deps.createDocument).toHaveBeenCalledWith({
    type: "lease",
    title: "My Lease.v2",
    fileName: "My Lease.v2.pdf",
    fileBytes: pdf,
  });
  expect(deps.ring).toHaveBeenCalledWith("ver-1");
  expect(deps.getDocument).toHaveBeenCalledWith("doc-abc12345");
});

test("POST /documents keeps a given title", async () => {
  const deps = fakes();
  await upload(deps, form({ type: "lease", title: "Main lease" }, pdf));
  expect(deps.createDocument).toHaveBeenCalledWith(
    expect.objectContaining({ title: "Main lease" }),
  );
});

test("POST /documents is 400 for an unknown type", async () => {
  const deps = fakes();
  const response = await upload(deps, form({ type: "toString" }, pdf));
  expect(response.statusCode).toBe(400);
  expect(response.json().error).toMatch(/Unknown document type/);
  expect(deps.createDocument).not.toHaveBeenCalled();
});

test("POST /documents is 400 when the file is not a PDF", async () => {
  const response = await upload(
    fakes(),
    form({ type: "lease" }, Buffer.from("hello")),
  );
  expect(response.statusCode).toBe(400);
  expect(response.json()).toEqual({ error: "The file is not a PDF." });
});

test("POST /documents is 400 without a file", async () => {
  const response = await upload(fakes(), form({ type: "lease" }));
  expect(response.statusCode).toBe(400);
  expect(response.json()).toEqual({ error: "The upload needs a file." });
});

test("POST /documents is 413 over 10 MB", async () => {
  const big = Buffer.concat([pdf, Buffer.alloc(10 * 1024 * 1024)]);
  const deps = fakes();
  const response = await upload(deps, form({ type: "lease" }, big));
  expect(response.statusCode).toBe(413);
  expect(response.json()).toEqual({ error: "The file is over 10 MB." });
  expect(deps.createDocument).not.toHaveBeenCalled();
});

test("POST /documents still answers 202 when the doorbell throws", async () => {
  const deps = fakes({
    ring: vi.fn(async () => {
      throw new Error("ECONNREFUSED");
    }),
  });
  const response = await upload(deps, form({ type: "lease" }, pdf));
  expect(response.statusCode).toBe(202);
});

test("POST /documents still answers 202 when the doorbell never answers", async () => {
  const deps = fakes({ ring: vi.fn(() => new Promise(() => {})) });
  const started = Date.now();
  const response = await upload(deps, form({ type: "lease" }, pdf));
  expect(response.statusCode).toBe(202);
  expect(Date.now() - started).toBeLessThan(3000);
});

test("POST /documents/:id/versions answers 202 with the new version", async () => {
  const deps = fakes();
  const response = await start(deps).inject({
    method: "POST",
    url: "/documents/doc-abc12345/versions",
    payload: form({}, pdf),
  });
  expect(response.statusCode).toBe(202);
  expect(deps.createVersion).toHaveBeenCalledWith("doc-abc12345", {
    fileName: "lease.pdf",
    fileBytes: pdf,
  });
  expect(deps.ring).toHaveBeenCalledWith("ver-2");
  expect(deps.getDocument).toHaveBeenCalledWith("doc-abc12345", 2);
});

test("POST /documents/:id/versions checks the file", async () => {
  const response = await start(fakes()).inject({
    method: "POST",
    url: "/documents/doc-abc12345/versions",
    payload: form({}, Buffer.from("GIF89a")),
  });
  expect(response.statusCode).toBe(400);
});

test("POST /documents/:id/versions is 404 for no such document", async () => {
  const response = await start(
    fakes({ createVersion: vi.fn(async () => null) }),
  ).inject({
    method: "POST",
    url: "/documents/doc-missing/versions",
    payload: form({}, pdf),
  });
  expect(response.statusCode).toBe(404);
});

test("GET /documents lists", async () => {
  const response = await start(fakes()).inject({
    method: "GET",
    url: "/documents",
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual([]);
});

test("GET /documents/:id passes ?version", async () => {
  const deps = fakes();
  const response = await start(deps).inject({
    method: "GET",
    url: "/documents/doc-abc12345?version=3",
  });
  expect(response.statusCode).toBe(200);
  expect(deps.getDocument).toHaveBeenCalledWith("doc-abc12345", 3);
});

test("GET /documents/:id without ?version asks for the current one", async () => {
  const deps = fakes();
  await start(deps).inject({ method: "GET", url: "/documents/doc-abc12345" });
  expect(deps.getDocument).toHaveBeenCalledWith("doc-abc12345", undefined);
});

test("GET /documents/:id?version=abc is 400", async () => {
  for (const bad of ["abc", "0", "-1", "1.5"]) {
    const response = await start(fakes()).inject({
      method: "GET",
      url: `/documents/doc-abc12345?version=${bad}`,
    });
    expect(response.statusCode).toBe(400);
  }
});

test("GET /documents/:id is 404 when missing", async () => {
  const response = await start(
    fakes({ getDocument: vi.fn(async () => null) }),
  ).inject({
    method: "GET",
    url: "/documents/doc-missing",
  });
  expect(response.statusCode).toBe(404);
});

test("GET /documents/:id/progress", async () => {
  const response = await start(fakes()).inject({
    method: "GET",
    url: "/documents/doc-abc12345/progress",
  });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual(progress);
});

test("GET /documents/:id/progress is 404 when missing", async () => {
  const response = await start(
    fakes({ getProgress: vi.fn(async () => null) }),
  ).inject({
    method: "GET",
    url: "/documents/doc-missing/progress",
  });
  expect(response.statusCode).toBe(404);
});

const review = (deps: Deps, payload: unknown) =>
  start(deps).inject({
    method: "POST",
    url: "/values/val-1/review",
    payload: payload as object,
  });

test("POST /values/:id/review approves", async () => {
  const deps = fakes();
  const response = await review(deps, { action: "approve" });
  expect(response.statusCode).toBe(200);
  expect(response.json()).toEqual(value);
  expect(deps.addReview).toHaveBeenCalledWith("val-1", { action: "approve" });
});

test("POST /values/:id/review is 400 for a correction with no value", async () => {
  const deps = fakes();
  const response = await review(deps, { action: "correct", value: "  " });
  expect(response.statusCode).toBe(400);
  expect(response.json()).toEqual({ error: "A correction needs a value" });
  const missing = await review(fakes(), { action: "correct" });
  expect(missing.statusCode).toBe(400);
  expect(deps.addReview).not.toHaveBeenCalled();
});

test("POST /values/:id/review is 404 and 409 from the db", async () => {
  const notFound = await review(
    fakes({ addReview: vi.fn(async () => "not_found" as const) }),
    { action: "approve" },
  );
  expect(notFound.statusCode).toBe(404);
  const old = await review(
    fakes({ addReview: vi.fn(async () => "not_current" as const) }),
    { action: "approve" },
  );
  expect(old.statusCode).toBe(409);
  expect(old.json()).toEqual({
    error: "This value belongs to an older version, which is read-only.",
  });
});

const retry = (deps: Deps) =>
  start(deps).inject({ method: "POST", url: "/documents/doc-abc12345/retry" });

test("POST /documents/:id/retry rings and answers 202", async () => {
  const deps = fakes();
  const response = await retry(deps);
  expect(response.statusCode).toBe(202);
  expect(deps.ring).toHaveBeenCalledWith("ver-1");
});

test("POST /documents/:id/retry is 404 and 409 from the db", async () => {
  const notFound = await retry(
    fakes({ retryVersion: vi.fn(async () => "not_found" as const) }),
  );
  expect(notFound.statusCode).toBe(404);
  const notFailed = await retry(
    fakes({ retryVersion: vi.fn(async () => "not_failed" as const) }),
  );
  expect(notFailed.statusCode).toBe(409);
  expect(notFailed.json()).toEqual({
    error: "Only a failed document can be retried.",
  });
});

test("GET /documents/:id/versions/:n/file sends the PDF inline", async () => {
  const deps = fakes();
  const response = await start(deps).inject({
    method: "GET",
    url: "/documents/doc-abc12345/versions/2/file",
  });
  expect(response.statusCode).toBe(200);
  expect(response.headers["content-type"]).toBe("application/pdf");
  expect(response.headers["content-disposition"]).toBe(
    'inline; filename="lease.pdf"',
  );
  expect(response.rawPayload.equals(pdf)).toBe(true);
  expect(deps.getVersionFile).toHaveBeenCalledWith("doc-abc12345", 2);
});

test("GET /documents/:id/versions/:n/file is 404 when missing", async () => {
  const response = await start(
    fakes({ getVersionFile: vi.fn(async () => null) }),
  ).inject({
    method: "GET",
    url: "/documents/doc-abc12345/versions/9/file",
  });
  expect(response.statusCode).toBe(404);
});

test('POST /documents takes the type "other", which has no field list', async () => {
  const deps = fakes();
  const response = await upload(deps, form({ type: "other" }, pdf));
  expect(response.statusCode).toBe(202);
  expect(deps.createDocument).toHaveBeenCalledWith(
    expect.objectContaining({ type: "other" }),
  );
});

test("POST /documents/:id/values adds a value and answers 201", async () => {
  const deps = fakes();
  const response = await start(deps).inject({
    method: "POST",
    url: "/documents/doc-1/values",
    payload: { field: "Payment terms", value: " Net 30 " },
  });
  expect(response.statusCode).toBe(201);
  expect(response.json()).toEqual(value);
  // Trimmed, and the type falls back to string.
  expect(deps.addValue).toHaveBeenCalledWith("doc-1", {
    field: "Payment terms",
    type: "string",
    value: "Net 30",
  });
});

test("POST /documents/:id/values is 400 with no value or an unknown type", async () => {
  const app = start(fakes());
  const noValue = await app.inject({
    method: "POST",
    url: "/documents/doc-1/values",
    payload: { field: "terms", value: "  " },
  });
  expect(noValue.statusCode).toBe(400);
  expect(noValue.json()).toEqual({ error: "The value cannot be empty" });
  const badType = await app.inject({
    method: "POST",
    url: "/documents/doc-1/values",
    payload: { field: "terms", value: "x", type: "colour" },
  });
  expect(badType.statusCode).toBe(400);
});

test("POST /documents/:id/values turns each db outcome into a status", async () => {
  const cases = [
    ["not_found", 404],
    ["not_ready", 409],
    ["bad_name", 400],
    ["exists", 409],
    ["bad_value", 400],
    ["bad_quote", 400],
  ] as const;
  for (const [outcome, status] of cases) {
    const response = await start(
      fakes({ addValue: vi.fn(async () => outcome) }),
    ).inject({
      method: "POST",
      url: "/documents/doc-1/values",
      payload: { field: "terms", value: "x" },
    });
    expect(response.statusCode).toBe(status);
    expect(response.json().error).toBeTypeOf("string");
  }
});
