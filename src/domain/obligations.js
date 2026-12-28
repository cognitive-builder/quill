// Post-signature Obligations, Renewal Notice Extraction, Standing Alert Rules,
// Durable Renewal Timer Watch & Monthly Commitment Rollups (Layer 6).

import { extractDealMetrics } from "./risk.js";
import { calendarDate, contractDates, invoiceTerms, renewalTerms, termStatements } from "./terms.js";

export const OBLIGATION_STATUSES = ["open", "in_progress", "completed", "waived"];

export const STANDING_RULE_CATEGORIES = [
  "renewal",
  "payment",
  "security_notice",
  "compliance",
  "termination_exit",
  "sla_credit",
  "insurance",
  "business_review",
  "survival",
];

export const OBLIGATION_CATEGORY_LABELS = {
  renewal: "Renewal opt-out",
  payment: "Payment",
  security_notice: "Security notice",
  compliance: "Compliance",
  termination_exit: "Termination exit",
  sla_credit: "SLA credit",
  insurance: "Insurance certificate",
  business_review: "Business review",
  survival: "Surviving duty",
};

export const STANDING_NOTIFY_ROLES = [
  { id: "legal_owner", label: "Legal owner" },
  { id: "bu_owner", label: "BU owner" },
  { id: "vendor_owner", label: "Vendor owner" },
  { id: "vendor_mgmt", label: "Vendor Management" },
  { id: "infosec_lead", label: "InfoSec lead" },
  { id: "privacy_lead", label: "Privacy lead" },
  { id: "obligation_owner", label: "Obligation owner" },
];

const NOTIFY_ROLE_IDS = new Set(STANDING_NOTIFY_ROLES.map((role) => role.id));
const CATEGORY_LABELS = {
  renewal: "auto-renewal opt-out deadline",
  payment: "payment deadline",
  security_notice: "security incident notice obligation",
  compliance: "compliance or audit deliverable",
  termination_exit: "termination exit obligation",
  sla_credit: "SLA credit",
  insurance: "insurance certificate renewal",
  business_review: "quarterly business review",
  survival: "surviving confidentiality or indemnity duty",
};

export const DEFAULT_STANDING_RULES = [
  {
    id: "rule-auto-renew-optout",
    name: "In-time-to-say-no auto-renewal warning",
    description:
      "Alert Legal & BU Owner 30 days before any auto-renewal opt-out deadline on contracts >= $50,000.",
    category: "renewal",
    minValueUsd: 50_000,
    leadDays: 30,
    notifyRoles: ["legal_owner", "bu_owner"],
    assignedOwner: "Legal Operations",
    enabled: true,
  },
  {
    id: "rule-security-sla",
    name: "Security breach notification compliance",
    description:
      "Flag any active contract with a mandatory security incident notice obligation (24h–72h SLA).",
    category: "security_notice",
    minValueUsd: 0,
    leadDays: 0,
    notifyRoles: ["infosec_lead", "privacy_lead"],
    assignedOwner: "InfoSec & Privacy",
    enabled: true,
  },
  {
    id: "rule-compliance-audit",
    name: "Annual compliance & SOC 2 reporting",
    description: "Alert Vendor Management 30 days before recurring compliance or audit deliverables.",
    category: "compliance",
    minValueUsd: 0,
    leadDays: 30,
    notifyRoles: ["vendor_mgmt"],
    assignedOwner: "Vendor Management",
    enabled: true,
  },
];

function addMonthsUtc(date, months) {
  if (!date || !months) return null;
  // The last day of a shorter target month, not a rollover into the next.
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0));
  end.setUTCDate(Math.min(date.getUTCDate(), end.getUTCDate()));
  return end;
}

function addDaysUtc(date, days) {
  return date ? new Date(date.getTime() + days * 86_400_000) : null;
}

function isoDate(date) {
  return date?.toISOString().slice(0, 10) ?? null;
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function cleanStr(value, max = 160) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function slugId(value, prefix = "rule") {
  const slug = cleanStr(value, 80)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug || `${prefix}-${Date.now().toString(36)}`;
}

function cloneRules(rules) {
  return structuredClone(rules);
}

function roleLabel(id) {
  return STANDING_NOTIFY_ROLES.find((role) => role.id === id)?.label || id;
}

function joinLabels(labels) {
  if (labels.length <= 1) return labels[0] || "the assigned owners";
  if (labels.length === 2) return `${labels[0]} and ${labels[1]}`;
  return `${labels.slice(0, -1).join(", ")}, and ${labels.at(-1)}`;
}

export function describeStandingRule(rule) {
  const roles = joinLabels((rule.notifyRoles || []).map(roleLabel));
  const lead = Number(rule.leadDays) || 0;
  const value =
    Number(rule.minValueUsd) > 0
      ? ` on contracts at or above $${Number(rule.minValueUsd).toLocaleString("en-US")}`
      : "";
  const target = CATEGORY_LABELS[rule.category] || "obligation";
  if (rule.category === "security_notice" && lead === 0) {
    return `Flag any active contract with a mandatory ${target} for ${roles}.`;
  }
  if (lead === 0) return `Alert ${roles} on the recorded ${target}${value}.`;
  return `Alert ${roles} ${lead} days before any ${target}${value}.`;
}

export function leadDaysForCategory(rules, category, fallback = 30) {
  const rule = (rules || DEFAULT_STANDING_RULES).find((item) => item.enabled && item.category === category);
  return rule ? rule.leadDays : fallback;
}

export function renewalOptOutWindow(rules) {
  if (!Array.isArray(rules)) return { enabled: true, leadDays: 30, rule: null };
  const rule = rules.find((item) => item.enabled && item.category === "renewal") || null;
  if (!rule) return { enabled: false, leadDays: 0, rule: null };
  return { enabled: true, leadDays: rule.leadDays, rule };
}

export function validateStandingRule(raw) {
  if (!raw || typeof raw !== "object") fail("Provide a standing alert rule.");
  const name = cleanStr(raw.name, 120);
  if (!name) fail("Standing rule name is required.");
  const category = cleanStr(raw.category, 40);
  if (!STANDING_RULE_CATEGORIES.includes(category)) fail("Choose a standing rule category.");
  const leadDays = Number(raw.leadDays);
  if (!Number.isInteger(leadDays) || leadDays < 0 || leadDays > 365) {
    fail("Lead days must be a whole number from 0 to 365.");
  }
  const minValueUsd = raw.minValueUsd == null || raw.minValueUsd === "" ? 0 : Number(raw.minValueUsd);
  if (!Number.isFinite(minValueUsd) || minValueUsd < 0) fail("Minimum contract value must be zero or more.");
  const notifyRoles = [...new Set((Array.isArray(raw.notifyRoles) ? raw.notifyRoles : []).map((role) => cleanStr(role, 40)))];
  if (!notifyRoles.length) fail("Choose at least one notify role.");
  if (notifyRoles.some((role) => !NOTIFY_ROLE_IDS.has(role))) fail("Choose notify roles from the workspace list.");
  const assignedOwner = cleanStr(raw.assignedOwner, 80) || roleLabel(notifyRoles[0]);
  const enabled = raw.enabled !== false;
  const draft = {
    id: slugId(raw.id || name),
    name,
    category,
    minValueUsd: Math.round(minValueUsd * 100) / 100,
    leadDays,
    notifyRoles,
    assignedOwner,
    enabled,
  };
  const description = cleanStr(raw.description, 400) || describeStandingRule(draft);
  return { ...draft, description };
}

export function readStandingRules(saved) {
  if (saved == null) return cloneRules(DEFAULT_STANDING_RULES);
  if (!Array.isArray(saved)) fail("Standing rules must be a list.");
  return saved.map((rule) => validateStandingRule(rule));
}

export function parseStandingRuleEnglish(text, existing = {}) {
  const raw = cleanStr(text, 400);
  if (!raw) fail("Write the standing rule in plain English.");
  const lower = raw.toLowerCase();
  let category = existing.category || null;
  if (/\b(security incident|data breach|breach notification|incident notice)\b/.test(lower)) {
    category = "security_notice";
  } else if (/\b(sla credits?|service[- ]level credits?|service credits?)\b/.test(lower)) {
    category = "sla_credit";
  } else if (/\b(insurance certificates?|certificates? of insurance|coi)\b/.test(lower)) {
    category = "insurance";
  } else if (/\b(quarterly business reviews?|qbrs?|business reviews?)\b/.test(lower)) {
    category = "business_review";
  } else if (/\b(surviv(?:e|ing|al)|surviving confidentiality|surviving indemnity)\b/.test(lower)) {
    category = "survival";
  } else if (/\b(soc\s*2|iso\s*27001|compliance|audit)\b/.test(lower)) {
    category = "compliance";
  } else if (/\b(payment|invoice)\b/.test(lower)) category = "payment";
  else if (/\b(terminat|data return|destroy|exit obligation)\b/.test(lower)) category = "termination_exit";
  else if (/\b(auto-?renew|opt-?out|non-renewal|renewal)\b/.test(lower)) category = "renewal";
  if (!STANDING_RULE_CATEGORIES.includes(category)) {
    fail(
      "Name the obligation this rule watches, such as auto-renewal opt-out, SLA credit, insurance certificate, business review, or surviving duty.",
    );
  }
  const daysMatch = lower.match(/\b(\d{1,3})\s*days?\b/);
  const leadDays = daysMatch ? Number(daysMatch[1]) : category === "security_notice" ? 0 : Number(existing.leadDays) || 30;
  const money =
    raw.match(/\$\s*([\d,]+(?:\.\d{1,2})?)/) ||
    lower.match(/(?:>=|at or above|at least|minimum(?: value)?(?: of)?)\s*\$?\s*([\d,]+(?:\.\d{1,2})?)/);
  const minValueUsd = money ? Number(money[1].replace(/,/g, "")) : Number(existing.minValueUsd) || 0;
  const notifyRoles = [];
  if (/\blegal\b/.test(lower)) notifyRoles.push("legal_owner");
  if (/\b(bu owner|business[- ]unit owner|business unit)\b/.test(lower)) notifyRoles.push("bu_owner");
  if (/\bvendor owner\b/.test(lower)) notifyRoles.push("vendor_owner");
  if (/\bvendor management\b/.test(lower)) notifyRoles.push("vendor_mgmt");
  if (/\binfosec\b/.test(lower)) notifyRoles.push("infosec_lead");
  if (/\bprivacy\b/.test(lower)) notifyRoles.push("privacy_lead");
  if (/\bobligation owner\b/.test(lower)) notifyRoles.push("obligation_owner");
  if (!notifyRoles.length) {
    if (existing.notifyRoles?.length) notifyRoles.push(...existing.notifyRoles);
    else if (category === "renewal") notifyRoles.push("legal_owner", "vendor_owner");
    else if (category === "security_notice") notifyRoles.push("infosec_lead", "privacy_lead");
    else if (category === "compliance" || category === "insurance") notifyRoles.push("vendor_mgmt");
    else if (category === "sla_credit" || category === "business_review") notifyRoles.push("bu_owner", "legal_owner");
    else notifyRoles.push("legal_owner");
  }
  const name = cleanStr(existing.name, 120) || raw.replace(/\.$/, "").slice(0, 80);
  return validateStandingRule({
    ...existing,
    name,
    description: raw,
    category,
    leadDays,
    minValueUsd,
    notifyRoles,
    enabled: existing.enabled !== false,
  });
}

export function applyStandingLeadDays(obligations = [], rules = DEFAULT_STANDING_RULES) {
  return obligations.map((item) => {
    if (!item?.dueDate || ["security_notice", "termination_exit"].includes(item.category)) return item;
    const fallback = item.category === "payment" ? 7 : 30;
    const lead = leadDaysForCategory(rules, item.category, fallback);
    const due = calendarDate(item.dueDate);
    return { ...item, alertAt: addDaysUtc(due, -lead)?.toISOString() ?? item.alertAt ?? null };
  });
}

function reminderLeadDays(options, category, fallback) {
  if (Number.isInteger(options.leadDays) && options.leadDays >= 0) return options.leadDays;
  if (options.standingRules) return leadDaysForCategory(options.standingRules, category, fallback);
  return fallback;
}

function findCitation(doc, re) {
  for (const clause of doc?.clauses || []) {
    if (!clause?.text || clause.pendingInsert || (clause.kind && clause.kind !== "p")) continue;
    const m = clause.text.match(re);
    if (m && typeof m.index === "number") {
      const start = m.index;
      const end = Math.min(clause.text.length, start + m[0].length);
      return { clauseId: clause.id, start, end, quote: clause.text.slice(start, end) };
    }
  }
  return null;
}

function clauseText(doc, citation) {
  return doc?.clauses?.find((clause) => clause.id === citation?.clauseId)?.text || citation?.quote || "";
}

function uniqueNumber(values) {
  const known = [...new Set(values.filter((value) => Number.isFinite(value)))];
  return known.length === 1 ? known[0] : null;
}

function statedCadence(text) {
  const lower = String(text || "").toLowerCase();
  const hits = [];
  if (/\bquarterly\b|\beach quarter\b|\bevery quarter\b/.test(lower)) hits.push("quarterly");
  if (/\bmonthly\b|\beach month\b|\bevery month\b|\bany month\b/.test(lower)) hits.push("monthly");
  if (/\bannual(?:ly)?\b|\beach year\b|\bevery year\b|\bannually thereafter\b/.test(lower)) hits.push("annual");
  return hits.length === 1 ? hits[0] : null;
}

function recordedCalendarDate(text) {
  const months = "january february march april may june july august september october november december";
  const match = String(text || "").match(
    new RegExp(`\\b(?:20\\d\\d-\\d\\d-\\d\\d|(?:${months.split(" ").join("|")})\\s+\\d{1,2},?\\s+20\\d\\d)\\b`, "i"),
  );
  return match ? calendarDate(match[0]) : null;
}

function scheduledFromEvidence(doc, citation, rows, effectiveDate) {
  const text = clauseText(doc, citation);
  const stated = recordedCalendarDate(text);
  if (stated) return stated;
  const row = rows.find((item) => item.citation.clauseId === citation.clauseId && item.body.includes(citation.quote));
  const lag = row?.amounts.find(
    (q) => q.valid && q.unit === "month" && /^after (?:the )?effective date\b/i.test(q.right),
  );
  return addMonthsUtc(effectiveDate, lag?.value);
}

function creditPercents(text) {
  return [...String(text || "").matchAll(/\b(\d+(?:\.\d+)?)\s*%/g)].map((match) => Number(match[1]));
}

function findSurvivalCitation(doc, topic) {
  for (const clause of doc?.clauses || []) {
    if (!clause?.text || clause.pendingInsert || (clause.kind && clause.kind !== "p")) continue;
    if (!topic.test(clause.text) || !/\bsurviv/i.test(clause.text)) continue;
    const sentences = [...clause.text.matchAll(/(?:[^.!?\n]|\.(?=\d))+[.!?]?/g)];
    const survival = sentences.find((part) => /\bsurviv/i.test(part[0]) && (topic.test(part[0]) || /\b(?:these|those|such) obligations\b/i.test(part[0])));
    const topicHit = sentences.find((part) => topic.test(part[0]));
    const chosen = survival || topicHit;
    if (!chosen) {
      return { clauseId: clause.id, start: 0, end: clause.text.length, quote: clause.text };
    }
    const start = chosen.index;
    const quote = chosen[0].trim();
    const trim = chosen[0].indexOf(quote);
    return { clauseId: clause.id, start: start + trim, end: start + trim + quote.length, quote };
  }
  return null;
}

function survivalMonthsFrom(text, rows, citation) {
  const amounts = rows
    .filter((item) => item.citation.clauseId === citation.clauseId && /\bsurviv/i.test(item.body))
    .flatMap((row) => (row.amounts || []).filter((q) => q.valid && (q.unit === "year" || q.unit === "month")));
  if (amounts.length === 1) {
    const [amount] = amounts;
    return { survivalMonths: amount.unit === "year" ? amount.value * 12 : amount.value, conflict: false };
  }
  if (amounts.length > 1) return { survivalMonths: null, conflict: true };
  const written = String(text || "").match(
    /\b(?:survive(?:s|d)?|survival)\b[^.\n]{0,80}\b(?:for(?: a period of)?\s+)?((?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)(?:\s*\(\s*\d+\s*\))?)\s+(years?|months?)\b/i,
  );
  if (!written) return { survivalMonths: null, conflict: false };
  const words = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
  const raw = written[1].toLowerCase().replace(/\s*\(\s*\d+\s*\)/, "");
  const value = words[raw] ?? Number(raw);
  if (!Number.isFinite(value) || value <= 0) return { survivalMonths: null, conflict: false };
  return { survivalMonths: written[2].toLowerCase().startsWith("year") ? value * 12 : value, conflict: false };
}

function datePayment(item, date) {
  const start = calendarDate(date);
  const due = item.paymentDays && start ? addDaysUtc(start, item.paymentDays) : null;
  return {
    ...item,
    paymentStartDate: isoDate(start),
    dueDate: isoDate(due),
    alertAt: due ? addDaysUtc(start, Math.max(0, item.paymentDays - 7)).toISOString() : null,
  };
}

export function extractObligations(doc, { now = new Date(), standingRules, leadDays } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const metrics = extractDealMetrics(doc);
  const rows = termStatements(doc);
  const { effectiveDate, termMonths } = contractDates(rows, doc.dealVariables);
  const renewalDate = addMonthsUtc(effectiveDate, termMonths);
  const items = [];
  const options = { standingRules, leadDays };
  const renewalLead = reminderLeadDays(options, "renewal", 30);
  const complianceLead = reminderLeadDays(options, "compliance", 30);

  // The reminder lead is a workspace policy. The notice period, agreement
  // start and term must be evidenced, never supplied by that policy or "now".
  const { autoRenew, citation, noticeDays, noticeCitation } = renewalTerms(rows);
  if (autoRenew !== false && (citation || noticeCitation)) {
    const deadline = autoRenew && noticeDays ? addDaysUtc(renewalDate, -noticeDays) : null;
    const missing = [
      !autoRenew && "renewal terms",
      !effectiveDate && "effective date",
      !termMonths && "term length",
      !noticeDays && "notice period",
    ].filter(Boolean);
    items.push({
      id: `obl-${doc.id}-renewal`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "renewal",
      autoRenew,
      needsReview: !deadline,
      summary: deadline
        ? `Auto-renews on ${isoDate(renewalDate)}. Opt-out notice deadline: ${isoDate(deadline)} (${noticeDays} calendar days before renewal).`
        : `Review the ${missing.join(", ")} before scheduling a renewal deadline.`,
      effectiveDate: isoDate(effectiveDate),
      renewalDate: autoRenew ? isoDate(renewalDate) : null,
      dueDate: isoDate(deadline),
      alertAt: addDaysUtc(deadline, -renewalLead)?.toISOString() ?? null,
      noticeDays,
      contractValueUsd: metrics.contractValueUsd,
      owner: doc.owner || doc.lifecycle?.owner || "Legal Operations",
      status: "open",
      citation: noticeCitation || citation,
      createdAt: nowDate.toISOString(),
    });
  }

  const payment = invoiceTerms(rows);
  if (payment) {
    const { days, trigger, citation } = payment;
    const start =
      trigger === "invoice receipt" ? doc.dealVariables?.invoiceReceivedDate : doc.dealVariables?.invoiceDate;
    items.push(
      datePayment(
        {
          id: `obl-${doc.id}-payment`,
          docId: doc.id,
          title: doc.title || doc.matter || doc.id,
          category: "payment",
          autoRenew: false,
          summary: days
            ? `Payment within ${days} calendar days of ${trigger}.`
            : "Review the payment period and trigger before scheduling.",
          paymentDays: days,
          paymentTrigger: trigger,
          needsReview: !days,
          contractValueUsd: metrics.contractValueUsd,
          owner: "Accounts Payable",
          status: "open",
          citation,
          createdAt: nowDate.toISOString(),
        },
        start,
      ),
    );
  }

  // 3. Security incident / breach notice SLA
  const breachCit =
    findCitation(
      doc,
      /(?:security\s+incident|data\s+breach|unauthorized\s+access)[^.\n]{0,120}\b(\d{1,3})\s*(?:hours?|days?)\b/i,
    ) ||
    findCitation(
      doc,
      /\b(\d{1,3})\s*(?:hours?|days?)\b[^.\n]{0,100}(?:security\s+incident|data\s+breach|breach\s+notification)/i,
    );
  if (breachCit) {
    items.push({
      id: `obl-${doc.id}-security`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "security_notice",
      autoRenew: false,
      summary: `Mandatory incident notification SLA: "${breachCit.quote.trim()}"`,
      dueDate: null,
      alertAt: null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "InfoSec & Privacy",
      status: "open",
      citation: breachCit,
      createdAt: nowDate.toISOString(),
    });
  }

  // 4. Compliance / SOC 2 / Audit obligation
  const auditCit = findCitation(
    doc,
    /\b(?:SOC\s*2|ISO\s*27001|annual\s+audit|audit\s+rights?)\b[^.\n]{0,100}/i,
  );
  if (auditCit) {
    const annualCheck = scheduledFromEvidence(doc, auditCit, rows, effectiveDate);
    const cadence = statedCadence(clauseText(doc, auditCit));
    items.push({
      id: `obl-${doc.id}-compliance`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "compliance",
      autoRenew: false,
      cadence,
      summary: `Ongoing compliance/audit obligation: "${auditCit.quote.trim()}"`,
      dueDate: isoDate(annualCheck),
      alertAt: addDaysUtc(annualCheck, -complianceLead)?.toISOString() ?? null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Vendor Management",
      status: "open",
      citation: auditCit,
      createdAt: nowDate.toISOString(),
    });
  }

  // 5. Data return / deletion upon termination
  const delCit = findCitation(
    doc,
    /(?:return\s+or\s+destroy|delete\s+all\s+(?:client|customer)\s+data|certify\s+destruction)[^.\n]{0,100}/i,
  );
  if (delCit) {
    items.push({
      id: `obl-${doc.id}-termination-data`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "termination_exit",
      autoRenew: false,
      summary: `Exit obligation on termination: "${delCit.quote.trim()}"`,
      dueDate: null,
      alertAt: null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Legal Operations",
      status: "open",
      citation: delCit,
      createdAt: nowDate.toISOString(),
    });
  }

  const slaCit = findCitation(
    doc,
    /\b(?:SLA\s+credits?|service[- ]level\s+credits?|service\s+credits?)\b[^.\n]{0,140}/i,
  );
  if (slaCit) {
    const text = clauseText(doc, slaCit);
    const percents = creditPercents(slaCit.quote);
    const creditPercent = uniqueNumber(percents);
    const cadence = statedCadence(text);
    const due = scheduledFromEvidence(doc, slaCit, rows, effectiveDate);
    const slaLead = reminderLeadDays(options, "sla_credit", 30);
    items.push({
      id: `obl-${doc.id}-sla-credit`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "sla_credit",
      autoRenew: false,
      cadence,
      creditPercent,
      needsReview: creditPercent == null,
      summary: creditPercent
        ? `SLA credit of ${creditPercent}%${cadence ? ` · ${cadence} cadence` : ""}: "${slaCit.quote.trim()}"`
        : `Review the recorded SLA credit amount: "${slaCit.quote.trim()}"`,
      dueDate: isoDate(due),
      alertAt: addDaysUtc(due, -slaLead)?.toISOString() ?? null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Vendor Management",
      status: "open",
      citation: slaCit,
      createdAt: nowDate.toISOString(),
    });
  }

  const insuranceCit = findCitation(
    doc,
    /\b(?:certificates?\s+of\s+insurance|insurance\s+certificates?)\b[^.\n]{0,140}/i,
  );
  if (insuranceCit) {
    const text = clauseText(doc, insuranceCit);
    const cadence = statedCadence(text);
    const due = scheduledFromEvidence(doc, insuranceCit, rows, effectiveDate);
    const insuranceLead = reminderLeadDays(options, "insurance", 30);
    items.push({
      id: `obl-${doc.id}-insurance`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "insurance",
      autoRenew: false,
      cadence,
      needsReview: !due,
      summary: due
        ? `Insurance certificate renewal${cadence ? ` · ${cadence} cadence` : ""}: "${insuranceCit.quote.trim()}"`
        : `Review the insurance certificate renewal date before scheduling: "${insuranceCit.quote.trim()}"`,
      dueDate: isoDate(due),
      alertAt: addDaysUtc(due, -insuranceLead)?.toISOString() ?? null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Vendor Management",
      status: "open",
      citation: insuranceCit,
      createdAt: nowDate.toISOString(),
    });
  }

  const reviewCit = findCitation(
    doc,
    /\b(?:quarterly\s+business\s+reviews?|QBRs?)\b[^.\n]{0,140}/i,
  );
  if (reviewCit) {
    const text = clauseText(doc, reviewCit);
    const cadence = statedCadence(text) || (/\bquarterly\b|\bQBRs?\b/i.test(text) ? "quarterly" : null);
    const due = scheduledFromEvidence(doc, reviewCit, rows, effectiveDate);
    const reviewLead = reminderLeadDays(options, "business_review", 30);
    items.push({
      id: `obl-${doc.id}-business-review`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "business_review",
      autoRenew: false,
      cadence,
      needsReview: !due,
      summary: due
        ? `Quarterly business review${cadence ? ` · ${cadence} cadence` : ""}: "${reviewCit.quote.trim()}"`
        : `Review the quarterly business review date before scheduling: "${reviewCit.quote.trim()}"`,
      dueDate: isoDate(due),
      alertAt: addDaysUtc(due, -reviewLead)?.toISOString() ?? null,
      contractValueUsd: metrics.contractValueUsd,
      owner: doc.owner || doc.lifecycle?.owner || "Legal Operations",
      status: "open",
      citation: reviewCit,
      createdAt: nowDate.toISOString(),
    });
  }

  const confidentialityCit = findSurvivalCitation(doc, /\bconfidential(?:ity)?\b/i);
  if (confidentialityCit) {
    const text = clauseText(doc, confidentialityCit);
    const { survivalMonths, conflict } = survivalMonthsFrom(text, rows, confidentialityCit);
    items.push({
      id: `obl-${doc.id}-survival-confidentiality`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "survival",
      autoRenew: false,
      survivalKind: "confidentiality",
      survivalMonths,
      needsReview: conflict || survivalMonths == null,
      summary: survivalMonths
        ? `Surviving confidentiality for ${survivalMonths} months after termination: "${confidentialityCit.quote.trim()}"`
        : `Review the surviving confidentiality period: "${confidentialityCit.quote.trim()}"`,
      dueDate: null,
      alertAt: null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Legal Operations",
      status: "open",
      citation: confidentialityCit,
      createdAt: nowDate.toISOString(),
    });
  }

  const indemnityCit = findSurvivalCitation(doc, /\bindemn/i);
  if (indemnityCit) {
    const text = clauseText(doc, indemnityCit);
    const { survivalMonths, conflict } = survivalMonthsFrom(text, rows, indemnityCit);
    items.push({
      id: `obl-${doc.id}-survival-indemnity`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "survival",
      autoRenew: false,
      survivalKind: "indemnity",
      survivalMonths,
      needsReview: conflict || survivalMonths == null,
      summary: survivalMonths
        ? `Surviving indemnity for ${survivalMonths} months after termination: "${indemnityCit.quote.trim()}"`
        : `Review the surviving indemnity period: "${indemnityCit.quote.trim()}"`,
      dueDate: null,
      alertAt: null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Legal Operations",
      status: "open",
      citation: indemnityCit,
      createdAt: nowDate.toISOString(),
    });
  }

  // In a protected workspace new duties go to the matter's account. Demo
  // departments and imported labels never confer responsibility on a user.
  if (Object.hasOwn(doc, "ownerUsername")) {
    for (const item of items) {
      item.ownerUsername = doc.ownerUsername;
      item.owner = doc.ownerUsername ? doc.owner : null;
    }
  }
  return items;
}

// Refresh source-derived terms without erasing the team's decisions or
// scheduling a reminder for something they already completed or waived.
export function reconcileObligations(doc, existing, options) {
  const current = new Map(existing.filter((o) => o.docId === doc.id).map((o) => [o.id, o]));
  const extracted = extractObligations(doc, options).map((next) => {
    const old = current.get(next.id);
    if (!old) return next;
    current.delete(next.id);
    if (["completed", "waived"].includes(old.status)) return old;
    const merged = { ...next, status: old.status, owner: old.owner ?? next.owner, createdAt: old.createdAt };
    if ("ownerUsername" in old || "ownerUsername" in next) {
      merged.ownerUsername = old.ownerUsername ?? null;
      merged.owner = merged.ownerUsername ? old.owner : null;
    }
    for (const key of ["note", "updatedAt", "updatedBy"]) {
      if (Object.hasOwn(old, key)) merged[key] = old[key];
    }
    return old.paymentStartDate && old.paymentTrigger === next.paymentTrigger
      ? datePayment(merged, old.paymentStartDate)
      : merged;
  });
  const retained = [...current.values()].filter((o) => ["completed", "waived"].includes(o.status));
  return {
    extracted,
    obligations: [...existing.filter((o) => o.docId !== doc.id), ...retained, ...extracted],
  };
}

// Older extracted rows encoded “unknown” as zero. Only positive amounts
// can currently be recorded or established by the deal parser.
function knownValue({ contractValueUsd: value }) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function evaluateStandingAlerts(
  obligations = [],
  rules = DEFAULT_STANDING_RULES,
  { now = new Date() } = {},
) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const alerts = [];

  for (const obl of obligations) {
    if (obl.status === "completed" || obl.status === "waived") continue;
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (rule.category !== obl.category) continue;
      const amount = knownValue(obl);
      if ((amount ?? 0) < (rule.minValueUsd || 0)) continue;

      const dueMs = Date.parse(`${obl.dueDate}T00:00:00Z`);
      const daysUntilDue = Number.isFinite(dueMs) ? Math.ceil((dueMs - nowMs) / 86_400_000) : null;
      const inWindow = rule.leadDays === 0 || (daysUntilDue !== null && daysUntilDue <= rule.leadDays);

      if (inWindow) {
        alerts.push({
          id: `alt-${rule.id}-${obl.id}`,
          ruleId: rule.id,
          ruleName: rule.name,
          obligationId: obl.id,
          docId: obl.docId,
          title: obl.title,
          category: obl.category,
          dueDate: obl.dueDate,
          daysUntilDue,
          contractValueUsd: amount,
          notifyRoles: rule.notifyRoles || [],
          assignedOwner: rule.assignedOwner || null,
          urgency: daysUntilDue !== null && daysUntilDue <= 7 ? "critical" : "warning",
          message:
            obl.category === "renewal"
              ? `In time to say no: ${obl.title} opt-out deadline is ${obl.dueDate} (${daysUntilDue}d remaining; ${amount === null ? "value unknown" : `$${amount.toLocaleString("en-US")}`}).`
              : `${rule.name}: ${obl.title} — ${obl.summary}`,
        });
      }
    }
  }

  alerts.sort((a, b) => (a.daysUntilDue ?? 9999) - (b.daysUntilDue ?? 9999));
  return alerts;
}

export async function scheduleRenewalWatch(workflowRuntime, doc, obligations = []) {
  if (!workflowRuntime?.startWorkflow || !workflowRuntime?.scheduleTimer) return null;
  const wfId = `renewal-watch-${doc.id}`;
  await workflowRuntime.startWorkflow("renewal_obligation_watch", {
    workflowId: wfId,
    input: {
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      obligationCount: obligations.length,
    },
  });
  const pending = obligations.filter(
    (o) => o.alertAt && o.docId === doc.id && ["open", "in_progress"].includes(o.status),
  );
  // Re-extraction or a completion may have removed or moved a deadline.
  // Keep an unchanged timer (including its fired state) across replays.
  if (workflowRuntime.cancelTimer) {
    const wanted = new Map(pending.map((o) => [`tmr-${o.id}`, o.alertAt]));
    for (const timer of workflowRuntime.getWorkflow(wfId).timers) {
      if (wanted.get(timer.timerId) !== timer.fireAt) await workflowRuntime.cancelTimer(wfId, timer.timerId);
    }
  }
  const scheduledTimers = [];
  for (const obl of pending) {
    const timerId = await workflowRuntime.scheduleTimer(wfId, {
      timerId: `tmr-${obl.id}`,
      fireAt: obl.alertAt,
      reason: `${obl.category}: ${obl.summary}`,
    });
    scheduledTimers.push({ timerId, obligationId: obl.id, fireAt: obl.alertAt });
  }
  return { workflowId: wfId, scheduledTimers };
}

export function buildMonthlyCommitments(obligations = []) {
  const buckets = new Map();
  for (const obl of obligations) {
    if (!["open", "in_progress"].includes(obl.status) || obl.category !== "renewal") continue;
    const ym = String(obl.renewalDate || obl.dueDate || "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) continue;
    const entry = buckets.get(ym) || {
      month: ym,
      knownValueUsd: 0,
      unknownValueCount: 0,
      renewalCount: 0,
      autoRenewalCount: 0,
      obligationCount: 0,
      matters: [],
    };
    entry.obligationCount += 1;
    entry.renewalCount += 1;
    if (obl.autoRenew) entry.autoRenewalCount += 1;
    const amount = knownValue(obl);
    if (amount === null) entry.unknownValueCount += 1;
    else entry.knownValueUsd = Math.round((entry.knownValueUsd + amount) * 100) / 100;
    entry.totalCommitmentUsd = entry.unknownValueCount ? null : entry.knownValueUsd;
    if (!entry.matters.includes(obl.docId)) entry.matters.push(obl.docId);
    buckets.set(ym, entry);
  }
  return [...buckets.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export function updateObligationStatus(
  obligations,
  obligationId,
  { status, owner, note, paymentStartDate, dueDate, actor = "Reviewer" },
) {
  if (status && !OBLIGATION_STATUSES.includes(status)) {
    throw Object.assign(new Error(`Invalid obligation status: ${status}`), { status: 400 });
  }
  let found = false;
  const now = new Date().toISOString();
  const next = (obligations || []).map((obl) => {
    if (obl.id !== obligationId) return obl;
    found = true;
    if (
      paymentStartDate !== undefined &&
      (obl.category !== "payment" || !obl.paymentDays || !calendarDate(paymentStartDate))
    ) {
      throw Object.assign(new Error("Choose a valid invoice date for a confirmed payment term."), {
        status: 400,
      });
    }
    if (dueDate !== undefined && !calendarDate(dueDate)) {
      throw Object.assign(new Error("Choose a valid obligation date."), { status: 400 });
    }
    const dated = dueDate === undefined
      ? obl
      : { ...obl, dueDate: isoDate(calendarDate(dueDate)), needsReview: false };
    return {
      ...(paymentStartDate === undefined ? dated : datePayment(dated, paymentStartDate)),
      ...(status ? { status } : {}),
      ...(owner !== undefined ? { owner: String(owner).slice(0, 80) } : {}),
      ...(note !== undefined ? { note: String(note).slice(0, 500) } : {}),
      updatedBy: actor,
      updatedAt: now,
    };
  });
  if (!found) throw Object.assign(new Error(`Obligation not found: ${obligationId}`), { status: 404 });
  return next;
}
