// Negotiation posture labels, party-facing copy, and deterministic Accept? triage.
// Internal style values stay Light / Market / Firm for saved reviews.

export const STYLE_VALUES = ["Light", "Market", "Firm"];

export function normalizeStyle(style) {
  if (style === "Aggressive" || style === "Firm") return "Firm";
  if (style === "Balanced" || style === "Market") return "Market";
  if (style === "Light") return "Light";
  return "Market";
}

export function postureLabel(style) {
  const next = normalizeStyle(style);
  if (next === "Firm") return "Aggressive";
  if (next === "Light") return "Light";
  return "Balanced";
}

export function postureHint(style) {
  const label = postureLabel(style);
  if (label === "Light") return "Avoid nitpicks. Leave Fallback 1 wording in place.";
  if (label === "Aggressive")
    return "Push toward Standard, still using only the playbook and this contract.";
  return "Redline misses against the playbook. Accept Fallback 1 wording.";
}

export function reviewFindings(doc) {
  if (Array.isArray(doc?.rules) && doc.rules.length) return doc.rules;
  return Array.isArray(doc?.findings) ? doc.findings : [];
}

export function reviewTriage(doc) {
  const findings = reviewFindings(doc).filter((row) => row?.clauseId && row.outcome !== "Stale");
  const matched = findings.filter((row) => row.outcome === "Passed");
  const accept = findings.filter((row) => row.outcome === "Fallback acceptable");
  return {
    matched,
    accept,
    matchedCount: matched.length,
    acceptCount: accept.length,
  };
}

export function walkAwayHit(settings, ruleId, clauseText) {
  if (!clauseText) return false;
  const haystack = clauseText.toLowerCase();
  const rule = (settings?.playbook?.rules || []).find((item) => item.id === ruleId);
  const phrases = [
    ...(Array.isArray(rule?.unacceptable) ? rule.unacceptable : []),
    rule?.ladder?.walk_away?.guidance || "",
  ];
  if (phrases.some((phrase) => phrase && haystack.includes(String(phrase).toLowerCase()))) return true;
  // MSA starter walk-away examples, used when the regex engine runs without a saved playbook.
  const builtin = {
    payment: ["fifteen (15) days", "15 days"],
    renewal: ["ninety (90) days", "90 days"],
    confidentiality: ["one (1) year", "1 year"],
    ownership: ["shall remain with provider"],
    liability: ["three (3) months", "3 months"],
    indemnity: ["client shall defend and indemnify provider"],
    cure: ["sixty (60) days", "60 days"],
  };
  return (builtin[ruleId] || []).some((phrase) => haystack.includes(phrase));
}
