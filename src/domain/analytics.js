// Baseline-anchored Legal Ops ROI & Turnaround Analytics (Layer 6).
// Strictly derived from real workspace records — zero fabricated vanity numbers.

import { scoreDocumentRisk } from "./risk.js";
import { starterMsa } from "./playbook.js";

const CLAUSE_FAMILIES = [
  "liability",
  "indemnity",
  "ownership",
  "data_protection",
  "confidentiality",
  "payment",
  "renewal",
  "law",
];

function median(values) {
  if (!values.length) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round(((sorted[mid - 1] + sorted[mid]) / 2) * 10) / 10;
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function cycleDaysFor(doc, nowMs) {
  const history = doc?.lifecycle?.history || [];
  const startIso = history[0]?.at || doc?.createdAt || doc?.updatedAt;
  const endEvent = [...history].reverse().find((h) => h.to === "active" || h.to === "signature" || h.to === "executed");
  const endIso = endEvent?.at || doc?.updatedAt || new Date(nowMs).toISOString();
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(endIso);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs) return 0;
  return round1((endMs - startMs) / 86_400_000);
}

export function computeLegalOpsRoi(
  docs = [],
  { businessUnits = [], workflowSessions = [], memoryStore = null, baselineCycleDays = 14, now = new Date() } = {},
) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const buMap = new Map((businessUnits || []).map((b) => [b.id, b]));

  const cycleDaysList = [];
  let slaTracked = 0;
  let slaMet = 0;

  const fallbackDistribution = {
    standard: 0,
    fallback_1: 0,
    fallback_2: 0,
    walk_away: 0,
  };

  const issueLanding = {
    proposed: 0,
    tracked: 0,
    accepted: 0,
    rejected: 0,
    dismissed: 0,
  };

  const buStats = new Map();
  const ensureBu = (buId) => {
    const key = buId || "unassigned";
    if (!buStats.has(key)) {
      const bu = buMap.get(buId);
      const clauses = {};
      for (const cf of CLAUSE_FAMILIES) clauses[cf] = { total: 0, deviations: 0, walkAways: 0, avgRisk: 0, _sum: 0 };
      buStats.set(key, {
        buId: key,
        buName: bu?.name || (buId ? buId : "Unassigned"),
        slaTargetDays: bu?.policyOverrides?.turnaroundTargetBusinessDays || 5,
        contractCount: 0,
        cycleDays: [],
        clauses,
      });
    }
    return buStats.get(key);
  };

  let totalClausesScored = 0;
  let withinPlaybookClauses = 0;

  for (const doc of docs) {
    const buId = doc.businessUnitId || doc.settings?.buId || null;
    const buEntry = ensureBu(buId);
    buEntry.contractCount += 1;

    const days = cycleDaysFor(doc, nowMs);
    if (days > 0 || (doc.lifecycle?.history || []).length > 0) {
      cycleDaysList.push(days);
      buEntry.cycleDays.push(days);
      slaTracked += 1;
      if (days <= buEntry.slaTargetDays) slaMet += 1;
    }

    for (const chg of doc.changes || []) {
      const st = chg.status || "proposed";
      if (st in issueLanding) issueLanding[st] += 1;
    }

    const pb = doc.settings?.playbook || starterMsa();
    const risk = scoreDocumentRisk(doc, { playbook: pb });
    for (const cs of risk.clauseScores || []) {
      totalClausesScored += 1;
      const rung = cs.rung in fallbackDistribution ? cs.rung : "standard";
      fallbackDistribution[rung] += 1;
      if (rung === "standard" || rung === "fallback_1") withinPlaybookClauses += 1;

      const cf = CLAUSE_FAMILIES.includes(cs.ruleId) ? cs.ruleId : null;
      if (cf) {
        const cell = buEntry.clauses[cf];
        cell.total += 1;
        cell._sum += cs.score || 0;
        if (rung === "fallback_2" || rung === "walk_away") cell.deviations += 1;
        if (rung === "walk_away") cell.walkAways += 1;
      }
    }
  }

  // Incorporate recorded memory outcomes into fallback distribution if present
  for (const out of memoryStore?.outcomes || []) {
    if (out.concessionTier in fallbackDistribution) {
      fallbackDistribution[out.concessionTier] += 1;
      totalClausesScored += 1;
      if (out.concessionTier === "standard" || out.concessionTier === "fallback_1") {
        withinPlaybookClauses += 1;
      }
    }
  }

  const avgCycleDays = cycleDaysList.length
    ? round1(cycleDaysList.reduce((a, b) => a + b, 0) / cycleDaysList.length)
    : 0;
  const medianCycleDays = median(cycleDaysList);
  const daysSavedVsBaseline = cycleDaysList.length
    ? round1(Math.max(0, baselineCycleDays - avgCycleDays))
    : 0;
  const slaCompliancePct = slaTracked ? Math.round((slaMet / slaTracked) * 100) : 100;
  const withinPlaybookPct = totalClausesScored
    ? Math.round((withinPlaybookClauses / totalClausesScored) * 100)
    : 100;

  // Paper deflection / self-service rate from Layer 3 workflow sessions
  const totalIntake = (workflowSessions || []).length;
  const selfServiceCount = (workflowSessions || []).filter(
    (s) => s.deflection?.route === "self_service" || s.status === "generated",
  ).length;
  const deflectionRatePct = totalIntake ? Math.round((selfServiceCount / totalIntake) * 100) : 0;

  const heatmap = [...buStats.values()].map((entry) => {
    const clauses = {};
    for (const cf of CLAUSE_FAMILIES) {
      const c = entry.clauses[cf];
      clauses[cf] = {
        total: c.total,
        deviations: c.deviations,
        walkAways: c.walkAways,
        avgRisk: c.total ? Math.round(c._sum / c.total) : 0,
      };
    }
    return {
      buId: entry.buId,
      buName: entry.buName,
      contractCount: entry.contractCount,
      slaTargetDays: entry.slaTargetDays,
      avgCycleDays: entry.cycleDays.length
        ? round1(entry.cycleDays.reduce((a, b) => a + b, 0) / entry.cycleDays.length)
        : 0,
      clauses,
    };
  });

  return {
    generatedAt: new Date(nowMs).toISOString(),
    dataProvenance: "derived_strictly_from_workspace_records",
    baselineCycleDays,
    totals: {
      contracts: docs.length,
      activeContracts: docs.filter((d) => d.lifecycle?.state === "active").length,
      intakeSessions: totalIntake,
      selfServiceDeflected: selfServiceCount,
    },
    turnaround: {
      avgCycleDays,
      medianCycleDays,
      daysSavedVsBaseline,
      slaTracked,
      slaMet,
      slaCompliancePct,
    },
    playbookAdherence: {
      totalClausesEvaluated: totalClausesScored,
      withinPlaybookPct,
      fallbackDistribution,
    },
    deflectionRatePct,
    issueLanding,
    clauseFamilies: CLAUSE_FAMILIES,
    heatmap,
  };
}
