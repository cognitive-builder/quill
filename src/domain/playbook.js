import { claimedAdvice } from "./brief.js";
import { adoptDefinedTerms, translateFindingTerms } from "./consistency.js";
import { normalizeStyle, postureHint, postureLabel, walkAwayHit } from "./posture.js";
import { analyze, defaults, isReviewParagraph, ruleNames } from "./review.js";
import { scopedClauseIds } from "./rounds.js";
import { playbookGenerateSchema, playbookRunSchema, validateSchema } from "./model.js";
import { PLAYBOOK_GENERATE_VERSION, PLAYBOOK_RUN_VERSION, playbookGenerateSystem, playbookRunSystem } from "./prompts.js";
import { applyGoverningLawPolicy } from "./workspace-policy.js";

export { PLAYBOOK_GENERATE_VERSION, PLAYBOOK_RUN_VERSION };

const PRIORITIES = ["High", "Medium", "Low"];
const KINDS = ["msa", "nda", "dpa", "custom"];
const MSA_IDS = new Set(Object.keys(ruleNames));
export const LADDER_RUNGS = ["standard", "fallback_1", "fallback_2", "walk_away"];
export const RUNG_POSITION = {
  standard: "Preferred",
  fallback_1: "Fallback",
  fallback_2: "Fallback 2",
  walk_away: "Walk-away",
};
export const APPROVER_ROLE_LABELS = {
  reviewer: "Reviewer",
  legal_manager: "Legal manager",
  general_counsel: "General counsel",
  finance_sox: "Finance / SOX",
  privacy_dpo: "Privacy / DPO",
};
const PASSED_OUTCOMES = new Set(["Passed", "Fallback acceptable"]);
const CLOSED_LIFECYCLE = new Set(["active", "cancelled", "terminated", "expired"]);

const text = (value, max) => typeof value === "string" && value.length <= max;

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function slug(value, fallback) {
  const id = String(value || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9:_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);
  return id || fallback;
}

export function findingId(ruleId, clauseId) {
  return `${ruleId}::${clauseId || "missing"}`;
}

function commentsOf(raw = {}) {
  return {
    internal: text(raw.internal, 2000) ? raw.internal : "",
    counterparty: text(raw.counterparty, 2000) ? raw.counterparty : "",
  };
}

export function normalizeLadder(rawLadder, { name, preferred, fallback, unacceptable, escalation } = {}) {
  const src = rawLadder && typeof rawLadder === "object" ? rawLadder : {};
  const rung = (key, defaultsObj) => {
    const item = src[key] && typeof src[key] === "object" ? src[key] : {};
    const extraApprover = normalizeExtraApprover(item.extraApprover);
    return {
      label: text(item.label, 80) && item.label.trim() ? item.label.trim() : defaultsObj.label,
      guidance: text(item.guidance, 2000) && item.guidance.trim() ? item.guidance.trim() : defaultsObj.guidance,
      modelWording:
        text(item.modelWording, 4000) && item.modelWording.trim()
          ? item.modelWording.trim()
          : defaultsObj.modelWording || "",
      approverRole:
        text(item.approverRole, 60) && item.approverRole.trim()
          ? item.approverRole.trim()
          : defaultsObj.approverRole,
      ...(text(item.approverName, 80) && item.approverName.trim() ? { approverName: item.approverName.trim() } : {}),
      ...(extraApprover ? { extraApprover } : {}),
      ...(key === "fallback_1" && {
        autoAcceptIfCounterpartyMatches: Boolean(item.autoAcceptIfCounterpartyMatches),
      }),
      ...(key === "walk_away" && {
        requiresExecutiveException: item.requiresExecutiveException !== false,
      }),
    };
  };
  return {
    standard: rung("standard", {
      label: "Standard",
      guidance: preferred || `Preferred position for ${name || "clause"}.`,
      modelWording: preferred || "",
      approverRole: "reviewer",
    }),
    fallback_1: rung("fallback_1", {
      label: "Fallback 1",
      guidance: fallback || `Acceptable first fallback for ${name || "clause"}.`,
      modelWording: fallback || "",
      approverRole: "legal_manager",
    }),
    fallback_2: rung("fallback_2", {
      label: "Fallback 2",
      guidance: escalation || `Secondary fallback requiring senior legal approval for ${name || "clause"}.`,
      modelWording: "",
      approverRole: "general_counsel",
    }),
    walk_away: rung("walk_away", {
      label: "Walk-away",
      guidance:
        Array.isArray(unacceptable) && unacceptable.length
          ? `Unacceptable terms: ${unacceptable.join("; ")}`
          : `Do not accept terms violating ${name || "clause"} guardrails without executive exception.`,
      modelWording: "",
      approverRole: "general_counsel",
    }),
  };
}

function normalizeConditionalApprovers(list) {
  if (!Array.isArray(list)) return [];
  return list
    .filter((item) => item && typeof item === "object" && text(item.when, 300) && text(item.approverRole, 60))
    .slice(0, 10)
    .map((item) => ({
      when: item.when.trim(),
      approverRole: item.approverRole.trim(),
      reason: text(item.reason, 300) ? item.reason.trim() : `Conditional approval (${item.approverRole.trim()})`,
    }));
}

function normalizeExtraApprover(raw) {
  if (!raw || typeof raw !== "object") return undefined;
  if (!text(raw.when, 300) || !raw.when.trim() || !text(raw.approverRole, 60) || !raw.approverRole.trim()) return undefined;
  return {
    when: raw.when.trim(),
    approverRole: raw.approverRole.trim(),
    reason: text(raw.reason, 300) && raw.reason.trim() ? raw.reason.trim() : `Extra approver (${raw.approverRole.trim()})`,
  };
}

export function approverLabel(role, name) {
  if (typeof name === "string" && name.trim()) return name.trim();
  if (typeof role === "string" && role.trim()) return APPROVER_ROLE_LABELS[role.trim()] || role.trim();
  return "Reviewer";
}

export function selectedRung(change) {
  if (LADDER_RUNGS.includes(change?.rung)) return change.rung;
  if (change?.escalated || change?.position === "Walk-away") return "walk_away";
  if (change?.position === "Fallback 2") return "fallback_2";
  if (change?.position === "Fallback") return "fallback_1";
  if (change?.position === "Preferred") return "standard";
  return null;
}

export function positionForRung(rung) {
  return RUNG_POSITION[rung] || "Custom";
}

export function rungLabel(rung, ladder) {
  const recorded = ladder?.[rung]?.label;
  if (typeof recorded === "string" && recorded.trim()) return recorded.trim();
  if (rung === "standard") return "Standard";
  if (rung === "fallback_1") return "Fallback 1";
  if (rung === "fallback_2") return "Fallback 2";
  if (rung === "walk_away") return "Walk-away";
  return "Playbook rung";
}

export function normalizeRule(raw, index = 0) {
  if (!raw || typeof raw !== "object") fail("Each playbook rule needs a name and instruction.");
  const name = String(raw.name || "").trim();
  const instruction = String(raw.instruction || "").trim();
  if (!name || name.length > 120) fail("Give each rule a name of 120 characters or less.");
  if (!instruction || instruction.length > 2000) fail("Give each rule an instruction of 2,000 characters or less.");
  const preferred = raw.preferred == null ? "" : String(raw.preferred);
  const fallback = raw.fallback == null ? "" : String(raw.fallback);
  const escalation = raw.escalation == null ? "" : String(raw.escalation);
  if (!text(preferred, 2000) || !text(fallback, 2000) || !text(escalation, 1000))
    fail("Preferred, fallback, and escalation text is too long.");
  const unacceptable = (Array.isArray(raw.unacceptable) ? raw.unacceptable : String(raw.unacceptable || "").split(/\n+/))
    .map((item) => String(item || "").trim())
    .filter(Boolean);
  if (unacceptable.length > 8 || unacceptable.some((item) => item.length > 500))
    fail("Use up to 8 unacceptable examples of 500 characters or less.");
  const priority = PRIORITIES.includes(raw.priority) ? raw.priority : "Medium";
  const id = slug(raw.id, `pb:rule-${index + 1}`);
  const finalEscalation = escalation || `Ask counsel to review deviations from the ${name.toLowerCase()} rule.`;
  return {
    id,
    name,
    instruction,
    preferred,
    fallback,
    unacceptable,
    priority,
    escalation: finalEscalation,
    ladder: normalizeLadder(raw.ladder, {
      name,
      preferred,
      fallback,
      unacceptable,
      escalation: finalEscalation,
    }),
    conditionalApprovers: normalizeConditionalApprovers(raw.conditionalApprovers),
    comments: commentsOf(raw.comments),
    enabled: raw.enabled !== false,
  };
}

export function validatePlaybook(raw, { requireRules = true } = {}) {
  if (!raw || typeof raw !== "object") fail("Provide a playbook with ordered rules.");
  const name = String(raw.name || "").trim();
  if (!name || name.length > 100) fail("Provide a playbook name of 100 characters or less.");
  const kind = KINDS.includes(raw.kind) ? raw.kind : "custom";
  const rules = Array.isArray(raw.rules) ? raw.rules.map((rule, index) => normalizeRule(rule, index)) : [];
  if (requireRules && (!rules.length || rules.length > 40)) fail("Use 1–40 playbook rules.");
  const ids = new Set();
  for (const rule of rules) {
    if (ids.has(rule.id)) fail("Each playbook rule needs a unique id.");
    ids.add(rule.id);
  }
  const paper = raw.paper === "our_paper" ? "our_paper" : "third_party";
  const visibility = raw.visibility === "private" ? "private" : "shared";
  const sourceKind = ["word_playbook", "annotated_template", "gold_standard", "json", "authored"].includes(raw.sourceKind)
    ? raw.sourceKind
    : undefined;
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : undefined,
    name,
    kind,
    engine: kind === "msa" ? "regex" : "text",
    version: Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1,
    paper,
    visibility,
    ...(sourceKind ? { sourceKind } : {}),
    rules,
  };
}

function msaRule(id, instruction, extras = {}) {
  return normalizeRule({
    id,
    name: ruleNames[id],
    instruction,
    preferred: extras.preferred || "",
    fallback: extras.fallback || "",
    unacceptable: extras.unacceptable || [],
    priority: extras.priority || "Medium",
    escalation: extras.escalation || "",
    ladder: extras.ladder,
    conditionalApprovers: extras.conditionalApprovers || [],
    comments: extras.comments || {},
  });
}

export function starterMsa() {
  return validatePlaybook({
    id: "starter:msa",
    name: "MSA starter",
    kind: "msa",
    version: 1,
    rules: [
      msaRule("payment", "Check invoice payment timing against the selected party and stance.", {
        priority: "High",
        unacceptable: ["fifteen (15) days"],
        ladder: {
          standard: { label: "Standard", guidance: "Net 45 days on undisputed invoices.", approverRole: "reviewer" },
          fallback_1: {
            label: "Fallback 1",
            guidance: "Net 30 days on undisputed invoices.",
            approverRole: "reviewer",
            autoAcceptIfCounterpartyMatches: true,
          },
          fallback_2: { label: "Fallback 2", guidance: "Net 30 days with 1% late fee cap.", approverRole: "finance_sox" },
          walk_away: { label: "Walk-away", guidance: "Net 15 days or upfront non-refundable billing." },
        },
        conditionalApprovers: [
          { when: "dealVariables.contractValueUsd >= 500000", approverRole: "finance_sox", reason: "Payment deviation on >= $500k deal" },
        ],
      }),
      msaRule("renewal", "Check advance notice required to avoid automatic renewal.", {
        unacceptable: ["ninety (90) days"],
        ladder: {
          standard: { label: "Standard", guidance: "No automatic renewal; mutual written renewal only.", approverRole: "reviewer" },
          fallback_1: { label: "Fallback 1", guidance: "Annual renewal with 30 days advance notice.", approverRole: "reviewer" },
          fallback_2: { label: "Fallback 2", guidance: "Annual renewal with 60 days advance notice.", approverRole: "legal_manager" },
          walk_away: { label: "Walk-away", guidance: "90+ days non-renewal notice or multi-year lock-in." },
        },
      }),
      msaRule("confidentiality", "Check how long confidentiality duties survive termination.", {
        unacceptable: ["one (1) year"],
        ladder: {
          standard: { label: "Standard", guidance: "5 years post-termination; perpetual for trade secrets and Client Data.", approverRole: "reviewer" },
          fallback_1: { label: "Fallback 1", guidance: "3 years post-termination; perpetual for trade secrets.", approverRole: "reviewer" },
          fallback_2: { label: "Fallback 2", guidance: "2 years post-termination for non-sensitive commercial info.", approverRole: "legal_manager" },
          walk_away: { label: "Walk-away", guidance: "1 year survival or unrestricted disclosure." },
        },
        conditionalApprovers: [
          { when: "vendor.infoSec.dpaRequired == true", approverRole: "privacy_dpo", reason: "Regulated personal/assessment data confidentiality" },
        ],
      }),
      msaRule("ownership", "Check who owns deliverables created under the agreement.", {
        priority: "High",
        unacceptable: ["shall remain with Provider"],
        ladder: {
          standard: { label: "Standard", guidance: "Client owns all Deliverables upon payment; Provider retains Background IP.", approverRole: "reviewer" },
          fallback_1: { label: "Fallback 1", guidance: "Perpetual, royalty-free, irrevocable license to Deliverables.", approverRole: "legal_manager" },
          fallback_2: { label: "Fallback 2", guidance: "Enterprise-wide license excluding resale.", approverRole: "general_counsel" },
          walk_away: { label: "Walk-away", guidance: "Provider owns custom Deliverables without perpetual license." },
        },
      }),
      msaRule("liability", "Check the aggregate liability cap lookback.", {
        priority: "High",
        unacceptable: ["three (3) months"],
        ladder: {
          standard: { label: "Standard", guidance: "24 months fees with 2x data-breach super-cap.", approverRole: "reviewer" },
          fallback_1: { label: "Fallback 1", guidance: "12 months fees with 2x data-breach super-cap.", approverRole: "legal_manager" },
          fallback_2: { label: "Fallback 2", guidance: "12 months flat cap for low-criticality vendors only.", approverRole: "general_counsel" },
          walk_away: { label: "Walk-away", guidance: "Cap below 6 months fees or waiver of gross negligence." },
        },
        conditionalApprovers: [
          { when: "dealVariables.contractValueUsd >= 1000000", approverRole: "finance_sox", reason: "Liability cap on >= $1M contract (SOX control)" },
          { when: "vendor.infoSec.dpaRequired == true", approverRole: "privacy_dpo", reason: "Data-breach super-cap check for regulated data" },
        ],
      }),
      msaRule("indemnity", "Check whether indemnity is mutual or one-sided.", {
        unacceptable: ["Client shall defend and indemnify Provider"],
        ladder: {
          standard: { label: "Standard", guidance: "Mutual third-party IP, bodily injury, and data-breach indemnity.", approverRole: "reviewer" },
          fallback_1: { label: "Fallback 1", guidance: "Provider IP and data-breach indemnity; narrow Client misuse indemnity.", approverRole: "legal_manager" },
          fallback_2: { label: "Fallback 2", guidance: "Provider IP indemnity capped at 2x fees.", approverRole: "general_counsel" },
          walk_away: { label: "Walk-away", guidance: "One-sided Client indemnity protecting Provider." },
        },
      }),
      msaRule("cure", "Check the cure period for material breach.", {
        priority: "Low",
        unacceptable: ["sixty (60) days"],
      }),
      msaRule("law", "Check governing law against the selected jurisdiction.", {
        priority: "High",
        ladder: {
          standard: { label: "Standard", guidance: "Selected governing jurisdiction.", approverRole: "reviewer" },
          fallback_1: {
            label: "Fallback 1",
            guidance: "New York or Delaware neutral commercial jurisdiction.",
            approverRole: "reviewer",
            autoAcceptIfCounterpartyMatches: true,
          },
          fallback_2: { label: "Fallback 2", guidance: "Counterparty US state jurisdiction with mutual venue.", approverRole: "legal_manager" },
          walk_away: { label: "Walk-away", guidance: "Non-US jurisdiction without GC sign-off." },
        },
      }),
      msaRule("amendments", "Check that amendments must be in writing.", { priority: "Low" }),
    ],
  });
}

export function starterNda() {
  return validatePlaybook({
    id: "starter:nda",
    name: "NDA starter",
    kind: "nda",
    version: 1,
    rules: [
      {
        id: "pb:nda-mutual",
        name: "Mutual confidentiality",
        instruction: "Each party should protect the other's confidential information. Flag one-way recipient-only duties.",
        preferred: "Each party shall protect the confidential information of the other",
        fallback: "The Recipient shall protect the Discloser's confidential information",
        unacceptable: ["Recipient shall not disclose Confidential Information of Discloser only"],
        priority: "High",
        escalation: "Ask counsel whether a one-way NDA is intended.",
      },
      {
        id: "pb:nda-definition",
        name: "Confidential information",
        instruction: "The agreement should define confidential information, including non-public business information.",
        preferred: "Confidential Information means non-public information disclosed by either party",
        fallback: "Confidential Information means information marked confidential",
        unacceptable: ["Confidential Information means only information marked CONFIDENTIAL in writing"],
        priority: "Medium",
      },
      {
        id: "pb:nda-exclusions",
        name: "Standard exclusions",
        instruction: "Confidentiality should exclude information that is public, already known, or independently developed.",
        preferred: "The obligations do not apply to information that is or becomes public other than by breach",
        fallback: "The obligations do not apply to information that is publicly available",
        unacceptable: ["No exclusions apply to Confidential Information"],
        priority: "Medium",
      },
      {
        id: "pb:nda-term",
        name: "Confidentiality term",
        instruction: "Set how long confidentiality duties survive. Preferred is three years; two years is fallback.",
        preferred: "three (3) years",
        fallback: "two (2) years",
        unacceptable: ["one (1) year", "perpetual confidentiality with no survival period"],
        priority: "High",
      },
      {
        id: "pb:nda-return",
        name: "Return or destruction",
        instruction: "On request or termination, the recipient should return or destroy confidential information.",
        preferred: "return or destroy all confidential information",
        fallback: "destroy confidential information on request",
        unacceptable: ["Recipient may retain all confidential information after termination"],
        priority: "Medium",
      },
      {
        id: "pb:nda-nolicense",
        name: "No license",
        instruction: "Disclosure should not grant a license to the confidential information.",
        preferred: "No license is granted under this Agreement",
        fallback: "Nothing in this Agreement grants a license except to use the information for the purpose",
        unacceptable: ["Recipient receives a perpetual license to Confidential Information"],
        priority: "Low",
      },
      {
        id: "pb:nda-compelled",
        name: "Compelled disclosure",
        instruction: "Allow disclosure required by law if the recipient gives notice when legally permitted.",
        preferred: "required by law, provided the recipient gives prior notice when legally permitted",
        fallback: "required by law or court order",
        unacceptable: ["Recipient may disclose Confidential Information whenever it considers disclosure convenient"],
        priority: "Medium",
      },
      {
        id: "pb:nda-law",
        name: "Governing law",
        instruction: "Record the governing law. This starter looks for New York unless the owner edits the rule.",
        preferred: "laws of the State of New York",
        fallback: "laws of the State of Delaware",
        unacceptable: ["without a governing law clause"],
        priority: "Low",
      },
    ],
  });
}

export function starterDpa() {
  return validatePlaybook({
    id: "starter:dpa",
    name: "DPA starter",
    kind: "dpa",
    version: 1,
    rules: [
      {
        id: "pb:dpa-instructions",
        name: "Documented instructions",
        instruction: "The processor should process personal data only on documented instructions from the controller.",
        preferred: "process personal data only on documented instructions from the controller",
        fallback: "process personal data only as instructed by the controller",
        unacceptable: ["Processor may process personal data for its own commercial purposes"],
        priority: "High",
      },
      {
        id: "pb:dpa-confidentiality",
        name: "Personnel confidentiality",
        instruction: "Persons authorized to process personal data should be bound by confidentiality.",
        preferred: "persons authorized to process personal data are bound by confidentiality",
        fallback: "personnel with access to personal data shall keep it confidential",
        unacceptable: ["Processor personnel have no confidentiality duty"],
        priority: "Medium",
      },
      {
        id: "pb:dpa-security",
        name: "Security measures",
        instruction: "The processor should implement appropriate technical and organizational security measures.",
        preferred: "implement appropriate technical and organizational measures",
        fallback: "maintain reasonable security measures",
        unacceptable: ["Processor has no obligation to secure personal data"],
        priority: "High",
      },
      {
        id: "pb:dpa-subprocessors",
        name: "Subprocessors",
        instruction: "Subprocessors should need authorization, and the processor should remain responsible for them.",
        preferred: "shall not engage a subprocessor without prior written authorization",
        fallback: "shall notify the controller before engaging a subprocessor",
        unacceptable: ["Processor may appoint subprocessors without notice"],
        priority: "High",
      },
      {
        id: "pb:dpa-rights",
        name: "Data subject requests",
        instruction: "The processor should assist the controller with data-subject requests.",
        preferred: "assist the controller in responding to data subject requests",
        fallback: "provide reasonable assistance with data subject requests",
        unacceptable: ["Processor has no duty to assist with data subject requests"],
        priority: "Medium",
      },
      {
        id: "pb:dpa-breach",
        name: "Breach notice",
        instruction: "Notify the controller of a personal-data breach. Preferred is 48 hours; 72 hours is fallback.",
        preferred: "notify the controller within forty-eight (48) hours",
        fallback: "notify the controller within seventy-two (72) hours",
        unacceptable: ["Processor has no duty to notify a personal data breach"],
        priority: "High",
      },
      {
        id: "pb:dpa-deletion",
        name: "Deletion or return",
        instruction: "At the end of services, delete or return personal data unless law requires storage.",
        preferred: "delete or return all personal data at the end of the services",
        fallback: "return personal data at the end of the services",
        unacceptable: ["Processor may retain personal data indefinitely after the services end"],
        priority: "Medium",
      },
      {
        id: "pb:dpa-audit",
        name: "Audit rights",
        instruction: "The controller should be able to audit or receive information demonstrating compliance.",
        preferred: "make available information necessary to demonstrate compliance and allow audits",
        fallback: "provide information reasonably necessary to demonstrate compliance",
        unacceptable: ["Controller has no audit or information right"],
        priority: "Medium",
      },
      {
        id: "pb:dpa-transfers",
        name: "International transfers",
        instruction: "Cross-border transfers should use a documented transfer mechanism.",
        preferred: "transfer personal data only with a documented transfer mechanism",
        fallback: "transfer personal data only with appropriate safeguards",
        unacceptable: ["Processor may transfer personal data to any country without safeguards"],
        priority: "High",
      },
    ],
  });
}

export function starterPlaybooks() {
  return [starterMsa(), starterNda(), starterDpa()];
}

export function starterById(id) {
  return starterPlaybooks().find((playbook) => playbook.id === id) || null;
}

export function overridesFromPlaybook(playbook) {
  if (!playbook || playbook.kind !== "msa") return {};
  const overrides = {};
  for (const rule of playbook.rules || []) {
    if (!MSA_IDS.has(rule.id)) continue;
    overrides[rule.id] = {
      enabled: rule.enabled !== false,
      preferred: rule.preferred || "",
      fallback: rule.fallback || "",
      escalation: rule.escalation || "",
    };
  }
  return overrides;
}

function locate(text, phrase) {
  if (!phrase?.trim() || !text) return null;
  const haystack = text.toLowerCase();
  const needle = phrase.trim().toLowerCase();
  const start = haystack.indexOf(needle);
  if (start < 0) return null;
  if (haystack.indexOf(needle, start + 1) >= 0)
    return { start, end: start + needle.length, quote: text.slice(start, start + needle.length), multiple: true };
  return { start, end: start + needle.length, quote: text.slice(start, start + needle.length) };
}

function paragraphs(doc, settings = {}) {
  return (doc.clauses || []).filter(
    (clause) =>
      isReviewParagraph(clause) &&
      (!settings.scope || clause.id === settings.scope) &&
      (!settings.selection || settings.selection.clauseId === clause.id),
  );
}

function tokens(rule) {
  return `${rule.name} ${rule.instruction}`
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 4);
}

const relatedStop = new Set(
  "about after agreement breach counsel hours notify party parties preferred fallback shall should their there these those which would personal".split(
    " ",
  ),
);

function relatedClause(clauses, rule) {
  const words = tokens(rule).filter((word) => !relatedStop.has(word));
  let best = null;
  let score = 0;
  for (const clause of clauses) {
    const text = clause.text.toLowerCase();
    const hits = words.filter((word) => text.includes(word)).length;
    if (hits > score) {
      best = clause;
      score = hits;
    }
  }
  return score >= 2 ? best : null;
}

function replaceSpan(before, evidence, value) {
  if (!evidence || !value) return before;
  return before.slice(0, evidence.start) + value + before.slice(evidence.end);
}

function result(rule, clause, evidence, outcome, extra = {}) {
  const before = clause?.text ?? "";
  return {
    id: findingId(rule.id, clause?.id),
    ruleId: rule.id,
    clauseId: clause?.id ?? null,
    evidence: evidence || { start: 0, end: 0, quote: "" },
    before,
    after: extra.after ?? before,
    outcome,
    title: rule.name,
    priority: rule.priority,
    rule: rule.instruction,
    reason: extra.reason,
    fallback: extra.fallback ?? null,
    preferred: extra.preferred ?? rule.preferred ?? null,
    escalation: rule.escalation,
    comments: rule.comments,
    source: "playbook",
    playbookRule: true,
    ...(outcome === "Fallback acceptable" ? { acceptCandidate: true } : {}),
  };
}

export function evaluateRule(doc, rule, settings = {}) {
  const clauses = paragraphs(doc, settings);
  const scan = (phrase) => {
    const hits = [];
    for (const clause of clauses) {
      const hit = locate(clause.text, phrase);
      if (hit) hits.push({ clause, ...hit });
    }
    return hits;
  };
  const preferredHits = scan(rule.preferred);
  const fallbackHits = scan(rule.fallback);
  const unacceptableHits = rule.unacceptable.flatMap((phrase) => scan(phrase).map((hit) => ({ ...hit, phrase })));
  const phraseHits = [...preferredHits, ...fallbackHits, ...unacceptableHits];
  const paragraphIds = new Set(phraseHits.map((hit) => hit.clause.id));
  if (phraseHits.some((hit) => hit.multiple) || paragraphIds.size > 1) {
    const hit = preferredHits[0] || fallbackHits[0] || unacceptableHits[0];
    return result(rule, hit.clause, hit, "Needs review", {
      reason: "Several possible matches. Select one provision or tighten the rule wording.",
    });
  }
  if (unacceptableHits.length) {
    const hit = unacceptableHits[0];
    const after = rule.preferred ? replaceSpan(hit.clause.text, hit, rule.preferred) : hit.clause.text;
    const fallback = rule.fallback ? replaceSpan(hit.clause.text, hit, rule.fallback) : null;
    return result(rule, hit.clause, hit, after !== hit.clause.text ? "Flagged" : "Needs review", {
      after,
      fallback: fallback && fallback !== after && fallback !== hit.clause.text ? fallback : null,
      preferred: after !== hit.clause.text ? after : rule.preferred,
      reason: `This language matches an unacceptable example for ${rule.name}.`,
    });
  }
  if (preferredHits.length) {
    const hit = preferredHits[0];
    return result(rule, hit.clause, hit, "Passed", {
      reason: `The contract includes the preferred ${rule.name.toLowerCase()} position.`,
    });
  }
  if (fallbackHits.length) {
    const hit = fallbackHits[0];
    const preferred = rule.preferred ? replaceSpan(hit.clause.text, hit, rule.preferred) : null;
    return result(rule, hit.clause, hit, "Fallback acceptable", {
      after: preferred && preferred !== hit.clause.text ? preferred : hit.clause.text,
      fallback: hit.clause.text,
      preferred,
      acceptCandidate: true,
      reason: `Counterparty wording already satisfies Fallback 1 for ${rule.name.toLowerCase()}. Accept it unless you choose to push to Standard.`,
    });
  }
  const related = relatedClause(clauses, rule);
  if (related) {
    return result(rule, related, { start: 0, end: related.text.length, quote: related.text }, "Needs review", {
      reason: "Related language is present, but it does not match the preferred, fallback, or unacceptable examples.",
    });
  }
  return result(rule, null, null, "Missing", {
    reason: "No matching language found for this rule. A miss is a lead, not proof the term is absent.",
  });
}

function softenAuthoredLight(row, rule, settings) {
  if (normalizeStyle(settings.style) !== "Light") return row;
  if (rule.priority !== "Low" || row.outcome !== "Flagged") return row;
  if (walkAwayHit(settings, rule.id, row.before)) return row;
  return {
    ...row,
    outcome: "Passed",
    after: row.before,
    fallback: null,
    reason: "Light posture leaves this low-priority point unchanged.",
  };
}

export function evaluatePlaybook(doc, playbook, settings = {}, ruleId) {
  const book = validatePlaybook(playbook);
  return book.rules
    .filter((rule) => rule.enabled !== false && (!ruleId || rule.id === ruleId))
    .map((rule) =>
      applyGoverningLawPolicy(
        softenAuthoredLight(translateFindingTerms(doc, evaluateRule(doc, rule, settings)), rule, settings),
        settings,
      ),
    );
}

export function extraPlaybookRules(playbook) {
  if (!playbook || playbook.kind !== "msa") return [];
  return (playbook.rules || []).filter((rule) => rule.enabled !== false && !MSA_IDS.has(rule.id));
}

export function usesRegexEngine(playbook) {
  return !playbook || playbook.kind === "msa" || playbook.engine === "regex";
}

export function previewReview(doc, settings = {}, ruleId) {
  const playbook = settings.playbook;
  const scoped = scopedClauseIds(doc, settings);
  const inScope = (row) =>
    !scoped || (row.clauseId && scoped.has(row.clauseId)) || (!row.clauseId && !scoped && !settings.scope);
  if (!usesRegexEngine(playbook)) {
    const custom = evaluatePlaybook(doc, playbook, settings, ruleId);
    const instructions = analyze(doc, { ...settings, playbook: undefined }).filter((row) =>
      String(row.ruleId).startsWith("custom:"),
    );
    return [...instructions, ...custom].filter((row) => (!ruleId || row.ruleId === ruleId) && inScope(row));
  }
  const overrides = { ...(settings.overrides || {}), ...overridesFromPlaybook(playbook) };
  const regex = analyze(doc, { ...defaults, ...settings, overrides }).filter(
    (row) => (!ruleId || row.ruleId === ruleId) && inScope(row),
  );
  const extra = extraPlaybookRules(playbook);
  if (!extra.length) return regex;
  const authored = evaluatePlaybook(
    doc,
    { ...playbook, kind: "custom", engine: "text", rules: extra },
    settings,
    ruleId,
  );
  return [...regex, ...authored.filter(inScope)];
}

export function playbookVisibility(book) {
  return (book?.playbook?.visibility || book?.visibility) === "private" ? "private" : "shared";
}

export function playbookAuthorUsername(book) {
  const username = book?.authorUsername || book?.playbook?.authorUsername;
  return typeof username === "string" && username.trim() ? username.trim() : null;
}

// Demo mode has no account identity. Protected private playbooks stay with the
// recorded author username and workspace owners. Display names are not identities.
export function playbookVisibleTo(book, actor) {
  if (!actor?.protectedMode) return true;
  if (book?.starter) return true;
  if (playbookVisibility(book) !== "private") return true;
  if (actor.role === "owner") return true;
  const username = actor.username;
  return Boolean(username && playbookAuthorUsername(book) === username);
}

export function resolvePlaybook(settings = {}, saved = []) {
  const id = settings.playbookId;
  const released = saved.find((item) => item.id === (id || "starter:msa") && item.playbook);
  if (released?.playbook && (!id || id === "starter:msa" || String(id).startsWith("starter:"))) {
    return validatePlaybook({ ...released.playbook, id: released.id, name: released.name, version: released.version });
  }
  if (!id || id === "starter:msa") return starterMsa();
  const starter = starterById(id);
  if (starter) return starter;
  const match = saved.find((item) => item.id === id);
  if (match?.playbook) return validatePlaybook({ ...match.playbook, id: match.id, name: match.name, version: match.version });
  // A matter that already applied a playbook keeps that snapshot even when the
  // catalog entry is private to another account.
  if (settings.playbook?.rules && (!id || settings.playbook.id === id || settings.playbookId === id)) {
    return validatePlaybook({ ...settings.playbook, id: settings.playbook.id || id, name: settings.playbook.name });
  }
  fail("Save this playbook before running it.");
}

export function playbookList(saved = []) {
  const starters = starterPlaybooks().map((playbook) => ({
    id: playbook.id,
    name: playbook.name,
    version: playbook.version,
    kind: playbook.kind,
    starter: true,
    playbook,
    settings: { playbookId: playbook.id, playbook },
    author: "Quill",
    createdAt: "1970-01-01T00:00:00.000Z",
    paper: playbook.paper || "third_party",
    visibility: "shared",
  }));
  const custom = saved
    .filter((item) => item.playbook)
    .map((item) => {
      let playbook = item.playbook;
      try {
        playbook = validatePlaybook({ ...item.playbook, id: item.id, name: item.name, version: item.version });
      } catch {
        playbook = item.playbook;
      }
      return {
        ...item,
        playbook,
        kind: playbook.kind,
        starter: false,
        paper: playbook.paper || "third_party",
        visibility: playbook.visibility || "shared",
        authorUsername: item.authorUsername || playbook.authorUsername || null,
      };
    });
  return [...starters, ...custom];
}

export async function collectPlaybookDraft(text, name, { enabled, complete } = {}) {
  if (!enabled || !complete) fail("Turn on cited AI to generate a draft playbook.");
  if (typeof text !== "string" || !text.trim()) fail("Choose a TXT or DOCX file with text.");
  if (text.length > 50000) fail("Playbook source must be 50,000 characters or less.");
  const raw = await complete({
    system: playbookGenerateSystem,
    input: JSON.stringify({ task: "playbook-generate", name: name || "", text }),
    schema: playbookGenerateSchema,
  });
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  const output = validateSchema(playbookGenerateSchema, parsed);
  const rules = (output.rules || []).map((rule, index) => normalizeRule(rule, index));
  if (!rules.length) fail("The draft contained no usable rules.");
  for (const rule of rules) {
    const blob = [
      rule.name,
      rule.instruction,
      rule.preferred,
      rule.fallback,
      rule.escalation,
      rule.comments?.internal,
      rule.comments?.counterparty,
      ...(rule.unacceptable || []),
    ].join("\n");
    if (claimedAdvice(text, blob)) fail("Generated playbook drafts cannot introduce market or advice claims.");
  }
  return {
    draft: true,
    name: String(name || "Generated playbook").slice(0, 100),
    kind: "custom",
    rules,
    promptVersion: PLAYBOOK_GENERATE_VERSION,
  };
}

function spanOk(paragraph, finding) {
  if (!paragraph || !finding) return false;
  const { start, end, quote } = finding;
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    start <= end &&
    end <= paragraph.text.length &&
    paragraph.text.slice(start, end) === quote &&
    Boolean(quote)
  );
}

export function mergePlaybookAi(doc, results, findings = []) {
  const next = results.map((row) => ({ ...row }));
  const locked = new Set(
    next
      .filter((row) => ["Passed", "Fallback acceptable", "Flagged"].includes(row.outcome))
      .map((row) => row.ruleId),
  );
  for (const raw of Array.isArray(findings) ? findings : []) {
    if (!raw?.ruleId || locked.has(raw.ruleId)) continue;
    const index = next.findIndex((row) => row.ruleId === raw.ruleId);
    if (index < 0) continue;
    const paragraph = doc.clauses.find((clause) => clause.id === raw.clauseId);
    const current = next[index];
    if (!["Missing", "Needs review"].includes(current.outcome)) continue;
    if (!spanOk(paragraph, raw) || paragraph.nativeOnly) {
      next[index] = {
        ...current,
        outcome: "Needs review",
        reason: paragraph?.nativeOnly
          ? "This paragraph can only be rewritten in Word."
          : "Cannot safely verify this source. Check the original language.",
        clauseId: paragraph?.id ?? current.clauseId,
      };
      continue;
    }
    const claimed =
      claimedAdvice(paragraph.text, raw.reason) ||
      claimedAdvice(paragraph.text, typeof raw.after === "string" ? raw.after : "");
    if (claimed) {
      next[index] = {
        ...current,
        outcome: "Needs review",
        reason: "Cannot treat this model claim as verified. Check the original language.",
        clauseId: paragraph.id,
      };
      continue;
    }
    const outcome = ["Passed", "Fallback acceptable", "Flagged", "Missing", "Needs review"].includes(raw.outcome)
      ? raw.outcome
      : "Needs review";
    const after = adoptDefinedTerms(doc, typeof raw.after === "string" && raw.after ? raw.after : paragraph.text);
    next[index] = {
      ...current,
      id: findingId(raw.ruleId, paragraph.id),
      clauseId: paragraph.id,
      evidence: { start: raw.start, end: raw.end, quote: raw.quote },
      before: paragraph.text,
      after,
      outcome: outcome === "Flagged" && after === paragraph.text ? "Needs review" : outcome,
      reason: typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim().slice(0, 2000) : current.reason,
      source: "playbook",
      promptVersion: raw.promptVersion,
    };
    locked.add(raw.ruleId);
  }
  return next;
}

export async function collectPlaybookFindings(doc, playbook, settings, { enabled, complete } = {}) {
  if (!enabled || !complete || usesRegexEngine(playbook)) return [];
  try {
    const raw = await complete({
      system: playbookRunSystem,
      input: JSON.stringify({
        task: "playbook-run",
        party: settings.party,
        style: settings.style,
        posture: postureLabel(settings.style),
        postureHint: postureHint(settings.style),
        rules: playbook.rules,
        clauses: doc.clauses.map(({ id, kind, text, nativeOnly }) => ({
          id,
          kind,
          text,
          ...(nativeOnly && { nativeOnly: true }),
        })),
      }),
      schema: playbookRunSchema,
    });
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const output = validateSchema(playbookRunSchema, parsed);
    return (output.findings || []).map((finding) => ({ ...finding, promptVersion: PLAYBOOK_RUN_VERSION }));
  } catch {
    return [];
  }
}

function findingsOf(doc) {
  if (Array.isArray(doc?.rules) && doc.rules.length) return doc.rules;
  return Array.isArray(doc?.findings) ? doc.findings : [];
}

function scorecardPill(outcome) {
  if (!outcome || outcome === "Not run") return "unchecked";
  return PASSED_OUTCOMES.has(outcome) ? "passed" : "failed";
}

function landingRung(finding, change) {
  if (LADDER_RUNGS.includes(change?.rung)) return change.rung;
  if (finding?.outcome === "Passed") return "standard";
  if (finding?.outcome === "Fallback acceptable") return "fallback_1";
  if (change?.escalated || finding?.outcome === "Missing" || finding?.outcome === "Needs review") return "walk_away";
  if (finding?.outcome === "Flagged" || change?.position === "Fallback") return "fallback_2";
  return "fallback_2";
}

export function computePlaybookScorecard(doc, playbook = null) {
  const pb = playbook || starterMsa();
  const findings = findingsOf(doc);
  const changes = Array.isArray(doc?.changes) ? doc.changes : [];
  const counts = {
    passed: 0,
    fallback: 0,
    flagged: 0,
    missing: 0,
    needsReview: 0,
    escalated: 0,
  };
  const byRule = pb.rules
    .filter((r) => r.enabled !== false)
    .map((rule) => {
      const f = findings.find((item) => item.ruleId === rule.id);
      const active = changes.find(
        (c) => c.ruleId === rule.id && (c.status === "proposed" || c.status === "tracked"),
      );
      const outcome = f?.outcome || (active ? "Flagged" : "Not run");
      if (outcome === "Passed") counts.passed++;
      else if (outcome === "Fallback acceptable") counts.fallback++;
      else if (outcome === "Flagged") counts.flagged++;
      else if (outcome === "Missing") counts.missing++;
      else if (outcome === "Needs review") counts.needsReview++;
      if (active?.escalated) counts.escalated++;
      const rung = landingRung(f || { outcome }, active);
      const pill = scorecardPill(outcome);
      return {
        ruleId: rule.id,
        name: rule.name,
        priority: rule.priority,
        outcome,
        pill,
        rung,
        approverRole: rule.ladder?.[rung]?.approverRole || "reviewer",
        escalated: Boolean(active?.escalated),
        clauseId: f?.clauseId || active?.clauseId || null,
      };
    });

  const evaluated = counts.passed + counts.fallback + counts.flagged + counts.missing + counts.needsReview;
  const checked = byRule.filter((rule) => rule.pill !== "unchecked");
  const needChanges = checked.filter((rule) => rule.pill === "failed").length;
  const withinPlaybook = counts.passed + counts.fallback;
  const passRate = evaluated ? Math.round((withinPlaybook / evaluated) * 100) : 0;
  const status =
    counts.escalated > 0
      ? "escalation_required"
      : counts.flagged > 0 || counts.missing > 0 || counts.needsReview > 0
        ? "negotiating"
        : evaluated > 0
          ? "ready"
          : "not_run";

  return {
    playbookId: pb.id,
    playbookName: pb.name,
    playbookVersion: pb.version || 1,
    totalRules: byRule.length,
    evaluated,
    rulesChecked: checked.length,
    needChanges,
    withinPlaybook,
    passRate,
    status,
    counts,
    rules: byRule,
  };
}

function emptyLanding() {
  return { standard: 0, fallback_1: 0, fallback_2: 0, walk_away: 0 };
}

export function computePlaybookHistory(docs = [], playbook = null, { now = new Date(), windowDays = 90 } = {}) {
  const pb = playbook?.rules ? playbook : starterMsa();
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const windowMs = Math.max(1, Number(windowDays) || 90) * 86_400_000;
  const rules = {};
  for (const rule of (pb.rules || []).filter((item) => item.enabled !== false)) {
    rules[rule.id] = {
      ruleId: rule.id,
      name: rule.name,
      papersReviewed: 0,
      offStandard: 0,
      offStandardPct: null,
      hasHistory: false,
      landing: emptyLanding(),
      landing90: { ...emptyLanding(), papers: 0 },
      openPapers: 0,
    };
  }
  for (const doc of Array.isArray(docs) ? docs : []) {
    const findings = findingsOf(doc);
    if (!findings.length) continue;
    const reviewedAt = Date.parse(
      doc.updatedAt || doc.indexFields?.versionAt || doc.versions?.at(-1)?.createdAt || doc.createdAt || "",
    );
    const inWindow = Number.isFinite(reviewedAt) && Number.isFinite(nowMs) && nowMs - reviewedAt <= windowMs && reviewedAt <= nowMs;
    const open = !CLOSED_LIFECYCLE.has(doc.lifecycle?.state);
    const changes = Array.isArray(doc.changes) ? doc.changes : [];
    for (const rule of pb.rules || []) {
      const stats = rules[rule.id];
      if (!stats) continue;
      const finding = findings.find((item) => item.ruleId === rule.id);
      if (!finding?.outcome || finding.outcome === "Not run") continue;
      const change = changes.find((item) => item.ruleId === rule.id);
      const rung = landingRung(finding, change);
      stats.papersReviewed += 1;
      stats.landing[rung] += 1;
      if (finding.outcome !== "Passed") stats.offStandard += 1;
      if (inWindow) {
        stats.landing90[rung] += 1;
        stats.landing90.papers += 1;
      }
      if (open && !PASSED_OUTCOMES.has(finding.outcome)) stats.openPapers += 1;
    }
  }
  for (const stats of Object.values(rules)) {
    stats.hasHistory = stats.papersReviewed > 0;
    stats.offStandardPct = stats.papersReviewed ? Math.round((stats.offStandard / stats.papersReviewed) * 100) : null;
  }
  const papersWithHistory = (Array.isArray(docs) ? docs : []).filter((doc) =>
    findingsOf(doc).some((finding) => rules[finding.ruleId] && finding.outcome && finding.outcome !== "Not run"),
  ).length;
  return {
    playbookId: pb.id || null,
    playbookName: pb.name || "",
    windowDays: Math.max(1, Number(windowDays) || 90),
    papersWithHistory,
    hasHistory: papersWithHistory > 0,
    rules,
  };
}

