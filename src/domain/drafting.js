// Deterministic drafting-canvas helpers. Context chips, mention parsing,
// copilot intents, and open-diff navigation all work with AI unset.
// Recorded matter fields only — never invent market, ROI, or dispute facts.

import { missingPlaybookTerms } from "./redlines.js";
import { currentlyWithLabel, normalizeLifecycle, STATE_LABELS } from "./lifecycle.js";

const OPEN = new Set(["tracked", "proposed"]);

export const DRAFTING_LOCALE = "EN-US";

const ASK = /^(?:ask|what|when|who|where|which|why|how|does|do|is|are|can|could|should)\b/i;
const COMMENT = /\b(?:comment|note|internal note)\b/i;
const INSERT = /\b(?:insert|add)\b.*\b(?:missing|clause|term|playbook)\b|\binsert missing\b/i;
const REWRITE = /\b(?:rewrite|revise|redraft|make this|shorten|tighten|mutual)\b/i;

function clean(value, max = 200) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max);
}

export function recordedText(value) {
  const text = clean(value, 160);
  return text || null;
}

export function companyProfile(doc = {}) {
  const settings = doc.settings || {};
  const vars = doc.dealVariables || {};
  const client = recordedText(settings.clientName || vars.clientName || vars.client);
  const provider = recordedText(settings.providerName || vars.providerName || vars.vendorName || vars.vendor);
  if (client && provider) return `${client} · ${provider}`;
  if (client) return client;
  if (provider) return provider;
  const party = recordedText(settings.party);
  return party ? `${party} paper` : "Not recorded";
}

export function jurisdictionChip(doc = {}) {
  const settings = doc.settings || {};
  const vars = doc.dealVariables || {};
  return recordedText(settings.jurisdiction || vars.governingLaw) || "Not recorded";
}

export function draftingContext(doc = {}) {
  const lifecycle = normalizeLifecycle(doc);
  const withWhom = currentlyWithLabel(lifecycle.ballInCourt, lifecycle.state);
  return {
    locale: DRAFTING_LOCALE,
    jurisdiction: jurisdictionChip(doc),
    companyProfile: companyProfile(doc),
    lifecycleState: lifecycle.state,
    lifecycleLabel: STATE_LABELS[lifecycle.state] || "Draft",
    currentlyWith: withWhom,
    ballInCourt: lifecycle.ballInCourt,
  };
}

export function openDraftChanges(doc = {}) {
  return (doc.changes || [])
    .filter((change) => OPEN.has(change.status) && !change.nativeOnly)
    .slice()
    .sort((a, b) => {
      const ai = (doc.clauses || []).findIndex((clause) => clause.id === a.clauseId);
      const bi = (doc.clauses || []).findIndex((clause) => clause.id === b.clauseId);
      return ai - bi || String(a.id).localeCompare(String(b.id));
    });
}

export function clauseDisplay(doc, clause, markup = "tracked") {
  if (!clause) return { text: "", change: null };
  const change = (doc.changes || []).find((row) => row.clauseId === clause.id && OPEN.has(row.status));
  if (markup === "clean") return { text: clause.text || "", change: change || null };
  if (change) return { text: change.after || "", change };
  return { text: clause.text || "", change: null };
}

export function mentionQuery(value, caret = String(value || "").length) {
  const text = String(value || "");
  const at = Math.max(0, Math.min(caret, text.length));
  const before = text.slice(0, at);
  const match = before.match(/(^|[\s([{])([/@])([^\s/@]*)$/);
  if (!match) return null;
  return {
    trigger: match[2],
    query: match[3],
    start: at - match[2].length - match[3].length,
    end: at,
  };
}

export function insertMention(value, mention, label) {
  const text = String(value || "");
  const token = `${mention.trigger}${clean(label, 80)}`;
  return `${text.slice(0, mention.start)}${token} ${text.slice(mention.end)}`;
}

export function filterMentions(items, query, fields) {
  const needle = clean(query, 80).toLowerCase();
  return (items || [])
    .filter((item) => {
      if (!needle) return true;
      return fields.some((field) => clean(item[field], 160).toLowerCase().includes(needle));
    })
    .slice(0, 8);
}

export function parseDraftingIntent(input) {
  const text = clean(input, 2000);
  if (!text) return { kind: "empty" };
  const stripped = text.replace(/(^|[\s([{])([/@])[^\s/@]+/g, "$1").replace(/\s+/g, " ").trim() || text;
  if (stripped.endsWith("?") || ASK.test(stripped)) return { kind: "ask", question: text };
  if (COMMENT.test(stripped) && !REWRITE.test(stripped)) return { kind: "comment", instruction: text };
  if (INSERT.test(stripped)) return { kind: "insert", instruction: text };
  return { kind: "rewrite", instruction: stripped };
}

export function draftingPeople({ actor, owner, owners = [], accounts = [], presence = [] } = {}) {
  const names = [];
  const seen = new Set();
  const add = (name, role) => {
    const label = recordedText(name);
    if (!label) return;
    const key = label.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    names.push({ name: label, role: recordedText(role) || "Workspace" });
  };
  add(actor, "You");
  add(owner, "Matter owner");
  for (const person of presence) add(person?.name || person, "Present");
  for (const account of accounts) add(account?.name || account?.username, account?.role);
  for (const name of owners) add(name, "Workspace");
  return names;
}

export function draftingContracts(items = []) {
  return (items || [])
    .map((item) => ({
      id: item.id,
      title: recordedText(item.title) || item.id,
      matter: recordedText(item.matter),
      owner: recordedText(item.owner),
    }))
    .filter((item) => item.id);
}

export function canvasMissingTerms(doc, playbook) {
  try {
    return missingPlaybookTerms(doc, playbook, doc.settings || {}).map((row) => ({
      id: row.id,
      ruleId: row.ruleId,
      title: row.title,
      insertion: row.insertion,
    }));
  } catch {
    return [];
  }
}

export function decidePlan(change, decision) {
  if (!change || !OPEN.has(change.status)) return [];
  if (decision === "accept") {
    if (change.status === "proposed") {
      return [
        { type: "decide", ids: [change.id], status: "tracked" },
        { type: "decide", ids: [change.id], status: "accepted" },
      ];
    }
    return [{ type: "decide", ids: [change.id], status: "accepted" }];
  }
  if (decision === "reject") {
    return [{ type: "decide", ids: [change.id], status: change.status === "proposed" ? "dismissed" : "rejected" }];
  }
  return [];
}

export function draftingPayload(doc, { playbook, contracts, people, ai } = {}) {
  const context = draftingContext(doc);
  return {
    id: doc.id,
    title: doc.title,
    revision: doc.revision,
    context,
    changes: openDraftChanges(doc).map((change) => ({
      id: change.id,
      clauseId: change.clauseId,
      status: change.status,
      before: change.before,
      after: change.after,
      title: change.title,
    })),
    missing: canvasMissingTerms(doc, playbook),
    contracts: draftingContracts(contracts),
    people: people || [],
    ai: {
      enabled: Boolean(ai?.enabled),
      provider: ai?.provider || "none",
      drafting: Boolean(ai?.enabled),
    },
  };
}
