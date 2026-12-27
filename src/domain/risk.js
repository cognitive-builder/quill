// Deterministic deal-value risk scoring, Accept? triage detection,
// and fact-inferred missing clause hints (Layer 2).

import { extractDefinitions } from "./consistency.js";
import { readWorkspacePolicy } from "./workspace-policy.js";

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
  const citation = candidates.get(value) || null;
  const feeStatement = citation
    ? clauses.find((clause) => clause.id === citation.clauseId)?.text || ""
    : "";
  return { value, citation, feeStatement, uncappedCitations };
}

function usdAmount(raw, scale) {
  const cents = Math.round(Number(String(raw).replaceAll(",", "")) * 100) * (SCALE[String(scale || "").toLowerCase()] || 1);
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : null;
}

function extractLiabilityCapUsd(clauses) {
  const hits = [];
  for (const { id, kind, text } of clauses) {
    if (!text || kind === "title" || kind === "heading") continue;
    for (const row of text.matchAll(/(?:[^.!?;\r\n]|\.(?=\d))+/g)) {
      const statement = row[0];
      if (!/\bliabilit/i.test(statement) || /\binsurance\b/i.test(statement)) continue;
      if (!/\b(?:shall not exceed|not exceed|limited to|capped at|cap(?:ped)? of)\b/i.test(statement)) continue;
      for (const m of statement.matchAll(USD)) {
        const amount = usdAmount(m[1], m[2]);
        if (amount == null) continue;
        const start = row.index + m.index;
        hits.push({ amount, citation: { clauseId: id, start, end: start + m[0].length, quote: m[0] } });
      }
    }
  }
  if (hits.length !== 1) return { liabilityCapUsd: null, liabilityCapCitation: null };
  return { liabilityCapUsd: hits[0].amount, liabilityCapCitation: hits[0].citation };
}

function feePeriodMonths(statement, termMonths) {
  const text = String(statement || "");
  if (/\b(?:annual(?:ly)?|per year|per annum)\b/i.test(text)) return 12;
  if (/\b(?:initial term|for the term|term total|fees for the initial term)\b/i.test(text) && termMonths)
    return termMonths;
  return null;
}

export function formatUsd(amount) {
  if (!Number.isFinite(amount)) return null;
  return `$${amount.toLocaleString("en-US")}`;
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
      : parseMonths(
          body,
          /(?:initial\s+term|term\s+of\s+this\s+agreement|continue\s+for|shall\s+continue\s+for)[^.\n]{0,90}/gi,
        );
  const liabilityCapMonths =
    typeof vars.liabilityCapMonths === "number" && vars.liabilityCapMonths > 0
      ? vars.liabilityCapMonths
      : parseMonths(
          body,
          /(?:aggregate\s+liability|total\s+liability|liability[^.\n]{0,60}(?:exceed|limited\s+to))[^.\n]{0,120}/gi,
        );
  const cap = extractLiabilityCapUsd(accepted);
  const periodMonths = feePeriodMonths(signals.feeStatement, termMonths);
  return {
    contractValueUsd,
    contractValueSource: recorded ? "metadata" : signals.value ? "inferred" : null,
    contractValueCitation: signals.value === contractValueUsd ? signals.citation : null,
    feeUsd: signals.value,
    feePeriodMonths: periodMonths,
    termMonths,
    liabilityCapMonths,
    liabilityCapUsd: cap.liabilityCapUsd,
    liabilityCapCitation: cap.liabilityCapCitation,
    uncapped: signals.uncappedCitations.length > 0,
    uncappedCitations: signals.uncappedCitations,
    governingLaw: vars.governingLaw || doc?.settings?.jurisdiction || null,
  };
}

function contractualCapUsd(metrics) {
  if (metrics.uncapped) return null;
  if (Number.isFinite(metrics.liabilityCapUsd) && metrics.liabilityCapUsd > 0) return metrics.liabilityCapUsd;
  const fee = metrics.feeUsd ?? (metrics.feePeriodMonths ? metrics.contractValueUsd : null);
  if (
    Number.isFinite(fee) &&
    fee > 0 &&
    Number.isFinite(metrics.liabilityCapMonths) &&
    metrics.liabilityCapMonths > 0 &&
    Number.isFinite(metrics.feePeriodMonths) &&
    metrics.feePeriodMonths > 0
  ) {
    return Math.round((fee * metrics.liabilityCapMonths) / metrics.feePeriodMonths);
  }
  return null;
}

function exposureFor(ruleId, metrics) {
  const capUsd = contractualCapUsd(metrics);
  if (ruleId === "liability" || ruleId === "indemnity") {
    if (metrics.uncapped) {
      return {
        amountUsd: null,
        kind: "uncapped",
        basis: metrics.contractValueUsd
          ? `Liability is uncapped. The only stated dollar figure is the contract value of ${formatUsd(metrics.contractValueUsd)}. No cap amount is in the contract, so dollar exposure is not bounded.`
          : "Liability is uncapped. No dollar cap or contract value is stated, so dollar exposure is not calculated.",
      };
    }
    if (capUsd != null) {
      const basis =
        metrics.liabilityCapUsd != null
          ? `The contract states a liability cap of ${formatUsd(capUsd)}.`
          : `The liability cap is ${metrics.liabilityCapMonths} months of the stated ${metrics.feePeriodMonths}-month fees of ${formatUsd(metrics.feeUsd ?? metrics.contractValueUsd)}, which is ${formatUsd(capUsd)}.`;
      return { amountUsd: capUsd, kind: "cap", basis };
    }
  }
  return { amountUsd: null, kind: "unknown", basis: "Exposure is not stated." };
}

const RULE_WHY = {
  liability: "This liability clause sets how much a party can recover after a claim.",
  indemnity: "This indemnity clause decides who defends and pays third-party claims.",
  ownership: "This ownership clause decides who holds deliverables and related intellectual property.",
  data_protection: "This data clause sets how personal or regulated data is handled.",
  confidentiality: "This confidentiality clause sets what stays protected and for how long.",
  payment: "This payment clause sets when undisputed amounts are due.",
  renewal: "This renewal clause sets notice and whether the agreement continues.",
  law: "This governing-law clause decides which law applies to a dispute.",
  cure: "This cure clause sets how long a party has to fix a breach.",
  amendments: "This amendments clause sets how the agreement can be changed.",
};

function issueQuote(clause, citation, change) {
  const raw = citation?.quote || change?.before || clause?.text || "";
  const text = String(raw).replace(/\s+/g, " ").trim();
  if (!text) return "";
  return text.length > 280 ? `${text.slice(0, 277)}…` : text;
}

function whyItMatters(ruleId, metrics, exposure, detail = {}) {
  const bits = [];
  if (RULE_WHY[ruleId]) bits.push(RULE_WHY[ruleId]);
  else if (detail.reason) bits.push(String(detail.reason).replace(/\s+/g, " ").trim());
  else bits.push(detail.title ? `This issue needs review: ${detail.title}.` : "This clause needs review against the recorded playbook.");
  if (ruleId === "liability") {
    if (metrics.contractValueUsd != null) {
      bits.push(
        `${metrics.contractValueSource === "metadata" ? "Recorded" : "Stated"} contract value is ${formatUsd(metrics.contractValueUsd)}.`,
      );
    }
    if (metrics.uncapped) bits.push("Liability is uncapped.");
    else if (metrics.liabilityCapUsd != null) bits.push(`Stated liability cap is ${formatUsd(metrics.liabilityCapUsd)}.`);
    else if (metrics.liabilityCapMonths) bits.push(`Liability is limited to fees paid in the prior ${metrics.liabilityCapMonths} months.`);
    if (exposure?.basis && exposure.basis !== "Exposure is not stated.") bits.push(exposure.basis);
    else if (metrics.liabilityCapMonths && metrics.contractValueUsd != null && exposure?.amountUsd == null)
      bits.push("A dollar cap cannot be calculated because the fee period is not stated in the contract or project facts.");
  }
  return bits.join(" ");
}

function issueEvidence(ruleId, metrics, exposure, clause, citation, change, detail = {}) {
  const quote = issueQuote(clause, citation, change);
  return {
    quote,
    exposureUsd: exposure.amountUsd,
    exposureBasis: exposure.basis || "Exposure is not stated.",
    whyItMatters: whyItMatters(ruleId, metrics, exposure, { ...detail, quote }),
  };
}

export function dealFactText(doc, attachments = [], dealContext = "") {
  const settings = doc?.settings || {};
  return [
    dealContext,
    settings.context,
    settings.instructions,
    settings.projectContext,
    settings.projectInstructions,
    ...(attachments || []).map((file) => `${file.name || ""} ${file.text || ""}`),
  ]
    .filter(Boolean)
    .join("\n");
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

const HEALTH_FACTS =
  /\b(patient\s+data|patient\s+information|protected\s+health(?:\s+information)?|health\s+data|health\s+information|medical\s+records?|hipaa|phi)\b/i;
const PERSONAL_FACTS =
  /\b(personal\s+data|pii|personally\s+identifiable|student\s+data|assessment\s+records|gdpr|ccpa)\b/i;
const HAS_HEALTH_OR_DPA =
  /\b(health[- ]data|protected health|hipaa|business associate|data\s+processing\s+(?:addendum|agreement)|\bdpa\b|breach\s+notification)\b/i;

function proposedInsert(kind) {
  if (kind === "health") {
    return "Health Data Protection. Provider shall process patient data and other protected health information only on Client’s documented instructions. Provider shall implement appropriate technical and organizational measures to protect that data, notify Client of a health-data or personal-data breach, and delete or return the data at the end of the services unless law requires retention. Provider shall not engage a subprocessor for that data without Client’s prior written authorization.";
  }
  if (kind === "dpa") {
    return "Data Protection. Provider shall process personal data only on Client’s documented instructions. Provider shall implement appropriate technical and organizational measures, notify Client of a personal-data breach, and delete or return personal data at the end of the services unless law requires retention. Provider shall not engage a subprocessor without Client’s prior written authorization.";
  }
  if (kind === "ai") {
    return "AI Training Restriction. Provider shall not use Client Data to train, fine-tune, or improve any artificial intelligence or machine-learning model, except as Client expressly authorizes in writing.";
  }
  if (kind === "sla") {
    return "Service Levels. Provider shall meet the availability commitment stated in the applicable Statement of Work. If Provider misses that commitment, Client shall receive the service credits stated in that Statement of Work.";
  }
  return "Sub-Processors. Provider shall not engage a subprocessor without prior written notice to Client. Client may object to a new subprocessor on reasonable data-protection grounds.";
}

function detectMissingClauseHints(doc, attachments = [], dealContext = "") {
  const clausesText = (doc?.clauses || []).map((c) => c.text || "").join("\n");
  const facts = `${clausesText}\n${dealFactText(doc, attachments, dealContext)}`;
  const hints = [];

  const mentionsHealth = HEALTH_FACTS.test(facts);
  const mentionsPersonalData = mentionsHealth || PERSONAL_FACTS.test(facts);
  const hasDpaOrSecurity = HAS_HEALTH_OR_DPA.test(clausesText);
  if (mentionsHealth && !hasDpaOrSecurity) {
    hints.push({
      id: "hint:health-data",
      ruleId: "data_protection",
      priority: "High",
      title: "Missing health-data or DPA clause",
      reason:
        "Deal facts mention patient or health data, but the draft does not include a health-data protection or DPA clause.",
      suggestedHeading: "Health Data Protection",
      proposedInsert: proposedInsert("health"),
    });
  } else if (mentionsPersonalData && !hasDpaOrSecurity) {
    hints.push({
      id: "hint:dpa-security",
      ruleId: "data_protection",
      priority: "High",
      title: "Missing Data Protection & Breach Notification clause",
      reason:
        "Context references personal or regulated data, but the draft does not include a DPA reference or breach notification obligation.",
      suggestedHeading: "Data Protection & Security Incident Notification",
      proposedInsert: proposedInsert("dpa"),
    });
  }

  const mentionsAi = /\b(ai|artificial\s+intelligence|machine\s+learning|llm|model\s+training|generative)\b/i.test(
    facts,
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
      proposedInsert: proposedInsert("ai"),
    });
  }

  const mentionsSaas = /\b(saas|hosted\s+service|cloud\s+platform|subscription\s+services|uptime)\b/i.test(facts);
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
      proposedInsert: proposedInsert("sla"),
    });
  }

  const mentionsSubprocessor = /\b(sub-?processors?|third-?party\s+hosting|subcontractors?)\b/i.test(facts);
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
      proposedInsert: proposedInsert("subprocessors"),
    });
  }

  return hints;
}

// Saved reviews use rules. Older callers pass the same results as findings.
export function reviewFindings(doc) {
  if (Array.isArray(doc?.rules) && doc.rules.length) return doc.rules;
  return Array.isArray(doc?.findings) ? doc.findings : [];
}

export function scoreDocumentRisk(doc, { playbook = null, dealVariables = {}, attachments = [], dealContext = "", policy = null } = {}) {
  const workspacePolicy = readWorkspacePolicy(policy || {});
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
    const score = clamp(base + priorityBump + valueBump + escalationBump + acceptReduction, 0, 100);
    const exposure = exposureFor(ruleId, metrics);
    const evidence = issueEvidence(ruleId, metrics, exposure, clause, matchingFinding?.citation, chg, {
      title: chg.title || rule?.name,
      reason: chg.reason || matchingFinding?.reason,
    });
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
      ...evidence,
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
    const score = clamp((DOMAIN_WEIGHTS[ruleId] ?? 50) + (isAccept ? -25 : 6), 0, 100);
    const exposure = isAccept ? { amountUsd: 0, kind: "accept", basis: "Exposure is not stated." } : exposureFor(ruleId, metrics);
    const evidence = issueEvidence(ruleId, metrics, exposure, clause, f.citation, null, {
      title: f.title || f.ruleName,
      reason: f.reason,
    });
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
      ...evidence,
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
    const exposure = exposureFor("liability", metrics);
    Object.assign(issue, {
      citation, priority: "High", score: Math.max(issue.score ?? 0, DOMAIN_WEIGHTS.liability),
      rung: issue.rung === "walk_away" ? "walk_away" : null,
      ...issueEvidence("liability", metrics, exposure, clauseById.get(clauseId), citation, null, {
        title: issue.title,
      }),
      triage: "escalate", acceptCandidate: false, acceptReason: null,
    });
  }

  clauseScores.sort((a, b) => b.score - a.score || String(a.title).localeCompare(String(b.title)));
  const acceptCandidates = clauseScores.filter((c) => c.acceptCandidate);
  const missingClauseHints = detectMissingClauseHints(doc, attachments, dealContext);
  const topScore = clauseScores[0]?.score ?? 0;
  const highCount = clauseScores.filter((c) => c.score >= 75).length;
  const reviewedClean = findings.length > 0 && findings.every((f) => f.outcome === "Passed");
  const overallScore = clauseScores.length
    ? clamp(topScore * 0.72 + (clauseScores.reduce((s, c) => s + c.score, 0) / clauseScores.length) * 0.28, 0, 100)
    : missingClauseHints.length
      ? 45
      : reviewedClean ? 10 : null;
  const capUsd = contractualCapUsd(metrics);
  const totalExposureUsd = metrics.uncapped || capUsd == null ? null : capUsd;
  const escalateEarly =
    (metrics.contractValueUsd >= workspacePolicy.earlyEscalationValueUsd &&
      overallScore >= workspacePolicy.earlyEscalationRiskScore) ||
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
    rankedIssues: clauseScores.map((item, index) => ({ ...item, rank: index + 1 })),
  };
}

export function scoresByClause(risk) {
  const map = new Map();
  for (const item of risk?.clauseScores || []) {
    if (!item.clauseId || !Number.isFinite(item.score)) continue;
    const prev = map.get(item.clauseId);
    if (!prev || item.score > prev.score) map.set(item.clauseId, item);
  }
  return map;
}

export function riskTone(score) {
  if (!Number.isFinite(score)) return "none";
  if (score >= 75) return "high";
  if (score >= 50) return "med";
  return "low";
}
