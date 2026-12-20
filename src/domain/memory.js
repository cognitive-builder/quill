// Workspace-grounded Institutional Memory, Counterparty Profiles &
// Automated Weekly Playbook Gap Report (Layer 5).
// Strictly transparent: every memory record can be inspected, edited, or reset.

import { randomUUID } from "node:crypto";
import { scoreDocumentRisk } from "./risk.js";
import { starterMsa } from "./playbook.js";

function normalizeKey(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

export function createMemoryStore(initial = null) {
  if (initial && typeof initial === "object" && initial.counterparties) {
    return {
      version: 1,
      counterparties: { ...initial.counterparties },
      outcomes: Array.isArray(initial.outcomes) ? [...initial.outcomes] : [],
      updatedAt: initial.updatedAt || new Date().toISOString(),
    };
  }
  const now = new Date().toISOString();
  return {
    version: 1,
    counterparties: {
      "northstar-cloud-inc": {
        key: "northstar-cloud-inc",
        name: "Northstar Cloud Inc.",
        preferredPaper: "vendor_paper",
        typicalCycleDays: 9,
        knownPositions: [
          {
            topic: "liability",
            stance: "Usually pushes for 6-month fee cap initially; historically settles at 12-month super-cap with IP/confidentiality carve-outs.",
            concessionTier: "fallback_1",
            confidence: "verified",
          },
          {
            topic: "governing_law",
            stance: "Accepts Delaware law readily when venue is mutual.",
            concessionTier: "standard",
            confidence: "verified",
          },
        ],
        notes: "Responsive legal counsel; prefers concise redline cover notes.",
        updatedBy: "Workspace Seed",
        updatedAt: now,
      },
      "solaris-biotech-labs": {
        key: "solaris-biotech-labs",
        name: "Solaris Biotech Labs",
        preferredPaper: "mutual",
        typicalCycleDays: 14,
        knownPositions: [
          {
            topic: "data_protection",
            stance: "Requires explicit 48-hour security incident notice and EU SCC annex for clinical data.",
            concessionTier: "fallback_1",
            confidence: "verified",
          },
        ],
        notes: "Escalate clinical data clauses to Privacy Lead early.",
        updatedBy: "Workspace Seed",
        updatedAt: now,
      },
    },
    outcomes: [
      {
        id: "out-seed-1",
        counterpartyKey: "northstar-cloud-inc",
        counterparty: "Northstar Cloud Inc.",
        ruleId: "liability",
        topic: "Liability Cap",
        requestedPosition: "12 months fees with IP & confidentiality super-cap",
        landedPosition: "12 months fees (fallback_1)",
        concessionTier: "fallback_1",
        accepted: true,
        matterId: "sample",
        recordedBy: "Workspace Seed",
        recordedAt: now,
      },
    ],
    updatedAt: now,
  };
}

export function getCounterpartyProfile(store, counterpartyName) {
  const key = normalizeKey(counterpartyName);
  return store?.counterparties?.[key] || null;
}

export function upsertCounterpartyProfile(store, counterpartyName, patch = {}, actor = "Reviewer") {
  const cleanName = String(counterpartyName || "").trim();
  if (!cleanName) throw Object.assign(new Error("Counterparty name is required."), { status: 400 });
  const key = normalizeKey(cleanName);
  const now = new Date().toISOString();
  const prev = store?.counterparties?.[key] || {
    key,
    name: cleanName,
    preferredPaper: "unknown",
    typicalCycleDays: null,
    knownPositions: [],
    notes: "",
  };
  const nextProfile = {
    ...prev,
    name: cleanName,
    ...(patch.preferredPaper !== undefined ? { preferredPaper: String(patch.preferredPaper).slice(0, 40) } : {}),
    ...(patch.typicalCycleDays !== undefined ? { typicalCycleDays: Number(patch.typicalCycleDays) || null } : {}),
    ...(Array.isArray(patch.knownPositions) ? { knownPositions: patch.knownPositions.slice(0, 30) } : {}),
    ...(patch.notes !== undefined ? { notes: String(patch.notes).slice(0, 1000) } : {}),
    updatedBy: actor,
    updatedAt: now,
  };
  return {
    ...createMemoryStore(store),
    counterparties: {
      ...(store?.counterparties || {}),
      [key]: nextProfile,
    },
    updatedAt: now,
  };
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
  const cleanName = String(counterparty || "").trim();
  if (!cleanName) throw Object.assign(new Error("Counterparty is required."), { status: 400 });
  const key = normalizeKey(cleanName);
  const now = new Date().toISOString();
  const outcome = {
    id: `out-${randomUUID().slice(0, 8)}`,
    counterpartyKey: key,
    counterparty: cleanName,
    ruleId: String(ruleId || "general").slice(0, 60),
    topic: String(topic || ruleId).slice(0, 120),
    requestedPosition: String(requestedPosition || "").slice(0, 500),
    landedPosition: String(landedPosition || "").slice(0, 500),
    concessionTier: ["standard", "fallback_1", "fallback_2", "walk_away", "custom"].includes(concessionTier)
      ? concessionTier
      : "custom",
    accepted: Boolean(accepted),
    matterId,
    recordedBy: actor,
    recordedAt: now,
  };

  // Reflect outcome in counterparty profile automatically while keeping it editable/resettable
  const existingProfile = base.counterparties[key] || {
    key,
    name: cleanName,
    preferredPaper: "unknown",
    typicalCycleDays: null,
    knownPositions: [],
    notes: "",
  };
  const filtered = (existingProfile.knownPositions || []).filter((p) => p.topic !== outcome.ruleId);
  const nextProfile = {
    ...existingProfile,
    knownPositions: [
      ...filtered,
      {
        topic: outcome.ruleId,
        stance: outcome.landedPosition || outcome.requestedPosition || `${outcome.concessionTier} position`,
        concessionTier: outcome.concessionTier,
        confidence: "observed",
      },
    ],
    updatedBy: actor,
    updatedAt: now,
  };

  return {
    ...base,
    counterparties: { ...base.counterparties, [key]: nextProfile },
    outcomes: [...base.outcomes, outcome],
    updatedAt: now,
  };
}

export function resetCounterpartyMemory(store, counterpartyName) {
  const base = createMemoryStore(store);
  const key = normalizeKey(counterpartyName);
  const nextCounterparties = { ...base.counterparties };
  const existed = Boolean(nextCounterparties[key]);
  delete nextCounterparties[key];
  return {
    store: {
      ...base,
      counterparties: nextCounterparties,
      outcomes: base.outcomes.filter((o) => o.counterpartyKey !== key),
      updatedAt: new Date().toISOString(),
    },
    removed: existed,
  };
}

export function generateWeeklyPlaybookGapReport(
  docs = [],
  playbooks = [],
  memoryStore = null,
  { windowDays = 7, now = new Date() } = {},
) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const cutoffMs = nowMs - windowDays * 86_400_000;
  const primaryPlaybook = (playbooks || [])[0] || starterMsa();
  const knownRuleIds = new Set((primaryPlaybook.rules || []).map((r) => r.id));

  const frictionByRule = new Map();
  const missingHints = new Map();
  const counterpartyFriction = new Map();

  function bumpRule(ruleId, topic, matterId, tier, reason) {
    const entry = frictionByRule.get(ruleId) || {
      ruleId,
      topic: topic || ruleId,
      occurrences: 0,
      walkAwayCount: 0,
      fallback2Count: 0,
      unmappedRule: !knownRuleIds.has(ruleId),
      evidenceMatters: new Set(),
      reasons: [],
    };
    entry.occurrences += 1;
    if (tier === "walk_away") entry.walkAwayCount += 1;
    if (tier === "fallback_2") entry.fallback2Count += 1;
    if (matterId) entry.evidenceMatters.add(matterId);
    if (reason && entry.reasons.length < 3) entry.reasons.push(reason);
    frictionByRule.set(ruleId, entry);
  }

  for (const doc of docs) {
    const risk = scoreDocumentRisk(doc, { playbook: doc.settings?.playbook || primaryPlaybook });
    for (const c of risk.clauseScores || []) {
      if (c.rung === "walk_away" || c.rung === "fallback_2" || c.score >= 70) {
        bumpRule(c.ruleId, c.title || c.ruleId, doc.id, c.rung, c.title);
      }
    }
    for (const hint of risk.missingClauseHints || []) {
      const id = hint.ruleId || hint.id || hint.title;
      const h = missingHints.get(id) || {
        ruleId: id,
        topic: hint.title,
        occurrences: 0,
        evidenceMatters: new Set(),
        reason: hint.reason,
      };
      h.occurrences += 1;
      h.evidenceMatters.add(doc.id);
      missingHints.set(id, h);
    }
  }

  const outcomes = (memoryStore?.outcomes || []).filter((o) => {
    const ts = Date.parse(o.recordedAt || 0);
    return !Number.isFinite(ts) || ts >= cutoffMs;
  });

  for (const out of outcomes) {
    if (out.concessionTier === "fallback_2" || out.concessionTier === "walk_away" || out.concessionTier === "custom" || !out.accepted) {
      bumpRule(out.ruleId, out.topic, out.matterId, out.concessionTier, out.landedPosition || out.requestedPosition);
      const cp = counterpartyFriction.get(out.counterparty) || { counterparty: out.counterparty, escalations: 0, topics: new Set() };
      cp.escalations += 1;
      cp.topics.add(out.ruleId);
      counterpartyFriction.set(out.counterparty, cp);
    }
  }

  const gaps = [];

  for (const entry of frictionByRule.values()) {
    const severity = entry.walkAwayCount > 0 || entry.occurrences >= 3 ? "high" : "medium";
    const suggestedPlaybookUpdate = entry.unmappedRule
      ? `Add a dedicated playbook rule and 4-rung fallback ladder for "${entry.topic}".`
      : entry.walkAwayCount > 0
        ? `Tighten or clarify "${entry.topic}" fallback_2 boundary and pre-approve conditional escalation criteria.`
        : `Add pre-approved fallback_1 wording for "${entry.topic}" to reduce recurring review friction.`;
    gaps.push({
      ruleId: entry.ruleId,
      topic: entry.topic,
      gapType: entry.unmappedRule ? "missing_rule" : "recurring_deviation",
      severity,
      frequency: entry.occurrences,
      walkAwayCount: entry.walkAwayCount,
      evidenceMatters: [...entry.evidenceMatters],
      suggestedPlaybookUpdate,
    });
  }

  for (const hint of missingHints.values()) {
    gaps.push({
      ruleId: hint.ruleId,
      topic: hint.topic,
      gapType: "missing_clause_coverage",
      severity: hint.occurrences >= 2 ? "high" : "medium",
      frequency: hint.occurrences,
      walkAwayCount: 0,
      evidenceMatters: [...hint.evidenceMatters],
      suggestedPlaybookUpdate: `Add automated intake & playbook check for "${hint.topic}": ${hint.reason}`,
    });
  }

  gaps.sort((a, b) => {
    const sevRank = { high: 2, medium: 1, low: 0 };
    return (sevRank[b.severity] - sevRank[a.severity]) || (b.frequency - a.frequency);
  });

  const topCounterpartyFriction = [...counterpartyFriction.values()]
    .map((c) => ({ counterparty: c.counterparty, escalations: c.escalations, topics: [...c.topics] }))
    .sort((a, b) => b.escalations - a.escalations)
    .slice(0, 10);

  return {
    generatedAt: new Date(nowMs).toISOString(),
    windowDays,
    totalMattersAnalyzed: docs.length,
    outcomesReviewed: outcomes.length,
    gapCount: gaps.length,
    gaps,
    topCounterpartyFriction,
  };
}
