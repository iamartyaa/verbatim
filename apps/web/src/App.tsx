import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileUp, X } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useRef, useState } from "react";
import { Link, Route, Routes, useNavigate } from "react-router";
import { Button, StatefulButton } from "@/components/motion/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/motion/select";
import LiquidButton from "@/components/rare/liquid-button";
import { MagneticScatterText } from "@/components/rare/magnetic-scatter-text";
import { cn } from "@/lib/utils";
import { UPLOAD_TYPES, uploadDocument } from "./api.ts";
import { DocumentList } from "./DocumentList.tsx";
import { Review } from "./Review.tsx";
import { EASE_LOMI } from "./ui.tsx";

export function App() {
  const [uploading, setUploading] = useState(false);
  return (
    <div className="min-h-dvh">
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
            backgroundColor="bg-ink"
            textColor="text-white"
            aria-expanded={uploading}
            onClick={() => setUploading(!uploading)}
          >
            <FileUp className="size-4" />
            Upload PDF
          </LiquidButton>
        </div>
      </header>
      {/* The panel opens under the bar instead of over the page, so the list stays in view. */}
      <AnimatePresence initial={false}>
        {uploading && (
          <motion.div
            key="upload"
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.35, ease: EASE_LOMI }}
            className="overflow-hidden border-b border-border bg-card"
          >
            <UploadPanel onDone={() => setUploading(false)} />
          </motion.div>
        )}
      </AnimatePresence>
      <Routes>
        <Route path="/" element={<DocumentList />} />
        <Route path="/documents/:id" element={<Review />} />
      </Routes>
    </div>
  );
}

function UploadPanel({ onDone }: { onDone: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [type, setType] = useState<string>(UPLOAD_TYPES[0][0]);
  const [over, setOver] = useState(false);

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

  return (
    <form
      className="mx-auto grid max-w-[1240px] gap-5 px-6 py-6 md:grid-cols-[1fr_auto] md:items-stretch"
      onSubmit={(e) => {
        e.preventDefault();
        if (file) upload.mutate(file);
      }}
    >
      {/* A real file input sits under the drop area, so the keyboard and screen readers get a normal control. */}
      <label
        onDragOver={(e) => {
          e.preventDefault();
          setOver(true);
        }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => {
          e.preventDefault();
          setOver(false);
          const dropped = e.dataTransfer.files[0];
          if (dropped) setFile(dropped);
        }}
        className={cn(
          "flex min-h-28 cursor-pointer items-center gap-4 rounded-[12px] border-2 border-dashed px-5 transition-colors duration-150 ease-lomi",
          over
            ? "border-brand bg-brand-soft"
            : "border-border-strong hover:border-brand hover:bg-brand-soft/50",
        )}
      >
        <motion.span
          className="grid size-11 place-items-center rounded-full bg-brand-soft text-brand-ink"
          animate={{ y: file ? 0 : [0, -4, 0] }}
          transition={
            file
              ? { duration: 0.2 }
              : { duration: 1.8, repeat: Number.POSITIVE_INFINITY }
          }
        >
          <FileUp className="size-5" />
        </motion.span>
        <span className="min-w-0">
          <span className="block truncate text-[15px] font-semibold">
            {file ? file.name : "Drop a PDF here, or browse"}
          </span>
          <span className="block text-[13px] text-muted-foreground">
            {file
              ? `${Math.max(1, Math.round(file.size / 1024))} KB`
              : "Text PDFs, max 10 MB"}
          </span>
        </span>
        <input
          ref={input}
          type="file"
          accept="application/pdf"
          className="sr-only"
          onChange={(e) => setFile(e.currentTarget.files?.[0] ?? null)}
        />
      </label>
      <div className="flex flex-col justify-between gap-3 md:w-64">
        <Select value={type} onValueChange={setType}>
          <SelectTrigger aria-label="Document type">
            <SelectValue placeholder="Document type" />
          </SelectTrigger>
          <SelectContent>
            {UPLOAD_TYPES.map(([key, label]) => (
              <SelectItem key={key} value={key}>
                {label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <div className="flex items-center gap-2">
          <StatefulButton
            type="submit"
            className="flex-1"
            disabled={!file}
            state={
              upload.isPending ? "loading" : upload.isError ? "error" : "idle"
            }
            loadingText="Uploading"
            errorText="Try again"
          >
            Upload
          </StatefulButton>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="Close"
            onClick={onDone}
          >
            <X className="size-4" />
          </Button>
        </div>
        {upload.error && (
          <p role="alert" className="text-[13px] text-fail-ink">
            {upload.error.message}
          </p>
        )}
      </div>
    </form>
  );
}
