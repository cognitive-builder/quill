import { useEffect, useState } from "react";
import { Modal, useDesk } from "./ui.jsx";

export default function PortfolioModal({ initialTab = "risk" }) {
  const { doc, load, close, toast, role } = useDesk();
  const [tab, setTab] = useState(initialTab);
  const [portfolio, setPortfolio] = useState(null);
  const [matrices, setMatrices] = useState([]);
  const [activeMatrixId, setActiveMatrixId] = useState("");
  const [families, setFamilies] = useState([]);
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

  async function refreshAll() {
    const [p, m, f, mem] = await Promise.all([
      fetch("/api/portfolio").then((r) => r.json()),
      fetch("/api/matrix").then((r) => r.json()),
      fetch(`/api/families?id=${encodeURIComponent(doc.id)}`).then((r) => r.json()),
      fetch("/api/memory").then((r) => r.json()),
    ]);
    setPortfolio(p);
    setMatrices(m.matrices || []);
    if (!activeMatrixId && m.matrices?.length) setActiveMatrixId(m.matrices[0].id);
    setFamilies(f.families || []);
    setPrecedence(f.precedence || null);
    setMemoryData(mem);
  }

  useEffect(() => {
    refreshAll().catch(() => {});
  }, [doc.id]);

  async function createNewMatrix() {
    setBusy(true);
    try {
      const res = await fetch("/api/matrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "create", name: newMatrixName || "Portfolio Matrix" }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Failed to create matrix");
      setActiveMatrixId(data.matrix.id);
      await refreshAll();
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
      const res = await fetch("/api/matrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "audit", matrixId, docId, columnId, status }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Audit failed");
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
      const res = await fetch("/api/matrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "rerun", matrixId }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Re-run failed");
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
    if (!familyName.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/families", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "create",
          name: familyName.trim(),
          counterparty: familyParty.trim(),
          members: [{ docId: doc.id, docType: "msa" }],
        }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Failed to create family");
      setFamilyName("");
      setFamilyParty("");
      await refreshAll();
      toast(`Created family "${data.family.name}"`);
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function runSearch(e) {
    e.preventDefault();
    const res = await fetch(`/api/search?q=${encodeURIComponent(searchQ)}`).then((r) => r.json());
    setSearchRes(res);
  }

  async function runPortfolioQa(e) {
    e.preventDefault();
    if (!qaQ.trim()) return;
    const res = await fetch("/api/portfolio/qa", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question: qaQ }),
    }).then((r) => r.json());
    setQaRes(res);
  }

  async function runCopilot(e) {
    e.preventDefault();
    if (!copilotQ.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/copilot", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          question: copilotQ,
          docId: doc.id,
          audience: copilotAudience,
        }),
      }).then((r) => r.json());
      setCopilotRes(res);
    } finally {
      setBusy(false);
    }
  }

  async function resetMemory(counterparty) {
    const res = await fetch("/api/memory", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "reset", counterparty }),
    });
    if (res.ok) {
      await refreshAll();
      toast(`Reset memory for ${counterparty}`);
    }
  }

  const activeMatrix = matrices.find((m) => m.id === activeMatrixId) || matrices[0] || null;

  return (
    <Modal title="Portfolio, Matrix & Deal Desk Copilot" wide>
      <div className="form">
        <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          {[
            ["risk", "Horizon & Risk Map"],
            ["matrix", "Tabular Matrix"],
            ["families", "Contract Families"],
            ["memory", "Memory & Playbook Gaps"],
            ["copilot", "Search & Copilot"],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={tab === key ? "primary" : "outline"}
              onClick={() => setTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {tab === "risk" && portfolio && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="card">
              <strong>Horizon Morning Brief</strong>
              <p style={{ margin: "6px 0" }}>{portfolio.horizon.headline}</p>
              {portfolio.horizon.urgent.length > 0 && (
                <ul style={{ margin: "6px 0 0 18px" }}>
                  {portfolio.horizon.urgent.map((u, idx) => (
                    <li key={idx}>
                      <strong>[{u.priority.toUpperCase()}]</strong> {u.title}: {u.summary}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card">
              <strong>
                Portfolio Risk Map ({portfolio.riskMap.totalContracts} contract(s) · Avg Risk{" "}
                {portfolio.riskMap.averageRiskScore}/100 · Exposure $
                {(portfolio.riskMap.totalEstimatedExposureUsd || 0).toLocaleString("en-US")})
              </strong>
              <div style={{ overflowX: "auto", marginTop: 8 }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "1px solid var(--line)" }}>
                      <th style={{ padding: 6 }}>Contract</th>
                      <th style={{ padding: 6 }}>State</th>
                      <th style={{ padding: 6 }}>Value</th>
                      <th style={{ padding: 6 }}>Risk</th>
                      <th style={{ padding: 6 }}>Quadrant</th>
                      <th style={{ padding: 6 }} />
                    </tr>
                  </thead>
                  <tbody>
                    {portfolio.riskMap.points.map((pt) => (
                      <tr key={pt.docId} style={{ borderBottom: "1px solid var(--line)" }}>
                        <td style={{ padding: 6 }}>{pt.title}</td>
                        <td style={{ padding: 6 }}>{pt.lifecycleState}</td>
                        <td style={{ padding: 6 }}>${pt.contractValueUsd.toLocaleString("en-US")}</td>
                        <td style={{ padding: 6 }}>{pt.overallRiskScore}/100</td>
                        <td style={{ padding: 6 }}>{pt.quadrant}</td>
                        <td style={{ padding: 6 }}>
                          <button
                            type="button"
                            className="outline"
                            onClick={() => {
                              load(pt.docId);
                              close();
                            }}
                          >
                            Open
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === "matrix" && (
          <div style={{ display: "grid", gap: 10 }}>
            <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <input
                value={newMatrixName}
                onChange={(e) => setNewMatrixName(e.target.value)}
                placeholder="New matrix name"
                style={{ flex: 1, minWidth: 200 }}
              />
              <button type="button" className="primary" disabled={busy || role === "viewer"} onClick={createNewMatrix}>
                Build Matrix Across Workspace
              </button>
              {activeMatrix && (
                <>
                  <button
                    type="button"
                    className="outline"
                    disabled={busy || role === "viewer"}
                    onClick={() => rerunActiveMatrix(activeMatrix.id)}
                  >
                    Re-run All (Preserve Locked)
                  </button>
                  <a
                    className="btn outline"
                    href={`/api/matrix?matrixId=${encodeURIComponent(activeMatrix.id)}&format=csv`}
                    download
                  >
                    Export CSV
                  </a>
                </>
              )}
            </div>
            {activeMatrix ? (
              <div style={{ overflowX: "auto" }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "1px solid var(--line)" }}>
                      <th style={{ padding: 6 }}>Matter</th>
                      {activeMatrix.columns.map((c) => (
                        <th key={c.id} style={{ padding: 6 }}>
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeMatrix.rows.map((row) => (
                      <tr key={row.docId} style={{ borderBottom: "1px solid var(--line)" }}>
                        <td style={{ padding: 6, fontWeight: 600 }}>{row.matter}</td>
                        {activeMatrix.columns.map((col) => {
                          const cell = row.cells?.[col.id];
                          const val = Array.isArray(cell?.value)
                            ? cell.value.join(", ") || "—"
                            : cell?.value == null
                              ? "—"
                              : String(cell.value);
                          return (
                            <td key={col.id} style={{ padding: 6, verticalAlign: "top" }}>
                              <div>{val}</div>
                              <div style={{ fontSize: 11, opacity: 0.75 }}>
                                {cell?.status || "extracted"}
                                {role !== "viewer" && (
                                  <>
                                    {" · "}
                                    <button
                                      type="button"
                                      className="blueText"
                                      onClick={() =>
                                        auditCell(
                                          activeMatrix.id,
                                          row.docId,
                                          col.id,
                                          cell?.status === "locked" ? "flagged" : "locked",
                                        )
                                      }
                                    >
                                      {cell?.status === "locked" ? "Flag" : "Lock"}
                                    </button>
                                  </>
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
              <p>No matrix yet. Click &ldquo;Build Matrix Across Workspace&rdquo; to extract typed fields with verified citations.</p>
            )}
          </div>
        )}

        {tab === "families" && (
          <div style={{ display: "grid", gap: 10 }}>
            <form onSubmit={createNewFamily} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <input
                value={familyName}
                onChange={(e) => setFamilyName(e.target.value)}
                placeholder="Family name (e.g., Northstar Cloud Master Family)"
                style={{ flex: 1, minWidth: 220 }}
              />
              <input
                value={familyParty}
                onChange={(e) => setFamilyParty(e.target.value)}
                placeholder="Counterparty"
                style={{ width: 180 }}
              />
              <button className="primary" disabled={busy || role === "viewer" || !familyName.trim()}>
                Create Family with Current Doc
              </button>
            </form>
            {precedence && (
              <div className="card">
                <strong>Current Doc Precedence ({precedence.familyName})</strong>
                <p style={{ margin: "6px 0" }}>
                  Role: <code>{precedence.docType}</code> · Ancestors: {precedence.ancestors.length} · Conflicts:{" "}
                  {precedence.conflicts.length}
                </p>
                {precedence.conflicts.map((c, idx) => (
                  <p key={idx} style={{ color: "#b91c1c", margin: "4px 0" }}>
                    [{c.severity.toUpperCase()}] {c.summary}
                  </p>
                ))}
              </div>
            )}
            {families.map((f) => (
              <div className="card" key={f.id}>
                <strong>
                  {f.name} ({f.memberCount} doc(s))
                </strong>
                <div style={{ fontSize: 13, marginTop: 4 }}>Counterparty: {f.counterparty || "—"}</div>
              </div>
            ))}
          </div>
        )}

        {tab === "memory" && memoryData && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="card">
              <strong>
                Weekly Playbook Gap Report ({memoryData.gapReport.gapCount} gap(s) across{" "}
                {memoryData.gapReport.totalMattersAnalyzed} matter(s))
              </strong>
              {memoryData.gapReport.gaps.length === 0 ? (
                <p style={{ margin: "6px 0" }}>No playbook gaps detected in the current window.</p>
              ) : (
                <ul style={{ margin: "6px 0 0 18px" }}>
                  {memoryData.gapReport.gaps.map((g, i) => (
                    <li key={i}>
                      <strong>[{g.severity.toUpperCase()}] {g.topic}</strong> ({g.frequency}x) — {g.suggestedPlaybookUpdate}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="card">
              <strong>Inspectable Institutional Memory (Counterparty Profiles)</strong>
              {Object.values(memoryData.memory.counterparties || {}).map((cp) => (
                <div key={cp.key} style={{ borderTop: "1px solid var(--line)", paddingTop: 8, marginTop: 8 }}>
                  <div className="row" style={{ justifyContent: "space-between" }}>
                    <strong>{cp.name}</strong>
                    {role !== "viewer" && (
                      <button type="button" className="outline" onClick={() => resetMemory(cp.name)}>
                        Reset Memory
                      </button>
                    )}
                  </div>
                  <div style={{ fontSize: 12, opacity: 0.8 }}>{cp.notes}</div>
                  <ul style={{ margin: "4px 0 0 18px", fontSize: 12 }}>
                    {(cp.knownPositions || []).map((p, idx) => (
                      <li key={idx}>
                        <code>{p.topic}</code> ({p.concessionTier}): {p.stance}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}

        {tab === "copilot" && (
          <div style={{ display: "grid", gap: 12 }}>
            <form onSubmit={runCopilot} className="card" style={{ display: "grid", gap: 8 }}>
              <strong>Deal Desk Copilot (Read-Only · Verified Citations · Glass-Box Trace)</strong>
              <div className="row" style={{ gap: 8 }}>
                <input
                  value={copilotQ}
                  onChange={(e) => setCopilotQ(e.target.value)}
                  placeholder="Ask Deal Desk Copilot about risk, hygiene, family conflicts, or memory..."
                  style={{ flex: 1 }}
                />
                <select value={copilotAudience} onChange={(e) => setCopilotAudience(e.target.value)}>
                  <option value="internal">Internal</option>
                  <option value="external">External (Leak-Guarded)</option>
                </select>
                <button className="primary" disabled={busy}>
                  Run Copilot
                </button>
              </div>
              {copilotRes && (
                <div style={{ fontSize: 13 }}>
                  <div style={{ whiteSpace: "pre-wrap", marginBottom: 6 }}>{copilotRes.answer}</div>
                  <div style={{ fontSize: 12, opacity: 0.8 }}>
                    Mode: <code>{copilotRes.mode}</code> · Steps: {copilotRes.stepsUsed}/{copilotRes.stepBudget} ·
                    Verified citations: {copilotRes.citations?.length || 0} · Leak blocked:{" "}
                    {copilotRes.leakBlocked ? "yes" : "no"}
                  </div>
                  {copilotRes.trace?.length > 0 && (
                    <ul style={{ margin: "6px 0 0 18px", fontSize: 12 }}>
                      {copilotRes.trace.map((t) => (
                        <li key={t.step}>
                          Step {t.step} <code>{t.tool}</code>: {t.summary}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
            </form>

            <form onSubmit={runSearch} className="card" style={{ display: "grid", gap: 8 }}>
              <strong>Faceted Repository Search (Cmd+K)</strong>
              <div className="row" style={{ gap: 8 }}>
                <input
                  value={searchQ}
                  onChange={(e) => setSearchQ(e.target.value)}
                  placeholder="Search clauses, liability caps, indemnity, governing law..."
                  style={{ flex: 1 }}
                />
                <button className="outline">Search</button>
              </div>
              {searchRes && (
                <div style={{ fontSize: 12 }}>
                  Found {searchRes.total} match(es)
                  {searchRes.results.map((r) => (
                    <div key={r.docId} style={{ marginTop: 6 }}>
                      <strong>{r.title}</strong> (Risk {r.overallRiskScore}/100):{" "}
                      <em>{r.citation?.quote || "—"}</em>
                    </div>
                  ))}
                </div>
              )}
            </form>

            <form onSubmit={runPortfolioQa} className="card" style={{ display: "grid", gap: 8 }}>
              <strong>Multi-Document Cited Q&amp;A</strong>
              <div className="row" style={{ gap: 8 }}>
                <input
                  value={qaQ}
                  onChange={(e) => setQaQ(e.target.value)}
                  placeholder="Which contracts auto-renew or specify Delaware law?"
                  style={{ flex: 1 }}
                />
                <button className="outline">Ask Portfolio</button>
              </div>
              {qaRes && <div style={{ whiteSpace: "pre-wrap", fontSize: 12 }}>{qaRes.answer}</div>}
            </form>
          </div>
        )}
      </div>
    </Modal>
  );
}
