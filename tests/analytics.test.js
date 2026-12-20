import test from "node:test";
import assert from "node:assert/strict";
import { computeLegalOpsRoi } from "../src/domain/analytics.js";
import { seedBusinessUnits } from "../src/domain/vendors.js";
import { playbookStats } from "../src/client/insights-data.js";

test("Layer 6 Legal Ops ROI: computes turnaround, SLA, playbook adherence, deflection & BU x Clause heatmap", () => {
  const bus = seedBusinessUnits();
  const docs = [
    {
      id: "d1",
      title: "Enterprise MSA",
      businessUnitId: bus[0].id,
      lifecycle: {
        state: "active",
        history: [
          { from: "draft", to: "internal_review", at: "2026-01-01T00:00:00Z" },
          { from: "executed", to: "active", at: "2026-01-04T00:00:00Z" },
        ],
      },
      changes: [
        {
          id: "c1",
          clauseId: "p1",
          ruleId: "liability",
          priority: "High",
          status: "proposed",
          escalated: true,
          before: "unlimited liability",
        },
        {
          id: "c2",
          clauseId: "p2",
          ruleId: "payment",
          priority: "Medium",
          status: "accepted",
          position: "Fallback",
        },
      ],
      clauses: [
        { id: "p1", kind: "p", text: "Total value $500,000 with unlimited liability." },
        { id: "p2", kind: "p", text: "Payment Net 30 days." },
      ],
    },
    {
      id: "d2",
      title: "Healthcare NDA",
      businessUnitId: bus[1].id,
      lifecycle: {
        state: "executed",
        history: [
          { from: "draft", to: "internal_review", at: "2026-01-10T00:00:00Z" },
          { from: "signature", to: "executed", at: "2026-01-12T00:00:00Z" },
        ],
      },
      changes: [],
      clauses: [{ id: "h1", kind: "p", text: "Mutual confidentiality for 3 years." }],
    },
  ];

  const workflowSessions = [
    { id: "s1", status: "generated", deflection: { route: "self_service" } },
    { id: "s2", status: "generated", deflection: { route: "self_service" } },
    { id: "s3", status: "escalated", deflection: { route: "legal_review" } },
  ];

  const roi = computeLegalOpsRoi(docs, {
    businessUnits: bus,
    workflowSessions,
    baselineCycleDays: 14,
  });

  assert.equal(roi.dataProvenance, "derived_strictly_from_workspace_records");
  assert.equal(roi.totals.contracts, 2);
  assert.equal(roi.totals.activeContracts, 1);
  assert.equal(roi.turnaround.avgCycleDays, 2.5);
  assert.equal(roi.turnaround.medianCycleDays, 2.5);
  assert.equal(roi.turnaround.slaTracked, 2);
  assert.equal(roi.turnaround.slaMet, 2);
  assert.equal(roi.turnaround.slaCompliancePct, 100);
  assert.equal(roi.turnaround.daysSavedVsBaseline, 11.5);
  assert.equal(roi.deflectionRatePct, 67);
  assert.equal(roi.issueLanding.proposed, 1);
  assert.equal(roi.issueLanding.accepted, 1);

  const entRow = roi.heatmap.find((h) => h.buId === bus[0].id);
  assert.ok(entRow);
  assert.equal(entRow.clauses.liability.walkAways, 1);
  assert.equal(entRow.clauses.liability.deviations, 1);
});

test("No observations yields null rates and durations, not perfect compliance or measured zero", () => {
  const roi = computeLegalOpsRoi();
  assert.equal(roi.totals.contracts, 0);
  assert.deepEqual(roi.turnaround, {
    avgCycleDays: null,
    medianCycleDays: null,
    daysSavedVsBaseline: null,
    slaTracked: 0,
    slaMet: 0,
    slaCompliancePct: null,
  });
  assert.equal(roi.playbookAdherence.totalClausesEvaluated, 0);
  assert.equal(roi.playbookAdherence.withinPlaybookPct, null);
  assert.equal(roi.deflectionRatePct, null);
});

test("unreviewed liability alerts are not playbook outcomes and an escalated review counts once", () => {
  const draft = { id: "msa", clauses: [{ id: "cap", text: "Fees are $50,000. Provider accepts unlimited liability." }] };
  const preview = computeLegalOpsRoi([draft]);
  assert.equal(preview.playbookAdherence.totalClausesEvaluated, 0);
  assert.equal(preview.playbookAdherence.withinPlaybookPct, null);
  assert.equal(preview.heatmap[0].clauses.liability.avgRisk, null);

  const rule = { clauseId: "cap", ruleId: "liability", outcome: "Flagged" };
  const reviewed = computeLegalOpsRoi([{
    ...draft,
    rules: [rule],
    findings: [rule],
    changes: [{ ...rule, id: "edit", status: "proposed", escalated: true }],
  }]);
  assert.equal(reviewed.playbookAdherence.totalClausesEvaluated, 1);
  assert.equal(reviewed.playbookAdherence.withinPlaybookPct, 0);
  assert.equal(reviewed.heatmap[0].clauses.liability.walkAways, 1);
});

test("Edits, incomplete reviews, revoked signatures and invalid timestamps do not contribute cycles", () => {
  const start = { to: "internal_review", at: "2026-01-05T12:00:00Z" };
  const end = { to: "signature", at: "2026-01-08T12:00:00Z" };
  const docs = [
    { createdAt: start.at, updatedAt: end.at },
    { lifecycle: { history: [start] }, updatedAt: end.at },
    { lifecycle: { history: [end] }, updatedAt: end.at },
    { lifecycle: { history: [start, end, { ...start, at: "2026-01-09T12:00:00Z" }] } },
    { lifecycle: { history: [start, { ...end, at: "invalid" }] } },
    { lifecycle: { history: [start, { ...end, at: "2026-01-04T12:00:00Z" }] } },
    { lifecycle: { history: [start, { ...end, at: "2026-03-01T12:00:00Z" }] } },
  ];
  const roi = computeLegalOpsRoi(docs, { now: "2026-02-01T12:00:00Z" });
  assert.equal(roi.totals.contracts, docs.length);
  assert.equal(roi.turnaround.slaTracked, 0);
  assert.equal(roi.turnaround.avgCycleDays, null);
  assert.equal(roi.turnaround.slaCompliancePct, null);
  assert.equal(roi.heatmap[0].slaTracked, 0);
  assert.equal(roi.heatmap[0].avgCycleDays, null);
  assert.equal(roi.heatmap[0].clauses.liability.avgRisk, null);
});

test("SLA compares actual completion to the BU business-day deadline, not rounded calendar duration", () => {
  const docs = ["2026-01-12T12:00:00Z", "2026-01-12T12:01:00Z"].map((at) => ({
    businessUnitId: "legal",
    createdAt: "2026-01-09T12:00:00Z", // Friday
    lifecycle: { history: [{ to: "active", at }] },
  }));
  docs.push({ businessUnitId: "legal", lifecycle: { state: "draft" } });
  const roi = computeLegalOpsRoi(docs, {
    businessUnits: [{ id: "legal", policyOverrides: { turnaroundTargetBusinessDays: 1 } }],
    now: "2026-02-01T12:00:00Z",
  });
  assert.equal(roi.turnaround.avgCycleDays, 3);
  assert.equal(roi.turnaround.slaTracked, 2);
  assert.equal(roi.turnaround.slaMet, 1);
  assert.equal(roi.turnaround.slaCompliancePct, 50);
  assert.equal(roi.heatmap[0].contractCount, 3);
  assert.equal(roi.heatmap[0].slaTracked, 2);
});

test("Real zero-duration cycles and zero-percent outcomes remain numeric", () => {
  const at = "2026-01-05T12:00:00Z";
  const sameDay = {
    lifecycle: { history: [{ to: "approval", at }, { to: "signature", at }] },
    clauses: [{ id: "p", text: "Supplier may unilaterally amend this contract." }],
    changes: [{ id: "change", clauseId: "p", status: "proposed", ruleId: "amendments", escalated: true }],
  };
  const roi = computeLegalOpsRoi([sameDay], {
    memoryStore: { outcomes: [{ concessionTier: "walk_away" }] },
    workflowSessions: [{ status: "escalated" }],
  });
  assert.equal(roi.turnaround.avgCycleDays, 0);
  assert.equal(roi.turnaround.medianCycleDays, 0);
  assert.equal(roi.turnaround.slaCompliancePct, 100);
  assert.equal(roi.heatmap[0].avgCycleDays, 0);
  assert.equal(roi.playbookAdherence.withinPlaybookClauses, 0);
  assert.equal(roi.playbookAdherence.totalClausesEvaluated, 1);
  assert.equal(roi.playbookAdherence.withinPlaybookPct, 0);
  assert.equal(roi.deflectionRatePct, 0);

  const late = { createdAt: at, lifecycle: { history: [{ to: "active", at: "2026-02-01T12:00:00Z" }] } };
  const { turnaround } = computeLegalOpsRoi([late]);
  assert.equal(turnaround.slaCompliancePct, 0);
  assert.equal(turnaround.daysSavedVsBaseline, 0);
});

test("Dashboard and Reports agree for every current family; past negotiations are separate observations", () => {
  const docs = ["cure", "payment", "amendments", "custom-terms"].map((ruleId, i) => ({
    businessUnitId: i < 2 ? "a" : "b",
    clauses: [{ id: "p", text: `Provision ${i}` }],
    changes: [{ id: "c", clauseId: "p", status: "proposed", ruleId, escalated: i === 0 }],
  }));
  const memoryStore = { outcomes: [{ concessionTier: "walk_away" }] };
  const { heatmap, playbookAdherence, historicalConcessions } = computeLegalOpsRoi(docs, { memoryStore });
  const dashboard = playbookStats(heatmap);
  assert.equal(dashboard.total, 4);
  assert.equal(dashboard.within, 3);
  assert.equal(dashboard.total, playbookAdherence.totalClausesEvaluated);
  assert.equal(dashboard.within, playbookAdherence.withinPlaybookClauses);
  assert.equal(playbookAdherence.withinPlaybookPct, 75);
  assert.equal(playbookStats(heatmap, "b").within, 2);
  assert.equal(historicalConcessions.walk_away, 1);
  assert.equal(computeLegalOpsRoi([], { memoryStore }).playbookAdherence.withinPlaybookPct, null);
});

test("Self-service uses observed intake outcomes, including generated packets on ready sessions", () => {
  const drafts = [{ status: "in_progress" }, { status: "ready", generatedArtifacts: [] }];
  const pending = computeLegalOpsRoi([], { workflowSessions: drafts });
  assert.equal(pending.totals.intakeSessions, 2);
  assert.equal(pending.totals.intakeTracked, 0);
  assert.equal(pending.deflectionRatePct, null);

  const roi = computeLegalOpsRoi([], {
    workflowSessions: [...drafts, { status: "ready", generatedArtifacts: [{ name: "Order" }] }, { status: "kicked_out" }],
  });
  assert.equal(roi.totals.intakeSessions, 4);
  assert.equal(roi.totals.intakeTracked, 2);
  assert.equal(roi.totals.selfServiceDeflected, 1);
  assert.equal(roi.deflectionRatePct, 50);
});
