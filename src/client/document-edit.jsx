import { useEffect, useRef, useState } from "react";
import { Check, MessageSquarePlus, PenLine, Trash2, X } from "lucide-react";
import { Diff, useDesk } from "./ui.jsx";
import {
  canDecideChange,
  canEditParagraph,
  draftFromEdit,
  workingText,
} from "../domain/document-edit.js";

export function TrackChangesToggle() {
  const { trackChanges, setTrackChanges, role } = useDesk();
  return (
    <button
      type="button"
      className={"trackChanges" + (trackChanges ? " on" : "")}
      aria-pressed={trackChanges}
      disabled={role === "viewer"}
      aria-label="Track Changes"
      title={trackChanges ? "Track Changes is on" : "Track Changes is off"}
      onClick={() => setTrackChanges(!trackChanges)}
    >
      <PenLine />
      <span>Track Changes</span>
    </button>
  );
}

export function SelectionBar() {
  const { doc, selection, role, startDocumentEdit, commitDocumentEdit, show, trackChanges, editing } = useDesk();
  if (editing || !selection || selection.revision !== doc.revision || role === "viewer") return null;
  const clause = doc.clauses.find((item) => item.id === selection.clauseId);
  const change = doc.changes.find((item) => item.clauseId === selection.clauseId && ["proposed", "tracked"].includes(item.status));
  if (!canEditParagraph({ role, clause, change })) return null;
  return (
    <div className="selectionBar" role="toolbar" aria-label="Selection edits">
      <small>
        Selected · {selection.quote.length > 42 ? selection.quote.slice(0, 42) + "…" : selection.quote}
      </small>
      <button type="button" className="outline" onClick={() => startDocumentEdit(selection.clauseId, selection)}>
        Replace
      </button>
      <button
        type="button"
        className="outline"
        onClick={() =>
          commitDocumentEdit({
            clauseId: selection.clauseId,
            start: selection.start,
            end: selection.end,
            quote: selection.quote,
            replacement: "",
            track: trackChanges,
          })
        }
      >
        <Trash2 size={15} />
        Delete
      </button>
      <button
        type="button"
        className="outline"
        onClick={() => show({ type: "comment", clauseId: selection.clauseId })}
      >
        <MessageSquarePlus size={15} />
        Comment
      </button>
    </div>
  );
}

export function InlineEditor({ clause, change }) {
  const { doc, editing, setEditing, commitDocumentEdit, show, trackChanges, role } = useDesk();
  const selectionEdit = Number.isInteger(editing?.start) && Number.isInteger(editing?.end);
  const source = workingText(clause, change);
  const [draft, setDraft] = useState(editing?.draft ?? source);
  const [replacement, setReplacement] = useState(editing?.replacement ?? editing?.quote ?? "");
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const field = useRef(null);
  useEffect(() => {
    field.current?.focus();
    field.current?.select?.();
    field.current?.scrollIntoView({ block: "center", inline: "nearest" });
  }, [clause.id]);
  const after = selectionEdit
    ? draftFromEdit({
        clause,
        change,
        start: editing.start,
        end: editing.end,
        quote: editing.quote,
        replacement,
      })
    : draft.replace(/[\r\n]/g, " ");
  const unchanged = after === source;
  async function save(track) {
    if (busy || role === "viewer") return;
    setBusy(true);
    try {
      await commitDocumentEdit({
        clauseId: clause.id,
        after,
        reason,
        track,
      });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="inlineEditor" id={"clause-" + clause.id} data-editing="true">
      <div className="inlineEditorHead">
        <b>{selectionEdit ? "Replace selected wording" : "Edit paragraph"}</b>
        <small>{trackChanges ? "Track Changes on" : "Propose a suggestion"}</small>
      </div>
      {selectionEdit ? (
        <>
          <p className="inlineContext">
            {source.slice(0, editing.start)}
            <mark>{editing.quote}</mark>
            {source.slice(editing.end)}
          </p>
          <label>
            Replacement
            <input
              ref={field}
              aria-label="Replacement wording"
              value={replacement}
              maxLength={100000}
              onChange={(e) => setReplacement(e.target.value.replace(/[\r\n]/g, " "))}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  setEditing(null);
                }
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  e.preventDefault();
                  save(trackChanges);
                }
              }}
            />
          </label>
        </>
      ) : (
        <label>
          Document paragraph
          <textarea
            ref={field}
            aria-label="Document paragraph"
            value={draft}
            maxLength={100000}
            rows={Math.min(8, Math.max(3, Math.ceil(draft.length / 90)))}
            onChange={(e) => setDraft(e.target.value.replace(/[\r\n]/g, " "))}
            onKeyDown={(e) => {
              if (e.key === "Escape") {
                e.preventDefault();
                setEditing(null);
              }
              if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                e.preventDefault();
                save(trackChanges);
              }
            }}
          />
        </label>
      )}
      <div className="inlinePreview" aria-live="polite">
        <small>Redline preview</small>
        <div className="quote">
          <Diff before={clause.text} after={after || clause.text} />
        </div>
      </div>
      <label>
        Reason (optional)
        <input
          aria-label="Edit reason"
          value={reason}
          maxLength={5000}
          onChange={(e) => setReason(e.target.value)}
        />
      </label>
      <div className="inlineActions">
        <button type="button" className="primary" disabled={busy || unchanged} onClick={() => save(true)}>
          Track change
        </button>
        <button type="button" className="outline" disabled={busy || unchanged} onClick={() => save(false)}>
          Propose edit
        </button>
        <button
          type="button"
          className="outline"
          onClick={() => {
            setEditing(null);
            show({ type: "edit", clauseId: clause.id, change });
          }}
        >
          Paragraph editor
        </button>
        <button type="button" className="outline" onClick={() => setEditing(null)}>
          <X size={15} />
          Cancel
        </button>
      </div>
      <small className="inlineHint">Ctrl or ⌘ + Enter applies the current Track Changes setting. Esc cancels.</small>
    </div>
  );
}

export function ReviewBalloon({ change }) {
  const { doc, act, role, startDocumentEdit, jump } = useDesk();
  if (!change) return null;
  const pending = change.status === "proposed";
  const tracked = change.status === "tracked";
  const editable = role !== "viewer" && canDecideChange(change);
  const decide = (status, message) =>
    act({ type: "decide", ids: [change.id], status, expectedRevision: doc.revision }, message);
  return (
    <div
      className={"reviewBalloon " + change.status}
      role="group"
      aria-label={tracked ? "Tracked change" : "Proposed edit"}
      id={"balloon-" + change.clauseId}
    >
      <div className="reviewBalloonCopy">
        <b>{tracked ? "Tracked change" : "Proposed edit"}</b>
        <small>{change.author || "Quill"} · Accept or reject in the document</small>
      </div>
      <div className="reviewBalloonActions">
        {editable && pending && (
          <button
            type="button"
            className="primary"
            aria-label="Track edit in document"
            onClick={() => decide("tracked", "Edit tracked")}
          >
            <Check size={15} />
            Track edit
          </button>
        )}
        {editable && tracked && (
          <button
            type="button"
            className="primary"
            aria-label="Accept change"
            onClick={() => decide("accepted", "Change accepted")}
          >
            <Check size={15} />
            Accept
          </button>
        )}
        {editable && (
          <button
            type="button"
            className="outline"
            aria-label={pending ? "Dismiss suggestion" : "Reject change"}
            onClick={() => decide(pending ? "dismissed" : "rejected", pending ? "Suggestion dismissed" : "Change rejected")}
          >
            {pending ? "Dismiss" : "Reject"}
          </button>
        )}
        {pending && role !== "viewer" && canDecideChange(change) && (
          <button
            type="button"
            className="outline"
            aria-label="Edit proposed wording"
            onClick={() => startDocumentEdit(change.clauseId)}
          >
            Edit
          </button>
        )}
        {(change.conflict || change.escalated) && (
          <button type="button" className="outline" onClick={() => jump(change.clauseId)}>
            Review in inspector
          </button>
        )}
      </div>
    </div>
  );
}
