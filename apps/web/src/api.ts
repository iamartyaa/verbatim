import type {
  AddValueRequest,
  DocumentDetail,
  DocumentSummary,
  ReviewRequest,
  ValueDto,
} from "@verbatim/core";

// Every route sits under /api. The production web server and the Vite dev proxy both strip it,
// so the browser only ever talks to its own origin and needs no CORS.
const BASE = "/api";

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, init);
  if (!res.ok) {
    // The API sends { error: "plain words" }; anything else (a proxy page, a crash) gets the status text.
    const body = (await res.json().catch(() => null)) as {
      error?: string;
    } | null;
    throw new Error(body?.error ?? `${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export const UPLOAD_TYPES = [
  ["invoice", "Invoice"],
  ["lease", "Lease"],
  ["market_report", "Market report"],
  // No field list for this one: the model picks the key values itself.
  ["other", "Other"],
] as const;

export const listDocuments = () => call<DocumentSummary[]>("/documents");

export const getDocument = (id: string, version?: number) =>
  call<DocumentDetail>(
    `/documents/${encodeURIComponent(id)}${version ? `?version=${version}` : ""}`,
  );

export function uploadDocument(type: string, file: File) {
  const form = new FormData();
  form.set("type", type);
  form.set("file", file);
  // No Content-Type header: the browser sets the multipart boundary itself.
  return call<DocumentDetail>("/documents", { method: "POST", body: form });
}

export function uploadVersion(id: string, file: File) {
  const form = new FormData();
  form.set("file", file);
  return call<DocumentDetail>(`/documents/${encodeURIComponent(id)}/versions`, {
    method: "POST",
    body: form,
  });
}

export const reviewValue = (id: string, body: ReviewRequest) =>
  call<ValueDto>(`/values/${encodeURIComponent(id)}/review`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

/** A value the model missed, typed in by the reviewer. */
export const addValue = (id: string, body: AddValueRequest) =>
  call<ValueDto>(`/documents/${encodeURIComponent(id)}/values`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

export const retryDocument = (id: string) =>
  call<DocumentDetail>(`/documents/${encodeURIComponent(id)}/retry`, {
    method: "POST",
  });

export const fileUrl = (id: string, version: number) =>
  `${BASE}/documents/${encodeURIComponent(id)}/versions/${version}/file`;
