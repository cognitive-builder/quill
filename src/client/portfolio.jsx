import { useEffect, useState } from "react";
import {
  Activity,
  Table2,
  GitBranch,
  Brain,
  Sparkles,
  Search,
  Download,
  RefreshCw,
  ArrowUpRight,
  ShieldCheck,
} from "lucide-react";
import { response, useDesk } from "./ui.jsx";

const QUADRANT_META = {
  critical_high_value: { label: "Critical · High Value", pill: "high", color: "#d93848" },
  high_risk_low_value: { label: "High Risk", pill: "warning", color: "#d98218" },
  high_value_low_risk: { label: "High Value · Controlled", pill: "info", color: "#315bdb" },
  standard: { label: "Standard", pill: "ok", color: "#1f9d6c" },
};

function contractDetail({ title, matter, owner, docId }) {
  return [matter !== title && matter, owner, docId !== title && docId].filter(Boolean).join(" · ");
}

function contractLabel(contract) {
  return [contract.title, contractDetail(contract)].filter(Boolean).join(" · ");
}

function OpenContract({ contract }) {
  const { openDoc } = useDesk();
  return (
    <button
      type="button"
      className="outline"
      style={{ padding: "4px 9px", fontSize: 12 }}
      aria-label={`Open ${contractLabel(contract)}`}
      onClick={() => openDoc(contract.docId)}
    >
      Open <ArrowUpRight size={13} />
    </button>
  );
}

function UrgentIssue({ issue }) {
  const priority = <span className={`clmPill ${issue.priority}`}>{issue.priority.toUpperCase()}</span>;
  const rows = issue.affected.map((contract) => (
    <div className="clmFeedRow" key={contract.docId}>
      {issue.count === 1 && priority}
      <div style={{ flex: 1, minWidth: 0, overflowWrap: "anywhere" }}>
        <strong>{contract.title}</strong> — {contract.summary}
        <div className="clmSub">{contractDetail(contract)}</div>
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

function CitationLinks({ citations = [] }) {
  const contracts = new Map(citations.map((c) => [c.docId, c]));
  return [...contracts.values()].map((contract) => (
    <div className="clmFeedRow" key={contract.docId}>
      <span>{contractLabel(contract)}</span>
      <OpenContract contract={contract} />
    </div>
  ));
}

function RiskScatterPlot({ points = [], openDoc }) {
  const [focused, setFocused] = useState(null);
  const [active, setActive] = useState(0);
  const maxVal = points.reduce((max, p) => Math.max(max, p.contractValueUsd || 0), 250_000);
  const W = 680;
  const H = 175;
  const pad = { l: 48, r: 22, t: 16, b: 28 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;

  const xFor = (val) => pad.l + Math.min(1, (val || 0) / maxVal) * innerW;
  const yFor = (risk) => pad.t + (1 - Math.min(100, Math.max(0, risk || 0)) / 100) * innerH;
  const splitX = xFor(Math.min(100_000, maxVal * 0.4));
  const splitY = yFor(65);

  function navigatePoint(event, idx) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat) openDoc(points[idx].docId);
      return;
    }
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (idx + step + points.length) % points.length;
    event.currentTarget.parentElement.children[next].focus();
  }

  return (
    <div className="clmScatterWrap">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label="Contract value and risk. Use arrow keys to move between contracts, Enter or Space to open."
        style={{ width: "100%", height: "auto", display: "block" }}
      >
        {/* Quadrant shading */}
        <rect x={splitX} y={pad.t} width={pad.l + innerW - splitX} height={splitY - pad.t} fill="#fff3f3" />
        <rect x={pad.l} y={pad.t} width={splitX - pad.l} height={splitY - pad.t} fill="#fffaf0" />
        <rect x={splitX} y={splitY} width={pad.l + innerW - splitX} height={pad.t + innerH - splitY} fill="#f3f7ff" />
        <rect x={pad.l} y={splitY} width={splitX - pad.l} height={pad.t + innerH - splitY} fill="#f3fbf6" />

        {/* Axes & thresholds */}
        <line x1={pad.l} y1={pad.t} x2={pad.l} y2={pad.t + innerH} stroke="#cbd5e6" strokeWidth="1" />
        <line x1={pad.l} y1={pad.t + innerH} x2={pad.l + innerW} y2={pad.t + innerH} stroke="#cbd5e6" strokeWidth="1" />
        <line x1={pad.l} y1={splitY} x2={pad.l + innerW} y2={splitY} stroke="#d5dde9" strokeDasharray="4 3" />
        <line x1={splitX} y1={pad.t} x2={splitX} y2={pad.t + innerH} stroke="#d5dde9" strokeDasharray="4 3" />

        {/* Labels */}
        <text x={pad.l - 8} y={pad.t + 6} fontSize="10" fill="#647188" textAnchor="end">100</text>
        <text x={pad.l - 8} y={splitY + 3} fontSize="10" fill="#647188" textAnchor="end">65</text>
        <text x={pad.l - 8} y={pad.t + innerH} fontSize="10" fill="#647188" textAnchor="end">0</text>
        <text x={pad.l + 4} y={H - 8} fontSize="10" fill="#647188">$0</text>
        <text x={pad.l + innerW / 2} y={H - 8} fontSize="10" fill="#647188" textAnchor="middle">
          Contract Value (USD)
        </text>
        <text x={pad.l + innerW} y={H - 8} fontSize="10" fill="#647188" textAnchor="end">
          ${Math.round(maxVal / 1000)}k+
        </text>
        <text x={pad.l + innerW - 6} y={pad.t + 13} fontSize="10" fill="#b42318" textAnchor="end" fontWeight="600">
          Critical High-Value
        </text>

        <g>
          {points.map((pt, idx) => {
            const meta = QUADRANT_META[pt.quadrant] || QUADRANT_META.standard;
            const value = pt.contractValueUsd ? `$${pt.contractValueUsd.toLocaleString("en-US")}` : "Value unknown";
            const label = `${contractLabel(pt)} · ${value} · Risk ${pt.overallRiskScore}/100`;
            // Offset coincident points; keyboard navigation can still reach every ID.
            const jx = ((idx % 5) - 2) * 3.5;
            const jy = ((Math.floor(idx / 5) % 3) - 1) * 2.5;
            const cx = Math.max(pad.l + 6, Math.min(pad.l + innerW - 6, xFor(pt.contractValueUsd) + jx));
            const cy = Math.max(pad.t + 6, Math.min(pad.t + innerH - 6, yFor(pt.overallRiskScore) + jy));
            return (
              <circle
                key={pt.docId}
                role="button"
                tabIndex={idx === Math.min(active, points.length - 1) ? 0 : -1}
                aria-label={`Open ${label}`}
                cx={cx}
                cy={cy}
                r={5.5}
                fill={meta.color}
                fillOpacity="0.82"
                stroke={focused === label ? "#142955" : "#fff"}
                strokeWidth="1.5"
                style={{ cursor: "pointer" }}
                onFocus={() => {
                  setActive(idx);
                  setFocused(label);
                }}
                onBlur={() => setFocused(null)}
                onKeyDown={(event) => navigatePoint(event, idx)}
                onClick={() => openDoc(pt.docId)}
              >
                <title>{label}</title>
              </circle>
            );
          })}
        </g>
      </svg>
      {focused && <div className="clmSub">{focused}</div>}
      <div className="clmScatterLegend">
        {Object.entries(QUADRANT_META).map(([k, m]) => (
          <span key={k}>
            <i style={{ background: m.color }} />
            {m.label}
          </span>
        ))}
      </div>
    </div>
  );
}

export default function PortfolioPage() {
  const { doc, openDoc, role, toast, route, navigate } = useDesk();
  const assistant = route.view === "assistant";
  const [portfolio, setPortfolio] = useState(null);
  const [matrices, setMatrices] = useState(null);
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
    if (assistant) return;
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
    loadTab("matrix", "/api/matrix", (data) => setMatrices(data.matrices || []));
    loadTab("families", `/api/families?id=${encodeURIComponent(doc?.id || "")}`, (data) => {
      setFamilies(data.families || []);
      setPrecedence(data.precedence || null);
    });
    loadTab("memory", "/api/memory", setMemoryData);
    return () => controller.abort();
  }, [assistant, doc?.id, revision]);

  async function createNewMatrix() {
    setBusy(true);
    try {
      const data = await response("/api/matrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "create", name: newMatrixName || "Portfolio Matrix" }),
      });
      setMatrices((prev) => [data.matrix, ...prev]);
      setActiveMatrixId(data.matrix.id);
      toast(`Created matrix "${data.matrix.name}"`);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function auditCell(matrixId, docId, columnId, status) {
    setBusy(true);
    try {
      const data = await response("/api/matrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "audit", matrixId, docId, columnId, status }),
      });
      setMatrices((prev) => prev.map((m) => (m.id === data.matrix.id ? data.matrix : m)));
      toast(`Marked cell ${status}`);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function rerunActiveMatrix(matrixId) {
    setBusy(true);
    try {
      const data = await response("/api/matrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "rerun", matrixId }),
      });
      setMatrices((prev) => prev.map((m) => (m.id === data.matrix.id ? data.matrix : m)));
      toast(
        `Re-ran matrix: ${data.summary.refreshedCount} refreshed, ${data.summary.preservedCount} locked/approved preserved`,
      );
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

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

  const activeMatrix = matrices?.find((m) => m.id === activeMatrixId) || matrices?.[0];
  const tabs = [
    ["risk", "Horizon & Risk Map", Activity, portfolio?.horizon?.urgent?.length],
    ["matrix", "Tabular Matrix", Table2, matrices?.length],
    ["families", "Contract Families", GitBranch, families?.length],
    ["memory", "Memory & Playbook Gaps", Brain, memoryData?.gapReport?.gapCount],
    ["copilot", "Search & Copilot", Sparkles],
  ];
  const selectedTab = tabs.find(([key]) => key === route.tab) || tabs[0];
  const tab = assistant ? "copilot" : selectedTab[0];
  const loading = { risk: !portfolio, matrix: !matrices, families: !families, memory: !memoryData }[tab];
  const riskScore = portfolio?.riskMap.averageRiskScore;
  const knownValues = portfolio?.riskMap.points.filter((p) => p.contractValueUsd > 0).length;

  return (
    <div className="clmWrap">
      {!assistant && (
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
      )}
      <div role={assistant ? undefined : "tabpanel"} aria-label={assistant ? undefined : selectedTab[1]}>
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
              <div className={`clmKpi ${riskScore == null ? "" : riskScore >= 70 ? "rose" : riskScore >= 45 ? "amber" : "emerald"}`}>
                <small>Avg Risk Score</small>
                <div className="kpiVal">{riskScore == null ? "—" : `${riskScore}/100`}</div>
                <span className="kpiMeta">Across {portfolio.riskMap.totalContracts} contracts</span>
              </div>
              <div className="clmKpi">
                <small>Portfolio Value</small>
                <div className="kpiVal">
                  {knownValues ? `$${portfolio.riskMap.totalPortfolioValueUsd.toLocaleString("en-US")}` : "—"}
                </div>
                <span className="kpiMeta">Value detected for {knownValues} of {portfolio.riskMap.totalContracts}</span>
              </div>
              <div className="clmKpi amber">
                <small>Estimated Exposure</small>
                <div className="kpiVal">
                  {knownValues ? `$${portfolio.riskMap.totalEstimatedExposureUsd.toLocaleString("en-US")}` : "—"}
                </div>
                <span className="kpiMeta">Only contracts with known value</span>
              </div>
            </div>

            <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>Horizon Morning Brief</strong>
                <span className={`clmPill ${portfolio.horizon.urgent.length ? "high" : "ok"}`}>
                  {portfolio.horizon.urgent.length} urgent
                </span>
              </div>
              <p className="clmSub" style={{ margin: 0 }}>{portfolio.horizon.headline}</p>
              {portfolio.horizon.urgent.length > 0 && (
                <div className="clmScrollFeed">
                  {portfolio.horizon.urgent.map((issue) => (
                    <UrgentIssue key={`${issue.kind}:${issue.docId}:${issue.summary}`} issue={issue} />
                  ))}
                </div>
              )}
            </div>

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>2D Portfolio Risk Map (Value × Risk Score)</strong>
                <span className="clmSub">Choose a dot or use the arrow keys, then Enter to open. Unknown values plot at $0.</span>
              </div>
              <RiskScatterPlot points={portfolio.riskMap.points} openDoc={openDoc} />
              <div className="clmTableWrap" style={{ maxHeight: 260, overflowY: "auto" }}>
                <table className="clmTable">
                  <thead>
                    <tr>
                      <th>Contract</th>
                      <th>State</th>
                      <th className="num">Value</th>
                      <th className="num">Risk</th>
                      <th>Quadrant</th>
                      <th className="num">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {portfolio.riskMap.points.map((pt) => {
                      const qm = QUADRANT_META[pt.quadrant] || QUADRANT_META.standard;
                      return (
                        <tr key={pt.docId}>
                          <td>
                            <strong>{pt.title}</strong>
                            <div className="clmSub">{contractDetail(pt)}</div>
                          </td>
                          <td>
                            <span className="clmPill neutral">{pt.lifecycleState}</span>
                          </td>
                          <td className="num">{pt.contractValueUsd ? `$${pt.contractValueUsd.toLocaleString("en-US")}` : "—"}</td>
                          <td className="num">
                            <span className={`clmPill ${pt.overallRiskScore >= 70 ? "high" : pt.overallRiskScore >= 45 ? "warning" : "ok"}`}>
                              {pt.overallRiskScore}/100
                            </span>
                          </td>
                          <td>
                            <span className={`clmPill ${qm.pill}`}>{qm.label}</span>
                          </td>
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
          <div style={{ display: "grid", gap: 12 }}>
            <div className="clmCard tinted">
              <div className="clmInlineRow">
                {matrices.length > 1 && (
                  <select aria-label="Review matrix" value={activeMatrix.id} onChange={(e) => setActiveMatrixId(e.target.value)}>
                    {matrices.map((m) => <option key={m.id} value={m.id}>{m.name} · {m.id}</option>)}
                  </select>
                )}
                <input
                  aria-label="New matrix name"
                  value={newMatrixName}
                  onChange={(e) => setNewMatrixName(e.target.value)}
                  placeholder="New matrix name (e.g. Q4 Vendor Diligence)"
                />
                <button type="button" className="primary" disabled={busy || role === "viewer"} onClick={createNewMatrix}>
                  <Table2 size={14} /> Build Matrix Across Workspace
                </button>
                {activeMatrix && (
                  <>
                    <button
                      type="button"
                      className="outline"
                      disabled={busy || role === "viewer"}
                      onClick={() => rerunActiveMatrix(activeMatrix.id)}
                    >
                      <RefreshCw size={14} /> Re-run All (Preserve Locked)
                    </button>
                    <a
                      className="btn outline"
                      href={`/api/matrix?matrixId=${encodeURIComponent(activeMatrix.id)}&format=csv`}
                      download
                    >
                      <Download size={14} /> Export CSV
                    </a>
                  </>
                )}
              </div>
            </div>
            {activeMatrix ? (
              <div className="clmTableWrap" style={{ maxHeight: 420, overflowY: "auto" }}>
                <table className="clmTable">
                  <thead>
                    <tr>
                      <th>Contract / Matter</th>
                      {activeMatrix.columns.map((c) => (
                        <th key={c.id}>{c.label}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeMatrix.rows.map((row) => (
                      <tr key={row.docId}>
                        <td style={{ minWidth: 180 }}>
                          <strong>{row.title}</strong>
                          <div className="clmSub">{contractDetail(row)}</div>
                          <OpenContract contract={row} />
                        </td>
                        {activeMatrix.columns.map((col) => {
                          const cell = row.cells?.[col.id];
                          const val = Array.isArray(cell?.value)
                            ? cell.value.join(", ") || "—"
                            : cell?.value == null
                              ? "—"
                              : String(cell.value);
                          const st = cell?.status || "extracted";
                          return (
                            <td key={col.id} title={cell?.citation?.quote ? `Citation: "${cell.citation.quote}"` : ""}>
                              <div style={{ fontWeight: 500, marginBottom: 4 }}>{val}</div>
                              <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
                                <span
                                  className={`clmPill ${
                                    st === "locked" ? "locked" : st === "approved" ? "ok" : st === "flagged" ? "high" : "neutral"
                                  }`}
                                >
                                  {st}
                                </span>
                                {role !== "viewer" && (
                                  <button
                                    type="button"
                                    className="blueText"
                                    disabled={busy}
                                    style={{ padding: "1px 4px", fontSize: 11.5 }}
                                    onClick={() =>
                                      auditCell(
                                        activeMatrix.id,
                                        row.docId,
                                        col.id,
                                        st === "locked" ? "flagged" : "locked",
                                      )
                                    }
                                  >
                                    {st === "locked" ? "Flag" : "Lock"}
                                  </button>
                                )}
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="clmCard">
                <p className="clmSub" style={{ margin: 0 }}>
                  No matrix yet. Click <strong>Build Matrix Across Workspace</strong> to extract typed fields with
                  verified character-span citations across every contract.
                </p>
              </div>
            )}
          </div>
        )}

        {tab === "families" && families && (
          <div style={{ display: "grid", gap: 12 }}>
            <form onSubmit={createNewFamily} className="clmCard tinted">
              <div className="clmCardHead">
                <strong>Link Contract Family Hierarchy (MSA → DPA → SOW → Amendment)</strong>
              </div>
              <div className="clmInlineRow">
                <input
                  value={familyName}
                  onChange={(e) => setFamilyName(e.target.value)}
                  placeholder="Family name (e.g. Northstar Cloud Master Family)"
                />
                <input
                  value={familyParty}
                  onChange={(e) => setFamilyParty(e.target.value)}
                  placeholder="Counterparty"
                  style={{ flex: "0 1 220px" }}
                />
                <button className="primary" disabled={busy || role === "viewer" || !doc || !familyName.trim()}>
                  Create Family with Current Doc
                </button>
              </div>
            </form>
            {precedence && (
              <div className="clmCard">
                <div className="clmCardHead">
                  <strong>Current Doc Precedence · {precedence.familyName}</strong>
                  <span className={`clmPill ${precedence.conflicts.length ? "high" : "ok"}`}>
                    {precedence.conflicts.length} conflict(s)
                  </span>
                </div>
                <p className="clmSub" style={{ margin: 0 }}>
                  Document type: <code className="hashChip">{precedence.docType}</code> · Ancestors:{" "}
                  {precedence.ancestors.length}
                </p>
                {precedence.conflicts.map((c, idx) => (
                  <div className="clmFeedRow" key={idx}>
                    <span className="clmPill high">{c.severity.toUpperCase()}</span>
                    <span style={{ flex: 1 }}>{c.summary}</span>
                  </div>
                ))}
              </div>
            )}
            {families.length === 0 ? (
              <div className="clmCard">
                <p className="clmSub" style={{ margin: 0 }}>
                  No contract families created yet. Link an MSA with its child SOWs, DPAs, and Amendments to detect
                  cross-document precedence conflicts automatically.
                </p>
              </div>
            ) : (
              families.map((f) => (
                <div className="clmCard" key={f.id}>
                  <div className="clmCardHead">
                    <strong>{f.name}</strong>
                    <span className="clmPill info">{f.memberCount} document(s)</span>
                  </div>
                  <div className="clmSub">Counterparty: {f.counterparty || "—"}</div>
                </div>
              ))
            )}
          </div>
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
                    <span className="clmPill ok">Verified citations: {copilotRes.citations?.length || 0}</span>
                    <span className={`clmPill ${copilotRes.leakBlocked ? "high" : "ok"}`}>
                      Leak guard: {copilotRes.leakBlocked ? "Blocked" : "Clean"}
                    </span>
                  </div>
                  <CitationLinks citations={copilotRes.citations} />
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
                          <span className="clmPill neutral">Risk {r.overallRiskScore}/100</span>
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
                    placeholder="Which contracts auto-renew or specify Delaware law?"
                  />
                  <button className="outline" disabled={busy || !qaQ.trim()}>Ask Portfolio</button>
                </div>
                {qaRes && (
                  <div className="clmScrollFeed" style={{ whiteSpace: "pre-wrap", fontSize: 12.5 }}>
                    {qaRes.answer}
                    <CitationLinks citations={qaRes.citations} />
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
