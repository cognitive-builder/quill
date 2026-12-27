// Usage and review-outcome counts from stored workspace records only.
// No ROI, time-saved, market, or synthetic telemetry figures.

import { computeLegalOpsRoi } from "./analytics.js";
import { extractDealMetrics } from "./risk.js";

const CHANGE_STATUSES = ["proposed", "tracked", "accepted", "rejected", "dismissed"];
const APPROVAL_STATUSES = [
  "pending",
  "waiting_dependency",
  "approved",
  "revision_requested",
  "superseded",
];

function finiteTime(iso) {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

function monthKey(iso) {
  const ms = finiteTime(iso);
  if (ms == null) return null;
  return new Date(ms).toISOString().slice(0, 7);
}

function filledMonths(months) {
  const keys = [...months.keys()].sort();
  if (!keys.length) return [];
  const [startYear, startMonth] = keys[0].split("-").map(Number);
  const [endYear, endMonth] = keys.at(-1).split("-").map(Number);
  const rows = [];
  let year = startYear;
  let month = startMonth;
  while (year < endYear || (year === endYear && month <= endMonth)) {
    const key = `${year}-${String(month).padStart(2, "0")}`;
    rows.push({ month: key, count: months.get(key) || 0 });
    month += 1;
    if (month > 12) {
      month = 1;
      year += 1;
    }
  }
  return rows;
}

function recordedValue(doc) {
  const value = doc?.dealVariables?.contractValueUsd;
  return Number.isFinite(value) && value > 0 ? value : null;
}

function bump(map, key) {
  if (!key) return;
  map.set(key, (map.get(key) || 0) + 1);
}

function countBy(items, key, allowed) {
  const counts = Object.fromEntries(allowed.map((id) => [id, 0]));
  let other = 0;
  for (const item of items) {
    const status = item?.[key] || allowed[0];
    if (Object.hasOwn(counts, status)) counts[status] += 1;
    else other += 1;
  }
  return { ...counts, other, total: items.length };
}

function pushEvent(events, { at, kind, title, docId }) {
  if (finiteTime(at) == null) return;
  events.push({ at, kind, title, docId: docId || null });
}

export function computeUsageDashboard(
  docs = [],
  { usageLog = [], workflowSessions = [], businessUnits = [], now = new Date() } = {},
) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const buMap = new Map((businessUnits || []).map((b) => [b.id, b]));
  const changes = [];
  const approvals = [];
  const events = [];
  const months = new Map();
  const units = new Map();

  let recordedReviews = 0;
  let savedVersions = 0;
  let comments = 0;
  let sentRounds = 0;
  let returnedRounds = 0;
  let recordedValueUsd = 0;
  let recordedValueCount = 0;
  let inferredValueCount = 0;
  let unknownValueCount = 0;
  let datedActivity = 0;
  let undatedActivity = 0;

  const countActivity = (iso) => {
    const month = monthKey(iso);
    if (!month) {
      undatedActivity += 1;
      return;
    }
    datedActivity += 1;
    bump(months, month);
  };

  const ensureUnit = (buId) => {
    const key = buId || "unassigned";
    if (!units.has(key)) {
      const bu = buMap.get(buId);
      units.set(key, {
        buId: key,
        buName: bu?.name || (buId ? buId : "Unassigned"),
        contracts: 0,
        recordedReviews: 0,
        recordedChanges: 0,
        recordedApprovals: 0,
      });
    }
    return units.get(key);
  };

  for (const doc of docs) {
    const unit = ensureUnit(doc.businessUnitId || doc.settings?.buId || null);
    unit.contracts += 1;
    const title = doc.title || doc.matter || doc.id;

    const reviewed = Boolean(
      doc.firstPassTrace?.completedAt || (doc.firstPassTrace?.stages || []).length || (doc.rules || []).length,
    );
    if (reviewed) {
      recordedReviews += 1;
      unit.recordedReviews += 1;
      pushEvent(events, {
        at: doc.firstPassTrace?.completedAt,
        kind: "review",
        title: `Recorded review · ${title}`,
        docId: doc.id,
      });
    }

    for (const version of doc.versions || []) {
      savedVersions += 1;
      countActivity(version.createdAt);
      pushEvent(events, {
        at: version.createdAt,
        kind: "version",
        title: `Saved version · ${title}`,
        docId: doc.id,
      });
    }

    for (const comment of doc.comments || []) {
      comments += 1;
      countActivity(comment.createdAt);
      pushEvent(events, {
        at: comment.createdAt,
        kind: "comment",
        title: `Comment · ${title}`,
        docId: doc.id,
      });
    }

    for (const round of doc.rounds || []) {
      sentRounds += 1;
      countActivity(round.createdAt);
      pushEvent(events, {
        at: round.createdAt,
        kind: "round",
        title: `Sent round · ${title}`,
        docId: doc.id,
      });
      for (const returned of round.returns || []) {
        returnedRounds += 1;
        countActivity(returned.createdAt);
        pushEvent(events, {
          at: returned.createdAt,
          kind: "return",
          title: `Returned draft · ${title}`,
          docId: doc.id,
        });
      }
    }

    for (const change of doc.changes || []) {
      changes.push(change);
      unit.recordedChanges += 1;
    }

    for (const step of doc.approvals || []) {
      approvals.push(step);
      unit.recordedApprovals += 1;
      if (step.decidedAt) {
        pushEvent(events, {
          at: step.decidedAt,
          kind: "approval",
          title: `Approval ${step.status} · ${title}`,
          docId: doc.id,
        });
      }
    }

    for (const entry of doc.lifecycle?.history || []) {
      pushEvent(events, {
        at: entry.at,
        kind: "lifecycle",
        title: `Lifecycle ${entry.to || "update"} · ${title}`,
        docId: doc.id,
      });
    }

    const recorded = recordedValue(doc);
    if (recorded != null) {
      recordedValueUsd += recorded;
      recordedValueCount += 1;
    } else {
      const metrics = extractDealMetrics(doc);
      if (metrics.contractValueSource === "inferred" && Number.isFinite(metrics.contractValueUsd)) {
        inferredValueCount += 1;
      } else {
        unknownValueCount += 1;
      }
    }
  }

  const usageRows = Array.isArray(usageLog) ? usageLog : [];
  for (const row of usageRows) {
    countActivity(row.at);
    pushEvent(events, {
      at: row.at,
      kind: "ai_usage",
      title: row.action ? `AI usage · ${row.action}` : "AI usage",
      docId: row.documentId,
    });
  }

  const sessions = Array.isArray(workflowSessions) ? workflowSessions : [];
  for (const session of sessions) {
    const sessionAt = finiteTime(session.createdAt) != null ? session.createdAt : session.updatedAt;
    countActivity(sessionAt);
    pushEvent(events, {
      at: sessionAt,
      kind: "intake",
      title: session.title || session.workflowId || "Intake session",
      docId: session.reviewId || session.docId || null,
    });
  }

  const outcomes = computeLegalOpsRoi(docs, {
    businessUnits,
    workflowSessions: sessions,
    now,
  });

  events.sort((a, b) => Date.parse(b.at) - Date.parse(a.at) || a.title.localeCompare(b.title));

  const recordedActivity =
    docs.length + usageRows.length + sessions.length + events.length > 0;

  return {
    generatedAt: new Date(Number.isFinite(nowMs) ? nowMs : Date.now()).toISOString(),
    dataProvenance: "derived_strictly_from_workspace_records",
    recordedActivity,
    emptyMessage: recordedActivity ? null : "No recorded activity exists in this workspace.",
    totals: {
      contracts: docs.length,
      recordedReviews,
      savedVersions,
      comments,
      sentRounds,
      returnedRounds,
      intakeSessions: sessions.length,
      aiUsageEvents: usageRows.length,
      recordedChanges: changes.length,
      recordedApprovals: approvals.length,
    },
    value: {
      recordedValueUsd: recordedValueCount ? recordedValueUsd : null,
      recordedValueCount,
      inferredValueCount,
      unknownValueCount,
    },
    reviewOutcomes: countBy(changes, "status", CHANGE_STATUSES),
    approvalOutcomes: countBy(approvals, "status", APPROVAL_STATUSES),
    turnaround: {
      avgCycleDays: outcomes.turnaround.avgCycleDays,
      medianCycleDays: outcomes.turnaround.medianCycleDays,
      slaTracked: outcomes.turnaround.slaTracked,
      slaMet: outcomes.turnaround.slaMet,
      slaCompliancePct: outcomes.turnaround.slaCompliancePct,
    },
    playbookAdherence: outcomes.playbookAdherence,
    intake: {
      sessions: sessions.length,
      tracked: outcomes.totals.intakeTracked,
      selfService: outcomes.totals.selfServiceDeflected,
      deflectionRatePct: outcomes.deflectionRatePct,
    },
    activity: {
      counted: savedVersions + comments + sentRounds + returnedRounds + sessions.length + usageRows.length,
      dated: datedActivity,
      undated: undatedActivity,
      kinds: ["saved versions", "comments", "sent rounds", "returned drafts", "intake sessions", "AI usage events"],
    },
    months: filledMonths(months),
    units: [...units.values()].sort((a, b) => b.contracts - a.contracts || a.buName.localeCompare(b.buName)),
    recent: events.slice(0, 20),
    usageLog: usageRows.slice(0, 20).map((row) => ({
      at: row.at || null,
      actor: row.actor || null,
      action: row.action || null,
      documentId: row.documentId || null,
      provider: row.provider || null,
    })),
  };
}
