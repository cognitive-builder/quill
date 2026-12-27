import { compareHiddenChanges, priorityRank } from "../domain/priorities.js";
import { OBLIGATION_CATEGORY_LABELS } from "../domain/obligations.js";
import { taskRoute } from "./navigation.js";

// Shared by the dashboard and repository: a drill-down always uses the same
// contract predicate as its count, including records without a BU or value.
export const stages = [
  "draft", "internal_review", "approval", "counterparty_review",
  "ready_for_signature", "out_for_signature", "signed", "active",
  "cancelled", "terminated", "expired",
];
export const bands = [
  { id: "high", label: "High", range: "65–100", color: "#df655c" },
  { id: "medium", label: "Medium", range: "45–64", color: "#edaf48" },
  { id: "low", label: "Low", range: "0–44", color: "#1b9b89" },
  { id: "unscored", label: "Unscored", range: "", color: "#abb8cf" },
];
export const focusLabels = {
  changes: "Open changes",
  hidden: "Hidden redlines",
  walkaway: "Walk-away clauses",
  pending: "Contracts pending approval",
  approvals: "Open approval steps",
  overdue: "Overdue approvals",
  obligations: "Open obligations",
  renewals: "Open renewals",
  auto: "Auto-renewals",
};
export const label = (s) => s.replaceAll("_", " ").replace(/^./, (c) => c.toUpperCase());
const fold = (s) => (s || "").trim().toLowerCase();

export function accountLabel(name, username) {
  return username ? `${name} · @${username}` : name || "Unassigned";
}

export function matterReference({ title, matter, docId }) {
  return matter && matter !== title ? matter : `Matter ${docId}`;
}

export function riskBand(score) {
  // Use the portfolio risk map's high-risk boundary.
  if (!Number.isFinite(score)) return "unscored";
  return score >= 65 ? "high" : score >= 45 ? "medium" : "low";
}

export function valueSourceLabel(source) {
  return source === "metadata" ? "Recorded" : source === "inferred" ? "Inferred" : "";
}

export function records(points, columns, obligations) {
  const docs = points.map((p) => ({
    ...p,
    unit: p.buId || "unassigned",
    buName: p.buName || p.buId || "Unassigned",
    stage: p.lifecycleState || "draft",
    owner: accountLabel(p.owner?.trim(), p.ownerUsername),
    vendor: p.vendorId || "unassigned",
    risk: riskBand(p.overallRiskScore),
    value: Number.isFinite(p.contractValueUsd) && p.contractValueUsd > 0 ? p.contractValueUsd : null,
    approvals: [],
    obligations: [],
    renewals: [],
  }));
  const byId = new Map(docs.map((d) => [d.docId, d]));
  for (const col of columns || []) {
    for (const step of col.items) {
      if (!["pending", "waiting_dependency", "revision_requested"].includes(step.status)) continue;
      byId.get(step.reviewId)?.approvals.push({
        ...step,
        role: col.approverRole,
        label: col.approverLabel || label(col.approverRole),
        assignee: accountLabel(step.assignee || col.assignee, step.assigneeUsername),
      });
    }
  }
  for (const item of obligations || []) {
    const doc = byId.get(item.docId);
    if (!doc || !["open", "in_progress"].includes(item.status)) continue;
    doc.obligations.push(item);
    if (item.category === "renewal") doc.renewals.push(item);
  }
  return docs;
}

export function matchesRenewal(r, { month, focus }) {
  return (!month || r.renewalDate?.slice(0, 7) === month) && (focus !== "auto" || r.autoRenew);
}

export function matchesApproval(s, { approver, focus }) {
  return (!approver || s.role === approver) &&
    (focus !== "pending" || s.status === "pending") &&
    (focus !== "overdue" || s.overdue);
}

export function matches(d, filters) {
  const { bu, stage, owner, vendor, risk, value, q, focus, approver, month } = filters;
  if (bu && d.unit !== bu) return false;
  if (stage && d.stage !== stage) return false;
  if (risk && d.risk !== risk) return false;
  if (vendor && d.vendor !== vendor) return false;
  if (owner && fold(d.owner || "Unassigned") !== fold(owner)) return false;
  if (value && (d.value == null ? value !== "unknown" : value !== "known" && value !== d.contractValueSource)) return false;
  if (q) {
    const text = [d.title, d.matter, d.docId, d.vendorName, d.buName, d.owner].join(" ").toLowerCase();
    if (!fold(q).split(/\s+/).every((word) => text.includes(word))) return false;
  }
  if (month || focus === "renewals" || focus === "auto") {
    if (!d.renewals.some((r) => matchesRenewal(r, filters))) return false;
  }
  if (approver || ["pending", "approvals", "overdue"].includes(focus)) {
    if (!d.approvals.some((s) => matchesApproval(s, filters))) return false;
  }
  if (focus === "changes") return d.openChangeCount > 0;
  if (focus === "walkaway") return d.walkAwayCount > 0;
  if (focus === "hidden") return d.hiddenRedlineCount > 0;
  if (focus === "obligations") return d.obligations.length > 0;
  return true;
}

export const sortKeys = {
  title: "Contract",
  buName: "Business unit",
  owner: "Owner",
  stage: "Stage",
  overallRiskScore: "Risk",
  value: "Value",
  updatedAt: "Updated",
};
const collator = new Intl.Collator("en", { numeric: true, sensitivity: "base" });
export function sortDocs(docs, key, direction) {
  return [...docs].sort((a, b) => {
    const x = a[key] ?? "", y = b[key] ?? "";
    if (x === "" || y === "") return Number(x === "") - Number(y === "");
    const diff = typeof x === "number" ? x - y : collator.compare(x, y);
    return (direction === "asc" ? diff : -diff) || collator.compare(a.title, b.title);
  });
}

// The heatmap partitions the same currently scored clauses as Reports.
// Changing the business unit must not change the denominator's unit.
export function playbookStats(heatmap, bu) {
  const families = new Map();
  let total = 0, deviations = 0;
  for (const row of heatmap || []) {
    if (bu && row.buId !== bu) continue;
    for (const [id, cell] of Object.entries(row.clauses)) {
      if (!cell.total) continue;
      const group = families.get(id) || { id, total: 0, deviations: 0 };
      group.total += cell.total;
      group.deviations += cell.deviations;
      families.set(id, group);
      total += cell.total;
      deviations += cell.deviations;
    }
  }
  return {
    total, within: total - deviations,
    families: [...families.values()].sort((a, b) => b.deviations - a.deviations || b.total - a.total),
  };
}

const assignmentActions = {
  draft: "Review draft",
  internal_review: "Complete internal review",
  counterparty_review: "Follow up with counterparty",
  approval: "Check approval status",
  ready_for_signature: "Prepare the signature packet",
  out_for_signature: "Follow up on signatures",
  signed: "Activate the signed contract",
  signature: "Follow up on signatures",
  executed: "Prepare for activation",
};

export function workItems(docs, today = new Date().toISOString().slice(0, 10)) {
  const items = [];
  function add(doc, type, id, owner, title, date, options = {}) {
    const due = date?.slice(0, 10);
    const days = due ? (Date.parse(due) - Date.parse(today)) / 86400000 : Infinity;
    const overdue = options.pastSla || days < 0;
    const soon = !overdue && days <= 7;
    const rank = priorityRank({ ...options, overdue, today: days === 0, soon, highRisk: doc.risk === "high" });
    const target = options.target || taskRoute(type, doc.docId, id);
    items.push({ doc, type, id, owner, ownerUsername: options.ownerUsername, title,
      due, undatedLabel: options.undatedLabel, days, overdue, soon, rank, target });
  }
  for (const d of docs) {
    const revision = d.approvals.find((s) => s.status === "revision_requested");
    if (Object.hasOwn(assignmentActions, d.stage)) {
      let action = assignmentActions[d.stage];
      if (d.openChangeCount) action = `Review ${d.openChangeCount} open change${d.openChangeCount === 1 ? "" : "s"}`;
      if (d.uncapped) action = "Review unlimited liability wording";
      if (d.walkAwayCount) action = "Resolve walk-away language";
      if (revision) action = "Address requested revisions";
      if (d.hiddenRedlineCount) action = "Check hidden redlines";
      add(d, "assignment", d.docId, d.owner, action, d.slaDueAt, {
        ownerUsername: d.ownerUsername,
        critical: d.hiddenRedlineCount > 0,
        urgent: revision || d.walkAwayCount || d.uncapped,
        target: d.hiddenRedlineCount ? taskRoute("hidden_redline", d.docId, d.hiddenIssueId)
          : revision ? taskRoute("approval", d.docId, revision.stepId)
          : d.reviewClauseId ? taskRoute("clause", d.docId, d.reviewClauseId)
          : action === assignmentActions.approval ? taskRoute("approval", d.docId)
          : undefined,
      });
    }
    for (const s of d.approvals) {
      if (s.status !== "pending") continue;
      const age = s.waitingDays >= 1 ? ` · Waiting ${s.waitingDays}d` : "";
      add(d, "approval", s.stepId, s.assignee, `${s.label} approval${age}`, s.slaDueAt,
        { ownerUsername: s.assigneeUsername, pastSla: s.overdue, urgent: s.waitingDays >= 1 });
    }
    for (const o of d.obligations) {
      const title = o.category === "renewal" ? (o.autoRenew ? "Auto-renewal notice" : "Renewal decision")
        : o.survivalKind === "confidentiality" ? "Surviving confidentiality"
        : o.survivalKind === "indemnity" ? "Surviving indemnity"
        : OBLIGATION_CATEGORY_LABELS[o.category] || label(o.category);
      add(d, "obligation", o.id, accountLabel(o.owner, o.ownerUsername), title, o.dueDate,
        { ownerUsername: o.ownerUsername, undatedLabel: o.needsReview ? "Needs review"
          : o.paymentTrigger ? `Awaiting ${o.paymentTrigger}` : "No fixed date" });
    }
  }
  return items.sort((a, b) =>
    a.rank - b.rank || (a.rank < 0 && compareHiddenChanges(a.doc, b.doc)) ||
    a.days - b.days || Number(a.type === "assignment") - Number(b.type === "assignment") ||
    (b.doc.overallRiskScore ?? -1) - (a.doc.overallRiskScore ?? -1) ||
    collator.compare(a.doc.title, b.doc.title)
  );
}

export function assignedTo(items, name, username) {
  // Only an unprotected demo (undefined) may match a free-text name.
  if (username !== undefined) return items.filter((item) => username && item.ownerUsername === username);
  return items.filter((item) => fold(name) && fold(item.owner) === fold(name));
}

export function homePriorities(items, name, username) {
  // In a signed-in workspace every personal task needs its own destination,
  // even when a teammate has a more urgent action on the same contract.
  if (username !== undefined) return assignedTo(items, name, username);
  const mine = new Set(assignedTo(items, name));
  const eligible = items.filter((item) => item.rank <= 1 || item.type === "approval" || mine.has(item));
  // The same sorting as My Work, with ownership a tiebreaker only inside
  // an urgency band. Keep the highest-priority action for each matter.
  eligible.sort((a, b) => a.rank - b.rank || (a.rank < 0 ? 0 : Number(mine.has(b)) - Number(mine.has(a))));
  const first = new Map();
  for (const item of eligible) {
    if (!first.has(item.doc.docId)) first.set(item.doc.docId, item);
  }
  return [...first.values()];
}
