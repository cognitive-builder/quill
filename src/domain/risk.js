// Deterministic deal-value risk scoring, Accept? triage detection,
// and fact-inferred missing clause hints (Layer 2).

import { extractDefinitions } from "./consistency.js";

const DOMAIN_WEIGHTS = {
  liability: 90,
  indemnity: 86,
  ownership: 84,
  data_protection: 85,
  confidentiality: 72,
  payment: 68,
  renewal: 64,
  law: 48,
  cure: 44,
  amendments: 36,
};

const WORD_NUMBERS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  nine: 9,
  ten: 10,
  twelve: 12,
  eighteen: 18,
  twenty: 20,
  "twenty-four": 24,
  thirty: 30,
  thirty_six: 36,
  "thirty-six": 36,
};

function parseUsdValue(text) {
  let maxVal = 0;
  const millionRe = /(?:\$|USD\s*)(\d+(?:\.\d+)?)\s*(?:million|M\b)/gi;
  for (const m of text.matchAll(millionRe)) {
    const val = Math.round(parseFloat(m[1]) * 1_000_000);
    if (Number.isFinite(val) && val > maxVal) maxVal = val;
  }
  const thousandRe = /(?:\$|USD\s*)(\d+(?:\.\d+)?)\s*(?:thousand|K\b)/gi;
  for (const m of text.matchAll(thousandRe)) {
    const val = Math.round(parseFloat(m[1]) * 1_000);
    if (Number.isFinite(val) && val > maxVal) maxVal = val;
  }
  const exactRe = /(?:\$|USD\s*)(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d{4,}(?:\.\d{2})?)/gi;
  for (const m of text.matchAll(exactRe)) {
    const val = Math.round(parseFloat(m[1].replace(/,/g, "")));
    if (Number.isFinite(val) && val > maxVal) maxVal = val;
  }
  return maxVal || null;
}

function parseMonths(text, contextRe) {
  for (const m of text.matchAll(contextRe)) {
    const chunk = m[0].toLowerCase();
    const numMatch = chunk.match(/\b(\d{1,2})\s*(?:\(\d+\)\s*)?(months?|years?)\b/);
    if (numMatch) {
      const n = parseInt(numMatch[1], 10);
      return numMatch[2].startsWith("year") ? n * 12 : n;
    }
    for (const [word, n] of Object.entries(WORD_NUMBERS)) {
      const re = new RegExp(`\\b${word}\\s*(?:\\(\\d+\\)\\s*)?(months?|years?)\\b`, "i");
      const wm = chunk.match(re);
      if (wm) return wm[1].toLowerCase().startsWith("year") ? n * 12 : n;
    }
  }
  return null;
}

export function extractDealMetrics(doc, dealVariables = {}) {
  const vars = { ...(doc?.dealVariables || {}), ...(dealVariables || {}) };
  const body = (doc?.clauses || []).map((c) => c.text || "").join("\n");
  const contractValueUsd =
    typeof vars.contractValueUsd === "number" && vars.contractValueUsd > 0
      ? vars.contractValueUsd
      : parseUsdValue(body);
  const termMonths =
    typeof vars.termMonths === "number" && vars.termMonths > 0
      ? vars.termMonths
      : parseMonths(body, /(?:initial\s+term|term\s+of\s+this\s+agreement)[^.\n]{0,90}/gi);
  const liabilityCapMonths =
    typeof vars.liabilityCapMonths === "number" && vars.liabilityCapMonths > 0
      ? vars.liabilityCapMonths
      : parseMonths(
          body,
          /(?:aggregate\s+liability|total\s+liability|liability[^.\n]{0,60}(?:exceed|limited\s+to))[^.\n]{0,120}/gi,
        );
  const uncapped = /\bunlimited\s+liability\b|\bno\s+limit(?:ation)?\s+of\s+liability\b/i.test(body);
  return {
    contractValueUsd,
    termMonths,
    liabilityCapMonths,
    uncapped,
    governingLaw: vars.governingLaw || doc?.settings?.jurisdiction || null,
  };
}

function clamp(n, min, max) {
  return Math.max(min, Math.min(max, Math.round(n)));
}

function inferRuleId(item) {
  if (item.ruleId) return String(item.ruleId).replace(/^pb:/, "");
  const label = `${item.title || ""} ${item.reason || ""}`.toLowerCase();
  if (/liabilit|cap|damages/.test(label)) return "liability";
  if (/indemn/.test(label)) return "indemnity";
  if (/intellect|owner|deliverable|ip\b/.test(label)) return "ownership";
  if (/data|privacy|breach|gdpr|security/.test(label)) return "data_protection";
  if (/confident/.test(label)) return "confidentiality";
  if (/pay|invoice|fee/.test(label)) return "payment";
  if (/renew|terminat/.test(label)) return "renewal";
  if (/law|jurisdiction|venue/.test(label)) return "law";
  if (/cure/.test(label)) return "cure";
  if (/amend/.test(label)) return "amendments";
  return "general";
}

function estimateExposureUsd(ruleId, text, metrics) {
  const value = metrics.contractValueUsd || 0;
  if (!value) return 0;
  if (ruleId === "liability") {
    if (metrics.uncapped) return value * 3;
    const capMonths = metrics.liabilityCapMonths;
    if (capMonths && capMonths < 12) {
      // Gap between standard 12-month annual fee cap and a short cap (e.g. 3 months)
      return Math.round(value * ((12 - capMonths) / 12));
    }
    return Math.round(value);
  }
  if (ruleId === "indemnity") {
    return /one-sided|client shall defend and indemnify provider/i.test(text) ? value : Math.round(value * 0.5);
  }
  if (ruleId === "data_protection") return Math.round(value * 1.5);
  if (ruleId === "ownership") return Math.round(value * 0.75);
  if (ruleId === "renewal") return Math.round(value * 0.5);
  if (ruleId === "payment") return Math.round(value * 0.15);
  return 0;
}

function detectMissingClauseHints(doc, attachments = []) {
  const clausesText = (doc?.clauses || []).map((c) => c.text || "").join("\n");
  const attachText = (attachments || []).map((a) => `${a.name || ""} ${a.text || ""}`).join("\n");
  const combined = `${clausesText}\n${attachText}`;
  const hints = [];

  const mentionsPersonalData =
    /\b(personal\s+data|pii|personally\s+identifiable|student\s+data|assessment\s+records|gdpr|ccpa|phi|health\s+information)\b/i.test(
      combined,
    );
  const hasDpaOrSecurity =
    /\b(data\s+processing\s+(?:addendum|agreement)|dpa|security\s+incident|breach\s+notification|soc\s*2)\b/i.test(
      clausesText,
    );
  if (mentionsPersonalData && !hasDpaOrSecurity) {
    hints.push({
      id: "hint:dpa-security",
      ruleId: "data_protection",
      priority: "High",
      title: "Missing Data Protection & Breach Notification clause",
      reason:
        "Context references personal or regulated data, but the draft does not include a DPA reference or breach notification obligation.",
      suggestedHeading: "Data Protection & Security Incident Notification",
    });
  }

  const mentionsAi = /\b(ai|artificial\s+intelligence|machine\s+learning|llm|model\s+training|generative)\b/i.test(
    combined,
  );
  const hasAiTrainingRestriction =
    /\b(train(?:ing)?\s+(?:any\s+)?(?:ai|model|machine\s+learning)|not\s+use\s+client\s+data\s+to\s+train)\b/i.test(
      clausesText,
    );
  if (mentionsAi && !hasAiTrainingRestriction) {
    hints.push({
      id: "hint:ai-training",
      ruleId: "data_protection",
      priority: "High",
      title: "Missing AI Model Training Prohibition",
      reason:
        "Deal context involves AI/ML capabilities, yet the contract does not prohibit training foundation models on Client Data.",
      suggestedHeading: "AI & Model Training Restrictions",
    });
  }

  const mentionsSaas = /\b(saas|hosted\s+service|cloud\s+platform|subscription\s+services|uptime)\b/i.test(combined);
  const hasSla = /\b(service\s+level|sla|99\.\d+%|service\s+credits?)\b/i.test(clausesText);
  if (mentionsSaas && !hasSla) {
    hints.push({
      id: "hint:sla",
      ruleId: "payment",
      priority: "Medium",
      title: "Missing Service Level & Availability Credits",
      reason:
        "The agreement covers hosted/SaaS services without an availability commitment or service credit remedy.",
      suggestedHeading: "Service Levels & Availability Credits",
    });
  }

  const mentionsSubprocessor = /\b(sub-?processors?|third-?party\s+hosting|subcontractors?)\b/i.test(combined);
  const hasSubprocessorNotice = /\b(prior\s+written\s+notice|object\s+to\s+(?:any\s+)?new\s+sub-?processor)\b/i.test(
    clausesText,
  );
  if (mentionsSubprocessor && !hasSubprocessorNotice) {
    hints.push({
      id: "hint:subprocessors",
      ruleId: "data_protection",
      priority: "Medium",
      title: "Missing Sub-Processor Notice & Objection Right",
      reason:
        "Subcontractors or sub-processors are referenced without an advance-notice and right-to-object mechanism.",
      suggestedHeading: "Sub-Processor Governance",
    });
  }

  return hints;
}

export function scoreDocumentRisk(doc, { playbook = null, dealVariables = {}, attachments = [] } = {}) {
  const metrics = extractDealMetrics(doc, dealVariables);
  const rulesById = new Map((playbook?.rules || []).map((r) => [r.id, r]));
  const clauseById = new Map((doc?.clauses || []).map((c, idx) => [c.id, { ...c, paragraph: idx + 1 }]));
  const findings = Array.isArray(doc?.findings) ? doc.findings : [];
  const activeChanges = (doc?.changes || []).filter((c) => c.status === "proposed" || c.status === "tracked");
  const scoredByClause = new Map();

  // Score active proposals and tracked changes first
  for (const chg of activeChanges) {
    const clause = clauseById.get(chg.clauseId);
    const ruleId = inferRuleId(chg);
    const rule = rulesById.get(chg.ruleId) || rulesById.get(ruleId);
    const base = DOMAIN_WEIGHTS[ruleId] ?? 55;
    const priorityBump = chg.priority === "High" ? 10 : chg.priority === "Low" ? -12 : 0;
    const valueBump =
      metrics.contractValueUsd >= 1_000_000 ? 8 : metrics.contractValueUsd >= 250_000 ? 4 : 0;
    const escalationBump = chg.escalated ? 8 : 0;
    const matchingFinding = findings.find(
      (f) => f.clauseId === chg.clauseId && (!chg.ruleId || f.ruleId === chg.ruleId),
    );
    const isFallbackAcceptable =
      matchingFinding?.outcome === "Fallback acceptable" ||
      (chg.position === "Fallback" && !chg.escalated && chg.priority !== "High");
    const acceptReduction = isFallbackAcceptable ? -28 : 0;
    const score = clamp(base + priorityBump + valueBump + escalationBump + acceptReduction, 12, 99);
    const exposureUsd = estimateExposureUsd(ruleId, `${clause?.text || ""} ${chg.before || ""}`, metrics);
    const walkAwayHit =
      chg.escalated ||
      Boolean(rule?.unacceptable?.some((u) => (clause?.text || "").toLowerCase().includes(u.toLowerCase())));
    const rung = walkAwayHit
      ? "walk_away"
      : isFallbackAcceptable
        ? "fallback_1"
        : chg.position === "Fallback"
          ? "fallback_2"
          : "standard";
    const triage =
      isFallbackAcceptable && !walkAwayHit
        ? "accept_candidate"
        : walkAwayHit || (score >= 82 && (metrics.contractValueUsd || 0) >= 1_000_000)
          ? "escalate"
          : "revise";

    scoredByClause.set(chg.id, {
      changeId: chg.id,
      clauseId: chg.clauseId,
      paragraph: clause?.paragraph ?? null,
      ruleId,
      title: chg.title || rule?.name || "Clause review",
      priority: chg.priority || "Medium",
      score,
      rung,
      exposureUsd,
      triage,
      acceptCandidate: triage === "accept_candidate",
      acceptReason:
        triage === "accept_candidate"
          ? `Within ${rule?.ladder?.fallback_1?.label || "Fallback 1"} tolerance — safe to accept without further redlining.`
          : null,
    });
  }

  // Also include Fallback-acceptable findings that did not generate a change card yet (pure Accept? triage!)
  for (const f of findings) {
    if (!f.clauseId) continue;
    const alreadyScored = [...scoredByClause.values()].some((s) => s.clauseId === f.clauseId && s.ruleId === inferRuleId(f));
    if (alreadyScored) continue;
    if (f.outcome !== "Fallback acceptable" && f.outcome !== "Flagged") continue;
    const clause = clauseById.get(f.clauseId);
    const ruleId = inferRuleId(f);
    const isAccept = f.outcome === "Fallback acceptable";
    const score = clamp((DOMAIN_WEIGHTS[ruleId] ?? 50) + (isAccept ? -25 : 6), 15, 96);
    scoredByClause.set(`finding:${f.id}`, {
      changeId: null,
      findingId: f.id,
      clauseId: f.clauseId,
      paragraph: clause?.paragraph ?? null,
      ruleId,
      title: f.title || f.ruleName || ruleId,
      priority: f.priority || "Medium",
      score,
      rung: isAccept ? "fallback_1" : "standard",
      exposureUsd: isAccept ? 0 : estimateExposureUsd(ruleId, clause?.text || "", metrics),
      triage: isAccept ? "accept_candidate" : "revise",
      acceptCandidate: isAccept,
      acceptReason: isAccept
        ? "Counterparty wording satisfies Fallback 1 tolerance — candidate for 1-click Accept."
        : null,
    });
  }

  const clauseScores = [...scoredByClause.values()].sort((a, b) => b.score - a.score);
  const acceptCandidates = clauseScores.filter((c) => c.acceptCandidate);
  const missingClauseHints = detectMissingClauseHints(doc, attachments);
  const topScore = clauseScores[0]?.score ?? 0;
  const highCount = clauseScores.filter((c) => c.score >= 75).length;
  const overallScore = clauseScores.length
    ? clamp(topScore * 0.72 + (clauseScores.reduce((s, c) => s + c.score, 0) / clauseScores.length) * 0.28, 0, 99)
    : missingClauseHints.length
      ? 45
      : 10;
  const totalExposureUsd = clauseScores.reduce((sum, c) => sum + (c.exposureUsd || 0), 0);
  const escalateEarly =
    (metrics.contractValueUsd || 0) >= 1_000_000 && overallScore >= 75 ||
    clauseScores.some((c) => c.triage === "escalate");

  return {
    overallScore,
    escalateEarly,
    highRiskCount: highCount,
    totalExposureUsd,
    dealMetrics: metrics,
    definedTermCount: extractDefinitions(doc).terms.length,
    clauseScores,
    acceptCandidates,
    missingClauseHints,
  };
}
