// Pure Contract Lifecycle FSM, transition guards, reversible actions,
// ball-in-court tracking, and Activate Contract pre-activation gate (Layer 4).

import { checkConsistency } from "./consistency.js";
import { checkHygiene } from "./hygiene.js";

export const LIFECYCLE_STATES = [
  "draft",
  "internal_review",
  "approval",
  "counterparty_review",
  "ready_for_signature",
  "out_for_signature",
  "signed",
  "active",
  "cancelled",
  "terminated",
  "expired",
];

export const HAPPY_PATH_STATES = [
  "draft",
  "internal_review",
  "approval",
  "counterparty_review",
  "ready_for_signature",
  "out_for_signature",
  "signed",
  "active",
];

export const TERMINAL_STATES = ["cancelled", "terminated", "expired"];
export const CLOSED_STATES = ["active", ...TERMINAL_STATES];
export const SIGNATURE_TRACKING_STATES = ["ready_for_signature", "out_for_signature", "signed"];

export const STATE_LABELS = {
  draft: "Draft",
  internal_review: "Internal Review",
  approval: "Approval",
  counterparty_review: "Counterparty Review",
  ready_for_signature: "Ready for Signature",
  out_for_signature: "Out for Signature",
  signed: "Signed",
  active: "Active",
  cancelled: "Cancelled",
  terminated: "Terminated",
  expired: "Expired",
};

export const BALL_LABELS = {
  internal: "Internal",
  external: "External",
  agents: "Agents",
  none: "None",
};

const LEGACY_STATES = {
  signature: "signed",
  executed: "active",
};

const TRANSITIONS = {
  draft: ["internal_review", "cancelled"],
  internal_review: ["approval", "counterparty_review", "draft", "cancelled"],
  approval: ["counterparty_review", "ready_for_signature", "internal_review", "draft", "cancelled"],
  counterparty_review: ["internal_review", "approval", "ready_for_signature", "draft", "cancelled"],
  ready_for_signature: ["out_for_signature", "counterparty_review", "internal_review", "draft", "cancelled"],
  out_for_signature: ["signed", "ready_for_signature", "cancelled"],
  signed: ["active", "ready_for_signature", "out_for_signature"],
  active: ["terminated", "expired"],
  cancelled: ["draft"],
  terminated: [],
  expired: [],
};

const DEFAULT_BALL_IN_COURT = {
  draft: "internal",
  internal_review: "internal",
  approval: "internal",
  counterparty_review: "external",
  ready_for_signature: "internal",
  out_for_signature: "external",
  signed: "internal",
  active: "none",
  cancelled: "none",
  terminated: "none",
  expired: "none",
};

const REDRAFT_STATES = ["internal_review", "approval", "counterparty_review", "ready_for_signature"];
const REVOKE_SIGNATURE_STATES = ["out_for_signature", "signed"];

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function canonicalState(state) {
  if (LIFECYCLE_STATES.includes(state)) return state;
  return LEGACY_STATES[state] || null;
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

export function defaultBallInCourt(state) {
  return DEFAULT_BALL_IN_COURT[canonicalState(state) || "draft"] || "internal";
}

export function normalizeBallInCourt(value, state) {
  const ball = String(value || "").toLowerCase();
  if (ball === "agents") return CLOSED_STATES.includes(canonicalState(state)) ? "none" : "agents";
  if (ball === "external" || ball === "counterparty" || ball === "signatories") return "external";
  if (ball === "none") return defaultBallInCourt(state) === "none" ? "none" : defaultBallInCourt(state);
  if (ball === "internal" || ball === "approvers" || ball === "legal") return "internal";
  return defaultBallInCourt(state);
}

export function currentlyWithLabel(ballInCourt, state) {
  const ball = normalizeBallInCourt(ballInCourt, state);
  if (ball === "none") return null;
  return BALL_LABELS[ball] || "Internal";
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
  const state = canonicalState(current?.state);
  if (!current || !state) {
    return defaultLifecycle(doc?.createdAt || new Date().toISOString(), policy.turnaroundTargetBusinessDays ?? 3);
  }
  return {
    ...defaultLifecycle(current.enteredStateAt, policy.turnaroundTargetBusinessDays ?? 3),
    ...current,
    state,
    ballInCourt: normalizeBallInCourt(current.ballInCourt, state),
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
  const from = canonicalState(fromState);
  const to = canonicalState(toState);
  return Boolean(from && to && TRANSITIONS[from]?.includes(to));
}

function requireApprovalsComplete(approvals, destination) {
  const openApprovals = (approvals || []).filter(isOpenApproval);
  if (openApprovals.length > 0) {
    fail(`Complete all ${openApprovals.length} required approval(s) before moving to ${STATE_LABELS[destination]}.`, 409);
  }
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
    confirmActivate = false,
  } = {},
) {
  const current = normalizeLifecycle(doc, policy);
  let target = canonicalState(to);
  let actionLabel = null;

  if (reversibleAction === "cancel_approval") {
    if (current.state !== "approval") fail("Cancel approval is only allowed while in Approval.", 409);
    target = "internal_review";
    actionLabel = "cancel_approval";
  } else if (reversibleAction === "revoke_signature") {
    if (!REVOKE_SIGNATURE_STATES.includes(current.state)) {
      fail("Revoke signature state is only allowed while Out for Signature or Signed.", 409);
    }
    target = "ready_for_signature";
    actionLabel = "revoke_signature";
  } else if (reversibleAction === "redraft") {
    if (!REDRAFT_STATES.includes(current.state)) {
      fail("Redraft is only allowed during review, approval, or Ready for Signature.", 409);
    }
    target = "draft";
    actionLabel = "redraft";
  } else if (reversibleAction === "restore_draft") {
    if (current.state !== "cancelled") fail("Restore to draft is only allowed from Cancelled.", 409);
    target = "draft";
    actionLabel = "restore_draft";
  }

  if (!target || !LIFECYCLE_STATES.includes(target)) fail(`Unknown lifecycle state: ${to || target}`);
  if (!canTransition(current.state, target)) {
    fail(`Cannot move contract from ${STATE_LABELS[current.state]} to ${STATE_LABELS[target]}.`, 409);
  }

  if (
    (current.state === "approval" && target === "counterparty_review")
    || (["ready_for_signature", "out_for_signature", "signed"].includes(target) && current.state !== "signed")
  ) {
    requireApprovalsComplete(approvals, target);
  }

  const gate = checkActivationGate(doc, { approvals, attachments, verifiedMetadata });
  if (target === "active") {
    if (current.state !== "signed") fail("Activate Contract is only available after the matter is Signed.", 409);
    if (!confirmActivate) fail("Activate Contract requires confirmation.", 409);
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

  const keepAgents = current.ballInCourt === "agents" && !CLOSED_STATES.includes(target);

  return {
    state: target,
    ballInCourt: keepAgents ? "agents" : defaultBallInCourt(target),
    enteredStateAt: now,
    slaDueAt: CLOSED_STATES.includes(target) ? null : addBusinessDaysIso(now, turnaroundDays),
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
