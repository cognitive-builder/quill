// Pure Contract Lifecycle FSM, transition guards, reversible actions,
// ball-in-court tracking, and Activate Contract pre-activation gate (Layer 4).

import { checkConsistency } from "./consistency.js";
import { checkHygiene } from "./hygiene.js";

export const LIFECYCLE_STATES = [
  "draft",
  "internal_review",
  "counterparty_review",
  "approval",
  "signature",
  "active",
  "cancelled",
  "terminated",
  "expired",
];

export const STATE_LABELS = {
  draft: "Draft",
  internal_review: "Internal review",
  counterparty_review: "Counterparty review",
  approval: "Approval",
  signature: "Signature",
  active: "Active",
  cancelled: "Cancelled",
  terminated: "Terminated",
  expired: "Expired",
};

const TRANSITIONS = {
  draft: ["internal_review", "cancelled"],
  internal_review: ["counterparty_review", "approval", "draft", "cancelled"],
  counterparty_review: ["internal_review", "approval", "draft", "cancelled"],
  approval: ["signature", "internal_review", "draft", "cancelled"],
  signature: ["active", "internal_review", "cancelled"],
  active: ["terminated", "expired"],
  cancelled: ["draft"],
  terminated: [],
  expired: [],
};

const DEFAULT_BALL_IN_COURT = {
  draft: "internal",
  internal_review: "internal",
  counterparty_review: "counterparty",
  approval: "approvers",
  signature: "signatories",
  active: "none",
  cancelled: "none",
  terminated: "none",
  expired: "none",
};

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function addBusinessDaysIso(startIso, businessDays) {
  const date = new Date(startIso || Date.now());
  let remaining = Math.max(0, Math.floor(businessDays || 0));
  while (remaining > 0) {
    date.setUTCDate(date.getUTCDate() + 1);
    const day = date.getUTCDay();
    if (day !== 0 && day !== 6) remaining--;
  }
  return date.toISOString();
}

export function defaultLifecycle(nowIso = new Date().toISOString(), turnaroundBusinessDays = 3) {
  return {
    state: "draft",
    ballInCourt: "internal",
    enteredStateAt: nowIso,
    slaDueAt: addBusinessDaysIso(nowIso, turnaroundBusinessDays),
    activationGate: {
      verifiedMetadata: false,
      hygienePassed: false,
      approvalsComplete: false,
      consistencyClean: false,
      obligationsExtracted: false,
    },
    history: [],
  };
}

export function normalizeLifecycle(doc, policy = {}) {
  const current = doc?.lifecycle && typeof doc.lifecycle === "object" ? doc.lifecycle : null;
  if (!current || !LIFECYCLE_STATES.includes(current.state)) {
    return defaultLifecycle(doc?.createdAt || new Date().toISOString(), policy.turnaroundTargetBusinessDays ?? 3);
  }
  return {
    ...defaultLifecycle(current.enteredStateAt, policy.turnaroundTargetBusinessDays ?? 3),
    ...current,
    ballInCourt: current.ballInCourt || DEFAULT_BALL_IN_COURT[current.state] || "internal",
    history: Array.isArray(current.history) ? current.history : [],
  };
}

export function isOpenApproval(step) {
  return step.status !== "approved" && step.status !== "superseded";
}

export function checkActivationGate(doc, { approvals = doc?.approvals, attachments = [], verifiedMetadata } = {}) {
  const hygiene = checkHygiene(doc, { attachments });
  const consistency = checkConsistency(doc);
  const openApprovals = (approvals || []).filter(isOpenApproval);
  const highConsistency = consistency.issues.filter((i) => i.severity === "high");
  // An explicit registry check takes precedence over an old gate snapshot.
  const hasMetadata = verifiedMetadata ?? Boolean(doc?.lifecycle?.activationGate?.verifiedMetadata || (doc?.businessUnitId && doc?.vendorId));
  const blockers = [];
  if (!hasMetadata) blockers.push("Verify Business Unit, Vendor, and Deal Metadata before activation.");
  if (!hygiene.passed) blockers.push(`Resolve ${hygiene.summary.total} pre-signature hygiene issue(s).`);
  if (openApprovals.length > 0) blockers.push(`${openApprovals.length} approval step(s) still pending.`);
  if (highConsistency.length > 0)
    blockers.push(`Resolve ${highConsistency.length} high-severity consistency issue(s).`);

  return {
    canActivate: blockers.length === 0,
    verifiedMetadata: hasMetadata,
    hygienePassed: hygiene.passed,
    approvalsComplete: openApprovals.length === 0,
    consistencyClean: highConsistency.length === 0,
    obligationsExtracted: Boolean(doc?.lifecycle?.activationGate?.obligationsExtracted),
    blockers,
  };
}

export function canTransition(fromState, toState) {
  return Boolean(TRANSITIONS[fromState]?.includes(toState));
}

export function transitionLifecycle(
  doc,
  {
    to,
    reversibleAction = null,
    actor = "Alex",
    role = "reviewer",
    reason = "",
    now = new Date().toISOString(),
    policy = {},
    approvals = doc?.approvals,
    attachments = [],
    verifiedMetadata,
    overrideGate = false,
  } = {},
) {
  const current = normalizeLifecycle(doc, policy);
  let target = to;
  let actionLabel = null;

  if (reversibleAction === "cancel_approval") {
    if (current.state !== "approval") fail("Cancel approval is only allowed while in approval state.", 409);
    target = "internal_review";
    actionLabel = "cancel_approval";
  } else if (reversibleAction === "revoke_signature") {
    if (current.state !== "signature") fail("Revoke signature is only allowed while in signature state.", 409);
    target = "internal_review";
    actionLabel = "revoke_signature";
  } else if (reversibleAction === "redraft") {
    if (!["internal_review", "counterparty_review", "approval"].includes(current.state)) {
      fail("Redraft is only allowed during review or approval.", 409);
    }
    target = "draft";
    actionLabel = "redraft";
  }

  if (!LIFECYCLE_STATES.includes(target)) fail(`Unknown lifecycle state: ${target}`);
  if (!canTransition(current.state, target)) {
    fail(`Cannot move contract from ${STATE_LABELS[current.state]} to ${STATE_LABELS[target]}.`, 409);
  }

  // Guards for sensitive transitions
  if (target === "signature") {
    const openApprovals = (approvals || []).filter(isOpenApproval);
    if (openApprovals.length > 0) {
      fail(`Complete all ${openApprovals.length} required approval(s) before moving to Signature.`, 409);
    }
  }

  const gate = checkActivationGate(doc, { approvals, attachments, verifiedMetadata });
  if (target === "active") {
    if (!gate.canActivate) {
      // An audited exception to metadata or document checks is not an approval.
      if (gate.approvalsComplete && overrideGate && role === "owner") {
        if (!String(reason || "").trim()) {
          fail("Owner override for Activate Contract requires an explicit audit reason.", 400);
        }
      } else {
        fail(`Activate Contract blocked: ${gate.blockers.join(" ")}`, 409);
      }
    }
  }

  const turnaroundDays = policy.turnaroundTargetBusinessDays ?? 3;
  const entry = {
    from: current.state,
    to: target,
    ...(actionLabel && { reversibleAction: actionLabel }),
    ...(overrideGate && target === "active" && !gate.canActivate && { gateOverridden: true }),
    actor,
    reason: String(reason || "").trim().slice(0, 500) || `Moved to ${STATE_LABELS[target]}`,
    at: now,
  };

  return {
    state: target,
    ballInCourt: DEFAULT_BALL_IN_COURT[target] || "internal",
    enteredStateAt: now,
    slaDueAt: ["active", "cancelled", "terminated", "expired"].includes(target)
      ? null
      : addBusinessDaysIso(now, turnaroundDays),
    activationGate: {
      verifiedMetadata: gate.verifiedMetadata,
      hygienePassed: gate.hygienePassed,
      approvalsComplete: gate.approvalsComplete,
      consistencyClean: gate.consistencyClean,
      obligationsExtracted: target === "active" ? true : gate.obligationsExtracted,
    },
    history: [...current.history, entry],
  };
}
