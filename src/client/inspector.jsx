import { useEffect, useState } from "react";
import { ArrowUpRight, Check, RefreshCw, ShieldCheck } from "lucide-react";
import { Diff, reference, response, useDesk } from "./ui.jsx";
import { buildPlaybookInspector, INSPECTOR_MODES } from "../domain/inspector.js";
import { positionForRung, starterMsa } from "../domain/playbook.js";
import { PRECEDENT_LABEL } from "../domain/precedent.js";
import { wordingForRung } from "./rung-picker.jsx";

export function InspectorSwitch({ inspector, setInspector, counts }) {
  return (
    <div className="inspectorSwitch" role="tablist" aria-label="Review inspector">
      {INSPECTOR_MODES.map((mode) => (
        <button
          key={mode}
          type="button"
          role="tab"
          aria-selected={inspector === mode}
          className={inspector === mode ? "active" : ""}
          onClick={() => setInspector(mode)}
        >
          {mode}
          {mode === "TASKS" && counts.tasks ? <span>{counts.tasks}</span> : null}
          {mode === "PLAYBOOK" && counts.playbook ? <span>{counts.playbook}</span> : null}
        </button>
      ))}
    </div>
  );
}

function regenerateRule(act, doc, ruleId, clauseId) {
  return act(
    {
      type: "run",
      settings: { ...doc.settings, scope: clauseId || "", selection: null },
      ruleId: ruleId || undefined,
      expectedRevision: doc.revision,
    },
    "Suggestion regenerated",
  );
}

export function PlaybookInspector({ playbook, selected, highlightId }) {
  const { doc, reveal, focus, act, role, setTab, filterBy, setInspector } = useDesk();
  const model = buildPlaybookInspector(doc, playbook || starterMsa(), {
    clauseId: selected,
    changeId: highlightId,
  });
  const [ruleId, setRuleId] = useState(model.rule?.id || "");
  useEffect(() => {
    if (model.rule?.id) setRuleId(model.rule.id);
  }, [model.rule?.id, selected, highlightId]);
  const active = buildPlaybookInspector(doc, playbook || starterMsa(), {
    clauseId: selected,
    changeId: highlightId,
    ruleId: ruleId || model.rule?.id,
  });
  const decide = (change, status) =>
    act(
      { type: "decide", ids: [change.id], status, expectedRevision: doc.revision },
      status === "tracked" ? "Tracked edit" : status === "accepted" ? "Change accepted" : status === "dismissed" ? "Suggestion dismissed" : "Change rejected",
    );

  return (
    <div className="inspectorPane playbookInspector" aria-label="Playbook inspector">
      <section className="inspectorLead">
        <div className="line">
          <h3>{active.playbookName}</h3>
          <small>v{active.playbookVersion}</small>
        </div>
        <p className="inspectorMeta">
          {active.scorecard.rulesChecked
            ? `${active.scorecard.rulesChecked} rules checked · ${active.scorecard.needChanges} need ${
                active.scorecard.needChanges === 1 ? "change" : "changes"
              }`
            : "Run a review to score this playbook."}
        </p>
        <small>{active.historyNote}</small>
      </section>
      <label className="inspectorRulePick">
        Playbook rule
        <select
          aria-label="Playbook rule"
          value={active.rule?.id || ""}
          onChange={(event) => {
            const next = active.scorecard.rules.find((rule) => rule.ruleId === event.target.value);
            setRuleId(event.target.value);
            if (next?.clauseId) focus(next.clauseId);
          }}
        >
          {active.scorecard.rules.map((rule) => (
            <option key={rule.ruleId} value={rule.ruleId}>
              {rule.name} · {rule.pill === "passed" ? "Passed" : rule.pill === "failed" ? "Failed" : "Not run"}
            </option>
          ))}
        </select>
      </label>
      {active.rule && (
        <section className="inspectorRuleCard">
          <div className="line">
            <strong>{active.rule.name}</strong>
            <span className={active.failed ? "pillFailed" : "pillPassed"}>{active.failed ? "Failed" : "Passed"}</span>
          </div>
          {active.failed && (
            <div className="failureReason">
              <b>Failure reason</b>
              <p>{active.failureReason}</p>
              {active.finding?.evidence?.quote && (
                <button
                  className="issueSource"
                  onClick={() => reveal(active.finding)}
                  title="Show exact evidence"
                >
                  Show <ArrowUpRight size={14} />
                </button>
              )}
            </div>
          )}
          {!active.failed && active.finding?.reason && <p className="inspectorMeta">{active.finding.reason}</p>}
          <div className="inspectorLadder" aria-label="Active playbook ladder">
            {active.rungs.map((rung) => {
              const change = active.edits[0];
              const canSelect = role !== "viewer" && change && change.status === "proposed" && !change.escalated && !change.conflict;
              const body = (
                <>
                  <div className="line">
                    <b>{rung.label}</b>
                    {rung.active && <small>{active.change?.rung ? "Selected rung" : "Landing rung"}</small>}
                    <small className="inspectorApprover">{rung.approver}</small>
                  </div>
                  <p>{rung.guidance}</p>
                </>
              );
              if (!canSelect) {
                return (
                  <article key={rung.key} className={"inspectorRung inspectorRung-" + rung.key + (rung.active ? " active" : "")}>
                    {body}
                  </article>
                );
              }
              return (
                <button
                  key={rung.key}
                  type="button"
                  className={"inspectorRung inspectorRung-" + rung.key + (rung.active ? " active" : "")}
                  aria-pressed={rung.active}
                  disabled={rung.active}
                  onClick={() =>
                    act(
                      {
                        type: "propose",
                        id: change.id,
                        clauseId: change.clauseId,
                        after: wordingForRung(change, rung.key),
                        reason: change.reason,
                        position: positionForRung(rung.key),
                        rung: rung.key,
                        expectedRevision: doc.revision,
                      },
                      `${rung.label} selected`,
                    )
                  }
                >
                  {body}
                </button>
              );
            })}
          </div>
          <div className="proposedChangesHead">
            <b>{active.editLabel}</b>
          </div>
          {active.edits.length === 0 ? (
            <div className="checkOk">
              <ShieldCheck size={16} />
              <span>No open proposed changes for this rule.</span>
            </div>
          ) : (
            active.edits.map((change) => (
              <article className="inspectorEdit" key={change.id}>
                <div className="line">
                  <span className={"badge " + change.priority}>{change.priority}</span>
                  <button className="issueSource" onClick={() => reveal(change)} title="Show exact evidence">
                    {reference(doc, change.clauseId)} · Show <ArrowUpRight size={14} />
                  </button>
                </div>
                <strong>{change.title}</strong>
                <div className="excerpt">
                  <Diff before={change.before} after={change.after} brief />
                </div>
                {role !== "viewer" && (
                  <div className="row inspectorEditActions">
                    <button
                      className="primary"
                      onClick={() => decide(change, change.status === "proposed" ? "tracked" : "accepted")}
                    >
                      <Check size={14} />
                      {change.status === "proposed" ? "Track edit" : "Accept"}
                    </button>
                    <button
                      className="outline"
                      onClick={() => decide(change, change.status === "proposed" ? "dismissed" : "rejected")}
                    >
                      {change.status === "proposed" ? "Dismiss" : "Reject"}
                    </button>
                    {change.ruleId && (
                      <button
                        className="outline"
                        onClick={async () => {
                          const next = await regenerateRule(act, doc, change.ruleId, change.clauseId);
                          if (next) {
                            setInspector("TASKS");
                            setTab("Suggestions");
                            filterBy("All priorities");
                            focus(change.clauseId);
                          }
                        }}
                      >
                        <RefreshCw size={14} />
                        Regenerate
                      </button>
                    )}
                  </div>
                )}
              </article>
            ))
          )}
        </section>
      )}
    </div>
  );
}

export function PrecedentInspector({ clauseId, text }) {
  const { doc, role, act, reveal } = useDesk();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    setError("");
    setData(null);
    if (!clauseId) return undefined;
    response("/api/precedent?id=" + encodeURIComponent(doc.id) + "&clauseId=" + encodeURIComponent(clauseId))
      .then((found) => live && setData(found))
      .catch((err) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [doc.id, doc.revision, clauseId]);

  return (
    <div className="inspectorPane precedentInspector" aria-label="Precedent inspector">
      <section className="inspectorLead">
        <h3>{PRECEDENT_LABEL}</h3>
        <p className="inspectorMeta">
          Verified accepted language from prior workspace deals. Results stay labeled workspace precedent.
        </p>
      </section>
      {error && <small role="alert">{error}</small>}
      {!error && !data && <small>Looking up workspace precedent…</small>}
      {data && !data.results?.length && (
        <div className="checkOk">
          <ShieldCheck size={16} />
          <span>No workspace precedent in this data folder yet.</span>
        </div>
      )}
      {(data?.results || []).map((item) => (
        <article className="inspectorEdit" key={`${item.matterId}-${item.clauseId}-${item.start}`}>
          <div className="line">
            <small>
              {item.sourceLabel || "Verified accepted language"} · {item.matter}
            </small>
            <button className="issueSource" onClick={() => reveal({ clauseId })}>
              Show <ArrowUpRight size={14} />
            </button>
          </div>
          <blockquote className="guideQuote">
            {item.start > 0 ? "…" : ""}
            {item.quote}
            {item.text && item.end < item.text.length ? "…" : ""}
          </blockquote>
          {role !== "viewer" && item.text && item.text !== text && (
            <button
              className="outline"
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
        </article>
      ))}
    </div>
  );
}
