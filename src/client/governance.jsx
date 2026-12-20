import { useEffect, useState } from "react";
import { ShieldCheck, Check, RotateCcw, Bell, Building2, Workflow } from "lucide-react";
import { Modal, useDesk } from "./ui.jsx";
import { STATE_LABELS } from "../domain/lifecycle.js";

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

  return (
    <Modal title="CLM Governance, Approvals & Durable Workflows" wide>
      <div className="govWrap">
        <div className="govTabs">
          {[
            ["lifecycle", "Matter Lifecycle"],
            ["approvals", `Approvals (${(approvalsData?.approvals || []).filter((s) => s.status === "pending").length})`],
            ["board", "Approver Board"],
            ["registry", `BUs & Vendors (${vendors.length})`],
            ["runtime", `Workflow Engine (${runtimeData?.runtime?.kind || "local"})`],
          ].map(([key, label]) => (
            <button
              key={key}
              type="button"
              className={viewTab === key ? "primary" : "outline"}
              onClick={() => setViewTab(key)}
            >
              {label}
            </button>
          ))}
        </div>

        {viewTab === "lifecycle" && lifecycleData && (
          <div className="govSection">
            <div className="govBanner">
              <div>
                <small>Contract State</small>
                <strong>{STATE_LABELS[state] || state}</strong>
              </div>
              <div>
                <small>Currently with</small>
                <strong>{lifecycleData.lifecycle.ballInCourt}</strong>
              </div>
              <div>
                <small>Policy Inheritance</small>
                <strong>{lifecycleData.policy?.inheritedFrom || "Global"}</strong>
              </div>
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
              <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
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

            <div className="govGate">
              <h4>Pre-Activation Gate</h4>
              {lifecycleData.gate?.canActivate ? (
                <div className="checkOk">
                  <ShieldCheck size={16} /> Ready to activate cleanly.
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
            <div className="line">
              <h4>Clause-Scoped Dynamic Approvals</h4>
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
                      <span className={"badge " + (step.status === "approved" ? "Low" : "High")}>{step.status}</span>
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
            <h4>Cross-Matter Approver Bottleneck Board</h4>
            {(boardData?.columns || []).length === 0 ? (
              <p>No pending approval bottlenecks across workspace matters.</p>
            ) : (
              <div className="boardCols">
                {boardData.columns.map((col) => (
                  <div className="boardCol" key={col.approverRole}>
                    <strong>
                      {col.approverLabel} ({col.pendingCount})
                    </strong>
                    <small>{col.assignee}</small>
                    {col.items.map((item) => (
                      <div className="boardCard" key={item.stepId}>
                        <strong>{item.title}</strong>
                        <small>
                          Waiting {item.waitingDays}d {item.overdue ? "· Overdue" : ""}
                        </small>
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
            <h4>
              <Building2 size={15} /> Business Units ({bus.length}) & Vendor TPRM Profiles ({vendors.length})
            </h4>
            <div className="govGrid">
              {bus.map((b) => (
                <article className="checkCard" key={b.id}>
                  <strong>
                    {b.name} ({b.code})
                  </strong>
                  <p>
                    Legal: {b.legalLead} · VM: {b.vendorManager} · Deflect &lt; $
                    {(b.policyOverrides?.paperDeflectionThresholdUsd || 50000).toLocaleString()}
                  </p>
                </article>
              ))}
            </div>
            <div className="govGrid">
              {vendors.map((v) => (
                <article className="checkCard" key={v.id}>
                  <div className="line">
                    <strong>{v.legalName}</strong>
                    <span className={"badge " + (v.riskScore >= 70 ? "High" : "Medium")}>Risk {v.riskScore}</span>
                  </div>
                  <p>
                    {v.category} · InfoSec: {v.infoSec?.status} · SOC2: {v.infoSec?.soc2Expiry || "N/A"} · Spend: $
                    {(v.annualizedSpendUsd || 0).toLocaleString()}
                  </p>
                </article>
              ))}
            </div>
          </div>
        )}

        {viewTab === "runtime" && runtimeData && (
          <div className="govSection">
            <div className="line">
              <h4>
                <Workflow size={15} /> Durable Workflow Runtime: <code>{runtimeData.runtime.kind}</code>
              </h4>
              <small>
                {runtimeData.runtime.durable ? "Durable" : "In-memory"} · {runtimeData.workflows.length} workflow(s)
              </small>
            </div>
            <p className="checksMeta">
              Switch via <code>QUILL_WORKFLOW_RUNTIME=local|dbos|temporal</code> (see ADR-005 &amp;{" "}
              <code>deploy/docker-compose.*.yml</code>).
            </p>
            {runtimeData.workflows.map((wf) => (
              <article className="checkCard" key={wf.workflowId}>
                <div className="line">
                  <strong>{wf.workflowId}</strong>
                  <span className="badge Medium">{wf.status}</span>
                </div>
                <p>
                  Type: <code>{wf.workflowType}</code> · Signals: {wf.signals?.length || 0} · Timers:{" "}
                  {wf.timers?.length || 0}
                </p>
              </article>
            ))}
          </div>
        )}
      </div>
    </Modal>
  );
}
