import test from "node:test";
import assert from "node:assert/strict";
import {
  answerPortfolioQuestion,
  buildHorizonBrief,
  buildPortfolioRiskMap,
  searchRepository,
} from "../src/domain/portfolio.js";
import {
  createMemoryStore,
  generateWeeklyPlaybookGapReport,
  getCounterpartyProfile,
  recordNegotiationOutcome,
  resetCounterpartyMemory,
  upsertCounterpartyProfile,
} from "../src/domain/memory.js";
import { starterMsa } from "../src/domain/playbook.js";

const docs = [
  {
    id: "m1",
    title: "Meridian — Northstar Cloud MSA",
    matter: "Northstar Cloud Inc.",
    businessUnitId: "bu-enterprise",
    vendorId: "vnd-northstar",
    lifecycle: { state: "approval", ballInCourt: "legal" },
    approvals: [
      {
        id: "st1",
        approverRole: "vp_finance",
        approverLabel: "VP Finance",
        status: "pending",
        requestedAt: new Date(Date.now() - 48 * 3600_000).toISOString(),
        logicCondition: "Deal value > $250k",
      },
    ],
    changes: [
      {
        id: "chg1",
        clauseId: "c1",
        ruleId: "liability",
        title: "Unlimited liability exposure",
        priority: "High",
        status: "proposed",
        escalated: true,
        before: "unlimited liability",
      },
    ],
    clauses: [
      {
        id: "c1",
        kind: "p",
        text: "Total contract value is $600,000. Vendor demands unlimited liability and processes personal data under Delaware law.",
      },
    ],
  },
  {
    id: "m2",
    title: "Standard Mutual NDA — Solaris",
    matter: "Solaris Biotech Labs",
    businessUnitId: "bu-healthcare",
    lifecycle: { state: "executed", ballInCourt: "legal" },
    clauses: [
      {
        id: "n1",
        kind: "p",
        text: "Mutual confidentiality obligations survive for 3 years. Governed by the laws of the State of New York.",
      },
    ],
  },
];

test("Layer 5 Portfolio: Risk Map, Horizon Brief, Faceted Search & Multi-Doc Cited Q&A", () => {
  const riskMap = buildPortfolioRiskMap(docs);
  assert.equal(riskMap.totalContracts, 2);
  assert.equal(riskMap.totalPortfolioValueUsd, 600_000);
  const pt1 = riskMap.points.find((p) => p.docId === "m1");
  assert.equal(pt1.quadrant, "critical_high_value");
  assert.ok(pt1.overallRiskScore >= 70);

  const horizon = buildHorizonBrief(docs);
  assert.ok(horizon.urgent.some((u) => u.kind === "walk_away_risk" && u.docId === "m1"));
  assert.ok(horizon.urgent.some((u) => u.kind === "approval_sla" && u.docId === "m1"));
  assert.equal(horizon.readyToActivate.length, 1);
  assert.equal(horizon.readyToActivate[0].docId, "m2");

  const search = searchRepository(docs, "Delaware", { buId: "bu-enterprise", minRisk: 50 });
  assert.equal(search.total, 1);
  assert.equal(search.results[0].docId, "m1");
  assert.ok(search.results[0].citation.quote.includes("Delaware"));

  const qa = answerPortfolioQuestion(docs, "Which contracts specify New York law?");
  assert.equal(qa.matchedDocs, 1);
  assert.equal(qa.citations[0].docId, "m2");
  assert.equal(
    docs[1].clauses[0].text.slice(qa.citations[0].start, qa.citations[0].end),
    qa.citations[0].quote,
  );

  // Refuses fabrication when nothing matches
  const emptyQa = answerPortfolioQuestion(docs, "quantum teleportation indemnity");
  assert.equal(emptyQa.matchedDocs, 0);
  assert.equal(emptyQa.citations.length, 0);
});

test("Layer 5 Institutional Memory: inspect, edit, record outcomes, reset, and Weekly Playbook Gap Report", () => {
  let mem = createMemoryStore();
  assert.ok(getCounterpartyProfile(mem, "Northstar Cloud Inc."));

  mem = upsertCounterpartyProfile(
    mem,
    "Beacon Robotics Corp.",
    { preferredPaper: "customer_paper", typicalCycleDays: 7, notes: "Fast turnaround on standard MSA" },
    "GC",
  );
  assert.equal(getCounterpartyProfile(mem, "Beacon Robotics Corp.").typicalCycleDays, 7);

  mem = recordNegotiationOutcome(mem, {
    counterparty: "Beacon Robotics Corp.",
    ruleId: "ai_training_ban",
    topic: "AI Model Training Prohibition",
    requestedPosition: "Strict ban on training foundation models on Client Data",
    landedPosition: "Opt-out permitted only for anonymized telemetry",
    concessionTier: "fallback_2",
    accepted: false,
    matterId: "m1",
    actor: "Counsel",
  });

  const gapReport = generateWeeklyPlaybookGapReport(docs, [starterMsa()], mem, { windowDays: 7 });
  assert.equal(gapReport.totalMattersAnalyzed, 2);
  assert.ok(gapReport.gapCount >= 2);
  assert.ok(gapReport.gaps.some((g) => g.ruleId === "ai_training_ban" && g.gapType === "missing_rule"));
  assert.ok(gapReport.gaps.some((g) => g.ruleId === "liability" && g.severity === "high"));
  assert.ok(gapReport.topCounterpartyFriction.some((c) => c.counterparty === "Beacon Robotics Corp."));

  const reset = resetCounterpartyMemory(mem, "Beacon Robotics Corp.");
  assert.equal(reset.removed, true);
  assert.equal(getCounterpartyProfile(reset.store, "Beacon Robotics Corp."), null);
});
