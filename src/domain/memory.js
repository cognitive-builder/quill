// Workspace-grounded Institutional Memory, Counterparty Profiles &
// Weekly Playbook Gap Report. Every count comes from recorded workspace
// history. Nothing here invents disputes, concessions, or market statistics.

import { randomUUID } from "node:crypto";
import { starterMsa, validatePlaybook } from "./playbook.js";

const DECIDED = new Set(["accepted", "tracked", "rejected", "dismissed"]);
const FALLBACK_OUTCOMES = new Set(["Fallback acceptable"]);
const SKIP_CLAUSES = new Set(["title", "intro", "signatures"]);
const CLAUSE_RULES = {
  fees: "payment",
  payment: "payment",
  p5: "payment",
  term: "renewal",
  renewal: "renewal",
  confidentiality: "confidentiality",
  rights: "ownership",
  ownership: "ownership",
  liability: "liability",
  p7: "liability",
  indemnity: "indemnity",
  cure: "cure",
  law: "law",
  amendments: "amendments",
};
const TOPIC_LABELS = {
  privacy: "Data processing",
  availability: "Service levels",
  audit: "Assurance",
  "dpa-notice": "Security incident notice",
  precedence: "Order of precedence",
  scope: "Scope of services",
};

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function normalizeKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function clip(value, max) {
  return String(value || "").trim().slice(0, max);
}

function findingsOf(doc) {
  if (Array.isArray(doc?.rules) && doc.rules.length) return doc.rules;
  return Array.isArray(doc?.findings) ? doc.findings : [];
}

export function completedReview(doc) {
  return findingsOf(doc).some((finding) => finding?.outcome && finding.outcome !== "Not run");
}

function reviewTime(doc) {
  return Date.parse(doc?.updatedAt || doc?.versions?.at(-1)?.createdAt || doc?.createdAt || "") || 0;
}

export function counterpartyName(doc) {
  return clip(doc?.settings?.providerName || doc?.matter || doc?.title || "", 160);
}

function concessionTier(finding, change) {
  if (change?.position === "Fallback" || FALLBACK_OUTCOMES.has(finding?.outcome)) return "fallback_1";
  if (finding?.outcome === "Passed" || change?.position === "Preferred") return "standard";
  if (change?.escalated || finding?.outcome === "Missing" || finding?.outcome === "Needs review") return "walk_away";
  if (finding?.outcome === "Flagged") return "fallback_2";
  return "custom";
}

function quoteOf(doc, finding, change) {
  const clauseId = finding?.clauseId || change?.clauseId || null;
  const clause = (doc.clauses || []).find((item) => item.id === clauseId);
  const evidence = finding?.evidence;
  if (clause && evidence && clause.text.slice(evidence.start, evidence.end) === evidence.quote) {
    return { clauseId, start: evidence.start, end: evidence.end, quote: evidence.quote };
  }
  const text = change?.after || change?.before || clause?.text || "";
  if (!clauseId || !text) return { clauseId, start: 0, end: 0, quote: "" };
  const source = clause?.text || text;
  const quote = source.slice(0, Math.min(source.length, 220));
  return { clauseId, start: 0, end: quote.length, quote };
}

function positionText(doc, finding, change, fallback = "") {
  const clauseId = finding?.clauseId || change?.clauseId || null;
  const clause = (doc.clauses || []).find((item) => item.id === clauseId);
  const source = change?.after || change?.before || finding?.before || clause?.text || fallback || "";
  const quote = finding?.evidence?.quote || "";
  if (quote && source.includes(quote)) {
    const sentence = source.split(/(?<=\.)\s+/).find((part) => part.includes(quote));
    if (sentence) return sentence;
  }
  return source;
}

function headingFor(doc, clauseId) {
  const clauses = doc.clauses || [];
  const index = clauses.findIndex((item) => item.id === clauseId);
  for (let i = index; i >= 0; i -= 1) {
    if (clauses[i]?.kind === "heading") return clauses[i].text.replace(/^\d+\.\s*/, "");
  }
  return clauseId || "";
}

function ruleIdForClause(clause, playbook) {
  if (CLAUSE_RULES[clause.id]) return CLAUSE_RULES[clause.id];
  const rules = playbook?.rules || [];
  const byId = rules.find((rule) => rule.id === clause.id);
  if (byId) return byId.id;
  const heading = String(clause.heading || clause.id || "").toLowerCase();
  const byName = rules.find((rule) => heading && String(rule.name || "").toLowerCase().includes(heading));
  return byName?.id || null;
}

function topicLabel(clauseId, heading) {
  return TOPIC_LABELS[clauseId] || heading || clauseId;
}

export function createMemoryStore(initial = null) {
  const now = new Date().toISOString();
  if (initial && typeof initial === "object") {
    const decisions = Array.isArray(initial.decisions)
      ? [...initial.decisions]
      : Array.isArray(initial.outcomes)
        ? [...initial.outcomes]
        : [];
    return {
      version: 2,
      counterparties: { ...(initial.counterparties || {}) },
      decisions,
      outcomes: decisions,
      edits: Array.isArray(initial.edits) ? [...initial.edits] : [],
      resets: Array.isArray(initial.resets) ? [...initial.resets] : [],
      updatedAt: initial.updatedAt || now,
    };
  }
  return {
    version: 2,
    counterparties: {},
    decisions: [],
    outcomes: [],
    edits: [],
    resets: [],
    updatedAt: now,
  };
}

export function createPlaybookCatalog(initial = null) {
  if (initial && typeof initial === "object") {
    return {
      version: 1,
      books: { ...(initial.books || {}) },
      proposals: Array.isArray(initial.proposals) ? [...initial.proposals] : [],
      updatedAt: initial.updatedAt || new Date().toISOString(),
    };
  }
  return { version: 1, books: {}, proposals: [], updatedAt: new Date().toISOString() };
}

function resetAfter(store, key) {
  const stamps = (store.resets || [])
    .filter((item) => item.counterpartyKey === key)
    .map((item) => Date.parse(item.at) || 0);
  return stamps.length ? Math.max(...stamps) : 0;
}

function extractDocDecisions(doc) {
  if (!doc?.id || !completedReview(doc)) return [];
  const name = counterpartyName(doc);
  if (!name) return [];
  const key = normalizeKey(name);
  const findings = findingsOf(doc);
  const decisions = [];
  const seen = new Set();

  for (const change of doc.changes || []) {
    if (!DECIDED.has(change.status) || !change.ruleId) continue;
    const finding = findings.find((item) => item.ruleId === change.ruleId);
    const span = quoteOf(doc, finding, change);
    const recordedAt = change.updatedAt || change.timeline?.at(-1)?.at || doc.updatedAt || doc.createdAt;
    const id = `dec-${doc.id}-${change.id}`;
    seen.add(change.ruleId);
    decisions.push({
      id,
      matterId: doc.id,
      matterTitle: doc.title,
      counterparty: name,
      counterpartyKey: key,
      ruleId: change.ruleId,
      topic: finding?.title || change.title || change.ruleId,
      decision: change.status,
      requestedPosition: clip(positionText(doc, finding, { ...change, after: "", before: change.before }, change.before), 500),
      landedPosition: clip(positionText(doc, finding, change, change.after || change.before), 500),
      concessionTier: concessionTier(finding, change),
      accepted: change.status === "accepted" || change.status === "tracked",
      ...span,
      recordedBy: change.reviewedBy || change.appliedBy || change.author || doc.owner || "Reviewer",
      recordedAt,
      source: "review_decision",
      verified: true,
    });
  }

  for (const finding of findings) {
    if (!finding?.ruleId || seen.has(finding.ruleId)) continue;
    if (finding.outcome !== "Passed" && finding.outcome !== "Fallback acceptable") continue;
    const span = quoteOf(doc, finding, null);
    decisions.push({
      id: `dec-${doc.id}-${finding.ruleId}-landing`,
      matterId: doc.id,
      matterTitle: doc.title,
      counterparty: name,
      counterpartyKey: key,
      ruleId: finding.ruleId,
      topic: finding.title || finding.ruleId,
      decision: finding.outcome === "Fallback acceptable" ? "fallback_accepted" : "standard_landed",
      requestedPosition: clip(positionText(doc, finding, null, finding.before), 500),
      landedPosition: clip(positionText(doc, finding, null, finding.before || finding.evidence?.quote), 500),
      concessionTier: concessionTier(finding, null),
      accepted: true,
      ...span,
      recordedBy: doc.owner || "Reviewer",
      recordedAt: doc.updatedAt || doc.createdAt,
      source: "review_landing",
      verified: true,
    });
  }

  for (const round of doc.rounds || []) {
    for (const ret of round.returns || []) {
      for (const issue of ret.issues || []) {
        const last = issue.decisions?.at(-1);
        if (!last || !["accept", "counter"].includes(last.decision)) continue;
        const clauseId = round.sent?.[issue.source]?.id || issue.clauseId || null;
        const clause = (doc.clauses || []).find((item) => item.id === clauseId);
        decisions.push({
          id: `dec-${doc.id}-${issue.id}-round`,
          matterId: doc.id,
          matterTitle: doc.title,
          counterparty: name,
          counterpartyKey: key,
          ruleId: issue.ruleId || clauseId || "round",
          topic: issue.name || issue.title || "Round decision",
          decision: last.decision === "accept" ? "accepted" : "countered",
          requestedPosition: clip(issue.before || clause?.text || "", 500),
          landedPosition: clip(issue.after || last.reason || clause?.text || "", 500),
          concessionTier: last.decision === "accept" ? "standard" : "custom",
          accepted: last.decision === "accept",
          clauseId,
          start: 0,
          end: Math.min((clause?.text || "").length, 220),
          quote: (clause?.text || "").slice(0, 220),
          recordedBy: last.author || doc.owner || "Reviewer",
          recordedAt: last.at || ret.createdAt || doc.updatedAt,
          source: "round_decision",
          verified: true,
        });
      }
    }
  }
  return decisions;
}

function applyEdits(decisions, profiles, edits) {
  const nextDecisions = decisions.map((item) => ({ ...item }));
  const nextProfiles = { ...profiles };
  for (const edit of edits || []) {
    if (edit.targetType === "decision") {
      const index = nextDecisions.findIndex((item) => item.id === edit.targetId);
      if (index < 0) continue;
      nextDecisions[index] = {
        ...nextDecisions[index],
        ...edit.patch,
        edited: true,
        editedBy: edit.actor,
        editedAt: edit.at,
      };
    }
    if (edit.targetType === "profile" && nextProfiles[edit.targetId]) {
      nextProfiles[edit.targetId] = {
        ...nextProfiles[edit.targetId],
        ...edit.patch,
        updatedBy: edit.actor,
        updatedAt: edit.at,
      };
    }
  }
  return { decisions: nextDecisions, counterparties: nextProfiles };
}

function profileFromDecisions(key, name, decisions, docs) {
  const related = decisions.filter((item) => item.counterpartyKey === key);
  const matters = [...new Set(related.map((item) => item.matterId))];
  const papers = (docs || []).filter((doc) => normalizeKey(counterpartyName(doc)) === key);
  const cycles = papers
    .map((doc) => {
      const start = Date.parse(doc.createdAt || "");
      const end = Date.parse(doc.lifecycle?.enteredStateAt || doc.updatedAt || "");
      if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return null;
      return Math.max(0, Math.round((end - start) / 86_400_000));
    })
    .filter((value) => value != null);
  const positions = [];
  const byRule = new Map();
  for (const decision of related) {
    const list = byRule.get(decision.ruleId) || [];
    list.push(decision);
    byRule.set(decision.ruleId, list);
  }
  for (const [ruleId, list] of byRule) {
    const latest = list.at(-1);
    positions.push({
      topic: latest.topic || ruleId,
      stance: latest.landedPosition || latest.requestedPosition,
      concessionTier: latest.concessionTier,
      confidence: "recorded",
      matterIds: [...new Set(list.map((item) => item.matterId))],
      decisionCount: list.length,
    });
  }
  return {
    key,
    name,
    preferredPaper: papers.some((doc) => doc.dealVariables?.paperOrigin === "our_paper")
      ? papers.every((doc) => doc.dealVariables?.paperOrigin === "our_paper")
        ? "our_paper"
        : "mixed"
      : papers.length
        ? "counterparty"
        : "unknown",
    typicalCycleDays: cycles.length ? Math.round(cycles.reduce((sum, n) => sum + n, 0) / cycles.length) : null,
    knownPositions: positions,
    notes: "",
    matterIds: matters,
    decisionCount: related.length,
    updatedBy: "Workspace history",
    updatedAt: related.at(-1)?.recordedAt || new Date().toISOString(),
  };
}

export function syncMemoryFromWorkspace(store, docs = [], { now = new Date() } = {}) {
  const base = createMemoryStore(store);
  const verified = (docs || []).filter((doc) => doc?.id);
  const derived = verified.flatMap(extractDocDecisions).filter((decision) => {
    const cutoff = resetAfter(base, decision.counterpartyKey);
    const at = Date.parse(decision.recordedAt || "") || 0;
    return !cutoff || at > cutoff;
  });
  const manuals = (base.decisions || []).filter((item) => item.source === "human_record");
  const merged = [];
  const seen = new Set();
  for (const decision of [...derived, ...manuals]) {
    if (seen.has(decision.id)) continue;
    const cutoff = resetAfter(base, decision.counterpartyKey);
    const at = Date.parse(decision.recordedAt || "") || 0;
    if (cutoff && at <= cutoff) continue;
    seen.add(decision.id);
    merged.push(decision);
  }
  merged.sort((a, b) => String(a.recordedAt).localeCompare(String(b.recordedAt)));
  const names = new Map();
  for (const doc of verified) {
    const name = counterpartyName(doc);
    if (name) names.set(normalizeKey(name), name);
  }
  for (const decision of merged) names.set(decision.counterpartyKey, decision.counterparty);
  const counterparties = {};
  for (const [key, name] of names) {
    const related = merged.filter((item) => item.counterpartyKey === key);
    if (!related.length && resetAfter(base, key)) continue;
    if (!related.length && !(base.edits || []).some((edit) => edit.targetType === "profile" && edit.targetId === key)) {
      if (!verified.some((doc) => normalizeKey(counterpartyName(doc)) === key && completedReview(doc))) continue;
    }
    counterparties[key] = profileFromDecisions(key, name, merged, verified);
  }
  const applied = applyEdits(merged, counterparties, base.edits);
  return {
    ...base,
    decisions: applied.decisions,
    outcomes: applied.decisions,
    counterparties: applied.counterparties,
    updatedAt: now instanceof Date ? now.toISOString() : String(now),
  };
}

function rebuildProfiles(base, decisions, docs = []) {
  const names = new Map();
  for (const doc of docs) {
    const name = counterpartyName(doc);
    if (name) names.set(normalizeKey(name), name);
  }
  for (const decision of decisions) names.set(decision.counterpartyKey, decision.counterparty);
  for (const [key, profile] of Object.entries(base.counterparties || {})) {
    if (!names.has(key) && profile?.name) names.set(key, profile.name);
  }
  const counterparties = {};
  for (const [key, name] of names) {
    if (resetAfter(base, key) && !decisions.some((item) => item.counterpartyKey === key)) continue;
    const related = decisions.filter((item) => item.counterpartyKey === key);
    if (!related.length && !(base.edits || []).some((edit) => edit.targetType === "profile" && edit.targetId === key)) {
      if (!docs.some((doc) => normalizeKey(counterpartyName(doc)) === key && completedReview(doc))) continue;
    }
    const next = profileFromDecisions(key, name, decisions, docs);
    const prev = base.counterparties?.[key];
    counterparties[key] = prev?.notes ? { ...next, notes: prev.notes, preferredPaper: prev.preferredPaper || next.preferredPaper } : next;
  }
  return applyEdits(decisions, counterparties, base.edits);
}

export function replaceMatterDecisions(store, doc) {
  const base = createMemoryStore(store);
  if (!doc?.id) return base;
  const extracted = extractDocDecisions(doc).filter((decision) => {
    const cutoff = resetAfter(base, decision.counterpartyKey);
    const at = Date.parse(decision.recordedAt || "") || 0;
    return !cutoff || at > cutoff;
  });
  const kept = (base.decisions || []).filter(
    (item) => item.matterId !== doc.id || item.source === "human_record",
  );
  const decisions = [];
  const seen = new Set();
  for (const decision of [...kept, ...extracted]) {
    if (seen.has(decision.id)) continue;
    seen.add(decision.id);
    decisions.push(decision);
  }
  const applied = rebuildProfiles(base, decisions, [doc]);
  return {
    ...base,
    decisions: applied.decisions,
    outcomes: applied.decisions,
    counterparties: applied.counterparties,
    updatedAt: new Date().toISOString(),
  };
}

export function getCounterpartyProfile(store, counterpartyName) {
  const key = normalizeKey(counterpartyName);
  return store?.counterparties?.[key] || null;
}

export function inspectMemory(store, counterpartyName) {
  const profile = getCounterpartyProfile(store, counterpartyName);
  const key = normalizeKey(counterpartyName);
  const decisions = (store?.decisions || store?.outcomes || []).filter((item) => item.counterpartyKey === key);
  const provenance = [
    ...(store?.edits || []).filter((item) => item.counterpartyKey === key || item.targetId === key),
    ...(store?.resets || []).filter((item) => item.counterpartyKey === key),
  ].sort((a, b) => String(a.at).localeCompare(String(b.at)));
  return { profile, decisions, provenance };
}

export function upsertCounterpartyProfile(store, counterpartyName, patch = {}, actor = "Reviewer") {
  const cleanName = clip(counterpartyName, 160);
  if (!cleanName) fail("Counterparty name is required.");
  const base = createMemoryStore(store);
  const key = normalizeKey(cleanName);
  const now = new Date().toISOString();
  const prev = base.counterparties[key] || {
    key,
    name: cleanName,
    preferredPaper: "unknown",
    typicalCycleDays: null,
    knownPositions: [],
    notes: "",
    matterIds: [],
    decisionCount: 0,
  };
  const nextPatch = {
    ...(patch.notes !== undefined ? { notes: clip(patch.notes, 1000) } : {}),
    ...(patch.preferredPaper !== undefined ? { preferredPaper: clip(patch.preferredPaper, 40) } : {}),
  };
  const edit = {
    id: `edit-${randomUUID().slice(0, 8)}`,
    targetType: "profile",
    targetId: key,
    counterpartyKey: key,
    patch: nextPatch,
    previous: { notes: prev.notes, preferredPaper: prev.preferredPaper },
    actor,
    at: now,
    action: "edit",
  };
  const nextProfile = {
    ...prev,
    name: cleanName,
    ...nextPatch,
    updatedBy: actor,
    updatedAt: now,
  };
  return {
    ...base,
    counterparties: { ...base.counterparties, [key]: nextProfile },
    edits: [...base.edits, edit],
    updatedAt: now,
  };
}

export function editMemoryDecision(store, decisionId, patch = {}, actor = "Reviewer") {
  const base = createMemoryStore(store);
  const current = (base.decisions || []).find((item) => item.id === decisionId);
  if (!current) fail("Memory decision not found.", 404);
  const now = new Date().toISOString();
  const nextPatch = {
    ...(patch.landedPosition !== undefined ? { landedPosition: clip(patch.landedPosition, 500) } : {}),
    ...(patch.notes !== undefined ? { notes: clip(patch.notes, 1000) } : {}),
  };
  const edit = {
    id: `edit-${randomUUID().slice(0, 8)}`,
    targetType: "decision",
    targetId: decisionId,
    counterpartyKey: current.counterpartyKey,
    patch: nextPatch,
    previous: { landedPosition: current.landedPosition, notes: current.notes || "" },
    actor,
    at: now,
    action: "edit",
  };
  const decisions = base.decisions.map((item) =>
    item.id === decisionId ? { ...item, ...nextPatch, edited: true, editedBy: actor, editedAt: now } : item,
  );
  return { ...base, decisions, outcomes: decisions, edits: [...base.edits, edit], updatedAt: now };
}

export function recordNegotiationOutcome(
  store,
  {
    counterparty,
    ruleId = "general",
    topic = "",
    requestedPosition = "",
    landedPosition = "",
    concessionTier = "standard",
    accepted = true,
    matterId = null,
    actor = "Reviewer",
  },
) {
  const base = createMemoryStore(store);
  const cleanName = clip(counterparty, 160);
  if (!cleanName) fail("Counterparty is required.");
  if (!matterId) fail("Link the decision to a verified matter.");
  const key = normalizeKey(cleanName);
  const now = new Date().toISOString();
  const outcome = {
    id: `out-${randomUUID().slice(0, 8)}`,
    matterId,
    matterTitle: matterId,
    counterpartyKey: key,
    counterparty: cleanName,
    ruleId: clip(ruleId || "general", 60),
    topic: clip(topic || ruleId, 120),
    decision: accepted ? "accepted" : "rejected",
    requestedPosition: clip(requestedPosition, 500),
    landedPosition: clip(landedPosition, 500),
    concessionTier: ["standard", "fallback_1", "fallback_2", "walk_away", "custom"].includes(concessionTier)
      ? concessionTier
      : "custom",
    accepted: Boolean(accepted),
    recordedBy: actor,
    recordedAt: now,
    source: "human_record",
    verified: true,
  };
  const decisions = [...base.decisions, outcome];
  const profile = profileFromDecisions(key, cleanName, decisions, []);
  return {
    ...base,
    counterparties: { ...base.counterparties, [key]: { ...base.counterparties[key], ...profile } },
    decisions,
    outcomes: decisions,
    updatedAt: now,
  };
}

export function resetCounterpartyMemory(store, counterpartyName, actor = "Reviewer") {
  const base = createMemoryStore(store);
  const key = normalizeKey(counterpartyName);
  const now = new Date().toISOString();
  const existed = Boolean(base.counterparties[key]) || base.decisions.some((item) => item.counterpartyKey === key);
  const nextCounterparties = { ...base.counterparties };
  delete nextCounterparties[key];
  const decisions = base.decisions.filter((item) => item.counterpartyKey !== key);
  return {
    store: {
      ...base,
      counterparties: nextCounterparties,
      decisions,
      outcomes: decisions,
      edits: base.edits.filter((item) => item.counterpartyKey !== key),
      resets: [...base.resets, { id: `reset-${randomUUID().slice(0, 8)}`, counterpartyKey: key, actor, at: now, action: "reset" }],
      updatedAt: now,
    },
    removed: existed,
  };
}

export function citationsForReview(doc, store, { ruleId, excludeMatterId } = {}) {
  const name = counterpartyName(doc);
  const key = normalizeKey(name);
  const decisions = (store?.decisions || store?.outcomes || []).filter((item) => {
    if (item.counterpartyKey !== key) return false;
    if (excludeMatterId && item.matterId === excludeMatterId) return false;
    if (ruleId && item.ruleId !== ruleId) return false;
    return item.verified !== false && item.matterId;
  });
  return decisions.slice(-5).map((item) => ({
    id: item.id,
    label: "Workspace memory",
    matterId: item.matterId,
    matterTitle: item.matterTitle,
    counterparty: item.counterparty,
    ruleId: item.ruleId,
    topic: item.topic,
    decision: item.decision,
    concessionTier: item.concessionTier,
    quote: item.quote || item.landedPosition,
    clauseId: item.clauseId || null,
    recordedAt: item.recordedAt,
    recordedBy: item.recordedBy,
    summary: `${item.counterparty}: ${item.topic} · ${item.decision.replaceAll("_", " ")} on ${item.matterTitle}`,
  }));
}

export function attachMemoryCitations(doc, store) {
  const findings = findingsOf(doc);
  const byRule = {};
  for (const finding of findings) {
    if (!finding?.ruleId) continue;
    byRule[finding.ruleId] = citationsForReview(doc, store, { ruleId: finding.ruleId, excludeMatterId: doc.id });
  }
  const changes = {};
  for (const change of doc.changes || []) {
    if (!change?.ruleId) continue;
    changes[change.id] = citationsForReview(doc, store, { ruleId: change.ruleId, excludeMatterId: doc.id });
  }
  return { findings: byRule, changes, counterparty: counterpartyName(doc) };
}

function inWindow(doc, cutoffMs, nowMs) {
  const ts = reviewTime(doc);
  if (!ts) return true;
  return ts >= cutoffMs && ts <= nowMs + 86_400_000;
}

function currentPlaybook(playbooks, catalog) {
  const released = catalog?.books?.["starter:msa"]?.releases?.at(-1)?.playbook;
  if (released) return released;
  const saved = (playbooks || []).find((item) => item?.rules || item?.playbook?.rules);
  if (saved?.rules) return saved;
  if (saved?.playbook?.rules) return saved.playbook;
  return starterMsa();
}

export function generateWeeklyPlaybookGapReport(
  docs = [],
  playbooks = [],
  memoryStore = null,
  { windowDays = 7, now = new Date(), catalog = null } = {},
) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const cutoffMs = windowDays === "all" || windowDays === 0 ? 0 : nowMs - Number(windowDays || 7) * 86_400_000;
  const playbook = currentPlaybook(playbooks, catalog);
  const knownRuleIds = new Set((playbook.rules || []).map((rule) => rule.id));
  const completed = (docs || []).filter((doc) => completedReview(doc) && inWindow(doc, cutoffMs, nowMs));

  const fallbackByRule = new Map();
  const evaluatedByRule = new Map();
  const uncovered = new Map();

  for (const doc of completed) {
    const findings = findingsOf(doc);
    for (const finding of findings) {
      if (!finding?.ruleId || !knownRuleIds.has(finding.ruleId)) continue;
      if (!finding.outcome || finding.outcome === "Not run") continue;
      const stats = evaluatedByRule.get(finding.ruleId) || { evaluated: 0, fallback: 0, passed: 0, matters: [] };
      stats.evaluated += 1;
      if (finding.outcome === "Passed") stats.passed += 1;
      const change = (doc.changes || []).find((item) => item.ruleId === finding.ruleId && DECIDED.has(item.status));
      const fallbackHit =
        FALLBACK_OUTCOMES.has(finding.outcome) ||
        (change?.position === "Fallback" && (change.status === "accepted" || change.status === "tracked"));
      if (fallbackHit) {
        stats.fallback += 1;
        stats.matters.push({
          matterId: doc.id,
          title: doc.title,
          quote: finding.evidence?.quote || finding.before || "",
          clauseId: finding.clauseId,
        });
      }
      evaluatedByRule.set(finding.ruleId, stats);
      if (fallbackHit) fallbackByRule.set(finding.ruleId, stats);
    }

    const clauses = doc.clauses || [];
    for (let i = 0; i < clauses.length; i += 1) {
      const clause = clauses[i];
      if (clause.kind !== "p" || SKIP_CLAUSES.has(clause.id) || !clause.text?.trim()) continue;
      const heading = headingFor(doc, clause.id);
      const mapped = ruleIdForClause({ ...clause, heading }, playbook);
      if (mapped && knownRuleIds.has(mapped)) continue;
      const topicId = CLAUSE_RULES[clause.id] || clause.id;
      if (knownRuleIds.has(topicId)) continue;
      const entry = uncovered.get(topicId) || {
        topicId,
        topic: topicLabel(clause.id, heading),
        papers: new Map(),
      };
      if (!entry.papers.has(doc.id)) {
        entry.papers.set(doc.id, {
          matterId: doc.id,
          title: doc.title,
          clauseId: clause.id,
          quote: clause.text.slice(0, 220),
          heading,
        });
      }
      uncovered.set(topicId, entry);
    }
  }

  const blindSpots = [...uncovered.values()]
    .filter((entry) => entry.papers.size >= 2)
    .map((entry) => {
      const evidence = [...entry.papers.values()];
      return {
        id: `blind-${entry.topicId}`,
        gapType: "blind_spot",
        ruleId: entry.topicId,
        topic: entry.topic,
        paperCount: evidence.length,
        completedReviews: completed.length,
        countLabel: `No playbook position in ${evidence.length} of ${completed.length} completed reviews`,
        evidenceMatters: evidence,
        suggestedPlaybookUpdate: `Add a playbook position for ${entry.topic}, using wording already recorded in this workspace.`,
      };
    })
    .sort((a, b) => b.paperCount - a.paperCount);

  const stalePositions = [...fallbackByRule.entries()]
    .filter(([, stats]) => stats.fallback >= 2)
    .map(([ruleId, stats]) => {
      const rule = (playbook.rules || []).find((item) => item.id === ruleId);
      return {
        id: `stale-${ruleId}`,
        gapType: "stale_position",
        ruleId,
        topic: rule?.name || ruleId,
        fallbackAccepted: stats.fallback,
        evaluated: stats.evaluated,
        passed: stats.passed,
        completedReviews: completed.length,
        countLabel: `Fallback accepted in ${stats.fallback} of ${stats.evaluated} completed reviews`,
        evidenceMatters: stats.matters,
        suggestedPlaybookUpdate: `The fallback for ${rule?.name || ruleId} is landing often in this workspace. Propose promoting the recorded fallback wording.`,
        currentStandard: rule?.ladder?.standard?.guidance || rule?.preferred || "",
        currentFallback: rule?.ladder?.fallback_1?.guidance || rule?.fallback || "",
      };
    })
    .sort((a, b) => b.fallbackAccepted - a.fallbackAccepted);

  const gaps = [...blindSpots, ...stalePositions];
  const pending = (catalog?.proposals || []).filter((item) => item.status === "proposed");
  return {
    generatedAt: new Date(nowMs).toISOString(),
    windowDays: windowDays === "all" ? "all" : Number(windowDays) || 7,
    completedReviews: completed.length,
    totalMattersAnalyzed: completed.length,
    outcomesReviewed: (memoryStore?.decisions || memoryStore?.outcomes || []).length,
    gapCount: gaps.length,
    gaps,
    blindSpots,
    stalePositions,
    pendingProposals: pending,
    playbookId: playbook.id || "starter:msa",
    playbookName: playbook.name || "MSA starter",
    playbookVersion: playbook.version || 1,
    changelog: catalog?.books?.[playbook.id || "starter:msa"]?.releases || [],
  };
}

function recordedWording(gap) {
  const quote = gap.evidenceMatters?.find((item) => item.quote)?.quote || "";
  return clip(quote, 400);
}

export function proposePlaybookUpdate(catalog, gapReport, gapId, { actor = "Owner", playbook = null } = {}) {
  const next = createPlaybookCatalog(catalog);
  const gap = (gapReport?.gaps || []).find((item) => item.id === gapId);
  if (!gap) fail("Gap not found in the current report.", 404);
  if (next.proposals.some((item) => item.gapId === gapId && item.status === "proposed")) {
    fail("A proposal for this gap is already waiting for owner approval.", 409);
  }
  const book = playbook || currentPlaybook([], next);
  const wording = recordedWording(gap);
  let diff;
  if (gap.gapType === "blind_spot") {
    diff = {
      action: "add_rule",
      ruleId: `pb:${gap.ruleId}`.slice(0, 80),
      before: null,
      after: {
        id: `pb:${gap.ruleId}`.slice(0, 80),
        name: gap.topic,
        instruction: `Check ${gap.topic.toLowerCase()} against the position recorded in this workspace.`,
        preferred: wording,
        fallback: "",
        unacceptable: [],
        priority: "Medium",
        escalation: `Ask counsel to review ${gap.topic.toLowerCase()} wording.`,
      },
    };
  } else {
    const rule = (book.rules || []).find((item) => item.id === gap.ruleId);
    if (!rule) fail("Playbook rule not found.", 404);
    diff = {
      action: "promote_fallback",
      ruleId: rule.id,
      before: {
        preferred: rule.preferred || rule.ladder?.standard?.guidance || "",
        fallback: rule.fallback || rule.ladder?.fallback_1?.guidance || "",
        standardGuidance: rule.ladder?.standard?.guidance || "",
      },
      after: {
        preferred: rule.fallback || rule.ladder?.fallback_1?.guidance || wording,
        fallback: rule.fallback || rule.ladder?.fallback_1?.guidance || wording,
        standardGuidance: rule.ladder?.fallback_1?.guidance || rule.fallback || wording,
      },
    };
  }
  const proposal = {
    id: `prop-${randomUUID().slice(0, 8)}`,
    gapId,
    gapType: gap.gapType,
    topic: gap.topic,
    countLabel: gap.countLabel,
    status: "proposed",
    diff,
    proposedBy: actor,
    proposedAt: new Date().toISOString(),
    playbookId: book.id || "starter:msa",
    fromVersion: book.version || 1,
  };
  return { ...next, proposals: [...next.proposals, proposal], updatedAt: proposal.proposedAt };
}

function applyDiff(playbook, diff) {
  const book = validatePlaybook(playbook);
  if (diff.action === "add_rule") {
    if (book.rules.some((rule) => rule.id === diff.after.id || rule.name === diff.after.name)) return book;
    return validatePlaybook({ ...book, rules: [...book.rules, diff.after] });
  }
  return validatePlaybook({
    ...book,
    rules: book.rules.map((rule) => {
      if (rule.id !== diff.ruleId) return rule;
      const ladder = rule.ladder
        ? {
            ...rule.ladder,
            standard: {
              ...rule.ladder.standard,
              guidance: diff.after.standardGuidance || rule.ladder.standard.guidance,
              modelWording: diff.after.preferred || rule.ladder.standard.modelWording,
            },
          }
        : rule.ladder;
      return {
        ...rule,
        preferred: diff.after.preferred || rule.preferred,
        fallback: diff.after.fallback || rule.fallback,
        ...(ladder ? { ladder } : {}),
      };
    }),
  });
}

export function decidePlaybookProposal(catalog, proposalId, { approve, actor = "Owner", playbook = null } = {}) {
  const next = createPlaybookCatalog(catalog);
  const index = next.proposals.findIndex((item) => item.id === proposalId);
  if (index < 0) fail("Proposal not found.", 404);
  const proposal = next.proposals[index];
  if (proposal.status !== "proposed") fail("This proposal has already been decided.", 409);
  const now = new Date().toISOString();
  if (!approve) {
    next.proposals[index] = { ...proposal, status: "rejected", decidedBy: actor, decidedAt: now };
    return { catalog: { ...next, updatedAt: now }, playbook: null, release: null };
  }
  const current = playbook || currentPlaybook([], next);
  const updated = applyDiff({ ...current, version: current.version || 1 }, proposal.diff);
  const version = (current.version || 1) + 1;
  const released = { ...updated, id: current.id || "starter:msa", name: current.name || "MSA starter", version };
  const release = {
    version,
    label: `New in v${version}`,
    playbook: released,
    summary: proposal.diff.action === "add_rule"
      ? `Added ${proposal.topic} from recorded workspace reviews.`
      : `Updated ${proposal.topic} after fallback landings recorded in this workspace.`,
    proposalId: proposal.id,
    approvedBy: actor,
    approvedAt: now,
    diff: proposal.diff,
  };
  const bookId = released.id;
  const prior = next.books[bookId] || {
    id: bookId,
    name: released.name,
    releases: [{ version: current.version || 1, label: `v${current.version || 1}`, playbook: current, approvedAt: now, approvedBy: "Quill" }],
  };
  next.books[bookId] = { ...prior, currentVersion: version, releases: [...prior.releases, release] };
  next.proposals[index] = { ...proposal, status: "approved", decidedBy: actor, decidedAt: now, toVersion: version };
  return { catalog: { ...next, updatedAt: now }, playbook: released, release };
}

export function workspacePlaybook(catalog, playbookId = "starter:msa") {
  const book = catalog?.books?.[playbookId];
  return book?.releases?.at(-1)?.playbook || null;
}

export function playbookReleasesForLibrary(catalog, starters = []) {
  const extras = [];
  for (const starter of starters) {
    const released = workspacePlaybook(catalog, starter.id);
    if (!released || released.version === starter.version) continue;
    extras.push({
      id: starter.id,
      name: starter.name,
      version: released.version,
      kind: released.kind,
      starter: true,
      playbook: released,
      settings: { playbookId: starter.id, playbook: released },
      author: catalog.books[starter.id].releases.at(-1).approvedBy,
      createdAt: catalog.books[starter.id].releases.at(-1).approvedAt,
      changelog: catalog.books[starter.id].releases,
    });
  }
  return extras;
}
