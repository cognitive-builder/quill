import { useEffect, useMemo, useState } from "react";
import { Download, FileWarning, ShieldCheck } from "lucide-react";
import { Choice, Modal, response, useDesk } from "./ui.jsx";
import { exportWarnings } from "../domain/docx.js";
import { composeCoverEmail, coverEmailClipboard, prepareHandoff } from "../domain/handoff.js";
import { PRIVILEGE_HEADER } from "../domain/privilege.js";
import "./handoff.css";

const formats = {
  redline: ["With redlines", "Tracked changes stay visible in Word."],
  clean: ["Clean · tracked applied", "Applies tracked wording in this copy only. No markup or comments."],
  original: ["Accepted text only", "Omits pending changes, markup and comments."],
};

function wrapFileName(name) {
  const parts = String(name || "").split("_");
  return parts.flatMap((part, index) => (index === 0 ? [part] : ["_", <wbr key={index} />, part]));
}

function Thread({ thread }) {
  return (
    <span className="ho-thread">
      <strong>{thread.author || "Quill"}</strong>
      {thread.resolved && " · Resolved"}
      <span>{thread.text}</span>
      {thread.replies.map((reply, i) => (
        <span className="ho-reply" key={i}>
          <strong>{reply.author || "Quill"}</strong> · {reply.text}
        </span>
      ))}
    </span>
  );
}

function Preview({ result, title }) {
  const [markedOnly, setMarkedOnly] = useState(false);
  const notes = new Map();
  const revisions = result.rows.reduce((sum, row) => sum + row.spans.filter((s) => s.author).length, 0);
  for (const thread of result.threads) {
    if (!notes.has(thread.clauseId)) notes.set(thread.clauseId, []);
    notes.get(thread.clauseId).push(thread);
  }
  return (
    <>
      <div className="line ho-count">
        <small>
          {revisions} revision spans · {noteCount(result.threads)} comments and replies
        </small>
        {!!(revisions || notes.size) && (
          <button
            className="blueText"
            aria-label="Marked only"
            aria-pressed={markedOnly}
            onClick={() => setMarkedOnly(!markedOnly)}
          >
            {markedOnly ? "✓ Marked only" : "Marked only"}
          </button>
        )}
      </div>
      <div className="ho-paper" role="region" aria-label="Inspected document text" tabIndex={0}>
        <small>Document title · {title}</small>
        {result.rows.map(({ id, kind, spans }, i) => {
          const author = spans.find((s) => s.author)?.author;
          if (markedOnly && !author && !notes.has(id)) return null;
          return (
            <div key={id} className="ho-paragraph">
              <small>
                Paragraph {i + 1}
                {author && (
                  <>
                    {" "}
                    · Tracked by <strong>{author}</strong>
                  </>
                )}
              </small>
              <div className={"ho-text ho-" + kind}>
                {spans.map(({ value, added, removed, author }, j) =>
                  added ? (
                    <ins key={j} title={author}>
                      {value}
                    </ins>
                  ) : removed ? (
                    <del key={j} title={author}>
                      {value}
                    </del>
                  ) : (
                    value
                  ),
                )}
              </div>
              {notes.has(id) && <small>Comments on the full paragraph</small>}
              {notes.get(id)?.map((thread) => (
                <Thread key={thread.para} thread={thread} />
              ))}
            </div>
          );
        })}
      </div>
    </>
  );
}

function download(bytes, filename) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([bytes], {
      type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    }),
  );
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 30000);
}

const noteCount = (threads) => threads.reduce((n, c) => n + 1 + (c.replies?.length || 0), 0);

function ReviewCopy() {
  const { doc: current, close, toast, send } = useDesk();
  // Pin selections to the reviewed version so new replies require approval.
  const [doc] = useState(current);
  const stale = current.id !== doc.id || current.revision !== doc.revision;
  const [recipient, setRecipient] = useState("Counterparty");
  const [mode, setMode] = useState("redline");
  const [includeProposals, setProposals] = useState(false);
  const [includeComments, setComments] = useState(false);
  const [commentIds, select] = useState([]);
  const [save, setSave] = useState(false);
  const [name, setName] = useState(`Round ${(doc.rounds?.length ?? 0) + 1}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [prepared, setPrepared] = useState(null);
  const [coverEmail, setCoverEmail] = useState(null);
  const [coverBusy, setCoverBusy] = useState(false);
  const internal = recipient === "Internal";
  const redline = mode === "redline";
  const options = useMemo(
    () => ({
      recipient: recipient.toLowerCase(),
      includeProposals,
      includeComments,
      commentIds,
      mode,
    }),
    [recipient, includeProposals, includeComments, commentIds, mode],
  );
  const result = prepared?.options === options ? prepared : null;
  useEffect(() => {
    let active = true;
    setError("");
    prepareHandoff(doc, mode, options).then(
      (file) => {
        if (active) setPrepared({ ...file, options });
      },
      (e) => {
        if (active) setError(e.message);
      },
    );
    return () => {
      active = false;
    };
  }, [doc, mode, options]);

  useEffect(() => {
    if (internal || !redline || !result) {
      setCoverEmail(null);
      return;
    }
    let active = true;
    setCoverBusy(true);
    const payload = {
      roundName: save ? name : "",
      tone: "collaborative",
    };
    response(`/api/cover-email?id=${encodeURIComponent(doc.id)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    })
      .then(
        (draft) => {
          if (active) setCoverEmail(draft);
        },
        async () => {
          const draft = await composeCoverEmail(doc, payload);
          if (active) setCoverEmail(draft);
        },
      )
      .finally(() => {
        if (active) setCoverBusy(false);
      });
    return () => {
      active = false;
    };
  }, [doc, internal, redline, result, save, name]);

  const comments = doc.comments ?? [];
  const eligible = comments.filter((c) => c.audience === "external");
  const tracked = doc.changes.filter((c) => c.status === "tracked");
  const proposals = doc.changes.filter((c) => c.status === "proposed");
  const escalations = [...tracked, ...proposals].filter((c) => c.escalated).length;
  const included = internal && redline && includeProposals;
  const record = !internal && save;
  const blocked = stale || busy || !result || (record && !name.trim());
  async function release() {
    if (blocked) return;
    setBusy(true);
    setError("");
    try {
      if (record) await send({ type: "round", name: name.trim(), mode, expectedRevision: doc.revision });
      download(result.bytes, result.preflight?.suggestedFileName || `${doc.title.replace(/\.docx$/i, "")}.docx`);
      close();
      toast(record ? "Sent round saved · Download started" : "Download started");
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }
  function clearOptions() {
    setProposals(false);
    setComments(false);
    select([]);
    setSave(false);
  }
  return (
    <div className="form handoff">
      <fieldset className="ho-grid" disabled={busy || stale}>
        <div className="ho-controls">
          <div>
            <b>Recipient</b>
            <Choice
              value={recipient}
              options={["Counterparty", "Internal"]}
              onChange={(value) => {
                if (recipient !== value) {
                  clearOptions();
                  setRecipient(value);
                }
              }}
            />
          </div>
          <label>
            Word document
            <select
              value={mode}
              onChange={(e) => {
                clearOptions();
                setMode(e.target.value);
              }}
            >
              {Object.entries(formats).map(([key, [label]]) => (
                <option value={key} key={key}>
                  {label}
                </option>
              ))}
            </select>
            <small>{formats[mode][1]}</small>
          </label>
          {result?.preflight && (
            <div className="preflightProof" aria-label="Send the redline pre-flight">
              <b>{!internal && redline ? "Send the redline" : "Pre-flight safety proof"}</b>
              <p>{result.preflight.proofLine}</p>
              <p>
                File: <code>{wrapFileName(result.preflight.suggestedFileName)}</code>
              </p>
              {!internal && result.preflight.internalCommentsStrippedCount > 0 && (
                <small>
                  {result.preflight.internalCommentsStrippedCount === 1
                    ? "1 internal comment stays out of this copy."
                    : `${result.preflight.internalCommentsStrippedCount} internal comments stay out of this copy.`}
                </small>
              )}
              {result.preflight.hygieneIssuesCount > 0 && (
                <small>{result.preflight.hygieneIssuesCount} hygiene check(s) remain on the draft.</small>
              )}
            </div>
          )}
          {!internal && redline && (
            <div className="coverEmailBox" aria-label="Diplomatic cover email">
              <div className="line">
                <b>Cover email draft</b>
                {coverEmail && (
                  <button
                    type="button"
                    className="blueText"
                    onClick={() => {
                      navigator.clipboard?.writeText(coverEmailClipboard(coverEmail));
                      toast("Cover email copied");
                    }}
                  >
                    Copy
                  </button>
                )}
              </div>
              {coverBusy && !coverEmail && <small>Drafting a usable cover email…</small>}
              {coverEmail && (
                <>
                  <small>To: {coverEmail.to}</small>
                  {coverEmail.cc ? (
                    <small>Cc: {coverEmail.cc}</small>
                  ) : (
                    <small>No business requester is recorded on this matter, so no Cc is added.</small>
                  )}
                  <small>Subject: {coverEmail.subject}</small>
                  <pre>{coverEmail.body}</pre>
                  <small>
                    Draft only. Quill does not send email. Review the wording before you share it.
                    {coverEmail.usedAi ? " AI polished this draft and it was checked for internal leaks." : ""}
                  </small>
                </>
              )}
            </div>
          )}
          {redline &&
            (internal ? (
              <div className="ho-private">
                <b>For internal review only</b>
                <small className="ho-privilege">{PRIVILEGE_HEADER}</small>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={includeProposals}
                    onChange={(e) => setProposals(e.target.checked)}
                  />
                  Include proposals as redlines
                </label>
                <label className="row">
                  <input
                    type="checkbox"
                    checked={includeComments}
                    onChange={(e) => setComments(e.target.checked)}
                  />
                  Include internal and external threads
                </label>
                <small>Includes resolved threads and replies. Native Word comments stay in Word.</small>
              </div>
            ) : (
              <div>
                <b>External comments · {commentIds.length} selected</b>
                {!eligible.length && <small>No external comments available.</small>}
                {!!eligible.length && (
                  <div className="ho-picker">
                    {eligible.map((thread) => (
                      <label className="row" key={thread.id}>
                        <input
                          type="checkbox"
                          checked={commentIds.includes(thread.id)}
                          onChange={(e) =>
                            select(
                              e.target.checked
                                ? [...commentIds, thread.id]
                                : commentIds.filter((id) => id !== thread.id),
                            )
                          }
                        />
                        <Thread
                          thread={{
                            ...thread,
                            replies: (thread.replies ?? []).filter((r) => r.audience === "external"),
                          }}
                        />
                      </label>
                    ))}
                  </div>
                )}
              </div>
            ))}
          <div className="ho-report">
            <b>Outstanding decisions</b>
            <p>
              {tracked.length} tracked · {proposals.length} proposed ·{" "}
              {comments.filter((c) => !c.resolved).length} open threads
            </p>
            {!!escalations && <strong>{escalations} awaiting owner approval</strong>}
            <b>Left out of this copy</b>
            {result && (
              <p>
                {included ? 0 : proposals.length} proposals ·{" "}
                {noteCount(comments) - noteCount(result.threads)} comments and replies
                {mode === "original" && ` · ${tracked.length} tracked edits`}
              </p>
            )}
            <small>
              {!internal && "Internal notes, private replies and "}Word-only threads stay out. Layout is
              rebuilt from paragraph text.
            </small>
          </div>
        </div>
        <div className="ho-preview">
          <div className="line">
            <b>{recipient} preview</b>
            <small role="status">
              {result ? (
                <>
                  <ShieldCheck size={15} /> DOCX inspected
                </>
              ) : error ? (
                "Blocked"
              ) : (
                "Inspecting…"
              )}
            </small>
          </div>
          {result && <Preview result={result} title={doc.title} />}
        </div>
      </fieldset>
      {(error || stale) && (
        <div role="alert" className="ho-private">
          {error || "This review changed. Reopen Send the redline to inspect the latest version."}
        </div>
      )}
      <div className="line ho-release">
        {internal ? (
          <>
            <b>Internal copy · Do not forward</b>
            <small className="ho-privilege">{PRIVILEGE_HEADER}</small>
          </>
        ) : (
          <div className="row">
            <label className="row">
              <input
                type="checkbox"
                checked={save}
                disabled={busy}
                onChange={(e) => setSave(e.target.checked)}
              />
              Save as sent round
            </label>
            {save && (
              <input
                value={name}
                aria-label="Round name"
                maxLength={120}
                disabled={busy}
                onChange={(e) => setName(e.target.value)}
              />
            )}
          </div>
        )}
        <button className="primary" disabled={blocked} onClick={release}>
          <Download />
          {busy ? "Preparing…" : "Download DOCX"}
        </button>
      </div>
    </div>
  );
}

export default function Handoff() {
  const { doc, role } = useDesk();
  const warnings = exportWarnings(doc);
  return (
    <Modal title="Send the redline" wide>
      {!["owner", "reviewer"].includes(role) ? (
        "Only reviewers and owners can export."
      ) : warnings.length ? (
        <div className="form">
          <strong className="row">
            <FileWarning size={18} />
            Continue in the original Word document
          </strong>
          <p>Export is blocked. A rebuilt copy could lose content or combine separate decisions.</p>
          <ul>
            {warnings.map((warning, i) => (
              <li key={i}>{warning}</li>
            ))}
          </ul>
          <p>Resolve these items in Microsoft Word. Import a simplified copy if you want to continue here.</p>
        </div>
      ) : (
        <ReviewCopy />
      )}
    </Modal>
  );
}
