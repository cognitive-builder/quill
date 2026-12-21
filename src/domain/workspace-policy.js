// Workspace-level plain-English policy toggles for review, escalation,
// paper deflection, governing-law acceptance, specialist routing, and
// privilege headers on internal notes. Values come from saved workspace
// settings or the documented defaults — never from market statistics.

import { DEFAULT_GLOBAL_POLICY } from "./vendors.js";

export const PRIVILEGE_HEADER = "ATTORNEY-CLIENT PRIVILEGED / WORK PRODUCT";
export const VETTED_FALLBACK_1_JURISDICTIONS = Object.freeze(["New York", "Delaware"]);

export const DEFAULT_WORKSPACE_POLICY = Object.freeze({
  ...DEFAULT_GLOBAL_POLICY,
  autoAcceptFallback1GoverningLaw: false,
  requireSoxForHighValue: true,
  privilegeHeadersOnInternalNotes: false,
  vettedFallback1Jurisdictions: [...VETTED_FALLBACK_1_JURISDICTIONS],
});

const NUMBER_KEYS = [
  "paperDeflectionThresholdUsd",
  "earlyEscalationValueUsd",
  "earlyEscalationRiskScore",
  "turnaroundTargetBusinessDays",
];
const BOOLEAN_KEYS = [
  "requireDpaForRegulatedData",
  "requireInfoSecForHighCriticality",
  "autoAcceptFallback1GoverningLaw",
  "requireSoxForHighValue",
  "privilegeHeadersOnInternalNotes",
];

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function finiteNumber(value, { min, max, integer = false } = {}) {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const next = integer ? Math.round(value) : value;
  if (next < min || next > max) return null;
  return next;
}

function cleanJurisdictions(value) {
  const source = Array.isArray(value) ? value : VETTED_FALLBACK_1_JURISDICTIONS;
  const seen = new Set();
  const names = [];
  for (const item of source) {
    const name = typeof item === "string" ? item.trim().slice(0, 80) : "";
    const key = name.toLowerCase();
    if (!name || seen.has(key)) continue;
    seen.add(key);
    names.push(name);
    if (names.length >= 12) break;
  }
  return names.length ? names : [...VETTED_FALLBACK_1_JURISDICTIONS];
}

export function validateWorkspacePolicy(raw = {}) {
  if (raw == null) return { ...DEFAULT_WORKSPACE_POLICY, vettedFallback1Jurisdictions: [...VETTED_FALLBACK_1_JURISDICTIONS] };
  if (typeof raw !== "object" || Array.isArray(raw)) fail("Provide a workspace policy object.");
  const next = {
    ...DEFAULT_WORKSPACE_POLICY,
    vettedFallback1Jurisdictions: [...VETTED_FALLBACK_1_JURISDICTIONS],
  };
  const deflection = finiteNumber(raw.paperDeflectionThresholdUsd, { min: 0, max: 100_000_000, integer: true });
  const value = finiteNumber(raw.earlyEscalationValueUsd, { min: 0, max: 1_000_000_000, integer: true });
  const risk = finiteNumber(raw.earlyEscalationRiskScore, { min: 0, max: 100, integer: true });
  const days = finiteNumber(raw.turnaroundTargetBusinessDays, { min: 1, max: 60, integer: true });
  if (raw.paperDeflectionThresholdUsd != null && deflection == null)
    fail("Enter a paper-deflection amount from $0 to $100,000,000.");
  if (raw.earlyEscalationValueUsd != null && value == null)
    fail("Enter an early-escalation contract value from $0 to $1,000,000,000.");
  if (raw.earlyEscalationRiskScore != null && risk == null)
    fail("Enter an early-escalation risk score from 0 to 100.");
  if (raw.turnaroundTargetBusinessDays != null && days == null)
    fail("Enter a turnaround target from 1 to 60 business days.");
  if (deflection != null) next.paperDeflectionThresholdUsd = deflection;
  if (value != null) next.earlyEscalationValueUsd = value;
  if (risk != null) next.earlyEscalationRiskScore = risk;
  if (days != null) next.turnaroundTargetBusinessDays = days;
  for (const key of BOOLEAN_KEYS) {
    if (typeof raw[key] === "boolean") next[key] = raw[key];
  }
  if (raw.vettedFallback1Jurisdictions != null) {
    if (!Array.isArray(raw.vettedFallback1Jurisdictions))
      fail("List vetted Fallback 1 governing-law jurisdictions as names.");
    next.vettedFallback1Jurisdictions = cleanJurisdictions(raw.vettedFallback1Jurisdictions);
  }
  return next;
}

export function readWorkspacePolicy(stored) {
  try {
    return validateWorkspacePolicy(stored && typeof stored === "object" ? stored : {});
  } catch {
    return validateWorkspacePolicy({});
  }
}

function money(value) {
  return `$${Number(value).toLocaleString("en-US")}`;
}

export function escalateEarlyLabel(policy = DEFAULT_WORKSPACE_POLICY) {
  const risk = policy.earlyEscalationRiskScore ?? DEFAULT_WORKSPACE_POLICY.earlyEscalationRiskScore;
  const value = policy.earlyEscalationValueUsd ?? DEFAULT_WORKSPACE_POLICY.earlyEscalationValueUsd;
  const compact = value === 1_000_000 ? "$1M" : money(value);
  return `Escalate early (risk ${risk}+ & > ${compact})`;
}

export function policyStatements(policy = DEFAULT_WORKSPACE_POLICY) {
  const current = readWorkspacePolicy(policy);
  const laws = current.vettedFallback1Jurisdictions.join(" or ");
  return [
    {
      id: "turnaround",
      label: `Finish first-pass review within ${current.turnaroundTargetBusinessDays} business day${current.turnaroundTargetBusinessDays === 1 ? "" : "s"}`,
    },
    {
      id: "escalation",
      label: `Escalate early when risk is ${current.earlyEscalationRiskScore} or higher and contract value is over ${money(current.earlyEscalationValueUsd)}`,
    },
    {
      id: "deflection",
      label: `Offer our paper instead of third-party paper under ${money(current.paperDeflectionThresholdUsd)}`,
    },
    {
      id: "governingLaw",
      label: current.autoAcceptFallback1GoverningLaw
        ? `Auto-accept vetted Fallback 1 governing-law jurisdictions (${laws})`
        : `Keep vetted Fallback 1 governing-law jurisdictions (${laws}) as Accept? candidates`,
    },
    {
      id: "privacy",
      label: current.requireDpaForRegulatedData
        ? "Route Privacy / DPO when a vendor processes regulated data"
        : "Do not auto-route Privacy / DPO for regulated-data vendors",
    },
    {
      id: "sox",
      label: current.requireSoxForHighValue
        ? `Route Finance / SOX when contract value is at least ${money(current.earlyEscalationValueUsd)}`
        : "Do not auto-route Finance / SOX from contract value",
    },
    {
      id: "privilege",
      label: current.privilegeHeadersOnInternalNotes
        ? "Add attorney-client privilege headers to internal notes"
        : "Leave internal notes without a privilege header",
    },
  ];
}

export function isEscalateEarly(valueUsd, riskScore, policy = DEFAULT_WORKSPACE_POLICY) {
  const current = readWorkspacePolicy(policy);
  return Number.isFinite(valueUsd) && Number.isFinite(riskScore)
    && riskScore >= current.earlyEscalationRiskScore
    && valueUsd > current.earlyEscalationValueUsd;
}

function governingLawName(row) {
  const quote = String(row?.evidence?.quote || "");
  const text = `${quote} ${row?.before || ""}`;
  return text;
}

export function isGoverningLawFinding(row) {
  const id = String(row?.ruleId || "");
  return id === "law" || id === "pb:nda-law" || /governing law/i.test(row?.title || "");
}

export function applyGoverningLawPolicy(row, settings = {}) {
  const policy = readWorkspacePolicy(settings.workspacePolicy || settings.policy || {});
  if (!policy.autoAcceptFallback1GoverningLaw || !isGoverningLawFinding(row)) return row;
  if (row.outcome !== "Fallback acceptable") return row;
  const haystack = governingLawName(row);
  const hit = policy.vettedFallback1Jurisdictions.find((name) =>
    new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(haystack),
  );
  if (!hit) return row;
  return {
    ...row,
    outcome: "Passed",
    after: row.before,
    fallback: null,
    acceptCandidate: false,
    autoAccepted: true,
    reason: `Workspace policy auto-accepts vetted Fallback 1 governing law (${hit}).`,
  };
}

export function privilegeHeaderFor(audience, policy = DEFAULT_WORKSPACE_POLICY) {
  const current = readWorkspacePolicy(policy);
  if (!current.privilegeHeadersOnInternalNotes) return null;
  if (audience && audience !== "internal") return null;
  return PRIVILEGE_HEADER;
}
