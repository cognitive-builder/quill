import assert from "node:assert/strict";
import test from "node:test";
import { computeUsageDashboard } from "../src/domain/usage.js";

test("empty workspace reports that no recorded activity exists", () => {
  const usage = computeUsageDashboard();
  assert.equal(usage.recordedActivity, false);
  assert.equal(usage.emptyMessage, "No recorded activity exists in this workspace.");
  assert.equal(usage.totals.contracts, 0);
  assert.equal(usage.totals.aiUsageEvents, 0);
  assert.equal(usage.value.recordedValueUsd, null);
  assert.equal(usage.turnaround.avgCycleDays, null);
  assert.equal(usage.playbookAdherence.withinPlaybookPct, null);
  assert.equal(usage.intake.deflectionRatePct, null);
  assert.deepEqual(usage.recent, []);
  assert.equal("daysSavedVsBaseline" in usage, false);
  assert.equal("baselineCycleDays" in usage, false);
  assert.equal(JSON.stringify(usage).includes("ROI"), false);
});

test("counts come from stored versions, decisions, values, and usage rows", () => {
  const docs = [
    {
      id: "msa",
      title: "Hosting MSA",
      businessUnitId: "ops",
      createdAt: "2026-01-02T00:00:00Z",
      dealVariables: { contractValueUsd: 120_000 },
      firstPassTrace: { completedAt: "2026-01-03T00:00:00Z", stages: [{ id: "paper" }] },
      versions: [{ createdAt: "2026-01-02T00:00:00Z" }, { createdAt: "2026-01-04T00:00:00Z" }],
      comments: [{ createdAt: "2026-01-04T12:00:00Z", text: "Check cap" }],
      rounds: [{
        createdAt: "2026-01-05T00:00:00Z",
        returns: [{ createdAt: "2026-01-06T00:00:00Z" }],
      }],
      changes: [
        { id: "c1", status: "accepted" },
        { id: "c2", status: "rejected" },
        { id: "c3", status: "proposed" },
      ],
      approvals: [
        { id: "a1", status: "approved", decidedAt: "2026-01-07T00:00:00Z" },
        { id: "a2", status: "pending" },
      ],
      lifecycle: {
        history: [
          { to: "internal_review", at: "2026-01-03T00:00:00Z" },
          { to: "active", at: "2026-01-08T00:00:00Z" },
        ],
      },
      clauses: [{ id: "p", text: "Fees are $120,000." }],
    },
    {
      id: "nda",
      title: "NDA",
      clauses: [{ id: "p", text: "Fees are $50,000." }],
      changes: [{ id: "c4", status: "tracked" }],
    },
  ];
  const usage = computeUsageDashboard(docs, {
    businessUnits: [{ id: "ops", name: "Operations" }],
    usageLog: [{ at: "2026-01-09T00:00:00Z", actor: "alex", action: "ask", documentId: "msa" }],
    workflowSessions: [
      { id: "s1", status: "generated", createdAt: "2026-01-01T00:00:00Z", deflection: { route: "self_service" } },
      { id: "s2", status: "in_progress", createdAt: "2026-01-01T01:00:00Z" },
    ],
    now: "2026-02-01T00:00:00Z",
  });

  assert.equal(usage.recordedActivity, true);
  assert.equal(usage.emptyMessage, null);
  assert.equal(usage.dataProvenance, "derived_strictly_from_workspace_records");
  assert.equal(usage.totals.contracts, 2);
  assert.equal(usage.totals.recordedReviews, 1);
  assert.equal(usage.totals.savedVersions, 2);
  assert.equal(usage.totals.comments, 1);
  assert.equal(usage.totals.sentRounds, 1);
  assert.equal(usage.totals.returnedRounds, 1);
  assert.equal(usage.totals.aiUsageEvents, 1);
  assert.equal(usage.totals.intakeSessions, 2);
  assert.equal(usage.reviewOutcomes.accepted, 1);
  assert.equal(usage.reviewOutcomes.rejected, 1);
  assert.equal(usage.reviewOutcomes.proposed, 1);
  assert.equal(usage.reviewOutcomes.tracked, 1);
  assert.equal(usage.reviewOutcomes.total, 4);
  assert.equal(usage.approvalOutcomes.approved, 1);
  assert.equal(usage.approvalOutcomes.pending, 1);
  assert.equal(usage.value.recordedValueUsd, 120_000);
  assert.equal(usage.value.recordedValueCount, 1);
  assert.equal(usage.value.inferredValueCount, 1);
  assert.equal(usage.turnaround.slaTracked, 1);
  assert.equal(usage.turnaround.avgCycleDays, 5);
  assert.equal(usage.intake.tracked, 1);
  assert.equal(usage.intake.selfService, 1);
  assert.equal(usage.units[0].buName, "Operations");
  assert.equal(usage.units[0].contracts, 1);
  assert.equal(usage.activity.counted, 8);
  assert.equal(usage.activity.dated, 8);
  assert.equal(usage.activity.undated, 0);
  assert.equal(usage.months.reduce((sum, row) => sum + row.count, 0), usage.activity.counted);
  assert.deepEqual(usage.months, [{ month: "2026-01", count: 8 }]);
  assert.equal(usage.recent[0].kind, "ai_usage");
  assert.equal(usage.usageLog[0].action, "ask");
});

test("month bars count only the same dated activity items as the tiles", () => {
  const usage = computeUsageDashboard([
    {
      id: "msa",
      createdAt: "2026-03-01T00:00:00Z",
      versions: [{ createdAt: "2026-01-02T00:00:00Z" }, { createdAt: "not-a-date" }],
      comments: [{ createdAt: "2026-02-02T00:00:00Z" }],
      lifecycle: { history: [{ to: "active", at: "2026-04-01T00:00:00Z" }] },
      approvals: [{ status: "approved", decidedAt: "2026-04-02T00:00:00Z" }],
    },
  ], {
    workflowSessions: [{ createdAt: "2026-02-03T00:00:00Z" }],
    usageLog: [{ at: "2026-01-09T00:00:00Z", action: "ask" }],
  });
  assert.equal(usage.totals.savedVersions, 2);
  assert.equal(usage.activity.counted, 5);
  assert.equal(usage.activity.dated, 4);
  assert.equal(usage.activity.undated, 1);
  assert.deepEqual(usage.months, [
    { month: "2026-01", count: 2 },
    { month: "2026-02", count: 2 },
  ]);
  assert.equal(usage.months.reduce((sum, row) => sum + row.count, 0), usage.activity.dated);
});

test("month bars keep empty months between the first and last recorded activity", () => {
  const usage = computeUsageDashboard([
    {
      id: "msa",
      versions: [{ createdAt: "2026-01-02T00:00:00Z" }, { createdAt: "2026-04-04T00:00:00Z" }],
    },
  ]);
  assert.deepEqual(usage.months, [
    { month: "2026-01", count: 1 },
    { month: "2026-02", count: 0 },
    { month: "2026-03", count: 0 },
    { month: "2026-04", count: 1 },
  ]);
  assert.equal(usage.months.reduce((sum, row) => sum + row.count, 0), usage.activity.dated);
});

test("stored playbook rules count as a recorded review without a first-pass timestamp", () => {
  const usage = computeUsageDashboard([{ id: "msa", title: "MSA", rules: [{ ruleId: "payment", outcome: "Passed" }] }]);
  assert.equal(usage.totals.recordedReviews, 1);
  assert.equal(usage.recent.length, 0);
});

test("missing timestamps and unfinished intake do not invent outcomes", () => {
  const usage = computeUsageDashboard(
    [{ id: "draft", title: "Draft", versions: [{ createdAt: "not-a-date" }], changes: [{}] }],
    { workflowSessions: [{ status: "ready", generatedArtifacts: [] }] },
  );
  assert.equal(usage.recordedActivity, true);
  assert.equal(usage.reviewOutcomes.proposed, 1);
  assert.equal(usage.turnaround.slaTracked, 0);
  assert.equal(usage.turnaround.avgCycleDays, null);
  assert.equal(usage.intake.tracked, 0);
  assert.equal(usage.intake.deflectionRatePct, null);
  assert.equal(usage.recent.length, 0);
  assert.equal(usage.activity.counted, 2);
  assert.equal(usage.activity.undated, 2);
  assert.deepEqual(usage.months, []);
});
