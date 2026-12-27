import { useState, useEffect, useRef } from "react";
import { diffArrays } from "diff";
import {
  BookOpen,
  Upload,
  ExternalLink,
  Copy,
  FileText,
  Plus,
  Check,
  ArrowRightLeft,
  ChevronRight,
  Users,
} from "lucide-react";
import { Modal, useDesk, Icon, Diff, Avatar, shortTime, response, headingFor, reference, link, word } from "./ui.jsx";
import { COMMENT_STYLES } from "../domain/redlines.js";
import { wordRoundTripVersions } from "../domain/rounds.js";
import { readDocx } from "../domain/docx.js";
import { Settings, Brief, Project } from "./guidance.jsx";
import Handoff from "./handoff.jsx";
import Rounds from "./rounds.jsx";
import TimelineDialog from "./timeline.jsx";
import { Issue, Rules, Rename } from "./issues.jsx";
import ExtractPreview from "./extract-preview.jsx";
import WordSetup from "../word/word-setup.jsx";
import WordBatch from "../word/word-batch.jsx";

function Write({ comment }) {
  const { doc, modal, act, setTab, filterBy, focus, setDrawer, workspacePolicy } = useDesk();
  const c = doc.clauses.find((c) => c.id === modal.clauseId);
  const source = comment && modal.assistantSource;
  const [value, set] = useState(
    source
      ? `Please review this wording and confirm whether any exceptions apply:\n“${source.quote}”`
      : comment ? "" : (modal.change?.after ?? c?.text ?? ""),
  );
  const [audience, setAudience] = useState("internal");
  const [style, setStyle] = useState("internal");
  const [reason, why] = useState(modal.change?.reason || "");
  const [drafting, setDrafting] = useState(false);
  const userTyped = useRef(false);
  const valueRef = useRef(value);
  valueRef.current = value;
  const draftAbort = useRef(null);
  const canApplyDraft = () => !userTyped.current && !valueRef.current.trim();
  const cancelDraft = () => {
    draftAbort.current?.abort();
    draftAbort.current = null;
  };
  useEffect(() => cancelDraft, []);
  const [revision] = useState(doc.revision);
  const [base] = useState(c?.text);
  const live = doc.changes.find((v) => v.clauseId === c?.id && ["tracked", "proposed"].includes(v.status));
  const changed = source
    ? source.revision !== doc.revision || source.docId !== doc.id || source.quote !== c?.text
    : !comment && revision !== doc.revision;
  const safe =
    !comment &&
    changed &&
    base === c?.text &&
    (!modal.change || live) &&
    !live?.conflict &&
    !live?.escalated &&
    live?.status !== "tracked";
  const competing = safe && live && live.after !== modal.change?.after;
  const blocked = changed && (!safe || live?.after === value);
  const submit = async (e) => {
    e.preventDefault();
    if (blocked) return;
    cancelDraft();
    const action = comment
      ? { type: "comment", text: value, audience }
      : { type: "propose", id: modal.change?.id, after: value, reason };
    if (
      await act({
        ...action,
        clauseId: c.id,
        ...(source && { expectedRevision: source.revision }),
        ...(!comment && { expectedRevision: safe ? doc.revision : revision }),
        ...(competing && { alternative: true, base, baseRevision: revision }),
      }, source ? "Internal comment posted" : undefined)
    ) {
      setTab(comment ? "Comments" : "Suggestions");
      filterBy("All priorities");
      setDrawer(true);
      focus(c.id);
    }
  };
  if (!c) return <Modal title="Paragraph removed">Select another paragraph.</Modal>;
  return (
    <Modal title={comment ? "Add comment" : modal.change ? "Edit suggestion" : "Suggest an edit"}>
      <form onSubmit={submit} className="form">
        <b>{headingFor(doc, c.id).text.slice(0, 65)}</b>
        <div className="quote">{comment ? c.text : <Diff before={c.text} after={value} />}</div>
        {source && (
          <p>Internal only · Review this draft before posting. It does not include your question or chat history.</p>
        )}
        {comment && audience === "internal" && workspacePolicy?.privilegeHeadersOnInternalNotes && (
          <p className="privilegeHeader">ATTORNEY-CLIENT PRIVILEGED / WORK PRODUCT</p>
        )}
        {comment && !source && (
          <label>
            Comment style
            <select
              value={style}
              onChange={async (e) => {
                const next = e.target.value;
                setStyle(next);
                setAudience(next === "counterparty" ? "external" : "internal");
                cancelDraft();
                if (!canApplyDraft()) return;
                const ctrl = new AbortController();
                draftAbort.current = ctrl;
                setDrafting(true);
                try {
                  const draft = await response("/api/comment-draft?id=" + encodeURIComponent(doc.id), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ clauseId: c.id, style: next }),
                    signal: ctrl.signal,
                  });
                  if (!ctrl.signal.aborted && canApplyDraft()) {
                    if (draft?.text) set(draft.text);
                    if (draft?.audience)
                      setAudience(draft.audience === "external" ? "external" : "internal");
                  }
                } catch {
                  /* Keep the current draft if the assistant is unavailable or aborted. */
                } finally {
                  if (!ctrl.signal.aborted) setDrafting(false);
                }
              }}
            >
              {Object.entries(COMMENT_STYLES).map(([value, label]) => (
                <option key={value} value={value}>
                  {label}
                </option>
              ))}
            </select>
            <small>
              Drafts stay unposted until you comment. Counterparty drafts never include Internal thread text.
            </small>
          </label>
        )}
        {comment && !source && (
          <label>
            Audience
            <select
              value={audience}
              onChange={async (e) => {
                const next = e.target.value;
                setAudience(next);
                cancelDraft();
                if (next === "internal" || !canApplyDraft()) return;
                const ctrl = new AbortController();
                draftAbort.current = ctrl;
                setDrafting(true);
                try {
                  const draft = await response("/api/comment-draft?id=" + encodeURIComponent(doc.id), {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ clauseId: c.id, style: "counterparty" }),
                    signal: ctrl.signal,
                  });
                  if (!ctrl.signal.aborted && canApplyDraft() && draft?.text) set(draft.text);
                } catch {
                  if (!ctrl.signal.aborted && canApplyDraft()) set("");
                } finally {
                  if (!ctrl.signal.aborted) setDrafting(false);
                }
              }}
            >
              <option value="internal">Internal · workspace only</option>
              <option value="external">Counterparty · eligible for export</option>
              <option value="word">Word · visible to document readers</option>
            </select>
            <small>
              {audience === "internal"
                ? "Shared with workspace members only. Never sent to Word or external files."
                : audience === "word"
                  ? "Synced as a native Word thread, including replies. Anyone reading the Word document may see it."
                  : "Included only when explicitly selected in the recipient preview. Replies follow this audience."}
            </small>
          </label>
        )}
        <label>
          {comment ? "Comment" : "Proposed paragraph"}
          <textarea
            autoFocus
            aria-label={comment ? "Comment" : "Proposed paragraph"}
            value={value}
            maxLength={comment ? 5000 : 100000}
            rows={comment ? 4 : 6}
            onChange={(e) => {
              userTyped.current = true;
              valueRef.current = e.target.value;
              cancelDraft();
              set(comment ? e.target.value : e.target.value.replace(/[\r\n]/g, " "));
            }}
            placeholder={
              comment
                ? drafting
                  ? "Drafting…"
                  : "Share a note with reviewers…"
                : "Leave empty to propose deletion"
            }
          />
        </label>
        {comment ? (
          modal.reason && (
            <button type="button" className="blueText" onClick={() => set(modal.reason)}>
              Use suggestion reasoning
            </button>
          )
        ) : (
          <label>
            Reason (optional)
            <textarea rows={2} value={reason} maxLength={5000} onChange={(e) => why(e.target.value)} />
          </label>
        )}
        {changed && (
          <div className="info" role="alert">
            {source ? (
              "This review changed. Ask again to draft from the current source."
            ) : competing ? (
              <>
                <b>{live.author} also proposed wording</b>
                <div className="quote">
                  <Diff before={base} after={live.after} />
                </div>
                {value === live.after
                  ? "Your text matches the saved suggestion."
                  : "Keep both for an owner to resolve. Neither will be tracked yet."}
              </>
            ) : safe ? (
              "The review changed elsewhere. This paragraph is unchanged. Check your wording and save against the latest version."
            ) : (
              "Another edit arrived. Copy your wording before reopening this paragraph to refresh."
            )}
          </div>
        )}
        <button className="primary" disabled={blocked || (comment ? !value.trim() : value === c.text)}>
          {source ? "Post internal comment" : comment
            ? "Post comment"
            : competing
              ? "Keep both proposals"
              : safe
                ? "Save against latest version"
                : "Save suggestion"}
        </button>
      </form>
    </Modal>
  );
}
function Share() {
  const { doc, name, setName, people, toast, close, protectedMode, role, manageAccess } = useDesk();
  const [draft, set] = useState(name);
  const other = name === "Maya Chen" ? "Alex Morgan" : "Maya Chen";
  return (
    <Modal title="Share review">
      <div className="form">
        <p>All windows on this computer share this review. Changes and comments sync automatically.</p>
        <div className="line">
          <input readOnly value={link(doc)} onFocus={(e) => e.target.select()} />
          <button
            className="primary"
            onClick={async () => {
              try {
                await navigator.clipboard.writeText(link(doc));
                toast("Link copied");
              } catch {
                toast("Select and copy the link above.");
              }
            }}
          >
            <Copy />
            Copy
          </button>
        </div>
        {protectedMode ? (
          <button
            className="outline"
            onClick={() => {
              close();
              manageAccess();
            }}
          >
            Manage access · {role}
          </button>
        ) : (
          <a href={link(doc, other)} className="outline btn" target="_blank" rel="noreferrer">
            <ExternalLink size={16} />
            Open as {other}
          </a>
        )}
        <b>Connected reviewers</b>
        {people.map((p, i) => (
          <div className="row" key={i}>
            <Avatar name={p} />
            {p}
            <small>{p === name ? "(you)" : ""}</small>
            <i className="dot live" />
          </div>
        ))}
        {!protectedMode && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setName(draft.trim());
              close();
            }}
          >
            <label>
              Your display name
              <div className="row">
                <input value={draft} onChange={(e) => set(e.target.value)} maxLength={80} />
                <button className="outline" disabled={!draft.trim()}>
                  Update
                </button>
              </div>
            </label>
          </form>
        )}
      </div>
    </Modal>
  );
}
function Library({ history }) {
  const { doc, openDoc, upload, act, show, role } = useDesk();
  const [list, set] = useState([]);
  const [query, search] = useState("");
  useEffect(() => {
    if (!history) response("/api/list").then(set);
  }, []);
  return (
    <Modal title={history ? "Version history" : "Documents"}>
      <div className="form">
        {!history && !word && role !== "viewer" && (
          <div className="row">
            <button className="primary" onClick={upload}>
              <Upload />
              Open DOCX
            </button>
            <button className="outline" onClick={() => act({ type: "sample" }, "New sample opened")}>
              <Plus />
              Fresh sample
            </button>
          </div>
        )}
        {!history && !word && (
          <small>
            Imports body paragraphs, text revisions and comments. Layout and rich formatting are not
            preserved. Use a copy.
          </small>
        )}
        {!history && (
          <input
            type="search"
            aria-label="Find a matter"
            placeholder="Find a matter, owner or round"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        )}
        {history && wordRoundTripVersions(doc).length > 0 && (
          <section className="wordRoundTripHistory" aria-label="Word round-trip versions">
            <b>Word round-trip versions</b>
            <small>
              Sent and returned Word files. The counterparty stays in Word. Quill does not watch an email
              inbox.
            </small>
            {wordRoundTripVersions(doc)
              .slice()
              .reverse()
              .map((version) => (
                <div className="wordRoundTripHistoryRow" key={`${version.kind}-${version.id}`}>
                  <b>
                    Word v{version.n} · {version.kind === "sent" ? "Sent" : "Returned"}
                  </b>
                  <small>
                    {version.name}
                    {version.author ? ` · ${version.author}` : ""}
                    {version.createdAt ? ` · ${shortTime(version.createdAt)}` : " · Time not recorded"}
                    {version.demo ? " · Simulated return" : ""}
                  </small>
                </div>
              ))}
          </section>
        )}
        <div className="library">
          {(history
            ? [...doc.versions].reverse()
            : list.filter((v) =>
                [v.matter, v.owner, v.round, v.title, v.id]
                  .join(" ")
                  .toLowerCase()
                  .includes(query.trim().toLowerCase()),
              )
          ).map((v) => (
            <button
              key={v.id || v.revision}
              aria-current={v.id === doc.id ? "true" : undefined}
              onClick={() => (history ? show({ type: "compare", from: v.revision }) : openDoc(v.id))}
            >
              <FileText />
              <span>
                {v.label || (
                  <b>
                    {v.id === "sample" ? "Sample · " : ""}
                    {v.matter || v.title}
                    {v.round
                      ? ` / ${v.round}`
                      : v.id !== "sample"
                        ? ` / Draft ${v.id.slice(0, 4).toUpperCase()}`
                        : ""}
                  </b>
                )}
                <small>
                  {!history && `${v.title} · ${v.owner || "Team"} · `}v{v.revision} ·{" "}
                  {v.author && v.author + " · "}
                  {shortTime(v.createdAt)}
                </small>
              </span>
              {v.id === doc.id ? <Check /> : <ChevronRight />}
            </button>
          ))}
        </div>
      </div>
    </Modal>
  );
}
function projection(doc, proposals) {
  const edits = new Map(
    doc.changes
      .filter((c) => c.status === "tracked" || (proposals && c.status === "proposed"))
      .map((c) => [c.clauseId, c.after]),
  );
  return doc.clauses.map((c) => ({ ...c, text: edits.get(c.id) ?? c.text }));
}
function clauseLabel(clauses, clause, fallback) {
  if (!clause) return fallback;
  const heading = headingFor({ clauses }, clause.id);
  const name = heading?.text?.replace(/^\d+\.\s*/, "") || "";
  return `${reference({ clauses }, clause.id)}${name ? " · " + name : ""}`;
}
function Compare() {
  const { doc, modal, toast } = useDesk();
  const [left, from] = useState(String(modal.from || 1)),
    [right, to] = useState("preview");
  const [other, imported] = useState(null),
    [result, set] = useState(null),
    [all, showAll] = useState(false);
  useEffect(() => {
    let active = true;
    set(null);
    const read = async (v) => {
      if (v === "upload") return projection(other, false);
      if (v === "preview" || v === "draft") return projection(doc, v === "preview");
      const data = await response(`/api/version?id=${doc.id}&revision=${v}`);
      if (!data) throw Error("Snapshot no longer available.");
      return data;
    };
    Promise.all([read(left), read(right)])
      .then(([a, b]) => {
        if (!active) return;
        const parts = diffArrays(a, b, { timeout: 500, comparator: (x, y) => x.text === y.text }) || [
          { removed: true, value: a },
          { added: true, value: b },
        ];
        const rows = [];
        for (let i = 0; i < parts.length; i++) {
          const p = parts[i];
          if (!p.added && !p.removed) {
            for (const value of p.value) rows.push({ before: value.text, after: value.text, clause: value, clauses: b });
            continue;
          }
          const removed = p.removed ? p.value : [];
          const added = p.added ? p.value : parts[i + 1]?.added ? parts[++i].value : [];
          for (let j = 0; j < Math.max(removed.length, added.length); j++)
            rows.push({
              before: removed[j]?.text || "",
              after: added[j]?.text || "",
              clause: added[j] || removed[j],
              clauses: added[j] ? b : a,
            });
        }
        set(rows);
      })
      .catch((e) => toast(e.message));
    return () => {
      active = false;
    };
  }, [left, right, other, doc]);
  const picker = (val, setVal) => (
    <select value={val} onChange={(e) => setVal(e.target.value)}>
      {doc.versions.map((v) => (
        <option key={v.revision} value={v.revision}>
          v{v.revision} · {v.label}
        </option>
      ))}
      <option value="draft">Current draft · tracked</option>
      <option value="preview">Preview · all suggestions</option>
      {other && <option value="upload">{other.title}</option>}
    </select>
  );
  const changed = result?.filter((r) => r.before !== r.after);
  return (
    <Modal title="Compare versions" wide>
      <div className="form">
        <div className="row">
          {picker(left, from)}
          <Icon
            label="Swap versions"
            icon={ArrowRightLeft}
            onClick={() => {
              from(right);
              to(left);
            }}
          />
          {picker(right, to)}
        </div>
        <div className="line">
          <label className="uploadLink">
            <Upload size={15} />
            Compare DOCX
            <input
              type="file"
              hidden
              accept=".docx"
              onChange={async (e) => {
                const f = e.target.files[0];
                if (f)
                  try {
                    imported(await readDocx(await f.arrayBuffer(), f.name));
                    to("upload");
                  } catch (e) {
                    toast(e.message);
                  }
              }}
            />
          </label>
          <label className="row">
            <input type="checkbox" checked={all} onChange={() => showAll(!all)} />
            Show unchanged
          </label>
        </div>
        {result && <b>{changed.length} paragraph differences</b>}
        <div className="comparison">
          {(all ? result : changed)?.map((r, i) => (
            <p key={i}>
              <small className="compareLabel">{clauseLabel(r.clauses || [], r.clause, `Paragraph ${i + 1}`)}</small>
              <Diff before={r.before} after={r.after} />
            </p>
          ))}
          {!result && "Comparing…"}
          {changed?.length === 0 && !all && "The text is identical."}
        </div>
      </div>
    </Modal>
  );
}
function Rewrite() {
  const { doc, modal, act, setTab, filterBy, focus, setDrawer } = useDesk();
  const c = doc.clauses.find((clause) => clause.id === modal.clauseId);
  const [instruction, setInstruction] = useState("Make this mutual");
  if (!c) return <Modal title="Paragraph removed">Select another paragraph.</Modal>;
  return (
    <Modal title="Rewrite clause">
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          const next = await act(
            { type: "rewrite", clauseId: c.id, instruction, expectedRevision: doc.revision },
            "Rewrite proposed",
          );
          if (!next) return;
          setTab("Suggestions");
          filterBy("All priorities");
          setDrawer(true);
          focus(c.id);
        }}
      >
        <b>{headingFor(doc, c.id).text.slice(0, 65)}</b>
        <div className="quote">{c.text}</div>
        <label>
          Instruction
          <textarea
            autoFocus
            rows={3}
            maxLength={500}
            value={instruction}
            onChange={(e) => setInstruction(e.target.value)}
          />
          <small>The rewrite stays a proposal. Track it only after you review the wording.</small>
        </label>
        <button className="primary" disabled={!instruction.trim()}>
          Propose rewrite
        </button>
      </form>
    </Modal>
  );
}

export default function Dialogs() {
  const { modal, show, doc } = useDesk();
  switch (modal.type) {
    case "issue":
      return <Issue />;
    case "brief":
      return <Brief />;
    case "export":
      return <Handoff />;
    case "rounds":
      return <Rounds />;
    case "timeline":
      return <TimelineDialog />;
    case "rename":
      return <Rename />;
    case "settings":
      return <Settings />;
    case "extract-preview":
      return <ExtractPreview />;
    case "project":
      return <Project />;
    case "rules":
      return <Rules />;
    case "edit":
    case "comment":
      return <Write comment={modal.type === "comment"} />;
    case "rewrite":
      return <Rewrite />;
    case "share":
      return <Share />;
    case "files":
    case "history":
      return <Library history={modal.type === "history"} />;
    case "compare":
      return <Compare />;
    case "word":
      return <WordSetup />;
    case "batch":
      return <WordBatch />;
    default:
      return (
        <Modal title="Review with Quill">
          <div className="form">
            <p>
              Click a suggestion to locate its wording. Red marks deletions; green marks insertions.
              Double-click a paragraph, or select wording and choose Replace, to edit in the document.
            </p>
            <p>
              <b>Track Changes</b> applies a tracked redline. <b>Propose edit</b> saves a suggestion. Accept,
              Reject, Track edit, or Dismiss from the document balloon, or from the inspector. Use Compare to
              view any saved version.
            </p>
            <p>
              Use Alt + ↑ / ↓ to navigate, Alt + H for the next high priority, Alt + E to edit. Double-click a
              divider to reset its width.
            </p>
            <p>
              Quill uses local playbook rules, not an AI service. Check for missed clauses and consult counsel
              before relying on the draft.
            </p>
            <button className="outline" onClick={() => show({ type: "share" })}>
              <Users />
              Share this review
            </button>
            <button className="primary" onClick={() => show({ type: "settings" })}>
              <BookOpen />
              Configure playbook
            </button>
          </div>
        </Modal>
      );
  }
}
