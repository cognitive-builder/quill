import { claimedAdvice } from "./brief.js";
import { adoptDefinedTerms, translateFindingTerms } from "./consistency.js";
import { span, spell, statements } from "./durations.js";
import { normalizeStyle, walkAwayHit } from "./posture.js";
import { applyGoverningLawPolicy } from "./workspace-policy.js";

export const defaults = {
  party: "Client",
  style: "Market",
  jurisdiction: "New York",
  scope: "",
  selection: null,
  overrides: {},
  instructions: "",
  contextName: "",
  context: "",
  autoComment: false,
  changedOnly: false,
  baselineRoundId: null,
};

export function sample() {
  const title = "Master Services Agreement";
  const clauses = [
    { id: "title", kind: "title", text: title },
    {
      id: "intro",
      kind: "p",
      text: "This Master Services Agreement (the “Agreement”) is entered into as of June 1, 2026 (the “Effective Date”), by and between Northstar Labs, Inc. (“Client”) and Meridian Studio LLC (“Provider”).",
    },
  ];
  [
    [
      "Scope of Services",
      "Provider shall perform the services described in one or more statements of work (each, a “Statement of Work”) executed by the parties. Each Statement of Work shall specify the deliverables, timeline, and applicable fees.",
    ],
    [
      "Fees and Payment",
      "Client shall pay all undisputed invoices within fifteen (15) days of receipt. All payments shall be made in U.S. dollars by electronic transfer to an account designated by Provider.",
    ],
    [
      "Term and Renewal",
      "This Agreement shall commence on the Effective Date and continue for one (1) year. It shall automatically renew for successive one-year terms unless either party provides written notice of non-renewal at least ninety (90) days before the end of the current term.",
    ],
    [
      "Confidentiality",
      "Each party shall protect the confidential information of the other with reasonable care and shall not disclose it to any third party. These obligations shall survive termination for a period of one (1) year.",
    ],
    [
      "Intellectual Property",
      "All rights, title, and interest in the deliverables shall remain with Provider. Each party retains all rights in materials it owned prior to this Agreement.",
    ],
    [
      "Limitation of Liability",
      "Each party’s aggregate liability under this Agreement shall not exceed the fees paid in the three (3) months preceding the event giving rise to the claim. Neither party shall be liable for indirect or consequential damages.",
    ],
    [
      "Indemnification",
      "Client shall defend and indemnify Provider against third-party claims resulting from Client’s breach of this Agreement. The indemnified party shall promptly notify the indemnifying party of any such claim.",
    ],
    [
      "Termination",
      "Either party may terminate this Agreement for material breach if the breaching party fails to cure such breach within sixty (60) days after written notice. Client shall pay fees accrued through the effective date of termination.",
    ],
    [
      "Governing Law",
      "This Agreement shall be governed by the laws of the State of New York without regard to its conflict of laws principles.",
    ],
    [
      "General Provisions",
      "This Agreement, together with all Statements of Work, constitutes the entire agreement between the parties. Any amendment must be in writing and signed by both parties.",
    ],
    ["Signatures", "Northstar Labs, Inc.                                Meridian Studio LLC"],
  ].forEach(([heading, text], i) =>
    clauses.push(
      { id: `h${i + 1}`, kind: "heading", text: `${i + 1}. ${heading}` },
      { id: `p${i + 1}`, kind: "p", text },
    ),
  );
  const now = Date.now();
  const comments = [
    [
      "p2",
      "Maya Chen",
      "Our finance team processes payments on a monthly cycle. Can we align this with net 30?",
      54,
    ],
    ["p5", "Alex Morgan", "Please confirm that the assignment covers final deliverables only.", 23],
  ].map(([clauseId, author, text, min], i) => ({
    id: `note${i}`,
    clauseId,
    text,
    author,
    createdAt: new Date(now - min * 60000).toISOString(),
    resolved: false,
    replies: [],
  }));
  const before = clauses.find((c) => c.id === "p4").text;
  const changes = [
    {
      id: "conf",
      clauseId: "p4",
      before,
      after: before.replace("one (1) year", "three (3) years"),
      author: "Maya Chen",
      status: "tracked",
      title: "Extend confidentiality period",
      reason: "Protect shared business information beyond the initial term.",
      priority: "Medium",
      createdAt: new Date(now - 1200000).toISOString(),
    },
  ];
  return { title, clauses, comments, changes };
}

export const ruleNames = {
  payment: "Payment terms",
  renewal: "Renewal notice",
  confidentiality: "Confidentiality period",
  ownership: "Deliverable ownership",
  liability: "Liability cap",
  indemnity: "Indemnity",
  cure: "Cure period",
  law: "Governing law",
  amendments: "Written amendments",
};

// Word often stores a numbered section title as a normal paragraph. That label
// is not the operative clause, so review must not score it as one.
export function isSectionLabel(text) {
  const value = String(text || "")
    .replace(/\s+/g, " ")
    .trim();
  if (!value || value.length > 72) return false;
  if (/[.!?;:]$/.test(value)) return false;
  if (/\b(?:shall|must|will|may|should|agrees?|means|includes)\b/i.test(value)) return false;
  return /^(?:\d+(?:\.\d+)*[.)]\s+)?[A-Z][\w /&,'’-]{1,64}$/.test(value);
}

export function isReviewParagraph(clause) {
  if (!clause?.text) return false;
  if (clause.kind === "title" || clause.kind === "heading") return false;
  if (clause.kind && clause.kind !== "p") return false;
  return !isSectionLabel(clause.text);
}

// Whole lines only. A quoted example or a negated request in prose isn't a directive.
// Direct instructions precede context; report conflicting or duplicate lines as ignored.
function readBrief({ instructions = "", context = "", projectInstructions = "", projectContext = "" }) {
  const recognized = [],
    ignored = [],
    edits = new Map();
  let days;
  for (const raw of `${projectInstructions}\n${instructions}\n${context}`.split(/[\r\n]+/)) {
    const line = raw.trim();
    if (!line) continue;
    const net =
      line.length <= 80 &&
      line.match(
        /^(?:net(?:\s*[-‐‑–—:])?|payment(?:\s+(?:within|terms?))?\b(?:\s*:)?)\s*([1-9]\d{0,2})(?:\s+days?)?\.?$/i,
      );
    const parts = line.split("=>").map((s) => s.trim());
    const [from, to] = parts;
    if (net && !days) days = Number(net[1]);
    else if (
      parts.length === 2 &&
      from &&
      to &&
      from !== to &&
      from.length <= 180 &&
      to.length <= 500 &&
      !edits.has(from)
    )
      edits.set(from, to);
    else {
      ignored.push(line);
      continue;
    }
    recognized.push(line);
  }
  return { recognized, ignored, days, edits };
}

export function parseInstructions(settings = {}) {
  const { recognized, ignored } = readBrief(settings);
  return { recognized, ignored };
}

const conditional =
  /\b(?:if|unless|except|provided|subject\s+to|depending|otherwise|alternatively|where|when|as\s+applicable|may|might|could|should|optional|example|illustration|waived|never|neither|without|not|no)\b|n['’]t\b/i;
function uncertain(body) {
  return conditional.test(body) || /[?？]|\bor\b/i.test(body);
}
function ambiguous(
  row,
  issue = "The wording is conditional, negated or outside the supported pattern. Check it manually.",
) {
  return { evidence: row.evidence, issue };
}

// A topic is only a reason to look. Require a direct grammatical link to the
// duration, not merely a keyword and a number somewhere in the same paragraph.
function quantity(unit, topic, binds, allow = (s) => s) {
  return (row) => {
    const { body, previous } = row;
    if (!topic(body, previous)) return;
    const amounts = row.amounts.slice();
    if (unit === "day" && amounts[0]?.unit === "year" && /^terms?\b/i.test(amounts[0].right)) amounts.shift();
    if (amounts.length > 1 || /\b(?:\d+|[a-z]+)\s*(?:to|[-–—/])\s*\d+\b/i.test(body))
      return ambiguous(row, "Multiple possible periods. Confirm which deadline controls.");
    const q = amounts[0];
    if (!q || q.unit !== unit || !q.valid || !binds(q, previous) || uncertain(allow(body)))
      return ambiguous(row);
    return q;
  };
}

const payer =
  /\b(?:client|customer|buyer|purchaser|licensee) (?:shall|must|will|agrees to|is required to) (?:pay|settle|remit)(?: (?:(?:all|the|each|any|valid|undisputed|outstanding|applicable) )*(?:invoices?|fees|amounts|payments?))?$/i;
const payable =
  /\b(?:invoices?|fees|payments?) (?:(?:are|is) (?:due(?: and payable)?|payable)|(?:shall|will|must) be (?:paid|made|settled|due|payable|remitted))$/i;
const payment = quantity(
  "day",
  (s) =>
    /\b(?:pay|payments?|payable|invoices?\s+(?:must|shall|will|are|is|due)|(?:settle|remit)\s+(?:(?:all|the|undisputed)\s+)*invoices?|fees\s+(?:must|shall|will|are|is))\b/i.test(
      s,
    ) && /\b(?:days?|within|net|due|later than)\b/i.test(s),
  ({ left, right }) => {
    const marker = /(?: +| *[,：:–—-] *)(?:within|in|no later than|not later than)[:：]?$/i.exec(left);
    if (!marker || /\b(?:by (?:the )?provider|prior to|before)\b/i.test(right) || /\bdisputed\b/i.test(left))
      return false;
    const action = left.slice(0, marker.index);
    return payer.test(action) || payable.test(action);
  },
  (s) => s.replace(/\b(?:no|not)\s+later\s+than\b/i, ""),
);
const renewal = quantity(
  "day",
  (s) => /\brenew(?:al|s|ed|ing)?\b/i.test(s) && /\b(?:notice|opt[s]? out|days?)\b/i.test(s),
  ({ left, right }) =>
    /\b(?:notice(?: of non[-‐‑ ]?renewal)?(?: must be given)?|opts? out|give|provides?|requires?)(?:\s+(?:at least|a minimum of|no less than|of))?$/i.test(
      left,
    ) &&
    /^(?:[’']?\s*(?:prior |advance |written )*notice\b|(?:before|prior to)\b)/i.test(right) &&
    /\b(?:notice|opts? out)\b/i.test(left + " " + right),
  (s) =>
    s
      .replace(/\bunless (?=(?:either party|client|provider) (?:opts? out|provides?|gives?))/i, "")
      .replace(/\bno less than\b/i, ""),
);
const confidentiality = quantity(
  "year",
  (s, prev) =>
    /\byears?\b/i.test(s) &&
    (/\bconfidential(?:ity)?\b/i.test(s) ||
      (/^(?:these|such) obligations\b/i.test(s) && /\bconfidential(?:ity)?\b/i.test(prev))),
  ({ left }) =>
    /\b(?:confidentiality(?: obligations)?|confidential information|(?:these|such) obligations)\s+(?:(?:shall|must|will)\s+)?(?:survives?(?: termination| expiry)?|continues?|remains? (?:protected|confidential))\s+for(?: a period of)?$/i.test(
      left,
    ),
);
const liability = quantity(
  "month",
  (s) => /\bliability\b/i.test(s) && /\b(?:fees|months?|cap(?:ped)?|limited|exceed)\b/i.test(s),
  ({ left, right }) => {
    const cap =
      /\bliability(?: under this agreement)? (?:shall not exceed|will not exceed|is (?:limited to|capped at))\b(?: the)?\s*(.*)$/i.exec(
        left,
      );
    if (!cap) return false;
    const base = cap[1].replace(/(?:the )?(?:prior|preceding|previous|last)$/i, "").trim();
    return (
      /^fees(?: (?:paid(?: or payable)?|payable))?(?: (?:in|over|for|during))?(?: the)?$/i.test(base) ||
      (!base && /^of fees\b/i.test(right))
    );
  },
  (s) => s.replace(/\bnot exceed\b/i, "").replace(/\bpaid or payable\b/i, ""),
);
const cure = quantity(
  "day",
  (s) => /\bcure[ds]?\b/i.test(s) && /\b(?:days?|within|period)\b/i.test(s),
  ({ left }) =>
    /\b(?:cure period (?:is|of)|(?:must|shall|will) (?:be cured|cure(?: (?:the |a |such |any )?(?:material )?(?:breach|defects?))?) within|fails to cure (?:such |the )?breach within)$/i.test(
      left,
    ),
  (s) =>
    s.replace(
      /\bmay terminate this agreement for material breach if the breaching party fails to cure\b/i,
      "",
    ),
);

// The first capture is the complete replaceable phrase. It is also the span
// shown to the reviewer when entering a literal playbook exception.
function phrase(topic, pattern, allow = (s) => s) {
  return (row) => {
    if (!topic.test(row.body)) return;
    const m = pattern.exec(row.body);
    if (!m || uncertain(allow(row.body))) return ambiguous(row);
    return { evidence: span(row.evidence.start + m.index + m[0].lastIndexOf(m[1]), m[1]) };
  };
}
const CLIENT_PARTY = "client|customer|buyer|subscriber";
const PROVIDER_PARTY = "provider|vendor|supplier|contractor|consultant";
const ownership = phrase(
  /\b(?:rights?|title|interest|ownership)\b.*\bdeliverables\b/i,
  new RegExp(
    `\\b(?:rights|interest|ownership) in the deliverables (shall (?:remain with (?:${PROVIDER_PARTY})|transfer to (?:${CLIENT_PARTY})(?: upon (?:creation|full payment))?))$`,
    "i",
  ),
);
const indemnity = phrase(
  /\bindemnif(?:y|ies)\b/i,
  new RegExp(
    `^(((?:${CLIENT_PARTY}) shall defend and indemnify (?:${PROVIDER_PARTY})|each party shall defend and indemnify the other party)(?: against third[-‐‑ ]party claims resulting from (?:(?:${CLIENT_PARTY})['’]s|its own) breach(?: of this agreement)?)?)$`,
    "i",
  ),
);
const law = phrase(
  /\b(?:governed by|governing law|laws of)\b/i,
  /\bgoverned by (?:the )?laws of (?:the state of )?(New York|Delaware|California|Texas|Washington)(?: without regard to (?:its )?conflict of laws principles)?$/i,
  (s) => s.replace(/\bwithout regard to\b/i, ""),
);
const amendments = phrase(
  /\b(?:amendments?|modifications?|changes?)\b.*\b(?:writing|written)\b/i,
  /^((?:(?:all|any|each|an?|the) )?(?:amendments?|modifications?|changes?)(?: to this agreement)? (?:(?:must|shall) be|(?:is|are) (?:required to be|valid only)) in writing(?: and (?:be )?signed by (?:both|the) parties)?)$/i,
);

function meetsLimit(value, limit, direction) {
  return Number.isFinite(value) && Number.isFinite(limit) && (value - limit) * direction >= 0;
}

function playbook({ party, style, jurisdiction }, days) {
  const client = party === "Client";
  const posture = normalizeStyle(style);
  const level = ["Light", "Market", "Firm"].indexOf(posture);
  const choose = (a, b) => (client ? a : b)[level];
  const direction = client ? 1 : -1;
  const timing = posture === "Firm" ? "upon creation" : "upon full payment";
  return {
    payment: {
      match: payment,
      title: `${client ? "Extend" : "Shorten"} payment terms`,
      priority: "High",
      limit: days ?? choose([20, 30, 45], [15, 10, 7]),
      fallbackLimit: days ?? choose([20, 20, 30], [20, 15, 10]),
      direction,
      subject: "to pay invoices",
      reason: client
        ? "Allow time for internal approvals and the client’s payment cycle."
        : "Prompt payment protects the provider’s cash flow.",
    },
    renewal: {
      match: renewal,
      title: "Adjust renewal notice",
      priority: "Medium",
      limit: choose([60, 30, 15], [90, 90, 90]),
      fallbackLimit: choose([60, 60, 30], [90, 90, 90]),
      direction: -direction,
      subject: "of advance notice to avoid renewal",
      reason: client
        ? "A long notice period can lock the client into an unwanted renewal."
        : "Advance notice gives the provider time to plan staffing.",
    },
    confidentiality: {
      match: confidentiality,
      priority: "Medium",
      limit: choose([2, 3, 5], [1, 1, 1]),
      fallbackLimit: choose([2, 2, 3], [1, 1, 1]),
      direction,
      subject: "of confidentiality protection",
      reason: client
        ? "Sensitive information may remain valuable after termination."
        : "Limit the burden of long-running confidentiality duties.",
    },
    ownership: {
      match: ownership,
      title: "Clarify deliverable ownership",
      priority: "High",
      rule: client ? `Transfer ownership to Client ${timing}.` : "Reserve ownership for Provider.",
      replace: () => (client ? `shall transfer to Client ${timing}` : "shall remain with Provider"),
      reason: client
        ? "An express assignment secures the right to adapt the deliverables."
        : "Retaining ownership protects the provider’s reusable work product.",
    },
    liability: {
      match: liability,
      title: "Revise the liability cap",
      priority: "High",
      limit: choose([6, 12, 18], [6, 3, 1]),
      fallbackLimit: choose([6, 6, 12], [6, 6, 3]),
      direction,
      subject: "of fees as the liability cap",
      reason: client
        ? "A longer lookback increases potential recovery from the provider."
        : "A shorter lookback limits the provider’s exposure.",
    },
    indemnity: {
      match: indemnity,
      title: client ? "Make indemnity mutual" : "Client indemnity",
      priority: "Medium",
      rule: client
        ? "Indemnities should apply equally to both parties."
        : "Maintain client indemnity protection.",
      replace: (s) =>
        client
          ? s
              .replace(
                new RegExp(`^(?:${CLIENT_PARTY}) shall defend and indemnify (?:${PROVIDER_PARTY})`, "i"),
                "Each party shall defend and indemnify the other party",
              )
              .replace(new RegExp(`(?:${CLIENT_PARTY})['’]s breach`, "i"), "its own breach")
          : s,
      reason: client
        ? "Reciprocal terms distribute the cost of third-party claims."
        : "Preserve coverage for claims arising from the client’s breach.",
    },
    cure: {
      match: cure,
      title: "Adjust the cure period",
      priority: "Low",
      limit: choose([45, 30, 15], [60, 60, 90]),
      fallbackLimit: choose([45, 45, 30], [60, 60, 90]),
      direction: -direction,
      subject: "to cure a breach",
      reason: client
        ? "A lengthy cure period delays remedies for serious breaches."
        : "Allow sufficient time to correct service failures before termination.",
    },
    law: {
      match: law,
      title: "Align governing law",
      priority: "High",
      rule: `Use ${jurisdiction} governing law.`,
      replace: () => jurisdiction,
      fallbackLaw: ["New York", "Delaware"],
      reason: `The selected playbook calls for ${jurisdiction} law. Check local enforceability with counsel.`,
    },
    amendments: {
      match: amendments,
      priority: "Low",
      rule: "Amendments must be documented in writing.",
      replace: (s) => s,
      reason: "A written record reduces disputes about later changes.",
    },
  };
}

function proposed(rule, match) {
  const { quote } = match.evidence;
  if (rule.replace) return rule.replace(quote);
  const n = rule.limit;
  if ((match.value - n) * rule.direction >= 0) return quote;
  if (match.numeralOnly) return String(n);
  const number = n < 100 ? `${spell(n)} (${n})` : n;
  const adjective = /[-‐‑–]/.test(match.gap);
  return `${number}${match.gap}${match.qualifier}${match.unit}${n === 1 || adjective ? "" : "s"}`;
}

const units = { payment: "day", renewal: "day", confidentiality: "year", liability: "month", cure: "day" };
function result(ruleId, rule, override, clause, match, tracked) {
  const { evidence = span(0, ""), issue } = match ?? {};
  const before = clause?.text ?? "";
  const replace = (value) => before.slice(0, evidence.start) + value + before.slice(evidence.end);
  const { preferred, fallback, escalation } = override;
  const actionable = match && !issue;
  const after = actionable ? replace(preferred || proposed(rule, match)) : before;
  const alternate = actionable && fallback ? replace(fallback) : null;
  const name = ruleNames[ruleId] ?? rule.title;
  const condition =
    rule.rule ??
    `${rule.direction > 0 ? "At least" : "No more than"} ${rule.limit} ${units[ruleId]}${rule.limit === 1 ? "" : "s"} ${rule.subject}.`;
  let outcome = "Passed";
  if (!match) outcome = "No supported match";
  else if (issue) outcome = "Needs review";
  else if (before !== after) {
    const fallbackPhrase =
      fallback &&
      (evidence.quote === fallback || evidence.quote.toLowerCase() === String(fallback).toLowerCase());
    const fallbackNumeric =
      !fallback &&
      rule.fallbackLimit != null &&
      meetsLimit(match.value, rule.fallbackLimit, rule.direction) &&
      !meetsLimit(match.value, rule.limit, rule.direction);
    const fallbackLaw =
      !fallback &&
      Array.isArray(rule.fallbackLaw) &&
      rule.fallbackLaw.some((item) => item.toLowerCase() === String(evidence.quote || "").toLowerCase());
    const fallbackHit = Boolean(fallbackPhrase || fallbackNumeric || fallbackLaw);
    outcome = fallbackHit ? "Fallback acceptable" : tracked.has(clause.id) ? "Pending" : "Flagged";
  }
  return {
    ruleId,
    clauseId: clause?.id ?? null,
    evidence,
    before,
    after,
    outcome,
    title: preferred ? name : (rule.title ?? name),
    priority: rule.priority,
    rule: preferred ? `${name}: use exactly “${preferred}”.` : condition,
    reason: !match
      ? "No supported language found in scope. Verify this provision manually."
      : (issue ??
        (preferred ? `The playbook specifies “${preferred}” in place of the matched wording.` : rule.reason)),
    fallback: alternate === before || alternate === after ? null : alternate,
    escalation: escalation || `Ask counsel to review deviations from the ${name.toLowerCase()} rule.`,
    ...(outcome === "Fallback acceptable"
      ? {
          acceptCandidate: true,
          reason: `Counterparty wording already satisfies Fallback 1 for ${name.toLowerCase()}. Accept it unless you choose to push to Standard.`,
        }
      : {}),
  };
}

function softenLightNitpicks(row, settings) {
  if (normalizeStyle(settings.style) !== "Light") return row;
  if (row.priority !== "Low" || row.outcome !== "Flagged") return row;
  if (walkAwayHit(settings, row.ruleId, row.before)) return row;
  return {
    ...row,
    outcome: "Passed",
    after: row.before,
    fallback: null,
    reason: "Light posture leaves this low-priority point unchanged.",
  };
}

function inScope(selection, evidence) {
  return !selection || (evidence.start >= selection.start && evidence.end <= selection.end);
}

// Evaluate the entire accepted statement even when only a duration was selected.
// Cutting it first could hide a negation, alternative deadline or different actor.
export function analyze(doc, settings = {}) {
  const options = { ...defaults, ...settings, style: normalizeStyle(settings.style || defaults.style) };
  const { scope, selection, overrides } = options;
  const pool = doc.clauses.filter(
    (c) => (!scope || scope === c.id) && (!selection || selection.clauseId === c.id),
  );
  if (selection) {
    const { start, end, quote } = selection;
    const text = pool[0]?.text;
    if (
      !text ||
      !Number.isInteger(start) ||
      !Number.isInteger(end) ||
      start < 0 ||
      end <= start ||
      end > text.length ||
      text.slice(start, end) !== quote
    )
      return [];
  }
  const tracked = new Set((doc.changes ?? []).filter((c) => c.status === "tracked").map((c) => c.clauseId));
  const { days, edits } = readBrief(options);
  const results = [];
  for (const [from, to] of edits) {
    const ruleId = `custom:${from}`;
    const rule = {
      title: "Custom wording",
      priority: "High",
      rule: `${from} => ${to}`,
      reason: "Use the exact wording requested in the review instructions.",
      replace: () => to,
    };
    const hits = [];
    for (const c of pool) {
      const start = selection?.start ?? 0;
      const text = c.text.slice(start, selection?.end);
      const i = text.indexOf(from);
      if (i < 0) continue;
      hits.push({ clause: c, evidence: span(start + i, from) });
      if (text.indexOf(from, i + 1) >= 0 || hits.length > 1) {
        hits[0].issue = "Multiple exact matches. Select one occurrence before replacing it.";
        break;
      }
    }
    results.push(result(ruleId, rule, {}, hits[0]?.clause, hits[0], tracked));
  }
  const clauses = pool.filter((c) => isReviewParagraph(c)).map((c) => ({ c, rows: statements(c.text) }));
  for (const [ruleId, rule] of Object.entries(playbook(options, days))) {
    const override = overrides?.[ruleId] ?? {};
    if (override.enabled === false) continue;
    const count = results.length;
    for (const { c, rows } of clauses) {
      const hits = [];
      for (const row of rows) {
        let hit = rule.match(row);
        // A numeral selected in a fully supported duration is a safe,
        // narrower edit. Never expand a selection, split a spelled pair
        // or apply a phrase-length policy override to just a number.
        if (
          selection &&
          hit?.unit &&
          !hit.issue &&
          !row.question &&
          !row.qualified &&
          !override.preferred &&
          !override.fallback &&
          /^[0-9]+$/.test(selection.quote) &&
          hit.evidence.start === selection.start &&
          hit.evidence.quote.startsWith(selection.quote + hit.gap) &&
          Number(selection.quote) === hit.value &&
          hit.value !== 1 &&
          rule.limit !== 1
        ) {
          hit = { ...hit, numeralOnly: true, evidence: span(selection.start, selection.quote) };
        }
        if (!hit || !inScope(selection, hit.evidence)) continue;
        if (row.question || row.qualified) hits.push(ambiguous(hit));
        else if (ruleId === "liability" && /\bclient['’]s (?:aggregate |total )?liability\b/i.test(row.body))
          hits.push(
            ambiguous(hit, "This cap covers the client, not the provider. Confirm the intended exposure."),
          );
        else hits.push(hit);
      }
      if (!hits.length) continue;
      const hit =
        hits.length > 1
          ? {
              evidence: hits[0].evidence,
              issue: "Several possible targets in this paragraph. Select one provision to review.",
            }
          : hits[0];
      results.push(softenLightNitpicks(translateFindingTerms(doc, result(ruleId, rule, override, c, hit, tracked)), options));
    }
    if (!scope && !selection && count === results.length)
      results.push(result(ruleId, rule, override, null, null, tracked));
  }
  return results.map((row) =>
    String(row.ruleId || "").startsWith("custom:")
      ? row
      : applyGoverningLawPolicy(softenLightNitpicks(translateFindingTerms(doc, row), options), options),
  );
}

function locateAttachment(attachments, citation) {
  const file = (attachments || []).find((item) => item.id === citation?.id);
  if (!file?.text) return null;
  const start = citation.start;
  const end = citation.end;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > file.text.length || start >= end)
    return null;
  const quote = file.text.slice(start, end);
  if (citation.quote !== quote) return null;
  return { id: file.id, name: file.name, start, end, quote };
}

function spanMatches(paragraph, evidence) {
  if (!paragraph || !evidence) return false;
  const { start, end, quote } = evidence;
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

// Keep every verified regex result. AI may add findings or propose wording for
// Needs review items, but it must not drop a regex hit or overwrite a Passed match.
export function mergeFirstPass(doc, regexResults, findings = [], settings = {}) {
  const results = regexResults.map((row) => ({ ...row }));
  const baseline = analyze(doc, {
    ...defaults,
    party: settings.party || defaults.party,
    style: settings.style || defaults.style,
    jurisdiction: settings.jurisdiction || defaults.jurisdiction,
    overrides: settings.overrides || {},
    instructions: settings.instructions || "",
    context: settings.context || "",
    projectInstructions: settings.projectInstructions || "",
  });
  const passed = new Set(
    [...results, ...baseline, ...(doc.rules || [])]
      .filter((row) => ["Passed", "Fallback acceptable"].includes(row.outcome) && row.clauseId)
      .map((row) => row.clauseId),
  );
  const allowed = Array.isArray(settings.changedIds) ? new Set(settings.changedIds) : null;
  for (const raw of Array.isArray(findings) ? findings : []) {
    const clauseId = raw?.clauseId;
    if (!clauseId) continue;
    if (allowed && !allowed.has(clauseId)) continue;
    if (settings.scope && clauseId !== settings.scope) continue;
    const paragraph = doc.clauses.find((clause) => clause.id === clauseId);
    const evidence = { start: raw.start, end: raw.end, quote: raw.quote };
    if (
      settings.selection &&
      !(evidence.start < settings.selection.end && evidence.end > settings.selection.start)
    )
      continue;
    const priority = ["High", "Medium", "Low"].includes(raw.priority) ? raw.priority : "Medium";
    const title =
      typeof raw.title === "string" && raw.title.trim() ? raw.title.trim().slice(0, 200) : "AI finding";
    const reason =
      typeof raw.reason === "string" && raw.reason.trim()
        ? raw.reason.trim().slice(0, 2000)
        : "Review this language.";
    const after = typeof raw.after === "string" ? raw.after : paragraph?.text || "";
    const finding = {
      ruleId: `ai:${clauseId}:${raw.start}:${raw.end}`,
      clauseId,
      evidence,
      before: paragraph?.text ?? "",
      after,
      title,
      priority,
      rule: "AI finding",
      reason,
      fallback: typeof raw.fallback === "string" && raw.fallback !== after ? raw.fallback : null,
      escalation: "Check this AI finding before tracking.",
      source: "ai",
      promptVersion: raw.promptVersion,
    };
    const cited = locateAttachment(settings.attachments, raw.attachment);
    if (cited) finding.attachment = cited;
    else if (raw.attachment)
      finding.reason = "Cannot safely verify this attachment citation. Check the original file.";
    const verified =
      paragraph?.kind === "p" &&
      spanMatches(paragraph, evidence) &&
      after &&
      after !== paragraph.text &&
      !paragraph.nativeOnly;
    const claimed =
      claimedAdvice(paragraph?.text || "", finding.reason) ||
      claimedAdvice(paragraph?.text || "", title) ||
      claimedAdvice(paragraph?.text || "", after);
    if (typeof raw.fallback === "string" && claimedAdvice(paragraph?.text || "", raw.fallback)) finding.fallback = null;
    if (passed.has(clauseId) && verified && !claimed && !paragraph?.nativeOnly) continue;
    if (!verified || claimed) {
      results.push({
        ...finding,
        after: paragraph?.text ?? "",
        outcome: "Needs review",
        reason: paragraph?.nativeOnly
          ? "This paragraph can only be rewritten in Word."
          : claimed && verified
            ? "Cannot treat this model claim as verified. Check the original language."
            : "Cannot safely verify this source. Check the original language.",
        nativeComment: Boolean(paragraph?.nativeOnly),
      });
      continue;
    }
    results.push(translateFindingTerms(doc, { ...finding, after: adoptDefinedTerms(doc, after), outcome: "Flagged" }));
  }
  return results.map((row) =>
    String(row.ruleId || "").startsWith("custom:") ? row : translateFindingTerms(doc, row),
  );
}
