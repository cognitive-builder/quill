// Portfolio Risk Map, Horizon Morning Brief, Cmd+K Faceted Search & Multi-Doc Cited Q&A (Layer 5).

import { extractDealMetrics, scoreDocumentRisk } from "./risk.js";
import { hiddenRedlines } from "./rounds.js";
import { starterMsa } from "./playbook.js";
import { buildApproverBoard } from "./approvals.js";

function docRiskSummary(doc, playbook) {
  const pb = playbook || doc?.settings?.playbook || starterMsa();
  const risk = scoreDocumentRisk(doc, { playbook: pb });
  const metrics = risk.dealMetrics || extractDealMetrics(doc);
  const hidden = hiddenRedlines(doc);
  return { risk, metrics, hiddenCount: hidden.count };
}

function contractRef(doc) {
  return {
    docId: doc.id,
    title: doc.title || doc.matter || doc.id,
    matter: doc.matter || doc.title || doc.id,
    owner: doc.owner || doc.lifecycle?.owner || null,
  };
}

function quadrantFor(valueUsd, riskScore) {
  const highValue = (valueUsd || 0) >= 100_000;
  const highRisk = riskScore >= 65;
  if (highValue && highRisk) return "critical_high_value";
  if (!highValue && highRisk) return "high_risk_low_value";
  if (highValue && !highRisk) return "high_value_low_risk";
  return "standard";
}

export function buildPortfolioRiskMap(docs = [], { vendors = [], businessUnits = [] } = {}) {
  const vendorById = new Map((vendors || []).map((v) => [v.id, v]));
  const buById = new Map((businessUnits || []).map((b) => [b.id, b]));
  const points = [];

  for (const doc of docs) {
    const { risk, metrics, hiddenCount } = docRiskSummary(doc);
    const valueUsd = metrics.contractValueUsd || 0;
    const score = risk.overallScore || 0;
    const buId = doc.businessUnitId || doc.settings?.buId || null;
    const vendorId = doc.vendorId || doc.settings?.vendorId || null;
    const vendor = vendorId ? vendorById.get(vendorId) : null;
    points.push({
      ...contractRef(doc),
      buId,
      buName: buId ? buById.get(buId)?.name || buId : "Unassigned",
      vendorId,
      vendorName: vendor ? vendor.legalName || vendor.name || vendorId : null,
      lifecycleState: doc.lifecycle?.state || "draft",
      slaDueAt: doc.lifecycle?.slaDueAt || null,
      ballInCourt: doc.lifecycle?.ballInCourt || "legal",
      contractValueUsd: valueUsd,
      overallRiskScore: score,
      estimatedExposureUsd: risk.totalExposureUsd || 0,
      quadrant: quadrantFor(valueUsd, score),
      hiddenRedlineCount: hiddenCount,
      openChangeCount: (doc.changes || []).filter((c) => c.status === "proposed" || c.status === "tracked").length,
      walkAwayCount: (risk.clauseScores || []).filter((c) => c.rung === "walk_away").length,
      updatedAt: doc.updatedAt || null,
    });
  }

  points.sort((a, b) => b.overallRiskScore - a.overallRiskScore || b.contractValueUsd - a.contractValueUsd);

  const quadrants = {
    critical_high_value: points.filter((p) => p.quadrant === "critical_high_value").length,
    high_risk_low_value: points.filter((p) => p.quadrant === "high_risk_low_value").length,
    high_value_low_risk: points.filter((p) => p.quadrant === "high_value_low_risk").length,
    standard: points.filter((p) => p.quadrant === "standard").length,
  };

  return {
    generatedAt: new Date().toISOString(),
    totalContracts: points.length,
    totalPortfolioValueUsd: points.reduce((s, p) => s + p.contractValueUsd, 0),
    totalEstimatedExposureUsd: points.reduce((s, p) => s + p.estimatedExposureUsd, 0),
    averageRiskScore: points.length
      ? Math.round(points.reduce((s, p) => s + p.overallRiskScore, 0) / points.length)
      : null,
    quadrants,
    points,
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
  function flag(doc, kind, priority, issue, summary, reason) {
    const ref = contractRef(doc);
    const key = JSON.stringify([normalizeLabel(ref.title), kind, normalizeLabel(issue), normalizeLabel(reason || "")]);
    if (!groups.has(key)) {
      groups.set(key, { kind, priority, issue, affected: new Map() });
    }
    groups.get(key).affected.set(ref.docId, { ...ref, summary, ...(reason && { reason }) });
    urgentIds.add(ref.docId);
  }

  for (const doc of docs) {
    const state = doc.lifecycle?.state || "draft";
    if (CLOSED_STATES.has(state)) continue;

    const { risk, metrics, hiddenCount } = docRiskSummary(doc);
    if (state === "signature" || state === "executed") {
      readyToActivate.push({
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        contractValueUsd: metrics.contractValueUsd || 0,
      });
      if (state === "executed") continue;
    }
    reviewDocs.push(doc);
    const ball = doc.lifecycle?.ballInCourt || "legal";
    const pendingSteps = (doc.approvals || []).filter((s) => s.status === "pending");

    if (hiddenCount > 0) {
      flag(doc, "hidden_redline", "critical", "Unresolved hidden redlines",
        `${hiddenCount} unresolved hidden counterparty redline${hiddenCount === 1 ? "" : "s"} in the returned draft.`);
    }

    const walkAways = (risk.clauseScores || []).filter((c) => c.rung === "walk_away");
    if (walkAways.length > 0) {
      const rules = [...new Set(walkAways.map((c) => c.ruleId))].sort().join(", ").replaceAll("_", " ");
      flag(doc, "walk_away_risk", "high", `Walk-away risk: ${rules}`,
        `${walkAways.length} ${walkAways.length === 1 ? "clause breaches" : "clauses breach"} the walk-away threshold for ${rules} (risk ${risk.overallScore}/100).`);
    }

    for (const step of pendingSteps) {
      const ageHours = Math.floor((nowMs - Date.parse(step.requestedAt)) / 3_600_000);
      if (ageHours >= 24 || nowMs > Date.parse(step.slaDueAt)) {
        const approver = step.approverLabel || step.approverRole || step.assignee;
        const issue = `${approver ? `${approver} approval` : "Approval"} pending`;
        const reason = step.logicCondition?.replaceAll("Auto-route triggered: ", "");
        flag(doc, "approval_sla", "high", issue, `${issue} · ${ageHours >= 0 ? `${ageHours}h waiting` : "overdue"}`, reason);
      }
    }

    if (state === "signature") continue;
    if (ball === "counterparty" || state === "counterparty_review") {
      waitingCounterparty.push({
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        state,
        contractValueUsd: metrics.contractValueUsd || 0,
      });
    } else {
      waitingInternal.push({
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        state,
        overallRiskScore: risk.overallScore || 0,
        pendingApprovals: pendingSteps.length,
      });
    }
  }

  const urgent = [...groups.values()].map(({ kind, priority, issue, affected }) => {
    const contracts = [...affected.values()];
    const first = contracts[0];
    return {
      kind,
      priority,
      docId: first.docId,
      title: first.title,
      summary: contracts.length === 1 ? first.summary : issue,
      count: contracts.length,
      docIds: [...affected.keys()],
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
      : `All clear on urgent blockers; ${waitingInternal.length} matter(s) in internal queue, ${readyToActivate.length} ready to activate.`,
    urgent,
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
    if (typeof filters.minRisk === "number" && (risk.overallScore || 0) < filters.minRisk) continue;
    if (typeof filters.maxRisk === "number" && (risk.overallScore || 0) > filters.maxRisk) continue;
    if (typeof filters.minValueUsd === "number" && (metrics.contractValueUsd || 0) < filters.minValueUsd) continue;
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
      contractValueUsd: metrics.contractValueUsd || 0,
      overallRiskScore: risk.overallScore || 0,
      hiddenRedlineCount: hiddenCount,
      citation: bestCitation,
      score,
    });
  }

  results.sort((a, b) => b.score - a.score || b.overallRiskScore - a.overallRiskScore);
  const limit = Number(filters.limit) > 0 ? Number(filters.limit) : results.length;
  return {
    query: String(query || ""),
    total: results.length,
    results: results.slice(0, limit).map(({ score, ...row }) => row),
  };
}

export function answerPortfolioQuestion(docs = [], question = "", { limit = 6 } = {}) {
  const stop = new Set([
    "what", "which", "where", "when", "who", "how", "does", "have", "with", "that", "this",
    "from", "into", "about", "there", "their", "across", "contracts", "contract", "agreements",
    "agreement", "show", "find", "list", "give", "tell", "our", "the", "and", "for", "are",
    "specify", "specifies", "contain", "contains", "include", "includes", "mention", "mentions",
  ]);
  const tokens = tokenize(question).filter((t) => !stop.has(t));
  if (!tokens.length) {
    return {
      question,
      answer: "Please ask a specific question about contract provisions, renewals, liability caps, or governing law.",
      citations: [],
      matchedDocs: 0,
    };
  }

  const hits = [];
  for (const doc of docs) {
    let best = null;
    for (const clause of doc.clauses || []) {
      if (!clause?.text || clause.kind === "title") continue;
      const lower = clause.text.toLowerCase();
      const matched = tokens.filter((t) => lower.includes(t));
      if (!matched.length) continue;
      const score = matched.length + (matched.length === tokens.length ? 3 : 0);
      if (!best || score > best.score) {
        const at = lower.indexOf(matched[0]);
        const start = Math.max(0, at - 35);
        const end = Math.min(clause.text.length, at + 165);
        best = {
          score,
          matchedCount: matched.length,
          docId: doc.id,
          title: doc.title || doc.matter || doc.id,
          clauseId: clause.id,
          start,
          end,
          quote: clause.text.slice(start, end),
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
  const citations = filtered.slice(0, limit).map(({ score, matchedCount, ...c }) => c);

  if (!citations.length) {
    return {
      question,
      answer: `No verified clauses across ${docs.length} workspace contract(s) matched "${question}".`,
      citations: [],
      matchedDocs: 0,
    };
  }

  const summaryLines = citations.map(
    (c, i) => `${i + 1}. ${c.title} [${c.clauseId}]: "${c.quote.replace(/\s+/g, " ").trim()}"`,
  );

  return {
    question,
    answer: `Found ${citations.length} verified provision(s) across ${docs.length} workspace contract(s):\n${summaryLines.join("\n")}`,
    citations,
    matchedDocs: citations.length,
  };
}
