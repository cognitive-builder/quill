// Deterministic Clause-Scoped Dynamic Approval Engine, Dependency Ordering,
// Approver-Column Bottleneck Board & Single-Use HMAC Email-Link Tokens (Layer 4).

import { createHmac, createHash, timingSafeEqual, randomBytes } from "node:crypto";
import { addBusinessDaysIso, currentlyWithLabel, isOpenApproval, STATE_LABELS } from "./lifecycle.js";
import { rungLabel, selectedRung, starterMsa } from "./playbook.js";
import { canonicalJson, sha256Hex } from "./provenance.js";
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

// Previews must agree with a subsequent save, even when a removed trigger returns.
function newStepId(scopeDigest, usedIds) {
  let generation = 0;
  let id;
  do {
    id = `apr-${sha256Hex(`${scopeDigest}:${generation++}`).slice(0, 24)}`;
  } while (usedIds.has(id));
  usedIds.add(id);
  return id;
}

// Bind the wording under review, not comments, review counters or edit timestamps.
function approvalTerms(doc, activeChanges) {
  const clauses = new Map((doc.clauses || []).map((c) => [c.id, [c.kind, c.text, Boolean(c.pendingInsert)]]));
  for (const c of activeChanges) {
    const terms = clauses.get(c.clauseId) || [];
    terms.push([c.ruleId, c.status, c.position, Boolean(c.escalated), c.before, c.after, c.conflict?.after]);
    clauses.set(c.clauseId, terms);
  }
  const matter = sha256Hex(canonicalJson([...clauses]));
  return (req) => req.hasMatterScope ? matter : req.clauseIds.map((id) => clauses.get(id));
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
  if (left == null) return false; // An unknown term isn't zero, or a known mismatch.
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

export function assignedElapsed(requestedAt, nowMs = Date.now()) {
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

export function waitingLabel(requestedAt, nowMs = Date.now()) {
  const started = Date.parse(requestedAt);
  if (!Number.isFinite(started)) return "Wait time not recorded";
  const elapsedMs = Math.max(0, nowMs - started);
  const minutes = Math.floor(elapsedMs / 60_000);
  if (minutes < 1) return "Waiting just now";
  if (minutes < 60) return `Waiting ${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `Waiting ${hours} h`;
  return `Waiting ${Math.floor(hours / 24)} d`;
}

export function scopedDeviationCards(logicCondition) {
  return String(logicCondition || "")
    .split(" · ")
    .map((part) => part.replace(/^Auto-route triggered:\s*/, "").trim())
    .filter(Boolean);
}

export function dependencyLabel(step, steps = []) {
  if (!step) return null;
  if (step.status === "waiting_dependency") {
    const blockers = (step.dependsOnStepIds || [])
      .map((id) => steps.find((item) => item.id === id))
      .filter((item) => item && item.status !== "approved" && item.status !== "superseded");
    if (!blockers.length || blockers.some((item) => item.approverRole === "legal_manager")) {
      return "After counsel approves";
    }
    const labels = [...new Set(blockers.map((item) => item.approverLabel || item.approverRole))];
    return `After ${labels.join(" and ")} approve${labels.length === 1 ? "s" : ""}`;
  }
  if (step.status === "pending") return "Yours to approve";
  if (step.status === "revision_requested") return "Revision requested";
  return null;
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

function defaultRungApprover(rungKey) {
  if (rungKey === "fallback_1") return "legal_manager";
  if (rungKey === "fallback_2" || rungKey === "walk_away") return "general_counsel";
  return "reviewer";
}

export function evaluateApprovals(
  doc,
  {
    playbook = null,
    businessUnit = null,
    vendor = null,
    accounts = null,
    dealVariables = {},
    existingSteps = doc?.approvals || [],
    reissueStepId = null,
    now = new Date().toISOString(),
    globalPolicy = null,
  } = {},
) {
  const pb = playbook || starterMsa();
  const policy = resolveEffectivePolicy(globalPolicy || undefined, businessUnit);
  const metrics = extractDealMetrics(doc, dealVariables);
  const vars = {
    ...(doc?.dealVariables || {}),
    ...(dealVariables || {}),
    // Clearing an override must not erase terms inferred from accepted text.
    contractValueUsd: metrics.contractValueUsd,
    termMonths: metrics.termMonths,
    liabilityCapMonths: metrics.liabilityCapMonths,
  };
  const evalCtx = { dealVariables: vars, vendor: vendor || { infoSec: {} }, policy };
  const rulesById = new Map((pb.rules || []).map((r) => [r.id, r]));
  const clauseIndex = new Map((doc?.clauses || []).map((c, idx) => [c.id, idx + 1]));
  const activeChanges = (doc?.changes || []).filter((c) => c.status === "proposed" || c.status === "tracked");
  const required = new Map();

  function addRequirement({ approverRole, scopeType, clauseId, ruleId, logicCondition, predicate, dependsOnRole = null }) {
    const dir = APPROVER_DIRECTORY[approverRole] || {
      role: approverRole,
      label: approverRole,
      assignee: approverRole,
    };
    const key = approverRole;
    const trigger = canonicalJson([scopeType, clauseId, ruleId, predicate]);
    const existing = required.get(key);
    if (existing) {
      existing.hasMatterScope ||= scopeType === "matter";
      existing.triggers.push(trigger);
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
      hasMatterScope: scopeType === "matter",
      triggers: [trigger],
      clauseIds: clauseId ? [clauseId] : [],
      ruleIds: ruleId ? [ruleId] : [],
      conditions: [logicCondition],
      dependsOnRoles: dependsOnRole ? [dependsOnRole] : [],
    });
  }

  // 1) Clause-scoped triggers from the selected playbook rung and recorded facts
  for (const chg of activeChanges) {
    const rule = rulesById.get(chg.ruleId);
    const paraNum = clauseIndex.get(chg.clauseId) || "?";
    const rungKey = selectedRung(chg);
    const rung = rungKey ? rule?.ladder?.[rungKey] : null;
    const selectedLabel = rungLabel(rungKey, rule?.ladder);
    const clauseName = rule?.name || chg.title || "clause";
    if (chg.escalated) {
      addRequirement({
        approverRole: "general_counsel",
        scopeType: "clause",
        clauseId: chg.clauseId,
        ruleId: chg.ruleId || "escalation",
        logicCondition: `Auto-route triggered: Escalated deviation on ${clauseName} (¶ ${paraNum})`,
        dependsOnRole: "legal_manager",
      });
    } else if (rungKey && rungKey !== "standard") {
      const rungApprover = rung?.approverRole || defaultRungApprover(rungKey);
      if (rungApprover !== "reviewer") {
        addRequirement({
          approverRole: rungApprover,
          scopeType: "clause",
          clauseId: chg.clauseId,
          ruleId: chg.ruleId || rungKey,
          predicate: rung || rungKey,
          logicCondition: `Auto-route triggered: ${selectedLabel} selected on ${clauseName} (¶ ${paraNum})`,
          dependsOnRole: rungKey === "walk_away" || rungApprover === "general_counsel" ? "legal_manager" : null,
        });
      }
    }

    if (rung?.extraApprover && evaluateCondition(rung.extraApprover.when, evalCtx)) {
      addRequirement({
        approverRole: rung.extraApprover.approverRole,
        scopeType: "clause",
        clauseId: chg.clauseId,
        ruleId: rule?.id || chg.ruleId || rungKey,
        predicate: rung.extraApprover.when,
        logicCondition: `Auto-route triggered: ${rung.extraApprover.reason} on ${clauseName} (¶ ${paraNum})`,
      });
    }

    // Playbook conditionalApprovers (e.g. SOX >= $1M, Privacy/DPO for regulated data)
    for (const cond of rule?.conditionalApprovers || []) {
      if (evaluateCondition(cond.when, evalCtx)) {
        addRequirement({
          approverRole: cond.approverRole,
          scopeType: "clause",
          clauseId: chg.clauseId,
          ruleId: rule.id,
          predicate: cond.when,
          logicCondition: `Auto-route triggered: ${cond.reason} on ${rule.name} (¶ ${paraNum})`,
        });
      }
    }
  }

  for (const req of required.values()) {
    const rungSelections = req.conditions.filter((item) => / selected on /.test(item));
    if (rungSelections.length > 1) {
      req.conditions.unshift(
        `Auto-route triggered: ${req.approverLabel} approves ${rungSelections.length} selected playbook-rung clauses`,
      );
    }
  }

  // 2) Deal-value & Vendor/TPRM governance triggers
  if (
    policy.requireSoxForHighValue !== false &&
    vars.contractValueUsd != null &&
    vars.contractValueUsd >= policy.earlyEscalationValueUsd
  ) {
    addRequirement({
      approverRole: "finance_sox",
      scopeType: "matter",
      clauseId: null,
      ruleId: "deal_value_threshold",
      predicate: policy.earlyEscalationValueUsd,
      logicCondition: `Auto-route triggered: Contract value $${vars.contractValueUsd.toLocaleString()} >= policy threshold $${policy.earlyEscalationValueUsd.toLocaleString()} (${policy.inheritedFrom})`,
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
        predicate: policy.earlyEscalationRiskScore,
        logicCondition: `Auto-route triggered: Vendor risk score ${vendor.riskScore} >= escalation cutoff ${policy.earlyEscalationRiskScore} (${policy.inheritedFrom})`,
      });
    }
  }

  const prior = existingSteps || [];
  const usedIds = new Set(prior.map((s) => s.id));
  const previous = new Map(prior.filter((s) => s.status !== "superseded").map((s) => [s.approverRole, s]));
  const termsFor = approvalTerms(doc, activeChanges);
  const context = sha256Hex(canonicalJson({
    dealVariables: vars,
    parties: [doc.settings?.party, doc.settings?.clientName, doc.settings?.providerName],
    governingLaw: metrics.governingLaw,
    uncapped: metrics.uncapped,
    businessUnitId: businessUnit?.id ?? doc.businessUnitId ?? null,
    vendorId: doc.vendorId ?? vendor?.id ?? null,
    vendor: [vendor?.id, vendor?.legalName, vendor?.jurisdiction, vendor?.criticality, vendor?.riskScore, vendor?.infoSec],
    playbook: [pb.id, pb.version],
  }));

  // Resolve upstream requests first: a replacement Legal request also invalidates
  // GC's decision, even when the GC clause and role themselves have not changed.
  const active = new Map();
  function reconcile(role) {
    if (active.has(role)) return active.get(role);
    const req = required.get(role);
    const deps = req.dependsOnRoles.filter((r) => r !== role && required.has(r)).map(reconcile);
    const blocked = deps.some((s) => s.status !== "approved");
    // Only the unprotected demo uses role labels as assignees. A display
    // name (even a unique one today) cannot establish an account binding.
    const account = accounts?.find((u) => u.username === doc.approverUsernames?.[role]);
    const route = {
      reviewId: doc.id,
      approverRole: role,
      assignee: accounts ? account?.name ?? null : req.assignee,
      ...(accounts && { assigneeUsername: account?.username ?? null }),
      scopeType: req.scopeType,
      clauseIds: req.clauseIds.sort(),
      ruleIds: req.ruleIds.sort(),
      dependsOnStepIds: deps.map((s) => s.id).sort(),
    };
    const scopeDigest = sha256Hex(canonicalJson([context, route, req.triggers.sort(), termsFor(req)]));
    const prev = previous.get(role);
    const sameRoute = prev && Object.keys(route).every((k) => Array.isArray(route[k])
      ? canonicalJson([...(prev[k] || [])].sort()) === canonicalJson(route[k])
      : prev[k] === route[k]);
    const keep = sameRoute && prev.scopeDigest === scopeDigest && prev.id !== reissueStepId
      && (!blocked || prev.status === "waiting_dependency");
    const logicCondition = req.conditions.join(" · ");
    // Pre-fingerprint decisions and links can't prove what was signed. Only
    // carry over the SLA clock of a matching, still-undecided legacy request.
    const legacyPending = sameRoute && !prev.scopeDigest && prev.revision === (doc.revision || 1)
      && prev.logicCondition === logicCondition && ["pending", "waiting_dependency"].includes(prev.status);
    const requestedAt = (keep || legacyPending) && Number.isFinite(Date.parse(prev.requestedAt)) ? prev.requestedAt : now;
    const request = keep ? prev : {
      id: newStepId(scopeDigest, usedIds),
      revision: doc.revision || 1,
      status: "pending",
      decidedAt: null,
      decidedBy: null,
      decisionChannel: null,
      decisionNote: "",
      nudgeCount: 0,
      lastNudgedAt: null,
      emailTokenDigest: null,
      emailTokenUsed: false,
    };
    const step = {
      ...request,
      ...route,
      approverLabel: req.approverLabel,
      scopeDigest,
      logicCondition,
      status: blocked ? "waiting_dependency" : request.status === "waiting_dependency" ? "pending" : request.status,
      requestedAt,
      slaDueAt: addBusinessDaysIso(requestedAt, policy.turnaroundTargetBusinessDays),
    };
    active.set(role, step);
    return step;
  }

  const nextSteps = [...required.keys()].map(reconcile);
  for (const prev of prior) {
    const replacement = active.get(prev.approverRole);
    if (prev.id === replacement?.id) continue;
    nextSteps.push(prev.status === "superseded" ? prev : {
      ...prev,
      status: "superseded",
      previousStatus: prev.status,
      supersededAt: now,
      supersededBy: replacement?.id || null,
      emailTokenDigest: null,
      emailTokenUsed: Boolean(prev.emailTokenDigest || prev.emailTokenUsed),
    });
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
  if (current.status === "superseded") {
    fail("This approval step has been superseded.", 409);
  }
  if (Object.hasOwn(current, "assigneeUsername") &&
      (!current.assigneeUsername || current.assigneeUsername !== actor)) {
    fail("Only the assigned account can decide this approval.", 403);
  }
  if (current.status === "waiting_dependency" ||
      current.dependsOnStepIds?.some((id) => !steps.some((s) => s.id === id && s.status === "approved"))) {
    fail("This approval step is waiting on an upstream dependency.", 409);
  }
  if (current.status !== "pending") fail("This approval has already been decided.", 409);
  const updated = steps.map((s, i) =>
    i === idx
      ? {
          ...s,
          status: decision,
          decidedAt: now,
          decidedBy: actor,
          decisionChannel: channel,
          decisionNote: String(note || "").trim().slice(0, 1000),
          emailTokenDigest: null,
          emailTokenUsed: Boolean(s.emailTokenDigest || s.emailTokenUsed || channel === "email_link"),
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
    if (!steps.some(isOpenApproval)) continue;
    const { contractValueUsd, contractValueSource } = extractDealMetrics(doc);
    const lifecycleState = doc.lifecycle?.state || null;
    const currentlyWith = currentlyWithLabel(doc.lifecycle?.ballInCourt, lifecycleState);
    for (const step of steps) {
      if (!isOpenApproval(step)) continue;
      const colKey = step.approverRole;
      const col = columns.get(colKey) || {
        approverRole: step.approverRole,
        approverLabel: step.approverLabel || step.approverRole,
        assignee: step.assignee || null,
        assigneeUsername: step.assigneeUsername ?? null,
        items: [],
      };
      // One role can have different assignees in different business units.
      if (col.assignee !== step.assignee || col.assigneeUsername !== (step.assigneeUsername ?? null)) {
        col.assignee = col.assigneeUsername = null;
      }
      const requested = Date.parse(step.requestedAt);
      const waitMs = Number.isFinite(requested) ? Math.max(0, nowMs - requested) : 0;
      const waitingDays = Math.round((waitMs / 86_400_000) * 10) / 10;
      const overdue = Boolean(step.slaDueAt && nowMs > Date.parse(step.slaDueAt));
      col.items.push({
        stepId: step.id,
        reviewId: doc.id,
        title: doc.title,
        assignee: step.assignee || null,
        assigneeUsername: step.assigneeUsername ?? null,
        slaDueAt: step.slaDueAt || null,
        businessUnitId: doc.businessUnitId || null,
        vendorId: doc.vendorId || null,
        contractValueUsd,
        contractValueSource,
        status: step.status,
        logicCondition: step.logicCondition,
        clauseIds: [...(step.clauseIds || [])],
        ruleIds: [...(step.ruleIds || [])],
        scopedDeviations: scopedDeviationCards(step.logicCondition),
        dependsOnStepIds: [...(step.dependsOnStepIds || [])],
        dependencyLabel: dependencyLabel(step, steps),
        holding: step.status === "pending",
        requestedAt: step.requestedAt || null,
        elapsedLabel: assignedElapsed(step.requestedAt, nowMs),
        waitingLabel: waitingLabel(step.requestedAt, nowMs),
        waitingDays,
        overdue,
        nudgeCount: step.nudgeCount || 0,
        lastNudgedAt: step.lastNudgedAt || null,
        lifecycleState,
        lifecycleLabel: lifecycleState ? STATE_LABELS[lifecycleState] || lifecycleState : null,
        currentlyWith,
      });
      columns.set(colKey, col);
    }
  }
  return [...columns.values()]
    .map((col) => {
      const holding = col.items.filter((item) => item.holding);
      return {
        ...col,
        pendingCount: holding.length,
        holdingCount: new Set(holding.map((item) => item.reviewId)).size,
        overdueCount: col.items.filter((i) => i.overdue).length,
        items: col.items.sort((a, b) => b.waitingDays - a.waitingDays),
      };
    })
    .sort((a, b) => b.overdueCount - a.overdueCount || b.pendingCount - a.pendingCount);
}

export function buildApproverHolders(columns = []) {
  const holders = [];
  for (const col of columns) {
    const holding = (col.items || []).filter((item) => item.holding);
    if (!holding.length) continue;
    const byAssignee = new Map();
    for (const item of holding) {
      const key = `${item.assigneeUsername || ""}:${item.assignee || col.approverLabel}`;
      const row = byAssignee.get(key) || {
        approverRole: col.approverRole,
        approverLabel: col.approverLabel,
        assignee: item.assignee || null,
        assigneeUsername: item.assigneeUsername ?? null,
        matters: [],
      };
      if (!row.matters.some((matter) => matter.reviewId === item.reviewId)) {
        row.matters.push({ reviewId: item.reviewId, title: item.title, waitingLabel: item.waitingLabel });
      }
      byAssignee.set(key, row);
    }
    for (const row of byAssignee.values()) {
      holders.push({ ...row, matterCount: row.matters.length });
    }
  }
  return holders.sort((a, b) => b.matterCount - a.matterCount || String(a.assignee || a.approverLabel).localeCompare(String(b.assignee || b.approverLabel)));
}

export function recordedEmailLinkDecisions(docs = [], nowMs = Date.now()) {
  const rows = [];
  for (const doc of docs) {
    for (const step of doc.approvals || []) {
      if (step.decisionChannel !== "email_link" || !step.decidedAt || step.status === "superseded") continue;
      rows.push({
        stepId: step.id,
        reviewId: doc.id,
        title: doc.title,
        approverRole: step.approverRole,
        approverLabel: step.approverLabel || step.approverRole,
        assignee: step.assignee || null,
        decidedAt: step.decidedAt,
        decidedBy: step.decidedBy || null,
        decisionChannel: step.decisionChannel,
        status: step.status,
        recordLabel: decisionRecordLabel(step, nowMs),
      });
    }
  }
  return rows.sort((a, b) => Date.parse(b.decidedAt) - Date.parse(a.decidedAt));
}
