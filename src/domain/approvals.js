// Deterministic Clause-Scoped Dynamic Approval Engine, Dependency Ordering,
// Approver-Column Bottleneck Board & Single-Use HMAC Email-Link Tokens (Layer 4).

import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { starterMsa } from "./playbook.js";
import { extractDealMetrics } from "./risk.js";
import { resolveEffectivePolicy } from "./vendors.js";

export const APPROVER_DIRECTORY = Object.freeze({
  legal_manager: { role: "legal_manager", label: "Legal Manager", assignee: "Alex Morgan" },
  general_counsel: { role: "general_counsel", label: "General Counsel", assignee: "Elena Vance" },
  finance_sox: { role: "finance_sox", label: "Finance / SOX", assignee: "Marcus Cole" },
  privacy_dpo: { role: "privacy_dpo", label: "Privacy / DPO", assignee: "Ruth Alvarez" },
  infosec_lead: { role: "infosec_lead", label: "InfoSec / TPRM", assignee: "Devon Brooks" },
  vendor_mgmt: { role: "vendor_mgmt", label: "Vendor Management", assignee: "Priya Nair" },
});

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function stableStepId(reviewId, approverRole, scopeKey) {
  const hash = createHash("sha256")
    .update(`${reviewId}:${approverRole}:${scopeKey}`)
    .digest("hex")
    .slice(0, 10);
  return `apr-${hash}`;
}

const BLOCKED_PATH_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function evaluateCondition(expr, ctx) {
  const clean = String(expr || "").trim();
  if (!clean) return false;
  // Safe deterministic evaluator for simple predicates like:
  // "dealVariables.contractValueUsd >= 1000000" or "vendor.infoSec.dpaRequired == true"
  const m = clean.match(/^([a-zA-Z0-9_.]+)\s*(>=|<=|==|!=|>|<)\s*(.+)$/);
  if (!m) return false;
  const [, pathStr, op, rawRight] = m;
  const left = pathStr.split(".").reduce((obj, k) => {
    if (!obj || typeof obj !== "object" || BLOCKED_PATH_KEYS.has(k)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(obj, k)) return undefined;
    return obj[k];
  }, ctx);
  let right = rawRight.trim();
  if (right === "true") right = true;
  else if (right === "false") right = false;
  else if (/^['"].*['"]$/.test(right)) right = right.slice(1, -1);
  else if (!Number.isNaN(Number(right))) right = Number(right);

  if (op === ">=") return Number(left) >= Number(right);
  if (op === "<=") return Number(left) <= Number(right);
  if (op === ">") return Number(left) > Number(right);
  if (op === "<") return Number(left) < Number(right);
  if (op === "==") return left === right;
  if (op === "!=") return left !== right;
  return false;
}

export function evaluateApprovals(
  doc,
  {
    playbook = null,
    businessUnit = null,
    vendor = null,
    dealVariables = {},
    existingSteps = [],
    now = new Date().toISOString(),
  } = {},
) {
  const pb = playbook || starterMsa();
  const policy = resolveEffectivePolicy(undefined, businessUnit);
  const metrics = extractDealMetrics(doc, dealVariables);
  const vars = {
    contractValueUsd: metrics.contractValueUsd || 0,
    termMonths: metrics.termMonths || 12,
    liabilityCapMonths: metrics.liabilityCapMonths || 12,
    ...(doc?.dealVariables || {}),
    ...(dealVariables || {}),
  };
  const evalCtx = { dealVariables: vars, vendor: vendor || { infoSec: {} }, policy };
  const rulesById = new Map((pb.rules || []).map((r) => [r.id, r]));
  const clauseIndex = new Map((doc?.clauses || []).map((c, idx) => [c.id, idx + 1]));
  const activeChanges = (doc?.changes || []).filter((c) => c.status === "proposed" || c.status === "tracked");
  const required = new Map();

  function addRequirement({ approverRole, scopeType, clauseId, ruleId, logicCondition, dependsOnRole = null }) {
    const dir = APPROVER_DIRECTORY[approverRole] || {
      role: approverRole,
      label: approverRole,
      assignee: approverRole,
    };
    const key = approverRole;
    const existing = required.get(key);
    if (existing) {
      if (clauseId && !existing.clauseIds.includes(clauseId)) existing.clauseIds.push(clauseId);
      if (ruleId && !existing.ruleIds.includes(ruleId)) existing.ruleIds.push(ruleId);
      if (!existing.conditions.includes(logicCondition)) existing.conditions.push(logicCondition);
      if (dependsOnRole && !existing.dependsOnRoles.includes(dependsOnRole))
        existing.dependsOnRoles.push(dependsOnRole);
      return;
    }
    required.set(key, {
      approverRole,
      approverLabel: dir.label,
      assignee:
        approverRole === "vendor_mgmt" && businessUnit?.vendorManager
          ? businessUnit.vendorManager
          : approverRole === "legal_manager" && businessUnit?.legalLead
            ? businessUnit.legalLead
            : dir.assignee,
      scopeType,
      clauseIds: clauseId ? [clauseId] : [],
      ruleIds: ruleId ? [ruleId] : [],
      conditions: [logicCondition],
      dependsOnRoles: dependsOnRole ? [dependsOnRole] : [],
    });
  }

  // 1) Clause-scoped triggers from active changes & playbook ladders
  for (const chg of activeChanges) {
    const rule = rulesById.get(chg.ruleId);
    const paraNum = clauseIndex.get(chg.clauseId) || "?";
    if (chg.escalated) {
      addRequirement({
        approverRole: "general_counsel",
        scopeType: "clause",
        clauseId: chg.clauseId,
        ruleId: chg.ruleId || "escalation",
        logicCondition: `Auto-route triggered: Escalated deviation on ${chg.title || "clause"} (¶ ${paraNum})`,
        dependsOnRole: "legal_manager",
      });
    } else if (chg.position === "Fallback") {
      const rungApprover = rule?.ladder?.fallback_1?.approverRole || "legal_manager";
      if (rungApprover !== "reviewer") {
        addRequirement({
          approverRole: rungApprover,
          scopeType: "clause",
          clauseId: chg.clauseId,
          ruleId: chg.ruleId || "fallback",
          logicCondition: `Auto-route triggered: Fallback position selected on ${rule?.name || chg.title} (¶ ${paraNum})`,
        });
      }
    }

    // Playbook conditionalApprovers (e.g. SOX >= $1M, Privacy/DPO for regulated data)
    for (const cond of rule?.conditionalApprovers || []) {
      if (evaluateCondition(cond.when, evalCtx)) {
        addRequirement({
          approverRole: cond.approverRole,
          scopeType: "clause",
          clauseId: chg.clauseId,
          ruleId: rule.id,
          logicCondition: `Auto-route triggered: ${cond.reason} on ${rule.name} (¶ ${paraNum})`,
        });
      }
    }
  }

  // 2) Deal-value & Vendor/TPRM governance triggers
  if (vars.contractValueUsd >= policy.earlyEscalationValueUsd) {
    addRequirement({
      approverRole: "finance_sox",
      scopeType: "matter",
      clauseId: null,
      ruleId: "deal_value_threshold",
      logicCondition: `Auto-route triggered: Contract value $${vars.contractValueUsd.toLocaleString()} >= BU threshold $${policy.earlyEscalationValueUsd.toLocaleString()} (${policy.inheritedFrom})`,
    });
  }

  if (vendor) {
    if (vendor.infoSec?.dpaRequired && policy.requireDpaForRegulatedData) {
      addRequirement({
        approverRole: "privacy_dpo",
        scopeType: "matter",
        clauseId: null,
        ruleId: "vendor_dpa",
        logicCondition: `Auto-route triggered: Vendor ${vendor.legalName} processes regulated data (${(vendor.infoSec.dataCategories || []).join(", ") || "PII"}) requiring DPA review`,
      });
    }
    if (
      (vendor.criticality === "high" || vendor.criticality === "critical") &&
      vendor.infoSec?.status !== "approved" &&
      policy.requireInfoSecForHighCriticality
    ) {
      addRequirement({
        approverRole: "infosec_lead",
        scopeType: "matter",
        clauseId: null,
        ruleId: "vendor_infosec",
        logicCondition: `Auto-route triggered: ${vendor.criticality.toUpperCase()}-criticality vendor ${vendor.legalName} has InfoSec status "${vendor.infoSec?.status || "not_started"}"`,
      });
    }
    if (vendor.riskScore >= policy.earlyEscalationRiskScore) {
      addRequirement({
        approverRole: "vendor_mgmt",
        scopeType: "matter",
        clauseId: null,
        ruleId: "vendor_risk_score",
        logicCondition: `Auto-route triggered: Vendor risk score ${vendor.riskScore} >= BU escalation cutoff ${policy.earlyEscalationRiskScore}`,
      });
    }
  }

  // Reconcile against existingSteps so approved steps stay approved and removed triggers become superseded
  const prevByRole = new Map();
  for (const step of existingSteps || []) {
    if (step.status !== "superseded") prevByRole.set(step.approverRole, step);
  }

  const roleToStepId = new Map();
  for (const [roleKey, req] of required.entries()) {
    const scopeKey = [...req.ruleIds].sort().join(",") || "matter";
    const prev = prevByRole.get(roleKey);
    roleToStepId.set(roleKey, prev?.id || stableStepId(doc.id, roleKey, scopeKey));
  }

  const slaHours = (policy.turnaroundTargetBusinessDays || 3) * 24;
  const slaDueAt = new Date(Date.parse(now) + slaHours * 3600_000).toISOString();
  const nextSteps = [];

  for (const [roleKey, req] of required.entries()) {
    const id = roleToStepId.get(roleKey);
    const prev = prevByRole.get(roleKey);
    const dependsOnStepIds = req.dependsOnRoles
      .map((r) => roleToStepId.get(r))
      .filter((depId) => depId && depId !== id);

    // Preserve prior approval if the step was already decided on the same or newer clause set
    const preserveApproved = prev && prev.status === "approved";
    const preserveRevReq = prev && prev.status === "revision_requested";
    nextSteps.push({
      id,
      reviewId: doc.id,
      revision: doc.revision || 1,
      approverRole: req.approverRole,
      approverLabel: req.approverLabel,
      assignee: prev?.assignee || req.assignee,
      scopeType: req.scopeType,
      clauseIds: req.clauseIds,
      ruleIds: req.ruleIds,
      logicCondition: req.conditions.join(" · "),
      dependsOnStepIds,
      status: preserveApproved ? "approved" : preserveRevReq ? "revision_requested" : "pending",
      requestedAt: prev?.requestedAt || now,
      slaDueAt: prev?.slaDueAt || slaDueAt,
      decidedAt: preserveApproved || preserveRevReq ? prev.decidedAt : null,
      decidedBy: preserveApproved || preserveRevReq ? prev.decidedBy : null,
      decisionChannel: preserveApproved || preserveRevReq ? prev.decisionChannel : null,
      decisionNote: preserveApproved || preserveRevReq ? prev.decisionNote || "" : "",
      nudgeCount: prev?.nudgeCount || 0,
      lastNudgedAt: prev?.lastNudgedAt || null,
      emailTokenDigest: prev?.emailTokenDigest || null,
      emailTokenUsed: Boolean(prev?.emailTokenUsed),
    });
  }

  // Enforce dependency states: any non-decided step whose upstream dependency isn't approved waits
  const statusById = new Map(nextSteps.map((s) => [s.id, s.status]));
  for (const step of nextSteps) {
    if (step.status === "pending" && step.dependsOnStepIds.length > 0) {
      const blocked = step.dependsOnStepIds.some((depId) => statusById.get(depId) !== "approved");
      if (blocked) step.status = "waiting_dependency";
    }
  }

  // Keep any superseded historical steps for audit trail
  for (const prev of existingSteps || []) {
    if (!required.has(prev.approverRole)) {
      nextSteps.push({
        ...prev,
        status: "superseded",
      });
    }
  }

  return nextSteps;
}

export function applyApprovalDecision(
  steps,
  { stepId, decision, actor = "Approver", channel = "web", note = "", now = new Date().toISOString() },
) {
  if (!["approved", "revision_requested"].includes(decision)) {
    fail("Decision must be 'approved' or 'revision_requested'.");
  }
  if (!["web", "word", "email_link", "api"].includes(channel)) {
    fail("Invalid decision channel.");
  }
  const idx = (steps || []).findIndex((s) => s.id === stepId);
  if (idx < 0) fail("Approval step not found.", 404);
  const current = steps[idx];
  if (current.status === "waiting_dependency") {
    fail("This approval step is waiting on an upstream dependency.", 409);
  }
  if (current.status === "superseded") {
    fail("This approval step has been superseded.", 409);
  }
  const updated = steps.map((s, i) =>
    i === idx
      ? {
          ...s,
          status: decision,
          decidedAt: now,
          decidedBy: actor,
          decisionChannel: channel,
          decisionNote: String(note || "").trim().slice(0, 1000),
          ...(channel === "email_link" && { emailTokenUsed: true }),
        }
      : { ...s },
  );

  // Re-evaluate waiting dependencies now that an upstream step may have been approved
  const statusById = new Map(updated.map((s) => [s.id, s.status]));
  for (const step of updated) {
    if (step.status === "waiting_dependency") {
      const stillBlocked = (step.dependsOnStepIds || []).some((depId) => statusById.get(depId) !== "approved");
      if (!stillBlocked) step.status = "pending";
    }
  }
  return updated;
}

export function nudgeApprovalStep(steps, stepId, now = new Date().toISOString()) {
  const idx = (steps || []).findIndex((s) => s.id === stepId);
  if (idx < 0) fail("Approval step not found.", 404);
  if (steps[idx].status !== "pending") fail("Only pending approval steps can be nudged.", 409);
  return steps.map((s, i) =>
    i === idx ? { ...s, nudgeCount: (s.nudgeCount || 0) + 1, lastNudgedAt: now } : s,
  );
}

// Single-use HMAC-SHA256 signed email approval token
export function mintEmailApprovalToken({ reviewId, stepId, assignee, secret, ttlMs = 72 * 3600_000, now = Date.now() }) {
  if (!secret || secret.length < 16) fail("Approval token secret must be at least 16 characters.", 500);
  const nonce = randomBytes(12).toString("hex");
  const exp = now + ttlMs;
  const payload = Buffer.from(JSON.stringify({ reviewId, stepId, assignee, nonce, exp })).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  const token = `${payload}.${sig}`;
  const digest = createHash("sha256").update(token).digest("hex");
  return { token, digest, expiresAt: new Date(exp).toISOString() };
}

export function verifyEmailApprovalToken(token, { secret, expectedDigest = null, used = false, now = Date.now() }) {
  if (used) fail("This approval link has already been used.", 409);
  if (typeof token !== "string" || !token.includes(".")) fail("Invalid approval link.", 401);
  const [payload, sig] = token.split(".");
  if (!payload || !sig) fail("Invalid approval link.", 401);
  const expectedSig = createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) fail("Invalid approval signature.", 401);

  if (expectedDigest) {
    const actualDigest = createHash("sha256").update(token).digest("hex");
    const da = Buffer.from(actualDigest);
    const db = Buffer.from(expectedDigest);
    if (da.length !== db.length || !timingSafeEqual(da, db)) fail("Approval link does not match this step.", 401);
  }

  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    fail("Malformed approval token.", 401);
  }
  if (!claims?.exp || now > claims.exp) fail("This approval link has expired.", 401);
  return claims;
}

export function buildApproverBoard(docs = [], nowMs = Date.now()) {
  const columns = new Map();
  for (const doc of docs) {
    const steps = Array.isArray(doc?.approvals) ? doc.approvals : [];
    for (const step of steps) {
      if (!["pending", "waiting_dependency", "revision_requested"].includes(step.status)) continue;
      const colKey = step.approverRole;
      const col = columns.get(colKey) || {
        approverRole: step.approverRole,
        approverLabel: step.approverLabel || step.approverRole,
        assignee: step.assignee || null,
        items: [],
      };
      // One role can have different assignees in different business units.
      if (col.assignee !== step.assignee) col.assignee = null;
      const requested = Date.parse(step.requestedAt);
      const waitMs = Number.isFinite(requested) ? Math.max(0, nowMs - requested) : 0;
      const waitingDays = Math.round((waitMs / 86_400_000) * 10) / 10;
      const overdue = Boolean(step.slaDueAt && nowMs > Date.parse(step.slaDueAt));
      col.items.push({
        stepId: step.id,
        reviewId: doc.id,
        title: doc.title,
        assignee: step.assignee || null,
        slaDueAt: step.slaDueAt || null,
        businessUnitId: doc.businessUnitId || null,
        vendorId: doc.vendorId || null,
        contractValueUsd: doc.dealVariables?.contractValueUsd || 0,
        status: step.status,
        logicCondition: step.logicCondition,
        waitingDays,
        overdue,
        nudgeCount: step.nudgeCount || 0,
      });
      columns.set(colKey, col);
    }
  }
  return [...columns.values()]
    .map((col) => ({
      ...col,
      pendingCount: col.items.filter((i) => i.status === "pending").length,
      overdueCount: col.items.filter((i) => i.overdue).length,
      items: col.items.sort((a, b) => b.waitingDays - a.waitingDays),
    }))
    .sort((a, b) => b.overdueCount - a.overdueCount || b.pendingCount - a.pendingCount);
}
