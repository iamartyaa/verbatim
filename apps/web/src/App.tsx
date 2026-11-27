import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { Link, Route, Routes, useNavigate } from "react-router";
import { UPLOAD_TYPES, uploadDocument } from "./api.ts";
import { DocumentList } from "./DocumentList.tsx";
import { Review } from "./Review.tsx";

export function App() {
  const [uploading, setUploading] = useState(false);
  return (
    <div className="vb-app">
      <header className="vb-topbar">
        <Link to="/" className="vb-wordmark vb-plain">
          Verbatim
        </Link>
        <nav className="vb-nav">
          <Link to="/" className="vb-plain">
            <b>Documents</b>
          </Link>
        </nav>
        {/* Secondary: the one primary button on each screen belongs to the review work. */}
        <button
          type="button"
          className="vb-btn vb-btn-secondary"
          aria-expanded={uploading}
          onClick={() => setUploading(!uploading)}
        >
          Upload PDF
        </button>
      </header>
      {uploading && <UploadPanel onDone={() => setUploading(false)} />}
      <Routes>
        <Route path="/" element={<DocumentList />} />
        <Route path="/documents/:id" element={<Review />} />
      </Routes>
    </div>
  );
}

/** Opens under the top bar instead of a modal, so the list stays visible behind it. */
function UploadPanel({ onDone }: { onDone: () => void }) {
  const navigate = useNavigate();
  const qc = useQueryClient();
  const upload = useMutation({
    mutationFn: (form: FormData) =>
      uploadDocument(String(form.get("type")), form.get("file") as File),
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
      className="vb-upload"
      onSubmit={(e) => {
        e.preventDefault();
        upload.mutate(new FormData(e.currentTarget));
      }}
    >
      <label className="vb-field">
        Type
        <select name="type" className="vb-input" required>
          {UPLOAD_TYPES.map(([key, label]) => (
            <option key={key} value={key}>
              {label}
            </option>
          ))}
        </select>
      </label>
      <label className="vb-field">
        PDF file
        <input
          name="file"
          type="file"
          accept="application/pdf"
          className="vb-input"
          required
        />
      </label>
      <button type="submit" className="vb-btn" disabled={upload.isPending}>
        {upload.isPending ? "Uploading" : "Upload"}
      </button>
      {upload.error && <p className="vb-err">{upload.error.message}</p>}
    </form>
  );
}
