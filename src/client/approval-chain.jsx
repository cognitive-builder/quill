import { useEffect, useState } from "react";
import { response, useDesk } from "./ui.jsx";

function assignedElapsed(requestedAt, nowMs = Date.now()) {
  const started = Date.parse(requestedAt);
  if (!Number.isFinite(started)) return "Assignment time not recorded";
  const elapsedMs = Math.max(0, nowMs - started);
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "Assigned just now";
  if (minutes < 60) return `Assigned ${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Assigned ${hours}h ago`;
  return `Assigned ${Math.floor(hours / 24)}d ago`;
}

export function LogicConditionBadge({ condition }) {
  if (!condition) return null;
  return (
    <span className="logicConditionBadge">
      <small>LOGIC CONDITION</small>
      <span>{condition}</span>
    </span>
  );
}

export function ElapsedBadge({ requestedAt, nowMs }) {
  return <span className="elapsedBadge">{assignedElapsed(requestedAt, nowMs)}</span>;
}

export function decisionRecordLabel(step, nowMs = Date.now()) {
  if (!step?.decidedAt) return null;
  const decided = new Date(step.decidedAt);
  if (!Number.isFinite(decided.getTime())) return null;
  const zone = { timeZone: "America/New_York" };
  const today = new Date(nowMs).toLocaleDateString("en-US", zone);
  const day = decided.toLocaleDateString("en-US", zone);
  const when = day === today
    ? "Today"
    : decided.toLocaleDateString("en-US", { ...zone, month: "short", day: "numeric" });
  const time = decided.toLocaleTimeString("en-US", { ...zone, hour: "numeric", minute: "2-digit" });
  const verb = step.status === "approved"
    ? "Approved"
    : step.status === "revision_requested"
      ? "Revision requested"
      : "Decided";
  const channel = step.decisionChannel === "email_link" ? " · from email link" : "";
  return `${verb} ${when} ${time}${channel}`;
}

function StageList({ steps }) {
  return (
    <ol className="approvalChainList">
      {steps.map((step) => (
        <li key={step.id}>
          <div className="approvalChainStage">
            <b>{step.approverLabel}</b>
            <span className="clmSub">{step.assignee || "Unassigned"}</span>
            <ElapsedBadge requestedAt={step.requestedAt} />
          </div>
          <LogicConditionBadge condition={step.logicCondition} />
        </li>
      ))}
    </ol>
  );
}

export function ApprovalChain({ compact = false }) {
  const { doc, navigate } = useDesk();
  const [steps, setSteps] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!doc?.id) return undefined;
    let current = true;
    setError("");
    response(`/api/approvals?id=${encodeURIComponent(doc.id)}`).then(
      (data) => current && setSteps((data.approvals || []).filter((step) => step.status !== "superseded")),
      (err) => current && setError(err.message),
    );
    return () => {
      current = false;
    };
  }, [doc?.id, doc?.revision]);
  if (!doc?.id) return null;
  if (error) {
    return (
      <section className="approvalChain" aria-label="Required approval chain">
        <p className="clmSub" role="alert">{error}</p>
      </section>
    );
  }
  if (!steps) {
    return (
      <section className="approvalChain" aria-label="Required approval chain">
        <p className="clmSub" role="status">Checking the approval chain…</p>
      </section>
    );
  }
  const open = steps.filter((step) => step.status !== "approved");
  return (
    <section className={"approvalChain" + (compact ? " compact" : "")} aria-label="Required approval chain">
      <div className="approvalChainHead">
        <strong>Required approvals</strong>
        <button
          type="button"
          className="outline"
          onClick={() => navigate("approvals", { id: doc.id, tab: "approvals" })}
        >
          {steps.length ? `${open.length} open · ${steps.length} stage${steps.length === 1 ? "" : "s"}` : "No stages"}
        </button>
      </div>
      {!steps.length ? (
        <p className="clmSub">No approvals required for the current playbook rungs and recorded deal facts.</p>
      ) : compact ? (
        <details className="approvalChainDetails">
          <summary>{steps.map((step) => step.approverLabel).join(" · ")}</summary>
          <StageList steps={steps} />
        </details>
      ) : (
        <StageList steps={steps} />
      )}
    </section>
  );
}
