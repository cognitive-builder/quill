import { useEffect, useState } from "react";
import { ShieldCheck, Check, RotateCcw, Bell, Building2, Workflow, CheckCircle2, LayoutGrid } from "lucide-react";
import { Modal, useDesk } from "./ui.jsx";
import { STATE_LABELS } from "../domain/lifecycle.js";

const FSM_STAGES = [
  ["draft", "Draft"],
  ["internal_review", "Internal Review"],
  ["approval", "Approval"],
  ["signature", "Signature"],
  ["active", "Active"],
];

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

export default function GovernanceModal() {
  const { doc, role, toast } = useDesk();
  const [viewTab, setViewTab] = useState("lifecycle");
  const [lifecycleData, setLifecycleData] = useState(null);
  const [approvalsData, setApprovalsData] = useState(null);
  const [boardData, setBoardData] = useState(null);
  const [bus, setBus] = useState([]);
  const [vendors, setVendors] = useState([]);
  const [runtimeData, setRuntimeData] = useState(null);
  const [buId, setBuId] = useState(doc.businessUnitId || "");
  const [vendorId, setVendorId] = useState(doc.vendorId || "");
  const [dealValue, setDealValue] = useState(doc.dealVariables?.contractValueUsd || "");
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const q = `?id=${encodeURIComponent(doc.id)}`;
      const [lc, ap, bd, buList, vList, rt] = await Promise.all([
        api("/api/lifecycle" + q),
        api("/api/approvals" + q),
        api("/api/approvals/board"),
        api("/api/business-units"),
        api("/api/vendors"),
        api("/api/workflows/runtime"),
      ]);
      setLifecycleData(lc);
      setApprovalsData(ap);
      setBoardData(bd);
      setBus(buList);
      setVendors(vList);
      setRuntimeData(rt);
      if (lc.businessUnit?.id) setBuId(lc.businessUnit.id);
      if (lc.vendor?.id) setVendorId(lc.vendor.id);
      if (lc.dealVariables?.contractValueUsd) setDealValue(String(lc.dealVariables.contractValueUsd));
    } catch (e) {
      toast(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, [doc.id, doc.revision]);

  async function runAction(path, body, msg) {
    setBusy(true);
    try {
      await api(path, body);
      toast(msg);
      await refresh();
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  const q = `?id=${encodeURIComponent(doc.id)}`;
  const state = lifecycleData?.lifecycle?.state || "draft";
  const canEdit = role !== "viewer";
  const pendingCount = (approvalsData?.approvals || []).filter((s) => s.status === "pending").length;
  const stageIdx = Math.max(
    0,
    FSM_STAGES.findIndex(([k]) => k === (state === "counterparty_review" ? "internal_review" : state)),
  );

  return (
    <Modal title="CLM Governance, Approvals & Durable Workflows" wide>
      <div className="govWrap clmWrap">
        <div className="clmTabs" role="tablist">
          {[
            ["lifecycle", "Matter Lifecycle", ShieldCheck, null],
            ["approvals", "Approvals", CheckCircle2, pendingCount],
            ["board", "Approver Board", LayoutGrid, (boardData?.columns || []).length || null],
            ["registry", "BUs & Vendors", Building2, vendors.length],
            ["runtime", `Workflow Engine (${runtimeData?.runtime?.kind || "local"})`, Workflow, null],
          ].map(([key, label, TabIcon, badge]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={viewTab === key}
              onClick={() => setViewTab(key)}
            >
              <TabIcon size={14} />
              {label}
              {badge !== null && <span className="clmTabBadge">{badge}</span>}
            </button>
          ))}
        </div>

        {viewTab === "lifecycle" && lifecycleData && (
          <div className="govSection">
            <div className="fsmStepper" aria-label="Contract lifecycle progress">
              {FSM_STAGES.map(([key, label], i) => {
                const done = i < stageIdx || (state === "active" && i <= stageIdx);
                const active = i === stageIdx && state !== "active";
                return (
                  <div key={key} className={`fsmStep ${active ? "active" : done ? "done" : ""}`}>
                    <span className="stepDot">{done ? "✓" : i + 1}</span>
                    <span>{label}</span>
                  </div>
                );
              })}
            </div>

            <div className="clmKpiGrid">
              <div className="clmKpi blue">
                <small>Contract State</small>
                <div className="kpiVal" style={{ fontSize: 17 }}>{STATE_LABELS[state] || state}</div>
                <span className="kpiMeta">FSM governed</span>
              </div>
              <div className="clmKpi">
                <small>Ball in Court</small>
                <div className="kpiVal" style={{ fontSize: 17, textTransform: "capitalize" }}>
                  {lifecycleData.lifecycle.ballInCourt}
                </div>
                <span className="kpiMeta">Current owner</span>
              </div>
              <div className="clmKpi">
                <small>Policy Inheritance</small>
                <div className="kpiVal" style={{ fontSize: 17 }}>
                  {lifecycleData.policy?.inheritedFrom || "Global"}
                </div>
                <span className="kpiMeta">Effective rule scope</span>
              </div>
            </div>

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Matter Governance Metadata</strong>
                <span className="clmSub">Links Business Unit policy overrides, Vendor TPRM risk, and deal value</span>
              </div>
              <div className="govGrid">
                <label>
                  Business Unit
                  <select value={buId} disabled={!canEdit} onChange={(e) => setBuId(e.target.value)}>
                    <option value="">Unassigned (Global Policy)</option>
                    {bus.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Vendor / TPRM Profile
                  <select value={vendorId} disabled={!canEdit} onChange={(e) => setVendorId(e.target.value)}>
                    <option value="">Unassigned</option>
                    {vendors.map((v) => (
                      <option key={v.id} value={v.id}>
                        {v.legalName} · Risk {v.riskScore} ({v.criticality})
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Contract Value (USD)
                  <input
                    type="number"
                    min="0"
                    value={dealValue}
                    disabled={!canEdit}
                    onChange={(e) => setDealValue(e.target.value)}
                    placeholder="e.g. 1200000"
                  />
                </label>
              </div>

              {canEdit && (
                <div className="row" style={{ flexWrap: "wrap", gap: 8, paddingTop: 4 }}>
                  <button
                    type="button"
                    className="outline"
                    disabled={busy}
                    onClick={() =>
                      runAction(
                        "/api/lifecycle" + q,
                        {
                          businessUnitId: buId || null,
                          vendorId: vendorId || null,
                          dealVariables: { contractValueUsd: Number(dealValue) || 0 },
                        },
                        "Matter governance metadata updated",
                      )
                    }
                  >
                    Save Metadata
                  </button>
                  {state === "draft" && (
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => runAction("/api/lifecycle" + q, { to: "internal_review" }, "Moved to Internal Review")}
                    >
                      Start Internal Review
                    </button>
                  )}
                  {["internal_review", "counterparty_review"].includes(state) && (
                    <button
                      type="button"
                      className="primary"
                      disabled={busy}
                      onClick={() => runAction("/api/lifecycle" + q, { to: "approval" }, "Routed to Approvals")}
                    >
                      Send for Approvals
                    </button>
                  )}
                  {state === "approval" && (
                    <>
                      <button
                        type="button"
                        className="primary"
                        disabled={busy}
                        onClick={() => runAction("/api/lifecycle" + q, { to: "signature" }, "Moved to Signature")}
                      >
                        Send to Signature
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={busy}
                        onClick={() =>
                          runAction("/api/lifecycle" + q, { reversibleAction: "cancel_approval" }, "Approval cancelled")
                        }
                      >
                        <RotateCcw size={14} /> Cancel Approval
                      </button>
                    </>
                  )}
                  {state === "signature" && (
                    <>
                      <button
                        type="button"
                        className="primary"
                        disabled={busy || !lifecycleData.gate?.canActivate}
                        onClick={() =>
                          runAction(
                            "/api/lifecycle" + q,
                            { to: "active", verifiedMetadata: true },
                            "Contract activated & obligations triggered",
                          )
                        }
                      >
                        <ShieldCheck size={14} /> Activate Contract
                      </button>
                      <button
                        type="button"
                        className="outline"
                        disabled={busy}
                        onClick={() =>
                          runAction("/api/lifecycle" + q, { reversibleAction: "revoke_signature" }, "Signature revoked")
                        }
                      >
                        <RotateCcw size={14} /> Revoke Signature
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>

            <div className="govGate">
              <div className="clmCardHead" style={{ marginBottom: 6 }}>
                <h4 style={{ margin: 0 }}>Pre-Activation Gate</h4>
                <span className={`clmPill ${lifecycleData.gate?.canActivate ? "ok" : "warning"}`}>
                  {lifecycleData.gate?.canActivate ? "All Checks Passed" : `${(lifecycleData.gate?.blockers || []).length} Blocker(s)`}
                </span>
              </div>
              {lifecycleData.gate?.canActivate ? (
                <div className="checkOk">
                  <ShieldCheck size={16} /> Ready to activate cleanly — obligations &amp; renewal watch will start automatically.
                </div>
              ) : (
                <ul>
                  {(lifecycleData.gate?.blockers || []).map((b, i) => (
                    <li key={i}>{b}</li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        )}

        {viewTab === "approvals" && (
          <div className="govSection">
            <div className="clmCardHead">
              <strong>Clause-Scoped Dynamic Approvals</strong>
              {canEdit && (
                <button
                  type="button"
                  className="outline"
                  disabled={busy}
                  onClick={() => runAction("/api/approvals" + q, { type: "evaluate" }, "Approvals recalculated")}
                >
                  Re-evaluate Routing
                </button>
              )}
            </div>
            {(approvalsData?.approvals || []).filter((s) => s.status !== "superseded").length === 0 ? (
              <div className="checkOk">
                <ShieldCheck size={16} /> No escalations or conditional approvals required for current wording.
              </div>
            ) : (
              (approvalsData?.approvals || [])
                .filter((s) => s.status !== "superseded")
                .map((step) => (
                  <article className="checkCard" key={step.id}>
                    <div className="line">
                      <strong>
                        {step.approverLabel} · {step.assignee}
                      </strong>
                      <span className={`clmPill ${step.status === "approved" ? "ok" : step.status === "pending" ? "warning" : "neutral"}`}>
                        {step.status}
                      </span>
                    </div>
                    <p>{step.logicCondition}</p>
                    {canEdit && step.status === "pending" && (
                      <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                        <button
                          type="button"
                          className="primary"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              "/api/approvals" + q,
                              { type: "decide", stepId: step.id, decision: "approved" },
                              `${step.approverLabel} approved`,
                            )
                          }
                        >
                          <Check size={14} /> Approve
                        </button>
                        <button
                          type="button"
                          className="outline"
                          disabled={busy}
                          onClick={() =>
                            runAction(
                              "/api/approvals" + q,
                              { type: "nudge", stepId: step.id },
                              `Nudged ${step.assignee}`,
                            )
                          }
                        >
                          <Bell size={14} /> Nudge ({step.nudgeCount || 0})
                        </button>
                      </div>
                    )}
                  </article>
                ))
            )}
          </div>
        )}

        {viewTab === "board" && (
          <div className="govSection">
            <div className="clmCardHead">
              <strong>Cross-Matter Approver Bottleneck Board</strong>
              <span className="clmSub">Live queue grouped by approver role &amp; SLA wait time</span>
            </div>
            {(boardData?.columns || []).length === 0 ? (
              <div className="checkOk">
                <ShieldCheck size={16} /> No pending approval bottlenecks across workspace matters.
              </div>
            ) : (
              <div className="boardCols">
                {boardData.columns.map((col) => (
                  <div className="boardCol" key={col.approverRole}>
                    <div className="line">
                      <strong>{col.approverLabel}</strong>
                      <span className="clmTabBadge">{col.pendingCount}</span>
                    </div>
                    <small className="clmSub">{col.assignee}</small>
                    {col.items.map((item) => (
                      <div className="boardCard" key={item.stepId}>
                        <div className="line">
                          <strong>{item.title}</strong>
                          <span className={`clmPill ${item.overdue ? "high" : "info"}`}>
                            {item.waitingDays}d{item.overdue ? " overdue" : ""}
                          </span>
                        </div>
                        <p>{item.logicCondition}</p>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {viewTab === "registry" && (
          <div className="govSection">
            <div className="clmCard">
              <div className="clmCardHead">
                <strong>
                  <Building2 size={15} /> Business Units ({bus.length})
                </strong>
                <span className="clmSub">Global → BU override inheritance</span>
              </div>
              <div className="govGrid">
                {bus.map((b) => (
                  <article className="checkCard" key={b.id}>
                    <div className="line">
                      <strong>{b.name}</strong>
                      <span className="clmPill info">{b.code}</span>
                    </div>
                    <p>
                      Legal: {b.legalLead} · VM: {b.vendorManager} · Deflect &lt; $
                      {(b.policyOverrides?.paperDeflectionThresholdUsd || 50000).toLocaleString()}
                    </p>
                  </article>
                ))}
              </div>
            </div>
            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Vendor TPRM Profiles ({vendors.length})</strong>
                <span className="clmSub">InfoSec posture, SOC 2 expiry &amp; spend</span>
              </div>
              <div className="govGrid">
                {vendors.map((v) => (
                  <article className="checkCard" key={v.id}>
                    <div className="line">
                      <strong>{v.legalName}</strong>
                      <span className={`clmPill ${v.riskScore >= 70 ? "high" : v.riskScore >= 45 ? "warning" : "ok"}`}>
                        Risk {v.riskScore}
                      </span>
                    </div>
                    <p>
                      {v.category} · InfoSec: {v.infoSec?.status} · SOC2: {v.infoSec?.soc2Expiry || "N/A"} · Spend: $
                      {(v.annualizedSpendUsd || 0).toLocaleString()}
                    </p>
                  </article>
                ))}
              </div>
            </div>
          </div>
        )}

        {viewTab === "runtime" && runtimeData && (
          <div className="govSection">
            <div className="clmCard tinted">
              <div className="clmCardHead">
                <strong>
                  <Workflow size={15} /> Durable Workflow Runtime
                </strong>
                <span className="clmPill info">
                  {runtimeData.runtime.kind} · {runtimeData.runtime.durable ? "Durable Journal" : "In-Memory"}
                </span>
              </div>
              <p className="clmSub" style={{ margin: 0 }}>
                Pluggable adapter port supporting <code>local</code>, <code>dbos</code>, and <code>temporal</code> via{" "}
                <code>QUILL_WORKFLOW_RUNTIME</code> (see <code>ADR-005</code> &amp;{" "}
                <code>deploy/docker-compose.*.yml</code>).
              </p>
            </div>
            {runtimeData.workflows.length === 0 ? (
              <p className="clmSub">No durable workflow executions recorded yet.</p>
            ) : (
              runtimeData.workflows.map((wf) => (
                <article className="checkCard" key={wf.workflowId}>
                  <div className="line">
                    <strong>{wf.workflowId}</strong>
                    <span className={`clmPill ${wf.status === "completed" ? "ok" : "info"}`}>{wf.status}</span>
                  </div>
                  <p>
                    Type: <code>{wf.workflowType}</code> · Signals: {wf.signals?.length || 0} · Timers:{" "}
                    {wf.timers?.length || 0}
                  </p>
                </article>
              ))
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
