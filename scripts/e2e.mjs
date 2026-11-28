// The end-to-end check. Builds the stack from a clean state, drives it through
// `docker compose` and the API, and writes a report you can paste back.
//
//   node scripts/e2e.mjs           fake LLM: no key, no cost (about 10 minutes)
//   node scripts/e2e.mjs --real    then a short pass with the real LLM (needs the key in .env)
//   node scripts/e2e.mjs --keep    leave the stack running at the end
//
// Node 22 and nothing else: child_process, fetch, FormData and Blob are built in,
// so it runs the same on Windows, macOS and Linux. It never reads .env; compose does.
// Set API_PORT or WEB_PORT if 3000 or 8080 is taken.

import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FIXTURES = path.join(ROOT, "fixtures", "documents");
const REPORT_PATH = path.join(ROOT, "verify-report.txt");
const API = `http://localhost:${process.env.API_PORT || 3000}`;
const WEB = `http://localhost:${process.env.WEB_PORT || 8080}`;
const SEEDED = ["doc-invoice-001", "doc-lease-001", "doc-report-001"];
const INVOICE_FIELDS = [
  "invoice_number",
  "issue_date",
  "due_date",
  "vendor_name",
  "total_amount",
];

const log = [];
const checks = [];

// The environment every docker command gets. Compose reads variables from here
// before .env, so these win over whatever .env says.
// The empty key makes sure the fake pass can never spend money.
const FAKE_ENV = {
  LLM_MODE: "fake",
  ANTHROPIC_API_KEY: "",
  FAKE_LLM_DELAY_MS: "0",
  FAKE_LLM_FAIL: "",
  FAKE_LLM_BAD_QUOTE: "",
  // Short leases so a killed worker's version is picked up again in seconds, not 90.
  LEASE_SECONDS: "15",
  SWEEP_SECONDS: "3",
};
let composeEnv = { ...process.env, ...FAKE_ENV };

// ---------- reporting ----------

export function redact(text) {
  // Nothing here should print a key, but a report that gets pasted around is worth one cheap guard.
  return String(text).replace(/sk-ant-[A-Za-z0-9_-]+/g, "sk-ant-(hidden)");
}

function say(line) {
  const safe = redact(line);
  console.log(safe);
  log.push(safe);
}

function check(name, ok, detail = "") {
  const line = `[${ok ? "PASS" : "FAIL"}] ${name}${detail ? ` -- ${detail}` : ""}`;
  checks.push(redact(line));
  say(line);
  return ok;
}

export function lastLines(text, count) {
  const lines = String(text).replace(/\r/g, "").split("\n");
  while (lines.length && lines[lines.length - 1].trim() === "") lines.pop();
  if (lines.length <= count) return lines;
  return [
    `... (${lines.length - count} earlier lines left out)`,
    ...lines.slice(-count),
  ];
}

// ---------- commands ----------

// Runs one command, logs its last lines, and returns the exit code and the full output.
export function run(
  command,
  { tail = 15, timeoutMs = 10 * 60_000, quiet = false } = {},
) {
  if (!quiet) say(`\n$ ${command.join(" ")}`);
  const result = spawnSync(command[0], command.slice(1), {
    cwd: ROOT,
    env: composeEnv,
    encoding: "utf8",
    timeout: timeoutMs,
    // `docker compose build` prints a lot; the default 1 MB buffer would cut it off.
    maxBuffer: 64 * 1024 * 1024,
  });
  const out = `${result.stdout ?? ""}${result.stderr ?? ""}${result.error ? `\n${result.error.message}` : ""}`;
  const code = result.status ?? 1;
  if (!quiet) {
    for (const line of lastLines(out, tail)) say(`  ${line}`);
    say(`  exit code: ${code}`);
  }
  return { code, out };
}

function compose(args, options) {
  return run(["docker", "compose", ...args], options);
}

// One value straight from Postgres, so a check does not rely on the API being right.
function sql(query) {
  const result = compose(
    [
      "exec",
      "-T",
      "postgres",
      "psql",
      "-U",
      "verbatim",
      "-d",
      "verbatim",
      "-At",
      "-c",
      query,
    ],
    {
      tail: 3,
    },
  );
  return result.code === 0 ? result.out.trim().split("\n").pop().trim() : null;
}

// Changing a variable and running `up -d worker` recreates the worker with it.
function setWorker(vars) {
  composeEnv = { ...composeEnv, ...vars };
  say(
    `\nworker environment: ${Object.entries(vars)
      .map(([k, v]) => `${k}=${v}`)
      .join(" ")}`,
  );
  return compose(["up", "-d", "worker"], { tail: 6 }).code === 0;
}

// ---------- HTTP ----------

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Never throws: a refused connection comes back as status 0, so a check can report it.
export async function http(method, url, body) {
  const started = Date.now();
  const init = { method, signal: AbortSignal.timeout(15_000) };
  if (body instanceof FormData) init.body = body;
  else if (body !== undefined) {
    init.body = JSON.stringify(body);
    init.headers = { "content-type": "application/json" };
  }
  try {
    const response = await fetch(url, init);
    const text = await response.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {}
    return { status: response.status, json, text, ms: Date.now() - started };
  } catch (error) {
    return {
      status: 0,
      json: null,
      text: String(error.cause ?? error),
      ms: Date.now() - started,
    };
  }
}

export function pdfForm(fileName, fields = {}) {
  const form = new FormData();
  for (const [key, value] of Object.entries(fields)) form.append(key, value);
  const bytes = readFileSync(path.join(FIXTURES, fileName));
  form.append("file", new Blob([bytes], { type: "application/pdf" }), fileName);
  return form;
}

export function upload(fileName, type, base = API) {
  return http(
    "POST",
    `${base}/documents`,
    pdfForm(fileName, { type, title: `e2e ${fileName}` }),
  );
}

export function uploadVersion(id, fileName, base = API) {
  return http("POST", `${base}/documents/${id}/versions`, pdfForm(fileName));
}

export function getDoc(id, version, base = API) {
  return http(
    "GET",
    `${base}/documents/${id}${version ? `?version=${version}` : ""}`,
  );
}

// Polls GET /documents/:id until its status is one of `wanted`, or it ends
// (extracted and failed are final), or time runs out. Returns the last body seen.
export async function waitFor(
  id,
  wanted,
  timeoutMs,
  { version, base = API, everyMs = 500 } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (true) {
    const response = await getDoc(id, version, base);
    if (response.status === 200) last = response.json;
    const status = last?.status;
    if (
      wanted.includes(status) ||
      status === "extracted" ||
      status === "failed"
    )
      return last;
    if (Date.now() > deadline) return last;
    await sleep(everyMs);
  }
}

// Waits until every version in the document's `versions` list has ended.
export async function waitAllVersions(id, timeoutMs, { base = API } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  while (true) {
    const response = await getDoc(id, undefined, base);
    if (response.status === 200) last = response.json;
    const versions = last?.versions ?? [];
    if (
      versions.length &&
      versions.every((v) => v.status === "extracted" || v.status === "failed")
    )
      return last;
    if (Date.now() > deadline) return last;
    await sleep(500);
  }
}

async function waitHealth(seconds) {
  const deadline = Date.now() + seconds * 1000;
  while (Date.now() < deadline) {
    if ((await http("GET", `${API}/health`)).status === 200) return true;
    await sleep(2000);
  }
  return false;
}

// ---------- facts about a document ----------

export function byField(doc) {
  return Object.fromEntries(
    (doc?.values ?? []).map((value) => [value.field, value]),
  );
}

// The fields whose stored quote is not exactly the text at its stored offsets.
export function evidenceProblems(doc) {
  const text = doc?.parsed_text ?? "";
  return (doc?.values ?? [])
    .filter((v) => v.value !== null)
    .filter(
      (v) =>
        v.evidence === null ||
        text.slice(v.evidence_start, v.evidence_end) !== v.evidence,
    )
    .map((v) => v.field);
}

export function gaps(doc) {
  return (doc?.values ?? [])
    .filter((v) => v.value === null)
    .map((v) => v.field);
}

function describe(doc) {
  if (!doc) return "no answer";
  return `version ${doc.version} ${doc.status}${doc.error ? ` (${doc.error})` : ""}`;
}

// ---------- the checks, in order ----------

function stepDocker() {
  say("\n== 1. Docker ==");
  const engine = run(
    [
      "docker",
      "version",
      "--format",
      "client {{.Client.Version}} / server {{.Server.Version}}",
    ],
    {
      tail: 3,
    },
  );
  const composeVersion = compose(["version"], { tail: 2 });
  return check(
    "docker, compose and the engine are running",
    engine.code === 0 && composeVersion.code === 0,
  );
}

async function stepCleanStart() {
  say("\n== 2. Clean state, build, up ==");
  compose(["down", "-v", "--remove-orphans"], { tail: 8 });
  // --profile test builds the tests image too, so step 15 does not start a build of its own.
  const build = compose(["--profile", "test", "build"], {
    tail: 25,
    timeoutMs: 30 * 60_000,
  });
  if (!check("images build", build.code === 0)) return false;
  const up = compose(["up", "-d"], { tail: 20 });
  if (!check("docker compose up -d exits 0", up.code === 0)) {
    compose(["logs", "--no-color", "--tail", "40"], { tail: 60 });
    return false;
  }
  if (
    !check("API answers GET /health within 180 seconds", await waitHealth(180))
  ) {
    compose(["logs", "--no-color", "--tail", "40"], { tail: 60 });
    return false;
  }
  const page = await http("GET", `${WEB}/`);
  check(
    "web page answers",
    page.status === 200 && /<div id="root"|<script/i.test(page.text),
    `HTTP ${page.status}`,
  );
  const route = await http("GET", `${WEB}/documents/doc-invoice-001`);
  check(
    "a client route falls back to index.html",
    route.status === 200 && /<script/i.test(route.text),
    `HTTP ${route.status}`,
  );
  const proxied = await http("GET", `${WEB}/api/documents`);
  check(
    "/api/documents answers through the web proxy",
    proxied.status === 200 && Array.isArray(proxied.json),
    `HTTP ${proxied.status}, ${Array.isArray(proxied.json) ? proxied.json.length : "no"} documents`,
  );
  return true;
}

async function stepSeed(timeoutMs = 90_000) {
  say("\n== 3. Seed ==");
  const list = await http("GET", `${API}/documents`);
  const ids = (list.json ?? []).map((d) => d.id).sort();
  check(
    "exactly the three manifest ids",
    ids.join(",") === SEEDED.join(","),
    ids.join(",") || `HTTP ${list.status}`,
  );
  const docs = {};
  for (const id of SEEDED) {
    docs[id] = await waitFor(id, ["extracted"], timeoutMs);
    const versions = (docs[id]?.versions ?? []).map((v) => v.version).join(",");
    check(
      `${id}: version 1 only, extracted with no upload`,
      docs[id]?.status === "extracted" && versions === "1",
      `${describe(docs[id])}, versions ${versions}`,
    );
  }
  return docs;
}

function stepValues(docs) {
  say("\n== 4. Values ==");
  const invoice = docs["doc-invoice-001"];
  check(
    "invoice: 5 values, no gap",
    invoice?.values?.length === 5 && gaps(invoice).length === 0,
    `values ${invoice?.values?.length}, gaps [${gaps(invoice)}]`,
  );
  const report = docs["doc-report-001"];
  const income = byField(report).median_household_income;
  check(
    "market report: only median_household_income is a gap, with a reason",
    report?.values?.length === 6 &&
      gaps(report).join(",") === "median_household_income" &&
      Boolean(income?.gap_reason),
    `gaps [${gaps(report)}], reason "${income?.gap_reason ?? ""}"`,
  );
  for (const id of SEEDED) {
    const bad = evidenceProblems(docs[id]);
    check(
      `${id}: every quote is parsed_text.slice(start, end)`,
      docs[id]?.values?.length > 0 && bad.length === 0,
      bad.length ? `wrong: ${bad}` : "",
    );
  }
}

async function stepUploadIsInstant() {
  say("\n== 5. Upload is instant ==");
  setWorker({ FAKE_LLM_DELAY_MS: "8000" });
  const response = await upload("lease-excerpt-001.pdf", "lease");
  const id = response.json?.id;
  const now = id ? await getDoc(id) : null;
  check(
    "POST /documents answers 202 in under 2 seconds",
    response.status === 202 && response.ms < 2000,
    `HTTP ${response.status} in ${response.ms} ms`,
  );
  check(
    "right after, it is queued or extracting",
    ["queued", "extracting"].includes(now?.json?.status),
    now?.json?.status ?? "no document",
  );
  const done = id ? await waitFor(id, ["extracted"], 60_000) : null;
  check(
    "it later reaches extracted",
    done?.status === "extracted",
    describe(done),
  );
}

async function stepFailureIsAState() {
  say("\n== 6. Failure is a state ==");
  setWorker({ FAKE_LLM_DELAY_MS: "0", FAKE_LLM_FAIL: "1" });
  const id = (await upload("lease-excerpt-001.pdf", "lease")).json?.id;
  const failed = id ? await waitFor(id, ["failed"], 60_000) : null;
  check(
    "with the LLM failing, the upload ends failed with an error",
    failed?.status === "failed" && Boolean(failed?.error),
    describe(failed),
  );
  setWorker({ FAKE_LLM_FAIL: "" });
  const retry = await http("POST", `${API}/documents/${id}/retry`);
  check(
    "POST /documents/:id/retry answers 202",
    retry.status === 202,
    `HTTP ${retry.status}`,
  );
  const done = await waitFor(id, ["extracted"], 60_000);
  check(
    "after retry it ends extracted",
    done?.status === "extracted",
    describe(done),
  );
  const again = await http("POST", `${API}/documents/${id}/retry`);
  check(
    "retry on an extracted document answers 409",
    again.status === 409,
    `HTTP ${again.status}`,
  );
}

async function stepHallucination() {
  say("\n== 7. Hallucination defence ==");
  setWorker({ FAKE_LLM_BAD_QUOTE: "due_date" });
  const id = (await upload("invoice-001.pdf", "invoice")).json?.id;
  const doc = id ? await waitFor(id, ["extracted"], 60_000) : null;
  setWorker({ FAKE_LLM_BAD_QUOTE: "" });
  const due = byField(doc).due_date;
  check(
    "a made-up quote makes due_date a gap that names the quote",
    due?.value === null && /quote/i.test(due?.gap_reason ?? ""),
    `${describe(doc)}, reason "${due?.gap_reason ?? ""}"`,
  );
  check(
    "the other four fields are not gaps",
    gaps(doc).join(",") === "due_date" && doc?.values?.length === 5,
    `gaps [${gaps(doc)}]`,
  );
}

async function stepReview() {
  say("\n== 8. Review ==");
  const doc = (await getDoc("doc-invoice-001")).json;
  const values = byField(doc);
  const corrected = values.total_amount;
  const empty = await http("POST", `${API}/values/${corrected?.id}/review`, {
    action: "correct",
  });
  check(
    "a correction with no value answers 400",
    empty.status === 400,
    `HTTP ${empty.status}`,
  );
  const statuses = [];
  for (const field of INVOICE_FIELDS.filter((f) => f !== "total_amount")) {
    statuses.push(
      (
        await http("POST", `${API}/values/${values[field]?.id}/review`, {
          action: "approve",
        })
      ).status,
    );
  }
  check(
    "four approvals answer 200",
    statuses.join(",") === "200,200,200,200",
    statuses.join(","),
  );
  const correct = await http("POST", `${API}/values/${corrected?.id}/review`, {
    action: "correct",
    value: "5230.30",
    note: "e2e: typed by hand",
  });
  check(
    "the correction answers 200",
    correct.status === 200,
    `HTTP ${correct.status}`,
  );
  const progress = (
    await http("GET", `${API}/documents/doc-invoice-001/progress`)
  ).json;
  check(
    "progress: 4 approved, 1 corrected, 0 pending",
    progress?.approved === 4 &&
      progress?.corrected === 1 &&
      progress?.pending === 0,
    JSON.stringify(progress),
  );
  const after = byField((await getDoc("doc-invoice-001")).json).total_amount;
  check(
    "the LLM's value is kept and the correction is the effective value",
    after?.value === corrected?.value &&
      after?.effective_value === "5230.30" &&
      after?.state === "corrected",
    `value ${after?.value}, effective ${after?.effective_value}, state ${after?.state}`,
  );
  return doc;
}

async function stepCarryOver(versionOne) {
  say("\n== 9. Carry-over ==");
  const posted = await uploadVersion("doc-invoice-001", "invoice-001.v2.pdf");
  check(
    "POST /documents/doc-invoice-001/versions answers 202",
    posted.status === 202,
    `HTTP ${posted.status}`,
  );
  const doc = await waitFor("doc-invoice-001", ["extracted"], 60_000, {
    version: 2,
  });
  check(
    "version 2 is extracted",
    doc?.status === "extracted" && doc?.version === 2,
    describe(doc),
  );
  const oldValues = byField(versionOne);
  const values = doc?.values ?? [];
  const pending = values
    .filter((v) => v.state === "pending")
    .map((v) => v.field)
    .sort();
  check(
    "exactly due_date and total_amount are pending",
    pending.join(",") === "due_date,total_amount",
    `pending [${pending}]`,
  );
  for (const field of ["due_date", "total_amount"]) {
    const value = byField(doc)[field];
    check(
      `${field}: changed, with version 1's value and review beside it`,
      value?.change === "changed" &&
        value?.previous?.version === 1 &&
        value?.previous?.value === oldValues[field]?.value &&
        Boolean(value?.previous?.review),
      `change ${value?.change}, now ${value?.value}, before ${value?.previous?.value}, review ${value?.previous?.review?.action ?? "none"}`,
    );
  }
  const carried = values
    .filter((v) => v.state === "carried_over")
    .map((v) => v.field)
    .sort();
  check(
    "the other three are carried over",
    carried.join(",") === "invoice_number,issue_date,vendor_name",
    `carried [${carried}]`,
  );
  const progress = (
    await http("GET", `${API}/documents/doc-invoice-001/progress`)
  ).json;
  check(
    "progress: 2 pending, 3 carried over",
    progress?.pending === 2 && progress?.carried_over === 3,
    JSON.stringify(progress),
  );
  const old = (await getDoc("doc-invoice-001", 1)).json;
  const reviewed = (old?.values ?? []).filter((v) => v.review).length;
  check(
    "?version=1 still returns its five values with their reviews",
    old?.version === 1 && old?.values?.length === 5 && reviewed === 5,
    `version ${old?.version}, values ${old?.values?.length}, reviewed ${reviewed}`,
  );
  const late = await http(
    "POST",
    `${API}/values/${oldValues.invoice_number?.id}/review`,
    { action: "approve" },
  );
  check(
    "a review on a version 1 value answers 409",
    late.status === 409,
    `HTTP ${late.status}`,
  );
}

async function stepKill() {
  say("\n== 10. Kill mid-extraction ==");
  setWorker({ FAKE_LLM_DELAY_MS: "8000" });
  const id = (await upload("lease-excerpt-001.pdf", "lease")).json?.id;
  const busy = id
    ? await waitFor(id, ["extracting"], 20_000, { everyMs: 250 })
    : null;
  check(
    "it is extracting before the kill",
    busy?.status === "extracting",
    describe(busy),
  );
  compose(["kill", "worker"], { tail: 4 });
  compose(["up", "-d", "worker"], { tail: 6 });
  // The budget is the slowest path, not the usual one. The killed worker's BullMQ job stays
  // "active" under a 30 s lock, and BullMQ looks for stalled jobs every 30 s; until it does,
  // the sweeper's re-add is a no-op, because the jobId is the version id. So: the 15 s lease,
  // up to 60 s for BullMQ, then the 8 s fake extraction, about 83 s. 75 s passed or failed by
  // luck (69 s measured on 28 November). With the default 90 s lease, BullMQ is done before
  // the lease runs out, and recovery took 104 s, as the README says.
  const done = await waitFor(id, ["extracted"], 120_000);
  check(
    "after kill and up, it ends extracted",
    done?.status === "extracted",
    describe(done),
  );
}

async function stepRestart() {
  say("\n== 11. Restart mid-extraction ==");
  const id = (await upload("lease-excerpt-001.pdf", "lease")).json?.id;
  const busy = id
    ? await waitFor(id, ["extracting"], 20_000, { everyMs: 250 })
    : null;
  check(
    "it is extracting before the restart",
    busy?.status === "extracting",
    describe(busy),
  );
  compose(["restart"], { tail: 10, timeoutMs: 5 * 60_000 });
  check("API answers again after the restart", await waitHealth(120));
  const done = await waitFor(id, ["extracted"], 75_000);
  check(
    "after docker compose restart, it ends extracted",
    done?.status === "extracted",
    describe(done),
  );
}

async function stepFlush() {
  say("\n== 12. Redis flush ==");
  const before = (
    await http("GET", `${API}/documents/doc-invoice-001/progress`)
  ).json;
  const id = (await upload("lease-excerpt-001.pdf", "lease")).json?.id;
  compose(["exec", "-T", "redis", "redis-cli", "FLUSHALL"], { tail: 3 });
  compose(["restart"], { tail: 10, timeoutMs: 5 * 60_000 });
  check("API answers again after the flush and restart", await waitHealth(120));
  const done = id ? await waitFor(id, ["extracted"], 75_000) : null;
  check(
    "after FLUSHALL and restart, it ends extracted",
    done?.status === "extracted",
    describe(done),
  );
  const after = (await http("GET", `${API}/documents/doc-invoice-001/progress`))
    .json;
  check(
    "the seeded invoice's review counts did not change",
    Boolean(before) && JSON.stringify(before) === JSON.stringify(after),
    `before ${JSON.stringify(before)}, after ${JSON.stringify(after)}`,
  );
}

async function stepNewVersionMidExtraction() {
  say("\n== 13. New version mid-extraction ==");
  const id = (await upload("invoice-001.pdf", "invoice")).json?.id;
  const second = id
    ? await uploadVersion(id, "invoice-001.v2.pdf")
    : { status: 0 };
  check(
    "a second version is accepted while the first is in flight",
    second.status === 202,
    `HTTP ${second.status}`,
  );
  const doc = id ? await waitAllVersions(id, 90_000) : null;
  const versions = (doc?.versions ?? [])
    .map((v) => `${v.version}:${v.status}`)
    .join(",");
  check(
    "both versions end extracted",
    versions === "1:extracted,2:extracted",
    versions || "no document",
  );
  setWorker({ FAKE_LLM_DELAY_MS: "0" });
}

// Not in the brief: the "other" upload type, and a value a reviewer adds by hand.
async function stepOtherAndByHand() {
  say('\n== 13b. The "other" type, and a value added by hand ==');
  const id = (await upload("lease-excerpt-001.pdf", "other")).json?.id;
  const doc = id ? await waitFor(id, ["extracted"], 60_000) : null;
  const first = byField(doc).first_line;
  check(
    'an upload of type "other" is extracted with the field the fake model picked',
    doc?.values?.length === 1 &&
      Boolean(first?.value) &&
      first?.evidence === first?.value,
    `${describe(doc)}, fields [${(doc?.values ?? []).map((v) => v.field)}]`,
  );

  const add = (body) => http("POST", `${API}/documents/${id}/values`, body);
  const added = await add({
    field: "Monthly rent",
    type: "money",
    value: "2350.00",
    evidence: "monthly rent of $2,350.00",
  });
  check(
    "POST /documents/:id/values answers 201: corrected, with the LLM's value left empty",
    added.status === 201 &&
      added.json?.field === "monthly_rent" &&
      added.json?.state === "corrected" &&
      added.json?.value === null &&
      added.json?.effective_value === "2350.00",
    `HTTP ${added.status}, ${JSON.stringify(added.json ?? {}).slice(0, 200)}`,
  );
  const twice = await add({ field: "monthly_rent", value: "x" });
  check(
    "the same name a second time answers 409",
    twice.status === 409,
    `HTTP ${twice.status}`,
  );
  const madeUp = await add({
    field: "pets",
    value: "none",
    evidence: "no pets anywhere in the building",
  });
  check(
    "a quote that is not in the document answers 400",
    madeUp.status === 400,
    `HTTP ${madeUp.status}`,
  );

  // The same file again as version 2. The worker asks for both fields by name. The fake model
  // now finds the rent itself, with the reviewer's value and quote, so that review carries over.
  const posted = id ? await uploadVersion(id, "lease-excerpt-001.pdf") : null;
  const next = id
    ? await waitFor(id, ["extracted"], 60_000, { version: 2 })
    : null;
  const fields = (next?.values ?? []).map((v) => v.field).sort();
  check(
    "version 2 asks for the same two fields again, by name",
    posted?.status === 202 && fields.join(",") === "first_line,monthly_rent",
    `HTTP ${posted?.status}, fields [${fields}]`,
  );
  const rent = byField(next).monthly_rent;
  check(
    "the value added by hand is carried over once the model agrees with it",
    rent?.state === "carried_over" &&
      rent?.value === "2350.00" &&
      rent?.change === "unchanged",
    `state ${rent?.state}, value ${rent?.value}, change ${rent?.change}`,
  );
}

function stepNoDuplicates() {
  say("\n== 14. No duplicates ==");
  const answer = sql(
    "select (select count(*) from (select 1 from extracted_values group by version_id, field having count(*) > 1) d)" +
      " || ' ' || (select count(*) from document_versions where status in ('queued', 'extracting'))",
  );
  const [duplicates, unfinished] = (answer ?? "").split(" ");
  check(
    "no (version_id, field) pair appears twice",
    duplicates === "0",
    `pairs twice: ${duplicates ?? "no answer"}`,
  );
  check(
    "no version is left queued or extracting",
    unfinished === "0",
    `unfinished: ${unfinished ?? "no answer"}`,
  );
}

function stepIntegrationTests() {
  say("\n== 15. Integration tests ==");
  const tests = compose(["--profile", "test", "run", "--rm", "tests"], {
    tail: 30,
    timeoutMs: 15 * 60_000,
  });
  check(
    "docker compose --profile test run --rm tests exits 0",
    tests.code === 0,
    `exit ${tests.code}`,
  );
}

async function realPass() {
  say("\n== Real LLM pass ==");
  // Back to the shell's own variables, so the key comes from .env through compose
  // and the lease and sweep go back to their defaults. Only the mode is forced.
  composeEnv = { ...process.env, LLM_MODE: "anthropic" };
  compose(["down", "-v", "--remove-orphans"], { tail: 8 });
  const up = compose(["up", "-d"], { tail: 20 });
  if (
    !check("real: docker compose up -d exits 0", up.code === 0) ||
    !check("real: API answers GET /health", await waitHealth(180))
  )
    return;
  const docs = {};
  for (const id of SEEDED) {
    docs[id] = await waitFor(id, ["extracted"], 180_000, { everyMs: 2000 });
    check(
      `real: ${id} extracted within 3 minutes`,
      docs[id]?.status === "extracted",
      describe(docs[id]),
    );
  }
  const report = docs["doc-report-001"];
  check(
    "real: the market report's one gap is median_household_income",
    gaps(report).join(",") === "median_household_income",
    `gaps [${gaps(report)}]`,
  );
  for (const id of SEEDED) {
    const bad = evidenceProblems(docs[id]);
    check(
      `real: ${id} every quote is parsed_text.slice(start, end)`,
      docs[id]?.values?.length > 0 && bad.length === 0,
      bad.length ? `wrong: ${bad}` : "",
    );
  }
}

// ---------- the run ----------

function finish() {
  const failed = checks.filter((line) => line.startsWith("[FAIL]")).length;
  const result =
    checks.length && !failed
      ? `RESULT: all ${checks.length} checks passed`
      : `RESULT: ${failed} of ${checks.length} checks FAILED`;
  const text = [
    "===== VERBATIM END-TO-END CHECK: SUMMARY =====",
    result,
    ...checks,
    "",
    "===== DETAILS =====",
    ...log,
  ].join("\n");
  writeFileSync(REPORT_PATH, `${text}\n`);
  console.log(
    `\n${"-".repeat(60)}\n${result}\nReport saved to: ${REPORT_PATH}`,
  );
  return failed || !checks.length ? 1 : 0;
}

// A step that throws is one failed check; the next step still runs.
async function guarded(name, step) {
  try {
    return await step();
  } catch (error) {
    check(
      `${name} ran to the end`,
      false,
      String(error?.stack ?? error)
        .split("\n")
        .slice(0, 3)
        .join(" | "),
    );
    return null;
  }
}

async function main() {
  const flags = new Set(process.argv.slice(2));
  say("Verbatim end-to-end check");
  say(`Run at: ${new Date().toISOString()}`);
  say(`System: ${process.platform} ${process.arch}, Node ${process.version}`);
  const commit = run(["git", "rev-parse", "--short", "HEAD"], { quiet: true });
  say(`Repo: commit ${commit.code === 0 ? commit.out.trim() : "unknown"}`);
  say(
    `Mode: fake LLM${flags.has("--real") ? ", then the real LLM" : ""}${flags.has("--keep") ? ", stack kept running" : ""}`,
  );

  if (!stepDocker()) {
    say(
      "Start Docker Desktop, wait until the engine is running, then run this again.",
    );
    return finish();
  }
  if (await guarded("clean start", stepCleanStart)) {
    const docs = (await guarded("seed", stepSeed)) ?? {};
    await guarded("values", () => stepValues(docs));
    await guarded("upload is instant", stepUploadIsInstant);
    await guarded("failure is a state", stepFailureIsAState);
    await guarded("hallucination defence", stepHallucination);
    const versionOne = await guarded("review", stepReview);
    await guarded("carry-over", () => stepCarryOver(versionOne));
    await guarded("kill", stepKill);
    await guarded("restart", stepRestart);
    await guarded("flush", stepFlush);
    await guarded("new version mid-extraction", stepNewVersionMidExtraction);
    await guarded("other type and by hand", stepOtherAndByHand);
    await guarded("no duplicates", stepNoDuplicates);
    await guarded("integration tests", stepIntegrationTests);
    if (flags.has("--real")) await guarded("real pass", realPass);
  }

  if (flags.has("--keep")) {
    say("\nThe stack is still running. Stop it with: docker compose down");
  } else {
    say("\n== Stopping the stack (the database volume is kept) ==");
    compose(["down", "--remove-orphans"], { tail: 8 });
  }
  return finish();
}

// Run only when started as a script, so the helpers above can be imported and tried alone.
if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = await main();
}
