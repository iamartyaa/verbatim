import type { VersionStatus } from "@verbatim/core";
import type { Cell } from "./logic.ts";

// The design system's 12px line icons, copied from its StatusChip drawing. One per state,
// so a state still reads without colour (a shape and a word).
const ICONS = {
  pending: <circle cx="6" cy="6" r="3" />,
  approved: <path d="M2.5 6.5 5 9l4.5-5.5" />,
  corrected: <path d="M2 10l.8-2.8L8 2l2 2-5.2 5.2z" />,
  carried: <path d="M2 9V6a2 2 0 0 1 2-2h5.5M7.5 2l2 2-2 2" />,
  gap: <rect x="2" y="2" width="8" height="8" strokeDasharray="2 1.6" />,
  queued: (
    <>
      <circle cx="6" cy="6" r="4" />
      <path d="M6 4v2.2l1.4.9" />
    </>
  ),
  extracting: <path d="M6 2a4 4 0 1 1-4 4" />,
  extracted: <path d="M2.5 6.5 5 9l4.5-5.5" />,
  failed: <path d="M3 3l6 6M9 3 3 9" />,
};

export type ChipKind = keyof typeof ICONS;

export function Chip({ kind, children }: { kind: ChipKind; children: string }) {
  return (
    <span className={`vb-chip vb-chip-${kind}`}>
      <svg viewBox="0 0 12 12" aria-hidden="true">
        {ICONS[kind]}
      </svg>
      {children}
    </span>
  );
}

// The same four words the API uses, capitalised, so the UI, API and README agree.
const STATUS_WORD: Record<VersionStatus, string> = {
  queued: "Queued",
  extracting: "Extracting",
  extracted: "Extracted",
  failed: "Failed",
};

export function StatusChip({ status }: { status: VersionStatus }) {
  return <Chip kind={status}>{STATUS_WORD[status]}</Chip>;
}

/** The cells are decoration for sighted readers; `label` is the text equivalent everyone gets. */
export function Meter({
  cells,
  large,
  label,
}: {
  cells: Cell[];
  large?: boolean;
  label: React.ReactNode;
}) {
  return (
    <div className="vb-meter-row">
      <span
        className={large ? "vb-meter vb-meter-lg" : "vb-meter"}
        aria-hidden="true"
      >
        {cells.map((c, i) => (
          // Cells have no identity beyond their position, so the index is the key.
          // biome-ignore lint/suspicious/noArrayIndexKey: position is the identity
          <i key={i} className={`is-${c}`} />
        ))}
      </span>
      <span>{label}</span>
    </div>
  );
}
