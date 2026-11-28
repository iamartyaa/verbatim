import {
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type { DocumentDetail, ReviewRequest, ValueDto } from "@verbatim/core";
import { ArrowLeft, ArrowRight, FilePlus2, Quote } from "lucide-react";
import { AnimatePresence, LayoutGroup, motion } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { Link, useNavigate, useParams, useSearchParams } from "react-router";
import { ThinkingShimmer } from "@/components/agents/loading-states/thinking-shimmer";
import {
  Alert,
  AlertAction,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
} from "@/components/motion/alert";
import { Button, StatefulButton } from "@/components/motion/button";
import { Card } from "@/components/motion/card";
import { confetti } from "@/components/motion/confetti";
import { Input } from "@/components/motion/input";
import { Tabs, TabsList, TabsTrigger } from "@/components/motion/tabs";
import { AnimatedTabs } from "@/components/rare/animated-tab";
import LoadingSpinner from "@/components/rare/loading-spinner";
import { cn } from "@/lib/utils";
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
  groupValues,
  orderedValues,
  pdfProblem,
  shouldPoll,
  splitAtEvidence,
} from "./logic.ts";
import {
  DocGlyph,
  EASE_LOMI,
  Kbd,
  NeedHeadline,
  ReviewBar,
  type ReviewTone,
  Skeleton,
  StateBadge,
  StatusBadge,
} from "./ui.tsx";

type ReviewVars = { valueId: string; body: ReviewRequest };

const PAGE = "mx-auto max-w-[1240px] px-6 pb-24";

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

  // Why the last picked file was refused before upload; the server's own error shows otherwise.
  const [versionProblem, setVersionProblem] = useState<string | null>(null);
  const newVersion = useMutation({
    mutationFn: (file: File) => uploadVersion(id, file),
    onSuccess: (d) => {
      qc.setQueryData(["document", id, null], d);
      refresh();
      // Drop ?version so the screen follows the new current version.
      navigate(`/documents/${id}`);
    },
  });

  if (doc.isPending)
    return (
      <main className={PAGE}>
        <Skeleton className="mt-12 h-20 w-1/2" />
        <div className="mt-10 grid gap-8 lg:grid-cols-2">
          <Skeleton className="h-96" />
          <Skeleton className="h-96" />
        </div>
      </main>
    );
  if (doc.error)
    return (
      <main className={PAGE}>
        <Alert variant="destructive" className="mt-12">
          <AlertIcon />
          <AlertContent>
            <AlertTitle>Could not load this PDF</AlertTitle>
            <AlertDescription>{doc.error.message}</AlertDescription>
          </AlertContent>
        </Alert>
        <BackLink />
      </main>
    );

  const d = doc.data;
  const readOnly = d.version !== d.current_version;
  const busy = d.status === "queued" || d.status === "extracting";

  return (
    <main className={PAGE}>
      <div className="flex flex-wrap items-end justify-between gap-6 pt-7">
        <div className="min-w-0">
          <BackLink />
          <h1 className="mt-3 text-[clamp(1.9rem,3.4vw,2.75rem)] font-semibold leading-tight tracking-[-0.035em]">
            {d.title}
          </h1>
          <div className="mt-4 flex flex-wrap items-center gap-3">
            {/* LayoutGroup gives this switch its own sliding pill, apart from any other tabs on the page. */}
            <LayoutGroup id="versions">
              <AnimatedTabs
                className="justify-start"
                tabs={d.versions.map((v) => ({
                  id: String(v.version),
                  label:
                    v.version === d.current_version
                      ? `v${v.version}, current`
                      : `v${v.version}`,
                }))}
                activeTab={String(d.version)}
                onChange={(v) =>
                  navigate(
                    Number(v) === d.current_version
                      ? `/documents/${id}`
                      : `/documents/${id}?version=${v}`,
                  )
                }
              />
            </LayoutGroup>
            <StatusBadge status={d.status} />
            <span className="font-mono text-xs text-muted-foreground">
              {d.type}
            </span>
          </div>
        </div>
        <div className="flex flex-col items-end gap-2">
          <StatefulButton
            variant="secondary"
            state={newVersion.isPending ? "loading" : "idle"}
            loadingText="Uploading"
            icon={<FilePlus2 className="size-4" />}
            onClick={() => fileInput.current?.click()}
          >
            Add new version
          </StatefulButton>
          {/* A real file input, hidden; the button above is its visible label. */}
          <input
            ref={fileInput}
            type="file"
            accept="application/pdf"
            hidden
            onChange={async (e) => {
              const input = e.currentTarget;
              const file = input.files?.[0];
              input.value = "";
              if (!file) return;
              newVersion.reset();
              const why = await pdfProblem(file);
              setVersionProblem(why);
              if (!why) newVersion.mutate(file);
            }}
          />
          {(versionProblem ?? newVersion.error) && (
            <p role="alert" className="text-sm text-fail-ink">
              {versionProblem ?? newVersion.error?.message}
            </p>
          )}
        </div>
      </div>

      {readOnly && (
        <Alert variant="info" className="mt-6">
          <AlertIcon />
          <AlertContent>
            <AlertDescription>
              Version {d.version} is read-only. Review{" "}
              <Link
                to={`/documents/${id}`}
                className="font-semibold underline underline-offset-2"
              >
                the latest version, v{d.current_version}
              </Link>
              .
            </AlertDescription>
          </AlertContent>
        </Alert>
      )}

      {busy ? (
        <section className="grid place-items-center gap-7 py-24 text-center">
          <DocGlyph status={d.status} size={112} />
          <ThinkingShimmer className="text-3xl font-semibold tracking-[-0.03em]">
            {d.status === "queued" ? "In the queue" : "Reading PDF"}
          </ThinkingShimmer>
          <LoadingSpinner text="Values will appear here once ready" />
        </section>
      ) : d.status === "failed" ? (
        <section className="grid place-items-center gap-7 py-20">
          <DocGlyph status="failed" size={112} />
          <Alert variant="destructive" className="max-w-xl">
            <AlertIcon />
            <AlertContent>
              <AlertTitle>Reading failed</AlertTitle>
              <AlertDescription>
                {d.error ?? "No reason was given."}
                {retry.error ? ` ${retry.error.message}` : ""}
              </AlertDescription>
            </AlertContent>
            {!readOnly && (
              <AlertAction>
                <StatefulButton
                  size="sm"
                  state={retry.isPending ? "loading" : "idle"}
                  loadingText="Retrying"
                  onClick={() => retry.mutate()}
                >
                  Retry
                </StatefulButton>
              </AlertAction>
            )}
          </Alert>
        </section>
      ) : (
        <Values doc={d} readOnly={readOnly} review={review} />
      )}
    </main>
  );
}

function BackLink() {
  return (
    <Link
      to="/"
      className="group inline-flex items-center gap-1.5 text-sm font-medium text-muted-foreground transition-colors duration-150 ease-lomi hover:text-ink"
    >
      <ArrowLeft className="size-4 transition-transform duration-150 ease-lomi group-hover:-translate-x-0.5" />
      Documents
    </Link>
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
  // Rows the reviewer reopened with "Check again", so they show Approve and Correct.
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

  // Confetti only for the moment the last value is reviewed, not for opening a finished document.
  const wasPending = useRef(p.pending);
  useEffect(() => {
    if (wasPending.current > 0 && p.pending === 0 && !readOnly)
      confetti({ count: 110 });
    wasPending.current = p.pending;
  }, [p.pending, readOnly]);

  const canAct = (v: ValueDto) =>
    !readOnly && (v.state === "pending" || reopened.includes(v.id));

  const select = (v: ValueDto | undefined) => {
    if (!v) return;
    setSelectedId(v.id);
    document
      .getElementById(`row-${v.id}`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  const done = (v: ValueDto) => {
    setReopened((r) => r.filter((x) => x !== v.id));
    setCorrecting(null);
  };

  // The value to land on after this one is dealt with: the next that needs the reviewer, else any other.
  const nextNeed = (v: ValueDto) => {
    const i = groups.needsYou.findIndex((x) => x.id === v.id);
    return i < 0
      ? undefined
      : (groups.needsYou[i + 1] ?? groups.needsYou.find((x) => x.id !== v.id));
  };

  const approve = (v: ValueDto) => {
    review.mutate(
      { valueId: v.id, body: { action: "approve" } },
      { onSuccess: () => done(v) },
    );
    // Move on at once, so A, A, A works through the list.
    select(nextNeed(v));
  };

  const correct = (v: ValueDto, value: string, note: string) => {
    const next = nextNeed(v);
    review.mutate(
      {
        valueId: v.id,
        body: { action: "correct", value, note: note || undefined },
      },
      {
        // A correction waits for the server, so the selection moves only once it is saved.
        onSuccess: () => {
          done(v);
          select(next);
        },
      },
    );
  };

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

  const group = (title: string, note: string, values: ValueDto[]) =>
    values.length > 0 && (
      <section>
        <h3 className="mb-3 flex items-baseline gap-2.5 text-[15px] font-semibold">
          {title}
          <span className="text-[13px] font-normal text-muted-foreground">
            {note}
          </span>
        </h3>
        <div className="flex flex-col gap-3">{values.map(row)}</div>
      </section>
    );

  return (
    <>
      <section className="grid gap-x-16 gap-y-6 pt-9 pb-8 md:grid-cols-[1.3fr_1fr] md:items-end">
        <div>
          <NeedHeadline
            as="h2"
            size="md"
            pending={p.pending}
            done={`All ${p.total} checked`}
          />
          {allDone && (
            <p className="mt-4 text-lg text-muted-foreground">
              {next ? (
                <Link
                  to={`/documents/${next.id}`}
                  className="group inline-flex items-center gap-1 font-semibold text-brand-ink"
                >
                  Open {next.title}
                  <ArrowRight className="size-4 transition-transform duration-150 ease-lomi group-hover:translate-x-1" />
                </Link>
              ) : (
                "No other documents left."
              )}
            </p>
          )}
        </div>
        <ReviewBar progress={p} legend />
      </section>

      <div className="grid gap-8 lg:grid-cols-2">
        {/* LayoutGroup: when a card changes group, the cards around it glide instead of jumping. */}
        <LayoutGroup id="values">
          <div className="flex min-w-0 flex-col gap-8">
            {group(
              "To check",
              changed > 0
                ? `${changed} updated from v${prevVersion}`
                : `${groups.needsYou.length} new`,
              groups.needsYou,
            )}
            {group(
              "Carried over",
              `${groups.carriedOver.length} unchanged since v${prevVersion}`,
              groups.carriedOver,
            )}
            {group(
              "Checked",
              `${groups.reviewed.length} checked here`,
              groups.reviewed,
            )}
            {!readOnly && (
              <p className="flex flex-wrap items-center gap-x-5 gap-y-2 text-[13px] text-muted-foreground">
                <span className="flex items-center gap-1.5">
                  <Kbd>J</Kbd>
                  <Kbd>K</Kbd> move
                </span>
                <span className="flex items-center gap-1.5">
                  <Kbd>A</Kbd> approve
                </span>
                <span className="flex items-center gap-1.5">
                  <Kbd>C</Kbd> correct
                </span>
              </p>
            )}
          </div>
        </LayoutGroup>
        <div className="min-w-0 self-start lg:sticky lg:top-24">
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
  if (v.state === "approved" && v.value === null) return "Approved missing";
  return null;
}

// The selected tab is a soft tint, not a filled block: the one filled button on the screen is Approve.
const QUIET_TAB = {
  indicatorClassName: "bg-brand-soft",
  className: "[&_[data-tabs-label]]:text-brand-ink",
};

// A plain pending value gets no badge: the "To check" heading already says it, and a badge on
// every row would point at nothing. A badge here always means something extra: a gap or a change.
function badgeFor(v: ValueDto, version: number): [ReviewTone, string] | null {
  if (v.state === "pending") {
    if (v.value === null) return ["gap", "Gap"];
    if (v.change === "changed") return ["pending", `Changed in v${version}`];
    return null;
  }
  if (v.state === "approved") return ["approved", "Approved"];
  if (v.state === "corrected") return ["corrected", "Corrected"];
  return ["carried", "Carried over"];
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
  const badge = badgeFor(v, props.version);

  return (
    <motion.div
      layout="position"
      transition={{ duration: 0.4, ease: EASE_LOMI }}
    >
      {/* Click selects the row for the document pane; J and K do the same from the keyboard. */}
      <Card
        id={`row-${v.id}`}
        onClick={props.onSelect}
        className={cn(
          "scroll-mt-28 cursor-pointer gap-0 bg-card p-5 transition-[border-color,box-shadow,background-color] duration-150 ease-lomi",
          selected
            ? "border-brand shadow-[0_0_0_4px_var(--brand-soft)]"
            : "hover:border-border-strong",
          // Rows that need nothing sit back, so the eye goes to the ones that do.
          v.state !== "pending" && !selected && "bg-transparent",
        )}
      >
        <div className="flex items-center justify-between gap-3">
          <span className="rounded-[4px] bg-muted px-1.5 py-0.5 font-mono text-xs text-muted-foreground">
            {v.field}
          </span>
          {badge && <StateBadge tone={badge[0]}>{badge[1]}</StateBadge>}
        </div>
        <p
          className={cn(
            "mt-3 text-[26px] font-semibold leading-tight tracking-[-0.025em] [overflow-wrap:anywhere]",
            v.effective_value === null && "text-muted-foreground",
          )}
        >
          {v.effective_value ?? "Missing"}
        </p>
        {prev && (
          <p className="mt-1 text-sm text-muted-foreground [&_s]:text-fail-ink">
            {prev}
          </p>
        )}
        {v.evidence === null ? (
          <blockquote className="mt-4 rounded-[8px] bg-need-soft px-3.5 py-3 text-sm leading-relaxed text-need-ink">
            {v.gap_reason ?? "Not stated in this document."}
          </blockquote>
        ) : (
          <blockquote className="mt-4 flex gap-2.5 rounded-[8px] bg-brand-soft/70 px-3.5 py-3 font-mono text-[13px] leading-relaxed text-brand-ink">
            <Quote
              aria-hidden="true"
              className="mt-0.5 size-3.5 shrink-0 opacity-60"
            />
            <span className="[overflow-wrap:anywhere]">{v.evidence}</span>
          </blockquote>
        )}
        {canAct && !correcting && (
          <div className="mt-4 flex flex-wrap gap-2">
            <Button
              // The selected row holds the screen's one filled button; every other row is outlined.
              variant={selected ? "primary" : "secondary"}
              size="sm"
              disabled={props.saving}
              // Approve moves the selection to the next pending value. Without this the
              // click would bubble to the row and select the approved one again.
              onClick={(e) => {
                e.stopPropagation();
                props.onApprove();
              }}
            >
              {gap ? "Approve missing" : "Approve"}
              {selected && <Kbd>A</Kbd>}
            </Button>
            <Button variant="secondary" size="sm" onClick={props.onCorrect}>
              {gap ? "Set value" : "Correct"}
              {selected && <Kbd>C</Kbd>}
            </Button>
          </div>
        )}
        {!canAct && !props.readOnly && (
          <Button
            variant="ghost"
            size="sm"
            className="mt-3 -ml-3 self-start"
            onClick={props.onReopen}
          >
            Check again
          </Button>
        )}
        <AnimatePresence initial={false}>
          {correcting && (
            <motion.form
              key="correct"
              initial={{ height: 0, opacity: 0 }}
              animate={{ height: "auto", opacity: 1 }}
              exit={{ height: 0, opacity: 0 }}
              transition={{ duration: 0.3, ease: EASE_LOMI }}
              className="overflow-hidden"
              onSubmit={(e) => {
                e.preventDefault();
                const f = new FormData(e.currentTarget);
                props.onSave(String(f.get("value")), String(f.get("note")));
              }}
              onKeyDown={(e) => e.key === "Escape" && props.onCancel()}
            >
              {/* Padding so the inputs' focus rings are not clipped by the height animation. */}
              <div className="flex flex-col gap-3 px-1 pt-4 pb-1">
                <Input
                  name="value"
                  label="Correct entry"
                  defaultValue={v.effective_value ?? ""}
                  required
                  // Focus moves here because C (or the button) asked to type; Escape or Cancel leaves.
                  autoFocus
                />
                <Input name="note" label="Add a note for the next reviewer" />
                <div className="flex gap-2">
                  <StatefulButton
                    type="submit"
                    size="sm"
                    state={props.saving ? "loading" : "idle"}
                    loadingText="Saving"
                  >
                    Save change
                  </StatefulButton>
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={props.onCancel}
                  >
                    Cancel
                  </Button>
                </div>
              </div>
            </motion.form>
          )}
        </AnimatePresence>
        {props.error && (
          <p role="alert" className="mt-3 text-sm text-fail-ink">
            {props.error}
          </p>
        )}
      </Card>
    </motion.div>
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
      body.current.scrollTo({
        top: mark.current.offsetTop - body.current.clientHeight / 3,
        behavior: "smooth",
      });
  }, [selected?.id, tab]);

  return (
    <Card className="gap-0 overflow-hidden bg-card py-0">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-3">
        <Tabs<"text" | "pdf">
          value={tab}
          onValueChange={setTab}
          variant="segment"
        >
          <TabsList>
            <TabsTrigger value="text" {...QUIET_TAB}>
              Parsed text
            </TabsTrigger>
            <TabsTrigger value="pdf" {...QUIET_TAB}>
              Original PDF
            </TabsTrigger>
          </TabsList>
        </Tabs>
        {tab === "pdf" ? (
          // The panel is narrow, so the full-size page is one click away.
          <a
            className="text-xs font-semibold text-brand-ink underline-offset-4 hover:underline"
            href={fileUrl(d.id, d.version)}
            target="_blank"
            rel="noreferrer"
          >
            Open full size
          </a>
        ) : (
          <span className="font-mono text-xs text-muted-foreground">
            v{d.version}
            {h ? `, quote on line ${h.line}` : ""}
          </span>
        )}
      </div>
      {tab === "pdf" ? (
        <iframe
          className="h-[68dvh] w-full"
          title={`Original PDF, version ${d.version}`}
          // Fit the page to the panel's width and hide the viewer's thumbnail strip, so the text is as large as it can be.
          src={`${fileUrl(d.id, d.version)}#view=FitH&navpanes=0`}
        />
      ) : (
        <pre
          ref={body}
          className="relative max-h-[68dvh] overflow-auto px-6 py-5 font-mono text-[13px] leading-[1.75] whitespace-pre-wrap text-ink/80"
        >
          {d.parsed_text === null ? (
            "No parsed text for this version."
          ) : h ? (
            <>
              {h.before}
              {/* Keyed by the value, so the highlighter stroke is drawn again for each selection. */}
              <mark key={selected?.id} ref={mark} className="quote-mark">
                {h.quote}
              </mark>
              {h.after}
            </>
          ) : (
            d.parsed_text
          )}
        </pre>
      )}
    </Card>
  );
}
