import { useEffect, useState } from "react";
import {
  Activity,
  Table2,
  GitBranch,
  Brain,
  Sparkles,
  Search,
  ArrowUpRight,
  ShieldCheck,
} from "lucide-react";
import { PendingEdit, response, useDesk } from "./ui.jsx";
import { taskRoute } from "./navigation.js";
import { accountLabel, matterReference, riskBand, valueSourceLabel } from "./insights-data.js";
import EvidenceGroups from "./review-exceptions.jsx";
import ReviewMatrix from "./review-matrix.jsx";
import ContractFamilies from "./contract-family.jsx";
import PortfolioRiskMap from "./risk-map.jsx";
import "./portfolio.css";
import "./risk-map.css";

const QUADRANT_META = {
  critical_high_value: { label: "Critical · High Value", pill: "high", color: "#d93848" },
  high_risk_low_value: { label: "High Risk", pill: "warning", color: "#d98218" },
  high_value_low_risk: { label: "High Value · Controlled", pill: "info", color: "#315bdb" },
  standard: { label: "Standard", pill: "ok", color: "#1f9d6c" },
};

function contractDetail({ title, matter, owner, ownerUsername, docId }) {
  return [matter !== title && matter, owner && accountLabel(owner, ownerUsername), docId !== title && docId].filter(Boolean).join(" · ");
}

function contractLabel(contract) {
  return [contract.title, contractDetail(contract)].filter(Boolean).join(" · ");
}

const usd = (n) => Number.isFinite(n) ? `$${n.toLocaleString("en-US")}` : "—";

function RiskPill({ score }) {
  const band = riskBand(score);
  const tone = { high: "high", medium: "warning", low: "ok", unscored: "neutral" }[band];
  return <span className={`clmPill ${tone}`}>{band === "unscored" ? "Unscored" : `${score}/100`}</span>;
}

function OpenContract({ contract }) {
  const { openDoc, navigate } = useDesk();
  return (
    <button
      type="button"
      className="outline"
      style={{ padding: "4px 9px", fontSize: 12 }}
      aria-label={`Open ${contractLabel(contract)}`}
      onClick={() => contract.task
        ? navigate(...taskRoute(contract.task, contract.docId, contract.sourceId))
        : openDoc(contract.docId, contract.clauseId && contract.quote ? contract : undefined)}
    >
      Open <ArrowUpRight size={13} />
    </button>
  );
}

function UrgentIssue({ issue }) {
  const priority = <span className={`clmPill ${issue.priority}`}>{issue.priority.toUpperCase()}</span>;
  const rows = issue.affected.map((contract) => (
    <div className="clmFeedRow pfIssue" key={contract.docId}>
      {issue.count === 1 && priority}
      <div className="pfSummary">
        <strong>{contract.title}</strong>
        <div className="clmSub">{contract.summary}</div>
        <div className="clmSub" title={contract.docId}>{matterReference(contract)}</div>
        {contract.reason && (
          <details>
            <summary>Why this approval?</summary>
            {contract.reason}
          </details>
        )}
      </div>
      <OpenContract contract={contract} />
    </div>
  ));
  if (issue.count === 1) return rows;
  return (
    <details>
      <summary style={{ padding: "8px 10px", cursor: "pointer" }}>
        {priority} <strong>{issue.title}</strong> — {issue.summary} · <strong>{issue.count} contracts</strong>
      </summary>
      {rows}
    </details>
  );
}

function MorningBrief({ urgent }) {
  const [expanded, setExpanded] = useState(false);
  const initial = 3;
  return (
    <div className="pfBrief">
      {(expanded ? urgent : urgent.slice(0, initial)).map((issue) => (
        <UrgentIssue key={JSON.stringify([issue.kind, issue.docId, issue.summary, issue.affected[0].reason])} issue={issue} />
      ))}
      {urgent.length > initial && (
        <button className="blueText" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
          {expanded ? "Show fewer" : `Show all ${urgent.length} urgent items`}
        </button>
      )}
    </div>
  );
}

const HORIZON_QUEUES = [
  ["closeDates", "Nearing Est. Deal Close Date", "No recorded close dates in the next 14 days."],
  ["overdueApprovals", "Overdue approvals", "No approvals are past a recorded SLA."],
  ["stalledExternal", "External drafts stalled > 5 days", "No external drafts have a recorded stall longer than 5 days."],
  ["returnedRounds", "Returned rounds with untracked changes", "No newly returned rounds have unresolved untracked changes."],
  ["renewalOptOuts", "Upcoming renewal opt-out cutoffs", "No recorded opt-out cutoffs in the next 30 days."],
];

function MorningQueues({ horizon }) {
  const queues = horizon.queues || {};
  const coverage = horizon.coverage || {};
  const today = new Date(horizon.generatedAt || Date.now()).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "America/New_York",
  });
  return (
    <div className="pfHorizon">
      <div className="clmCardHead">
        <div>
          <strong>Your morning legal brief</strong>
          <div className="clmSub">{today} · recorded matter fields only</div>
        </div>
        <span className={`clmPill ${horizon.queueCount ? "high" : "neutral"}`}>
          {horizon.queueCount || 0} today
        </span>
      </div>
      <p className="clmSub" style={{ margin: 0 }}>
        Today’s top priorities. Missing dates stay omitted or marked not recorded.
      </p>
      <div className="pfQueueGrid">
        {HORIZON_QUEUES.map(([key, label]) => (
          <a key={key} className="pfQueueChip" href={`#horizon-${key}`}>
            <strong>{(queues[key] || []).length}</strong>
            <span>{label}</span>
          </a>
        ))}
      </div>
      {HORIZON_QUEUES.map(([key, label, empty]) => {
        const rows = queues[key] || [];
        return (
          <section className="pfQueue" id={`horizon-${key}`} key={key} aria-label={label}>
            <div className="clmCardHead">
              <strong>{label}</strong>
              <span className="clmPill neutral">{rows.length}</span>
            </div>
            {rows.length === 0 ? (
              <p className="clmSub" style={{ margin: 0 }}>{empty}</p>
            ) : (
              rows.map((contract) => (
                <div className="clmFeedRow pfIssue" key={[contract.docId, contract.sourceId || contract.stepId || contract.obligationId || key].join(":")}>
                  <div className="pfSummary">
                    <strong>{contract.title}</strong>
                    <div className="clmSub">{contract.summary}</div>
                    <div className="clmSub" title={contract.docId}>{matterReference(contract)}</div>
                  </div>
                  <OpenContract contract={contract} />
                </div>
              ))
            )}
          </section>
        );
      })}
      <p className="clmSub pfCoverage">
        {coverage.closeDateMissing
          ? `${coverage.closeDateMissing} open matter${coverage.closeDateMissing === 1 ? "" : "s"} ${coverage.closeDateMissing === 1 ? "has" : "have"} no recorded close date. `
          : ""}
        {coverage.stallDurationMissing
          ? `${coverage.stallDurationMissing} external draft${coverage.stallDurationMissing === 1 ? "" : "s"} ${coverage.stallDurationMissing === 1 ? "has" : "have"} no recorded stall duration. `
          : ""}
        {coverage.renewalDateMissing
          ? `${coverage.renewalDateMissing} renewal${coverage.renewalDateMissing === 1 ? "" : "s"} ${coverage.renewalDateMissing === 1 ? "has" : "have"} no recorded opt-out cutoff.`
          : ""}
        {!coverage.closeDateMissing && !coverage.stallDurationMissing && !coverage.renewalDateMissing
          ? "Every queued fact above comes from a recorded matter field."
          : ""}
      </p>
    </div>
  );
}

function CitationLinks({ citations = [] }) {
  return citations.map((contract) => (
    <div className="clmFeedRow" key={[contract.docId, contract.clauseId, contract.start].join(":")}>
      <div className="pfSummary">
        <strong>{contractLabel(contract)}</strong>
        <span className="clmSub">{contract.excerpt && "Excerpt · "}{contract.quote}</span>
        {contract.pendingStatus && <PendingEdit status={contract.pendingStatus} />}
      </div>
      <OpenContract contract={contract} />
    </div>
  ));
}

export default function PortfolioPage() {
  const { doc, openDoc, role, toast, route, navigate } = useDesk();
  const [portfolio, setPortfolio] = useState(null);
  const [matrices, setMatrices] = useState(null);
  const [matrixAccounts, setMatrixAccounts] = useState([]);
  const [activeMatrixId, setActiveMatrixId] = useState("");
  const [families, setFamilies] = useState(null);
  const [precedence, setPrecedence] = useState(null);
  const [memoryData, setMemoryData] = useState(null);
  const [searchQ, setSearchQ] = useState("");
  const [searchRes, setSearchRes] = useState(null);
  const [qaQ, setQaQ] = useState("");
  const [qaRes, setQaRes] = useState(null);
  const [copilotQ, setCopilotQ] = useState("Assess deal risk, hygiene readiness, and counterparty history");
  const [copilotAudience, setCopilotAudience] = useState("internal");
  const [copilotRes, setCopilotRes] = useState(null);
  const [familyName, setFamilyName] = useState("");
  const [familyParty, setFamilyParty] = useState("");
  const [newMatrixName, setNewMatrixName] = useState("Q4 Enterprise Review Matrix");
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState({});
  const [revision, setRevision] = useState(0);
  const refreshAll = () => setRevision((n) => n + 1);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    setErrors({});
    function loadTab(key, url, update) {
      response(url, { signal })
        .then((data) => {
          if (!signal.aborted) update(data);
        })
        .catch((error) => {
          if (!signal.aborted) setErrors((prev) => ({ ...prev, [key]: error.message || "Could not load data." }));
        });
    }
    loadTab("risk", "/api/portfolio", setPortfolio);
    loadTab("matrix", "/api/matrix", (data) => {
      setMatrices(data.matrices || []);
      setMatrixAccounts(data.accounts || []);
    });
    loadTab("families", `/api/families?id=${encodeURIComponent(doc?.id || "")}`, (data) => {
      setFamilies(data.families || []);
      setPrecedence(data.precedence || null);
    });
    loadTab("memory", "/api/memory", setMemoryData);
    return () => controller.abort();
  }, [doc?.id, revision]);

  async function createNewFamily(e) {
    e.preventDefault();
    if (!familyName.trim() || !doc || role === "viewer") return;
    setBusy(true);
    try {
      const data = await response("/api/families", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "create",
          name: familyName.trim(),
          counterparty: familyParty.trim(),
          members: [{ docId: doc.id, docType: "msa" }],
        }),
      });
      setFamilyName("");
      setFamilyParty("");
      refreshAll();
      toast(`Created family "${data.family.name}"`);
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function runSearch(e) {
    e.preventDefault();
    setBusy(true);
    setSearchRes(null);
    try {
      setSearchRes(await response(`/api/search?q=${encodeURIComponent(searchQ)}`));
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function runPortfolioQa(e) {
    e.preventDefault();
    if (!qaQ.trim()) return;
    setBusy(true);
    setQaRes(null);
    try {
      const res = await response("/api/portfolio/qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: qaQ }),
      });
      setQaRes(res);
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function runCopilot(e) {
    e.preventDefault();
    if (!copilotQ.trim()) return;
    setBusy(true);
    setCopilotRes(null);
    try {
      const res = await response("/api/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: copilotQ,
          docId: doc?.id,
          audience: copilotAudience,
        }),
      });
      setCopilotRes(res);
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(false);
    }
  }

  async function resetMemory(counterparty) {
    try {
      await response("/api/memory", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "reset", counterparty }),
      });
      refreshAll();
      toast(`Reset memory for ${counterparty}`);
    } catch (error) {
      toast(error.message);
    }
  }

  const tabs = [
    ["risk", "Horizon & Risk Map", Activity, portfolio?.horizon?.urgent?.length],
    ["matrix", "Tabular Matrix", Table2, matrices?.length],
    ["families", "Contract Families", GitBranch, families?.length],
    ["memory", "Memory & Playbook Gaps", Brain, memoryData?.gapReport?.gapCount],
    ["copilot", "Search & Copilot", Sparkles],
  ];
  const selectedTab = tabs.find(([key]) => key === route.tab) || tabs[0];
  const tab = selectedTab[0];
  const loading = { risk: !portfolio, matrix: !matrices, families: !families, memory: !memoryData }[tab];
  const map = portfolio?.riskMap;
  const riskScore = map?.averageRiskScore;
  const riskTone = { high: "rose", medium: "amber", low: "emerald", unscored: "" }[riskBand(riskScore)];

  return (
    <div className="clmWrap">
        <div className="clmTabs" role="tablist" aria-label="Portfolio">
          {tabs.map(([key, label, TabIcon, badge]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => navigate("portfolio", { tab: key })}
            >
              <TabIcon size={14} />
              {label}
              {badge > 0 && <span className="clmTabBadge">{badge}</span>}
            </button>
          ))}
        </div>
      <div role="tabpanel" aria-label={selectedTab[1]}>
        {errors[tab] ? (
          <div className="clmFeedRow" role="alert">
            {errors[tab]}
            <button className="outline" type="button" onClick={refreshAll}>Retry</button>
          </div>
        ) : loading && <p role="status">Loading portfolio…</p>}

        {tab === "risk" && portfolio && (
          <div style={{ display: "grid", gap: 14 }}>
            <div className="clmKpiGrid">
              <div className="clmKpi blue">
                <small>Workspace Contracts</small>
                <div className="kpiVal">{portfolio.riskMap.totalContracts}</div>
                <span className="kpiMeta">
                  {portfolio.horizon.waitingInternal.length} internal · {portfolio.horizon.waitingCounterparty.length}{" "}
                  external
                </span>
              </div>
              <div className={`clmKpi ${riskTone}`}>
                <small>Avg Risk Score</small>
                <div className="kpiVal">{riskScore == null ? "—" : `${riskScore}/100`}</div>
                <span className="kpiMeta">{map.scoredCount} of {map.totalContracts} scored</span>
              </div>
              <div className="clmKpi">
                <small>Portfolio Value</small>
                <div className="kpiVal">{usd(map.totalPortfolioValueUsd)}</div>
                <span className="kpiMeta">{map.valuedCount} of {map.totalContracts} valued · {map.inferredValueCount} inferred</span>
              </div>
              <div className={`clmKpi ${map.estimatedExposureCount ? "amber" : ""}`}>
                <small>Estimated Exposure</small>
                <div className="kpiVal">{usd(map.totalEstimatedExposureUsd)}</div>
                <span className="kpiMeta">{map.estimatedExposureCount} of {map.totalContracts} estimated · excludes uncapped liability</span>
              </div>
            </div>

            <div className="clmCard tinted">
              <MorningQueues horizon={portfolio.horizon} />
            </div>

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Horizon Morning Brief</strong>
                <span className={`clmPill ${portfolio.horizon.urgent.length ? "high" : "neutral"}`}>
                  {portfolio.horizon.urgent.length} urgent
                </span>
              </div>
              <p className="clmSub" style={{ margin: 0 }}>{portfolio.horizon.headline}</p>
              {portfolio.horizon.urgent.length > 0 && <MorningBrief urgent={portfolio.horizon.urgent} />}
            </div>

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Portfolio Risk Map</strong>
                <span className="clmSub">
                  Log-scale contract value by risk score. {map.escalateEarly?.label || "Escalate early (risk 75+ & > $1M)"}.
                  Select a bubble to inspect the matter.
                </span>
              </div>
              <PortfolioRiskMap map={portfolio.riskMap} openDoc={openDoc} />
              <div className="clmTableWrap pfTable pfRiskTable">
                <table className="clmTable">
                  <thead>
                    <tr>
                      <th>Contract</th>
                      <th>State</th>
                      <th className="num">Value</th>
                      <th className="num">Risk</th>
                      <th>Queue</th>
                      <th>SLA</th>
                      <th className="num">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portfolio.riskMap.points.map((pt) => {
                      const qm = QUADRANT_META[pt.quadrant];
                      return (
                        <tr key={pt.docId}>
                          <td>
                            <strong>{pt.title}</strong>
                            <div className="clmSub">{contractDetail(pt)}</div>
                          </td>
                          <td data-label="State">
                            <span className="clmPill neutral">{pt.lifecycleState}</span>
                          </td>
                          <td className="num" data-label="Value">
                            {usd(pt.contractValueUsd)}
                            <div className="clmSub">{valueSourceLabel(pt.contractValueSource) || "Unknown"}</div>
                          </td>
                          <td className="num" data-label="Risk">
                            <RiskPill score={pt.overallRiskScore} />
                            {pt.uncapped && <div className="clmSub">Unlimited liability wording</div>}
                          </td>
                          <td data-label="Queue">
                            <span className="clmPill neutral">{pt.waitingOnLabel || "—"}</span>
                            {pt.escalateEarly && <div className="clmSub">Escalate early</div>}
                            {!pt.escalateEarly && qm && <div className="clmSub">{qm.label}</div>}
                          </td>
                          <td data-label="SLA">{pt.slaCountdown || "—"}</td>
                          <td className="num">
                            <OpenContract contract={pt} />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === "matrix" && matrices && (
          <ReviewMatrix
            matrices={matrices}
            accounts={matrixAccounts}
            role={role}
            busy={busy}
            setBusy={setBusy}
            toast={toast}
            newMatrixName={newMatrixName}
            setNewMatrixName={setNewMatrixName}
            activeMatrixId={activeMatrixId}
            setActiveMatrixId={setActiveMatrixId}
            setMatrices={setMatrices}
          />
        )}

        {tab === "families" && families && (
          <ContractFamilies
            families={families}
            precedence={precedence}
            role={role}
            busy={busy}
            setBusy={setBusy}
            toast={toast}
            familyName={familyName}
            setFamilyName={setFamilyName}
            familyParty={familyParty}
            setFamilyParty={setFamilyParty}
            createNewFamily={createNewFamily}
            refreshAll={refreshAll}
          />
        )}

        {tab === "memory" && memoryData && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>Weekly Playbook Gap Report</strong>
                <span className={`clmPill ${memoryData.gapReport.gapCount ? "warning" : "ok"}`}>
                  {memoryData.gapReport.gapCount} gap(s) · {memoryData.gapReport.totalMattersAnalyzed} matter(s)
                </span>
              </div>
              {memoryData.gapReport.gaps.length === 0 ? (
                <div className="checkOk">
                  <ShieldCheck size={16} /> No playbook gaps detected in the current window.
                </div>
              ) : (
                <div className="clmScrollFeed">
                  {memoryData.gapReport.gaps.map((g, i) => (
                    <div className="clmFeedRow" key={i}>
                      <span className={`clmPill ${g.severity === "high" ? "high" : "warning"}`}>
                        {g.severity.toUpperCase()} · {g.frequency}×
                      </span>
                      <span style={{ flex: 1 }}>
                        <strong>{g.topic}</strong> — {g.suggestedPlaybookUpdate}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Inspectable Institutional Memory (Counterparty Profiles)</strong>
                <span className="clmSub">Fully transparent — edit or reset any counterparty at any time</span>
              </div>
              <div className="govGrid">
                {Object.values(memoryData.memory.counterparties || {}).map((cp) => (
                  <article className="checkCard" key={cp.key}>
                    <div className="line">
                      <strong>{cp.name}</strong>
                      {role !== "viewer" && (
                        <button
                          type="button"
                          className="outline"
                          style={{ padding: "4px 8px", fontSize: 11.5 }}
                          onClick={() => resetMemory(cp.name)}
                        >
                          Reset Memory
                        </button>
                      )}
                    </div>
                    <p>{cp.notes}</p>
                    <div style={{ display: "grid", gap: 4, marginTop: 4 }}>
                      {(cp.knownPositions || []).map((p, idx) => (
                        <div key={idx} style={{ fontSize: 12 }}>
                          <span className="clmPill info" style={{ marginRight: 6 }}>{p.topic}</span>
                          <span className="clmPill neutral" style={{ marginRight: 6 }}>{p.concessionTier}</span>
                          {p.stance}
                        </div>
                      ))}
                    </div>
                  </article>
                ))}
              </div>
            </div>
          </div>
        )}

        {tab === "copilot" && (
          <div style={{ display: "grid", gap: 12 }}>
            <form onSubmit={runCopilot} className="clmCard tinted">
              <div className="clmCardHead">
                <strong>
                  <Sparkles size={15} /> Deal Desk Copilot
                </strong>
                <span className="clmPill info">Read-Only · Verified Citations · Glass-Box Trace</span>
              </div>
              <div className="clmInlineRow">
                <input
                  aria-label="Copilot question"
                  value={copilotQ}
                  onChange={(e) => setCopilotQ(e.target.value)}
                  placeholder="Ask Deal Desk Copilot about risk, hygiene, family conflicts, or memory..."
                />
                <select aria-label="Audience" value={copilotAudience} onChange={(e) => setCopilotAudience(e.target.value)}>
                  <option value="internal">Internal Counsel</option>
                  <option value="external">External (Leak-Guarded)</option>
                </select>
                <button className="primary" disabled={busy || !copilotQ.trim()}>
                  Run Copilot
                </button>
              </div>
              {copilotRes && (
                <div className="clmCard" style={{ marginTop: 4 }}>
                  <div style={{ whiteSpace: "pre-wrap", fontSize: 13 }}>{copilotRes.answer}</div>
                  <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                    <span className="clmPill info">Mode: {copilotRes.mode}</span>
                    <span className="clmPill neutral">
                      Steps: {copilotRes.stepsUsed}/{copilotRes.stepBudget}
                    </span>
                    <span className="clmPill ok">
                      Verified citations: {copilotRes.citations.length + (copilotRes.exceptions?.oppositeCitations?.length || 0)}
                    </span>
                    <span className={`clmPill ${copilotRes.leakBlocked ? "high" : "ok"}`}>
                      Leak guard: {copilotRes.leakBlocked ? "Blocked" : "Clean"}
                    </span>
                  </div>
                  <EvidenceGroups coverage={copilotRes.exceptions} matches={copilotRes.citations}>
                    {(rows) => <CitationLinks citations={rows} />}
                  </EvidenceGroups>
                  {copilotRes.trace?.length > 0 && (
                    <div className="traceList">
                      {copilotRes.trace.map((t) => (
                        <div className="traceStep" key={t.step}>
                          <span className="clmPill neutral">Step {t.step}</span>
                          <code>{t.tool}</code>
                          <span>{t.summary}</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </form>

            <div className="govGrid">
              <form onSubmit={runSearch} className="clmCard">
                <div className="clmCardHead">
                  <strong>
                    <Search size={14} /> Repository Search
                  </strong>
                </div>
                <div className="clmInlineRow">
                  <input
                    aria-label="Search contracts"
                    value={searchQ}
                    onChange={(e) => setSearchQ(e.target.value)}
                    placeholder="Search clauses, caps, indemnity, governing law..."
                  />
                  <button className="outline" disabled={busy}>Search</button>
                </div>
                {searchRes && (
                  <div className="clmScrollFeed">
                    <div className="clmSub">Found {searchRes.total} match(es)</div>
                    {searchRes.results.map((r) => (
                      <div className="clmFeedRow" key={r.docId}>
                        <div style={{ minWidth: 0 }}>
                          <strong>{r.title}</strong>{" "}
                          Risk <RiskPill score={r.overallRiskScore} />
                          <div className="clmSub">{contractDetail(r)}</div>
                          <div className="clmSub" style={{ marginTop: 2 }}>
                            {r.citation?.quote || "—"}
                          </div>
                        </div>
                        <OpenContract contract={r} />
                      </div>
                    ))}
                  </div>
                )}
              </form>

              <form onSubmit={runPortfolioQa} className="clmCard">
                <div className="clmCardHead">
                  <strong>Multi-Document Cited Q&amp;A</strong>
                </div>
                <div className="clmInlineRow">
                  <input
                    aria-label="Ask a portfolio question"
                    value={qaQ}
                    onChange={(e) => setQaQ(e.target.value)}
                    placeholder="Which contracts renew automatically?"
                  />
                  <button className="outline" disabled={busy || !qaQ.trim()}>Ask Portfolio</button>
                </div>
                {qaRes && (
                  <div className="clmScrollFeed" style={{ whiteSpace: "pre-wrap", fontSize: 12.5 }}>
                    {qaRes.answer}
                    <EvidenceGroups coverage={qaRes} matches={qaRes.citations}>
                      {(rows) => <CitationLinks citations={rows} />}
                    </EvidenceGroups>
                  </div>
                )}
              </form>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
