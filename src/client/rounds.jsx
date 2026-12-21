import { useMemo, useRef, useState, useLayoutEffect } from "react";
import { ArrowUpRight, Check, FileOutput, Flag, Pencil, Plus, ScanText, Upload } from "lucide-react";
import { focusedDiff, readDocx } from "../domain/docx.js";
import { issueListText } from "../domain/redlines.js";
import {
  analyzeReturnedWord,
  isHiddenReturnIssue,
  isResolvedReturnIssue,
  REVIEW_SCOPE_LABELS,
  scopeSettings,
  wordRoundTripVersions,
} from "../domain/rounds.js";
import { Modal, useDesk, shortTime, word } from "./ui.jsx";
import { NegotiationTimeline } from "./timeline.jsx";
import "./rounds.css";

const modes = { redline: "Redline", clean: "Clean", original: "Original" };
const outcomes = { accept: "Accepted", counter: "Countered", escalate: "Escalated" };
const status = (issue) => issue.decisions.at(-1)?.decision;
const preferred = (p) => p?.pending?.after ?? p?.text ?? "";
const compactName = (name) => name;

// Simulate both silent edits and one explicit revision on a copy of the
// actual sent text. No new document or downloads required.
function demoReturn(sent) {
  const clauses = sent.filter((p) => p.text.trim()).map(({ id, kind, text }) => ({ id, kind, text }));
  const body = clauses.filter((p) => p.kind === "p");
  const definition = body.find((p) => /“[^”]+”/.test(p.text));
  if (definition) definition.text = definition.text.replace(/“[^”]+”/, "“Service Schedule”");
  const amount = /(?:USD\s*|\$)\d+(?:[,.]\d+)*/;
  const fee = body.find((p) => amount.test(p.text));
  const payment = fee || body.find((p) => /invoices?|payment/i.test(p.text)) || body[0];
  if (fee) fee.text = fee.text.replace(amount, "USD 8,900");
  else if (payment) payment.text += " A monthly fee of USD 5,760 applies.";
  const notice = body.find((p) => p !== payment && /\d+\)? days/.test(p.text));
  if (notice) notice.text = notice.text.replace(/(?:\w+ \()?\d+\)? days/, "120 days");
  const other = body.filter((p) => ![definition, payment, notice].includes(p));
  const edited = other.shift() || payment || clauses[0];
  if (other.length > 1) clauses.splice(clauses.indexOf(other.at(-2)), 1);
  if (other.length > 3) {
    const [moved] = clauses.splice(clauses.indexOf(other.shift()), 1);
    clauses.push(moved);
  }
  const changes = edited
    ? [
        {
          clauseId: edited.id,
          status: "tracked",
          author: "Demo counterparty",
          before: edited.text,
          after: edited.text + " Written consent is required.",
        },
      ]
    : [];
  return { clauses, changes };
}

function SentForm({ busy, submit, cancel }) {
  const { doc, show } = useDesk();
  const [name, setName] = useState(`Round ${(doc.rounds?.length ?? 0) + 1}`);
  const [mode, setMode] = useState("redline");
  return (
    <form
      className="form"
      onSubmit={(e) => {
        e.preventDefault();
        submit({ type: "round", name, mode });
      }}
    >
      <div>
        <b>Save the version you sent</b>
        <p>
          Compare a returned Word file with this snapshot, even after your draft changes. The counterparty
          stays in Microsoft Word. Marking a round as sent does not email or download a file.
        </p>
      </div>
      <div className="roundFields">
        <label>
          Round name
          <input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Sent format
          <select value={mode} onChange={(e) => setMode(e.target.value)}>
            {Object.entries(modes).map(([v, label]) => (
              <option key={v} value={v}>
                {label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="info">
        v{doc.revision} · {mode === "original" ? "Base text without tracked edits" : "Includes tracked edits"}{" "}
        · Excludes suggestions. You can try a demo return after saving.
      </div>
      <div className="line">
        <button type="button" className="blueText" onClick={() => show({ type: "export" })}>
          <FileOutput /> Export DOCX
        </button>
        <div className="row">
          {cancel && (
            <button type="button" onClick={cancel}>
              Cancel
            </button>
          )}
          <button className="primary" disabled={busy || !name.trim()}>
            <Check />
            Mark as sent
          </button>
        </div>
      </div>
    </form>
  );
}

// Show a gap between neighboring paragraphs when one side is absent.
function locationOf(issue, result, isSent) {
  const index = isSent ? issue.source : issue.target;
  if (index >= 0) return index;
  const next = isSent
    ? result.rows.slice(issue.target + 1).find((r) => r.source != null)?.source
    : result.rows.findIndex((r) => r.source > issue.source);
  return next >= 0 ? next : Infinity;
}

function Passage({ rows, index, gap, label }) {
  const at = Math.min(index, rows.length);
  const start = Math.max(0, at - 2);
  const end = Math.min(rows.length, at + 3);
  return (
    <section className="roundPassage">
      <b>{label}</b>
      {Array.from({ length: end - start + Number(gap) }, (_, n) => {
        const i = start + n;
        if (gap && i === at)
          return (
            <div className="info" key="gap">
              No corresponding paragraph
            </div>
          );
        const j = gap && i > at ? i - 1 : i;
        const p = rows[j];
        return (
          <div key={j} className={!gap && j === at ? "roundHere" : ""}>
            <small>¶ {j + 1}</small> {p.text || "Deleted"}
            {p.notes?.map((note, k) => (
              <small key={k}>
                {note.author}: {note.text}
              </small>
            ))}
          </div>
        );
      })}
    </section>
  );
}

function Evidence({ issue, result, round }) {
  const [context, setContext] = useState(null);
  const sent = round.sent[issue.source],
    row = result.rows[issue.target];
  const diff = useMemo(() => focusedDiff(sent?.text || "", row?.text || ""), [sent?.text, row?.text]);
  const show = (side, index) =>
    setContext(context?.side === side && context.index === index ? null : { side, index });
  return (
    <>
      <div className="roundPair">
        {["Before", "Returned"].map((side) => {
          const first = side === "Before";
          const i = first ? issue.source : issue.target;
          const p = first ? sent : row;
          return (
            <div key={side}>
              <button
                className="blueText"
                aria-expanded={context?.side === side}
                onClick={() => show(side, i)}
              >
                {side} · {i < 0 ? "gap" : `¶ ${i + 1}`} <ArrowUpRight />
              </button>
              <div className="roundText">
                {!p?.text
                  ? first
                    ? "Not in sent copy"
                    : "Deleted"
                  : diff.map(({ removed, added, value }, k) => {
                      if (removed) return first && <del key={k}>{value}</del>;
                      if (added) return !first && <ins key={k}>{value}</ins>;
                      return value;
                    })}
              </div>
            </div>
          );
        })}
      </div>
      {issue.related.length > 0 && (
        <div className="roundAlert">
          Old term still used:{" "}
          {issue.related.map((j) => (
            <button key={j} className="blueText" onClick={() => show("Returned", j)}>
              Returned ¶ {j + 1} <ArrowUpRight />
            </button>
          ))}
          <div>{result.rows[issue.related[0]].text}</div>
        </div>
      )}
      {context && (
        <Passage
          key={`${context.side}${context.index}`}
          label={context.side === "Before" ? round.name : result.name}
          rows={context.side === "Before" ? round.sent : result.rows}
          gap={context.index < 0}
          index={context.index < 0 ? locationOf(issue, result, context.side === "Before") : context.index}
        />
      )}
      {row?.tracked && (
        <small>
          Word revision · {row.tracked.author}
          {issue.tracking === "Mixed" &&
            ` · Untracked differences also possible. Word base: ${row.tracked.before || "Empty"}`}
        </small>
      )}
      {row?.notes?.map((note, k) => (
        <small key={k}>
          Return note · {note.author}: {note.text}
        </small>
      ))}
      <div className="roundPreferred">
        <b>Preferred · {sent?.pending ? sent.pending.title : "Hold sent position"}</b>
        <div className="roundText">{preferred(sent) || "Omit this paragraph"}</div>
        {[sent?.pending, sent?.prior].map(
          (c, i) =>
            c && (
              <small key={i}>
                {c.status} · {c.appliedBy || c.author} — {c.reason}
              </small>
            ),
        )}
      </div>
    </>
  );
}

function recommendationOf(doc, issue) {
  return doc.redlineReview?.items?.find((item) => item.issueId === issue.id || item.id === issue.id);
}

function Inspector({ round, result, issue, canEdit, busy, submit }) {
  const { doc, close, focus, role, setTab } = useDesk();
  const sent = round.sent[issue.source],
    row = result.rows[issue.target];
  const [mode, setMode] = useState("");
  const editor = useRef(null);
  useLayoutEffect(() => {
    if (mode) editor.current?.scrollIntoView({ block: "nearest" });
  }, [mode]);
  const [after, edit] = useState(preferred(sent));
  const [owner, assign] = useState(doc.owner || "");
  const [reason, explain] = useState("");
  const decision = status(issue);
  const id = issue.decisions.at(-1)?.clauseId || sent?.id;
  const anchored = id && doc.clauses.some((p) => p.id === id);
  useLayoutEffect(() => {
    // Align the outline and manuscript without moving keyboard focus out of
    // the dialog, changing the review tab or navigating a connected Word doc.
    if (!word && anchored) focus(id, { panel: false });
  }, [doc.id, id, anchored]);
  const prior = useMemo(() => {
    const past = [];
    if (!id) return past;
    for (const r of doc.rounds) {
      for (const ret of r.returns) {
        if (ret === result) return past;
        for (const i of ret.issues) {
          if ((r.sent[i.source]?.id || i.decisions.at(-1)?.clauseId) === id)
            for (const d of i.decisions) past.push({ ...d, round: r.name });
        }
      }
    }
    return past;
  }, [doc.rounds, result, id]);
  const save = async (decision) => {
    if (
      await submit({
        type: "returnDecision",
        roundId: round.id,
        returnId: result.id,
        issueId: issue.id,
        decision,
        owner,
        reason,
        after,
      })
    ) {
      setMode("");
      explain("");
    }
  };
  return (
    <div className="roundInspector">
      <div className="line">
        <b>{issue.tags.join(" · ")}</b>
        {anchored && (
          <button
            className="blueText"
            onClick={() => {
              close();
              if (decision === "counter") setTab?.("Changes");
              if (issue.decisions.at(-1)?.commentId) setTab?.("Comments");
              focus(id, { issueId: issue.decisions.at(-1)?.changeId });
            }}
          >
            Current draft <ArrowUpRight />
          </button>
        )}
      </div>
      {issue.details.length > 0 && (
        <div className="roundDelta">
          {issue.details.map((detail) => (
            <b key={detail}>{detail}</b>
          ))}
        </div>
      )}
      {isResolvedReturnIssue(issue) && (
        <small>{outcomes[decision]} · This decision is recorded. See Current draft for the result.</small>
      )}
      {!isResolvedReturnIssue(issue) && recommendationOf(doc, issue) && (
        <div className="info">
          <b>
            {recommendationOf(doc, issue).recommendation
              ? `Recommend ${recommendationOf(doc, issue).recommendation}`
              : "No automatic action"}
          </b>
          <div>{recommendationOf(doc, issue).reason}</div>
          {recommendationOf(doc, issue).reviseAfter && (
            <div className="roundText">{recommendationOf(doc, issue).reviseAfter}</div>
          )}
          <small>Recommendation only. Accept, Counter, or Escalate still needs a reviewer.</small>
        </div>
      )}
      <Evidence {...{ round, result, issue }} />
      {[...prior, ...issue.decisions].map((d, i) => (
        <div className="info" key={i}>
          {d.round && `${d.round} · `}
          <b>
            {outcomes[d.decision]}
            {d.owner && ` to ${d.owner}`}
          </b>{" "}
          by {d.author} · {shortTime(d.createdAt)}
          {d.reason && <div>{d.reason}</div>}
          {d.decision === "counter" && <div className="roundText">{d.after || "Delete paragraph"}</div>}
        </div>
      ))}
      {canEdit && (!decision || (decision === "escalate" && role === "owner")) && (
        <div ref={editor} className={`roundDecision ${mode ? "editing" : ""}`}>
          {mode === "counter" && (
            <label>
              Counter wording
              <small>Starts with your preferred position. Keep it or edit it below.</small>
              <textarea
                autoFocus
                rows={3}
                value={after}
                maxLength={100000}
                onChange={(e) => edit(e.target.value)}
              />
              <small>
                Tracks your edit against their wording. Rejecting it later restores their text.
                {row?.moved && " Keeps the sent location."}
              </small>
            </label>
          )}
          {mode === "escalate" && (
            <label>
              Approval owner
              <input autoFocus value={owner} maxLength={120} onChange={(e) => assign(e.target.value)} />
              <small>
                For workspace owner review. Adds an internal comment when anchored. No email is sent.
              </small>
            </label>
          )}
          <input
            aria-label="Decision rationale"
            placeholder="Rationale (optional)"
            value={reason}
            maxLength={5000}
            onChange={(e) => explain(e.target.value)}
          />
          {!mode ? (
            <>
              <small>
                {row?.nativeOnly ? "Review this revision in Word." : "Decisions update the live draft."}
                {sent?.pending && " New wording supersedes the existing revision."}
              </small>
              <div className="row">
                <button disabled={busy || row?.nativeOnly} className="primary" onClick={() => save("accept")}>
                  <Check />
                  Accept
                </button>
                <button
                  disabled={busy || row?.nativeOnly}
                  className="outline"
                  onClick={() => setMode("counter")}
                >
                  <Pencil />
                  Counter
                </button>
                {!decision && (
                  <button disabled={busy} className="outline" onClick={() => setMode("escalate")}>
                    <Flag />
                    Escalate
                  </button>
                )}
              </div>
            </>
          ) : (
            <div className="row">
              <button
                className="primary"
                onClick={() => save(mode)}
                disabled={busy || (mode === "counter" ? after === (row?.text ?? "") : !owner.trim())}
              >
                {mode === "counter" ? "Track counter" : "Request approval"}
              </button>
              <button disabled={busy} onClick={() => setMode("")}>
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function ReviewReturn({ result, round, initialIssue, ...actions }) {
  const { navigate, route, doc } = useDesk();
  const [selected, setSelected] = useState(initialIssue);
  const select = (id) => {
    setSelected(id);
    if (route.panel === "rounds" && result === doc.rounds.at(-1)?.returns.at(-1)) {
      navigate("review", { id: doc.id, panel: "rounds", issue: id }, { replace: true, keepDialog: true });
    }
  };
  const issue = result.issues.find((i) => i.id === selected) || result.issues[0];
  const { issues } = result;
  if (selected && issue?.id !== selected)
    return (
      <div className="roundAlert" role="status">
        This change is not in the current return. A newer draft may have replaced it.
        <button type="button" onClick={() => select(null)}>
          View current changes
        </button>
      </div>
    );
  if (!issue)
    return <div className="info">No paragraph text differences found. Formatting isn’t compared.</div>;
  const open = issues.filter((item) => !isResolvedReturnIssue(item));
  const hidden = open.filter(isHiddenReturnIssue).length;
  return (
    <>
      <div className="line roundCounts">
        <b>
          {hidden} unresolved hidden · {open.length - hidden} unresolved tracked
        </b>
        <small>
          {issues.length} total · {issues.filter((i) => status(i) === "accept").length} accepted ·{" "}
          {issues.filter((i) => status(i) === "counter").length} countered
          {open.some((i) => status(i) === "escalate") && " · Escalations remain open"}
        </small>
      </div>
      <div className="roundReview">
        <select
          className="roundPicker"
          aria-label="Returned issue"
          value={issue.id}
          onChange={(event) => select(event.target.value)}
        >
          {issues.map((i, index) => (
            <option key={i.id} value={i.id}>
              {index + 1} of {issues.length} · {i.source < 0 ? "New" : `¶ ${i.source + 1}`} · {i.tracking} ·{" "}
              {outcomes[status(i)] || "Open"}
            </option>
          ))}
        </select>
        <div className="roundList" aria-label="Returned issues">
          {issues.map((i) => (
            <button key={i.id} aria-pressed={issue.id === i.id} onClick={() => select(i.id)}>
              <small>
                {i.source < 0 ? "New" : `¶ ${i.source + 1}`} · {i.tracking}
              </small>
              <b>{i.tags.join(" · ")}</b>
              <small className={status(i) ? "roundDone" : i.priority === "High" ? "roundHigh" : ""}>
                {outcomes[status(i)] || `${i.priority} priority`}
              </small>
            </button>
          ))}
        </div>
        <Inspector key={issue.id} {...{ round, result, issue, ...actions }} />
      </div>
    </>
  );
}

function WordRoundTrip({ doc, round, result, canEdit, busy, reviewSinceVersion }) {
  const versions = wordRoundTripVersions(doc);
  const analysis = result ? analyzeReturnedWord(doc, round, result) : null;
  if (!versions.length) return null;
  const latest = versions.at(-1);
  const phone = typeof matchMedia === "function" && matchMedia("(max-width: 720px)").matches;
  const [open, setOpen] = useState(!result || !phone);
  return (
    <section className="wordRoundTrip" aria-label="Word round-trip versions">
      <details open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          Word round-trip versions
          {latest ? ` · Word v${latest.n}` : ""}
        </summary>
      <p>
        The counterparty stays in Microsoft Word. Upload the DOCX they returned. Quill does not watch an
        email inbox and does not send the file.
      </p>
      <ol className="wordRoundTripList">
        {versions.map((version) => (
          <li key={`${version.kind}-${version.id}`}>
            <b>Word v{version.n}</b>
            <span>
              {version.kind === "sent" ? "Sent" : "Returned"} · {version.name}
              {version.createdAt ? ` · ${shortTime(version.createdAt)}` : " · Time not recorded"}
              {version.demo ? " · Simulated return" : ""}
            </span>
          </li>
        ))}
      </ol>
      {analysis && (
        <div className="wordRoundTripAnalysis">
          <b>
            Analysis for Word v{analysis.wordVersion} · {analysis.returnName}
          </b>
          <p>
            {REVIEW_SCOPE_LABELS.since_version} against {analysis.roundName}: {analysis.changedCount}{" "}
            {analysis.changedCount === 1 ? "clause" : "clauses"} changed.
          </p>
          <p>
            {analysis.hiddenTitle}: {analysis.hiddenCount} hidden{" "}
            {analysis.hiddenCount === 1 ? "redline remains" : "redlines remain"} unresolved.{" "}
            {analysis.trackedCount} tracked Word{" "}
            {analysis.trackedCount === 1 ? "edit remains" : "edits remain"} unresolved.
          </p>
          {analysis.returnedAt && <small>Returned {shortTime(analysis.returnedAt)}</small>}
          {canEdit && (
            <button type="button" className="outline" disabled={busy} onClick={reviewSinceVersion}>
              Review changes since version
            </button>
          )}
        </div>
      )}
      </details>
    </section>
  );
}

function RoundHistory({ round, result }) {
  const prior = round.sent.flatMap((p, i) =>
    [p.pending, p.prior].filter(Boolean).map((c) => ({ c, i, text: p.text })),
  );
  const notes = result?.rows.flatMap((p, i) => (p.notes || []).map((c) => ({ c, i }))) || [];
  if (!prior.length && !notes.length) return null;
  return (
    <details>
      <summary>
        Sent positions & prior decisions · {prior.length}
        {notes.length > 0 && ` · ${notes.length} return notes`}
      </summary>
      {prior.map(({ c, i, text }, k) => (
        <section key={k}>
          <b>
            ¶ {i + 1} · {c.title}
          </b>{" "}
          · {c.status} by {c.appliedBy || c.author}
          <div className="roundText">{text || "Deleted"}</div>
          <p>{c.reason}</p>
        </section>
      ))}
      {notes.map(({ c, i }, k) => (
        <p key={k}>
          Returned ¶ {i + 1} · {c.author} · Internal only — {c.text}
        </p>
      ))}
    </details>
  );
}

export default function Rounds() {
  const { doc, send, role, show, route } = useDesk();
  const input = useRef(null);
  const [busy, lock] = useState(false),
    [error, warn] = useState("");
  const [adding, add] = useState(false),
    [roundId, choose] = useState(""),
    [returnId, pick] = useState("");
  const rounds = doc.rounds || [];
  const round = rounds.find((r) => r.id === roundId) || rounds.at(-1);
  const result = round?.returns.find((r) => r.id === returnId) || round?.returns.at(-1);
  const latest = round === rounds.at(-1);
  const canEdit = role !== "viewer" && latest && result === round?.returns.at(-1);
  const submit = async (action) => {
    lock(true);
    warn("");
    try {
      const next = await send({ ...action, expectedRevision: doc.revision });
      if (action.type !== "returnDecision") {
        choose(next.rounds.at(-1).id);
        pick("");
        add(false);
      }
      return true;
    } catch (e) {
      warn(e.message);
    } finally {
      lock(false);
    }
  };
  const upload = async (e) => {
    const file = e.target.files[0];
    e.target.value = "";
    if (!file) return;
    lock(true);
    try {
      const parsed = await readDocx(await file.arrayBuffer(), file.name);
      await submit({ type: "return", roundId: round.id, name: file.name, doc: parsed });
    } catch (e) {
      warn(e.message);
      lock(false);
    }
  };
  return (
    <Modal title="Review returned changes" wide>
      <div className="rounds form">
        {error && (
          <div role="alert" className="roundAlert">
            {error}
          </div>
        )}
        {adding || !round ? (
          role === "viewer" ? (
            <p>No sent rounds yet.</p>
          ) : (
            <SentForm busy={busy} submit={submit} cancel={round && (() => add(false))} />
          )
        ) : (
          <>
            {result ? (
              <>
                {result.warnings?.map((w) => (
                  <div className="roundAlert" key={w}>
                    {w}
                  </div>
                ))}
                {!canEdit && (
                  <small>Read only · Decisions are available to editors on the latest return.</small>
                )}
                <ReviewReturn
                  key={result.id}
                  initialIssue={!roundId && !returnId ? route.issue : null}
                  {...{ result, round, canEdit, busy, submit }}
                />
                {canEdit && (
                  <button className="outline" onClick={() => show({ type: "settings" })}>
                    Review settings
                  </button>
                )}
              </>
            ) : (
              <div className="info">
                Upload the Word file the counterparty returned. Quill stores it as the next Word version,
                compares it with the sent text, and checks for edits even when Track Changes was off. Only
                decisions change your draft.
              </div>
            )}
            <WordRoundTrip
              doc={doc}
              round={round}
              result={result}
              canEdit={canEdit}
              busy={busy}
              reviewSinceVersion={async () => {
                lock(true);
                warn("");
                try {
                  await send({
                    type: "run",
                    settings: {
                      ...doc.settings,
                      ...scopeSettings("since_version", doc, {
                        ...doc.settings,
                        baselineRoundId: round.id,
                      }),
                    },
                    expectedRevision: doc.revision,
                  });
                } catch (e) {
                  warn(e.message);
                } finally {
                  lock(false);
                }
              }}
            />
            <details
              className="roundTools"
              key={result?.id || "sent"}
              open={!result || !matchMedia("(max-width: 720px)").matches}
            >
              <summary>
                {round.name}
                {result && ` → ${result.name}`} · Files and tools
              </summary>
              <div className="line">
                <select
                  aria-label="Sent round"
                  value={round.id}
                  onChange={(e) => {
                    choose(e.target.value);
                    pick("");
                    warn("");
                  }}
                >
                  {[...rounds].reverse().map((r, i) => (
                    <option value={r.id} key={r.id}>
                      Sent {rounds.length - i} · {compactName(r.name)}
                    </option>
                  ))}
                </select>
                {result && (
                  <select
                    aria-label="Returned document"
                    value={result.id}
                    onChange={(e) => {
                      pick(e.target.value);
                      warn("");
                    }}
                  >
                    {[...round.returns].reverse().map((r, i) => (
                      <option key={r.id} value={r.id}>
                        Reply {round.returns.length - i} · {compactName(r.name)}
                      </option>
                    ))}
                  </select>
                )}
                {role !== "viewer" && (
                  <>
                    <button className="outline" onClick={() => add(true)}>
                      <Plus />
                      New round
                    </button>
                    <button className="blueText" onClick={() => show({ type: "export" })}>
                      <FileOutput />
                      Export
                    </button>
                  </>
                )}
              </div>
              <small>
                {modes[round.mode]} · v{round.revision} · {round.author} · {shortTime(round.createdAt)}
                {result && ` · Returned ${shortTime(result.createdAt)}`}
              </small>
              {!latest && <small>Archived round</small>}
              {latest && role !== "viewer" && (
                <div className="row">
                  <button disabled={busy} className="primary" onClick={() => input.current.click()}>
                    <Upload />
                    Upload returned Word draft
                  </button>
                  <input ref={input} type="file" hidden accept=".docx" onChange={upload} />
                  <button
                    disabled={busy}
                    className="outline"
                    onClick={() =>
                      submit({
                        type: "return",
                        roundId: round.id,
                        name: "Demo return",
                        demo: true,
                        doc: demoReturn(round.sent),
                      })
                    }
                  >
                    Try demo return
                  </button>
                  {result && (
                    <small>{result.demo && "Simulated return. "}New returns archive earlier reviews.</small>
                  )}
                </div>
              )}
              {result && (
                <div className="row">
                  <button
                    disabled={busy || role === "viewer"}
                    className="outline"
                    onClick={() => submit({ type: "redlines", source: "return" })}
                  >
                    <ScanText />
                    Summarize redlines
                  </button>
                  {doc.redlineReview?.source === "return" && (
                    <>
                      <small>{doc.redlineReview.summary}</small>
                      <button
                        className="blueText"
                        onClick={() => {
                          const blob = new Blob([issueListText(doc.redlineReview)], { type: "text/plain" });
                          const href = URL.createObjectURL(blob);
                          const link = document.createElement("a");
                          link.href = href;
                          link.download = "quill-redline-summary.txt";
                          link.click();
                          URL.revokeObjectURL(href);
                        }}
                      >
                        Export issue list
                      </button>
                    </>
                  )}
                </div>
              )}
            </details>
            <NegotiationTimeline doc={doc} compact />
            <RoundHistory round={round} result={result} />
            <small>
              Paragraph matching is approximate. Verify the source passages before deciding. Formatting and
              layout are not compared.
            </small>
          </>
        )}
      </div>
    </Modal>
  );
}
