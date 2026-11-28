import { useMutation, useQueryClient } from "@tanstack/react-query";
import { ArrowUpRight, FileUp, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useLayoutEffect, useRef, useState } from "react";
import { Link, Route, Routes, useNavigate } from "react-router";
import { Button, StatefulButton } from "@/components/motion/button";
import LiquidButton from "@/components/rare/liquid-button";
import { MagneticScatterText } from "@/components/rare/magnetic-scatter-text";
import { cn } from "@/lib/utils";
import { UPLOAD_TYPES, uploadDocument } from "./api.ts";
import { DocumentList } from "./DocumentList.tsx";
import { pdfProblem } from "./logic.ts";
import { Review } from "./Review.tsx";
import { DocGlyph, EASE_LOMI } from "./ui.tsx";

// The Upload button and the upload card share this id, so Motion draws one as growing out of the other.
const MORPH = "upload-morph";
const MORPH_TIMING = { duration: 0.42, ease: EASE_LOMI };

export function App() {
  const [uploading, setUploading] = useState(false);
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-40 border-b border-border/70 bg-background/80 backdrop-blur-xl">
        <div className="mx-auto flex h-16 max-w-[1240px] items-center justify-between px-6">
          <Link to="/" aria-label="Verbatim, all documents">
            <MagneticScatterText
              text="Verbatim"
              className="text-[22px] tracking-tight [&>span]:cursor-pointer"
            />
          </Link>
          <LiquidButton
            type="button"
            layoutId={MORPH}
            // `layout` times the morph only; hover and press keep the button's own quick spring.
            transition={{
              type: "spring",
              stiffness: 450,
              damping: 22,
              layout: MORPH_TIMING,
            }}
            backgroundColor="bg-ink"
            textColor="text-white"
            aria-haspopup="dialog"
            onClick={() => setUploading(true)}
          >
            <FileUp className="size-4" />
            Upload PDF
          </LiquidButton>
        </div>
      </header>
      <AnimatePresence>
        {uploading && (
          <UploadDialog key="upload" onDone={() => setUploading(false)} />
        )}
      </AnimatePresence>
      {/* Takes the spare height, so the footer sits at the bottom of a short page. */}
      <div className="flex-1">
        <Routes>
          <Route path="/" element={<DocumentList />} />
          <Route path="/documents/:id" element={<Review />} />
        </Routes>
      </div>
      <Footer />
    </div>
  );
}

const FOOTER_LINKS = [
  {
    label: "GitHub",
    hint: "The code for this project",
    href: "https://github.com/iamartyaa/verbatim",
    // The GitHub mark. The icon set dropped brand logos, so the two here are drawn inline.
    path: "M12 .5a11.5 11.5 0 0 0-3.64 22.41c.58.1.79-.25.79-.56v-2.1c-3.2.7-3.88-1.37-3.88-1.37-.52-1.33-1.28-1.69-1.28-1.69-1.05-.71.08-.7.08-.7 1.16.08 1.77 1.19 1.77 1.19 1.03 1.77 2.7 1.26 3.36.96.1-.75.4-1.26.73-1.55-2.55-.29-5.24-1.28-5.24-5.69 0-1.26.45-2.29 1.19-3.09-.12-.29-.52-1.46.11-3.05 0 0 .97-.31 3.17 1.18a11 11 0 0 1 5.78 0c2.2-1.49 3.17-1.18 3.17-1.18.63 1.59.23 2.76.11 3.05.74.8 1.19 1.83 1.19 3.09 0 4.42-2.69 5.39-5.25 5.68.41.36.78 1.06.78 2.14v3.17c0 .31.21.67.8.56A11.5 11.5 0 0 0 12 .5Z",
  },
  {
    label: "@evilseyee",
    hint: "Amartya on X",
    href: "https://x.com/evilseyee",
    path: "M18.9 1.5h3.68l-8.04 9.19L24 22.5h-7.4l-5.8-7.58-6.64 7.58H.47l8.6-9.83L0 1.5h7.6l5.24 6.93L18.9 1.5Zm-1.3 18.8h2.04L6.48 3.6H4.3l13.3 16.7Z",
  },
];

function Footer() {
  return (
    // Stuck to the bottom of the window, like the header is to the top, so it is always in view.
    <footer className="sticky bottom-0 z-30 border-t border-border/70 bg-background/80 backdrop-blur-xl">
      <div className="mx-auto flex max-w-[1240px] flex-wrap items-center justify-between gap-x-8 px-6 py-1 text-sm text-muted-foreground">
        {/* A div, not a p: the moving letters are drawn in a div, and a p cannot hold one. */}
        <div className="flex flex-wrap items-baseline gap-x-1.5">
          Built by
          {/* The same letters-that-move-away-from-the-pointer as the wordmark, so the page ends as it starts. */}
          {/* Drawn letter by letter, so a screen reader gets the name as one plain word instead. */}
          <span className="sr-only">Amartya Yadav</span>
          <span aria-hidden="true">
            <MagneticScatterText text="Amartya Yadav" />
          </span>
          {/* The year is read when the page is drawn, so it never goes stale. */}
          <span>in {new Date().getFullYear()}</span>
        </div>
        <ul className="flex items-center gap-1">
          {FOOTER_LINKS.map((link) => (
            <li key={link.label}>
              <a
                href={link.href}
                target="_blank"
                rel="noreferrer"
                title={link.hint}
                // min-h-11: a 44 px target, the size a thumb needs.
                className="group flex min-h-11 items-center gap-2 rounded-[6px] px-3 font-semibold text-ink transition-colors duration-150 ease-lomi hover:bg-brand-soft hover:text-brand-ink"
              >
                <svg
                  aria-hidden="true"
                  viewBox="0 0 24 24"
                  className="size-4 fill-current transition-transform duration-300 ease-lomi group-hover:-rotate-12 group-hover:scale-110"
                >
                  <path d={link.path} />
                </svg>
                {link.label}
                <ArrowUpRight
                  aria-hidden="true"
                  className="size-3.5 opacity-50 transition-[transform,opacity] duration-150 ease-lomi group-hover:translate-x-0.5 group-hover:-translate-y-0.5 group-hover:opacity-100"
                />
                <span className="sr-only">, opens in a new tab</span>
              </a>
            </li>
          ))}
        </ul>
      </div>
    </footer>
  );
}

function UploadDialog({ onDone }: { onDone: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const dialog = useRef<HTMLDialogElement>(null);
  const [file, setFile] = useState<File | null>(null);
  // undefined while the picked file is being checked, null once it passed, else why it cannot go.
  const [problem, setProblem] = useState<string | null | undefined>(undefined);
  const latest = useRef<File | null>(null);
  const [type, setType] = useState<string>(UPLOAD_TYPES[0][0]);
  const [over, setOver] = useState(false);

  // The browser's own modal dialog: it keeps Tab inside, makes the page behind inert, and gives
  // focus back to the Upload button on close. A layout effect, so it opens before the first paint.
  useLayoutEffect(() => {
    const el = dialog.current;
    el?.showModal();
    return () => el?.close();
  }, []);

  const upload = useMutation({
    mutationFn: (f: File) => uploadDocument(type, f),
    onSuccess: (doc) => {
      // Seed the review screen's cache with the 202 body so it renders at once, then poll from there.
      qc.setQueryData(["document", doc.id, null], doc);
      qc.invalidateQueries({ queryKey: ["documents"] });
      onDone();
      navigate(`/documents/${doc.id}`);
    },
  });

  // The tick and the Upload button wait for the check, so a file the server would refuse never looks accepted.
  const ready = file !== null && problem === null;

  async function pick(picked: File | null) {
    upload.reset(); // A new file clears the last upload's error, so an old message never sits under it.
    latest.current = picked;
    setFile(picked);
    setProblem(undefined);
    if (!picked) return;
    const why = await pdfProblem(picked);
    // Only the latest pick counts: a slow check of an earlier file must not overwrite it.
    if (latest.current === picked) setProblem(why);
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="upload-title"
      // Escape asks the browser to close the dialog. Stop that and close through state, so the card can shrink back first.
      onCancel={(e) => {
        e.preventDefault();
        onDone();
      }}
      // The dialog itself is a clear, full-screen layer. The dimmed backdrop and the card are drawn inside it, so Motion can animate both.
      className="fixed inset-0 m-0 grid size-full max-h-none max-w-none place-items-center overflow-y-auto bg-transparent p-4 backdrop:bg-transparent"
    >
      <motion.div
        aria-hidden="true"
        className="fixed inset-0 bg-ink/30 backdrop-blur-[3px]"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: 0.25 }}
        onClick={onDone}
      />
      <motion.form
        layoutId={MORPH}
        transition={MORPH_TIMING}
        // Radius and shadow sit in `style` so Motion can keep them undistorted while the card is scaled.
        style={{
          borderRadius: 12,
          boxShadow: "0 30px 70px -28px oklch(0.25 0.04 252 / 0.45)",
        }}
        className="relative w-full max-w-[520px] border border-border bg-card"
        onSubmit={(e) => {
          e.preventDefault();
          if (file && ready) upload.mutate(file);
        }}
      >
        {/* The content fades in a beat after the card starts to grow, so it is never seen squashed. */}
        <motion.div
          className="flex flex-col gap-6 p-5 sm:p-7"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: { delay: 0.14, duration: 0.22 } }}
          exit={{ opacity: 0, transition: { duration: 0.08 } }}
        >
          <div className="flex items-start justify-between gap-4">
            <h2
              id="upload-title"
              className="text-[26px] font-semibold leading-tight tracking-[-0.03em]"
            >
              Upload PDF
            </h2>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Close"
              className="-mt-1 -mr-2"
              onClick={onDone}
            >
              <X className="size-4" />
            </Button>
          </div>

          {/* A real file input sits under the drop area, so the keyboard and screen readers get a normal control. */}
          <label
            onDragOver={(e) => {
              e.preventDefault();
              setOver(true);
            }}
            // Leaving for something inside the drop zone (the page drawing, the text) is not leaving.
            onDragLeave={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget as Node))
                setOver(false);
            }}
            onDrop={(e) => {
              e.preventDefault();
              setOver(false);
              const dropped = e.dataTransfer.files[0];
              if (dropped) void pick(dropped);
            }}
            className={cn(
              "dot-grid flex min-h-44 cursor-pointer flex-col items-center justify-center gap-3 rounded-[12px] border-2 border-dashed px-5 py-6 text-center transition-colors duration-150 ease-lomi has-[:focus-visible]:border-brand",
              problem
                ? "border-fail bg-fail-soft"
                : over || file
                  ? "border-brand bg-brand-soft"
                  : "border-border-strong bg-brand-soft/40 hover:border-brand hover:bg-brand-soft",
            )}
          >
            {/* The page floats while it waits for a file and gets its tick once one is chosen. */}
            <DocGlyph
              status={ready ? "extracted" : problem ? "failed" : "queued"}
              size={64}
            />
            <span className="min-w-0 max-w-full">
              <span className="block truncate text-[15px] font-semibold">
                {file ? file.name : "Drop a PDF here, or browse"}
              </span>
              {problem ? (
                <span role="alert" className="block text-[13px] text-fail-ink">
                  {problem} Choose another file.
                </span>
              ) : (
                <span className="block text-[13px] text-muted-foreground">
                  {file
                    ? `${Math.max(1, Math.round(file.size / 1024))} KB`
                    : "Text PDFs, max 10 MB"}
                </span>
              )}
            </span>
            <input
              type="file"
              accept="application/pdf"
              className="sr-only"
              onChange={(e) => {
                void pick(e.currentTarget.files?.[0] ?? null);
                // Cleared so picking the same file again after fixing it still fires a change.
                e.currentTarget.value = "";
              }}
            />
          </label>

          {/* Three choices are shown at once instead of hidden in a menu: one click, nothing to open. */}
          <fieldset>
            <legend className="mb-2 font-mono text-xs text-muted-foreground">
              Document type
            </legend>
            <div className="grid grid-cols-2 gap-1 rounded-[8px] border border-border bg-muted/60 p-1 sm:grid-cols-4">
              {UPLOAD_TYPES.map(([key, label]) => (
                <label
                  key={key}
                  className="relative cursor-pointer rounded-[6px] px-1 py-2 text-center text-[13px] font-semibold whitespace-nowrap sm:text-sm has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-brand"
                >
                  <input
                    type="radio"
                    name="type"
                    value={key}
                    checked={type === key}
                    onChange={() => {
                      setType(key);
                      upload.reset();
                    }}
                    className="sr-only"
                  />
                  {type === key && (
                    <motion.span
                      layoutId="upload-type"
                      className="absolute inset-0 rounded-[6px] bg-brand-soft"
                      transition={{ duration: 0.25, ease: EASE_LOMI }}
                    />
                  )}
                  <span
                    className={cn(
                      "relative transition-colors duration-150",
                      type === key ? "text-brand-ink" : "text-muted-foreground",
                    )}
                  >
                    {label}
                  </span>
                </label>
              ))}
            </div>
            {/* Always one line tall, so picking a type never moves the Upload button. */}
            <p className="mt-2 text-[13px] text-muted-foreground">
              {type === "other"
                ? "No fixed list. The model finds the key values in this PDF."
                : "The model reads the values this type always has."}
            </p>
          </fieldset>

          <div className="flex flex-col gap-2">
            <StatefulButton
              type="submit"
              className="w-full"
              disabled={!ready}
              state={
                upload.isPending ? "loading" : upload.isError ? "error" : "idle"
              }
              loadingText="Uploading"
              errorText="Try again"
            >
              Upload
            </StatefulButton>
            {upload.error && (
              <p role="alert" className="text-[13px] text-fail-ink">
                {upload.error.message}
              </p>
            )}
          </div>
        </motion.div>
      </motion.form>
    </dialog>
  );
}
