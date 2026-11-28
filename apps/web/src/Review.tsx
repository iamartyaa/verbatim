import {
  type UseMutationResult,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  AddValueRequest,
  DocumentDetail,
  FieldType,
  ReviewRequest,
  ValueDto,
} from "@verbatim/core";
import { ArrowLeft, ArrowRight, FilePlus2, Plus, Quote } from "lucide-react";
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
  addValue,
  fileUrl,
  getDocument,
  listDocuments,
  retryDocument,
  reviewValue,
  uploadVersion,
} from "./api.ts";
import {
  addedByHand,
  approveLocally,
  groupValues,
  orderedValues,
  pdfProblem,
  rowAtLine,
  shouldPoll,
  splitAtEvidence,
  tidyValue,
  valueProblem,
} from "./logic.ts";
import {
  ChoiceRow,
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
    // While another version of the same document loads, keep showing the one on screen.
    // Without this the whole page, version switch included, turns into grey blocks for a moment.
    placeholderData: (prev) => (prev?.id === id ? prev : undefined),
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
      if (body.action !== "approve") return;
      await qc.cancelQueries({ queryKey: key });
      qc.setQueryData<DocumentDetail>(
        key,
        (now) => now && approveLocally(now, valueId),
      );
    },
    // No hand-made undo on failure: the refresh below fetches the truth. Putting back a saved
    // copy would also undo the approvals pressed after this one (A, A, A).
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
  // Two different questions. Is this the newest upload? Can this version be reviewed?
  // They differ while a newer upload is queued, extracting or failed: the last extracted
  // version stays open for review, so a slow or broken upload never stops the work.
  const isCurrent = d.version === d.current_version;
  const readOnly = d.version !== d.reviewable_version;
  const busy = d.status === "queued" || d.status === "extracting";
  const newest = d.versions.at(-1);
  // The version to send the reviewer to from a page that cannot be reviewed.
  const open = d.reviewable_version;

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

      {d.status === "extracted" && readOnly && (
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
      {/* An older version that can still be reviewed, because the newer upload is not ready. */}
      {!readOnly && !isCurrent && newest && (
        <Alert variant="info" className="mt-6">
          <AlertIcon />
          <AlertContent>
            <AlertDescription>
              Version {newest.version}{" "}
              {newest.status === "failed"
                ? "could not be read"
                : "is still being read"}
              . You can keep reviewing version {d.version}. What you check here
              is carried over when version {newest.version} is ready.{" "}
              <Link
                to={`/documents/${id}`}
                className="font-semibold underline underline-offset-2"
              >
                See version {newest.version}
              </Link>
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
          {/* The spinner's own text is a pale shimmer that is hard to read, so the words are ours. */}
          <LoadingSpinner showText={false} />
          <p className="text-sm text-muted-foreground">
            Values will appear here once ready
          </p>
          {open !== null && open !== d.version && (
            <KeepReviewing id={id} version={open} />
          )}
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
            {/* Retry acts on the newest upload only. */}
            {isCurrent && (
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
          {open !== null && open !== d.version && (
            <KeepReviewing id={id} version={open} />
          )}
        </section>
      ) : (
        <Values doc={d} readOnly={readOnly} review={review} />
      )}
    </main>
  );
}

/** Shown under a version that is waiting or failed: the way back to the one that can be reviewed. */
function KeepReviewing({ id, version }: { id: string; version: number }) {
  return (
    <Link
      to={`/documents/${id}?version=${version}`}
      className="group inline-flex items-center gap-1 text-sm font-semibold text-brand-ink"
    >
      Keep reviewing version {version} meanwhile
      <ArrowRight className="size-4 transition-transform duration-150 ease-lomi group-hover:translate-x-1" />
    </Link>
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

type ReviewMutation = UseMutationResult<ValueDto, Error, ReviewVars, void>;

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

  // When the reviewer last scrolled by hand: a wheel, a finger, or a scroll key. Zero means
  // "not since the last selection". See the scroll effect below.
  const scrolledAt = useRef(0);

  const select = (v: ValueDto | undefined) => {
    if (!v) return;
    setSelectedId(v.id);
    // The scroll that brings this row into view is ours, not the reviewer's, so it must not pick another row.
    scrolledAt.current = 0;
    document
      .getElementById(`row-${v.id}`)
      ?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  };

  // Why a row's last save failed, kept per row. The mutation itself only remembers its newest
  // call, so after A, A, A a failure of the first would otherwise show nowhere.
  const [rowErrors, setRowErrors] = useState<Record<string, string>>({});
  const setRowError = (id: string, message: string | null) =>
    setRowErrors(({ [id]: _old, ...rest }) =>
      message ? { ...rest, [id]: message } : rest,
    );

  const done = (v: ValueDto) => {
    setReopened((r) => r.filter((x) => x !== v.id));
    setCorrecting(null);
  };

  // mutateAsync, not mutate: its promise settles for every call. The callbacks passed to
  // mutate() run only for the newest call, which drops the result of an earlier one.
  const save = (v: ValueDto, body: ReviewRequest, then: () => void) => {
    setRowError(v.id, null);
    review
      .mutateAsync({ valueId: v.id, body })
      .then(then, (e: Error) => setRowError(v.id, e.message));
  };

  // The value to land on after this one is dealt with: the next that needs the reviewer, else any other.
  const nextNeed = (v: ValueDto) => {
    const i = groups.needsYou.findIndex((x) => x.id === v.id);
    return i < 0
      ? undefined
      : (groups.needsYou[i + 1] ?? groups.needsYou.find((x) => x.id !== v.id));
  };

  const approve = (v: ValueDto) => {
    save(v, { action: "approve" }, () => done(v));
    // Move on at once, so A, A, A works through the list.
    select(nextNeed(v));
  };

  const correct = (v: ValueDto, value: string, note: string) => {
    const next = nextNeed(v);
    // A correction waits for the server, so the selection moves only once it is saved.
    save(v, { action: "correct", value, note: note || undefined }, () => {
      done(v);
      select(next);
    });
  };

  // No dependency list on purpose: the handler is re-bound each render so it never reads stale state.
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      // Typing a correction must never trigger a shortcut.
      const t = e.target;
      if (
        t instanceof Element &&
        t.closest("input, textarea, select, [contenteditable]")
      )
        return;
      // The upload dialog covers this screen. A key pressed there must not approve a value behind it.
      if (document.querySelector("dialog[open]")) return;
      const i = ordered.findIndex((v) => v.id === selected?.id);
      const k = e.key.toLowerCase();
      if (k === "j") select(ordered[Math.min(i + 1, ordered.length - 1)]);
      else if (k === "k") select(ordered[Math.max(i - 1, 0)]);
      // Not for a value added by hand: approving means "the LLM's value is right", and there
      // is none, so it would blank out what the reviewer typed.
      else if (
        k === "a" &&
        selected &&
        canAct(selected) &&
        !addedByHand(selected)
      )
        approve(selected);
      else if (k === "c" && selected && canAct(selected))
        setCorrecting(selected.id);
      else return;
      e.preventDefault();
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  // Scrolling the page moves the selection with it, so the document on the right always shows the
  // quote of the value being read. The listeners are bound once: binding them again on every
  // render would cancel a measure that was waiting for its frame, and the last scroll would be lost.
  // So the newest rows and state are read through this ref instead.
  const now = useRef({ ordered, correcting });
  now.current = { ordered, correcting };
  useEffect(() => {
    let frame = 0;
    function follow() {
      frame = 0;
      const { ordered, correcting } = now.current;
      // Not while a correction is being typed. And only for a scroll the reviewer made: the page
      // also scrolls by itself (a selected row brought into view, cards changing group, the first
      // load), and none of those may move the selection.
      if (correcting || performance.now() - scrolledAt.current > 1000) return;
      const room = document.documentElement.scrollHeight - window.innerHeight;
      if (room <= 0) return;
      // The reading line slides from the top of the window to the bottom as the page scrolls from
      // start to end. A fixed line could never reach the last rows, because the page ends first.
      const line = (window.scrollY / room) * window.innerHeight;
      const rows = ordered.flatMap((v) => {
        const r = document
          .getElementById(`row-${v.id}`)
          ?.getBoundingClientRect();
        return r ? [{ id: v.id, top: r.top, bottom: r.bottom }] : [];
      });
      const at = rowAtLine(rows, line);
      if (at) setSelectedId(at);
    }
    // At most one measure per painted frame, however many scroll events arrive.
    const onScroll = () => {
      frame ||= requestAnimationFrame(follow);
    };
    const byHand = () => {
      scrolledAt.current = performance.now();
    };
    const SCROLL_KEYS = [
      "ArrowUp",
      "ArrowDown",
      "PageUp",
      "PageDown",
      "Home",
      "End",
      " ",
    ];
    const byKey = (e: KeyboardEvent) => {
      if (SCROLL_KEYS.includes(e.key)) byHand();
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("wheel", byHand, { passive: true });
    window.addEventListener("touchmove", byHand, { passive: true });
    window.addEventListener("keydown", byKey);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("wheel", byHand);
      window.removeEventListener("touchmove", byHand);
      window.removeEventListener("keydown", byKey);
    };
  }, []);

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
      error={rowErrors[v.id] ?? null}
      saving={review.isPending && review.variables?.valueId === v.id}
      // Every Approve waits while a save is on its way: the next card glides into the place
      // of the one just approved, and a double-click must not land on it.
      busy={review.isPending}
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
          {readOnly ? (
            // An old version cannot be checked, so it must not read as "3 to check" or "all done".
            <NeedHeadline
              as="h2"
              size="md"
              pending={0}
              done={`Version ${d.version}, read-only`}
            />
          ) : (
            <NeedHeadline
              as="h2"
              size="md"
              pending={p.pending}
              done={`All ${p.total} checked`}
            />
          )}
          {allDone && !readOnly && (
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
            {/* Above the list, not under it: in a long document the end is far below the fold. */}
            {!readOnly && ordered.length > 0 && (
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
              <AddValue docId={d.id} onAdded={(v) => setSelectedId(v.id)} />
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

// The five stored types in a reviewer's words, each with how to write it.
const VALUE_TYPES: [FieldType, string, string][] = [
  ["string", "Text", "Write it as the document does."],
  ["date", "Date", "Year first, like 2025-03-01."],
  ["money", "Money", "Just the number, like 5230.29."],
  ["percent", "Percent", "Just the number, like 4.2."],
  ["number", "Number", "Just the number, like 24."],
];

/**
 * A value the model missed, typed in by the reviewer. Closed, it is one quiet button under the
 * list; open, a short form. The API stores it as a gap with a correction, so it shows up under
 * "Checked" like any value a reviewer set by hand.
 */
function AddValue({
  docId,
  onAdded,
}: {
  docId: string;
  onAdded: (v: ValueDto) => void;
}) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const [type, setType] = useState<FieldType>("string");
  // Why the typed value cannot be saved, found here before anything is sent.
  const [problem, setProblem] = useState<string | null>(null);
  const add = useMutation({
    mutationFn: (body: AddValueRequest) => addValue(docId, body),
    onSuccess: (v) => {
      qc.invalidateQueries({ queryKey: ["document", docId] });
      qc.invalidateQueries({ queryKey: ["documents"] });
      setOpen(false);
      setType("string");
      onAdded(v);
    },
  });
  const hint = VALUE_TYPES.find(([key]) => key === type)?.[2];

  if (!open)
    return (
      <Button
        variant="secondary"
        className="self-start"
        onClick={() => {
          add.reset();
          setProblem(null);
          setOpen(true);
        }}
      >
        <Plus className="size-4" />
        Add a value the model missed
      </Button>
    );

  return (
    <Card className="gap-0 bg-card p-5">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          const f = new FormData(e.currentTarget);
          const text = (name: string) => String(f.get(name) ?? "").trim();
          // "$5,230.29" becomes "5230.29": people paste what the document shows.
          const value = tidyValue(type, text("value"));
          const why = valueProblem(type, value);
          setProblem(why);
          if (why) return;
          add.mutate({
            field: text("field"),
            type,
            value,
            evidence: text("evidence") || undefined,
            note: text("note") || undefined,
          });
        }}
        onKeyDown={(e) => e.key === "Escape" && setOpen(false)}
        // Any edit clears the last message, so an old error never sits under a fixed value.
        onChange={() => {
          setProblem(null);
          add.reset();
        }}
      >
        <h3 className="text-[15px] font-semibold">
          Add a value the model missed
        </h3>
        <Input
          name="field"
          label="Name"
          placeholder="payment_terms"
          required
          // Focus moves here because the reviewer just asked to type; Escape or Cancel leaves.
          autoFocus
        />
        <p className="-mt-1 px-1 text-[13px] text-muted-foreground">
          Saved in lower case with underscores: "Pet rule" becomes pet_rule.
        </p>
        <Input name="value" label="Value" required />
        {/* Five choices, all in view: the same picker as the upload dialog, not a dropdown. */}
        <ChoiceRow
          legend="Type"
          name="value-type"
          options={VALUE_TYPES.map(([key, word]) => [key, word] as const)}
          value={type}
          onChange={setType}
          className="grid-cols-3 sm:grid-cols-5"
          legendClassName="px-1 text-sm font-medium"
        />
        <p className="-mt-1 px-1 text-[13px] text-muted-foreground">{hint}</p>
        <Input
          name="evidence"
          label="Quote from the document (optional)"
          placeholder="Copy the exact words that prove it"
        />
        <Input name="note" label="Note (optional)" />
        <div className="flex gap-2">
          <StatefulButton
            type="submit"
            size="sm"
            state={add.isPending ? "loading" : "idle"}
            loadingText="Saving"
          >
            Save value
          </StatefulButton>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => setOpen(false)}
          >
            Cancel
          </Button>
        </div>
        {(problem ?? add.error) && (
          <p role="alert" className="text-sm text-fail-ink">
            {problem ?? add.error?.message}
          </p>
        )}
      </form>
    </Card>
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
  // Added by hand: there was no LLM value to correct, so only the reviewer's note is shown.
  if (v.state === "corrected" && addedByHand(v)) return v.review?.note ?? null;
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
  // The copied tab sets outline-none, which hides the app's focus ring; these put it back.
  className:
    "[&_[data-tabs-label]]:text-brand-ink focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand",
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
  if (v.state === "corrected")
    return ["corrected", addedByHand(v) ? "Added by hand" : "Corrected"];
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
  busy: boolean;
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
        // Tabbing onto a row's button selects the row too, so A and the document pane
        // always act on the row the keyboard is on.
        onFocus={props.onSelect}
        className={cn(
          // The margins keep a row brought into view clear of the fixed header and footer.
          "scroll-mt-28 scroll-mb-20 cursor-pointer gap-0 bg-card p-5 transition-[border-color,box-shadow,background-color] duration-150 ease-lomi",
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
          <blockquote
            className={cn(
              "mt-4 rounded-[8px] px-3.5 py-3 text-sm leading-relaxed",
              // A gap is amber, it wants attention. A value added by hand with no quote is not a gap.
              addedByHand(v)
                ? "bg-muted text-muted-foreground"
                : "bg-need-soft text-need-ink",
            )}
          >
            {addedByHand(v)
              ? "Added by a reviewer, with no quote."
              : (v.gap_reason ?? "Not stated in this document.")}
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
            {/* No Approve on a value added by hand: there is no LLM value to approve, and an
                approval would blank out what the reviewer typed. It can only be changed. */}
            {!addedByHand(v) && (
              <Button
                // The selected row holds the screen's one filled button; every other row is outlined.
                variant={selected ? "primary" : "secondary"}
                size="sm"
                disabled={props.busy}
                aria-keyshortcuts={selected ? "A" : undefined}
                // Approve moves the selection to the next pending value. Without this the
                // click would bubble to the row and select the approved one again.
                onClick={(e) => {
                  e.stopPropagation();
                  props.onApprove();
                }}
              >
                {gap ? "Approve missing" : "Approve"}
                {/* Hidden from the button's name, or a screen reader says "Approve A". */}
                {selected && (
                  <span aria-hidden="true">
                    <Kbd>A</Kbd>
                  </span>
                )}
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              aria-keyshortcuts={selected ? "C" : undefined}
              onClick={props.onCorrect}
            >
              {addedByHand(v) ? "Change value" : gap ? "Set value" : "Correct"}
              {selected && (
                <span aria-hidden="true">
                  <Kbd>C</Kbd>
                </span>
              )}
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
            {h ? ", quote highlighted" : ""}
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
          // overscroll-contain: reaching the end of the text must not scroll the page, which
          // would move the selection and jump this pane to another quote.
          className="relative max-h-[68dvh] overflow-auto overscroll-contain px-6 py-5 font-mono text-[13px] leading-[1.75] whitespace-pre-wrap text-ink/80"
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
