import { useEffect, useMemo, useRef, useState } from "react";
import { CheckCircle2, FileUp, Layers, Upload } from "lucide-react";
import { BLUEPRINT_SCOPES, blueprintVisibleInScope } from "../domain/blueprint-catalog.js";
import { useDesk } from "./ui.jsx";
import "./blueprints.css";

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || "Request failed"), { status: res.status });
  return data;
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function readDroppedFile(file) {
  const name = file.name;
  if (/\.(txt|eml|md|csv)$/i.test(name)) return { name, text: await file.text() };
  if (/\.(pdf|docx)$/i.test(name)) return { name, dataBase64: toBase64(await file.arrayBuffer()) };
  throw new Error("Choose a TXT, EML, PDF, or DOCX file.");
}

function displayValue(value) {
  if (value == null || value === "") return "";
  if (typeof value === "boolean") return value ? "true" : "false";
  if (Array.isArray(value)) {
    return value
      .map((item) => {
        if (!item || typeof item !== "object") return String(item ?? "");
        if (item.description != null) return `${item.description} · ${item.amount ?? ""}`.trim();
        return [item.fullName, item.title, item.email].filter(Boolean).join(" · ");
      })
      .join("\n");
  }
  if (value === "our_paper") return "Our standard form";
  if (value === "counterparty") return "Vendor’s form";
  return String(value);
}

function parseEdited(field, raw) {
  if (field.type === "boolean") {
    if (raw === "true") return true;
    if (raw === "false") return false;
    return "";
  }
  if (field.type === "number") return raw === "" ? "" : Number(raw);
  if (field.type === "repeating_item") {
    if (!raw.trim()) return [];
    return JSON.parse(raw);
  }
  return raw;
}

export default function BlueprintsPage() {
  const { role, name, username, toast, navigate } = useDesk();
  const canEdit = role === "owner" || role === "reviewer";
  const canSave = role === "owner";
  const fileInput = useRef(null);
  const [books, setBooks] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [scope, setScope] = useState("all");
  const [selectedId, setSelectedId] = useState("bp-deal-summary");
  const [files, setFiles] = useState([]);
  const [proposal, setProposal] = useState(null);
  const [answers, setAnswers] = useState({});
  const [dragOver, setDragOver] = useState(false);

  const load = () =>
    api("/api/blueprints")
      .then((list) => {
        setBooks(list);
        setError("");
      })
      .catch((err) => setError(err.message));

  useEffect(() => {
    load();
  }, []);

  const visible = useMemo(
    () => (books || []).filter((book) => blueprintVisibleInScope(book, scope, { name, username })),
    [books, scope, name, username],
  );
  const selected = (books || []).find((book) => book.id === selectedId) || visible[0] || null;

  async function addFiles(list) {
    const incoming = [...list];
    if (!incoming.length) return;
    setError("");
    try {
      const next = [];
      for (const file of incoming) next.push(await readDroppedFile(file));
      setFiles((current) => [...current, ...next].slice(0, 8));
      setProposal(null);
      setAnswers({});
    } catch (err) {
      setError(err.message);
    }
  }

  async function propose() {
    if (!selected || !files.length || busy) return;
    setBusy("propose");
    setError("");
    try {
      const next = await api("/api/blueprints/autofill", { blueprintId: selected.id, files });
      setProposal(next);
      const draft = {};
      for (const field of next.fields) {
        draft[field.variable] = field.status === "proposed" ? field.value : field.type === "repeating_item" ? [] : "";
      }
      setAnswers(draft);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function confirm() {
    if (!selected || !proposal || busy || !canEdit) return;
    setBusy("confirm");
    setError("");
    try {
      const payload = {};
      for (const field of proposal.fields) {
        const raw = answers[field.variable];
        if (raw === "" || raw == null) continue;
        payload[field.variable] = raw;
      }
      const confirmed = await api("/api/blueprints/confirm", {
        blueprintId: selected.id,
        proposal,
        answers: payload,
        confirmed: true,
      });
      toast("Draft intake ready for review");
      navigate("intake", { workflow: confirmed.session.workflowId, session: confirmed.session.id });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  async function saveMine() {
    if (!selected || !canSave || busy) return;
    setBusy("save");
    setError("");
    try {
      const saved = await api("/api/blueprints", {
        name: `${selected.name} copy`,
        description: selected.description,
        workflowId: selected.workflowId,
        kind: selected.kind,
        scope: "my",
      });
      await load();
      setSelectedId(saved.id);
      setScope("my");
      toast("Blueprint saved to My");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  }

  if (!books) {
    return error ? (
      <div className="bpPage" role="alert">
        {error}{" "}
        <button type="button" className="outline" onClick={load}>
          Try again
        </button>
      </div>
    ) : (
      <p className="bpPage" role="status">
        Loading blueprints…
      </p>
    );
  }

  return (
    <div className="bpPage">
      <p className="bpLead">
        Choose a repeatable blueprint, drop transcripts, pricing files, and email threads, then review the proposed
        intake fields. Confirm opens a draft. Generate stays on the intake form.
      </p>
      {error && (
        <div className="bpError" role="alert">
          {error}
        </div>
      )}
      <div className="bpScopeTabs" role="tablist" aria-label="Blueprint catalog">
        {BLUEPRINT_SCOPES.map(([id, label]) => (
          <button
            key={id}
            type="button"
            role="tab"
            aria-selected={scope === id}
            onClick={() => setScope(id)}
          >
            {label}
          </button>
        ))}
      </div>
      {visible.length ? (
        <div className="bpCatalog" role="list">
          {visible.map((book) => (
            <button
              key={book.id}
              type="button"
              role="listitem"
              className="bpCard"
              aria-pressed={selected?.id === book.id}
              onClick={() => {
                setSelectedId(book.id);
                setProposal(null);
                setAnswers({});
              }}
            >
              <span className="bpCardHead">
                <Layers aria-hidden="true" />
                <strong>{book.name}</strong>
              </span>
              <span className="bpMeta">
                {book.scope === "my" ? "My" : book.scope === "community" ? "Community" : "Org"} · {book.owner}
              </span>
              <span className="bpSummary">{book.description}</span>
            </button>
          ))}
        </div>
      ) : (
        <p className="bpEmpty" role="status">
          {scope === "my" ? "Save a blueprint to keep it in My." : "No blueprints in this catalog yet."}
        </p>
      )}

      {selected && (
        <section className="bpWork" aria-labelledby="bp-run-title">
          <div className="bpWorkHead">
            <div>
              <h2 id="bp-run-title">{selected.name}</h2>
              <p>Uses the {selected.workflowId.replace(/^wf-/, "").replaceAll("-", " ")} workflow.</p>
            </div>
            {canSave && (
              <button type="button" className="outline" disabled={Boolean(busy)} onClick={saveMine}>
                Save to My
              </button>
            )}
          </div>

          <div
            className={"bpDrop" + (dragOver ? " isOver" : "")}
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              addFiles(event.dataTransfer.files);
            }}
          >
            <Upload aria-hidden="true" />
            <p>Drop transcripts, pricing PDFs, and email threads here.</p>
            <button type="button" className="outline" onClick={() => fileInput.current?.click()}>
              <FileUp aria-hidden="true" /> Choose files
            </button>
            <input
              ref={fileInput}
              type="file"
              hidden
              multiple
              accept=".txt,.eml,.md,.csv,.pdf,.docx"
              onChange={(event) => {
                addFiles(event.target.files);
                event.target.value = "";
              }}
            />
          </div>

          {files.length > 0 && (
            <ul className="bpFiles">
              {files.map((file, index) => (
                <li key={`${file.name}-${index}`}>
                  <span>{file.name}</span>
                  <button
                    type="button"
                    className="outline"
                    onClick={() => {
                      setFiles((current) => current.filter((_, i) => i !== index));
                      setProposal(null);
                    }}
                  >
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          )}

          <div className="bpActions">
            <button type="button" className="primary" disabled={!canEdit || !files.length || Boolean(busy)} onClick={propose}>
              {busy === "propose" ? "Reading files…" : "Propose fields"}
            </button>
          </div>

          {proposal && (
            <div className="bpReview">
              <div className="bpWorkHead">
                <h3>Review proposed fields</h3>
                <span className="bpPill">
                  {proposal.unresolved.length
                    ? `${proposal.unresolved.length} field${proposal.unresolved.length === 1 ? "" : "s"} still need review`
                    : "Every visible field has a quoted proposal"}
                </span>
              </div>
              <p className="bpLead">
                Each proposal quotes the dropped files. Edit any value, then confirm to open a draft intake.
              </p>
              <div className="bpFields">
                {proposal.fields.map((field) => (
                  <label key={field.variable} className="bpField">
                    <span className="bpFieldHead">
                      <span>{field.label}</span>
                      <span className={"bpStatus " + field.status}>{field.status === "proposed" ? "Proposed" : field.status === "conflict" ? "Conflict" : "Unresolved"}</span>
                    </span>
                    {field.type === "boolean" ? (
                      <select
                        value={answers[field.variable] === true ? "true" : answers[field.variable] === false ? "false" : ""}
                        onChange={(event) =>
                          setAnswers((current) => ({ ...current, [field.variable]: parseEdited(field, event.target.value) }))
                        }
                      >
                        <option value="">Leave unresolved</option>
                        <option value="true">Yes</option>
                        <option value="false">No</option>
                      </select>
                    ) : field.type === "repeating_item" ? (
                      <textarea
                        rows={4}
                        value={displayValue(answers[field.variable])}
                        onChange={(event) => {
                          const rows = event.target.value
                            .split("\n")
                            .map((line) => line.trim())
                            .filter(Boolean)
                            .map((line) => {
                              const [left, right] = line.split("·").map((part) => part.trim());
                              if (field.variable === "lineItems") {
                                return { description: left, amount: right === "" || right == null ? "" : Number(right) };
                              }
                              const [fullName, title, email] = line.split("·").map((part) => part.trim());
                              return { fullName, title, ...(email ? { email } : {}) };
                            });
                          setAnswers((current) => ({ ...current, [field.variable]: rows }));
                        }}
                      />
                    ) : field.variable === "paperOrigin" ? (
                      <select
                        value={answers[field.variable] || ""}
                        onChange={(event) =>
                          setAnswers((current) => ({ ...current, [field.variable]: event.target.value }))
                        }
                      >
                        <option value="">Leave unresolved</option>
                        <option value="our_paper">Our standard form</option>
                        <option value="counterparty">Vendor’s form</option>
                      </select>
                    ) : (
                      <input
                        type={field.type === "number" ? "number" : field.type === "date" ? "date" : "text"}
                        value={displayValue(answers[field.variable])}
                        onChange={(event) =>
                          setAnswers((current) => ({ ...current, [field.variable]: parseEdited(field, event.target.value) }))
                        }
                      />
                    )}
                    {field.citations?.length ? (
                      <small>
                        Quoted from {field.citations.map((item) => item.fileName).join(", ")}: {field.citations[0].quote}
                      </small>
                    ) : (
                      <small>No quoted value in the dropped files.</small>
                    )}
                    {field.status === "conflict" && field.alternatives?.length ? (
                      <small>Files disagree: {field.alternatives.map((item) => String(item)).join(" · ")}</small>
                    ) : null}
                  </label>
                ))}
              </div>
              <div className="bpActions">
                <button type="button" className="primary" disabled={!canEdit || Boolean(busy)} onClick={confirm}>
                  <CheckCircle2 aria-hidden="true" />
                  {busy === "confirm" ? "Opening draft…" : "Confirm and open draft intake"}
                </button>
              </div>
            </div>
          )}
        </section>
      )}
    </div>
  );
}
