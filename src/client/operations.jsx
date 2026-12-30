import { useEffect, useState } from "react";
import { CalendarClock, BarChart3, ShieldCheck, Webhook, Download, Check, Terminal, MessageSquareText } from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import { taskRoute } from "./navigation.js";
import Assignment from "./assignment.jsx";
import { accountLabel } from "./insights-data.js";
import { mayDecide } from "../domain/assignments.js";
import StandingRulesPanel from "./standing-rules.jsx";
import CashFlowPanel from "./cash-flow.jsx";
import { OBLIGATION_CATEGORY_LABELS } from "../domain/obligations.js";
import NaturalLanguageReports from "./nl-reports.jsx";
import { CrmConnectionCard } from "./crm.jsx";

const CLAUSE_LABELS = {
  liability: "Liability",
  indemnity: "Indemnity",
  ownership: "IP Rights",
  data_protection: "Data Privacy",
  confidentiality: "Confidentiality",
  payment: "Payment",
  renewal: "Renewal",
  law: "Gov. Law",
  cure: "Cure",
  amendments: "Amendments",
  other: "Other",
};

const MCP_TOOL_NAMES = [
  "quill_check_consistency",
  "quill_check_hygiene",
  "quill_evaluate_playbook",
  "quill_review",
  "quill_brief_qa",
  "quill_cited_qa",
  "quill_lifecycle",
  "quill_matrix_extract",
  "quill_prefill_workflow",
  "quill_verify_provenance",
];

function displayDate(iso) {
  if (!iso) return "";
  const value = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? `${iso}T00:00:00Z` : iso;
  const parsed = Date.parse(value);
  if (!Number.isFinite(parsed)) return iso;
  return new Date(parsed).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function displayTextDates(text) {
  return String(text || "").replace(/\b(\d{4}-\d{2}-\d{2})\b/g, (_, iso) => displayDate(iso));
}

function displayMonth(ym) {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || "";
  return new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

const ENDPOINTS = {
  obligations: "/api/v1/obligations",
  roi: "/api/v1/analytics/roi",
  provenance: "/api/v1/provenance",
  ecosystem: "/api/v1/webhooks",
};

function heatmapTone(cell) {
  if (!cell || !cell.total) return "empty";
  if (cell.walkAways > 0 || cell.avgRisk >= 75) return "high";
  if (cell.deviations > 0 || cell.avgRisk >= 50) return "med";
  return "low";
}

function RateCard({ title, value, tone, children }) {
  return (
    <div className={`clmKpi ${value == null ? "" : tone}`}>
      <small>{title}</small>
      <div className="kpiVal">{value == null ? "—" : `${value}%`}</div>
      {value != null && (
        <div className="clmBarTrack" aria-hidden="true">
          <div className={`clmBarFill ${tone}`} style={{ width: `${value}%` }} />
        </div>
      )}
      <span className="kpiMeta">{children}</span>
    </div>
  );
}

function RoiSummary({ roi }) {
  const { turnaround, playbookAdherence, totals } = roi;
  const { avgCycleDays, slaCompliancePct, slaTracked, slaMet } = turnaround;
  const { withinPlaybookPct, withinPlaybookClauses, totalClausesEvaluated } = playbookAdherence;
  return (
    <>
      <div className="clmKpiGrid">
        <div className="clmKpi blue">
          <small>Avg Turnaround Cycle</small>
          <div className="kpiVal">{avgCycleDays == null ? "—" : `${avgCycleDays}d`}</div>
          <span className="kpiMeta">
            {slaTracked
              ? `${slaTracked} of ${totals.contracts} contracts have a recorded start and completion`
              : "No completed cycles with recorded dates"}
          </span>
        </div>
        <RateCard title="BU SLA compliance" value={slaCompliancePct} tone={slaCompliancePct >= 85 ? "emerald" : "amber"}>
          {slaTracked ? `${slaMet} of ${slaTracked} tracked cycles met the business-unit target` : "No tracked cycles"}
        </RateCard>
        <RateCard
          title="Playbook alignment"
          value={withinPlaybookPct}
          tone={withinPlaybookPct >= 75 ? "emerald" : withinPlaybookPct >= 45 ? "amber" : "rose"}
        >
          {totalClausesEvaluated
            ? `${withinPlaybookClauses} of ${totalClausesEvaluated} scored clauses are within policy`
            : "No scored clauses"}
        </RateCard>
        <RateCard title="Self-service deflection" value={roi.deflectionRatePct} tone="blue">
          {totals.intakeTracked
            ? `${totals.selfServiceDeflected} of ${totals.intakeTracked} recorded intake decisions routed to self-service`
            : "No recorded intake decisions"}
        </RateCard>
      </div>
      <p className="clmSub" style={{ margin: 0 }}>
        Turnaround and SLA use only contracts with a dated start and a recorded signature, execution or activation.
        Turnaround measures calendar days from the first transition (or creation) to the latest such milestone.
        SLA uses the business unit’s target in business days. Playbook alignment counts standard and first-fallback
        positions among currently scored clauses, excluding historical concessions.
        Deflection excludes unfinished intake sessions without a routing decision.
      </p>
    </>
  );
}

export default function OperationsPage() {
  const { route, navigate } = useDesk();
  const reports = route.view === "reports";
  const report = route.tab === "provenance" ? "provenance" : route.tab === "ask" ? "ask" : "roi";
  const tab = reports ? report : route.view === "admin" ? "ecosystem" : "obligations";

  return (
    <div className="clmWrap">
      {reports && (
        <div className="clmTabs" role="tablist" aria-label="Reports">
          {[
            ["roi", "Review outcomes", BarChart3],
            ["ask", "Ask a question", MessageSquareText],
            ["provenance", "Hash-Chained Provenance", ShieldCheck],
          ].map(([key, label, TabIcon]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={tab === key}
              onClick={() => navigate("reports", { tab: key })}
            >
              <TabIcon size={14} />
              {label}
            </button>
          ))}
        </div>
      )}
      <OperationsPanel key={`${tab}:${route.id}:${route.obligationId}:${route.filter}`} tab={tab} />
    </div>
  );
}

function ConfirmDate({ item, busy, update }) {
  const [date, setDate] = useState(item.dueDate || "");
  return (
    <form className="row" style={{ marginTop: 8, flexWrap: "wrap" }} onSubmit={(e) => {
      e.preventDefault();
      update(item.id, { dueDate: date });
    }}>
      <label className="clmSub">
        Confirm date{" "}
        <input type="date" required aria-label={`Confirm date · ${item.title}`} value={date}
          onChange={(e) => setDate(e.target.value)} disabled={busy} />
      </label>
      {date && date !== item.dueDate && (
        <button type="submit" className="outline" disabled={busy}>Confirm date</button>
      )}
    </form>
  );
}

function InvoiceDate({ item, busy, update }) {
  const [date, setDate] = useState(item.paymentStartDate || "");
  const label = item.paymentTrigger === "invoice receipt" ? "Invoice received" : "Invoice date";
  return (
    <form className="row" style={{ marginTop: 8, flexWrap: "wrap" }} onSubmit={(e) => {
      e.preventDefault();
      update(item.id, { paymentStartDate: date });
    }}>
      <label className="clmSub">
        {label}{" "}
        <input type="date" required aria-label={`${label} · ${item.title}`} value={date}
          onChange={(e) => setDate(e.target.value)} disabled={busy} />
      </label>
      {date && date !== item.paymentStartDate && <button type="submit" className="outline" disabled={busy}>Set date</button>}
    </form>
  );
}

function OperationsPanel({ tab }) {
  const desk = useDesk();
  const { doc, openDoc, toast, role, protectedMode, route, navigate } = desk;
  const target = tab === "obligations" && route.obligationId;
  const renewals = !target && route.filter === "renewals";
  const matter = tab === "obligations" && (target || route.filter === "matter");
  // Keep the matter-scoped payload when the URL already names the contract, so
  // protected assignment controls still receive that matter's accounts.
  const endpoint = tab === "ask" ? null
    : target && route.id ? `${ENDPOINTS[tab]}?docId=${encodeURIComponent(route.id)}`
    : target ? ENDPOINTS[tab]
    : matter ? `${ENDPOINTS[tab]}?docId=${encodeURIComponent(doc.id)}`
    : protectedMode && !renewals && tab === "obligations" ? `${ENDPOINTS[tab]}?contextId=${encodeURIComponent(doc.id)}`
    : ENDPOINTS[tab];
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [revision, setRevision] = useState(0);
  const [whUrl, setWhUrl] = useState("https://hooks.example.com/quill");
  const [whLabel, setWhLabel] = useState("ERP / Slack Relay");
  const [busy, setBusy] = useState(false);
  const refresh = () => setRevision((n) => n + 1);
  const canUpdate = (item) => mayDecide(desk, item.ownerUsername);
  const canExtract = doc && (!protectedMode || data?.canExtract);
  const [confirmId, confirm] = useState(null);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    if (!endpoint) {
      setData({});
      return () => controller.abort();
    }
    response(endpoint, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || "Unable to load this section.");
      });
    return () => controller.abort();
  }, [endpoint, doc?.id, revision]);

  useEffect(() => {
    if (!target || !data?.obligations) return;
    const item = data.obligations.find((row) => row.id === target);
    if (item) {
      if (route.id !== item.docId)
        navigate(...taskRoute("obligation", item.docId, item.id), { replace: true });
      return;
    }
    if (!route.id) return;
    const controller = new AbortController();
    response(ENDPOINTS.obligations, { signal: controller.signal })
      .then((result) => {
        const found = result.obligations?.find((row) => row.id === target);
        if (found && found.docId !== route.id)
          navigate(...taskRoute("obligation", found.docId, found.id), { replace: true });
      })
      .catch(() => {});
    return () => controller.abort();
  }, [target, data, route.id]);

  async function extractForCurrentDoc() {
    setBusy(true);
    try {
      const data = await response("/api/v1/obligations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "extract", docId: doc.id }),
      });
      refresh();
      const review = data.extracted.filter((o) => o.needsReview).length;
      const count = data.extracted.length;
      const timers = data.watch?.scheduledTimers.length || 0;
      toast(`${count} obligation${count === 1 ? "" : "s"} · ${timers} reminder${timers === 1 ? "" : "s"}${review ? ` · ${review} need review` : ""}`);
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  async function updateObligation(obligationId, fields) {
    confirm(null);
    setBusy(true);
    try {
      await response("/api/v1/obligations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "update", obligationId, ...fields }),
      });
      refresh();
      toast(fields.status ? `Obligation marked ${fields.status}` : fields.dueDate ? "Obligation date confirmed" : "Payment deadline updated");
    } catch (err) {
      toast(err.message);
      refresh();
    } finally {
      setBusy(false);
    }
  }

  async function assignObligation(item, change) {
    setBusy(true);
    try {
      await response(`/api/assignments?id=${encodeURIComponent(item.docId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kind: "obligation", obligationId: item.id, ...change }),
      });
      toast("Obligation owner updated");
    } catch (err) {
      toast(err.message);
    } finally {
      refresh();
      setBusy(false);
    }
  }

  async function saveStandingRule(rule) {
    setBusy(true);
    try {
      await response("/api/v1/obligations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "save_rule", rule }),
      });
      refresh();
      toast(`Saved standing rule "${rule.name}"`);
    } catch (err) {
      toast(err.message);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function deleteStandingRule(ruleId) {
    setBusy(true);
    try {
      await response("/api/v1/obligations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "delete_rule", ruleId }),
      });
      refresh();
      toast("Standing rule removed");
    } catch (err) {
      toast(err.message);
      throw err;
    } finally {
      setBusy(false);
    }
  }

  async function registerWebhook(e) {
    e.preventDefault();
    if (role !== "owner" || !whUrl.trim()) return;
    setBusy(true);
    try {
      const data = await response("/api/v1/webhooks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "create", url: whUrl.trim(), label: whLabel.trim() }),
      });
      refresh();
      toast(`Registered signed webhook "${data.subscription.label}"`);
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (error) {
    return (
      <div className="clmFeedRow" role="alert">
        {error}
        <button type="button" className="outline" onClick={refresh}>Retry</button>
      </div>
    );
  }
  if (data) {
    const roiData = data.roi;
    const visible = (data.obligations || []).filter((o) => {
      if (target) return o.id === target;
      if (matter) return o.docId === doc.id && ["open", "in_progress"].includes(o.status);
      return !renewals || (o.category === "renewal" && ["open", "in_progress"].includes(o.status));
    });
    return (
      <div role={tab === "roi" || tab === "ask" || tab === "provenance" ? "tabpanel" : undefined}>
        {tab === "obligations" && (
          <div style={{ display: "grid", gap: 12 }}>
            {matter || renewals ? (
              <div className="clmCardHead">
                <h2>{target && visible[0] ? visible[0].title : matter ? doc.title : "Open renewals"}</h2>
                <button type="button" onClick={() => navigate("obligations")}>Show all obligations</button>
              </div>
            ) : <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>Post-Signature Obligations &amp; Renewal Alerts</strong>
                {canExtract && <button
                  type="button"
                  className="primary"
                  disabled={busy}
                  onClick={extractForCurrentDoc}
                >
                  <CalendarClock size={14} /> Extract &amp; Schedule Watch
                </button>}
              </div>
              <p className="clmSub" style={{ margin: 0 }}>
                Showing obligations across all contracts.{" "}
                {canExtract
                  ? <>Extract &amp; Schedule Watch runs on the open matter, <strong>{doc.title}</strong>.</>
                  : <>Only the matter or workspace owner can extract obligations for <strong>{doc.title}</strong>.</>}
              </p>
            </div>}

            {!matter && !renewals && (
              <StandingRulesPanel
                rules={data.standingRules || []}
                notifyRoles={data.notifyRoles}
                canEdit={Boolean(data.canEditStandingRules) || (!protectedMode && role === "owner")}
                busy={busy}
                onSave={saveStandingRule}
                onDelete={deleteStandingRule}
              />
            )}

            {!matter && !renewals && data.alerts?.length > 0 && (
              <div className="clmCard">
                <div className="clmCardHead">
                  <strong>Active Standing Alerts</strong>
                  <span className="clmPill high">{data.alerts.length} triggered</span>
                </div>
                <div className="clmScrollFeed">
                  {data.alerts.map((a) => (
                    <div className="clmFeedRow" key={a.id}>
                      <span className={`clmPill ${a.urgency === "critical" ? "critical" : "warning"}`}>
                        {a.urgency.toUpperCase()}
                      </span>
                      <span style={{ flex: 1 }}>{displayTextDates(a.message)}</span>
                      <button
                        type="button"
                        className="outline"
                        aria-label={`Open ${a.title} · ${a.docId}`}
                        onClick={() => navigate(...taskRoute("obligation", a.docId, a.obligationId))}
                      >
                        Open
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {!matter && !renewals && (
              <CashFlowPanel cashFlow={data.cashFlow} onOpen={(id, citation) => openDoc(id, citation)} />
            )}

            {!matter && !renewals && data.monthlyCommitments?.length > 0 && (
              <div className="clmCard">
                <div className="clmCardHead">
                  <strong>Monthly Renewal Commitments</strong>
                </div>
                <div className="clmKpiGrid">
                  {data.monthlyCommitments.map((m) => (
                    <div className="clmKpi" key={m.month}>
                      <small>{displayMonth(m.month)}</small>
                      <div className="kpiVal">{m.totalCommitmentUsd === null ? "—" : `$${m.totalCommitmentUsd.toLocaleString("en-US")}`}</div>
                      {m.unknownValueCount > 0 && (
                        <span className="kpiMeta">
                          {m.knownValueUsd ? `$${m.knownValueUsd.toLocaleString("en-US")} known · ` : ""}
                          {m.unknownValueCount} without a confirmed amount
                        </span>
                      )}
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
                <strong>{target ? "Linked obligation" : "Tracked Obligations"}</strong>
                <span className="clmPill neutral">{visible.length} item(s)</span>
              </div>
              {!visible.length ? (
                <p className="clmSub" role="status">
                  {target ? "This obligation was replaced or is no longer available for this contract."
                    : renewals ? "No open renewals."
                    : matter ? "No open obligations for this contract."
                    : "Activate a contract or use Extract & Schedule Watch to track post-signature obligations."}
                </p>
              ) : (
                <div style={{ display: "grid", gap: 8 }}>
                  {visible.map((o) => (
                    <div className="clmFeedRow" key={o.id} data-obligation-id={o.id}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                          <strong>{o.title}</strong>
                          <span className="clmSub">{o.docId}</span>
                          <span className="clmPill info">{OBLIGATION_CATEGORY_LABELS[o.category] || o.category}</span>
                          {o.cadence && <span className="clmPill neutral">{o.cadence} cadence</span>}
                          <span className={`clmPill ${o.status === "completed" ? "ok" : "warning"}`}>
                            {["completed", "waived"].includes(o.status) ? o.status : o.dueDate ? `Due ${displayDate(o.dueDate)}`
                              : o.needsReview ? "Needs review" : o.paymentTrigger ? `Awaiting ${o.paymentTrigger}` : "Confirm date"}
                          </span>
                        </div>
                        <div className="clmSub" style={{ marginTop: 3 }}>{displayTextDates(o.summary)}</div>
                        <div className="clmSub">
                          Owner: {accountLabel(o.owner, o.ownerUsername)}
                          {o.creditPercent != null ? ` · Credit ${o.creditPercent}%` : ""}
                          {o.survivalMonths != null ? ` · Survives ${o.survivalMonths} months` : ""}
                          {o.survivalKind ? ` · ${o.survivalKind}` : ""}
                        </div>
                        {!canUpdate(o) && (
                          <div className="clmSub">
                            {o.ownerUsername ? `Only @${o.ownerUsername} can update this obligation.`
                              : "A workspace owner must assign this obligation before it can be updated."}
                          </div>
                        )}
                        <Assignment key={o.ownerUsername} accounts={data.accounts} current={o.ownerUsername}
                          label="Obligation owner" busy={busy} onAssign={(change) => assignObligation(o, change)} />
                        {o.citation?.quote && <details open={!!target} className="clmSub"><summary>Source clause</summary>{o.citation.quote}</details>}
                        {canUpdate(o) && o.paymentDays && ["open", "in_progress"].includes(o.status) && (
                          <InvoiceDate key={o.paymentStartDate} item={o} busy={busy} update={updateObligation} />
                        )}
                        {canUpdate(o) && !o.dueDate && ["open", "in_progress"].includes(o.status) && (
                          <ConfirmDate key={`${o.id}-confirm`} item={o} busy={busy} update={updateObligation} />
                        )}
                      </div>
                      {!matter && protectedMode && role === "owner" && (
                        <button type="button" className="outline" onClick={() => navigate(...taskRoute("obligation", o.docId, o.id))}>
                          Manage
                        </button>
                      )}
                      <button
                        type="button"
                        className="outline"
                        aria-label={`Open ${o.title} · ${o.docId}`}
                        onClick={() => openDoc(o.docId, o.citation)}
                      >
                        Open
                      </button>
                      {canUpdate(o) && (confirmId === o.id ? (
                        <div className="completionCheck" role="group" aria-label="Confirm completion">
                          <span>Complete this obligation and stop its reminders?</span>
                          <button type="button" disabled={busy} onClick={() => confirm(null)}>Cancel</button>
                          <button type="button" className="primary" disabled={busy}
                            onClick={() => updateObligation(o.id, { status: "completed" })}>Confirm completion</button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          className="outline"
                          disabled={busy}
                          onClick={() => o.status === "completed" ? updateObligation(o.id, { status: "open" }) : confirm(o.id)}
                        >
                          <Check size={13} /> {o.status === "completed" ? "Reopen" : "Complete"}
                        </button>
                      ))}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "ask" && <NaturalLanguageReports />}

        {tab === "roi" && roiData && (
          <div style={{ display: "grid", gap: 14 }}>
            <RoiSummary roi={roiData} />

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>BU × Clause Family Deviation Heatmap</strong>
                <span className="clmSub">Deviations / Total (Avg Risk Score) — derived strictly from workspace records</span>
              </div>
              <p className="clmSub hmScrollHint">Scroll sideways to see every clause family.</p>
              <div className="clmTableWrap hmTableWrap">
                <table className="clmTable hmTable">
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
                          <div className="clmSub">{row.slaTracked} tracked · {row.slaTargetDays} business day target</div>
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

        {tab === "provenance" && (
          <div style={{ display: "grid", gap: 12 }}>
            <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>
                  <ShieldCheck size={16} /> SHA-256 Tamper-Evident Provenance Chain
                </strong>
                <div className="row" style={{ gap: 8 }}>
                  <span className={`clmPill ${data.verification.valid ? "ok" : "critical"}`}>
                    {data.verification.valid ? "CHAIN VERIFIED" : "TAMPER DETECTED"} ·{" "}
                    {data.verification.checkedCount} entries
                  </span>
                  <a className="btn outline" href="/api/v1/provenance?format=markdown" download="quill-provenance.md">
                    <Download size={14} /> Export Markdown Audit
                  </a>
                  <a className="btn outline" href="/api/v1/provenance?format=json" download="quill-provenance.json">
                    <Download size={14} /> Export JSON
                  </a>
                  <a className="btn outline" href="/api/v1/provenance?format=pdf" download="quill-provenance.pdf">
                    <Download size={14} /> Export PDF
                  </a>
                </div>
              </div>
              {data.verification.headHash && (
                <div className="clmSub">
                  Head digest: <code className="hashChip">{data.verification.headHash}</code>
                </div>
              )}
            </div>

            <div className="clmCard">
              {data.entries.length === 0 ? (
                <p className="clmSub" style={{ margin: 0 }}>
                  No provenance entries sealed yet. Run Copilot, Approvals, Lifecycle transitions, or MCP calls.
                </p>
              ) : (
                <div className="clmScrollFeed" style={{ maxHeight: 340 }}>
                  {[...data.entries].reverse().map((e) => (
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
                      {e.docId && (
                        <button
                          type="button"
                          className="outline"
                          aria-label={`Open contract ${e.docId}`}
                          onClick={() => openDoc(e.docId)}
                        >
                          Open
                        </button>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "ecosystem" && (
          <div style={{ display: "grid", gap: 12 }}>
            <CrmConnectionCard role={role} />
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
              <p className="clmSub" style={{ margin: 0 }}>
                Versioned HTTP: <code className="hashChip">GET /api/v1</code> lists review, playbook,
                cited Q&amp;A, lifecycle, and CRM routes. These tools read this workspace. Connect
                Salesforce, HubSpot, or Jira from the CRM card. Approval cards for Slack and Teams live on Mail and drive.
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
                <button className="primary" disabled={busy || role !== "owner"}>
                  Register Webhook
                </button>
              </div>
              {role !== "owner" && <span className="clmSub">Only workspace owners can register webhooks.</span>}
              {data.subscriptions?.length > 0 && (
                <div style={{ display: "grid", gap: 6, marginTop: 4 }}>
                  {data.subscriptions.map((s) => (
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
    );
  }
  return <p role="status">Loading…</p>;
}
