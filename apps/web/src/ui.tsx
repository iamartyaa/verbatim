// The small pieces both screens share. Buttons, cards, badges and inputs come from beUI
// (src/components/motion); the tab pill, the liquid button and the spinner come from Rare UI
// (src/components/rare). What is here is only what neither library has.
import type { Progress, VersionStatus } from "@verbatim/core";
import { CornerDownRight, PenLine } from "lucide-react";
import { motion } from "motion/react";
import {
  AnimatedBadge,
  type AnimatedBadgeStatus,
} from "@/components/motion/animated-badge";
import { NumberTicker } from "@/components/motion/number-ticker";
import { TextReveal } from "@/components/motion/text-reveal";
import { cn } from "@/lib/utils";

/** Lomi's curve as numbers, for motion's `ease`. The CSS name is --ease-lomi. */
export const EASE_LOMI = [0.22, 1, 0.36, 1] as const;

// The same four words the API uses, capitalised, so the UI, API and README agree.
const STATUS: Record<VersionStatus, [AnimatedBadgeStatus, string]> = {
  queued: ["neutral", "Queued"],
  extracting: ["loading", "Extracting"],
  extracted: ["success", "Extracted"],
  failed: ["danger", "Failed"],
};

export function StatusBadge({ status }: { status: VersionStatus }) {
  const [tone, word] = STATUS[status];
  return (
    <AnimatedBadge status={tone} size="sm" aria-live="polite">
      {word}
    </AnimatedBadge>
  );
}

export type ReviewTone =
  | "pending"
  | "gap"
  | "approved"
  | "corrected"
  | "carried";

/** One badge per review state: a colour, a shape and a word, so it reads without colour too. */
export function StateBadge({
  tone,
  children,
}: {
  tone: ReviewTone;
  children: string;
}) {
  if (tone === "approved")
    return (
      <AnimatedBadge status="success" size="sm">
        {children}
      </AnimatedBadge>
    );
  if (tone === "corrected")
    return (
      <AnimatedBadge
        status="neutral"
        size="sm"
        icon={<PenLine className="size-3" />}
        className="border-fixed/30 bg-fixed-soft text-fixed-ink"
      >
        {children}
      </AnimatedBadge>
    );
  if (tone === "carried")
    return (
      <AnimatedBadge
        status="neutral"
        size="sm"
        icon={<CornerDownRight className="size-3" />}
        className="border-carry/30 bg-carry-soft text-carry-ink"
      >
        {children}
      </AnimatedBadge>
    );
  return (
    <AnimatedBadge status="warning" size="sm" pulse={tone === "pending"}>
      {children}
    </AnimatedBadge>
  );
}

const PARTS = [
  ["approved", "bg-done", "approved"],
  ["corrected", "bg-fixed", "corrected"],
  ["carried_over", "bg-carry", "carried over"],
  ["pending", "bg-need", "pending"],
] as const;

/**
 * The review progress as one bar, split by what happened to each value.
 * The segments grow from zero on first paint and glide when a count changes.
 */
export function ReviewBar({
  progress: p,
  legend = false,
  className,
}: {
  progress: Progress;
  legend?: boolean;
  className?: string;
}) {
  const done = p.total - p.pending;
  return (
    <div className={className}>
      <div
        role="progressbar"
        aria-label="Values reviewed"
        aria-valuemin={0}
        aria-valuemax={p.total}
        aria-valuenow={done}
        aria-valuetext={`${done} of ${p.total} checked`}
        className="flex h-2.5 w-full gap-[3px] overflow-hidden rounded-full bg-muted"
      >
        {PARTS.map(([key, colour]) =>
          p[key] > 0 ? (
            <motion.span
              key={key}
              className={cn("h-full rounded-full", colour)}
              initial={{ flexGrow: 0 }}
              animate={{ flexGrow: p[key] }}
              transition={{ duration: 0.7, ease: EASE_LOMI }}
            />
          ) : null,
        )}
      </div>
      {legend && (
        <ul className="mt-3 flex flex-wrap gap-x-5 gap-y-1 text-[13px] text-muted-foreground">
          {PARTS.map(([key, colour, word]) =>
            p[key] > 0 ? (
              <li key={key} className="flex items-center gap-1.5">
                <span className={cn("size-2 rounded-full", colour)} />
                <b className="font-semibold text-ink tabular-nums">{p[key]}</b>
                {word}
              </li>
            ) : null,
          )}
        </ul>
      )}
    </div>
  );
}

const LINES = [14, 22, 30, 38];

/**
 * A page, drawn small, that acts out what is happening to the document. It loops while
 * there is something to wait for and comes to rest when there is not.
 */
export function DocGlyph({
  status,
  size = 52,
  loopDelay,
}: {
  status: VersionStatus;
  size?: number;
  /** Set it and the tick keeps arriving and leaving, this many seconds into each round. */
  loopDelay?: number;
}) {
  const reading = status === "extracting";
  const waiting = status === "queued";
  const failed = status === "failed";
  return (
    <motion.span
      aria-hidden="true"
      className="relative inline-block shrink-0"
      style={{ width: size, height: size * 1.2 }}
      // Queued pages float; a failed page shakes its head once in a while.
      animate={
        waiting
          ? { y: [0, -3, 0] }
          : failed
            ? { rotate: [0, -4, 4, -2, 0] }
            : { y: 0, rotate: 0 }
      }
      transition={
        waiting
          ? {
              duration: 2.4,
              repeat: Number.POSITIVE_INFINITY,
              ease: "easeInOut",
            }
          : failed
            ? {
                duration: 0.6,
                repeat: Number.POSITIVE_INFINITY,
                repeatDelay: 2.6,
              }
            : { duration: 0.2 }
      }
    >
      <svg
        viewBox="0 0 40 48"
        aria-hidden="true"
        className="size-full overflow-visible"
      >
        <path
          d="M5 1.5h21.5L35.5 10v33a3.5 3.5 0 0 1-3.5 3.5H5A3.5 3.5 0 0 1 1.5 43V5A3.5 3.5 0 0 1 5 1.5Z"
          className={cn(
            "fill-card stroke-border-strong",
            waiting && "[stroke-dasharray:3_3]",
          )}
          strokeWidth="1.5"
        />
        <path
          d="M26.5 1.5V7a3 3 0 0 0 3 3h6"
          className="fill-muted stroke-border-strong"
          strokeWidth="1.5"
        />
        {LINES.map((y, i) => (
          <motion.rect
            key={y}
            x="7"
            y={y}
            height="3"
            rx="1.5"
            width={i === 3 ? 14 : i === 1 ? 20 : 26}
            className={
              failed
                ? "fill-fail/35"
                : status === "extracted"
                  ? "fill-ink/70"
                  : "fill-ink/20"
            }
            // While reading, each line lights up in turn, top to bottom, like a finger moving down the page.
            animate={reading ? { opacity: [0.35, 1, 0.35] } : { opacity: 1 }}
            transition={
              reading
                ? {
                    duration: 1.6,
                    repeat: Number.POSITIVE_INFINITY,
                    delay: i * 0.22,
                  }
                : { duration: 0.2 }
            }
          />
        ))}
        {reading && (
          <rect
            x="4"
            y="11"
            width="32"
            height="2.5"
            rx="1.25"
            className="animate-scan fill-brand [--scan-travel:30px]"
          />
        )}
      </svg>
      {(status === "extracted" || failed) && (
        <motion.span
          className={cn(
            "absolute -right-1.5 -bottom-1 grid size-[38%] place-items-center rounded-full text-white ring-2 ring-card",
            failed ? "bg-fail" : "bg-done",
          )}
          initial={{ scale: 0 }}
          animate={{ scale: loopDelay === undefined ? 1 : [0, 1.18, 1, 1, 0] }}
          transition={
            loopDelay === undefined
              ? { type: "spring", stiffness: 500, damping: 18 }
              : {
                  duration: 4.4,
                  times: [0, 0.07, 0.13, 0.88, 1],
                  delay: loopDelay,
                  repeat: Number.POSITIVE_INFINITY,
                }
          }
        >
          <svg
            viewBox="0 0 12 12"
            aria-hidden="true"
            className="size-[70%]"
            fill="none"
          >
            <motion.path
              d={failed ? "M3.5 3.5l5 5M8.5 3.5l-5 5" : "M2.8 6.4 5 8.6l4.4-5"}
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
              initial={{ pathLength: 0 }}
              animate={{ pathLength: 1 }}
              transition={{ duration: 0.35, delay: 0.15, ease: EASE_LOMI }}
            />
          </svg>
        </motion.span>
      )}
    </motion.span>
  );
}

export function Kbd({ children }: { children: string }) {
  return (
    <kbd className="inline-grid h-5 min-w-5 place-items-center rounded-[4px] border border-border-strong bg-card px-1 font-mono text-[11px] font-medium text-muted-foreground">
      {children}
    </kbd>
  );
}

/** A grey block that shimmers while the first answer is on its way. */
export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      className={cn(
        "animate-shimmer rounded-[12px] bg-[linear-gradient(90deg,var(--muted)_25%,var(--card)_50%,var(--muted)_75%)] bg-[length:200%_100%]",
        className,
      )}
    />
  );
}

/**
 * The one display sentence on each screen: a rolling count beside two stacked words,
 * or a single line once nothing is left. Ends on "All N reviewed" (peak-end rule).
 */
export function NeedHeadline({
  pending,
  done,
  as: Tag = "h1",
  size = "lg",
}: {
  pending: number;
  done: string;
  as?: "h1" | "h2";
  /** "lg" owns the list screen; "md" leaves room for the values on the review screen. */
  size?: "lg" | "md";
}) {
  const lg = size === "lg";
  if (pending === 0)
    return (
      <Tag
        className={cn(
          "font-semibold leading-[0.95] tracking-[-0.045em]",
          lg
            ? "text-[clamp(2.75rem,6vw,5rem)]"
            : "text-[clamp(2.25rem,4.4vw,3.5rem)]",
        )}
      >
        <TextReveal key="done" text={done} />
      </Tag>
    );
  return (
    <Tag className="flex items-end gap-5 font-semibold tracking-[-0.045em]">
      <NumberTicker
        value={pending}
        className={cn(
          "leading-[0.8] text-need-ink",
          lg
            ? "text-[clamp(6rem,13vw,10.5rem)]"
            : "text-[clamp(4rem,7.5vw,6rem)]",
        )}
        digitClassName="-mx-[0.035em]"
      />
      <TextReveal
        // Keyed, so the words rise again when the sentence changes between one and many.
        key={pending === 1 ? "one" : "many"}
        className={cn(
          "pb-[0.1em] leading-[0.98]",
          lg
            ? "text-[clamp(2rem,4.2vw,3.5rem)]"
            : "text-[clamp(1.5rem,2.6vw,2.25rem)]",
        )}
        text={pending === 1 ? ["value", "to check"] : ["values", "to check"]}
      />
    </Tag>
  );
}

/** Three small pages, ticked one after another, round and round: the product in one loop. */
export function CheckLoop() {
  return (
    <div aria-hidden="true" className="flex items-end gap-4">
      {[0, 1, 2].map((i) => (
        <DocGlyph key={i} status="extracted" size={40} loopDelay={i * 0.5} />
      ))}
    </div>
  );
}
