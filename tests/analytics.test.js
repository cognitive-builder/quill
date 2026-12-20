import test from "node:test";
import assert from "node:assert/strict";
import { computeLegalOpsRoi } from "../src/domain/analytics.js";
import { seedBusinessUnits } from "../src/domain/vendors.js";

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
  assert.equal(roi.turnaround.daysSavedVsBaseline, 11.5);
  assert.equal(roi.deflectionRatePct, 67);
  assert.equal(roi.issueLanding.proposed, 1);
  assert.equal(roi.issueLanding.accepted, 1);

  const entRow = roi.heatmap.find((h) => h.buId === bus[0].id);
  assert.ok(entRow);
  assert.equal(entRow.clauses.liability.walkAways, 1);
  assert.equal(entRow.clauses.liability.deviations, 1);
});
