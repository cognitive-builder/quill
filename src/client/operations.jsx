import { useEffect, useState } from "react";
import { Modal, useDesk } from "./ui.jsx";

export default function OperationsModal({ initialTab = "obligations" }) {
  const { doc, toast, role } = useDesk();
  const [tab, setTab] = useState(initialTab);
  const [obsData, setObsData] = useState(null);
  const [roiData, setRoiData] = useState(null);
  const [provData, setProvData] = useState(null);
  const [whData, setWhData] = useState(null);
  const [whUrl, setWhUrl] = useState("https://hooks.example.com/quill");
  const [whLabel, setWhLabel] = useState("ERP / Slack Relay");
  const [busy, setBusy] = useState(false);

  async function refreshAll() {
    const [o, r, p, w] = await Promise.all([
      fetch("/api/v1/obligations").then((x) => x.json()),
      fetch("/api/v1/analytics/roi").then((x) => x.json()),
      fetch("/api/v1/provenance").then((x) => x.json()),
      fetch("/api/v1/webhooks").then((x) => x.json()),
    ]);
    setObsData(o);
    setRoiData(r.roi);
    setProvData(p);
    setWhData(w);
  }

  useEffect(() => {
    refreshAll().catch(() => {});
  }, [doc.id]);

  async function extractForCurrentDoc() {
    setBusy(true);
    try {
      const res = await fetch("/api/v1/obligations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "extract", docId: doc.id }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Extraction failed");
      await refreshAll();
      toast(`Extracted ${data.extracted.length} obligation(s) & scheduled renewal watch`);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleObligation(obligationId, status) {
    const res = await fetch("/api/v1/obligations", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "update", obligationId, status }),
    });
    if (res.ok) {
      await refreshAll();
      toast(`Obligation marked ${status}`);
    }
  }

  async function registerWebhook(e) {
    e.preventDefault();
    if (!whUrl.trim()) return;
    setBusy(true);
    try {
      const res = await fetch("/api/v1/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "create", url: whUrl.trim(), label: whLabel.trim() }),
      });
      const data = await res.json();
      if (!res.ok) throw Error(data.error || "Webhook registration failed");
      await refreshAll();
      toast(`Registered signed webhook "${data.subscription.label}"`);
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Renewals, Legal Ops ROI, Provenance & Ecosystem" wide>
      <div className="form">
        <div className="row" style={{ gap: 6, flexWrap: "wrap", marginBottom: 8 }}>
          {[
            ["obligations", "Obligations & Renewals"],
            ["roi", "Legal Ops ROI"],
            ["provenance", "Hash-Chained Provenance"],
            ["ecosystem", "API, Webhooks & MCP"],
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

        {tab === "obligations" && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <strong>Post-Signature Obligations &amp; &ldquo;In Time to Say No&rdquo; Alerts</strong>
              <button
                type="button"
                className="primary"
                disabled={busy || role === "viewer"}
                onClick={extractForCurrentDoc}
              >
                Extract &amp; Schedule Watch for Current Doc
              </button>
            </div>
            {obsData?.alerts?.length > 0 && (
              <div className="card">
                <strong>Active Standing Alerts ({obsData.alerts.length})</strong>
                <ul style={{ margin: "6px 0 0 18px", fontSize: 13 }}>
                  {obsData.alerts.map((a) => (
                    <li key={a.id}>
                      <strong>[{a.urgency.toUpperCase()}]</strong> {a.message}
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {obsData?.monthlyCommitments?.length > 0 && (
              <div className="card">
                <strong>Monthly Renewal Commitments</strong>
                <ul style={{ margin: "6px 0 0 18px", fontSize: 13 }}>
                  {obsData.monthlyCommitments.map((m) => (
                    <li key={m.month}>
                      <code>{m.month}</code>: ${m.totalCommitmentUsd.toLocaleString("en-US")} across {m.renewalCount}{" "}
                      renewal(s) ({m.autoRenewalCount} auto-renew)
                    </li>
                  ))}
                </ul>
              </div>
            )}
            <div className="card">
              <strong>Tracked Obligations ({obsData?.obligations?.length || 0})</strong>
              {!obsData?.obligations?.length ? (
                <p style={{ margin: "6px 0" }}>
                  Activate a contract or click &ldquo;Extract &amp; Schedule Watch&rdquo; to populate obligations.
                </p>
              ) : (
                <div style={{ display: "grid", gap: 8, marginTop: 8 }}>
                  {obsData.obligations.map((o) => (
                    <div
                      key={o.id}
                      style={{
                        borderTop: "1px solid var(--line)",
                        paddingTop: 6,
                        display: "flex",
                        justifyContent: "space-between",
                        gap: 8,
                        alignItems: "center",
                      }}
                    >
                      <div style={{ fontSize: 13 }}>
                        <strong>{o.title}</strong> · <code>{o.category}</code> · Due {o.dueDate}
                        <div style={{ opacity: 0.85 }}>{o.summary}</div>
                      </div>
                      {role !== "viewer" && (
                        <button
                          type="button"
                          className="outline"
                          onClick={() => toggleObligation(o.id, o.status === "completed" ? "open" : "completed")}
                        >
                          {o.status === "completed" ? "Reopen" : "Complete"}
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "roi" && roiData && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="card">
              <strong>Baseline-Anchored Legal Ops ROI (Derived Strictly from Workspace Records)</strong>
              <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))", gap: 8, marginTop: 8 }}>
                <div>
                  <div style={{ fontSize: 12, opacity: 0.75 }}>Avg Cycle</div>
                  <strong>{roiData.turnaround.avgCycleDays}d</strong> (vs {roiData.baselineCycleDays}d baseline)
                </div>
                <div>
                  <div style={{ fontSize: 12, opacity: 0.75 }}>SLA Compliance</div>
                  <strong>{roiData.turnaround.slaCompliancePct}%</strong>
                </div>
                <div>
                  <div style={{ fontSize: 12, opacity: 0.75 }}>Within Playbook</div>
                  <strong>{roiData.playbookAdherence.withinPlaybookPct}%</strong>
                </div>
                <div>
                  <div style={{ fontSize: 12, opacity: 0.75 }}>Self-Service Deflection</div>
                  <strong>{roiData.deflectionRatePct}%</strong> ({roiData.totals.selfServiceDeflected}/
                  {roiData.totals.intakeSessions})
                </div>
              </div>
            </div>
            <div className="card">
              <strong>BU × Clause Family Deviation Heatmap</strong>
              <div style={{ overflowX: "auto", marginTop: 8 }}>
                <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 12 }}>
                  <thead>
                    <tr style={{ textAlign: "left", borderBottom: "1px solid var(--line)" }}>
                      <th style={{ padding: 6 }}>Business Unit</th>
                      {roiData.clauseFamilies.map((cf) => (
                        <th key={cf} style={{ padding: 6 }}>
                          {cf}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {roiData.heatmap.map((row) => (
                      <tr key={row.buId} style={{ borderBottom: "1px solid var(--line)" }}>
                        <td style={{ padding: 6, fontWeight: 600 }}>
                          {row.buName} ({row.contractCount})
                        </td>
                        {roiData.clauseFamilies.map((cf) => {
                          const cell = row.clauses[cf];
                          return (
                            <td key={cf} style={{ padding: 6 }}>
                              {cell.total ? `${cell.deviations}/${cell.total} (${cell.avgRisk})` : "—"}
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        )}

        {tab === "provenance" && provData && (
          <div style={{ display: "grid", gap: 10 }}>
            <div className="row" style={{ justifyContent: "space-between", flexWrap: "wrap", gap: 8 }}>
              <strong>
                SHA-256 Chain Status:{" "}
                <span style={{ color: provData.verification.valid ? "#15803d" : "#b91c1c" }}>
                  {provData.verification.valid ? "VERIFIED" : "TAMPERED"}
                </span>{" "}
                ({provData.verification.checkedCount} entries)
              </strong>
              <a className="btn outline" href="/api/v1/provenance?format=markdown" download="quill-provenance.md">
                Export Markdown Audit
              </a>
            </div>
            <div className="card" style={{ maxHeight: 320, overflowY: "auto", fontSize: 12 }}>
              {provData.entries.length === 0 ? (
                <p>No provenance entries sealed yet. Run Copilot, Approvals, Lifecycle transitions, or MCP calls.</p>
              ) : (
                [...provData.entries].reverse().map((e) => (
                  <div key={e.id} style={{ borderBottom: "1px solid var(--line)", padding: "6px 0" }}>
                    <strong>
                      #{e.seq} {e.eventType}
                    </strong>{" "}
                    · {e.actor} · <code>{e.model}</code> · <code>{e.hash.slice(0, 14)}…</code>
                    <div style={{ opacity: 0.85 }}>{e.outputSummary}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        )}

        {tab === "ecosystem" && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="card">
              <strong>Native Model Context Protocol (MCP) Server</strong>
              <p style={{ margin: "6px 0", fontSize: 13 }}>
                Streamable HTTP endpoint: <code>POST /mcp</code> · Stdio CLI: <code>node src/server/mcp.js</code>
              </p>
              <div style={{ fontSize: 12, opacity: 0.85 }}>
                Tools: <code>quill_check_consistency</code>, <code>quill_check_hygiene</code>,{" "}
                <code>quill_evaluate_playbook</code>, <code>quill_brief_qa</code>,{" "}
                <code>quill_matrix_extract</code>, <code>quill_prefill_workflow</code>,{" "}
                <code>quill_verify_provenance</code>
              </div>
            </div>
            <form onSubmit={registerWebhook} className="card" style={{ display: "grid", gap: 8 }}>
              <strong>HMAC-SHA256 Signed Lifecycle Webhooks (/api/v1/webhooks)</strong>
              <div className="row" style={{ gap: 8, flexWrap: "wrap" }}>
                <input
                  value={whLabel}
                  onChange={(e) => setWhLabel(e.target.value)}
                  placeholder="Label"
                  style={{ width: 160 }}
                />
                <input
                  value={whUrl}
                  onChange={(e) => setWhUrl(e.target.value)}
                  placeholder="https://hooks.example.com/quill"
                  style={{ flex: 1, minWidth: 220 }}
                />
                <button className="primary" disabled={busy || role === "viewer"}>
                  Register Webhook
                </button>
              </div>
              {whData?.subscriptions?.length > 0 && (
                <ul style={{ margin: "6px 0 0 18px", fontSize: 12 }}>
                  {whData.subscriptions.map((s) => (
                    <li key={s.id}>
                      <strong>{s.label}</strong> ({s.url}) · secret <code>{s.secretHint}</code> ·{" "}
                      {s.events.join(", ")}
                    </li>
                  ))}
                </ul>
              )}
            </form>
          </div>
        )}
      </div>
    </Modal>
  );
}
