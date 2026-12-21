// Portfolio Risk Map, Horizon Morning Brief, Cmd+K Faceted Search & Multi-Doc Cited Q&A (Layer 5).

import { extractDealMetrics, scoreDocumentRisk } from "./risk.js";
import { hiddenRedlines } from "./rounds.js";
import { starterMsa } from "./playbook.js";
import { buildApproverBoard } from "./approvals.js";
import { matchVendorForDoc } from "./vendors.js";
import { automaticRenewalQuery, renewalTerms, termStatements } from "./terms.js";
import { compareHiddenChanges, rankBrief } from "./priorities.js";

function docRiskSummary(doc, playbook) {
  const pb = playbook || doc?.settings?.playbook || starterMsa();
  const risk = scoreDocumentRisk(doc, { playbook: pb });
  const metrics = risk.dealMetrics || extractDealMetrics(doc);
  const hidden = hiddenRedlines(doc);
  // A tracked mark can mask a second, silent edit. Prefer that combination
  // over a purely untracked change of the same priority, including old returns.
  const pending = hidden.items.filter((item) => !item.resolved);
  const high = pending.filter((item) => item.priority === "High");
  const tier = high.length ? high : pending;
  const first = tier.find((item) => item.tracking === "Mixed") || tier[0];
  return { risk, metrics, hiddenCount: hidden.count, hiddenIssueId: first?.id };
}

function contractRef(doc) {
  return {
    docId: doc.id,
    title: doc.title || doc.matter || doc.id,
    matter: doc.matter || doc.title || doc.id,
    owner: doc.owner || doc.lifecycle?.owner || null,
    ...(Object.hasOwn(doc, "ownerUsername") && { ownerUsername: doc.ownerUsername }),
  };
}

export const ESCALATE_EARLY_RISK = 75;
export const ESCALATE_EARLY_VALUE_USD = 1_000_000;
export const ESCALATE_EARLY_LABEL = "Escalate early (risk 75+ & > $1M)";

const CLOSED_QUEUE_STATES = new Set(["cancelled", "canceled", "terminated", "expired", "archived"]);
const SENT_SIGNED_STATES = new Set(["signature", "active", "executed"]);
const WAITING_ON_OTHERS = new Set(["agents", "counterparty", "external", "approvers", "signatories"]);

function quadrantFor(valueUsd, riskScore) {
  if (!Number.isFinite(valueUsd) || !Number.isFinite(riskScore)) return null;
  const highValue = valueUsd >= 100_000;
  const highRisk = riskScore >= 65;
  if (highValue && highRisk) return "critical_high_value";
  if (!highValue && highRisk) return "high_risk_low_value";
  if (highValue && !highRisk) return "high_value_low_risk";
  return "standard";
}

export function isEscalateEarly(valueUsd, riskScore) {
  return Number.isFinite(valueUsd) && Number.isFinite(riskScore)
    && riskScore >= ESCALATE_EARLY_RISK
    && valueUsd > ESCALATE_EARLY_VALUE_USD;
}

export function waitingOnParty(ballInCourt) {
  const ball = String(ballInCourt || "internal").toLowerCase();
  if (ball === "agents") return "Agents";
  if (ball === "counterparty" || ball === "external") return "Counterparty";
  if (ball === "approvers") return "Approvers";
  if (ball === "signatories") return "Signatories";
  if (ball === "none") return null;
  return "Internal";
}

export function queueForMatter(lifecycleState, ballInCourt) {
  const state = lifecycleState || "draft";
  if (CLOSED_QUEUE_STATES.has(state)) return null;
  if (SENT_SIGNED_STATES.has(state)) return "sent_signed";
  if (WAITING_ON_OTHERS.has(String(ballInCourt || "").toLowerCase())) return "waiting_on_others";
  return "needs_me";
}

function utcDay(value) {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

export function slaCountdown(slaDueAt, now = new Date()) {
  if (!slaDueAt) return { slaDaysLeft: null, slaCountdown: null, slaOverdue: false };
  const dueDay = utcDay(slaDueAt);
  const nowDay = utcDay(now);
  if (dueDay == null || nowDay == null) return { slaDaysLeft: null, slaCountdown: null, slaOverdue: false };
  const slaDaysLeft = Math.round((dueDay - nowDay) / 86_400_000);
  const slaOverdue = slaDaysLeft < 0;
  const slaCountdownLabel = slaDaysLeft > 1
    ? `${slaDaysLeft} d left`
    : slaDaysLeft === 1
      ? "1 d left"
      : slaDaysLeft === 0
        ? "Due today"
        : `${Math.abs(slaDaysLeft)} d overdue`;
  return { slaDaysLeft, slaCountdown: slaCountdownLabel, slaOverdue };
}

function valueFields({ contractValueUsd, contractValueSource }) {
  return { contractValueUsd, contractValueSource };
}

function sumUsd(rows, key) {
  return rows.length ? rows.reduce((sum, row) => sum + Math.round(row[key] * 100), 0) / 100 : null;
}

export function buildPortfolioRiskMap(docs = [], { vendors = [], businessUnits = [], now = new Date() } = {}) {
  const vendorById = new Map((vendors || []).map((v) => [v.id, v]));
  const buById = new Map((businessUnits || []).map((b) => [b.id, b]));
  const points = [];
  const nowDate = now instanceof Date ? now : new Date(now);

  for (const doc of docs) {
    const { risk, metrics, hiddenCount, hiddenIssueId } = docRiskSummary(doc);
    const buId = doc.businessUnitId || doc.settings?.buId || null;
    const savedVendor = doc.vendorId || doc.settings?.vendorId;
    const vendor = vendorById.get(savedVendor) || matchVendorForDoc(doc, vendors || []);
    const vendorId = vendor?.id || savedVendor || null;
    const changes = (doc.changes || []).filter((c) => c.status === "proposed" || c.status === "tracked");
    const walkAways = risk.clauseScores.filter((c) => c.rung === "walk_away");
    const lifecycleState = doc.lifecycle?.state || "draft";
    const ballInCourt = doc.lifecycle?.ballInCourt || "legal";
    const slaDueAt = doc.lifecycle?.slaDueAt || null;
    const waitingOn = waitingOnParty(ballInCourt);
    const bu = buId ? buById.get(buId) : null;
    points.push({
      ...contractRef(doc),
      buId,
      buName: buId ? bu?.name || buId : "Unassigned",
      department: buId ? bu?.name || buId : "Unassigned",
      functionName: vendor?.category || doc.dealVariables?.functionName || "Unassigned",
      vendorId,
      vendorName: vendor ? vendor.legalName || vendor.name || vendorId : null,
      vendorSource: !vendor ? null : savedVendor === vendor.id ? "recorded" : "inferred",
      lifecycleState,
      slaDueAt,
      ballInCourt,
      waitingOn,
      waitingOnLabel: waitingOn ? `Waiting on: ${waitingOn}` : null,
      queue: queueForMatter(lifecycleState, ballInCourt),
      ...slaCountdown(slaDueAt, nowDate),
      ...valueFields(metrics),
      overallRiskScore: risk.overallScore,
      uncapped: metrics.uncapped,
      estimatedExposureUsd: risk.totalExposureUsd,
      quadrant: quadrantFor(metrics.contractValueUsd, risk.overallScore),
      escalateEarly: isEscalateEarly(metrics.contractValueUsd, risk.overallScore),
      hiddenRedlineCount: hiddenCount,
      hiddenIssueId,
      openChangeCount: changes.length,
      walkAwayCount: walkAways.length,
      reviewClauseId: walkAways[0]?.clauseId || metrics.uncappedCitations[0]?.clauseId || changes[0]?.clauseId,
      updatedAt: doc.updatedAt || doc.versions?.at(-1)?.createdAt || null,
    });
  }

  points.sort((a, b) =>
    (b.overallRiskScore ?? -1) - (a.overallRiskScore ?? -1) || (b.contractValueUsd ?? -1) - (a.contractValueUsd ?? -1)
  );
  const valued = points.filter((p) => Number.isFinite(p.contractValueUsd));
  const estimated = points.filter((p) => Number.isFinite(p.estimatedExposureUsd));
  const scored = points.filter((p) => Number.isFinite(p.overallRiskScore));

  const quadrants = {
    critical_high_value: points.filter((p) => p.quadrant === "critical_high_value").length,
    high_risk_low_value: points.filter((p) => p.quadrant === "high_risk_low_value").length,
    high_value_low_risk: points.filter((p) => p.quadrant === "high_value_low_risk").length,
    standard: points.filter((p) => p.quadrant === "standard").length,
  };

  const departments = [...new Set(points.map((p) => p.department).filter(Boolean))].sort();
  const functions = [...new Set(points.map((p) => p.functionName).filter(Boolean))].sort();
  const queues = {
    needs_me: points.filter((p) => p.queue === "needs_me").length,
    waiting_on_others: points.filter((p) => p.queue === "waiting_on_others").length,
    sent_signed: points.filter((p) => p.queue === "sent_signed").length,
  };

  return {
    generatedAt: nowDate.toISOString(),
    totalContracts: points.length,
    valuedCount: valued.length,
    inferredValueCount: valued.filter((p) => p.contractValueSource === "inferred").length,
    totalPortfolioValueUsd: sumUsd(valued, "contractValueUsd"),
    estimatedExposureCount: estimated.length,
    totalEstimatedExposureUsd: sumUsd(estimated, "estimatedExposureUsd"),
    scoredCount: scored.length,
    averageRiskScore: scored.length
      ? Math.round(scored.reduce((s, p) => s + p.overallRiskScore, 0) / scored.length)
      : null,
    escalateEarlyCount: points.filter((p) => p.escalateEarly).length,
    escalateEarly: {
      riskScore: ESCALATE_EARLY_RISK,
      valueUsd: ESCALATE_EARLY_VALUE_USD,
      label: ESCALATE_EARLY_LABEL,
    },
    queues,
    departments,
    functions,
    points,
    quadrants,
  };
}

const CLOSED_STATES = new Set(["active", "cancelled", "canceled", "terminated", "expired", "archived"]);
const normalizeLabel = (text) => String(text).trim().replace(/\s+/g, " ").toLowerCase();

export function buildHorizonBrief(docs = [], { now = new Date() } = {}) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const groups = new Map();
  const urgentIds = new Set();
  const reviewDocs = [];
  const waitingInternal = [];
  const waitingCounterparty = [];
  const readyToActivate = [];

  // Group presentation, not contracts. Changing ages/scores belong to each affected
  // document; different clause families or approval requirements stay separate.
  function flag(doc, kind, priority, issue, summary, reason, task) {
    const ref = contractRef(doc);
    const key = JSON.stringify([normalizeLabel(ref.title), kind, normalizeLabel(issue), normalizeLabel(reason || "")]);
    if (!groups.has(key)) {
      groups.set(key, { kind, priority, issue, affected: new Map() });
    }
    groups.get(key).affected.set(ref.docId, { ...ref, summary, ...(reason && { reason }), ...task });
    urgentIds.add(ref.docId);
  }

  for (const doc of docs) {
    const state = doc.lifecycle?.state || "draft";
    if (CLOSED_STATES.has(state)) continue;

    const { risk, metrics, hiddenCount, hiddenIssueId } = docRiskSummary(doc);
    if (state === "signature" || state === "executed") {
      readyToActivate.push({
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        ...valueFields(metrics),
      });
      if (state === "executed") continue;
    }
    reviewDocs.push(doc);
    const ball = doc.lifecycle?.ballInCourt || "legal";
    const pendingSteps = (doc.approvals || []).filter((s) => s.status === "pending");

    if (hiddenCount > 0) {
      flag(doc, "hidden_redline", "critical", "Unresolved hidden redlines",
        `${hiddenCount} unresolved hidden counterparty redline${hiddenCount === 1 ? "" : "s"} in the returned draft.`,
        null, { task: "hidden_redline", sourceId: hiddenIssueId, hiddenRedlineCount: hiddenCount });
    }

    const walkAways = (risk.clauseScores || []).filter((c) => c.rung === "walk_away");
    if (walkAways.length > 0) {
      const rules = [...new Set(walkAways.map((c) => c.ruleId))].sort().join(", ").replaceAll("_", " ");
      flag(doc, "walk_away_risk", "high", `Walk-away risk: ${rules}`,
        `${walkAways.length} ${walkAways.length === 1 ? "clause breaches" : "clauses breach"} the walk-away threshold for ${rules} (risk ${risk.overallScore}/100).`,
        null, { task: "clause", sourceId: walkAways[0].clauseId });
    }
    if (metrics.uncapped && !walkAways.some((c) => c.ruleId === "liability")) {
      flag(doc, "unlimited_liability", "high", "Review unlimited liability wording",
        "Unlimited liability wording detected. Check which party it covers, its scope and any exceptions.",
        null, { task: "clause", sourceId: metrics.uncappedCitations[0].clauseId });
    }

    for (const step of pendingSteps) {
      const ageHours = Math.floor((nowMs - Date.parse(step.requestedAt)) / 3_600_000);
      if (ageHours >= 24 || nowMs > Date.parse(step.slaDueAt)) {
        const approver = step.approverLabel || step.approverRole || step.assignee;
        const issue = `${approver ? `${approver} approval` : "Approval"} pending`;
        const reason = step.logicCondition?.replaceAll("Auto-route triggered: ", "");
        flag(doc, "approval_sla", "high", issue, `${issue} · ${ageHours >= 0 ? `${ageHours}h waiting` : "overdue"}`, reason,
          { task: "approval", sourceId: step.id, overdue: nowMs > Date.parse(step.slaDueAt) });
      }
    }

    if (state === "signature") continue;
    if (ball === "counterparty" || state === "counterparty_review") {
      waitingCounterparty.push({
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        state,
        ...valueFields(metrics),
      });
    } else {
      waitingInternal.push({
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        state,
        overallRiskScore: risk.overallScore,
        pendingApprovals: pendingSteps.length,
      });
    }
  }

  const urgent = [...groups.values()].map(({ kind, priority, issue, affected }) => {
    const contracts = [...affected.values()];
    if (kind === "hidden_redline") contracts.sort(compareHiddenChanges);
    const first = contracts[0];
    return {
      kind,
      priority,
      docId: first.docId,
      title: first.title,
      summary: contracts.length === 1 ? first.summary : issue,
      count: contracts.length,
      docIds: contracts.map((item) => item.docId),
      affected: contracts,
    };
  });
  const bottlenecks = buildApproverBoard(reviewDocs, nowMs);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    headline: urgent.length
      ? `${urgent.length} urgent ${urgent.length === 1 ? "issue" : "issues"} across ${urgentIds.size} ${
          urgentIds.size === 1 ? "contract" : "contracts"
        }; ${waitingInternal.length} internal, ${waitingCounterparty.length} with counterparty.`
      : `No urgent issues detected; ${waitingInternal.length} matter(s) in internal queue, ${readyToActivate.length} ready to activate.`,
    urgent: rankBrief(urgent),
    urgentContractCount: urgentIds.size,
    waitingInternal,
    waitingCounterparty,
    readyToActivate,
    bottlenecks,
  };
}

function tokenize(text) {
  return [...new Set(String(text || "").toLowerCase().match(/[a-z0-9]{2,}/g) || [])];
}

export function searchRepository(docs = [], query = "", filters = {}) {
  const tokens = tokenize(query);
  const results = [];

  for (const doc of docs) {
    const { risk, metrics, hiddenCount } = docRiskSummary(doc);
    const state = doc.lifecycle?.state || "draft";
    const buId = doc.businessUnitId || doc.settings?.buId || null;
    const vendorId = doc.vendorId || doc.settings?.vendorId || null;

    if (filters.buId && buId !== filters.buId) continue;
    if (filters.vendorId && vendorId !== filters.vendorId) continue;
    if (filters.lifecycleState && state !== filters.lifecycleState) continue;
    if (Number.isFinite(filters.minRisk) && (risk.overallScore == null || risk.overallScore < filters.minRisk)) continue;
    if (Number.isFinite(filters.maxRisk) && (risk.overallScore == null || risk.overallScore > filters.maxRisk)) continue;
    if (Number.isFinite(filters.minValueUsd) && (metrics.contractValueUsd == null || metrics.contractValueUsd < filters.minValueUsd)) continue;
    if (filters.hasHiddenRedlines === true && hiddenCount === 0) continue;

    let bestCitation = null;
    let score = 0;

    if (tokens.length === 0) {
      score = 1;
      const firstP = (doc.clauses || []).find((c) => c.kind === "p" && c.text?.trim());
      if (firstP) {
        const end = Math.min(firstP.text.length, 160);
        bestCitation = { clauseId: firstP.id, start: 0, end, quote: firstP.text.slice(0, end) };
      }
    } else {
      const titleHay = `${doc.title || ""} ${doc.matter || ""}`.toLowerCase();
      for (const tok of tokens) {
        if (titleHay.includes(tok)) score += 3;
      }
      for (const clause of doc.clauses || []) {
        if (!clause?.text) continue;
        const lower = clause.text.toLowerCase();
        const hits = tokens.filter((t) => lower.includes(t));
        if (!hits.length) continue;
        const clauseScore = hits.length * 2 + (hits.length === tokens.length ? 4 : 0);
        if (clauseScore > score) {
          score = clauseScore;
          const idx = lower.indexOf(hits[0]);
          const start = Math.max(0, idx - 30);
          const end = Math.min(clause.text.length, idx + 150);
          bestCitation = {
            clauseId: clause.id,
            start,
            end,
            quote: clause.text.slice(start, end),
          };
        }
      }
      if (score === 0) continue;
    }

    results.push({
      ...contractRef(doc),
      buId,
      vendorId,
      lifecycleState: state,
      ...valueFields(metrics),
      overallRiskScore: risk.overallScore,
      hiddenRedlineCount: hiddenCount,
      citation: bestCitation,
      score,
    });
  }

  results.sort((a, b) => b.score - a.score || (b.overallRiskScore ?? -1) - (a.overallRiskScore ?? -1));
  const limit = Number(filters.limit) > 0 ? Number(filters.limit) : results.length;
  return {
    query: String(query || ""),
    total: results.length,
    results: results.slice(0, limit).map(({ score, ...row }) => row),
  };
}

export const MAX_QUOTE = 4000;

// Keep the match (and its preceding negation) inside a bounded excerpt.
// Renewal statements may start partway through the paragraph.
function quoteWindow(text, at, offset = 0) {
  const from = Math.max(0, Math.min(at - 1500, text.length - MAX_QUOTE));
  const quote = text.slice(from, from + MAX_QUOTE);
  const start = offset + from;
  return { start, end: start + quote.length, quote, ...(quote.length < text.length && { excerpt: true }) };
}

function renewalSummary(matched, scanned, { positive, oppositeDocs, unresolvedDocs, conflictingDocs }) {
  const verb = (yes, n) => yes ? `provide${n === 1 ? "s" : ""} for` : `explicitly rule${n === 1 ? "s" : ""} out`;
  const first = `${matched} of ${scanned} accessible contracts ${verb(positive, matched)} automatic renewal.`;
  const second = positive
    ? `${oppositeDocs} explicitly rule${oppositeDocs === 1 ? "s" : ""} it out.`
    : `${oppositeDocs} ${verb(true, oppositeDocs)} it.`;
  const unclear = unresolvedDocs
    ? ` ${unresolvedDocs} need${unresolvedDocs === 1 ? "s" : ""} review (${conflictingDocs} with conflicting language).`
    : "";
  return `${first} ${second}${unclear}`;
}

function resultPage(question, docs, hits, size, details = {}) {
  const citations = hits.slice(0, size).map(({ score, matchedCount, ...hit }) => hit);
  const scannedDocs = docs.length;
  const matchedDocs = hits.length;
  const truncated = citations.length < matchedDocs;
  const { oppositeDocs } = details;
  const summary = details.mode === "automatic_renewal"
    ? renewalSummary(matchedDocs, scannedDocs, details)
    : `Text matches in ${matchedDocs} of ${scannedDocs} accessible contracts. Check the wording and exceptions; a text match alone does not establish a term.`;
  return {
    question, mode: "text", ...details, scannedDocs, matchedDocs, truncated, citations,
    answer: summary + (truncated ? ` Showing ${citations.length} of ${matchedDocs} matches.` : "") +
      (oppositeDocs > size ? ` Showing ${size} of ${oppositeDocs} contrary provisions.` : ""),
  };
}

function provisionWord(word) {
  if (/^(?:payments?|pays?|paid|payable|invoices?|invoicing)$/.test(word)) return "pay";
  if (/^(?:renew(?:al|als|s|ing|ed)?|autorenew(?:al|s)?)$/.test(word)) return "renew";
  if (/^(?:caps?|capped|limits?|limited|exceed)$/.test(word)) return "cap";
  return word;
}

export function answerPortfolioQuestion(docs = [], question = "", { limit } = {}) {
  const size = Number.isInteger(limit) && limit > 0 ? Math.min(100, limit) : 100;
  const positive = automaticRenewalQuery(question);
  const hits = [];
  if (positive != null) {
    let unresolvedDocs = 0, conflictingDocs = 0;
    const opposite = [];
    const reviewNeeded = [];
    for (const doc of docs) {
      const terms = renewalTerms(termStatements(doc));
      if (terms.autoRenew == null) {
        unresolvedDocs++;
        if (terms.conflicting) conflictingDocs++;
        // An absence is not evidence. Keep exceptions separate from verified
        // matches so people can check the originals without a false citation.
        if (reviewNeeded.length < size) reviewNeeded.push({
          docId: doc.id, title: doc.title || doc.matter || doc.id, matter: doc.matter,
          reason: terms.conflicting ? "Conflicting provisions"
            : terms.citation ? "Conditional or unclear wording" : "No clear automatic renewal provision found",
        });
      } else {
        // Contrary terms are inspectable evidence, not matches to the question.
        const group = terms.autoRenew === positive ? hits : opposite;
        const { clauseId, quote, start } = terms.citation;
        group.push({
          ...contractRef(doc), revision: doc.revision, clauseId,
          ...quoteWindow(quote, quote.search(/\b(?:automatic|auto[- ‐‑–]?renew|renew)/i), start),
        });
      }
    }
    const byTitle = (a, b) => a.title.localeCompare(b.title) || a.docId.localeCompare(b.docId);
    return resultPage(question, docs, hits.sort(byTitle), size, {
      mode: "automatic_renewal", positive, unresolvedDocs, conflictingDocs, reviewNeeded,
      oppositeDocs: opposite.length, oppositeCitations: opposite.sort(byTitle).slice(0, size),
    });
  }
  const stop = new Set([
    "what", "which", "where", "when", "who", "how", "does", "have", "with", "that", "this",
    "from", "into", "about", "there", "their", "across", "contracts", "contract", "agreements",
    "agreement", "show", "find", "list", "give", "tell", "our", "the", "and", "for", "are",
    "specify", "specifies", "contain", "contains", "include", "includes", "mention", "mentions",
    "is", "it", "do", "has", "in", "of", "to", "portfolio", "workspace", "terms", "clauses",
  ]);
  const tokens = [...new Set(tokenize(question).filter((t) => !stop.has(t)).map(provisionWord))];
  if (!tokens.length) {
    return {
      ...resultPage(question, docs, [], size),
      answer: "Please ask a specific question about contract provisions, renewals, liability caps, or governing law.",
    };
  }

  for (const doc of docs) {
    let best = null;
    for (const clause of doc.clauses || []) {
      if (!clause?.text || clause.pendingInsert || (clause.kind && clause.kind !== "p")) continue;
      const words = new Set(tokenize(clause.text).map(provisionWord));
      const matched = tokens.filter((t) => words.has(t));
      if (!matched.length) continue;
      const score = matched.length + (matched.length === tokens.length ? 3 : 0);
      if (!best || score > best.score) {
        // Keep the complete provision whenever possible, not a fragment
        // beginning in the middle of a negation or ending before an exception.
        const at = clause.text.length > MAX_QUOTE
          ? [...clause.text.matchAll(/[a-z0-9]{2,}/gi)].find((m) => matched.includes(provisionWord(m[0].toLowerCase())))?.index || 0
          : 0;
        best = {
          score,
          matchedCount: matched.length,
          docId: doc.id,
          title: doc.title || doc.matter || doc.id,
          revision: doc.revision,
          clauseId: clause.id,
          ...quoteWindow(clause.text, at),
        };
      }
    }
    if (best) hits.push(best);
  }

  // If multi-token query has strong matches (e.g. "New York law"), drop weak single-token noise ("law")
  const maxMatched = hits.reduce((m, h) => Math.max(m, h.matchedCount), 0);
  const filtered =
    tokens.length >= 2 && maxMatched >= 2
      ? hits.filter((h) => h.matchedCount >= Math.min(2, maxMatched))
      : hits;

  filtered.sort((a, b) => b.score - a.score || a.docId.localeCompare(b.docId));
  return resultPage(question, docs, filtered, size);
}
