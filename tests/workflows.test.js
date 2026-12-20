import test from "node:test";
import assert from "node:assert/strict";
import {
  addBusinessDays,
  createWorkflowSession,
  dateDiff,
  evaluateCalculation,
  evaluateCondition,
  nextBusinessDay,
  parseCsvTable,
  pushSessionToWorkflow,
  seedWorkflows,
  updateWorkflowSession,
} from "../src/domain/workflows.js";

test("business-day date math, CSV lookup, safe arithmetic, and Show-If conditions evaluate deterministically", () => {
  // 2026-07-04 is Saturday -> nextBusinessDay is Monday 2026-07-06
  assert.equal(nextBusinessDay("2026-07-04"), "2026-07-06");
  // 2026-07-01 (Wednesday) + 10 business days = 2026-07-15 (Wednesday)
  assert.equal(addBusinessDays("2026-07-01", 10), "2026-07-15");
  assert.equal(dateDiff("2026-07-01", "2026-07-15", "business"), 10);
  assert.equal(dateDiff("2026-07-01", "2026-07-15", "calendar"), 14);

  const csv = parseCsvTable("state,courts\nNew York,NY County\nDelaware,New Castle DE");
  assert.equal(evaluateCalculation("lookupCsv('t', 'state', governingLaw, 'courts')", { governingLaw: "Delaware" }, { t: csv }), "New Castle DE");
  assert.equal(evaluateCalculation("(base + extra) * 2", { base: 1000, extra: 250 }), 2500);

  assert.equal(evaluateCondition("paperOrigin == 'counterparty' && contractValueUsd < 50000", { paperOrigin: "counterparty", contractValueUsd: 30000 }), true);
  assert.equal(evaluateCondition("paperOrigin == 'counterparty' && contractValueUsd < 50000", { paperOrigin: "our_paper", contractValueUsd: 30000 }), false);
});

test("starter Mutual NDA workflow computes CSV venues, notice deadlines, entity cross-refs, Data Manager edit, and Cross-Workflow Push", () => {
  const [nda, orderForm] = seedWorkflows();
  // Partial pre-fill leaves missingVariables + continuationUrl
  const partial = createWorkflowSession(nda, {
    counterpartyName: "Halvorsen Analytics, Inc.",
    effectiveDate: "2026-07-01",
    governingLaw: "Delaware",
  });
  assert.equal(partial.status, "in_progress");
  assert.ok(partial.missingVariables.includes("purpose"));
  assert.ok(partial.missingVariables.includes("signatories"));
  assert.match(partial.continuationUrl, /workflow=wf-mutual-nda/);
  assert.equal(partial.variables.noticeDeadlineDate, "2026-07-15");
  assert.equal(partial.variables.venueCourts, "New Castle County DE");

  // Edit & complete session in Data Manager
  const completed = updateWorkflowSession(nda, partial, {
    purpose: "Cloud Analytics Pilot",
    confidentialityYears: 5,
    includeAiBan: true,
    signatories: [
      { id: "s1", fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridian.example" },
      { id: "s2", fullName: "Dana Lindqvist", title: "GC", email: "dana@halvorsen.example" },
    ],
    primarySignatory: "s2",
  });
  assert.equal(completed.status, "ready");
  assert.equal(completed.revision, 2);
  assert.equal(completed.variables.signatoryCount, 2);
  assert.equal(completed.variables.primarySignatoryResolved.fullName, "Dana Lindqvist");

  // Push completed NDA session into Order Form workflow carrying matching variables
  const pushed = pushSessionToWorkflow(completed, orderForm);
  assert.equal(pushed.workflowId, "wf-vendor-order");
  assert.equal(pushed.pushedFromSessionId, completed.id);
  assert.equal(pushed.variables.counterpartyName, "Halvorsen Analytics, Inc.");
  assert.equal(pushed.variables.effectiveDate, "2026-07-01");
  assert.equal(pushed.variables.signatories.length, 2);
});
