import { useState } from "react";
import { ShieldCheck } from "lucide-react";
import { response } from "./ui.jsx";

function MatterLinks({ matters, openDoc }) {
  if (!matters?.length) return null;
  return (
    <div className="memoryMatterLinks">
      {matters.map((item) => (
        <button
          key={`${item.matterId}-${item.clauseId || item.title}`}
          type="button"
          className="outline"
          onClick={() => openDoc(item.matterId, item.clauseId && item.quote ? item : undefined)}
        >
          {item.title || item.matterTitle || item.matterId}
        </button>
      ))}
    </div>
  );
}

export default function MemoryGaps({ data, role, refreshAll, toast, openDoc, windowDays, setWindowDays }) {
  const memory = data.memory || { counterparties: {}, decisions: [] };
  const report = data.gapReport || { gaps: [], blindSpots: [], stalePositions: [], completedReviews: 0 };
  const catalog = data.catalog || { proposals: [], books: {} };
  const pending = (catalog.proposals || []).filter((item) => item.status === "proposed");
  const releases = catalog.books?.["starter:msa"]?.releases || report.changelog || [];
  const [inspectKey, setInspectKey] = useState("");
  const [notes, setNotes] = useState("");
  const [editId, setEditId] = useState("");
  const [landed, setLanded] = useState("");
  const profiles = Object.values(memory.counterparties || {});
  const inspected = inspectKey ? memory.counterparties?.[inspectKey] : null;
  const decisions = (memory.decisions || memory.outcomes || []).filter((item) =>
    inspectKey ? item.counterpartyKey === inspectKey : true,
  );

  async function post(body, ok) {
    try {
      await response("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      refreshAll();
      if (ok) toast(ok);
    } catch (error) {
      toast(error.message);
    }
  }

  function changeWindow(next) {
    setWindowDays(next);
  }

  return (
    <div className="memoryWrap">
      <div className="clmCard tinted">
        <div className="clmCardHead">
          <strong>Weekly Playbook Gap Report</strong>
          <span className={`clmPill ${report.gapCount ? "warning" : "ok"}`}>
            {report.gapCount} gap(s) · {report.completedReviews} completed review(s)
          </span>
        </div>
        <p className="clmSub">
          Counts come from completed reviews in this workspace. Playbook changes stay human-approved.
          Current playbook {report.playbookName} v{report.playbookVersion}.
        </p>
        <label className="memoryWindow">
          Window
          <select aria-label="Gap report window" value={windowDays} onChange={(event) => changeWindow(event.target.value)}>
            <option value="7">Last 7 days</option>
            <option value="90">Last 90 days</option>
            <option value="all">All completed reviews</option>
          </select>
        </label>

        <section aria-label="Blind spots">
          <h3>Blind spots</h3>
          {(report.blindSpots || []).length === 0 ? (
            <div className="checkOk">
              <ShieldCheck size={16} /> No recurring clause without a playbook position in this window.
            </div>
          ) : (
            (report.blindSpots || []).map((gap) => (
              <article className="clmFeedRow memoryGap" key={gap.id}>
                <span className="clmPill warning">Blind spot</span>
                <div style={{ flex: 1 }}>
                  <strong>{gap.topic}</strong>
                  <div className="clmSub">{gap.countLabel}</div>
                  <div className="clmSub">{gap.suggestedPlaybookUpdate}</div>
                  <MatterLinks matters={gap.evidenceMatters} openDoc={openDoc} />
                  {role === "owner" && (
                    <button type="button" className="outline" onClick={() => post({ type: "propose", gapId: gap.id, windowDays }, "Playbook update proposed")}>
                      Propose update
                    </button>
                  )}
                </div>
              </article>
            ))
          )}
        </section>

        <section aria-label="Stale positions">
          <h3>Stale positions</h3>
          {(report.stalePositions || []).length === 0 ? (
            <div className="checkOk">
              <ShieldCheck size={16} /> No fallback is landing often in this window.
            </div>
          ) : (
            (report.stalePositions || []).map((gap) => (
              <article className="clmFeedRow memoryGap" key={gap.id}>
                <span className="clmPill high">Stale position</span>
                <div style={{ flex: 1 }}>
                  <strong>{gap.topic}</strong>
                  <div className="clmSub">{gap.countLabel}</div>
                  <div className="clmSub">{gap.suggestedPlaybookUpdate}</div>
                  <MatterLinks matters={gap.evidenceMatters} openDoc={openDoc} />
                  {role === "owner" && (
                    <button type="button" className="outline" onClick={() => post({ type: "propose", gapId: gap.id, windowDays }, "Playbook update proposed")}>
                      Propose update
                    </button>
                  )}
                </div>
              </article>
            ))
          )}
        </section>
      </div>

      {pending.length > 0 && (
        <div className="clmCard">
          <div className="clmCardHead">
            <strong>Owner-gated playbook diffs</strong>
            <span className="clmSub">Approve to publish a versioned release. Nothing changes until an owner decides.</span>
          </div>
          {pending.map((proposal) => (
            <article className="memoryDiff" key={proposal.id}>
              <strong>{proposal.topic}</strong>
              <div className="clmSub">{proposal.countLabel}</div>
              <pre>{JSON.stringify(proposal.diff, null, 2)}</pre>
              {role === "owner" && (
                <div className="row">
                  <button type="button" className="primary" onClick={() => post({ type: "approve", proposalId: proposal.id }, "Playbook release approved")}>
                    Approve release
                  </button>
                  <button type="button" className="outline" onClick={() => post({ type: "reject", proposalId: proposal.id }, "Proposal rejected")}>
                    Reject
                  </button>
                </div>
              )}
            </article>
          ))}
        </div>
      )}

      {releases.filter((item) => item.summary).length > 0 && (
        <div className="clmCard">
          <div className="clmCardHead">
            <strong>Playbook changelog</strong>
          </div>
          <ol className="memoryChangelog">
            {releases.filter((item) => item.summary).map((item) => (
              <li key={item.version}>
                <strong>{item.label || `New in v${item.version}`}</strong>
                <span>{item.summary}</span>
              </li>
            ))}
          </ol>
        </div>
      )}

      <div className="clmCard">
        <div className="clmCardHead">
          <strong>Past negotiation decisions</strong>
          <span className="clmSub">{(memory.decisions || []).length} recorded decision(s) linked to verified matters</span>
        </div>
        {(memory.decisions || []).length === 0 ? (
          <p className="clmSub">No negotiation decisions are recorded in this workspace yet.</p>
        ) : (
          <div className="clmScrollFeed">
            {(inspectKey ? decisions : memory.decisions).slice(-20).reverse().map((item) => (
              <article className="clmFeedRow" key={item.id}>
                <span className="clmPill info">{item.concessionTier}</span>
                <div style={{ flex: 1 }}>
                  <strong>{item.counterparty}</strong> · {item.topic}
                  <div className="clmSub">
                    {item.decision.replaceAll("_", " ")} · {item.matterTitle}
                  </div>
                  {item.quote ? <div className="clmSub">“{item.quote}”</div> : null}
                  <div className="clmSub">
                    Provenance · {item.recordedBy} · {item.source.replaceAll("_", " ")}
                    {item.edited ? ` · edited by ${item.editedBy}` : ""}
                  </div>
                  <MatterLinks matters={[{ matterId: item.matterId, title: item.matterTitle, clauseId: item.clauseId, quote: item.quote }]} openDoc={openDoc} />
                  {role !== "viewer" && (
                    editId === item.id ? (
                      <form
                        className="memoryEdit"
                        onSubmit={(event) => {
                          event.preventDefault();
                          post({ type: "edit", decisionId: item.id, patch: { landedPosition: landed } }, "Memory decision updated");
                          setEditId("");
                        }}
                      >
                        <input aria-label="Landed position" value={landed} onChange={(event) => setLanded(event.target.value)} />
                        <button className="primary" type="submit">Save decision</button>
                      </form>
                    ) : (
                      <button
                        type="button"
                        className="outline"
                        onClick={() => {
                          setEditId(item.id);
                          setLanded(item.landedPosition || "");
                        }}
                      >
                        Edit
                      </button>
                    )
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
      </div>

      <div className="clmCard">
        <div className="clmCardHead">
          <strong>Counterparty profiles</strong>
          <span className="clmSub">Built only from recorded workspace history. Inspect, edit, or reset any profile.</span>
        </div>
        {profiles.length === 0 ? (
          <p className="clmSub">No counterparty history is recorded yet.</p>
        ) : (
          <div className="govGrid">
            {profiles.map((cp) => (
              <article className="checkCard" key={cp.key}>
                <div className="line">
                  <strong>{cp.name}</strong>
                  <span className="clmPill neutral">{cp.decisionCount || 0} decision(s)</span>
                </div>
                <p className="clmSub">{cp.notes || "No notes recorded."}</p>
                <div className="memoryPositions">
                  {(cp.knownPositions || []).map((position) => (
                    <div key={position.topic}>
                      <span className="clmPill info">{position.topic}</span>
                      <span className="clmPill neutral">{position.concessionTier}</span>
                      {position.stance}
                    </div>
                  ))}
                </div>
                <div className="row">
                  <button
                    type="button"
                    className="outline"
                    onClick={() => {
                      setInspectKey(cp.key);
                      setNotes(cp.notes || "");
                    }}
                  >
                    Inspect
                  </button>
                  {role !== "viewer" && (
                    <button type="button" className="outline" onClick={() => post({ type: "reset", counterparty: cp.name }, `Reset memory for ${cp.name}`)}>
                      Reset memory
                    </button>
                  )}
                </div>
              </article>
            ))}
          </div>
        )}
        {inspected && (
          <section className="memoryInspect" aria-label={`Inspect ${inspected.name}`}>
            <div className="clmCardHead">
              <strong>Inspect {inspected.name}</strong>
              <button type="button" className="outline" onClick={() => setInspectKey("")}>Close</button>
            </div>
            <p className="clmSub">
              {inspected.decisionCount} recorded decision(s) across {(inspected.matterIds || []).length} verified matter(s).
              {inspected.typicalCycleDays != null ? ` Typical recorded cycle ${inspected.typicalCycleDays} day(s).` : ""}
            </p>
            {role !== "viewer" && (
              <form
                className="memoryEdit"
                onSubmit={(event) => {
                  event.preventDefault();
                  post({ type: "upsert", counterparty: inspected.name, patch: { notes } }, "Counterparty memory updated");
                }}
              >
                <label>
                  Notes
                  <textarea aria-label="Counterparty notes" value={notes} onChange={(event) => setNotes(event.target.value)} rows={3} />
                </label>
                <button className="primary" type="submit">Save profile</button>
              </form>
            )}
            <h3>Provenance</h3>
            <ul>
              {(memory.edits || []).filter((item) => item.counterpartyKey === inspected.key).map((item) => (
                <li key={item.id}>{item.action} by {item.actor} · {item.at}</li>
              ))}
              {(memory.resets || []).filter((item) => item.counterpartyKey === inspected.key).map((item) => (
                <li key={item.id}>reset by {item.actor} · {item.at}</li>
              ))}
              {!(memory.edits || []).some((item) => item.counterpartyKey === inspected.key) &&
                !(memory.resets || []).some((item) => item.counterpartyKey === inspected.key) && (
                  <li>Derived from recorded workspace reviews. No human edits yet.</li>
                )}
            </ul>
          </section>
        )}
      </div>
    </div>
  );
}
