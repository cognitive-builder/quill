import { claimedAdvice } from "./brief.js";
import { analyze, defaults, ruleNames } from "./review.js";
import { playbookGenerateSchema, playbookRunSchema, validateSchema } from "./model.js";
import { PLAYBOOK_GENERATE_VERSION, PLAYBOOK_RUN_VERSION, playbookGenerateSystem, playbookRunSystem } from "./prompts.js";

export { PLAYBOOK_GENERATE_VERSION, PLAYBOOK_RUN_VERSION };

const PRIORITIES = ["High", "Medium", "Low"];
const KINDS = ["msa", "nda", "dpa", "custom"];
const MSA_IDS = new Set(Object.keys(ruleNames));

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
  return {
    id,
    name,
    instruction,
    preferred,
    fallback,
    unacceptable,
    priority,
    escalation: escalation || `Ask counsel to review deviations from the ${name.toLowerCase()} rule.`,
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
  return {
    id: typeof raw.id === "string" && raw.id.trim() ? raw.id.trim().slice(0, 80) : undefined,
    name,
    kind,
    engine: kind === "msa" ? "regex" : "text",
    version: Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1,
    rules,
  };
}

function msaRule(id, instruction, extras = {}) {
  return normalizeRule({
    id,
    name: ruleNames[id],
    instruction,
    preferred: "",
    fallback: "",
    unacceptable: extras.unacceptable || [],
    priority: extras.priority || "Medium",
    escalation: extras.escalation || "",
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
      }),
      msaRule("renewal", "Check advance notice required to avoid automatic renewal.", {
        unacceptable: ["ninety (90) days"],
      }),
      msaRule("confidentiality", "Check how long confidentiality duties survive termination.", {
        unacceptable: ["one (1) year"],
      }),
      msaRule("ownership", "Check who owns deliverables created under the agreement.", {
        priority: "High",
        unacceptable: ["shall remain with Provider"],
      }),
      msaRule("liability", "Check the aggregate liability cap lookback.", {
        priority: "High",
        unacceptable: ["three (3) months"],
      }),
      msaRule("indemnity", "Check whether indemnity is mutual or one-sided.", {
        unacceptable: ["Client shall defend and indemnify Provider"],
      }),
      msaRule("cure", "Check the cure period for material breach.", {
        priority: "Low",
        unacceptable: ["sixty (60) days"],
      }),
      msaRule("law", "Check governing law against the selected jurisdiction.", {
        priority: "High",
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
      (!clause.kind || clause.kind === "p") &&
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
      reason: `The contract meets the fallback ${rule.name.toLowerCase()} position.`,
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

export function evaluatePlaybook(doc, playbook, settings = {}, ruleId) {
  const book = validatePlaybook(playbook);
  return book.rules
    .filter((rule) => rule.enabled !== false && (!ruleId || rule.id === ruleId))
    .map((rule) => evaluateRule(doc, rule, settings));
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
  if (!usesRegexEngine(playbook)) {
    const custom = evaluatePlaybook(doc, playbook, settings, ruleId);
    const instructions = analyze(doc, { ...settings, playbook: undefined }).filter((row) =>
      String(row.ruleId).startsWith("custom:"),
    );
    return [...instructions, ...custom].filter((row) => !ruleId || row.ruleId === ruleId);
  }
  const overrides = { ...(settings.overrides || {}), ...overridesFromPlaybook(playbook) };
  const regex = analyze(doc, { ...defaults, ...settings, overrides }).filter((row) => !ruleId || row.ruleId === ruleId);
  const extra = extraPlaybookRules(playbook);
  if (!extra.length) return regex;
  const authored = evaluatePlaybook(
    doc,
    { ...playbook, kind: "custom", engine: "text", rules: extra },
    settings,
    ruleId,
  );
  return [...regex, ...authored];
}

export function resolvePlaybook(settings = {}, saved = []) {
  const id = settings.playbookId;
  if (!id || id === "starter:msa") return starterMsa();
  const starter = starterById(id);
  if (starter) return starter;
  const match = saved.find((item) => item.id === id);
  if (match?.playbook) return validatePlaybook({ ...match.playbook, id: match.id, name: match.name, version: match.version });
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
  }));
  const custom = saved
    .filter((item) => item.playbook)
    .map((item) => ({
      ...item,
      kind: item.playbook.kind,
      starter: false,
    }));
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
    const after = typeof raw.after === "string" && raw.after ? raw.after : paragraph.text;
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
