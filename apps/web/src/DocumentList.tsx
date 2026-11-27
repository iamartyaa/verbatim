import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocumentSummary } from "@verbatim/core";
import { useNavigate } from "react-router";
import { listDocuments, retryDocument } from "./api.ts";
import {
  cellsFromProgress,
  listHeadline,
  shouldPoll,
  sortByNeed,
} from "./logic.ts";
import { Meter, StatusChip } from "./ui.tsx";

export function DocumentList() {
  const docs = useQuery({
    queryKey: ["documents"],
    queryFn: listDocuments,
    // A function, so polling turns itself off once nothing is queued or extracting (C9).
    refetchInterval: (q) =>
      shouldPoll((q.state.data ?? []).map((d) => d.status)) ? 2000 : false,
  });

  if (docs.isPending) return <main className="vb-page" />;
  if (docs.error)
    return (
      <main className="vb-page">
        <p className="vb-err">{docs.error.message}</p>
      </main>
    );

  const sorted = sortByNeed(docs.data);
  const pending = sorted.reduce((n, d) => n + d.progress.pending, 0);
  const withWork = sorted.filter((d) => d.progress.pending > 0).length;

  return (
    <main className="vb-page">
      <div className="vb-need">
        <div className="vb-need-main">
          <h1 className="vb-display">{listHeadline(pending)}</h1>
          <p className="vb-sub">
            {sorted.length === 0
              ? "No documents yet. Upload a PDF to start."
              : pending === 0
                ? "Every extracted value has a review."
                : `Across ${withWork} ${withWork === 1 ? "document" : "documents"}.`}
          </p>
        </div>
      </div>
      {sorted.length > 0 && (
        <div className="vb-region">
          <table className="vb-table">
            <thead>
              <tr>
                <th>Document</th>
                <th>Type</th>
                <th>Version</th>
                <th>Extraction</th>
                <th>Review</th>
                <th>
                  <span className="vb-hidden">Action</span>
                </th>
              </tr>
            </thead>
            <tbody>
              {sorted.map((d, i) => (
                <Row key={d.id} doc={d} primary={i === 0} />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </main>
  );
}

function Row({ doc, primary }: { doc: DocumentSummary; primary: boolean }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const retry = useMutation({
    mutationFn: () => retryDocument(doc.id),
    onSettled: () => qc.invalidateQueries({ queryKey: ["documents"] }),
  });
  const p = doc.progress;
  const done = p.total - p.pending;
  const open = () => navigate(`/documents/${doc.id}`);
  // Only the top row gets the primary button: one loud thing per screen.
  const btn = primary ? "vb-btn" : "vb-btn vb-btn-secondary";

  return (
    <tr>
      <td>
        <span className="vb-doc-name">{doc.title}</span>
        <span className="vb-path vb-path-bare">{doc.id}</span>
      </td>
      <td>
        <span className="vb-path">{doc.type}</span>
      </td>
      <td className="vb-num">v{doc.version}</td>
      <td>
        <div className="vb-cell-stack">
          <StatusChip status={doc.status} />
          {doc.status === "failed" && doc.error && (
            <span className="vb-err">{doc.error}</span>
          )}
          {retry.error && <span className="vb-err">{retry.error.message}</span>}
        </div>
      </td>
      <td>
        {p.total === 0 ? (
          <span className="vb-prev">
            {doc.status === "failed"
              ? "Nothing to review yet"
              : "Values appear here when extraction ends"}
          </span>
        ) : (
          <Meter
            cells={cellsFromProgress(p)}
            label={
              p.pending > 0 ? (
                <b>
                  {p.pending} {p.pending === 1 ? "needs" : "need"} you
                </b>
              ) : (
                <>
                  <b>
                    {done} of {p.total}
                  </b>{" "}
                  done
                </>
              )
            }
          />
        )}
      </td>
      <td>
        {p.pending > 0 ? (
          <button type="button" className={btn} onClick={open}>
            Review
          </button>
        ) : doc.status === "failed" ? (
          <button
            type="button"
            className={btn}
            disabled={retry.isPending}
            onClick={() => retry.mutate()}
          >
            Retry
          </button>
        ) : (
          <button
            type="button"
            className={primary ? btn : "vb-btn vb-btn-quiet"}
            onClick={open}
          >
            Open
          </button>
        )}
      </td>
    </tr>
  );
}
