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

const USD = /(?:\bUSD\s*\$?|\bUS\$|(?<![\w$])\$)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?:\s*(million|thousand|[mk]))?(?![\w%]|[.,]\d)/gi;
const SCALE = { k: 1_000, thousand: 1_000, m: 1_000_000, million: 1_000_000 };
const NON_PRICE = /\b(?:liabilit\w*|caps?|capped|limits?|limited|exceed\w*|insur\w*|coverage|damages|penalt\w*|indemn\w*|credits?|remed(?:y|ies))\b/;
const UNCERTAIN_PRICE = /\b(?:if|unless|subject to|provided that|example|estimated|proposed|non-?binding|may|could|would)\b/;
const FEE_LABEL = /^(?:(?:the|an?|total|aggregate|annual|fixed|flat|one-time|services?|subscription|saas|platform|license|contract|sow|project|professional) ){0,6}fees?$/;

// Only accept amounts tied directly to a deal price or fee. Keep annual fees
// as stated; never multiply a rate by a guessed term or add up line items.
function priceKind(before, after) {
  const lead = before.toLowerCase().replace(/\s+/g, " ");
  const tail = after.toLowerCase().replace(/\s+/g, " ").trimStart();
  // Compare the entire lead-in: a condition or "lesser of X and contract
  // value" can span a comma or conjunction.
  if (UNCERTAIN_PRICE.test(lead) || /\b(?:lesser|greater|higher|lower) of\b/.test(lead)) return null;
  const left = lead.split(/,(?!\d)|\b(?:and|but)\b/).at(-1).trim();
  if (NON_PRICE.test(left) || NON_PRICE.test(tail.split(/,|\b(?:and|but|with)\b/, 1)[0])) return null;
  if (/\b(?:not|no|each|every|maximum|minimum|up to|at least|monthly|weekly|daily|hourly|quarterly)\b/.test(left)) return null;

  const right = tail.replace(/^, ?/, "").replace(/^usd\b */, "");
  if (UNCERTAIN_PRICE.test(right.split(/\b(?:and|but)\b/, 1)[0])) return null;
  if (/^(?:[-–—/+%\d]|(?:through|to|or|plus|billion|bn|cad|aud)\b)/.test(right)) return null;
  if (/^(?:and (?:an? )?(?:additional )?)?(?:[$€£]|usd\b)/.test(right) && !NON_PRICE.test(right)) return null;
  if (/^(?:annually |per year |per annum )?(?:per (?!year\b|annum\b)|(?:for )?(?:each|every)\b|an? (?:hour|day|week|month|quarter)\b|monthly|weekly|daily|hourly|quarterly)/.test(right)) return null;

  const subject = left.replace(/^(?:payment terms|pricing|compensation): /, "").replace(/ ?[:=]$/, "")
    .replace(/ (?:is|are|of|shall be|will be|amounts? to|equals?)$/, "");
  if (/\b(?:contract|agreement|order(?: form)?|sow|deal) total$/.test(subject)) return "total";
  const label = subject.replace(/ totals?$/, "")
    .replace(/(?: payable)? (?:for|under|of) (?:the |this )?(?:initial term|term|services|agreement|contract|order)$/, "");
  if (/\b(?:contract|agreement|order(?: form)?|sow|deal) (?:value|price|amount)$/.test(label)) return "total";
  if (/\btotal (?:value|price|amount(?: payable)?|consideration)$/.test(label)) return "total";
  if (/\bpays? (?:(?:the )?(?:provider|vendor|supplier) )?a total$/.test(subject)) return "total";
  if (/\bpays?(?: (?:the )?(?:provider|vendor|supplier))?$/.test(label) && /^(?:in fees|for (?:the |all )?services)\b/.test(right)) return "fee";

  const fee = label.split(/\b(?:with|paid|pays?(?: (?:the )?(?:provider|vendor|supplier))?) /).at(-1);
  if (/\b(?:additional|implementation|setup|onboarding) fees?$/.test(fee)) return "component";
  if (!FEE_LABEL.test(fee)) return null;
  return /\b(?:totals?|aggregate|initial term)\b/.test(left) ? "total" : "fee";
}

const UNCAPPED = /\b(?:(?:unlimited|uncapped)\s+liability|liability(?:\s+of\s+(?:each|the)\s+\w+)?(?:\s+(?:is|remains|(?:will|shall)\s+be)\s+|\s*:\s*)(?:unlimited|uncapped)|no\s+(?:cap|limit(?:ation)?)\s+(?:of|on|to)\s+liability)\b/gi;

function affirmativeLiability(before, after) {
  if (/\binsurance\b/i.test(before.split(/,|\b(?:and|but)\b/i).at(-1))) return false;
  if (/\b(?:not|no|neither|nor|never|without|if|unless|example|would|may|could|reference|words?)\b|n['’]t\b/i.test(before)) return false;
  if (/\b(?:avoid|reject|exclud|disclaim|declin|refus|prohibit)\w*/i.test(before)) return false;
  const scope = after.split(/\bbut\b/i, 1)[0];
  return !/^\s*(?:insurance|coverage|policy|clause|(?:\w+\s+){0,4}(?:not|excluded|disclaimed|prohibited|rejected|waived|void|deleted))\b/i.test(scope);
}

function textSignals(clauses) {
  const fees = new Map(), totals = new Map();
  let hasComponents = false;
  const uncappedCitations = [];
  for (const { id, kind, text } of clauses) {
    if (!text || kind === "title" || kind === "heading") continue;
    let liabilityFound = false;
    // Keep offsets into the accepted paragraph, including decimal points.
    for (const row of text.matchAll(/(?:[^.!?;\r\n]|\.(?=\d))+/g)) {
      const statement = row[0];
      if (text[row.index + statement.length] === "?") continue;
      function citation(m) {
        const start = row.index + m.index;
        return { clauseId: id, start, end: start + m[0].length, quote: m[0] };
      }
      for (const m of statement.matchAll(USD)) {
        const end = m.index + m[0].length;
        const type = priceKind(statement.slice(Math.max(0, m.index - 200), m.index), statement.slice(end, end + 100));
        if (!type) continue;
        if (type === "component") {
          hasComponents = true;
          continue;
        }
        const cents = Math.round(Number(m[1].replaceAll(",", "")) * 100) * (SCALE[m[2]?.toLowerCase()] || 1);
        if (Number.isSafeInteger(cents) && cents > 0) {
          (type === "total" ? totals : fees).set(cents / 100, citation(m));
        }
      }
      if (liabilityFound) continue;
      for (const m of statement.matchAll(UNCAPPED)) {
        if (!affirmativeLiability(statement.slice(Math.max(0, m.index - 200), m.index), statement.slice(m.index + m[0].length))) continue;
        uncappedCitations.push(citation(m));
        liabilityFound = true;
        break;
      }
    }
  }
  const candidates = totals.size || hasComponents ? totals : fees;
  const value = candidates.size === 1 ? candidates.keys().next().value : null;
  return { value, citation: candidates.get(value) || null, uncappedCitations };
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
  const accepted = (doc?.clauses || []).filter((c) => !c.pendingInsert && (!c.kind || c.kind === "p"));
  const body = accepted.map((c) => c.text || "").join("\n");
  const signals = textSignals(accepted);
  const recorded = [dealVariables?.contractValueUsd, doc?.dealVariables?.contractValueUsd]
    .find((v) => Number.isFinite(v) && v > 0);
  const contractValueUsd = recorded ?? signals.value;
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
  return {
    contractValueUsd,
    contractValueSource: recorded ? "metadata" : signals.value ? "inferred" : null,
    contractValueCitation: signals.value === contractValueUsd ? signals.citation : null,
    termMonths,
    liabilityCapMonths,
    uncapped: signals.uncappedCitations.length > 0,
    uncappedCitations: signals.uncappedCitations,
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
  const value = metrics.contractValueUsd;
  if (value == null) return null;
  if (ruleId === "liability") {
    if (metrics.uncapped) return null;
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
  return null;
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

// Saved reviews use rules. Older callers pass the same results as findings.
export function reviewFindings(doc) {
  if (Array.isArray(doc?.rules) && doc.rules.length) return doc.rules;
  return Array.isArray(doc?.findings) ? doc.findings : [];
}

export function scoreDocumentRisk(doc, { playbook = null, dealVariables = {}, attachments = [] } = {}) {
  const metrics = extractDealMetrics(doc, dealVariables);
  const rulesById = new Map((playbook?.rules || []).map((r) => [r.id, r]));
  const clauseById = new Map((doc?.clauses || []).map((c, idx) => [c.id, { ...c, paragraph: idx + 1 }]));
  const findings = reviewFindings(doc);
  const activeChanges = (doc?.changes || []).filter((c) => c.status === "proposed" || c.status === "tracked");
  const clauseScores = [];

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
      (f) => f.clauseId === chg.clauseId && inferRuleId(f) === ruleId,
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
        : walkAwayHit || (score >= 82 && metrics.contractValueUsd >= 1_000_000)
          ? "escalate"
          : "revise";

    clauseScores.push({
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

  // Include actionable findings without a corresponding change card.
  for (const f of findings) {
    if (!f.clauseId) continue;
    if (f.outcome !== "Fallback acceptable" && f.outcome !== "Flagged") continue;
    const clause = clauseById.get(f.clauseId);
    const ruleId = inferRuleId(f);
    if (clauseScores.some((s) => s.clauseId === f.clauseId && s.ruleId === ruleId)) continue;
    const isAccept = f.outcome === "Fallback acceptable";
    const score = clamp((DOMAIN_WEIGHTS[ruleId] ?? 50) + (isAccept ? -25 : 6), 15, 96);
    clauseScores.push({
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

  // This is a text signal for human review, not a new redline, an acceptance
  // candidate, a playbook verdict or a finite multiple of the contract value.
  for (const citation of metrics.uncappedCitations) {
    const { clauseId } = citation;
    let issue = clauseScores.find((s) => s.clauseId === clauseId && s.ruleId === "liability");
    if (!issue) {
      issue = {
        clauseId, changeId: null, paragraph: clauseById.get(clauseId)?.paragraph ?? null,
        ruleId: "liability", title: "Review unlimited liability wording",
      };
      clauseScores.push(issue);
    }
    Object.assign(issue, {
      citation, priority: "High", score: Math.max(issue.score ?? 0, DOMAIN_WEIGHTS.liability),
      rung: issue.rung === "walk_away" ? "walk_away" : null,
      exposureUsd: null, triage: "escalate", acceptCandidate: false, acceptReason: null,
    });
  }

  clauseScores.sort((a, b) => b.score - a.score);
  const acceptCandidates = clauseScores.filter((c) => c.acceptCandidate);
  const missingClauseHints = detectMissingClauseHints(doc, attachments);
  const topScore = clauseScores[0]?.score ?? 0;
  const highCount = clauseScores.filter((c) => c.score >= 75).length;
  const reviewedClean = findings.length > 0 && findings.every((f) => f.outcome === "Passed");
  const overallScore = clauseScores.length
    ? clamp(topScore * 0.72 + (clauseScores.reduce((s, c) => s + c.score, 0) / clauseScores.length) * 0.28, 0, 99)
    : missingClauseHints.length
      ? 45
      : reviewedClean ? 10 : null;
  const estimates = clauseScores.map((s) => s.exposureUsd).filter(Number.isFinite);
  const totalExposureUsd = metrics.uncapped || metrics.contractValueUsd == null || !estimates.length
    ? null
    : estimates.reduce((sum, n) => sum + n, 0);
  const escalateEarly =
    (metrics.contractValueUsd >= 1_000_000 && overallScore >= 75) ||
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
