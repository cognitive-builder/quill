// Baseline-anchored Legal Ops ROI & Turnaround Analytics (Layer 6).
// Strictly derived from real workspace records — zero fabricated vanity numbers.

import { scoreDocumentRisk } from "./risk.js";
import { starterMsa } from "./playbook.js";
import { addBusinessDaysIso } from "./lifecycle.js";
import { resolveEffectivePolicy } from "./vendors.js";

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
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return round1(sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2);
}

function round1(n) {
  return Math.round(n * 10) / 10;
}

function average(values) {
  return values.length ? round1(values.reduce((sum, value) => sum + value, 0) / values.length) : null;
}

function percent(count, total) {
  return total ? Math.round((count / total) * 100) : null;
}

function completedCycle(doc, nowMs, targetBusinessDays) {
  const history = doc?.lifecycle?.history || [];
  const end = history.findLast((h) => ["signature", "executed", "active"].includes(h.to));
  // An edit isn't a completion, and a revoked signature is still in review.
  if (!end || (end.to === "signature" && end !== history.at(-1))) return null;
  const startIso = history[0] !== end ? history[0].at : doc.createdAt || doc.versions?.[0]?.createdAt;
  const startMs = Date.parse(startIso);
  const endMs = Date.parse(end.at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs < startMs || endMs > nowMs) return null;
  return {
    days: (endMs - startMs) / 86_400_000,
    metTarget: endMs <= Date.parse(addBusinessDaysIso(startIso, targetBusinessDays)),
  };
}

export function computeLegalOpsRoi(
  docs = [],
  { businessUnits = [], workflowSessions = [], memoryStore = null, baselineCycleDays = 14, now = new Date() } = {},
) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const buMap = new Map((businessUnits || []).map((b) => [b.id, b]));

  const cycleDaysList = [];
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
      for (const cf of CLAUSE_FAMILIES) clauses[cf] = { total: 0, deviations: 0, walkAways: 0, _sum: 0 };
      buStats.set(key, {
        buId: key,
        buName: bu?.name || (buId ? buId : "Unassigned"),
        slaTargetDays: resolveEffectivePolicy(undefined, bu).turnaroundTargetBusinessDays,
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

    const cycle = completedCycle(doc, nowMs, buEntry.slaTargetDays);
    if (cycle) {
      cycleDaysList.push(cycle.days);
      buEntry.cycleDays.push(cycle.days);
      if (cycle.metTarget) slaMet += 1;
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

  const slaTracked = cycleDaysList.length;
  const avgCycleDays = average(cycleDaysList);
  const medianCycleDays = median(cycleDaysList);
  const daysSavedVsBaseline = avgCycleDays !== null && Number.isFinite(baselineCycleDays)
    ? round1(Math.max(0, baselineCycleDays - avgCycleDays))
    : null;
  const slaCompliancePct = percent(slaMet, slaTracked);
  const withinPlaybookPct = percent(withinPlaybookClauses, totalClausesScored);

  // Intake stores generated packets on "ready" sessions. Eligibility alone
  // (e.g. a saved draft without artifacts) is not an observed outcome.
  let intakeTracked = 0;
  let selfServiceCount = 0;
  for (const session of workflowSessions || []) {
    const route = session.deflection?.route;
    const generated = session.status === "generated" ||
      (session.status === "ready" && session.generatedArtifacts?.length > 0);
    if (!route && !generated && !["kicked_out", "escalated"].includes(session.status)) continue;
    intakeTracked += 1;
    if (route === "self_service" || (!route && generated)) selfServiceCount += 1;
  }
  const deflectionRatePct = percent(selfServiceCount, intakeTracked);

  const heatmap = [...buStats.values()].map((entry) => {
    const clauses = {};
    for (const cf of CLAUSE_FAMILIES) {
      const c = entry.clauses[cf];
      clauses[cf] = {
        total: c.total,
        deviations: c.deviations,
        walkAways: c.walkAways,
        avgRisk: c.total ? Math.round(c._sum / c.total) : null,
      };
    }
    return {
      buId: entry.buId,
      buName: entry.buName,
      contractCount: entry.contractCount,
      slaTargetDays: entry.slaTargetDays,
      slaTracked: entry.cycleDays.length,
      avgCycleDays: average(entry.cycleDays),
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
      intakeSessions: workflowSessions?.length || 0,
      intakeTracked,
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
      withinPlaybookClauses,
      withinPlaybookPct,
      fallbackDistribution,
    },
    deflectionRatePct,
    issueLanding,
    clauseFamilies: CLAUSE_FAMILIES,
    heatmap,
  };
}
