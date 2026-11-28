import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocumentSummary, Progress } from "@verbatim/core";
import { ArrowRight } from "lucide-react";
import { motion } from "motion/react";
import { Link } from "react-router";
import { ThinkingShimmer } from "@/components/agents/loading-states/thinking-shimmer";
import {
  Alert,
  AlertContent,
  AlertDescription,
  AlertIcon,
  AlertTitle,
} from "@/components/motion/alert";
import { StatefulButton } from "@/components/motion/button";
import { CARD_TARGET_CLASS, Card } from "@/components/motion/card";
import { TextReveal } from "@/components/motion/text-reveal";
import { cn } from "@/lib/utils";
import { listDocuments, retryDocument } from "./api.ts";
import { shouldPoll, sortByNeed } from "./logic.ts";
import {
  CheckLoop,
  DocGlyph,
  EASE_LOMI,
  NeedHeadline,
  ReviewBar,
  Skeleton,
  StatusBadge,
} from "./ui.tsx";

const PAGE = "mx-auto max-w-[1240px] px-6 pb-24";

export function DocumentList() {
  const docs = useQuery({
    queryKey: ["documents"],
    queryFn: listDocuments,
    // A function, so polling turns itself off once nothing is queued or extracting (C9).
    refetchInterval: (q) =>
      shouldPoll((q.state.data ?? []).map((d) => d.status)) ? 2000 : false,
  });

  if (docs.isPending)
    return (
      <main className={PAGE}>
        <Skeleton className="mt-14 h-24 w-2/3" />
        <div className="mt-12 grid gap-5 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
          <Skeleton className="h-64" />
          <Skeleton className="h-64" />
          <Skeleton className="h-64" />
        </div>
      </main>
    );
  if (docs.error)
    return (
      <main className={PAGE}>
        <Alert variant="destructive" className="mt-14">
          <AlertIcon />
          <AlertContent>
            <AlertTitle>Could not load documents</AlertTitle>
            <AlertDescription>{docs.error.message}</AlertDescription>
          </AlertContent>
        </Alert>
      </main>
    );

  const sorted = sortByNeed(docs.data);
  const withWork = sorted.filter((d) => d.progress.pending > 0).length;
  // Every document's counts added up, for the one bar at the top.
  const all = sorted.reduce<Progress>(
    (sum, d) => ({
      total: sum.total + d.progress.total,
      pending: sum.pending + d.progress.pending,
      approved: sum.approved + d.progress.approved,
      corrected: sum.corrected + d.progress.corrected,
      carried_over: sum.carried_over + d.progress.carried_over,
    }),
    { total: 0, pending: 0, approved: 0, corrected: 0, carried_over: 0 },
  );

  if (sorted.length === 0)
    return (
      <main className={`${PAGE} grid min-h-[70dvh] place-items-center`}>
        <div className="flex max-w-md flex-col items-center gap-6 text-center">
          <DocGlyph status="queued" size={88} />
          <h1 className="text-4xl font-semibold tracking-[-0.03em]">
            <TextReveal text="No PDFs here yet" />
          </h1>
          <p className="text-lg text-muted-foreground">
            Upload a PDF. Each value appears beside its exact source quote,
            ready for you to check.
          </p>
        </div>
      </main>
    );

  return (
    <main className={PAGE}>
      <section className="grid gap-x-16 gap-y-10 pt-14 pb-12 md:grid-cols-[1.3fr_1fr] md:items-end">
        <div>
          <NeedHeadline pending={all.pending} done="Nothing to check" />
          <p className="mt-5 text-lg text-muted-foreground">
            {all.pending === 0
              ? "Every extracted value is checked."
              : `In ${withWork} ${withWork === 1 ? "document" : "documents"}.`}
          </p>
        </div>
        {all.total > 0 && (
          <div className="flex flex-col gap-6">
            <CheckLoop />
            <ReviewBar progress={all} legend />
          </div>
        )}
      </section>
      {/* Same size and weight as the group headings on the review page ("To check", "Checked"). */}
      <h2 className="mb-3 text-[15px] font-semibold">Documents uploaded</h2>
      <ul className="grid gap-5 [grid-template-columns:repeat(auto-fill,minmax(320px,1fr))]">
        {sorted.map((d, i) => (
          <DocCard key={d.id} doc={d} index={i} />
        ))}
      </ul>
    </main>
  );
}

function DocCard({ doc, index }: { doc: DocumentSummary; index: number }) {
  const qc = useQueryClient();
  const retry = useMutation({
    mutationFn: () => retryDocument(doc.id),
    onSettled: () => qc.invalidateQueries({ queryKey: ["documents"] }),
  });
  const p = doc.progress;
  const busy = doc.status === "queued" || doc.status === "extracting";

  return (
    <motion.li
      // `layout` lets a card glide to its new place when the sort order changes after a review.
      layout
      initial={{ opacity: 0, y: 18 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{ duration: 0.55, ease: EASE_LOMI, delay: index * 0.07 }}
    >
      <Card
        interactive
        className="group h-full gap-0 bg-card py-0 transition-[border-color,box-shadow] duration-150 ease-lomi hover:border-brand/50 hover:shadow-[0_18px_40px_-24px_oklch(0.62_0.137_252/0.55)]"
      >
        <div className="flex h-full flex-col gap-5 p-6">
          {/* A tinted block in the colour of what the document needs, so the grid reads at a glance. */}
          <div
            className={cn(
              "dot-grid flex items-start justify-between rounded-[8px] p-4",
              doc.status === "failed"
                ? "bg-fail-soft"
                : busy
                  ? "bg-brand-soft"
                  : p.pending > 0
                    ? "bg-need-soft"
                    : "bg-done-soft",
            )}
          >
            <DocGlyph status={doc.status} size={56} />
            <StatusBadge status={doc.status} />
          </div>
          <div>
            <h3 className="text-[22px] font-semibold leading-tight tracking-[-0.02em]">
              {/* The title link is stretched over the whole card: one target, one tab stop. */}
              <Link to={`/documents/${doc.id}`} className={CARD_TARGET_CLASS}>
                {doc.title}
              </Link>
            </h3>
            <p className="mt-1.5 font-mono text-xs text-muted-foreground">
              {doc.type} · v{doc.version}
            </p>
          </div>
          <div className="mt-auto flex flex-col gap-3">
            {doc.status === "failed" ? (
              <p className="text-sm text-fail-ink">
                {doc.error ?? "No reason was given."}
              </p>
            ) : busy ? (
              <ThinkingShimmer className="text-sm">
                {doc.status === "queued" ? "In the queue" : "Reading PDF"}
              </ThinkingShimmer>
            ) : (
              <>
                <ReviewBar progress={p} />
                <p className="text-sm text-muted-foreground">
                  {p.pending > 0 ? (
                    <b className="font-semibold text-need-ink">
                      {p.pending} to check
                    </b>
                  ) : (
                    `All ${p.total} checked`
                  )}
                </p>
              </>
            )}
            {retry.error && (
              <p role="alert" className="text-sm text-fail-ink">
                {retry.error.message}
              </p>
            )}
          </div>
          {doc.status === "failed" ? (
            // Above the stretched link, so Retry is its own target.
            <StatefulButton
              className="relative z-10 self-start"
              size="sm"
              state={retry.isPending ? "loading" : "idle"}
              loadingText="Retrying"
              onClick={() => retry.mutate()}
            >
              Retry
            </StatefulButton>
          ) : (
            <span
              aria-hidden="true"
              className="flex items-center gap-1.5 text-sm font-semibold text-brand-ink"
            >
              {p.pending > 0 ? "Review" : "Open"}
              <ArrowRight className="size-4 transition-transform duration-150 ease-lomi group-hover:translate-x-1" />
            </span>
          )}
        </div>
      </Card>
    </motion.li>
  );
}
