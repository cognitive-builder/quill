import { useState } from "react";
import { Modal, useDesk, response, word } from "./ui.jsx";

const STEPS = [
  ["upload", "Upload"],
  ["extract", "Extract"],
  ["preview", "Preview"],
  ["review", "Review"],
  ["confirm", "Confirm"],
];

export default function ExtractPreview() {
  const { modal, close, receive, navigate, toast, name } = useDesk();
  const preview = modal.preview;
  const [title, setTitle] = useState(preview.title || "");
  const [clauses, setClauses] = useState(() => (preview.clauses || []).map((clause) => ({ ...clause })));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const method =
    preview.method === "ocr" || preview.usedOcr
      ? "OCR text"
      : preview.sourceFormat === "pdf"
        ? "Embedded PDF text"
        : "Extracted text";

  const updateClause = (id, text) => {
    setClauses((rows) => rows.map((row) => (row.id === id ? { ...row, text } : row)));
  };

  const confirm = async () => {
    setBusy(true);
    setError("");
    try {
      const next = await response("/api/confirm-intake", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: preview.fileName,
          title,
          clauses,
          warnings: preview.warnings,
          sourceFormat: preview.sourceFormat,
          author: name,
        }),
      });
      receive(next);
      if (!word) navigate("review", { id: next.id });
      close();
      toast("Document opened");
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal title="Review and Confirm" wide>
      <div className="extractPreview">
        <ol className="extractSteps" aria-label="Extraction steps">
          {STEPS.map(([id, label], index) => (
            <li key={id} className={index < 4 ? "done" : ""}>
              <span>{index + 1}</span>
              {label}
            </li>
          ))}
        </ol>
        <p className="extractMeta">
          {preview.fileName} · {method}
          {preview.pageCount ? ` · ${preview.pageCount} page${preview.pageCount === 1 ? "" : "s"}` : ""}
        </p>
        {(preview.warnings || []).map((warning) => (
          <p className="extractWarning" key={warning}>
            {warning}
          </p>
        ))}
        <label>
          Document name
          <input value={title} maxLength={500} onChange={(e) => setTitle(e.target.value)} />
        </label>
        <div className="extractClauses" role="list" aria-label="Extracted paragraphs">
          {clauses.map((clause, index) => (
            <label key={clause.id} role="listitem">
              {clause.kind === "title" ? "Title" : clause.kind === "heading" ? "Heading" : `Paragraph ${index + 1}`}
              <textarea
                rows={clause.kind === "p" ? 3 : 2}
                value={clause.text}
                onChange={(e) => updateClause(clause.id, e.target.value)}
              />
            </label>
          ))}
        </div>
        {error && (
          <p className="extractError" role="alert">
            {error}
          </p>
        )}
        <div className="row extractActions">
          <button type="button" className="outline" onClick={close} disabled={busy}>
            Cancel
          </button>
          <button type="button" className="primary" onClick={confirm} disabled={busy || !title.trim()}>
            Confirm into matter
          </button>
        </div>
      </div>
    </Modal>
  );
}
