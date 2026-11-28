import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DocumentSummary, Progress } from "@verbatim/core";
import { ArrowRight } from "lucide-react";
import {
  motion,
  useMotionValue,
  useReducedMotion,
  useSpring,
  useTransform,
} from "motion/react";
import { useEffect, useRef } from "react";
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
  DocGlyph,
  EASE_LOMI,
  NeedHeadline,
  ReviewBar,
  Skeleton,
  StatusBadge,
} from "./ui.tsx";

const PAGE = "mx-auto max-w-[1240px] px-6 pb-24";
// Documents on the left, a thin line, the counts on the right. Under 1024 px it is one column.
const SPLIT =
  "grid gap-y-10 pt-12 lg:grid-cols-[minmax(0,1fr)_auto_22rem] lg:gap-x-6";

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
        <div className={SPLIT}>
          <Skeleton className="h-40 lg:order-3" />
          <div className="grid gap-5 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))] lg:order-1">
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
            <Skeleton className="h-64" />
          </div>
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
      <div className={SPLIT}>
        {/* First in the page, so a phone and a screen reader meet the count first.
            On a wide screen `order` moves it to the right, where it stays put while the cards scroll. */}
        <section
          aria-labelledby="progress-title"
          className="lg:sticky lg:top-28 lg:order-3 lg:self-start"
        >
          {/* Looks like the "Documents uploaded" heading, but is a plain line of text: the count
              below it is the page's h1, and a heading above an h1 would break the outline. */}
          <p id="progress-title" className="mb-3 text-[15px] font-semibold">
            Review progress
          </p>
          <NeedHeadline
            size="md"
            pending={all.pending}
            done="Nothing to check"
          />
          <p className="mt-5 text-lg text-muted-foreground">
            {all.pending === 0
              ? "Every extracted value is checked."
              : `In ${withWork} ${withWork === 1 ? "document" : "documents"}.`}
          </p>
          {all.total > 0 && (
            <div className="mt-10 flex flex-col gap-6">
              {/* One small page per document, ticked green once all of its values are checked. */}
              <div
                aria-hidden="true"
                className="flex flex-wrap items-end gap-4"
              >
                {sorted.slice(0, 8).map((d) => (
                  <DocGlyph
                    key={d.id}
                    status={d.status}
                    size={40}
                    checked={d.progress.pending === 0}
                  />
                ))}
              </div>
              <ReviewBar progress={all} legend />
            </div>
          )}
        </section>
        <Divider className="lg:hidden" />
        <Rope lit={all.pending > 0} className="hidden lg:order-2 lg:block" />
        <section className="min-w-0 lg:order-1">
          {/* Same size and weight as the group headings on the review page ("To check", "Checked"). */}
          <h2 className="text-[15px] font-semibold">Documents uploaded</h2>
          {/* The one line that says what this site is for, for someone who has never seen it. */}
          <p className="mt-1 mb-4 text-sm text-muted-foreground">
            A model read each PDF. Check that it got the values right.
          </p>
          <ul className="grid gap-5 [grid-template-columns:repeat(auto-fill,minmax(300px,1fr))]">
            {sorted.map((d, i) => (
              <DocCard key={d.id} doc={d} index={i} />
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

/** The line between the count and the documents on a narrow screen. It draws itself once. */
function Divider({ className }: { className?: string }) {
  return (
    <motion.div
      aria-hidden="true"
      className={cn("h-px origin-left bg-border-strong", className)}
      initial={{ scaleX: 0 }}
      animate={{ scaleX: 1 }}
      transition={{ duration: 0.9, ease: EASE_LOMI, delay: 0.15 }}
    />
  );
}

// The rope hangs down the middle of a strip this wide.
const ROPE_MID = 24;
// From this far away, in px, the rope starts to lean toward the pointer.
const ROPE_NEAR = 120;
// How far the pointer can carry the rope sideways before it slips off, in px.
const ROPE_SLIP = 64;

/**
 * The line between the documents and the counts on a wide screen, drawn as a rope tied at the
 * top and the bottom. It leans toward a pointer that comes near. A pointer that crosses it
 * catches it and carries it along; then the rope slips off and swings until it is still.
 * The whole length bends, from the top knot through the pointer to the bottom knot.
 * `lit` sends a soft light down it, and is on only while there is something left to check.
 */
function Rope({ lit, className }: { lit: boolean; className?: string }) {
  const strip = useRef<HTMLDivElement>(null);
  const still = useReducedMotion();
  const height = useMotionValue(0);
  // How far down the rope the pointer holds it.
  const grip = useMotionValue(0);
  // How far sideways the rope is pulled. A loose spring: let go, and it overshoots a few times.
  const pull = useSpring(0, { stiffness: 260, damping: 6, mass: 0.7 });

  // Two spans that meet at the grip. Each span leaves its knot aimed at the grip, like a
  // string under tension, and arrives upright, so the two join in a round bend, not a corner.
  const d = useTransform(() => {
    const h = height.get();
    const y = Math.max(0, Math.min(h, grip.get()));
    const x = ROPE_MID + pull.get();
    const half = ROPE_MID + pull.get() / 2;
    const round = Math.min(140, y / 2, (h - y) / 2);
    return `M${ROPE_MID} 0C${half} ${y / 2} ${x} ${y - round} ${x} ${y}C${x} ${y + round} ${half} ${(y + h) / 2} ${ROPE_MID} ${h}`;
  });

  useEffect(() => {
    const el = strip.current;
    const area = el?.parentElement;
    if (!el || !area) return;
    const measure = () => {
      height.set(el.clientHeight);
      // A rope nobody has touched yet bends from its middle.
      if (grip.get() === 0) grip.set(el.clientHeight / 2);
    };
    // Once now, so the rope has its length before the first paint, then on every resize.
    measure();
    const sized = new ResizeObserver(measure);
    sized.observe(el);
    // People who ask for less motion get a rope that hangs straight.
    if (still) return () => sized.disconnect();

    // The pointer's last distance from the rope: minus is left of it, plus is right.
    let last: number | null = null;
    let held = false;
    // Listens on the whole row, not on the thin strip: a fast pointer can jump clean over
    // the strip between two events, and the rope should still feel it pass.
    const move = (e: PointerEvent) => {
      const box = el.getBoundingClientRect();
      const off = e.clientX - (box.left + ROPE_MID);
      const near = Math.abs(off) < ROPE_NEAR;
      // A change of side means the pointer just went through the rope: catch it there.
      if (!held && last !== null && Math.sign(off) !== Math.sign(last)) {
        held = true;
      }
      last = off;
      if (held || near) grip.set(e.clientY - box.top);
      if (held) {
        // jump() moves the rope with the pointer at once; the spring only plays on the way back.
        pull.jump(Math.max(-ROPE_SLIP, Math.min(ROPE_SLIP, off)));
        if (Math.abs(off) >= ROPE_SLIP) held = false;
      }
      // Not held: lean toward a near pointer. The lean is nothing at the rope and at the
      // edge of its reach, and most in between, so it grows and fades without a jump.
      if (!held)
        pull.set(near ? off * (1 - Math.abs(off) / ROPE_NEAR) * 0.45 : 0);
    };
    const leave = () => {
      last = null;
      held = false;
      pull.set(0);
    };
    area.addEventListener("pointermove", move);
    area.addEventListener("pointerleave", leave);
    return () => {
      sized.disconnect();
      area.removeEventListener("pointermove", move);
      area.removeEventListener("pointerleave", leave);
    };
  }, [still, height, grip, pull]);

  return (
    // Above the cards, because a pulled rope swings over their edge. It takes no clicks.
    <div
      ref={strip}
      aria-hidden="true"
      className={cn("pointer-events-none relative z-10 w-12", className)}
    >
      {/* No viewBox: one unit is one CSS pixel, so the path can use the strip's real height. */}
      <svg className="size-full overflow-visible" fill="none">
        <title>Divider</title>
        <defs>
          {/* Slanted light and dark bands: the twist of a rope's strands. */}
          <pattern
            id="rope-twist"
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform="rotate(-38)"
          >
            <rect width="6" height="6" className="fill-border" />
            <rect width="6" height="2.6" className="fill-border-strong" />
          </pattern>
        </defs>
        <motion.path
          d={d}
          stroke="url(#rope-twist)"
          strokeWidth={5}
          strokeLinecap="round"
          initial={{ pathLength: 0 }}
          animate={{ pathLength: 1 }}
          transition={{ duration: 0.9, ease: EASE_LOMI, delay: 0.15 }}
        />
        {lit && !still && (
          // A short lit piece of the same path, sliding from the top to the bottom, round and round.
          <motion.path
            d={d}
            className="stroke-brand"
            strokeWidth={2}
            strokeLinecap="round"
            initial={{ pathLength: 0.12, pathOffset: -0.12, opacity: 0.7 }}
            animate={{ pathOffset: 1 }}
            transition={{
              duration: 3.6,
              ease: "easeInOut",
              delay: 1.1,
              repeat: Number.POSITIVE_INFINITY,
              repeatDelay: 1.8,
            }}
          />
        )}
      </svg>
    </div>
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
            <DocGlyph status={doc.status} size={56} checked={p.pending === 0} />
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
