import { useState } from "react";
import { RefreshCw, BookOpen, ArrowRight } from "lucide-react";
import { useDesk, Modal, Diff, shortTime, response } from "./ui.jsx";
import { PRECEDENT_LABEL } from "../domain/precedent.js";
import { ScopeDisclosure } from "./first-pass.jsx";
import MemoryCitations, { citationsForChange } from "./memory-citations.jsx";

function Precedent({ clauseId, text }) {
  const { doc, role, act } = useDesk();
  const [open, setOpen] = useState(false);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const lookup = async () => {
    setError("");
    try {
      setData(
        await response(
          "/api/precedent?id=" +
            encodeURIComponent(doc.id) +
            "&clauseId=" +
            encodeURIComponent(clauseId),
        ),
      );
      setOpen(true);
    } catch (err) {
      setError(err.message);
    }
  };
  return (
    <div className="precedentPanel">
      <button className="outline" onClick={lookup}>
        {PRECEDENT_LABEL}
      </button>
      {error && <small role="alert">{error}</small>}
      {open && data && (
        <div className="guideInset guideStack">
          <b>{data.label || PRECEDENT_LABEL}</b>
          <small>Verified accepted language from other matters in this workspace folder only.</small>
          {!data.results?.length && <small>No workspace precedent in this data folder yet.</small>}
          {(data.results || []).map((item) => (
            <section key={`${item.matterId}-${item.clauseId}-${item.start}`}>
              <small>
                {item.matter} · {item.clauseId}
              </small>
              <blockquote className="guideQuote">
                {item.start > 0 ? "…" : ""}
                {item.quote}
                {item.text && item.end < item.text.length ? "…" : ""}
              </blockquote>
              {role !== "viewer" && item.text && item.text !== text && (
                <button
                  className="blueText"
                  onClick={() =>
                    act(
                      {
                        type: "propose",
                        clauseId,
                        after: item.text,
                        reason: `${PRECEDENT_LABEL} from ${item.matter}`,
                        expectedRevision: doc.revision,
                      },
                      "Precedent proposed",
                    )
                  }
                >
                  Propose this wording
                </button>
              )}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}

function Finding({ r }) {
  const { doc, reveal, act, role, focus, setTab, filterBy } = useDesk();
  const p = doc.clauses.find((p) => p.id === r.clauseId);
  const stale = r.outcome === "Stale" || (r.clauseId && r.before !== undefined && r.before !== p?.text);
  const rerun = async () => {
    const next = await act(
      {
        type: "run",
        settings: { ...doc.settings, scope: r.clauseId || "", selection: null },
        ruleId: r.ruleId,
        expectedRevision: doc.revision,
      },
      "Rule checked",
    );
    if (!next) return;
    const item = next.rules.find((v) => v.ruleId === r.ruleId && (!r.clauseId || v.clauseId === r.clauseId));
    if (item?.clauseId) {
      setTab("Suggestions");
      filterBy("All priorities");
      focus(item.clauseId);
    }
  };
  return (
    <div className="finding">
      <small>
        {r.policy || "Review"} · Source v{r.revision || 1}
      </small>
      {r.rule && <b>{r.rule}</b>}
      {r.reason && <p>{r.reason}</p>}
      {r.evidence?.quote && <div className="quote">{r.evidence.quote}</div>}
      {r.attachment?.quote && (
        <div className="quote">
          Cited attachment · {r.attachment.name}: {r.attachment.quote}
        </div>
      )}
      {r.clauseId && <Precedent clauseId={r.clauseId} text={r.before} />}
      {stale && (
        <div className="info">Source changed. Check the current wording before using this finding.</div>
      )}
      <div className="row">
        {p && (
          <button disabled={stale} className="blueText" onClick={() => reveal(r)}>
            Show source <ArrowRight />
          </button>
        )}
        {role !== "viewer" && r.ruleId && (
          <button className="outline" onClick={rerun}>
            <RefreshCw /> {r.source === "ai" || String(r.ruleId).startsWith("ai:") ? "Rerun finding" : "Rerun rule"}
          </button>
        )}
        {role !== "viewer" && ["Missing", "No supported match"].includes(r.outcome) && r.ruleId && (
          <button
            className="primary"
            onClick={async () => {
              const next = await act(
                { type: "insertMissing", ruleId: r.ruleId, expectedRevision: doc.revision },
                "Insertion proposed",
              );
              if (!next) return;
              const inserted = next.changes.find(
                (change) => change.ruleId === r.ruleId && change.status === "proposed" && change.before === "",
              );
              setTab("Suggestions");
              filterBy("All priorities");
              if (inserted) focus(inserted.clauseId, { issueId: inserted.id });
            }}
          >
            Propose insertion
          </button>
        )}
      </div>
    </div>
  );
}
export function Rules() {
  const { doc, show, reveal } = useDesk();
  const [filter, set] = useState("All");
  const outcomes = [...new Set(doc.rules.map((r) => r.outcome))];
  return (
    <Modal title="Rule coverage">
      <div className="form rulesBody">
        <div className="line">
          <select aria-label="Rule outcome" value={filter} onChange={(e) => set(e.target.value)}>
            <option>All</option>
            {outcomes.map((v) => (
              <option key={v}>{v}</option>
            ))}
          </select>
          <button className="outline" onClick={() => show({ type: "settings" })}>
            <BookOpen /> Configure
          </button>
        </div>
        <p>
          {doc.rules.length} results · A missing match does not prove a term is absent. Verify unresolved
          issues manually.
        </p>
        <ScopeDisclosure doc={doc} reveal={reveal} />
        {doc.rules
          .filter((r) => filter === "All" || filter === r.outcome)
          .map((r, i) => (
            <details key={i}>
              <summary>
                {r.title}
                <span className={"badge " + r.outcome}>{r.outcome}</span>
              </summary>
              <Finding r={r} />
            </details>
          ))}
      </div>
    </Modal>
  );
}
export function Issue() {
  const { doc, modal, act, role, focus } = useDesk();
  const c = doc.changes.find((c) => c.id === modal.id);
  const [reason, set] = useState(c?.escalation || "");
  if (!c) return <Modal title="Issue updated">Return to the issue list to see the latest wording.</Modal>;
  const choose = async (position) => {
    const after = position === "Fallback" ? c.fallback : c.preferredAfter || c.after;
    if (!after || after === c.after) return;
    const d = await act(
      {
        type: "propose",
        id: c.id,
        clauseId: c.clauseId,
        after,
        reason: c.reason,
        position,
        expectedRevision: doc.revision,
      },
      position === "Fallback" ? "Fallback proposed" : "Preferred proposed",
    );
    if (d) focus(c.clauseId);
  };
  return (
    <Modal title={c.title}>
      <div className="form issueDetail">
        <Finding r={c} />
        <div>
          <b>{c.position || "Tracked"} wording</b>
          <div className="quote">
            <Diff before={c.before} after={c.after} />
          </div>
        </div>
        {c.conflict && (
          <div className="info">
            <b>
              Competing proposals · {c.author} and {c.conflict.author}
            </b>
            <p>Neither is tracked. An owner can choose one. The other stays in history.</p>
            {[c, c.conflict].map((option, i) => (
              <div key={i}>
                <div className="quote">
                  <Diff before={c.before} after={option.after} />
                </div>
                {role === "owner" ? (
                  <button
                    className="outline"
                    onClick={() =>
                      act(
                        {
                          type: "propose",
                          resolveConflict: true,
                          id: c.id,
                          clauseId: c.clauseId,
                          after: option.after,
                          expectedRevision: doc.revision,
                        },
                        "Proposal selected",
                      )
                    }
                  >
                    Keep {option.author}’s wording
                  </button>
                ) : (
                  <b>{option.author}</b>
                )}
              </div>
            ))}
          </div>
        )}
        {!c.conflict && c.fallback && c.fallback !== c.before && (
          <div>
            <b>Preferred / fallback</b>
            <div className="quote">
              <Diff before={c.before} after={c.fallback} brief />
            </div>
            {role !== "viewer" && c.status === "proposed" && !c.escalated && (
              <div className="row">
                <button
                  className={c.position === "Fallback" ? "outline" : "primary"}
                  onClick={() => choose("Preferred")}
                >
                  Preferred
                </button>
                <button
                  className={c.position === "Fallback" ? "primary" : "outline"}
                  onClick={() => choose("Fallback")}
                >
                  Fallback
                </button>
              </div>
            )}
          </div>
        )}
        {["tracked", "proposed"].includes(c.status) &&
          !c.nativeOnly &&
          !c.conflict &&
          (c.escalated ? (
            <div className="info">
              <b>{c.requestedBy} requested approval</b>
              <p>{c.escalationNote}</p>
              <MemoryCitations items={citationsForChange(doc, c)} title="Escalation brief · workspace memory" />
              {role === "owner" && (
                <button
                  className="primary"
                  onClick={() =>
                    act({ type: "approve", id: c.id, expectedRevision: doc.revision }, "Position approved")
                  }
                >
                  Approve position
                </button>
              )}
            </div>
          ) : (
            role !== "viewer" && (
              <>
                <label>
                  Escalation guidance
                  <textarea
                    maxLength={1000}
                    rows={2}
                    value={reason}
                    onChange={(e) => set(e.target.value)}
                    placeholder="Why is owner approval needed?"
                  />
                </label>
                <button
                  className="outline"
                  onClick={() =>
                    act(
                      { type: "escalate", id: c.id, reason, expectedRevision: doc.revision },
                      "Sent to owner for approval",
                    )
                  }
                >
                  Request owner approval
                </button>
              </>
            )
          ))}
        <div>
          <h3>Decision history</h3>
          {(c.timeline?.length ? c.timeline : [{ event: c.status, author: c.author, at: c.createdAt }]).map(
            (t, i) => (
              <div className="trail" key={i}>
                <b>
                  {t.event} · {t.author}
                </b>
                <small>
                  {shortTime(t.at)} {t.revision && ` · v${t.revision}`}
                </small>
                {t.detail && <p>{t.detail}</p>}
              </div>
            ),
          )}
        </div>
      </div>
    </Modal>
  );
}
export function Rename() {
  const { doc, act } = useDesk();
  const [name, set] = useState(doc.matter);
  return (
    <Modal title="Name this matter">
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          act({ type: "rename", name }, "Matter named");
        }}
      >
        <label>
          Matter name
          <input value={name} maxLength={100} onChange={(e) => set(e.target.value)} required />
        </label>
        <small>This internal label is not added to the contract text.</small>
        <button className="primary" disabled={!name?.trim()}>
          Save name
        </button>
      </form>
    </Modal>
  );
}
