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
import { PendingEdit, response, useDesk } from "./ui.jsx";
import { taskRoute } from "./navigation.js";
import { accountLabel, matterReference, riskBand, valueSourceLabel } from "./insights-data.js";
import { riskLayout } from "./risk-layout.js";
import EvidenceGroups from "./review-exceptions.jsx";
import "./portfolio.css";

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

function RiskScatterPlot({ points: contracts, openDoc }) {
  const [focused, setFocused] = useState(null);
  const [active, setActive] = useState(0);
  const [compact, setCompact] = useState(() => globalThis.innerWidth <= 720);
  useEffect(() => {
    const phone = matchMedia("(max-width: 720px)");
    const resize = () => setCompact(phone.matches);
    phone.addEventListener("change", resize);
    return () => phone.removeEventListener("change", resize);
  }, []);
  const { W, H, pad, innerW, innerH, maxVal, splitX, splitY, radius, markers, points } = riskLayout(contracts, compact);
  if (!points.length) {
    return <div className="clmSub">No contracts have both a risk score and a value to plot.</div>;
  }
  const maximum = maxVal.toLocaleString("en-US", {
    style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2,
  });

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
        <text x={splitX} y={H - 8} fontSize="10" fill="#647188" textAnchor="middle">$100K</text>
        <text x={pad.l + innerW} y={H - 8} fontSize="10" fill="#647188" textAnchor="end">
          {maximum}
        </text>
        <g stroke="#8d9eb4" strokeWidth="1" pointerEvents="none">
          {markers.map(({ x, y, cx, cy }, i) => (
            <line key={points[i].docId} x1={x} y1={y} x2={cx} y2={cy} />
          ))}
        </g>
        <g>
          {points.map((pt, idx) => {
            const meta = QUADRANT_META[pt.quadrant];
            const value = `${valueSourceLabel(pt.contractValueSource)} ${usd(pt.contractValueUsd)}`;
            const label = `${contractLabel(pt)} · ${value} · Risk ${pt.overallRiskScore}/100`;
            const { cx, cy } = markers[idx];
            return (
              <circle
                key={pt.docId}
                role="button"
                tabIndex={idx === Math.min(active, points.length - 1) ? 0 : -1}
                aria-label={`Open ${label}`}
                cx={cx}
                cy={cy}
                r={radius}
                fill={meta?.color ?? "#abb8cf"}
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
      <div className="clmSub">
        {points.length} of {contracts.length} contracts have both a score and value. The table includes all contracts.
        {" "}Scale changes at $100K. Lines connect offset dots to exact values.
      </div>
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
  }, [doc?.id, revision]);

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
                {map.points.some((p) => p.quadrant) && (
                  <span className="clmSub">Select a dot or use the arrow keys, then Enter to open.</span>
                )}
              </div>
              <RiskScatterPlot points={portfolio.riskMap.points} openDoc={openDoc} />
              <div className="clmTableWrap pfTable pfRiskTable">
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
                          <td data-label="Quadrant">
                            <span className={`clmPill ${qm?.pill || "neutral"}`}>{qm?.label || "Not plotted"}</span>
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
              <div className="clmTableWrap pfTable">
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
                            <td key={col.id} data-label={col.label} title={cell?.citation?.quote ? `Citation: "${cell.citation.quote}"` : ""}>
                              <div style={{ fontWeight: 500, marginBottom: 4 }}>{val}</div>
                              {cell?.contractValueSource && <div className="clmSub">{valueSourceLabel(cell.contractValueSource)}</div>}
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
