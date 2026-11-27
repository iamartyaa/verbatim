import {
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { DocumentDetail, ReviewRequest, ValueDto } from "@verbatim/core";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import {
  fileUrl,
  getDocument,
  listDocuments,
  retryDocument,
  reviewValue,
  uploadVersion,
} from "./api.ts";
import {
  approveLocally,
  cellsFromValues,
  groupValues,
  orderedValues,
  reviewHeadline,
  shouldPoll,
  splitAtEvidence,
} from "./logic.ts";
import { Chip, Meter, StatusChip } from "./ui.tsx";

type ReviewVars = { valueId: string; body: ReviewRequest };

export function Review() {
  const { id = "" } = useParams();
  const [params] = useSearchParams();
  // null means "the current version"; it is also the cache key the upload panel seeds.
  const version = params.get("version") ? Number(params.get("version")) : null;
  const key = ["document", id, version];
  const qc = useQueryClient();
  const navigate = useNavigate();
  const fileInput = useRef<HTMLInputElement>(null);

  const doc = useQuery({
    queryKey: key,
    queryFn: () => getDocument(id, version ?? undefined),
    // Poll while this version, or a newer one, is still being read; stop once all have settled (C9).
    refetchInterval: (q) => {
      const d = q.state.data;
      return d && shouldPoll([d.status, ...d.versions.map((v) => v.status)])
        ? 2000
        : false;
    },
  });

  // Anything that changes a document refreshes both this screen and the list.
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["document", id] });
    qc.invalidateQueries({ queryKey: ["documents"] });
  };

  const review = useMutation({
    mutationFn: ({ valueId, body }: ReviewVars) => reviewValue(valueId, body),
    // Approve shows at once and saves behind it (Doherty threshold). Corrections wait for the server,
    // because the reviewer typed them and should see they were accepted.
    onMutate: async ({ valueId, body }: ReviewVars) => {
      if (body.action !== "approve") return {};
      await qc.cancelQueries({ queryKey: key });
      const before = qc.getQueryData<DocumentDetail>(key);
      if (before) qc.setQueryData(key, approveLocally(before, valueId));
      return { before };
    },
    onError: (_e, _vars, ctx) => {
      if (ctx?.before) qc.setQueryData(key, ctx.before);
    },
    onSettled: refresh,
  });

  const retry = useMutation({
    mutationFn: () => retryDocument(id),
    onSettled: refresh,
  });

  const newVersion = useMutation({
    mutationFn: (file: File) => uploadVersion(id, file),
    onSuccess: (d) => {
      qc.setQueryData(["document", id, null], d);
      refresh();
      // Drop ?version so the screen follows the new current version.
      navigate(`/documents/${id}`);
    },
  });

  if (doc.isPending) return <main className="vb-page" />;
  if (doc.error)
    return (
      <main className="vb-page">
        <p className="vb-err">{doc.error.message}</p>
        <Link to="/" className="vb-link">
          Back to documents
        </Link>
      </main>
    );

  const d = doc.data;
  const readOnly = d.version !== d.current_version;

  return (
    <main className="vb-page">
      <div className="vb-head">
        <div className="vb-head-main">
          <span>
            <span className="vb-path">/documents/{d.id}</span>
          </span>
          <h1 className="vb-title">{d.title}</h1>
          <div className="vb-meta">
            {/* biome-ignore lint/a11y/useSemanticElements: the design system draws the switch as a span group; a fieldset brings its own border and legend */}
            <span className="vb-seg" role="group" aria-label="Version">
              {d.versions.map((v) => (
                <button
                  key={v.version}
                  type="button"
                  aria-pressed={v.version === d.version}
                  onClick={() =>
                    navigate(
                      v.version === d.current_version
                        ? `/documents/${id}`
                        : `/documents/${id}?version=${v.version}`,
                    )
                  }
                >
                  {v.version === d.current_version
                    ? `v${v.version}, current`
                    : `v${v.version}`}
                </button>
              ))}
            </span>
            <StatusChip status={d.status} />
            <span className="vb-path vb-path-bare">{d.type}</span>
          </div>
        </div>
        <div className="vb-cell-stack">
          <button
            type="button"
            className="vb-btn vb-btn-secondary"
            disabled={newVersion.isPending}
            onClick={() => fileInput.current?.click()}
          >
            {newVersion.isPending ? "Uploading" : "Upload new version"}
          </button>
          {/* A real file input, hidden; the button above is its visible label. */}
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf"
            hidden
            onChange={(e) => {
              const file = e.currentTarget.files?.[0];
              if (file) newVersion.mutate(file);
              e.currentTarget.value = "";
            }}
          />
          {newVersion.error && (
            <span className="vb-err">{newVersion.error.message}</span>
          )}
        </div>
      </div>

      {readOnly && (
        <p className="vb-sub">
          Version {d.version} is read-only. Reviews go on{" "}
          <Link to={`/documents/${id}`} className="vb-link">
            the current version, v{d.current_version}
          </Link>
          .
        </p>
      )}

      {d.status === "queued" || d.status === "extracting" ? (
        <p className="vb-sub">
          {d.status === "queued" ? "Waiting to be read." : "Reading the PDF."}{" "}
          Values appear here when extraction ends.
        </p>
      ) : d.status === "failed" ? (
        <div className="vb-need">
          <div className="vb-need-main">
            <h2 className="vb-display">Extraction failed</h2>
            <p className="vb-err">{d.error ?? "No reason was given."}</p>
            {retry.error && <p className="vb-err">{retry.error.message}</p>}
          </div>
          {!readOnly && (
            <button
              type="button"
              className="vb-btn"
              disabled={retry.isPending}
              onClick={() => retry.mutate()}
            >
              Retry
            </button>
          )}
        </div>
      ) : (
        <Values doc={d} readOnly={readOnly} review={review} />
      )}
    </main>
  );
}

type ReviewMutation = UseMutationResult<
  ValueDto,
  Error,
  ReviewVars,
  { before?: DocumentDetail }
>;

function Values({
  doc: d,
  readOnly,
  review,
}: {
  doc: DocumentDetail;
  readOnly: boolean;
  review: ReviewMutation;
}) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [correcting, setCorrecting] = useState<string | null>(null);
  // Rows the reviewer reopened with "Review again", so they show Approve and Correct.
  const [reopened, setReopened] = useState<string[]>([]);
  const [tab, setTab] = useState<"text" | "pdf">("text");

  const groups = groupValues(d.values);
  const ordered = orderedValues(d.values);
  const selected = ordered.find((v) => v.id === selectedId) ?? ordered[0];
  const p = d.progress;

  const allDone = p.pending === 0;
  const others = useQuery({
    queryKey: ["documents"],
    queryFn: listDocuments,
    enabled: allDone,
  });
  const next = others.data?.find(
    (o) => o.id !== d.id && o.progress.pending > 0,
  );

  const canAct = (v: ValueDto) =>
    !readOnly && (v.state === "pending" || reopened.includes(v.id));

  const select = (v: ValueDto | undefined) => {
    if (!v) return;
    setSelectedId(v.id);
    document
      .getElementById(`row-${v.id}`)
      ?.scrollIntoView({ block: "nearest" });
  };

  const done = (v: ValueDto) => {
    setReopened((r) => r.filter((x) => x !== v.id));
    setCorrecting(null);
  };

  const approve = (v: ValueDto) => {
    review.mutate(
      { valueId: v.id, body: { action: "approve" } },
      { onSuccess: () => done(v) },
    );
    // Move on to the next value that needs the reviewer, so A, A, A works through the list.
    const i = groups.needsYou.findIndex((x) => x.id === v.id);
    if (i >= 0)
      select(
        groups.needsYou[i + 1] ?? groups.needsYou.find((x) => x.id !== v.id),
      );
  };

  const correct = (v: ValueDto, value: string, note: string) =>
    review.mutate(
      {
        valueId: v.id,
        body: { action: "correct", value, note: note || undefined },
      },
      { onSuccess: () => done(v) },
    );

  // No dependency list on purpose: the handler is re-bound each render so it never reads stale state.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Typing a correction must never trigger a shortcut.
      const t = e.target as HTMLElement;
      if (t.closest("input, textarea, select, [contenteditable]")) return;
      const i = ordered.findIndex((v) => v.id === selected?.id);
      const k = e.key.toLowerCase();
      if (k === "j") select(ordered[Math.min(i + 1, ordered.length - 1)]);
      else if (k === "k") select(ordered[Math.max(i - 1, 0)]);
      else if (k === "a" && selected && canAct(selected)) approve(selected);
      else if (k === "c" && selected && canAct(selected))
        setCorrecting(selected.id);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  const prevVersion =
    d.values.find((v) => v.previous)?.previous?.version ?? d.version - 1;
  const changed = groups.needsYou.filter((v) => v.change === "changed").length;
  const doneCount = p.total - p.pending;

  const row = (v: ValueDto) => (
    <ValueRow
      key={v.id}
      v={v}
      version={d.version}
      selected={v.id === selected?.id}
      canAct={canAct(v)}
      readOnly={readOnly}
      correcting={correcting === v.id}
      error={
        review.isError && review.variables?.valueId === v.id
          ? review.error.message
          : null
      }
      saving={review.isPending && review.variables?.valueId === v.id}
      onSelect={() => setSelectedId(v.id)}
      onApprove={() => approve(v)}
      onCorrect={() => setCorrecting(v.id)}
      onCancel={() => setCorrecting(null)}
      onSave={(value, note) => correct(v, value, note)}
      onReopen={() => setReopened((r) => [...r, v.id])}
    />
  );

  return (
    <>
      <div className="vb-need">
        <div className="vb-need-main">
          <h2 className="vb-display">{reviewHeadline(p)}</h2>
          {allDone && (
            <p className="vb-sub">
              {next ? (
                <>
                  Next:{" "}
                  <Link to={`/documents/${next.id}`} className="vb-link">
                    {next.title}
                  </Link>
                </>
              ) : (
                "No other document needs you."
              )}
            </p>
          )}
        </div>
        <Meter
          large
          cells={cellsFromValues(d.values)}
          label={
            <>
              <b>
                {doneCount} of {p.total}
              </b>{" "}
              done
            </>
          }
        />
      </div>

      <div className="vb-panes">
        <div className="vb-col">
          {groups.needsYou.length > 0 && (
            <>
              <h3 className="vb-group-head">
                Needs you{" "}
                <span>
                  {changed > 0
                    ? `${changed} changed since v${prevVersion}`
                    : `${groups.needsYou.length} to check`}
                </span>
              </h3>
              <div className="vb-region">{groups.needsYou.map(row)}</div>
            </>
          )}
          {groups.carriedOver.length > 0 && (
            <>
              <h3 className="vb-group-head vb-gap-above">
                Carried over{" "}
                <span>
                  {groups.carriedOver.length} with the same evidence as v
                  {prevVersion}
                </span>
              </h3>
              <div className="vb-region">{groups.carriedOver.map(row)}</div>
            </>
          )}
          {groups.reviewed.length > 0 && (
            <>
              <h3 className="vb-group-head vb-gap-above">
                Reviewed <span>{groups.reviewed.length} in this version</span>
              </h3>
              <div className="vb-region">{groups.reviewed.map(row)}</div>
            </>
          )}
          {!readOnly && (
            <div className="vb-hint">
              <span>
                <span className="vb-kbd">J</span>
                <span className="vb-kbd">K</span> move
              </span>
              <span>
                <span className="vb-kbd">A</span> approve
              </span>
              <span>
                <span className="vb-kbd">C</span> correct
              </span>
            </div>
          )}
        </div>
        <div className="vb-col vb-col-sticky">
          <DocPane doc={d} selected={selected} tab={tab} setTab={setTab} />
        </div>
      </div>
    </>
  );
}

function prevLine(v: ValueDto): React.ReactNode {
  const prev = v.previous;
  if (v.change === "changed" && prev) {
    // What the reviewer last accepted for this field: the correction if there was one.
    const was = prev.review?.corrected_value ?? prev.value;
    const how = !prev.review
      ? "not reviewed"
      : prev.review.action === "correct"
        ? "corrected"
        : "approved";
    return (
      <>
        v{prev.version} was <s>{was ?? "no value"}</s>, {how}
      </>
    );
  }
  if (v.state === "carried_over")
    return `${v.review?.action === "correct" ? "Corrected" : "Approved"} in v${prev?.version ?? "an earlier version"}`;
  if (v.state === "corrected")
    // Decision B2: the LLM's value stays visible beside the correction.
    return (
      <>
        Corrected from <s>{v.value ?? "no value"}</s>
        {v.review?.note ? `. ${v.review.note}` : ""}
      </>
    );
  if (v.state === "approved" && v.value === null) return "Confirmed missing";
  return null;
}

function chipFor(v: ValueDto, version: number) {
  if (v.state === "pending") {
    if (v.value === null) return <Chip kind="gap">Gap</Chip>;
    if (v.change === "changed")
      return <Chip kind="pending">{`Changed in v${version}`}</Chip>;
    return <Chip kind="pending">Pending</Chip>;
  }
  if (v.state === "approved") return <Chip kind="approved">Approved</Chip>;
  if (v.state === "corrected") return <Chip kind="corrected">Corrected</Chip>;
  return <Chip kind="carried">Carried over</Chip>;
}

function ValueRow(props: {
  v: ValueDto;
  version: number;
  selected: boolean;
  canAct: boolean;
  readOnly: boolean;
  correcting: boolean;
  error: string | null;
  saving: boolean;
  onSelect: () => void;
  onApprove: () => void;
  onCorrect: () => void;
  onCancel: () => void;
  onSave: (value: string, note: string) => void;
  onReopen: () => void;
}) {
  const { v, selected, canAct, correcting } = props;
  const gap = v.value === null;
  const prev = prevLine(v);
  // The selected row holds the screen's one primary button; every other row is secondary.
  const approveClass = selected ? "vb-btn" : "vb-btn vb-btn-secondary";
  const quiet = v.state !== "pending";

  return (
    // Click selects the row for the document pane; J and K do the same from the keyboard.
    // biome-ignore lint/a11y/useKeyWithClickEvents: J and K are the keyboard equivalent
    <article
      id={`row-${v.id}`}
      className={`vb-row${selected ? " is-selected" : ""}${quiet ? " is-quiet" : ""}`}
      onClick={props.onSelect}
    >
      <div className="vb-row-main">
        <span>
          <span className="vb-path">{v.field}</span>
        </span>
        <div
          className={`vb-value${v.effective_value === null ? " is-gap" : ""}`}
        >
          {v.effective_value ?? "No value"}
        </div>
        {prev && <div className="vb-prev">{prev}</div>}
      </div>
      {v.evidence === null ? (
        <blockquote className="vb-quote is-reason">
          {v.gap_reason ?? "The document does not state this value."}
        </blockquote>
      ) : (
        <blockquote className="vb-quote">{v.evidence}</blockquote>
      )}
      <div className="vb-row-side">
        {chipFor(v, props.version)}
        {canAct && !correcting && (
          <div className="vb-actions">
            <button
              type="button"
              className={approveClass}
              disabled={props.saving}
              // Approve moves the selection to the next pending value. Without this the
              // click would bubble to the row and select the approved one again.
              onClick={(e) => {
                e.stopPropagation();
                props.onApprove();
              }}
            >
              {gap ? "Confirm missing" : "Approve"}
              {selected && <span className="vb-kbd">A</span>}
            </button>
            <button
              type="button"
              className="vb-btn vb-btn-secondary"
              onClick={props.onCorrect}
            >
              {gap ? "Add value" : "Correct"}
              {selected && <span className="vb-kbd">C</span>}
            </button>
          </div>
        )}
        {!canAct && !props.readOnly && (
          <button
            type="button"
            className="vb-btn vb-btn-quiet"
            onClick={props.onReopen}
          >
            Review again
          </button>
        )}
      </div>
      {correcting && (
        <form
          className="vb-correct"
          onSubmit={(e) => {
            e.preventDefault();
            const f = new FormData(e.currentTarget);
            props.onSave(String(f.get("value")), String(f.get("note")));
          }}
          onKeyDown={(e) => e.key === "Escape" && props.onCancel()}
        >
          <label className="vb-field">
            Correct value
            <input
              name="value"
              className="vb-input"
              defaultValue={v.effective_value ?? ""}
              required
              // Focus moves here because C (or the button) asked to type; Escape or Cancel leaves.
              // biome-ignore lint/a11y/noAutofocus: the reviewer just asked to type here
              autoFocus
            />
          </label>
          <label className="vb-field">
            Note, if it helps the next reviewer
            <input name="note" className="vb-input" />
          </label>
          <div className="vb-actions">
            <button type="submit" className="vb-btn" disabled={props.saving}>
              Save correction
            </button>
            <button
              type="button"
              className="vb-btn vb-btn-quiet"
              onClick={props.onCancel}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
      {props.error && <p className="vb-err">{props.error}</p>}
    </article>
  );
}

function DocPane({
  doc: d,
  selected,
  tab,
  setTab,
}: {
  doc: DocumentDetail;
  selected: ValueDto | undefined;
  tab: "text" | "pdf";
  setTab: (t: "text" | "pdf") => void;
}) {
  const body = useRef<HTMLPreElement>(null);
  const mark = useRef<HTMLElement>(null);
  const h =
    d.parsed_text && selected
      ? splitAtEvidence(
          d.parsed_text,
          selected.evidence_start,
          selected.evidence_end,
        )
      : null;

  // Scroll only the text pane, never the page, so the selected row stays where the reviewer left it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: re-run when the selection changes
  useEffect(() => {
    if (body.current && mark.current)
      body.current.scrollTop =
        mark.current.offsetTop - body.current.clientHeight / 3;
  }, [selected?.id, tab]);

  return (
    <div className="vb-region">
      <div className="vb-doc-head">
        {/* biome-ignore lint/a11y/useSemanticElements: the design system draws the switch as a span group; a fieldset brings its own border and legend */}
        <span className="vb-seg" role="group" aria-label="Document view">
          <button
            type="button"
            aria-pressed={tab === "text"}
            onClick={() => setTab("text")}
          >
            Parsed text
          </button>
          <button
            type="button"
            aria-pressed={tab === "pdf"}
            onClick={() => setTab("pdf")}
          >
            Original PDF
          </button>
        </span>
        <span className="vb-path vb-path-bare">
          v{d.version}
          {tab === "text" && h ? `, quote on line ${h.line}` : ""}
        </span>
      </div>
      {tab === "pdf" ? (
        <iframe
          className="vb-doc-frame"
          title={`Original PDF, version ${d.version}`}
          src={fileUrl(d.id, d.version)}
        />
      ) : (
        <pre ref={body} className="vb-doc-body vb-doc-scroll">
          {d.parsed_text === null ? (
            "No parsed text for this version."
          ) : h ? (
            <>
              {h.before}
              <mark ref={mark}>{h.quote}</mark>
              {h.after}
            </>
          ) : (
            d.parsed_text
          )}
        </pre>
      )}
    </div>
  );
}
