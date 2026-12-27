import { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  MessageSquarePlus,
  PenLine,
  Sparkles,
  X,
} from "lucide-react";
import { Diff, headingFor, response, useDesk } from "./ui.jsx";
import { STATE_LABELS, currentlyWithLabel, normalizeLifecycle } from "../domain/lifecycle.js";
import {
  clauseDisplay,
  decidePlan,
  draftingContext,
  filterMentions,
  insertMention,
  mentionQuery,
  openDraftChanges,
  parseDraftingIntent,
} from "../domain/drafting.js";
import "./drafting.css";

const post = (url, body) =>
  response(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function Chip({ label, value }) {
  return (
    <span className="dcChip">
      <small>{label}</small>
      <b>{value}</b>
    </span>
  );
}

export default function DraftingCanvas() {
  const {
    doc,
    name,
    role,
    send,
    toast,
    navigate,
    lastReviewId,
    route,
    people,
  } = useDesk();
  const matterId = route.id || lastReviewId || doc?.id;
  const [meta, setMeta] = useState(null);
  const [error, setError] = useState("");
  const [markup, setMarkup] = useState("tracked");
  const [selected, setSelected] = useState(null);
  const [askOpen, setAskOpen] = useState(false);
  const [edit, setEdit] = useState("");
  const [editing, setEditing] = useState(false);
  const [composer, setComposer] = useState("");
  const [caret, setCaret] = useState(0);
  const [turns, setTurns] = useState([]);
  const [busy, setBusy] = useState("");
  const [cursor, setCursor] = useState(0);
  const [pane, setPane] = useState(() => (typeof innerWidth === "number" && innerWidth <= 940 ? "document" : "split"));
  const input = useRef(null);
  const paper = useRef(null);
  const log = useRef(null);

  useEffect(() => {
    if (matterId && doc?.id !== matterId) navigate("draft", { id: matterId }, { replace: true });
  }, [matterId, doc?.id]);

  useEffect(() => {
    if (!doc?.id) return;
    const controller = new AbortController();
    setError("");
    response(`/api/drafting?id=${encodeURIComponent(doc.id)}`, { signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setMeta(data);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message);
      });
    return () => controller.abort();
  }, [doc?.id, doc?.revision]);

  useEffect(() => {
    if (!doc?.clauses?.length) return;
    if (!selected || !doc.clauses.some((clause) => clause.id === selected)) {
      const first = doc.clauses.find((clause) => clause.kind === "p") || doc.clauses[0];
      setSelected(first.id);
    }
  }, [doc?.id, doc?.revision, selected]);

  const changes = useMemo(() => openDraftChanges(doc || {}), [doc]);
  const current = changes[Math.min(cursor, Math.max(changes.length - 1, 0))] || null;
  const clause = doc?.clauses?.find((row) => row.id === selected) || null;
  const mention = mentionQuery(composer, caret);
  const mentionItems = mention?.trigger === "/"
    ? filterMentions(meta?.contracts || [], mention.query, ["title", "id", "matter"])
    : mention?.trigger === "@"
      ? filterMentions(
          [...(meta?.people || []), ...(people || []).map((person) => ({ name: person.name || person, role: "Present" }))],
          mention.query,
          ["name", "role"],
        )
      : [];
  const lifecycle = doc ? normalizeLifecycle(doc) : null;
  const withWhom = lifecycle ? currentlyWithLabel(lifecycle.ballInCourt, lifecycle.state) : null;
  const chips = meta?.context || (doc ? draftingContext(doc) : null);
  const aiOn = Boolean(meta?.ai?.enabled);
  const canEdit = role !== "viewer";

  const seenDiff = useRef(null);
  useEffect(() => {
    if (!current) return;
    setSelected(current.clauseId);
    if (seenDiff.current == null) {
      seenDiff.current = current.id;
      return;
    }
    if (seenDiff.current === current.id) return;
    seenDiff.current = current.id;
    const paper = document.querySelector(".dcPaper");
    const node = document.getElementById(`draft-${current.clauseId}`);
    if (!paper || !node) return;
    const paperBox = paper.getBoundingClientRect();
    const nodeBox = node.getBoundingClientRect();
    if (nodeBox.top < paperBox.top + 8) paper.scrollTop -= paperBox.top + 8 - nodeBox.top;
    else if (nodeBox.bottom > paperBox.bottom - 8) paper.scrollTop += nodeBox.bottom - (paperBox.bottom - 8);
  }, [current?.id]);
  useEffect(() => {
    log.current?.lastElementChild?.scrollIntoView({ block: "nearest" });
  }, [turns.length]);

  useEffect(() => {
    const onKey = (event) => {
      const typing = event.target.closest("textarea, input, [contenteditable='true']");
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        decideAll("accept");
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "Backspace" && !typing) {
        event.preventDefault();
        decideAll("reject");
        return;
      }
      if (typing || !changes.length) return;
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        setCursor((value) => (value - 1 + changes.length) % changes.length);
      }
      if (event.key === "ArrowRight") {
        event.preventDefault();
        setCursor((value) => (value + 1) % changes.length);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [changes, doc?.revision, canEdit]);

  async function applyPlan(change, decision) {
    if (!canEdit) return toast("Viewers can read the draft. Ask a reviewer to decide.");
    for (const action of decidePlan(change, decision)) {
      await send(action);
    }
  }

  async function decideAll(decision) {
    if (!changes.length) return toast("No open diffs to review.");
    try {
      setBusy(decision);
      for (const change of [...changes]) await applyPlan(change, decision);
      toast(decision === "accept" ? "Accepted open diffs" : "Rejected open diffs");
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy("");
    }
  }

  async function proposeEdit() {
    if (!clause || clause.kind !== "p") return toast("Choose a body paragraph to edit.");
    if (!edit.trim() || edit.trim() === clause.text) return toast("Change some text before proposing.");
    try {
      setBusy("edit");
      await send({ type: "propose", clauseId: clause.id, after: edit.trim(), reason: "Drafting canvas edit" });
      setEditing(false);
      setMarkup("tracked");
      toast("Edit proposed");
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy("");
    }
  }

  async function runIntent(raw) {
    const intent = parseDraftingIntent(raw);
    if (intent.kind === "empty") return;
    if (!canEdit && intent.kind !== "ask") return toast("Viewers can ask about the draft. Drafting stays with reviewers.");
    setBusy(intent.kind);
    try {
      if (intent.kind === "ask") {
        const selection = window.getSelection()?.toString().trim();
        const scoped = selection && clause?.text.includes(selection)
          ? { scope: "clause", clauseId: clause.id, selection: { clauseId: clause.id, start: clause.text.indexOf(selection), end: clause.text.indexOf(selection) + selection.length, quote: selection, revision: doc.revision } }
          : { scope: clause ? "clause" : "document", clauseId: clause?.id };
        const result = await post("/api/assistant", {
          type: "ask",
          docId: doc.id,
          question: intent.question,
          ...scoped,
        });
        const turn = result.threads?.[0]?.turns?.at(-1);
        setTurns((rows) => [...rows, {
          role: "quill",
          text: turn?.answer || turn?.message || "No cited passage matched that question.",
          citations: turn?.evidence || [],
        }]);
        return;
      }
      if (intent.kind === "comment") {
        const draft = await post(`/api/comment-draft?id=${encodeURIComponent(doc.id)}`, {
          clauseId: clause.id,
          style: "internal",
        });
        setTurns((rows) => [...rows, {
          role: "quill",
          text: draft.text || "No comment draft was available.",
          note: "Internal draft · not posted",
        }]);
        return;
      }
      if (intent.kind === "insert") {
        const missing = meta?.missing?.[0];
        if (!missing) {
          setTurns((rows) => [...rows, { role: "quill", text: "No missing playbook term is waiting to insert." }]);
          return;
        }
        await send({ type: "insertMissing", ruleId: missing.ruleId, id: missing.id });
        setMarkup("tracked");
        setTurns((rows) => [...rows, { role: "quill", text: `Proposed insertion · ${missing.title}` }]);
        return;
      }
      if (!clause || clause.kind !== "p") throw new Error("Choose a body paragraph to rewrite.");
      await send({ type: "rewrite", clauseId: clause.id, instruction: intent.instruction });
      setMarkup("tracked");
      setTurns((rows) => [...rows, {
        role: "quill",
        text: aiOn
          ? "Rewrite proposed from the selected paragraph. Review the diff before accepting."
          : "Deterministic rewrite proposed. Review the diff before accepting.",
      }]);
    } catch (err) {
      setTurns((rows) => [...rows, { role: "quill", text: err.message }]);
    } finally {
      setBusy("");
    }
  }

  function submit(event) {
    event.preventDefault();
    const text = composer.trim();
    if (!text || busy) return;
    setTurns((rows) => [...rows, { role: "counsel", text }]);
    setComposer("");
    setCaret(0);
    runIntent(text);
  }

  function chooseMention(item) {
    if (!mention) return;
    const label = mention.trigger === "/" ? item.title : item.name;
    const next = insertMention(composer, mention, label);
    setComposer(next);
    setCaret(next.length);
    input.current?.focus();
    if (mention.trigger === "/" && item.id && item.id !== doc.id) navigate("draft", { id: item.id });
  }

  async function askSelection() {
    if (!clause) return;
    setAskOpen(false);
    const quote = window.getSelection()?.toString().trim() || clause.text;
    const question = `Quote the selected wording in ${headingFor(doc, clause.id).text}.`;
    setTurns((rows) => [...rows, { role: "counsel", text: `Ask AI · ${quote.slice(0, 180)}` }]);
    setPane("copilot");
    await runIntent(question.endsWith("?") ? question : `${question}?`);
  }

  if (!doc) return <p role="status">Opening drafting canvas…</p>;
  if (error) return <div role="alert">{error}</div>;

  return (
    <div className={`dc ${pane !== "split" ? `dc-${pane}` : ""}`}>
      <header className="dcTop">
        <div className="dcTitle">
          <PenLine size={18} />
          <div>
            <b>{doc.title}</b>
            <small>Drafting canvas · v{doc.revision}</small>
          </div>
        </div>
        <div className="dcChips" aria-label="Legal context">
          <Chip label="Jurisdictions" value={chips?.jurisdiction || "Not recorded"} />
          <Chip label="Locale" value={chips?.locale || "EN-US"} />
          <Chip label="Company Profile" value={chips?.companyProfile || "Not recorded"} />
        </div>
        <div className="dcLifecycle" aria-label="Contract lifecycle">
          <button
            type="button"
            className="clmPill info lifecyclePill"
            onClick={() => navigate("approvals", { id: doc.id, tab: "lifecycle" })}
          >
            {STATE_LABELS[lifecycle.state] || "Draft"}
          </button>
          {withWhom && (
            <span className={`clmPill dcWith ${lifecycle.ballInCourt === "external" ? "warning" : lifecycle.ballInCourt === "agents" ? "ok" : "neutral"}`}>
              Currently with {withWhom}
            </span>
          )}
        </div>
        <button type="button" className="outline" onClick={() => navigate("review", { id: doc.id })}>
          Review Desk
        </button>
      </header>

      <div className="dcSwitch" role="tablist" aria-label="Canvas panes">
        <button type="button" role="tab" aria-selected={pane !== "document"} onClick={() => setPane("copilot")}>Copilot</button>
        <button type="button" role="tab" aria-selected={pane !== "copilot"} onClick={() => setPane("document")}>Document</button>
      </div>

      <div className="dcBody">
        <section className="dcCopilot" aria-label="Drafting copilot">
          <div className="dcCopilotHead">
            <Sparkles size={16} />
            <b>Drafting copilot</b>
            <small>{aiOn ? "Cited AI drafting on" : "Local drafting · AI off"}</small>
          </div>
          <p className="dcHint">
            Deterministic rewrite, missing-clause insert, and comment drafts work with AI off.
            Type <kbd>/</kbd> for contracts and <kbd>@</kbd> for people. Questions quote this matter.
          </p>
          <div className="dcTurns" role="log" ref={log}>
            {turns.map((turn, index) => (
              <article key={index} className={`dcTurn ${turn.role}`}>
                <b>{turn.role === "counsel" ? name : "Quill"}</b>
                <p>{turn.text}</p>
                {turn.note && <small>{turn.note}</small>}
                {turn.citations?.map((cite, citeIndex) => (
                  <blockquote key={citeIndex}>{cite.quote}</blockquote>
                ))}
              </article>
            ))}
            {!turns.length && (
              <p className="dcEmpty">Select a paragraph, then rewrite it, ask a cited question, or insert a missing playbook term.</p>
            )}
          </div>
          <div className="dcQuick">
            <button type="button" disabled={!canEdit || busy} onClick={() => { setComposer("Make this mutual"); input.current?.focus(); }}>
              Make mutual
            </button>
            <button type="button" disabled={!canEdit || busy} onClick={() => runIntent("Insert missing playbook term")}>
              Insert missing term
            </button>
            <button type="button" disabled={!canEdit || busy} onClick={() => runIntent("Draft an internal comment")}>
              <MessageSquarePlus size={15} /> Comment draft
            </button>
          </div>
          <form className="dcComposer" onSubmit={submit}>
            {mention && mentionItems.length > 0 && (
              <ul className="dcMentions" role="listbox" aria-label={mention.trigger === "/" ? "Contracts" : "People"}>
                {mentionItems.map((item) => (
                  <li key={item.id || item.name}>
                    <button type="button" onClick={() => chooseMention(item)}>
                      {mention.trigger === "/" ? item.title : item.name}
                      <small>{mention.trigger === "/" ? item.owner || item.id : item.role}</small>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <textarea
              ref={input}
              rows={3}
              maxLength={2000}
              value={composer}
              placeholder="Rewrite this clause, ask a question, or type / and @"
              aria-label="Drafting copilot message"
              onChange={(event) => {
                setComposer(event.target.value);
                setCaret(event.target.selectionStart);
              }}
              onKeyUp={(event) => setCaret(event.target.selectionStart)}
              onClick={(event) => setCaret(event.target.selectionStart)}
            />
            <button className="primary" disabled={!composer.trim() || busy}>
              {busy ? "Working…" : "Send"}
            </button>
          </form>
        </section>

        <section className="dcDoc" aria-label="Editable document">
          <div className="dcDocBar">
            <div className="choice" role="group" aria-label="Document view">
              {[["clean", "Clean"], ["tracked", "Tracked"]].map(([id, label]) => (
                <button key={id} type="button" aria-pressed={markup === id} onClick={() => setMarkup(id)}>
                  {markup === id && <Check size={14} />}
                  {label}
                </button>
              ))}
            </div>
            <button
              type="button"
              className="outline"
              disabled={!canEdit || !clause || clause.kind !== "p"}
              onClick={() => {
                setEdit(clauseDisplay(doc, clause, "clean").text);
                setEditing(true);
              }}
            >
              Edit paragraph
            </button>
            <button type="button" className="outline dcAsk" disabled={!clause} onClick={() => setAskOpen(true)}>
              Ask AI
            </button>
          </div>
          <article
            className="dcPaper"
            ref={paper}
            onMouseUp={() => {
              const quote = window.getSelection()?.toString().trim();
              setAskOpen(Boolean(quote));
            }}
          >
            {doc.clauses.map((row) => {
              const view = clauseDisplay(doc, row, markup);
              const Tag = row.kind === "heading" || row.kind === "title" ? "h2" : "p";
              return (
                <Tag
                  key={row.id}
                  id={`draft-${row.id}`}
                  className={`${row.kind} ${selected === row.id ? "selected" : ""} ${markup === "tracked" && view.change ? "diff" : ""}`}
                  onClick={() => {
                    setSelected(row.id);
                    setEditing(false);
                  }}
                >
                  {markup === "tracked" && view.change ? (
                    <Diff before={view.change.before} after={view.change.after} />
                  ) : (
                    view.text || <em>Empty paragraph</em>
                  )}
                </Tag>
              );
            })}
          </article>
          {editing && clause && (
            <form
              className="dcEdit"
              onSubmit={(event) => {
                event.preventDefault();
                proposeEdit();
              }}
            >
              <label>
                Proposed wording
                <textarea rows={5} value={edit} onChange={(event) => setEdit(event.target.value)} />
              </label>
              <div className="dcEditActions">
                <button type="button" className="outline" onClick={() => setEditing(false)}>Cancel</button>
                <button className="primary" disabled={busy === "edit"}>Propose edit</button>
              </div>
            </form>
          )}
          {askOpen && (
            <div className="dcAskFloat">
              <button type="button" className="primary" onClick={askSelection}>Ask AI</button>
              <button type="button" className="icon" aria-label="Dismiss Ask AI" onClick={() => setAskOpen(false)}>
                <X size={16} />
              </button>
            </div>
          )}
        </section>
      </div>

      {changes.length > 0 && (
        <div className="dcDiffBar" role="toolbar" aria-label="Diff review">
          <button type="button" className="dcPrev" aria-label="Previous diff" onClick={() => setCursor((value) => (value - 1 + changes.length) % changes.length)}>
            <ChevronLeft size={18} />
          </button>
          <span>
            Diff {Math.min(cursor, changes.length - 1) + 1} of {changes.length}
            {current ? ` · ${current.status}` : ""}
          </span>
          <button type="button" className="dcNext" aria-label="Next diff" onClick={() => setCursor((value) => (value + 1) % changes.length)}>
            <ChevronRight size={18} />
          </button>
          <button type="button" className="primary dcAccept" disabled={!canEdit || busy} onClick={() => current && applyPlan(current, "accept").catch((err) => toast(err.message))}>
            Accept
          </button>
          <button type="button" className="outline dcReject" disabled={!canEdit || busy} onClick={() => current && applyPlan(current, "reject").catch((err) => toast(err.message))}>
            Reject
          </button>
          <button type="button" className="primary dcAcceptAll" disabled={!canEdit || busy} onClick={() => decideAll("accept")}>
            Accept all <kbd className="dcShortcut">Ctrl+Enter</kbd>
          </button>
          <button type="button" className="outline dcRejectAll" disabled={!canEdit || busy} onClick={() => decideAll("reject")}>
            Reject all <kbd className="dcShortcut">Ctrl+Backspace</kbd>
          </button>
        </div>
      )}
    </div>
  );
}
