import { useEffect, useState } from "react";
import { CalendarClock, BarChart3, ShieldCheck, Webhook, Download, Check, Terminal } from "lucide-react";
import { Modal, useDesk } from "./ui.jsx";

const CLAUSE_LABELS = {
  liability: "Liability",
  indemnity: "Indemnity",
  ownership: "IP Rights",
  data_protection: "Data Privacy",
  confidentiality: "Confidentiality",
  payment: "Payment",
  renewal: "Renewal",
  law: "Gov. Law",
};

const MCP_TOOL_NAMES = [
  "quill_check_consistency",
  "quill_check_hygiene",
  "quill_evaluate_playbook",
  "quill_brief_qa",
  "quill_matrix_extract",
  "quill_prefill_workflow",
  "quill_verify_provenance",
];

function heatmapTone(cell) {
  if (!cell || !cell.total) return "empty";
  if (cell.walkAways > 0 || cell.avgRisk >= 75) return "high";
  if (cell.deviations > 0 || cell.avgRisk >= 50) return "med";
  return "low";
}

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
      <div className="clmWrap">
        <div className="clmTabs" role="tablist">
          {[
            ["obligations", "Obligations & Renewals", CalendarClock, obsData?.obligations?.length || null],
            ["roi", "Legal Ops ROI", BarChart3, null],
            ["provenance", "Hash-Chained Provenance", ShieldCheck, provData?.entries?.length || null],
            ["ecosystem", "API, Webhooks & MCP", Webhook, whData?.subscriptions?.length || null],
          ].map(([key, label, TabIcon, badge]) => (
            <button key={key} type="button" role="tab" aria-selected={tab === key} onClick={() => setTab(key)}>
              <TabIcon size={14} />
              {label}
              {badge !== null && <span className="clmTabBadge">{badge}</span>}
            </button>
          ))}
        </div>

        {tab === "obligations" && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>Post-Signature Obligations &amp; &ldquo;In Time to Say No&rdquo; Alerts</strong>
                <button
                  type="button"
                  className="primary"
                  disabled={busy || role === "viewer"}
                  onClick={extractForCurrentDoc}
                >
                  <CalendarClock size={14} /> Extract &amp; Schedule Watch for Current Doc
                </button>
              </div>
              <p className="clmSub" style={{ margin: 0 }}>
                Automatically extracts auto-renewal opt-out dates, payment terms, breach notice SLAs, compliance audits,
                and exit duties — scheduling durable timers in <code>WorkflowRuntime</code>.
              </p>
            </div>

            {obsData?.alerts?.length > 0 && (
              <div className="clmCard">
                <div className="clmCardHead">
                  <strong>Active Standing Alerts</strong>
                  <span className="clmPill high">{obsData.alerts.length} triggered</span>
                </div>
                <div className="clmScrollFeed">
                  {obsData.alerts.map((a) => (
                    <div className="clmFeedRow" key={a.id}>
                      <span className={`clmPill ${a.urgency === "critical" ? "critical" : "warning"}`}>
                        {a.urgency.toUpperCase()}
                      </span>
                      <span style={{ flex: 1 }}>{a.message}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {obsData?.monthlyCommitments?.length > 0 && (
              <div className="clmCard">
                <div className="clmCardHead">
                  <strong>Monthly Renewal Commitments</strong>
                </div>
                <div className="clmKpiGrid">
                  {obsData.monthlyCommitments.map((m) => (
                    <div className="clmKpi" key={m.month}>
                      <small>{m.month}</small>
                      <div className="kpiVal">${m.totalCommitmentUsd.toLocaleString("en-US")}</div>
                      <span className="kpiMeta">
                        {m.renewalCount} renewal(s) · {m.autoRenewalCount} auto-renew
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Tracked Obligations</strong>
                <span className="clmPill neutral">{obsData?.obligations?.length || 0} item(s)</span>
              </div>
              {!obsData?.obligations?.length ? (
                <p className="clmSub" style={{ margin: 0 }}>
                  Activate a contract or click <strong>Extract &amp; Schedule Watch</strong> above to populate
                  post-signature obligations and durable renewal timers.
                </p>
              ) : (
                <div style={{ display: "grid", gap: 8 }}>
                  {obsData.obligations.map((o) => (
                    <div className="clmFeedRow" key={o.id}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong>{o.title}</strong>
                          <span className="clmPill info">{o.category}</span>
                          <span className={`clmPill ${o.status === "completed" ? "ok" : "warning"}`}>
                            Due {o.dueDate}
                          </span>
                        </div>
                        <div className="clmSub" style={{ marginTop: 3 }}>{o.summary}</div>
                      </div>
                      {role !== "viewer" && (
                        <button
                          type="button"
                          className="outline"
                          style={{ padding: "5px 10px", fontSize: 12 }}
                          onClick={() => toggleObligation(o.id, o.status === "completed" ? "open" : "completed")}
                        >
                          <Check size={13} /> {o.status === "completed" ? "Reopen" : "Complete"}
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
          <div style={{ display: "grid", gap: 14 }}>
            <div className="clmKpiGrid">
              <div className="clmKpi blue">
                <small>Avg Turnaround Cycle</small>
                <div className="kpiVal">{roiData.turnaround.avgCycleDays}d</div>
                <span className="kpiMeta">vs {roiData.baselineCycleDays}d baseline</span>
              </div>
              <div className={`clmKpi ${roiData.turnaround.slaCompliancePct >= 85 ? "emerald" : "amber"}`}>
                <small>BU SLA Compliance</small>
                <div className="kpiVal">{roiData.turnaround.slaCompliancePct}%</div>
                <div className="clmBarTrack" style={{ marginTop: 4 }}>
                  <div
                    className={`clmBarFill ${roiData.turnaround.slaCompliancePct >= 85 ? "emerald" : "amber"}`}
                    style={{ width: `${Math.max(4, roiData.turnaround.slaCompliancePct)}%` }}
                  />
                </div>
              </div>
              <div className={`clmKpi ${roiData.playbookAdherence.withinPlaybookPct >= 75 ? "emerald" : roiData.playbookAdherence.withinPlaybookPct >= 45 ? "amber" : "rose"}`}>
                <small>Within Playbook</small>
                <div className="kpiVal">{roiData.playbookAdherence.withinPlaybookPct}%</div>
                <div className="clmBarTrack" style={{ marginTop: 4 }}>
                  <div
                    className={`clmBarFill ${
                      roiData.playbookAdherence.withinPlaybookPct >= 75
                        ? "emerald"
                        : roiData.playbookAdherence.withinPlaybookPct >= 45
                          ? "amber"
                          : "rose"
                    }`}
                    style={{ width: `${Math.max(4, roiData.playbookAdherence.withinPlaybookPct)}%` }}
                  />
                </div>
              </div>
              <div className="clmKpi">
                <small>Self-Service Deflection</small>
                <div className="kpiVal">{roiData.deflectionRatePct}%</div>
                <span className="kpiMeta">
                  {roiData.totals.selfServiceDeflected}/{roiData.totals.intakeSessions} intake session(s)
                </span>
              </div>
            </div>

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>BU × Clause Family Deviation Heatmap</strong>
                <span className="clmSub">Deviations / Total (Avg Risk Score) — derived strictly from workspace records</span>
              </div>
              <div className="clmTableWrap">
                <table className="clmTable">
                  <thead>
                    <tr>
                      <th>Business Unit</th>
                      {roiData.clauseFamilies.map((cf) => (
                        <th key={cf} style={{ textAlign: "center" }}>
                          {CLAUSE_LABELS[cf] || cf}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {roiData.heatmap.map((row) => (
                      <tr key={row.buId}>
                        <td style={{ fontWeight: 600, whiteSpace: "nowrap" }}>
                          {row.buName} <span className="clmPill neutral">{row.contractCount}</span>
                        </td>
                        {roiData.clauseFamilies.map((cf) => {
                          const cell = row.clauses[cf];
                          const tone = heatmapTone(cell);
                          return (
                            <td key={cf} style={{ textAlign: "center" }}>
                              <span className={`hmCell ${tone}`}>
                                {cell.total ? (
                                  <>
                                    <span>
                                      {cell.deviations}/{cell.total}
                                    </span>
                                    <small>risk {cell.avgRisk}</small>
                                  </>
                                ) : (
                                  "—"
                                )}
                              </span>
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
          <div style={{ display: "grid", gap: 12 }}>
            <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>
                  <ShieldCheck size={16} /> SHA-256 Tamper-Evident Provenance Chain
                </strong>
                <div className="row" style={{ gap: 8 }}>
                  <span className={`clmPill ${provData.verification.valid ? "ok" : "critical"}`}>
                    {provData.verification.valid ? "CHAIN VERIFIED" : "TAMPER DETECTED"} ·{" "}
                    {provData.verification.checkedCount} entries
                  </span>
                  <a className="btn outline" href="/api/v1/provenance?format=markdown" download="quill-provenance.md">
                    <Download size={14} /> Export Markdown Audit
                  </a>
                </div>
              </div>
              {provData.verification.headHash && (
                <div className="clmSub">
                  Head digest: <code className="hashChip">{provData.verification.headHash}</code>
                </div>
              )}
            </div>

            <div className="clmCard">
              {provData.entries.length === 0 ? (
                <p className="clmSub" style={{ margin: 0 }}>
                  No provenance entries sealed yet. Run Copilot, Approvals, Lifecycle transitions, or MCP calls.
                </p>
              ) : (
                <div className="clmScrollFeed" style={{ maxHeight: 340 }}>
                  {[...provData.entries].reverse().map((e) => (
                    <div className="clmFeedRow" key={e.id} style={{ alignItems: "flex-start" }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <span className="clmPill info">#{e.seq}</span>
                          <strong>{e.eventType}</strong>
                          <span className="clmPill neutral">{e.actor}</span>
                          <code className="hashChip">{e.model}</code>
                          <code className="hashChip">{e.hash.slice(0, 14)}…</code>
                        </div>
                        <div className="clmSub" style={{ marginTop: 4 }}>{e.outputSummary}</div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "ecosystem" && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>
                  <Terminal size={15} /> Native Model Context Protocol (MCP) Server
                </strong>
                <span className="clmPill ok">JSON-RPC 2.0 · Read-Only Verified Tools</span>
              </div>
              <p className="clmSub" style={{ margin: 0 }}>
                Streamable HTTP: <code className="hashChip">POST /api/mcp</code> (or{" "}
                <code className="hashChip">POST /mcp</code>) · Stdio CLI:{" "}
                <code className="hashChip">npm run mcp</code>
              </p>
              <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                {MCP_TOOL_NAMES.map((t) => (
                  <code className="hashChip" key={t}>
                    {t}
                  </code>
                ))}
              </div>
            </div>

            <form onSubmit={registerWebhook} className="clmCard">
              <div className="clmCardHead">
                <strong>
                  <Webhook size={15} /> HMAC-SHA256 Signed Lifecycle Webhooks
                </strong>
                <span className="clmSub">POST /api/v1/webhooks · SSRF-hardened</span>
              </div>
              <div className="clmInlineRow">
                <input
                  value={whLabel}
                  onChange={(e) => setWhLabel(e.target.value)}
                  placeholder="Webhook label"
                  style={{ flex: "0 1 190px" }}
                />
                <input
                  value={whUrl}
                  onChange={(e) => setWhUrl(e.target.value)}
                  placeholder="https://hooks.example.com/quill"
                />
                <button className="primary" disabled={busy || role === "viewer"}>
                  Register Webhook
                </button>
              </div>
              {whData?.subscriptions?.length > 0 && (
                <div style={{ display: "grid", gap: 6, marginTop: 4 }}>
                  {whData.subscriptions.map((s) => (
                    <div className="clmFeedRow" key={s.id}>
                      <div>
                        <strong>{s.label}</strong> · <code className="hashChip">{s.url}</code>
                        <div className="clmSub" style={{ marginTop: 2 }}>
                          Secret <code className="hashChip">{s.secretHint}</code> · Events: {s.events.join(", ")}
                        </div>
                      </div>
                      <span className={`clmPill ${s.active ? "ok" : "neutral"}`}>
                        {s.active ? "Active" : "Paused"}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </form>
          </div>
        )}
      </div>
    </Modal>
  );
}
