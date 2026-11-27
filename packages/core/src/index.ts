// Shared shapes with no I/O. The db package returns them, the API sends them, the web app reads them.

export type VersionStatus = "queued" | "extracting" | "extracted" | "failed";

/** One row of GET /documents. `version`, `status` and `error` come from the document's current (highest) version. */
export type DocumentSummary = {
  id: string;
  type: string;
  title: string;
  version: number;
  status: VersionStatus;
  error: string | null;
};
