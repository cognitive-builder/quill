import { claimedAdvice } from "./brief.js";
import { adoptDefinedTerms } from "./consistency.js";
import { scoreDocumentRisk } from "./risk.js";
import { analyze, defaults } from "./review.js";
import {
  evaluatePlaybook,
  resolvePlaybook,
  starterMsa,
  usesRegexEngine,
  validatePlaybook,
} from "./playbook.js";
import { clauseRewriteSchema, commentDraftSchema, redlineReviewSchema, validateSchema } from "./model.js";
import {
  CLAUSE_REWRITE_VERSION,
  COMMENT_DRAFT_VERSION,
  REDLINE_REVIEW_VERSION,
  clauseRewriteSystem,
  commentDraftSystem,
  redlineReviewSystem,
} from "./prompts.js";

const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const text = (value, max = 100000) => typeof value === "string" && value.length <= max;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

const normalize = (value) =>
  String(value || "")
    .trim()
    .replace(/\s+/g, " ")
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .toLowerCase();

export const COMMENT_STYLES = {
  internal: "Internal risk",
  client: "Client explanation",
  counterparty: "Counterparty negotiation",
};

const MSA_INSERT = {
  payment: "Client shall pay all undisputed invoices within thirty (30) days of receipt.",
  renewal:
    "This Agreement shall automatically renew for successive one-year terms unless either party provides written notice of non-renewal at least thirty (30) days before the end of the current term.",
  confidentiality:
    "Each party shall protect the confidential information of the other. These obligations shall survive termination for a period of three (3) years.",
  ownership:
    "All rights, title, and interest in the deliverables shall transfer to Client upon full payment. Each party retains all rights in materials it owned prior to this Agreement.",
  liability:
    "Each party’s aggregate liability under this Agreement shall not exceed the fees paid in the twelve (12) months preceding the event giving rise to the claim.",
  indemnity:
    "Each party shall defend and indemnify the other party against third-party claims resulting from its own breach of this Agreement. The indemnified party shall promptly notify the indemnifying party of any such claim.",
  cure: "Either party may terminate this Agreement for material breach if the breaching party fails to cure such breach within thirty (30) days after written notice.",
  law: "This Agreement shall be governed by the laws of the State of New York without regard to its conflict of laws principles.",
  amendments: "Any amendment must be in writing and signed by both parties.",
};

export function activePlaybook(doc, saved = []) {
  try {
    return resolvePlaybook(doc.settings || {}, saved);
  } catch {
    return doc.settings?.playbook ? validatePlaybook(doc.settings.playbook) : starterMsa();
  }
}

function bookOf(doc, playbook) {
  if (playbook) return validatePlaybook(playbook);
  return activePlaybook(doc);
}

function scopedDoc(text, clauseId = "p") {
  return { clauses: [{ id: clauseId, kind: "p", text }], changes: [], comments: [] };
}

function playbookHits(text, playbook, settings = {}) {
  const book = validatePlaybook(playbook);
  if (usesRegexEngine(book)) {
    return analyze(scopedDoc(text), { ...defaults, ...settings, playbook: book }).filter(
      (row) => row.clauseId && row.outcome !== "No supported match",
    );
  }
  return evaluatePlaybook(scopedDoc(text), book, settings).filter((row) => row.clauseId);
}

function rank(outcome) {
  return (
    {
      Passed: 4,
      "Fallback acceptable": 3,
      Pending: 2,
      Flagged: 1,
      "Needs review": 0,
      Missing: 0,
      "No supported match": 0,
    }[outcome] ?? 0
  );
}

function bestHit(hits) {
  return [...hits].sort((a, b) => rank(b.outcome) - rank(a.outcome) || String(a.ruleId).localeCompare(b.ruleId))[0];
}

export function insertionText(rule, settings = {}) {
  if (rule?.preferred?.trim()) return rule.preferred.trim();
  if (rule?.id && MSA_INSERT[rule.id]) {
    if (rule.id === "law" && settings.jurisdiction)
      return MSA_INSERT.law.replace("New York", settings.jurisdiction);
    return MSA_INSERT[rule.id];
  }
  const name = rule?.name || "this term";
  return `The parties shall address ${name} in a written clause before signing.`;
}

export function missingPlaybookTerms(doc, playbook, settings = doc.settings || {}) {
  const book = bookOf(doc, playbook);
  if (usesRegexEngine(book)) {
    return analyze(doc, { ...defaults, ...settings, playbook: book })
      .filter((row) => row.outcome === "No supported match")
      .map((row) => {
        const rule = book.rules.find((item) => item.id === row.ruleId) || { id: row.ruleId, name: row.title };
        return {
          id: `${row.ruleId}::missing`,
          ruleId: row.ruleId,
          title: row.title,
          outcome: "Missing",
          reason: "No matching language found for this playbook rule. A miss is a lead, not proof the term is absent.",
          insertion: adoptDefinedTerms(doc, insertionText(rule, settings)),
          priority: row.priority,
        };
      });
  }
  return evaluatePlaybook(doc, book, settings)
    .filter((row) => row.outcome === "Missing")
    .map((row) => {
      const rule = book.rules.find((item) => item.id === row.ruleId);
      return {
        id: row.id,
        ruleId: row.ruleId,
        title: row.title,
        outcome: "Missing",
        reason: row.reason,
        insertion: adoptDefinedTerms(doc, insertionText(rule, settings)),
        priority: row.priority,
      };
    });
}

function trackedItems(doc) {
  return (doc.changes || [])
    .filter((change) => change.status === "tracked")
    .map((change) => {
      const clause = doc.clauses.find((row) => row.id === change.clauseId);
      return {
        id: change.id,
        source: "tracked",
        changeId: change.id,
        clauseId: change.clauseId,
        title: change.title || "Tracked change",
        author: change.author,
        before: change.before,
        after: change.after,
        nativeOnly: Boolean(clause?.nativeOnly || change.nativeOnly),
      };
    });
}

function returnItems(doc) {
  const round = doc.rounds?.at(-1);
  const result = round?.returns?.at(-1);
  if (!result) return [];
  return (result.issues || []).map((issue) => {
    const sent = round.sent[issue.source];
    const row = result.rows[issue.target];
    const clauseId = issue.decisions.at(-1)?.clauseId || sent?.id || null;
    const clause = clauseId ? doc.clauses.find((item) => item.id === clauseId) : null;
    return {
      id: issue.id,
      source: "return",
      issueId: issue.id,
      clauseId,
      title: issue.tags.join(" · ") || "Returned change",
      author: result.name,
      before: sent?.text ?? "",
      after: row?.text ?? "",
      nativeOnly: Boolean(row?.nativeOnly || clause?.nativeOnly),
      decided: Boolean(issue.decisions.at(-1) && issue.decisions.at(-1).decision !== "escalate"),
    };
  });
}

export function listRedlines(doc, source = "auto") {
  const tracked = trackedItems(doc);
  const returned = returnItems(doc);
  if (source === "tracked") return tracked;
  if (source === "return") return returned;
  return returned.length ? returned : tracked;
}

function formattingOnly(before, after) {
  return Boolean(before || after) && normalize(before) === normalize(after);
}

export function recommendRedline(item, doc, playbook, settings = doc.settings || {}) {
  const book = bookOf(doc, playbook);
  if (item.nativeOnly) {
    return {
      ...item,
      covered: false,
      recommendation: null,
      action: null,
      reason: "This revision needs review in Word.",
      reviseAfter: null,
    };
  }
  if (formattingOnly(item.before, item.after)) {
    return {
      ...item,
      covered: false,
      recommendation: null,
      action: null,
      reason: "Formatting-only or unmatched redline. No automatic action.",
      reviseAfter: null,
    };
  }
  const beforeHits = item.before ? playbookHits(item.before, book, settings) : [];
  const afterHits = item.after ? playbookHits(item.after, book, settings) : [];
  const liveClause = item.clauseId ? doc.clauses.find((clause) => clause.id === item.clauseId) : null;
  const liveHits = liveClause?.text ? playbookHits(liveClause.text, book, settings) : [];
  if (!beforeHits.length && afterHits.length && !liveHits.length) {
    return {
      ...item,
      covered: false,
      recommendation: null,
      action: null,
      reason: "No playbook rule covers this redline. Listed only.",
      reviseAfter: null,
    };
  }
  if (!beforeHits.length && !afterHits.length) {
    return {
      ...item,
      covered: false,
      recommendation: null,
      action: null,
      reason: "No playbook rule covers this redline. Listed only.",
      reviseAfter: null,
    };
  }
  const after = bestHit(afterHits);
  const before = bestHit(beforeHits);
  if (after && ["Passed", "Fallback acceptable"].includes(after.outcome)) {
    return {
      ...item,
      covered: true,
      ruleId: after.ruleId,
      recommendation: "Accept",
      action: "Accept",
      reason: after.reason || "The redlined wording meets the active playbook.",
      reviseAfter: null,
    };
  }
  if (after?.outcome === "Needs review" || before?.outcome === "Needs review") {
    return {
      ...item,
      covered: true,
      ruleId: after?.ruleId || before?.ruleId,
      recommendation: null,
      action: null,
      reason: "The playbook cannot safely judge this redline. Needs review.",
      reviseAfter: null,
    };
  }
  const preferred = after?.after && after.after !== item.after ? after.after : before?.after;
  if (preferred && preferred !== item.after) {
    return {
      ...item,
      covered: true,
      ruleId: after?.ruleId || before?.ruleId,
      recommendation: "Revise",
      action: "Revise",
      reason: after?.reason || "The redline weakens the playbook position. Revise from the current accepted text.",
      reviseAfter: preferred,
    };
  }
  return {
    ...item,
    covered: true,
    ruleId: after?.ruleId || before?.ruleId,
    recommendation: "Reject",
    action: "Reject",
    reason: after?.reason || "The redline does not meet the active playbook.",
    reviseAfter: item.before || null,
  };
}

export function summarizeRedlines(doc, { source = "auto", playbook, settings, ai } = {}) {
  const book = bookOf(doc, playbook);
  const items = listRedlines(doc, source).map((item) => recommendRedline(item, doc, book, settings || doc.settings));
  const covered = items.filter((item) => item.covered).length;
  const uncovered = items.filter((item) => !item.covered).length;
  const recommended = items.filter((item) => item.recommendation).length;
  let summary = items.length
    ? `${items.length} redline${items.length === 1 ? "" : "s"} · ${covered} covered by the playbook · ${uncovered} uncovered · ${recommended} recommendation${recommended === 1 ? "" : "s"}. No decision is applied automatically.`
    : "No tracked or returned redlines to summarize.";
  if (ai?.summary && text(ai.summary, 2000) && ai.summary.trim() && !claimedAdvice("", ai.summary))
    summary = ai.summary.trim();
  const merged = items.map((item) => {
    const extra = (ai?.items || []).find((row) => row.id === item.id);
    if (!extra || !item.covered || item.nativeOnly || item.recommendation == null) return item;
    if (
      claimedAdvice(item.after || item.before || "", extra.reason || "") ||
      claimedAdvice(item.after || item.before || "", extra.reviseAfter || "")
    )
      return item;
    const recommendation = ["Accept", "Reject", "Revise"].includes(extra.recommendation)
      ? extra.recommendation
      : item.recommendation;
    return {
      ...item,
      recommendation,
      action: recommendation,
      reason: text(extra.reason, 2000) && extra.reason.trim() ? extra.reason.trim() : item.reason,
      reviseAfter:
        recommendation === "Revise" && text(extra.reviseAfter, 100000) && extra.reviseAfter !== item.after
          ? extra.reviseAfter
          : item.reviseAfter,
      promptVersion: extra.promptVersion || item.promptVersion,
    };
  });
  return {
    source: source === "auto" ? (returnItems(doc).length ? "return" : "tracked") : source,
    playbookId: book.id,
    playbookName: book.name,
    summary,
    items: merged,
    createdAt: now(),
    revision: doc.revision,
    promptVersion: ai?.promptVersion || null,
  };
}

export function visibleThreads(doc, clauseId, audience) {
  return (doc.comments || []).filter((thread) => {
    if (clauseId && thread.clauseId !== clauseId) return false;
    if (audience === "counterparty") return thread.audience === "external" || thread.audience === "word";
    return true;
  });
}

function threadTexts(threads) {
  return threads.flatMap((thread) => [thread, ...(thread.replies || [])].map((note) => note.text).filter(Boolean));
}

function noteAudience(note, thread) {
  return note?.audience || thread?.audience || "internal";
}

function internalNotes(doc) {
  const notes = [];
  for (const thread of doc.comments || []) {
    if (noteAudience(thread) === "internal" && thread.text) notes.push(thread.text);
    for (const reply of thread.replies || []) {
      if (noteAudience(reply, thread) === "internal" && reply.text) notes.push(reply.text);
    }
  }
  return notes;
}

const tokenStop = new Set(
  "please confirm clause internal workspace should liability agreement parties provider client".split(" "),
);

function distinctiveTokens(text) {
  const spaced = String(text || "")
    .replace(/([A-Za-z])(\d)/g, "$1 $2")
    .replace(/(\d)([A-Za-z])/g, "$1 $2");
  const words = (spaced.match(/[A-Za-z]{5,}/g) || [])
    .map((token) => token.toLowerCase())
    .filter((token) => !tokenStop.has(token));
  const digits = spaced.match(/\d{3,}/g) || [];
  return [...words, ...digits];
}

function hasDistinctiveToken(textValue, token) {
  if (/^\d+$/.test(token)) return String(textValue || "").includes(token);
  return new RegExp(`(?:^|[^A-Za-z0-9])${token}(?:$|[^A-Za-z0-9])`, "i").test(String(textValue || ""));
}

export function leaksInternal(textValue, doc) {
  const next = String(textValue || "");
  for (const note of internalNotes(doc)) {
    if (note && next.includes(note)) return true;
    for (const token of distinctiveTokens(note)) {
      if (hasDistinctiveToken(next, token)) return true;
    }
  }
  return false;
}

export function scrubInternal(textValue, doc) {
  let next = String(textValue || "");
  for (const note of internalNotes(doc)) {
    if (note) next = next.split(note).join("");
  }
  return next.replace(/\n{3,}/g, "\n\n").trim();
}

export function draftComment(doc, { clauseId, style = "internal", playbook } = {}) {
  const clause = doc.clauses.find((row) => row.id === clauseId);
  if (!clause) fail("Choose a paragraph to draft a comment.");
  const kind = COMMENT_STYLES[style] ? style : "internal";
  const audience = kind === "counterparty" ? "external" : "internal";
  const book = bookOf(doc, playbook);
  const rule = book.rules.find((item) => {
    const hits = playbookHits(clause.text, book, doc.settings);
    return hits.some((hit) => hit.ruleId === item.id);
  });
  const threads = visibleThreads(doc, clauseId, kind === "counterparty" ? "counterparty" : "internal").map((thread) => ({
    ...thread,
    replies: (thread.replies || []).filter(
      (reply) => kind !== "counterparty" || ["external", "word"].includes(reply.audience),
    ),
  }));
  const notes = threadTexts(threads);
  let draft = "";
  if (kind === "internal") {
    draft = `Internal risk · ${rule?.name || "Clause"}: ${clause.text.slice(0, 280)}`;
    if (notes.length) draft += `\nWorkspace notes: ${notes.join(" · ")}`;
    if (rule?.comments?.internal) draft += `\n${rule.comments.internal}`;
  } else if (kind === "client") {
    draft = `Client explanation · ${rule?.name || "Clause"}: this paragraph currently reads “${clause.text.slice(0, 220)}”.`;
    if (rule?.instruction) draft += ` Playbook: ${rule.instruction}`;
  } else {
    draft =
      rule?.comments?.counterparty?.trim() ||
      `Please confirm the wording of this clause: “${clause.text.slice(0, 220)}”.`;
    const outward = notes.filter(Boolean);
    if (outward.length) draft += `\n${outward.join(" · ")}`;
    draft = scrubInternal(draft, doc);
  }
  if (kind === "counterparty") draft = scrubInternal(draft, doc);
  return {
    clauseId,
    style: kind,
    label: COMMENT_STYLES[kind],
    audience,
    text: draft.slice(0, 5000),
  };
}

export function rewriteAfter(clause, instruction, aiAfter) {
  if (aiAfter && text(aiAfter) && aiAfter !== clause.text && !claimedAdvice(clause.text, aiAfter)) return aiAfter;
  const ask = String(instruction || "").trim();
  if (!ask) fail("Write a short rewrite instruction.");
  if (/mutual/i.test(ask) && /indemnif/i.test(clause.text)) {
    return clause.text
      .replace(/^Client shall defend and indemnify Provider/i, "Each party shall defend and indemnify the other party")
      .replace(/Client['’]s breach/i, "its own breach");
  }
  if (clause.text.includes(ask)) fail("The instruction is already in this paragraph.");
  return `${clause.text} ${ask}`.replace(/\s+/g, " ").trim();
}

export function applyRedlineReview(doc, review) {
  doc.redlineReview = review;
  return `Summarized ${review.items.length} redline${review.items.length === 1 ? "" : "s"}`;
}

function insertIndex(doc, afterClauseId) {
  if (afterClauseId) {
    const at = doc.clauses.findIndex((clause) => clause.id === afterClauseId);
    if (at >= 0) return at + 1;
  }
  const signatures = doc.clauses.findIndex((clause) => /signature/i.test(clause.text) && clause.kind !== "p");
  if (signatures > 0) return signatures;
  const lastHeading = [...doc.clauses].reverse().find((clause) => clause.kind === "heading");
  if (lastHeading) return doc.clauses.findIndex((clause) => clause.id === lastHeading.id) + 1;
  return doc.clauses.length;
}

export function insertMissingClause(doc, action, author, version) {
  if (doc.clauses.some((clause) => clause.nativeOnly) || doc.changes.some((change) => change.nativeOnly))
    fail("Review this document in Word.", 409);
  const playbook = bookOf(doc, action.playbook);
  let finding;
  if (action.hintId) {
    const hints = scoreDocumentRisk(doc, {
      playbook,
      attachments: action.attachments || [],
      dealContext: action.dealContext || "",
    }).missingClauseHints;
    const hint = hints.find((row) => row.id === action.hintId);
    if (!hint?.proposedInsert) fail("No fact-inferred missing clause matches this insertion.");
    finding = {
      id: hint.id,
      ruleId: hint.ruleId,
      title: hint.title,
      reason: hint.reason,
      insertion: hint.proposedInsert,
      priority: hint.priority,
    };
  } else {
    const missing = missingPlaybookTerms(doc, playbook, doc.settings);
    finding = missing.find((row) => row.ruleId === action.ruleId) || missing.find((row) => row.id === action.id);
    if (!finding) fail("No missing playbook term matches this insertion.");
  }
  const drafted = action.hintId
    ? finding.insertion
    : text(action.after, 100000) && action.after.trim()
      ? action.after.trim()
      : finding.insertion;
  const after = adoptDefinedTerms(doc, drafted);
  if (!after) fail("Provide insertion wording.");
  const occupied = doc.changes.some(
    (change) => ["tracked", "proposed"].includes(change.status) && change.after === after && change.before === "",
  );
  if (occupied) fail("This missing clause is already proposed.", 409);
  const id = uuid();
  const index = insertIndex(doc, action.afterClauseId);
  doc.clauses.splice(index, 0, { id, kind: "p", text: "", pendingInsert: true });
  const change = {
    id: uuid(),
    clauseId: id,
    ruleId: finding.ruleId,
    title: `Insert ${finding.title}`,
    priority: finding.priority || "Medium",
    reason: finding.reason,
    author: "Quill",
    source: "manual",
    origin: "playbook",
    before: "",
    after,
    status: "proposed",
    position: "Preferred",
    preferredAfter: after,
    proposedBy: author,
    revision: version,
    createdAt: now(),
    evidence: { start: 0, end: 0, quote: "" },
    span: { start: 0, end: 0, quote: "", replacement: after },
    timeline: [{ event: "Proposed", author: "Quill", revision: version, detail: finding.title, at: now() }],
  };
  doc.changes.unshift(change);
  const rule = (doc.rules || []).find((row) => row.ruleId === finding.ruleId && (!row.clauseId || row.outcome === "Missing" || row.outcome === "No supported match"));
  if (rule) {
    rule.outcome = "Pending";
    rule.clauseId = id;
    rule.changeId = change.id;
    rule.after = after;
    rule.before = "";
  } else {
    doc.rules = [
      ...(doc.rules || []),
      {
        id: finding.id,
        ruleId: finding.ruleId,
        clauseId: id,
        changeId: change.id,
        outcome: "Pending",
        title: finding.title,
        reason: finding.reason,
        before: "",
        after,
        priority: finding.priority || "Medium",
        source: "playbook",
        revision: version,
      },
    ];
  }
  return `Proposed insertion · ${finding.title}`;
}

export function applyRewrite(doc, action, author, version, aiAfter) {
  const paragraph = doc.clauses.find((clause) => clause.id === action.clauseId);
  if (!paragraph) fail("Choose a paragraph to rewrite.");
  if (paragraph.nativeOnly) fail("Review this paragraph in Word.", 409);
  if (paragraph.kind !== "p") fail("Rewrite a body paragraph.");
  const live = doc.changes.find((change) => change.clauseId === paragraph.id && ["tracked", "proposed"].includes(change.status));
  if (live?.status === "tracked") fail("Accept or reject this change before rewriting.", 409);
  if (live?.escalated || live?.conflict) fail("Resolve the existing revision in this paragraph first.", 409);
  const after = adoptDefinedTerms(doc, rewriteAfter(paragraph, action.instruction, aiAfter || action.after));
  if (!after || after === paragraph.text) fail("Change some text before proposing.");
  const change = {
    ...live,
    id: live?.id || uuid(),
    title: "Rewritten clause",
    priority: live?.priority || "Medium",
    source: "manual",
    origin: live?.origin || "manual",
    before: paragraph.text,
    after,
    author,
    clauseId: paragraph.id,
    status: "proposed",
    position: "Custom",
    span: { start: 0, end: paragraph.text.length, quote: paragraph.text, replacement: after },
    evidence: { start: 0, end: paragraph.text.length, quote: paragraph.text },
    revision: version,
    proposedBy: author,
    createdAt: live?.createdAt || now(),
    reason: action.instruction || "Rewritten from a reviewer instruction.",
    timeline: [
      ...(live?.timeline || []),
      { event: live ? "Edited" : "Proposed", author, revision: version, detail: "Rewrite", at: now() },
    ],
  };
  if (live) Object.assign(live, change);
  else doc.changes.unshift(change);
  return "Proposed rewrite";
}

export function applyRevise(doc, action, author, version) {
  const item = doc.redlineReview?.items?.find((row) => row.id === action.id);
  const change = doc.changes.find((row) => row.id === (action.changeId || item?.changeId || action.id));
  if (!change || change.status !== "tracked") fail("Choose a tracked redline to revise.");
  const paragraph = doc.clauses.find((clause) => clause.id === change.clauseId);
  if (!paragraph) fail("This paragraph is no longer available.");
  if (paragraph.nativeOnly || change.nativeOnly) fail("This revision needs a decision in Word.", 409);
  if (change.escalated || change.conflict) fail("Resolve the owner's approval request or conflict first.", 409);
  const after =
    (text(action.after, 100000) && action.after !== paragraph.text && action.after) ||
    item?.reviseAfter ||
    change.before;
  if (!after || after === paragraph.text) fail("Revise wording must differ from the current accepted text.");
  change.undo = { status: change.status, revision: version };
  change.status = "rejected";
  change.reviewedBy = author;
  change.updatedAt = now();
  change.timeline = [
    ...(change.timeline || []),
    { event: "Rejected", author, revision: version, detail: "Revise", at: now() },
  ];
  const proposal = {
    id: uuid(),
    clauseId: paragraph.id,
    title: `Revise · ${change.title}`,
    priority: change.priority || "Medium",
    reason: action.reason || item?.reason || "Revised from the current accepted text.",
    author,
    source: "manual",
    origin: "manual",
    before: paragraph.text,
    after,
    status: "proposed",
    position: "Custom",
    proposedBy: author,
    revision: version,
    createdAt: now(),
    evidence: { start: 0, end: paragraph.text.length, quote: paragraph.text },
    span: { start: 0, end: paragraph.text.length, quote: paragraph.text, replacement: after },
    timeline: [{ event: "Proposed", author, revision: version, detail: "Revise", at: now() }],
  };
  doc.changes.unshift(proposal);
  if (item) {
    item.revised = true;
    item.proposalId = proposal.id;
  }
  return `Revised · ${change.title}`;
}

export function redlinePayload(doc, review, playbook) {
  return {
    task: "redline-review",
    playbook: { id: playbook.id, name: playbook.name, rules: playbook.rules },
    items: review.items.map(({ id, clauseId, before, after, title, nativeOnly, covered, recommendation }) => ({
      id,
      clauseId,
      before,
      after,
      title,
      nativeOnly,
      covered,
      recommendation,
    })),
    clauses: doc.clauses.map(({ id, kind, text, nativeOnly }) => ({
      id,
      kind,
      text,
      ...(nativeOnly && { nativeOnly: true }),
    })),
  };
}

export async function collectRedlineAi(doc, review, playbook, { enabled, complete } = {}) {
  if (!enabled || !complete) return null;
  try {
    const raw = await complete({
      system: redlineReviewSystem,
      input: JSON.stringify(redlinePayload(doc, review, playbook)),
      schema: redlineReviewSchema,
    });
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    for (const item of parsed?.items || []) {
      if (item && item.recommendation == null) delete item.recommendation;
      if (item && item.reviseAfter == null) delete item.reviseAfter;
      if (item && item.reason == null) delete item.reason;
    }
    const output = validateSchema(redlineReviewSchema, parsed);
    return {
      summary: output.summary,
      items: (output.items || []).map((item) => ({ ...item, promptVersion: REDLINE_REVIEW_VERSION })),
      promptVersion: REDLINE_REVIEW_VERSION,
    };
  } catch {
    return null;
  }
}

export async function collectRewriteAi(doc, action, { enabled, complete } = {}) {
  const clause = doc.clauses.find((row) => row.id === action.clauseId);
  if (!enabled || !complete || !clause) return null;
  try {
    const raw = await complete({
      system: clauseRewriteSystem,
      input: JSON.stringify({
        task: "clause-rewrite",
        instruction: action.instruction || "",
        clause: { id: clause.id, text: clause.text, nativeOnly: Boolean(clause.nativeOnly) },
      }),
      schema: clauseRewriteSchema,
    });
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const output = validateSchema(clauseRewriteSchema, parsed);
    if (claimedAdvice(clause.text, output.reason) || claimedAdvice(clause.text, output.after)) return null;
    return { after: output.after, reason: output.reason, promptVersion: CLAUSE_REWRITE_VERSION };
  } catch {
    return null;
  }
}

export function commentDraftPayload(doc, { clauseId, style }) {
  const clause = doc.clauses.find((row) => row.id === clauseId);
  const counterparty = style === "counterparty";
  const threads = visibleThreads(doc, clauseId, counterparty ? "counterparty" : "internal").map((thread) => ({
    audience: thread.audience || "internal",
    text: thread.text,
    replies: (thread.replies || [])
      .filter((reply) => !counterparty || ["external", "word"].includes(reply.audience))
      .map((reply) => ({ audience: reply.audience || "internal", text: reply.text })),
  }));
  return {
    task: "comment-draft",
    style,
    audience: counterparty ? "external" : "internal",
    clause: clause ? { id: clause.id, text: clause.text } : null,
    threads,
  };
}

export async function collectCommentDraft(doc, action, { enabled, complete, playbook } = {}) {
  const local = draftComment(doc, { ...action, playbook });
  if (!enabled || !complete) return local;
  try {
    const raw = await complete({
      system: commentDraftSystem,
      input: JSON.stringify(commentDraftPayload(doc, action)),
      schema: commentDraftSchema,
    });
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    const output = validateSchema(commentDraftSchema, parsed);
    let textValue = output.text.trim();
    if (local.audience === "external") {
      textValue = scrubInternal(textValue, doc);
      if (leaksInternal(textValue, doc)) return local;
    }
    if (!textValue) return local;
    const clause = doc.clauses.find((row) => row.id === action.clauseId);
    if (claimedAdvice(`${local.text}\n${clause?.text || ""}`, textValue)) return local;
    return {
      ...local,
      text: textValue.slice(0, 5000),
      audience: local.audience,
      promptVersion: COMMENT_DRAFT_VERSION,
    };
  } catch {
    return local;
  }
}

export function issueListText(review) {
  const lines = [review.summary, ""];
  for (const item of review.items || []) {
    lines.push(`${item.title} · ${item.clauseId || "unplaced"}`);
    lines.push(`Before: ${item.before || "—"}`);
    lines.push(`After: ${item.after || "—"}`);
    lines.push(
      item.recommendation
        ? `Recommendation: ${item.recommendation} (not applied)`
        : "Recommendation: none · uncovered or needs review",
    );
    if (item.reason) lines.push(item.reason);
    lines.push("");
  }
  return lines.join("\n");
}
