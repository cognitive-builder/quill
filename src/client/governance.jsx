import { useEffect, useRef, useState } from "react";
import {
  ArrowRight,
  Bell,
  Building2,
  Check,
  CheckCircle2,
  LayoutGrid,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Workflow,
} from "lucide-react";
import { response, shortTime, useDesk } from "./ui.jsx";
import Assignment from "./assignment.jsx";
import { accountLabel } from "./insights-data.js";
import { locationFor, taskRoute } from "./navigation.js";
import { managesMatter, mayDecide } from "../domain/assignments.js";
import { boardChipLabel } from "../domain/approval-board.js";
import { HAPPY_PATH_STATES, STATE_LABELS, currentlyWithLabel } from "../domain/lifecycle.js";
import { LogicConditionBadge, ElapsedBadge, decisionRecordLabel } from "./approval-chain.jsx";
import { NegotiationTimeline } from "./timeline.jsx";
import { resolveEffectivePolicy } from "../domain/vendors.js";
import { VendorMatterRecord } from "./vendor-record.jsx";
import { CollaborationCard } from "./collaboration.jsx";
import { SignatureEnvelopeCard } from "./esignature.jsx";
import { CrmMatterCard } from "./crm.jsx";
import "./workflow-pages.css";

const tabs = [
  ["board", "Approval board", LayoutGrid],
  ["approvals", "Matter decisions", CheckCircle2],
  ["lifecycle", "Lifecycle", ShieldCheck],
  ["runtime", "Workflow activity", Workflow],
];
const statuses = {
  pending: ["Pending", "warning"],
  waiting_dependency: ["Waiting on approval", "neutral"],
  revision_requested: ["Revision requested", "high"],
  approved: ["Approved", "ok"],
};
const money = (value) => `$${Number(value).toLocaleString("en-US")}`;
const words = (value) =>
  String(value || "Not recorded")
    .replaceAll("_", " ")
    .replace(/^./, (c) => c.toUpperCase());
const reason = (text) =>
  text?.replaceAll("Auto-route triggered: ", "").replaceAll(">=", "≥").replaceAll(" -> ", " → ");
const matterName = (title) => title?.replace(/ \((Kickout -> Review Desk|< \$50k Paper Deflection)\)$/, "");
const decisionBy = (step) => step.assigneeUsername && step.assigneeUsername === step.decidedBy
  ? accountLabel(step.assignee, step.assigneeUsername) : step.decidedBy;

// Keep workspace views independent of the selected matter and of unrelated endpoints.
function useResource(path, revision) {
  const [version, setVersion] = useState(0);
  const [result, setResult] = useState({});
  useEffect(() => {
    let current = true;
    setResult({});
    response(path).then(
      (data) => current && setResult({ data }),
      (error) => current && setResult({ error }),
    );
    return () => {
      current = false;
    };
  }, [path, revision, version]);
  return { ...result, reload: () => setVersion((v) => v + 1) };
}

function LoadState({ source }) {
  return source.error ? (
    <div className="clmCardHead wpError" role="alert">
      {source.error.message}
      <button type="button" className="outline" onClick={source.reload}>
        Retry
      </button>
    </div>
  ) : (
    <p className="clmSub" role="status">
      Loading…
    </p>
  );
}

function Status({ status }) {
  const [label, color] = statuses[status] || [words(status), "neutral"];
  return <span className={`clmPill ${color}`}>{label}</span>;
}

export default function GovernancePage() {
  const { route } = useDesk();
  if (route.view === "vendors") return <VendorDirectory />;
  return <ApprovalsPage />;
}

function ApprovalsPage() {
  const { doc, route, navigate, openDoc } = useDesk();
  const id = route.id;
  const tab = route.stepId ? "approvals" : tabs.some(([key]) => key === route.tab) ? route.tab : "board";
  const matterTab = tab === "approvals" || tab === "lifecycle";
  const revision = doc && doc.id === id ? doc.revision : null;
  const board = useResource("/api/approvals/board", revision);
  const linked = route.stepId && board.data
    ? board.data.columns.flatMap((column) => column.items).find((row) => row.stepId === route.stepId)
    : null;
  useEffect(() => {
    if (linked && linked.reviewId !== id)
      navigate(...taskRoute("approval", linked.reviewId, linked.stepId), { replace: true });
  }, [linked, id]);
  return (
    <div className="clmWrap workflowPage">
      <div className="clmCardHead">
        <nav className="clmTabs" aria-label="Approvals">
          {tabs.map(([key, label, Icon]) => (
            <button
              key={key}
              type="button"
              aria-current={key === tab ? "page" : undefined}
              onClick={() => navigate("approvals", { id, tab: key })}
            >
              <Icon /> {label}
            </button>
          ))}
        </nav>
        {matterTab && id && (
          <button className="outline" type="button" onClick={() => openDoc(id)}>
            Open review <ArrowRight />
          </button>
        )}
      </div>
      {tab !== "runtime" && <MatterPicker id={id} tab={tab} />}
      {tab === "board" && <Board revision={revision} />}
      {route.stepId && board.data && !linked && (
        <p className="clmSub" role="status">This approval was replaced or is no longer available.</p>
      )}
      {matterTab && id && (!route.stepId || linked?.reviewId === id) && (
        <Matter key={id} id={id} revision={revision} tab={tab} />
      )}
      {tab === "runtime" && <Runtime />}
    </div>
  );
}

function MatterPicker({ id, tab }) {
  const { navigate, doc } = useDesk();
  const matters = useResource("/api/list");
  const selected = matters.data?.find((item) => item.id === id);
  const target = tab === "board" ? "approvals" : tab;
  return (
    <div className="clmCard wpToolbar">
      <label>
        {tab === "board" ? "Review a matter" : "Matter"}
        <select value={id || ""} onChange={(e) => navigate("approvals", { id: e.target.value, tab: target })}>
          {!selected && (
            <option value={id || ""} disabled>
              {id && doc?.id === id ? matterName(doc.title) : "Select a matter"}
            </option>
          )}
          {matters.data?.map((item) => (
            <option key={item.id} value={item.id}>
              {matterName(item.title)}
            </option>
          ))}
        </select>
      </label>
      {tab === "board" && (
        <button
          type="button"
          className="outline"
          disabled={!id}
          onClick={() => navigate("approvals", { id, tab: target })}
        >
          View decisions <ArrowRight />
        </button>
      )}
      {matters.error && <LoadState source={matters} />}
    </div>
  );
}

function Board({ revision }) {
  const { navigate, route, role, toast, name, username } = useDesk();
  const viewer = { name, username };
  const board = useResource("/api/approvals/board", revision);
  const [busy, setBusy] = useState("");
  const [link, setLink] = useState(null);
  if (!board.data) return <LoadState source={board} />;
  const columns = board.data.columns;
  const items = columns.flatMap((col) => col.items);
  const holders = board.data.holders || [];
  const emailLinkDecisions = board.data.emailLinkDecisions || [];
  const canAct = role === "owner" || role === "reviewer";
  const filters = [
    ["all", "All open steps", () => true],
    ["pending", "Pending decision", (i) => i.status === "pending"],
    ["revision_requested", "Revision requested", (i) => i.status === "revision_requested"],
    ["waiting_dependency", "Waiting on approval", (i) => i.status === "waiting_dependency"],
    ["overdue", "Past due", (i) => i.overdue],
  ];
  const [filter, , matches] = filters.find(([key]) => key === route.filter) || filters[0];
  const setFilter = (filter) => navigate("approvals", { filter: filter === "all" ? null : filter });
  async function act(item, type) {
    if (!canAct || busy) return;
    setBusy(`${item.stepId}:${type}`);
    try {
      const result = await response(`/api/approvals?id=${encodeURIComponent(item.reviewId)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, stepId: item.stepId }),
      });
      if (type === "nudge") toast("Reminder logged · No email sent");
      if (type === "mintEmailToken" && result.emailLink?.token) {
        const href = `${location.origin}/?view=approve&token=${encodeURIComponent(result.emailLink.token)}`;
        setLink({ stepId: item.stepId, href });
        try {
          await navigator.clipboard.writeText(href);
          toast("Approval link ready · Quill did not send email");
        } catch {
          toast("Approval link ready · Copy it below. Quill did not send email");
        }
      }
      board.reload();
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy("");
    }
  }
  return (
    <>
      <div className="clmKpiGrid" role="group" aria-label="Filter approval steps">
        {filters.map(([key, label, test]) => (
          <button
            type="button"
            key={key}
            className="clmKpi"
            aria-pressed={filter === key}
            onClick={() => setFilter(key)}
          >
            <small>{label}</small>
            <span className="kpiVal">{items.filter(test).length}</span>
          </button>
        ))}
      </div>
      <section className="clmCard holderStrip" aria-label="Approvers holding matters">
        <div className="clmCardHead">
          <h2>Who is holding matters</h2>
          <span className="clmSub">From recorded assignments and open decisions only</span>
        </div>
        {!holders.length ? (
          <p className="clmSub">No approver currently holds a pending decision.</p>
        ) : (
          <ul className="holderList">
            {holders.map((holder) => (
              <li key={`${holder.approverRole}:${holder.assigneeUsername || holder.assignee || "unassigned"}`}>
                <strong>{accountLabel(holder.assignee, holder.assigneeUsername) || holder.approverLabel}</strong>
                <span className="clmSub">{holder.approverLabel}</span>
                <span>
                  Holding {holder.matterCount} matter{holder.matterCount === 1 ? "" : "s"}
                  {": "}
                  {holder.matters.map((matter) => matterName(matter.title)).join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
      <div className="clmCardHead">
        <h2>Approver bottleneck board</h2>
        <button type="button" onClick={board.reload}>
          <RefreshCw /> Refresh board
        </button>
      </div>
      {!items.some(matches) ? (
        <div className="clmCard wpEmpty">
          <ShieldCheck />
          <h3>{items.length ? "No steps match this filter" : "No open approval steps"}</h3>
          {items.length ? (
            <button type="button" onClick={() => setFilter("all")}>
              Show all steps
            </button>
          ) : (
            <p className="clmSub">
              Select a matter above to check who needs to approve it or start a review.
            </p>
          )}
        </div>
      ) : (
        <div className="boardCols">
          {columns.map((col) => {
            const visible = col.items.filter(matches);
            if (!visible.length) return null;
            return (
              <div key={col.approverRole} className="boardCol">
                <div className="clmCardHead">
                  <h3>{col.approverLabel}</h3>
                  <span className="clmTabBadge">{visible.length}</span>
                </div>
                {col.assignee && <span className="clmSub">{accountLabel(col.assignee, col.assigneeUsername)}</span>}
                {col.holdingCount > 0 && (
                  <span className="clmSub">Holding {col.holdingCount} matter{col.holdingCount === 1 ? "" : "s"}</span>
                )}
                {visible.map((item) => {
                  const chip = boardChipLabel(item, viewer);
                  return (
                  <article key={`${item.reviewId}:${item.stepId}`} className="boardCard">
                    <a
                      className="boardCardLink"
                      href={locationFor(...taskRoute("approval", item.reviewId, item.stepId))}
                      onClick={(e) => {
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                        e.preventDefault();
                        navigate(...taskRoute("approval", item.reviewId, item.stepId));
                      }}
                    >
                      <span className="clmCardHead">
                        <strong>{matterName(item.title)}</strong>
                        <ArrowRight />
                      </span>
                    </a>
                    {chip && (
                      <span className={`clmPill ${chip === "Yours to approve" ? "warning" : "neutral"}`}>{chip}</span>
                    )}
                    {item.lifecycleLabel && (
                      <span className="clmSub">
                        {item.lifecycleLabel}
                        {item.currentlyWith ? ` · Currently with ${item.currentlyWith}` : ""}
                      </span>
                    )}
                    {item.scopedDeviations?.length > 0 && (
                      <ul className="scopedCards" aria-label={`Scoped deviations for ${col.approverLabel}`}>
                        {item.scopedDeviations.map((deviation) => (
                          <li key={deviation}>{deviation}</li>
                        ))}
                      </ul>
                    )}
                    <LogicConditionBadge condition={item.logicCondition} />
                    {!col.assignee && <span className="clmSub">{accountLabel(item.assignee, item.assigneeUsername)}</span>}
                    <ElapsedBadge requestedAt={item.requestedAt} />
                    {item.slaDueAt && <span className="clmSub">Due {shortTime(item.slaDueAt)}</span>}
                    <span className="clmCardHead">
                      <Status status={item.status} />
                      <span className={item.overdue ? "clmPill high" : "clmSub"}>
                        {item.waitingLabel}
                        {item.overdue ? " · Past due" : ""}
                      </span>
                    </span>
                    {item.nudgeCount > 0 && (
                      <span className="clmSub">
                        Reminder logged {item.nudgeCount} time{item.nudgeCount === 1 ? "" : "s"}
                        {item.lastNudgedAt ? ` · ${shortTime(item.lastNudgedAt)}` : ""}
                      </span>
                    )}
                    {canAct && item.status === "pending" && (
                      <div className="wpActions boardActions">
                        <button
                          type="button"
                          disabled={Boolean(busy)}
                          onClick={() => act(item, "nudge")}
                        >
                          <Bell /> Nudge
                        </button>
                        <button
                          type="button"
                          className="outline"
                          disabled={Boolean(busy)}
                          onClick={() => act(item, "mintEmailToken")}
                        >
                          Prepare approval link
                        </button>
                      </div>
                    )}
                    {link?.stepId === item.stepId && (
                      <p className="clmSub boardLink">
                        Copy this signed link. Quill does not send email.{" "}
                        <a href={link.href}>{link.href}</a>
                      </p>
                    )}
                  </article>
                  );
                })}
              </div>
            );
          })}
        </div>
      )}
      {emailLinkDecisions.length > 0 && (
        <section className="clmCard" aria-label="Recorded email-link decisions">
          <div className="clmCardHead">
            <h2>Recorded email-link decisions</h2>
            <span className="clmSub">Exact timestamps from saved decisions</span>
          </div>
          {emailLinkDecisions.map((row) => (
            <p key={row.stepId} className="clmSub">
              {matterName(row.title)} · {row.approverLabel} · {row.recordLabel}
            </p>
          ))}
        </section>
      )}
    </>
  );
}

function Matter({ id, revision, tab }) {
  const desk = useDesk();
  const { role, protectedMode, toast, route, navigate } = desk;
  const query = `?id=${encodeURIComponent(id)}`;
  const approvals = useResource("/api/approvals" + query, revision);
  const lifecycle = useResource("/api/lifecycle" + query, revision);
  const board = useResource("/api/approvals/board", revision);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const canEdit = role === "owner" || role === "reviewer";
  const waiting = [approvals, lifecycle, board].find((source) => !source.data);
  if (waiting) return <LoadState source={waiting} />;

  const steps = approvals.data.approvals.filter((s) => s.status !== "superseded");
  const visible = route.stepId ? steps.filter((s) => s.id === route.stepId) : steps;
  const previous = approvals.data.approvals.filter((s) => s.status === "superseded" && s.decidedAt);
  const open = steps.filter((s) => s.status !== "approved");
  const { accounts, owner, ownerUsername } = approvals.data;
  const manages = managesMatter(desk, ownerUsername);
  // GET previews current rules. Decisions and reminders can only target saved steps.
  const saved = board.data.columns.flatMap((c) => c.items).filter((item) => item.reviewId === id);
  const needsRouting =
    open.length !== saved.length ||
    open.some((s) => !saved.some((item) => item.stepId === s.id && item.status === s.status));

  async function run(endpoint, body, message) {
    if (!canEdit || busy) return;
    setBusy(true);
    setError("");
    const post = (name, payload) =>
      response(`/api/${name}${query}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
    let ok = false;
    try {
      const result = await post(endpoint, body);
      if (endpoint === "assignments" && route.stepId && result.stepId) {
        navigate(...taskRoute("approval", id, result.stepId));
      }
      toast(message);
      ok = true;
    } catch (e) {
      toast(e.message);
      setError(e.message);
    } finally {
      setBusy(false);
    }
    approvals.reload();
    lifecycle.reload();
    board.reload();
    return ok;
  }

  const controls = { busy, canEdit, run };
  return (
    <>
      {error && (
        <p className="wpError" role="alert">
          {error}
        </p>
      )}
      {!manages && <p className="clmSub">Only the matter or workspace owner can update routing and lifecycle details.</p>}
      {protectedMode && (
        <div className="clmCard">
          {accounts ? (
            <Assignment key={ownerUsername} accounts={accounts} current={ownerUsername} label="Matter owner"
              busy={busy} onAssign={(change) => run("assignments", { kind: "matter", ...change }, "Matter owner updated")}
              warning="This changes the matter owner only. Existing obligations and approval assignments stay with their current owners." />
          ) : (
            <span className="clmSub">
              Matter owner: {accountLabel(owner, ownerUsername)}. Only workspace owners can change assignments.
            </span>
          )}
        </div>
      )}
      {tab === "approvals" ? (
        <>
          <div className="clmCardHead">
            <div>
              <h2>Approval steps</h2>
              <p className="clmSub">
                {STATE_LABELS[lifecycle.data.lifecycle.state]} · {open.length} open ·{" "}
                {steps.length - open.length} approved
              </p>
            </div>
            {manages && (
              <button
                type="button"
                className={needsRouting ? "primary" : "outline"}
                disabled={busy}
                onClick={() => run("approvals", { type: "evaluate" }, "Approval routing updated")}
              >
                <RefreshCw /> {needsRouting ? "Save routing" : "Re-evaluate routing"}
              </button>
            )}
          </div>
          {needsRouting && (
            <p className="wpNotice">
              The current requirements differ from the board. The matter or workspace owner must save routing
              before decisions can be recorded.
            </p>
          )}
          {route.stepId && (
            <div className="clmCardHead">
              {!visible.length && <span className="clmSub" role="status">This decision was replaced or is no longer available.</span>}
              <button type="button" onClick={() => navigate("approvals", { id, tab: "approvals" })}>
                Show all steps
              </button>
            </div>
          )}
          {!route.stepId && !steps.length && (
            <div className="clmCard wpEmpty">
              <ShieldCheck />
              No approvals required for the current terms.
            </div>
          )}
          {visible.map((step) => (
            <Decision key={step.id} id={id} step={step} {...controls} canEdit={canEdit && !needsRouting}
              accounts={accounts} ownerUsername={ownerUsername} />
          ))}
          {previous.length > 0 && (
            <details className="clmCard">
              <summary>Earlier decisions · {previous.length} superseded</summary>
              <p className="clmSub">These decisions do not apply to the current terms.</p>
              {previous.map((step) => (
                <p key={step.id}>
                  {step.approverLabel} · v{step.revision} · {words(step.previousStatus || step.status)}
                  {" · "}{decisionBy(step)} · {shortTime(step.decidedAt)}
                  {step.decisionNote && ` · ${step.decisionNote}`}
                </p>
              ))}
            </details>
          )}
        </>
      ) : (
        <Lifecycle
          id={id}
          data={lifecycle.data}
          approvalsOpen={open.length > 0 || needsRouting}
          {...controls}
          canEdit={manages}
        />
      )}
    </>
  );
}

function Decision({ id, step, canEdit, busy, run, accounts, ownerUsername }) {
  const desk = useDesk();
  const { protectedMode, toast } = desk;
  const [note, setNote] = useState("");
  const [approvalLink, setApprovalLink] = useState("");
  const pending = step.status === "pending";
  const revision = step.status === "revision_requested";
  const assigned = Boolean(step.assigneeUsername);
  const mine = mayDecide(desk, step.assigneeUsername);
  const canDecide = canEdit && mine;
  const canRemind = canEdit && pending && (!protectedMode ||
    (assigned && (mine || managesMatter(desk, ownerUsername))));
  const decide = (decision) =>
    run(
      "approvals",
      { type: "decide", stepId: step.id, decision, note: note.trim(), resolveRevision: revision },
      decision === "approved" ? `${step.approverLabel} approval recorded` : "Revision requested",
    );
  return (
    <article className="clmCard" data-step-id={step.id} aria-label={step.approverLabel}>
      <div className="clmCardHead">
        <h3>
          {step.approverLabel} · {accountLabel(step.assignee, step.assigneeUsername)}
        </h3>
        <Status status={step.status} />
      </div>
      <LogicConditionBadge condition={step.logicCondition} />
      <ElapsedBadge requestedAt={step.requestedAt} />
      {step.status !== "approved" && <Assignment accounts={accounts} current={step.assigneeUsername} label={`${step.approverLabel} approver`}
        busy={busy} warning="Reassignment replaces this request and any dependent decisions. Previous decisions remain in the history."
        onAssign={(change) => run("assignments", {
          kind: "approval", stepId: step.id, expectedStatus: step.status, ...change,
        }, "Approver updated")} />}
      {protectedMode && !assigned && (
        <p className="clmSub">A workspace owner must assign an approver before a decision can be recorded.</p>
      )}
      {protectedMode && assigned && !mine && (pending || revision) && (
        <p className="clmSub">Only @{step.assigneeUsername} can record a decision on this step.</p>
      )}
      {step.decidedBy ? (
        <p className="clmSub">
          {decisionBy(step)} · {decisionRecordLabel(step) || shortTime(step.decidedAt)}
          {step.decisionNote && ` · ${step.decisionNote}`}
        </p>
      ) : (
        step.slaDueAt && <p className="clmSub">Due {shortTime(step.slaDueAt)}</p>
      )}
      {revision && (
        <p className="wpNotice">
          Revise the terms in Review and re-evaluate routing, or explain why the current terms now meet the request.
        </p>
      )}
      {canDecide && (pending || revision) && (
        <div className="wpActions">
          <input
            aria-label={`Decision note for ${step.approverLabel}`}
            placeholder={revision ? "Resolution (required)" : "Decision note (optional)"}
            value={note}
            maxLength={1000}
            disabled={busy}
            onChange={(e) => setNote(e.target.value)}
          />
          <button type="button" className="primary" disabled={busy || (revision && !note.trim())} onClick={() => decide("approved")}>
            <Check /> {revision ? "Resolve and approve" : "Approve"}
          </button>
          {pending && <button type="button" className="outline" disabled={busy} onClick={() => decide("revision_requested")}>
            <RotateCcw /> Request revision
          </button>}
        </div>
      )}
      {canRemind && (
        <div className="wpActions">
          <button type="button" disabled={busy}
            onClick={() => run("approvals", { type: "nudge", stepId: step.id }, "Reminder logged · No email sent")}>
            <Bell /> Nudge ({step.nudgeCount || 0})
          </button>
          <button type="button" className="outline" disabled={busy}
            onClick={async () => {
              try {
                const result = await response(`/api/approvals?id=${encodeURIComponent(id)}`, {
                  method: "POST",
                  headers: { "Content-Type": "application/json" },
                  body: JSON.stringify({ type: "mintEmailToken", stepId: step.id }),
                });
                const href = `${location.origin}/?view=approve&token=${encodeURIComponent(result.emailLink.token)}`;
                setApprovalLink(href);
                try {
                  await navigator.clipboard.writeText(href);
                } catch {
                  /* The link remains visible for copying. */
                }
                toast("Approval link ready · Quill did not send email");
              } catch (error) {
                toast(error.message);
              }
            }}>
            Prepare approval link
          </button>
        </div>
      )}
      {approvalLink && (
        <p className="clmSub boardLink">
          Copy this signed link. Quill does not send email. <a href={approvalLink}>{approvalLink}</a>
        </p>
      )}
    </article>
  );
}

const stages = HAPPY_PATH_STATES;
const nextStage = {
  draft: ["internal_review", "Start internal review"],
  internal_review: ["approval", "Start approval"],
  approval: ["counterparty_review", "Send to counterparty"],
  counterparty_review: ["ready_for_signature", "Mark ready for signature"],
  ready_for_signature: ["out_for_signature", "Mark out for signature"],
  out_for_signature: ["signed", "Record as signed"],
  signed: ["active", "Activate Contract"],
};
const secondaryStage = {
  internal_review: ["counterparty_review", "Send to counterparty"],
  approval: ["ready_for_signature", "Mark ready for signature"],
  counterparty_review: ["internal_review", "Return to internal review"],
};

function ActivateContractDialog({ gate, approvalsOpen, busy, blocked, onClose, onConfirm }) {
  const ref = useRef(null);
  useEffect(() => {
    const dlg = ref.current;
    dlg.showModal();
    return () => dlg.close();
  }, []);
  return (
    <dialog
      ref={ref}
      className="activateDialog"
      aria-labelledby="activate-contract-title"
      onCancel={onClose}
      onClick={(e) => {
        if (e.target === ref.current) onClose();
      }}
    >
      <div className="dialogBody">
        <div className="line modalTitle">
          <h2 id="activate-contract-title">Activate Contract</h2>
        </div>
        <p>
          Confirm that this signed matter should become Active. Quill will record the activation,
          extract obligations from the accepted terms, and start any renewal watch. This does not
          send a signature request.
        </p>
        <ul>
          <li>Metadata verified: {gate.verifiedMetadata ? "Yes" : "No"}</li>
          <li>Hygiene passed: {gate.hygienePassed ? "Yes" : "No"}</li>
          <li>Approvals complete: {gate.approvalsComplete && !approvalsOpen ? "Yes" : "No"}</li>
          <li>Consistency clean: {gate.consistencyClean ? "Yes" : "No"}</li>
        </ul>
        {gate.blockers.map((blocker) => (
          <p key={blocker} className="wpError">{blocker}</p>
        ))}
        <div className="wpActions">
          <button type="button" className="primary" disabled={busy || blocked} onClick={onConfirm}>
            Confirm activation
          </button>
          <button type="button" className="outline" disabled={busy} onClick={onClose}>
            Keep signed
          </button>
        </div>
      </div>
    </dialog>
  );
}

function Lifecycle({ id, data, approvalsOpen, canEdit, busy, run }) {
  const { navigate, doc, openDoc } = useDesk();
  const units = useResource("/api/business-units");
  const vendors = useResource("/api/vendors");
  const [unit, setUnit] = useState(data.businessUnit?.id || "");
  const inferred = data.vendorSource === "inferred" ? data.vendor : null;
  const [vendor, setVendor] = useState(inferred ? "" : data.vendor?.id || "");
  const [value, setValue] = useState(data.dealVariables?.contractValueUsd ?? "");
  const [closeDate, setCloseDate] = useState(data.dealVariables?.estimatedCloseDate || "");
  const [accountTier, setAccountTier] = useState(data.dealVariables?.accountTier || "");
  const [tags, setTags] = useState((data.tags || []).join(", "));
  const { lifecycle, gate } = data;
  const { state } = lifecycle;
  const current = stages.indexOf(state);
  const [to, label] = nextStage[state] || [];
  const [altTo, altLabel] = secondaryStage[state] || [];
  const withWhom = currentlyWithLabel(lifecycle.ballInCourt, state);
  const [confirming, setConfirming] = useState(false);
  const blocked =
    (to === "active" && !gate.canActivate)
    || (["ready_for_signature", "out_for_signature", "signed"].includes(to) && (approvalsOpen || !gate.approvalsComplete))
    || (state === "approval" && to === "counterparty_review" && (approvalsOpen || !gate.approvalsComplete));
  const disabled = busy || !canEdit;
  function save(e) {
    e.preventDefault();
    run(
      "lifecycle",
      {
        businessUnitId: unit || null,
        vendorId: vendor || null,
        dealVariables: {
          contractValueUsd: value === "" ? null : Number(value),
          estimatedCloseDate: closeDate || null,
          accountTier: accountTier || null,
        },
        tags: tags.split(",").map((item) => item.trim()).filter(Boolean),
      },
      "Matter details saved",
    );
  }
  return (
    <>
      <div className="clmCard">
        <div className="clmCardHead">
          <h2>{STATE_LABELS[state]}</h2>
          {withWhom && (
            <span className={`clmPill ${lifecycle.ballInCourt === "external" ? "warning" : lifecycle.ballInCourt === "agents" ? "ok" : "info"}`}>
              Currently with {withWhom}
            </span>
          )}
          <span className="clmSub">
            {lifecycle.slaDueAt ? `Due ${shortTime(lifecycle.slaDueAt)}` : "No open turnaround clock"}
          </span>
        </div>
        {current >= 0 && (
          <div className="fsmStepper" aria-label="Contract lifecycle">
            {stages.map((stage, i) => (
              <div
                key={stage}
                className={`fsmStep ${i < current ? "done" : i === current ? "active" : ""}`}
                aria-current={i === current ? "step" : undefined}
              >
                <span className="stepDot">{i < current ? "✓" : i + 1}</span>
                {STATE_LABELS[stage]}
              </div>
            ))}
          </div>
        )}
        {["cancelled", "terminated", "expired"].includes(state) && (
          <p className="clmSub">This matter is in a terminal state: {STATE_LABELS[state]}.</p>
        )}
        {["ready_for_signature", "out_for_signature", "signed"].includes(state) && (
          <p className="clmSub">
            Ready for Signature, Out for Signature, and Signed stay tracking stages.
          </p>
        )}
        <div className="wpActions">
          {canEdit && to && to !== "active" && (
            <button
              type="button"
              className="primary"
              disabled={busy || blocked}
              onClick={() => run("lifecycle", { to }, `Moved to ${STATE_LABELS[to]}`)}
            >
              {label} <ArrowRight />
            </button>
          )}
          {canEdit && to === "active" && (
            <button
              type="button"
              className="primary"
              disabled={busy || blocked}
              onClick={() => setConfirming(true)}
            >
              Activate Contract <ArrowRight />
            </button>
          )}
          {canEdit && altTo && (
            <button
              type="button"
              className="outline"
              disabled={busy || ((altTo === "ready_for_signature" || (state === "approval" && altTo === "counterparty_review")) && (approvalsOpen || !gate.approvalsComplete))}
              onClick={() => run("lifecycle", { to: altTo }, `Moved to ${STATE_LABELS[altTo]}`)}
            >
              {altLabel}
            </button>
          )}
          {canEdit && state === "approval" && (
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={() => run("lifecycle", { reversibleAction: "cancel_approval" }, "Approval cancelled")}
            >
              <RotateCcw /> Cancel approval
            </button>
          )}
          {canEdit && ["out_for_signature", "signed"].includes(state) && (
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={() => run("lifecycle", { reversibleAction: "revoke_signature" }, "Signature state revoked")}
            >
              <RotateCcw /> Revoke signature state
            </button>
          )}
          {canEdit && ["internal_review", "approval", "counterparty_review", "ready_for_signature"].includes(state) && (
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={() => run("lifecycle", { reversibleAction: "redraft" }, "Returned to draft")}
            >
              <RotateCcw /> Redraft
            </button>
          )}
          {canEdit && !["signed", "active", "cancelled", "terminated", "expired"].includes(state) && (
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={() => run("lifecycle", { to: "cancelled" }, "Contract cancelled")}
            >
              Cancel contract
            </button>
          )}
          {canEdit && state === "cancelled" && (
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={() => run("lifecycle", { reversibleAction: "restore_draft" }, "Restored to draft")}
            >
              Restore to draft
            </button>
          )}
          {canEdit && state === "active" && (
            <>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => run("lifecycle", { to: "terminated" }, "Contract terminated")}
              >
                Terminate
              </button>
              <button
                type="button"
                className="outline"
                disabled={busy}
                onClick={() => run("lifecycle", { to: "expired" }, "Contract expired")}
              >
                Mark expired
              </button>
            </>
          )}
          <button type="button" onClick={() => navigate("approvals", { id, tab: "approvals" })}>
            View decisions <ArrowRight />
          </button>
        </div>
      </div>
      {data.vendorRecord && (
        <div className="clmCard">
          <VendorMatterRecord
            record={data.vendorRecord}
            onCite={(citation) => citation?.clauseId && openDoc(id, citation)}
          />
        </div>
      )}
      {doc?.id === id && (
        <div className="clmCard">
          <NegotiationTimeline doc={doc} />
        </div>
      )}
      <CrmMatterCard
        id={id}
        canEdit={canEdit}
        revision={data}
        onPulled={(next) => {
          if (next?.recorded?.dealValueUsd != null) setValue(next.recorded.dealValueUsd);
          if (next?.recorded?.closeDate) setCloseDate(next.recorded.closeDate);
          if (next?.recorded?.accountTier) setAccountTier(next.recorded.accountTier);
        }}
      />
      <SignatureEnvelopeCard id={id} state={state} canEdit={canEdit} revision={data} />
      <CollaborationCard id={id} canManage={canEdit} revision={data} />
      {confirming && (
        <ActivateContractDialog
          gate={gate}
          approvalsOpen={approvalsOpen}
          busy={busy}
          blocked={blocked}
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            if (await run("lifecycle", { to: "active", confirmActivate: true }, "Contract activated")) {
              setConfirming(false);
            }
          }}
        />
      )}
      {!units.data || !vendors.data ? (
        <LoadState source={!units.data ? units : vendors} />
      ) : (
        <form className="clmCard" onSubmit={save}>
          <div className="clmCardHead">
            <h3>Matter details</h3>
            <span className="clmSub">Policy: {reason(data.policy?.inheritedFrom) || "Global"}</span>
          </div>
          <div className="govGrid">
            <label>
              Business unit
              <select value={unit} disabled={disabled} onChange={(e) => setUnit(e.target.value)}>
                <option value="">Global policy</option>
                {units.data.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.code})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Vendor
              <select value={vendor} disabled={disabled} onChange={(e) => setVendor(e.target.value)}>
                <option value="">{inferred ? `Matched: ${inferred.legalName}` : "Match from contract"}</option>
                {vendors.data.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.legalName} · Risk {v.riskScore} ({v.criticality})
                  </option>
                ))}
              </select>
              {inferred && !vendor && (
                <span className="clmSub">
                  Select the matched directory vendor to confirm it for activation.
                </span>
              )}
            </label>
            <label>
              Contract value (USD)
              <input
                type="number"
                min="0.01"
                step="0.01"
                placeholder="No override"
                value={value}
                disabled={disabled}
                onChange={(e) => setValue(e.target.value)}
              />
              <span className="clmSub">
                {data.dealMetrics?.contractValueSource === "inferred"
                  ? `Inferred from contract: $${data.dealMetrics.contractValueUsd.toLocaleString("en-US")}`
                  : data.dealMetrics?.contractValueSource === "metadata"
                    ? "Recorded amount takes precedence. Clear to use the contract."
                    : "No clear price found in the contract."}
              </span>
            </label>
            <label>
              Est. Deal Close Date
              <input
                type="date"
                value={closeDate}
                disabled={disabled}
                onChange={(e) => setCloseDate(e.target.value)}
              />
              <span className="clmSub">
                {closeDate ? "Recorded close date used by the Horizon morning brief." : "Close date not recorded."}
              </span>
            </label>
            <label>
              Account tier
              <select value={accountTier} disabled={disabled} onChange={(e) => setAccountTier(e.target.value)}>
                <option value="">Not recorded</option>
                <option value="Strategic">Strategic</option>
                <option value="Growth">Growth</option>
                <option value="Standard">Standard</option>
              </select>
              <span className="clmSub">
                {accountTier ? "Recorded account tier stays on this matter." : "Account tier is recorded on the matter or pulled from the CRM."}
              </span>
            </label>
            <label>
              Custom tags
              <input
                value={tags}
                disabled={disabled}
                onChange={(e) => setTags(e.target.value)}
                placeholder="saas, auto-renew"
              />
              <span className="clmSub">Comma-separated tags used by repository search.</span>
            </label>
          </div>
          {canEdit && (
            <div>
              <button type="submit" className="outline" disabled={busy}>
                Save details
              </button>
            </div>
          )}
        </form>
      )}
      <div className="clmCard">
        <div className="clmCardHead">
          <h3>Activation checks</h3>
          <span className={`clmPill ${gate.canActivate && !approvalsOpen ? "ok" : "warning"}`}>
            {gate.canActivate && !approvalsOpen ? "All checks passed" : "Action needed"}
          </span>
        </div>
        {gate.blockers.map((blocker) => (
          <p key={blocker}>{blocker}</p>
        ))}
        {approvalsOpen && gate.approvalsComplete && (
          <p>Check the latest approval routing and complete all required decisions.</p>
        )}
      </div>
    </>
  );
}

function Runtime() {
  const { navigate } = useDesk();
  const source = useResource("/api/workflows/runtime");
  if (!source.data) return <LoadState source={source} />;
  const { workflows, runtime } = source.data;
  return (
    <div className="clmCard">
      <div className="clmCardHead">
        <h2>Workspace activity</h2>
        <span className="clmPill info">
          {words(runtime.kind)} · {runtime.durable ? "Saved history" : "Temporary history"}
        </span>
        <button type="button" onClick={source.reload}>
          <RefreshCw /> Refresh
        </button>
      </div>
      {!workflows.length && <p className="clmSub">No workflow activity yet.</p>}
      {workflows.map((wf) => (
        <div className="clmFeedRow" key={wf.workflowId}>
          <div>
            <strong>{matterName(wf.input?.title) || words(wf.workflowType)}</strong>
            <p className="clmSub">
              {wf.input?.title && `${words(wf.workflowType)} · `}
              {wf.updatedAt && `${shortTime(wf.updatedAt)} · `}
              Events: {wf.signals?.length || 0} · Timers: {wf.timers?.length || 0}
            </p>
          </div>
          <div className="wpActions">
            <span className={`clmPill ${wf.status === "completed" ? "ok" : "info"}`}>{words(wf.status)}</span>
            {wf.input?.reviewId && (
              <button
                type="button"
                onClick={() => navigate("approvals", { id: wf.input.reviewId, tab: "approvals" })}
              >
                Decisions <ArrowRight />
              </button>
            )}
            {wf.input?.sessionId && (
              <button type="button" onClick={() => navigate("intake", { tab: "sessions" })}>
                Sessions <ArrowRight />
              </button>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}

const emptyVendorDraft = () => ({
  id: "",
  legalName: "",
  aliases: "",
  jurisdiction: "Delaware",
  category: "Software / Services",
  criticality: "medium",
  riskScore: 50,
  vendorOwner: "",
  annualizedSpendUsd: 0,
  primaryBusinessUnitIds: [],
  infoSec: {
    status: "not_started",
    soc2Expiry: "",
    isoExpiry: "",
    dataCategories: "",
    subProcessors: "",
    dpaRequired: false,
  },
});

function draftFromVendor(vendor) {
  return {
    id: vendor.id || "",
    legalName: vendor.legalName || "",
    aliases: (vendor.aliases || []).join(", "),
    jurisdiction: vendor.jurisdiction || "Delaware",
    category: vendor.category || "",
    criticality: vendor.criticality || "medium",
    riskScore: vendor.riskScore ?? 50,
    vendorOwner: vendor.vendorOwner || "",
    annualizedSpendUsd: vendor.annualizedSpendUsd ?? 0,
    primaryBusinessUnitIds: vendor.primaryBusinessUnitIds || [],
    infoSec: {
      status: vendor.infoSec?.status || "not_started",
      soc2Expiry: vendor.infoSec?.soc2Expiry || "",
      isoExpiry: vendor.infoSec?.isoExpiry || "",
      dataCategories: (vendor.infoSec?.dataCategories || []).join(", "),
      subProcessors: (vendor.infoSec?.subProcessors || []).join(", "),
      dpaRequired: Boolean(vendor.infoSec?.dpaRequired),
    },
  };
}

function splitList(value) {
  return String(value || "")
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
}

function VendorEditor({ draft, units, busy, onChange, onCancel, onSave }) {
  const set = (patch) => onChange({ ...draft, ...patch });
  const setInfo = (patch) => onChange({ ...draft, infoSec: { ...draft.infoSec, ...patch } });
  return (
    <form
      className="clmCard vendorEditor"
      onSubmit={(event) => {
        event.preventDefault();
        onSave();
      }}
    >
      <div className="clmCardHead">
        <h2>{draft.id ? "Edit vendor" : "Add vendor"}</h2>
        <button type="button" className="outline" onClick={onCancel} disabled={busy}>
          Cancel
        </button>
      </div>
      <div className="govGrid">
        <label>
          Legal name
          <input required value={draft.legalName} onChange={(e) => set({ legalName: e.target.value })} />
        </label>
        <label>
          Aliases
          <input value={draft.aliases} onChange={(e) => set({ aliases: e.target.value })} placeholder="Comma-separated" />
        </label>
        <label>
          Category
          <input value={draft.category} onChange={(e) => set({ category: e.target.value })} />
        </label>
        <label>
          Jurisdiction
          <input value={draft.jurisdiction} onChange={(e) => set({ jurisdiction: e.target.value })} />
        </label>
        <label>
          Criticality
          <select value={draft.criticality} onChange={(e) => set({ criticality: e.target.value })}>
            {["low", "medium", "high", "critical"].map((level) => (
              <option key={level} value={level}>
                {words(level)}
              </option>
            ))}
          </select>
        </label>
        <label>
          Risk score
          <input
            type="number"
            min="0"
            max="100"
            value={draft.riskScore}
            onChange={(e) => set({ riskScore: Number(e.target.value) })}
          />
        </label>
        <label>
          Vendor owner
          <input value={draft.vendorOwner} onChange={(e) => set({ vendorOwner: e.target.value })} />
        </label>
        <label>
          Annual spend (USD)
          <input
            type="number"
            min="0"
            value={draft.annualizedSpendUsd}
            onChange={(e) => set({ annualizedSpendUsd: Number(e.target.value) })}
          />
        </label>
        <label>
          Security review
          <select value={draft.infoSec.status} onChange={(e) => setInfo({ status: e.target.value })}>
            {["not_started", "in_review", "approved", "approved_with_conditions", "rejected"].map((status) => (
              <option key={status} value={status}>
                {words(status)}
              </option>
            ))}
          </select>
        </label>
        <label>
          SOC 2 expiry
          <input type="date" value={draft.infoSec.soc2Expiry} onChange={(e) => setInfo({ soc2Expiry: e.target.value })} />
        </label>
        <label>
          ISO expiry
          <input type="date" value={draft.infoSec.isoExpiry} onChange={(e) => setInfo({ isoExpiry: e.target.value })} />
        </label>
        <label>
          Data categories
          <input
            value={draft.infoSec.dataCategories}
            onChange={(e) => setInfo({ dataCategories: e.target.value })}
            placeholder="pii, assessment_records"
          />
        </label>
        <label>
          Sub-processors
          <input
            value={draft.infoSec.subProcessors}
            onChange={(e) => setInfo({ subProcessors: e.target.value })}
            placeholder="Comma-separated"
          />
        </label>
        <label className="clmCheck">
          <input
            type="checkbox"
            checked={draft.infoSec.dpaRequired}
            onChange={(e) => setInfo({ dpaRequired: e.target.checked })}
          />
          Data processing agreement required
        </label>
        <fieldset className="vendorUnits">
          <legend>Business units</legend>
          {(units || []).map((unit) => (
            <label key={unit.id} className="clmCheck">
              <input
                type="checkbox"
                checked={draft.primaryBusinessUnitIds.includes(unit.id)}
                onChange={(e) =>
                  set({
                    primaryBusinessUnitIds: e.target.checked
                      ? [...draft.primaryBusinessUnitIds, unit.id]
                      : draft.primaryBusinessUnitIds.filter((id) => id !== unit.id),
                  })
                }
              />
              {unit.name}
            </label>
          ))}
        </fieldset>
      </div>
      <button type="submit" className="primary" disabled={busy}>
        Save vendor
      </button>
    </form>
  );
}

function VendorDirectory() {
  const { route, navigate, role, toast } = useDesk();
  const vendors = useResource("/api/vendors");
  const units = useResource("/api/business-units");
  const workspacePolicy = useResource("/api/workspace-policy");
  const [search, setSearch] = useState("");
  const [unitId, setUnitId] = useState("");
  const [criticality, setCriticality] = useState("");
  const [draft, setDraft] = useState(null);
  const [busy, setBusy] = useState(false);
  const canEdit = role === "owner" || role === "reviewer";
  const showUnits = route.tab === "units";
  const filtered = vendors.data?.filter(
    (v) =>
      (!unitId || v.primaryBusinessUnitIds?.includes(unitId)) &&
      (!criticality || criticality === v.criticality) &&
      [v.legalName, v.category, v.vendorOwner, ...(v.aliases || [])]
        .join(" ")
        .toLowerCase()
        .includes(search.toLowerCase().trim()),
  );
  return (
    <div className="clmWrap workflowPage">
      <nav className="clmTabs" aria-label="Vendor directory">
        <button
          type="button"
          aria-current={!showUnits ? "page" : undefined}
          onClick={() => navigate("vendors", { tab: "vendors" })}
        >
          <Building2 /> Vendors {vendors.data && <span className="clmTabBadge">{vendors.data.length}</span>}
        </button>
        <button
          type="button"
          aria-current={showUnits ? "page" : undefined}
          onClick={() => navigate("vendors", { tab: "units" })}
        >
          <ShieldCheck /> Business units{" "}
          {units.data && <span className="clmTabBadge">{units.data.length}</span>}
        </button>
      </nav>
      {showUnits ? (
        !units.data ? (
          <LoadState source={units} />
        ) : (
          <div className="wpProfiles">
            {units.data.map((unit) => {
              const policy = resolveEffectivePolicy(workspacePolicy.data?.policy, unit);
              return (
                <article key={unit.id} className="clmCard">
                  <div className="clmCardHead">
                    <h3>{unit.name}</h3>
                    <span className="clmPill info">{unit.code}</span>
                  </div>
                  <dl className="wpFacts">
                    <dt>Cost center</dt>
                    <dd>{unit.costCenter}</dd>
                    <dt>Legal lead</dt>
                    <dd>{unit.legalLead}</dd>
                    <dt>Vendor manager</dt>
                    <dd>{unit.vendorManager}</dd>
                    <dt>Review target</dt>
                    <dd>{policy.turnaroundTargetBusinessDays} business days</dd>
                    <dt>Use standard terms below</dt>
                    <dd>{money(policy.paperDeflectionThresholdUsd)}</dd>
                    <dt>Escalate at</dt>
                    <dd>
                      {money(policy.earlyEscalationValueUsd)} or risk {policy.earlyEscalationRiskScore}
                    </dd>
                  </dl>
                  <LinkedMatters query={`buId=${encodeURIComponent(unit.id)}`} />
                </article>
              );
            })}
            {!units.data.length && <p className="clmSub">No business units recorded.</p>}
          </div>
        )
      ) : !vendors.data ? (
        <LoadState source={vendors} />
      ) : (
        <>
          <div className="clmCard wpToolbar">
            <label>
              Search vendors
              <input
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Name, category or owner"
              />
            </label>
            <label>
              Business unit
              <select value={unitId} onChange={(e) => setUnitId(e.target.value)}>
                <option value="">All business units</option>
                {units.data?.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Criticality
              <select value={criticality} onChange={(e) => setCriticality(e.target.value)}>
                <option value="">All levels</option>
                {["critical", "high", "medium", "low"].map((level) => (
                  <option key={level} value={level}>
                    {words(level)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              onClick={() => {
                setSearch("");
                setCriticality("");
                setUnitId("");
              }}
            >
              Clear filters
            </button>
          </div>
          {units.error && <LoadState source={units} />}
          <div className="clmCardHead">
            <h2>Vendor profiles ({filtered.length})</h2>
            <span className="clmSub">
              Annual spend: {money(filtered.reduce((sum, v) => sum + (v.annualizedSpendUsd ?? 0), 0))}
            </span>
            {canEdit && !draft && (
              <button type="button" className="primary" onClick={() => setDraft(emptyVendorDraft())}>
                Add vendor
              </button>
            )}
          </div>
          {draft && (
            <VendorEditor
              draft={draft}
              units={units.data}
              busy={busy}
              onChange={setDraft}
              onCancel={() => setDraft(null)}
              onSave={async () => {
                setBusy(true);
                try {
                  await response("/api/vendors", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                      ...(draft.id ? { id: draft.id } : {}),
                      legalName: draft.legalName,
                      aliases: splitList(draft.aliases),
                      jurisdiction: draft.jurisdiction,
                      category: draft.category,
                      criticality: draft.criticality,
                      riskScore: Number(draft.riskScore),
                      vendorOwner: draft.vendorOwner,
                      annualizedSpendUsd: Number(draft.annualizedSpendUsd) || 0,
                      primaryBusinessUnitIds: draft.primaryBusinessUnitIds,
                      infoSec: {
                        status: draft.infoSec.status,
                        soc2Expiry: draft.infoSec.soc2Expiry || null,
                        isoExpiry: draft.infoSec.isoExpiry || null,
                        dataCategories: splitList(draft.infoSec.dataCategories),
                        subProcessors: splitList(draft.infoSec.subProcessors),
                        dpaRequired: draft.infoSec.dpaRequired,
                      },
                    }),
                  });
                  toast("Vendor saved");
                  setDraft(null);
                  vendors.reload();
                } catch (error) {
                  toast(error.message);
                } finally {
                  setBusy(false);
                }
              }}
            />
          )}
          <div className="wpProfiles">
            {!filtered.length && <p className="clmCard wpEmpty">No vendors match these filters.</p>}
            {filtered.map((v) => (
              <article key={v.id} className="clmCard">
                <div className="clmCardHead">
                  <h3>{v.legalName}</h3>
                  <span
                    className={`clmPill ${v.riskScore >= 70 ? "high" : v.riskScore >= 45 ? "warning" : "ok"}`}
                  >
                    Risk {v.riskScore}/100
                  </span>
                </div>
                <p className="clmSub">
                  {v.category} · {v.jurisdiction}
                </p>
                <dl className="wpFacts">
                  <dt>Owner</dt>
                  <dd>{v.vendorOwner}</dd>
                  <dt>Criticality</dt>
                  <dd>{words(v.criticality)}</dd>
                  <dt>Security review</dt>
                  <dd>{words(v.infoSec?.status)}</dd>
                  <dt>SOC 2 expiry</dt>
                  <dd>{v.infoSec?.soc2Expiry || "Not recorded"}</dd>
                  <dt>ISO expiry</dt>
                  <dd>{v.infoSec?.isoExpiry || "Not recorded"}</dd>
                  <dt>Data categories</dt>
                  <dd>{v.infoSec?.dataCategories?.length ? v.infoSec.dataCategories.map(words).join(", ") : "Not recorded"}</dd>
                  <dt>Sub-processors</dt>
                  <dd>{v.infoSec?.subProcessors?.length ? v.infoSec.subProcessors.join(", ") : "Not recorded"}</dd>
                  <dt>Data processing agreement</dt>
                  <dd>{v.infoSec?.dpaRequired ? "Required" : "Not required"}</dd>
                  <dt>Annual spend</dt>
                  <dd>{v.annualizedSpendUsd == null ? "Not recorded" : money(v.annualizedSpendUsd)}</dd>
                  <dt>Business units</dt>
                  <dd>
                    {units.data
                      ?.filter((b) => v.primaryBusinessUnitIds?.includes(b.id))
                      .map((b) => b.name)
                      .join(", ") || "—"}
                  </dd>
                </dl>
                {canEdit && (
                  <button type="button" className="outline" onClick={() => setDraft(draftFromVendor(v))}>
                    Edit vendor
                  </button>
                )}
                <LinkedMatters query={`vendorId=${encodeURIComponent(v.id)}`} />
              </article>
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function LinkedMatters({ query }) {
  const [expanded, setExpanded] = useState(false);
  return (
    <details className="wpDetails" onToggle={(e) => setExpanded(e.currentTarget.open)}>
      <summary>Linked matters</summary>
      {expanded && <MatterList query={query} />}
    </details>
  );
}

function MatterList({ query }) {
  const { openDoc, navigate } = useDesk();
  const source = useResource(`/api/search?${query}`);
  if (!source.data) return <LoadState source={source} />;
  const { results, total } = source.data;
  return (
    <>
      {!results.length && <p className="clmSub">No matters linked yet.</p>}
      {total > results.length && (
        <p className="clmSub">
          Showing {results.length} of {total} matters
        </p>
      )}
      {results.map((matter) => (
        <div className="clmFeedRow" key={matter.docId}>
          <button type="button" onClick={() => openDoc(matter.docId)}>
            {matterName(matter.title)}
          </button>
          <button type="button" onClick={() => navigate("approvals", { id: matter.docId, tab: "lifecycle" })}>
            {STATE_LABELS[matter.lifecycleState]} <ArrowRight />
          </button>
        </div>
      ))}
    </>
  );
}

export function EmailApprovalPage() {
  const { route, navigate, toast, protectedMode } = useDesk();
  const token = route.token || "";
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [record, setRecord] = useState("");
  useEffect(() => {
    let current = true;
    setError("");
    setPreview(null);
    if (!token) {
      setError("This approval link is missing its signed token.");
      return undefined;
    }
    response(`/api/approvals/email?token=${encodeURIComponent(token)}`).then(
      (data) => current && setPreview(data),
      (err) => current && setError(err.message),
    );
    return () => {
      current = false;
    };
  }, [token]);
  async function decide() {
    if (!preview || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await response("/api/approvals/email", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, decision: "approved" }),
      });
      const step = (result.approvals || []).find((item) => item.id === preview.stepId);
      setRecord(decisionRecordLabel(step) || "Approved · from email link");
      toast("Approval recorded · from email link");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="clmWrap workflowPage">
      <section className="clmCard emailApproval" aria-label="Email-link approval">
        <div className="clmCardHead">
          <h2>Approval link</h2>
          <span className="clmSub">Quill does not send email. This page records a signed decision.</span>
        </div>
        {error && <p className="wpError" role="alert">{error}</p>}
        {!preview && !error && <p className="clmSub" role="status">Checking the signed approval link…</p>}
        {preview && (
          <>
            <h3>{matterName(preview.title)}</h3>
            <p className="clmSub">
              {preview.approverLabel} · {preview.assignee || "Unassigned"}
            </p>
            {preview.dependencyLabel && <span className="clmPill warning">{preview.dependencyLabel}</span>}
            {preview.lifecycleState && (
              <p className="clmSub">
                {STATE_LABELS[preview.lifecycleState] || preview.lifecycleState}
                {preview.currentlyWith ? ` · Currently with ${preview.currentlyWith}` : ""}
              </p>
            )}
            {preview.scopedDeviations?.length > 0 && (
              <ul className="scopedCards">
                {preview.scopedDeviations.map((deviation) => (
                  <li key={deviation}>{deviation}</li>
                ))}
              </ul>
            )}
            <LogicConditionBadge condition={preview.logicCondition} />
            <ElapsedBadge requestedAt={preview.requestedAt} />
            <p className="clmSub">{preview.waitingLabel}</p>
            {protectedMode && (
              <p className="clmSub">A protected workspace also requires the assigned account to be signed in.</p>
            )}
            {record ? (
              <p className="wpNotice" role="status">{record}</p>
            ) : (
              <div className="wpActions">
                <button type="button" className="primary" disabled={busy} onClick={decide}>
                  <Check /> Approve
                </button>
              </div>
            )}
            <button
              type="button"
              className="outline"
              onClick={() => navigate("approvals", { id: preview.reviewId, tab: "approvals", stepId: preview.stepId })}
            >
              Open matter decisions <ArrowRight />
            </button>
          </>
        )}
      </section>
    </div>
  );
}
