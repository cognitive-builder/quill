// Shared Wave 2 review, playbook, cited Q&A, and lifecycle payloads.
// REST and MCP both call these helpers so citation and AI-off rules stay aligned.

import { locateCitation } from "../domain/brief.js";
import { localAnswer, citedAnswer } from "../domain/assistant.js";
import { analyze } from "../domain/review.js";
import { computePlaybookScorecard, resolvePlaybook, starterMsa } from "../domain/playbook.js";
import { scoreDocumentRisk } from "../domain/risk.js";
import { buildScopeDisclosure } from "../domain/hygiene.js";
import {
  canTransition,
  checkActivationGate,
  currentlyWithLabel,
  LIFECYCLE_STATES,
  normalizeLifecycle,
  STATE_LABELS,
} from "../domain/lifecycle.js";
import {
  answerHandbookQuestion,
  HANDBOOK_DOC_ID,
  parseHandbook,
} from "../domain/handbook.js";
import { MAX_QUOTE } from "../domain/portfolio.js";
import { answerRepositoryQuestion } from "../domain/repository.js";

export const API_VERSION = "v1";

export const V1_ENDPOINTS = [
  { method: "GET", path: "/api/v1", purpose: "List versioned endpoints and MCP tools on this server." },
  { method: "GET", path: "/api/v1/contracts", purpose: "List accessible matters." },
  { method: "GET", path: "/api/v1/contracts/:id", purpose: "Read one matter summary." },
  { method: "GET", path: "/api/v1/contracts/:id/review", purpose: "Read the current review findings and verified evidence." },
  { method: "POST", path: "/api/v1/contracts/:id/review", purpose: "Run a first-pass review. Cited AI stays off unless the workspace enabled it." },
  { method: "GET", path: "/api/v1/contracts/:id/playbook", purpose: "Evaluate the active playbook, scorecard, and deal-value risk." },
  { method: "POST", path: "/api/v1/qa", purpose: "Ask a cited question. Answers quote recorded sources only." },
  { method: "GET", path: "/api/v1/contracts/:id/lifecycle", purpose: "Read lifecycle state, Currently with, and the activation gate." },
  { method: "POST", path: "/api/v1/contracts/:id/lifecycle", purpose: "Move a matter through the recorded lifecycle guards." },
  { method: "GET", path: "/api/v1/contracts/:id/esignature", purpose: "Read the prepared or issued signature envelope for a matter." },
  { method: "POST", path: "/api/v1/contracts/:id/esignature", purpose: "Prepare or issue a signature envelope as separate confirmed actions." },
  { method: "GET", path: "/api/v1/crm", purpose: "Read CRM and ticketing connection status." },
  { method: "POST", path: "/api/v1/crm", purpose: "Connect or disconnect Salesforce, HubSpot, Jira, or the local CRM record." },
  { method: "GET", path: "/api/v1/contracts/:id/crm", purpose: "Read recorded CRM deal fields for a matter." },
  { method: "POST", path: "/api/v1/contracts/:id/crm", purpose: "Pull recorded deal fields, or write back review status and the executed package after confirmation." },
  { method: "GET", path: "/api/v1/obligations", purpose: "Read post-signature obligations, saved standing alert rules, and cash-flow rollups." },
  { method: "GET", path: "/api/v1/analytics/roi", purpose: "Read Legal Ops tiles and the BU × clause heatmap from workspace records." },
  { method: "POST", path: "/api/v1/analytics/reports", purpose: "Ask a natural-language report question. Charts and CSV use recorded workspace figures only." },
  { method: "GET", path: "/api/v1/analytics/reports", purpose: "Run the same report question. Add format=csv to download the privileged table." },
  { method: "POST", path: "/api/v1/obligations", purpose: "Extract obligations, update a tracked duty, or save owner-authored standing alert rules." },
  { method: "GET", path: "/api/v1/provenance", purpose: "Read the hash-chained provenance ledger." },
  { method: "GET", path: "/api/v1/webhooks", purpose: "List webhook subscriptions." },
  { method: "GET", path: "/api/v1/intake", purpose: "List intake workflows a hosted widget can render." },
  { method: "POST", path: "/api/v1/intake", purpose: "Preview intake answers, or save a draft after confirmed: true." },
];

export function apiCatalog({ mcpTools = [] } = {}) {
  return {
    apiVersion: API_VERSION,
    citationPolicy: "Answers and findings quote recorded workspace or handbook text. Unverified spans are dropped.",
    aiPolicy: "Deterministic review, playbook evaluation, cited Q&A, and lifecycle work with QUILL_AI_KEY unset. Cited AI stays off until an owner enables it and a provider is configured.",
    embeds: "Hosted widgets at /embed.html call this API and keep the same citation rules. The Word pane stays the Office embed.",
    endpoints: V1_ENDPOINTS,
    mcp: {
      http: ["POST /mcp", "POST /api/mcp"],
      stdio: "npm run mcp",
      tools: mcpTools.map((tool) => ({ name: tool.name, description: tool.description })),
    },
  };
}

function clauseById(doc, clauseId) {
  return (doc?.clauses || []).find((clause) => clause.id === clauseId) || null;
}

export function verifyContractCitation(doc, citation) {
  if (!doc || !citation) return null;
  const located = locateCitation(doc, citation);
  if (located) {
    return {
      ...located,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
    };
  }
  const clause = clauseById(doc, citation.clauseId);
  const quote = citation.quote;
  if (!clause || typeof quote !== "string" || !quote) return null;
  const start = Number.isInteger(citation.start) ? citation.start : clause.text.indexOf(quote);
  const end = Number.isInteger(citation.end) ? citation.end : start + quote.length;
  if (start < 0 || end > clause.text.length || start >= end) return null;
  if (clause.text.slice(start, end) !== quote) return null;
  return locateCitation(doc, { clauseId: clause.id, start, end, quote });
}

function handbookUnits(handbook) {
  const parsed = handbook?.sections ? handbook : parseHandbook(String(handbook?.markdown || ""));
  const rows = [];
  for (const entry of parsed.glossary || []) {
    rows.push({
      sectionId: entry.sectionId,
      heading: "3. Glossary",
      term: entry.term,
      quote: entry.quote,
    });
  }
  for (const section of parsed.sections || []) {
    if (section.kind === "glossary") continue;
    const body = section.markdown || section.heading;
    rows.push({
      sectionId: section.id,
      heading: section.heading,
      quote: body.length <= MAX_QUOTE ? body : body.slice(0, MAX_QUOTE),
    });
  }
  return { parsed, rows };
}

export function verifyHandbookCitation(handbook, citation) {
  if (!citation?.handbook && citation?.docId !== HANDBOOK_DOC_ID) return null;
  const { rows } = handbookUnits(handbook);
  const match = rows.find((unit) =>
    unit.sectionId === citation.sectionId &&
    (!citation.term || unit.term === citation.term) &&
    typeof citation.quote === "string" &&
    citation.quote &&
    unit.quote.includes(citation.quote),
  );
  if (!match) return null;
  return {
    handbook: true,
    docId: HANDBOOK_DOC_ID,
    title: citation.title,
    heading: match.heading,
    sectionId: match.sectionId,
    clauseId: citation.clauseId || `handbook:${match.sectionId}`,
    start: 0,
    end: citation.quote.length,
    quote: citation.quote,
    ...(citation.excerpt && { excerpt: true }),
    ...(citation.term && { term: citation.term }),
  };
}

export function verifyAnswerCitations(result, { store, handbook } = {}) {
  const evidence = [];
  for (const citation of result?.evidence || result?.citations || []) {
    if (citation?.handbook || citation?.docId === HANDBOOK_DOC_ID) {
      const verified = verifyHandbookCitation(handbook, citation);
      if (verified) evidence.push(verified);
      continue;
    }
    const docId = citation.docId;
    if (!docId || !store?.has(docId)) continue;
    const verified = verifyContractCitation(store.load(docId), citation);
    if (verified) evidence.push({ ...verified, docId, title: citation.title || verified.title });
  }
  const claimed = (result?.evidence || result?.citations || []).length;
  if (claimed && !evidence.length) {
    return {
      ...result,
      message: "No verified source supports this answer. Ask again using the current text.",
      evidence: [],
      citations: [],
      source: result?.source === "ai" ? "fallback" : result?.source || "local",
      generated: false,
    };
  }
  return {
    ...result,
    evidence,
    citations: evidence,
  };
}

function verifiedFinding(doc, row) {
  const evidence = row?.evidence;
  if (!evidence) {
    return {
      ruleId: row.ruleId || null,
      clauseId: row.clauseId || null,
      outcome: row.outcome || row.status || null,
      title: row.title || row.name || null,
      priority: row.priority || null,
      source: row.source || "playbook",
      evidence: null,
    };
  }
  const verified = verifyContractCitation(doc, {
    clauseId: row.clauseId,
    start: evidence.start,
    end: evidence.end,
    quote: evidence.quote,
  });
  return {
    ruleId: row.ruleId || null,
    clauseId: row.clauseId || null,
    outcome: row.outcome || row.status || null,
    title: row.title || row.name || null,
    priority: row.priority || null,
    source: row.source || "playbook",
    evidence: verified,
    ...(row.reason && { reason: row.reason }),
  };
}

export function reviewSnapshot(doc, { playbook = null, aiEnabled = false, attachments = [] } = {}) {
  const settings = doc.settings || {};
  const live = analyze(doc, settings);
  const stored = Array.isArray(doc.rules) && doc.rules.length ? doc.rules : live;
  const findings = stored.map((row) => verifiedFinding(doc, row));
  const changes = (doc.changes || []).map((change) => ({
    id: change.id,
    clauseId: change.clauseId,
    status: change.status,
    title: change.title || change.ruleId || null,
    evidence: change.evidence
      ? verifyContractCitation(doc, {
          clauseId: change.clauseId,
          start: change.evidence.start,
          end: change.evidence.end,
          quote: change.evidence.quote,
        })
      : null,
  }));
  const disclosure = doc.scopeDisclosure || buildScopeDisclosure(doc, { aiEnabled, attachments });
  const verifiedDisclosure = {
    ...disclosure,
    evidenceSpans: (disclosure.evidenceSpans || [])
      .map((span) => verifyContractCitation(doc, span))
      .filter(Boolean),
    aiEnabled: Boolean(aiEnabled),
  };
  return {
    apiVersion: API_VERSION,
    docId: doc.id,
    title: doc.title,
    matter: doc.matter,
    revision: doc.revision,
    aiEnabled: Boolean(aiEnabled),
    playbookId: playbook?.id || settings.playbookId || null,
    findings,
    changes,
    scopeDisclosure: verifiedDisclosure,
    firstPassTrace: doc.firstPassTrace || null,
  };
}

export function playbookSnapshot(doc, playbook = null, policy = null) {
  const active = playbook || resolvePlaybook(doc.settings || {}, []) || starterMsa();
  const risk = scoreDocumentRisk(doc, { playbook: active, policy });
  const scorecard = computePlaybookScorecard(doc, active);
  return {
    apiVersion: API_VERSION,
    docId: doc.id,
    revision: doc.revision,
    playbookId: active.id,
    playbookName: active.name,
    playbookVersion: active.version || 1,
    risk,
    scorecard,
  };
}

export function lifecycleSnapshot(doc, {
  policy = {},
  approvals = doc?.approvals,
  attachments = [],
  verifiedMetadata,
  businessUnit = null,
  vendor = null,
  vendorSource = null,
} = {}) {
  const lifecycle = normalizeLifecycle(doc, policy);
  const gate = checkActivationGate(doc, { approvals, attachments, verifiedMetadata });
  const allowedTransitions = LIFECYCLE_STATES.filter((state) => canTransition(lifecycle.state, state)).map((state) => ({
    state,
    label: STATE_LABELS[state],
  }));
  return {
    apiVersion: API_VERSION,
    docId: doc.id,
    title: doc.title,
    revision: doc.revision,
    lifecycle: {
      ...lifecycle,
      label: STATE_LABELS[lifecycle.state] || lifecycle.state,
      currentlyWith: currentlyWithLabel(lifecycle.ballInCourt, lifecycle.state),
      activationGate: {
        ...lifecycle.activationGate,
        approvalsComplete: gate.approvalsComplete,
        verifiedMetadata: gate.verifiedMetadata,
      },
    },
    allowedTransitions,
    gate,
    businessUnit,
    vendor,
    vendorSource,
    dealVariables: doc.dealVariables || {},
  };
}

function portfolioDocuments(store) {
  const docs = new Map();
  for (const { id, title, matter, revision, clauses } of store.documents()) {
    if (store.has(id)) docs.set(id, { id, title, matter, revision, clauses });
  }
  return docs;
}

export async function answerCitedQuestion({
  store,
  handbook,
  question,
  scope = "document",
  docId = null,
  aiEnabled = false,
  provider = null,
  timeoutMs,
  secrets,
  complete = null,
} = {}) {
  const asked = String(question || "").trim();
  if (!asked) {
    throw Object.assign(new Error("Ask a question."), { status: 400 });
  }
  if (asked.length > 2000) {
    throw Object.assign(new Error("Question must be 2,000 characters or less."), { status: 400 });
  }
  const handbookAsk = scope === "handbook";
  let result;
  let doc = null;
  if (handbookAsk) {
    result = answerHandbookQuestion(handbook, asked);
  } else if (scope === "portfolio") {
    const docs = [...portfolioDocuments(store).values()];
    result = await answerRepositoryQuestion(docs, asked, {
      aiEnabled: Boolean(aiEnabled && complete),
      complete: aiEnabled ? complete : null,
    });
    result = {
      ...result,
      message: result.answer || result.message,
      evidence: result.citations || result.evidence || [],
      source: result.mode === "ai" ? "ai" : "local",
      generated: result.mode === "ai",
    };
  } else {
    const id = docId || "sample";
    if (!store.has(id)) throw Object.assign(new Error("Document not found"), { status: 404 });
    doc = store.load(id);
    const local = localAnswer({ doc, question: asked });
    result = local;
    if (!local.structured && local.evidence.length && aiEnabled && provider) {
      result = await citedAnswer(local, {
        provider,
        timeoutMs,
        secrets,
        question: asked,
        scope: "document",
        history: [],
      });
    }
  }

  const verified = verifyAnswerCitations(
    { ...result, evidence: result.evidence || result.citations || [] },
    { store, handbook },
  );
  return {
    apiVersion: API_VERSION,
    question: asked,
    scope: handbookAsk ? "handbook" : scope === "portfolio" ? "portfolio" : "document",
    ...(doc && { docId: doc.id, revision: doc.revision }),
    message: verified.message || verified.answer,
    answer: verified.message || verified.answer,
    evidence: verified.evidence,
    citations: verified.evidence,
    source: verified.source || "local",
    generated: Boolean(verified.generated),
    aiEnabled: Boolean(aiEnabled),
    structured: Boolean(verified.structured),
    ...(verified.abstained != null && { abstained: verified.abstained }),
  };
}
