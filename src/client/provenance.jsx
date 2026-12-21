import { useEffect, useState } from "react";
import { Download, ShieldCheck } from "lucide-react";
import { response } from "./ui.jsx";

function stamp(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return `${date.toISOString().slice(0, 16).replace("T", " ")} UTC`;
}

export function ProvenanceLog({ doc, reveal }) {
  const [data, setData] = useState(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let live = true;
    setError("");
    response(`/api/provenance?id=${encodeURIComponent(doc.id)}`)
      .then((next) => live && setData(next))
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [doc.id, doc.revision]);

  const count = data?.governedActionCount ?? 0;
  const label = data?.label || `Provenance · ${count} governed action${count === 1 ? "" : "s"}`;
  const entries = data?.entries || [];

  return (
    <section className="provenanceLog" aria-label="Governed AI provenance">
      <div className="line">
        <button
          type="button"
          className="provenanceToggle"
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
        >
          <ShieldCheck size={14} />
          {label}
        </button>
        <small>
          {data?.verification?.valid === false
            ? "Chain tampered"
            : data
              ? "Chain verified"
              : error
                ? "Unavailable"
                : "Loading"}
        </small>
      </div>
      <p>
        {data?.aiEnabled ? "Cited AI on" : "Deterministic review"}
        {data?.model ? ` · Model ${data.model}` : ""}
        {data?.playbookVersion != null
          ? ` · Playbook ${data.playbookName || data.playbookId || "workspace"} v${data.playbookVersion}`
          : ""}
        {data?.promptVersion ? ` · ${data.promptVersion}` : ""}
      </p>
      {error && <p role="alert">{error}</p>}
      {open && (
        <div className="provenanceBody">
          <p>Counts come only from recorded workspace actions. Quill does not invent telemetry.</p>
          {entries.length ? (
            <ol>
              {[...entries].reverse().map((entry) => (
                <li key={entry.id || `${entry.seq}-${entry.eventType}`}>
                  <div className="line">
                    <strong>
                      #{entry.seq} {entry.eventType}
                    </strong>
                    <time dateTime={entry.timestamp}>{stamp(entry.timestamp)}</time>
                  </div>
                  <small>
                    {entry.actor} · {entry.model}
                    {entry.promptVersion ? ` · ${entry.promptVersion}` : ""}
                    {entry.playbookVersion != null ? ` · playbook v${entry.playbookVersion}` : ""}
                    {entry.humanDecision ? ` · human ${entry.humanDecision}` : ""}
                    {entry.emailLinkAt ? ` · email-link ${stamp(entry.emailLinkAt)}` : ""}
                  </small>
                  {entry.outputSummary && <p>{entry.outputSummary}</p>}
                  {(entry.verifiedSpans || []).slice(0, 4).map((span) => (
                    <button
                      type="button"
                      className="issueSource"
                      key={`${entry.id}-${span.clauseId}-${span.start}-${span.end}`}
                      onClick={() => reveal?.(span)}
                    >
                      Verified span · {span.clauseId} · {span.quote}
                    </button>
                  ))}
                </li>
              ))}
            </ol>
          ) : (
            <p>No governed actions recorded for this matter yet. Run a review to seal the first entry.</p>
          )}
          <div className="provenanceExports">
            <a className="outline" href={`/api/provenance?id=${encodeURIComponent(doc.id)}&format=json`} download>
              <Download size={14} /> Export JSON
            </a>
            <a className="outline" href={`/api/provenance?id=${encodeURIComponent(doc.id)}&format=pdf`} download>
              <Download size={14} /> Export PDF
            </a>
          </div>
          <p className="provenancePrivilege" role="note">
            Internal provenance exports carry a privilege header.
          </p>
        </div>
      )}
    </section>
  );
}
