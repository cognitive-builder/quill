import test from "node:test";
import assert from "node:assert/strict";
import {
  computePlaybookScorecard,
  LADDER_RUNGS,
  normalizeRule,
  starterMsa,
  validatePlaybook,
} from "../src/domain/playbook.js";
import { firstPassPayload, FIRST_PASS_STAGES, collectFirstPass } from "../src/domain/firstpass.js";

test("normalizeRule preserves backward compatibility and populates 4-rung executable ladder", () => {
  const legacy = normalizeRule({
    id: "cap",
    name: "Liability Cap",
    instruction: "Check aggregate cap.",
    preferred: "24 months fees",
    fallback: "12 months fees",
    unacceptable: ["3 months fees"],
    priority: "High",
  });
  for (const rung of LADDER_RUNGS) {
    assert.ok(legacy.ladder[rung], `expected rung ${rung}`);
    assert.equal(typeof legacy.ladder[rung].guidance, "string");
    assert.equal(typeof legacy.ladder[rung].approverRole, "string");
  }
  assert.equal(legacy.ladder.standard.approverRole, "reviewer");
  assert.equal(legacy.ladder.fallback_1.approverRole, "legal_manager");
  assert.equal(legacy.ladder.fallback_2.approverRole, "general_counsel");
  assert.equal(legacy.ladder.walk_away.requiresExecutiveException, true);

  const custom = validatePlaybook({
    name: "Enterprise MSA v4",
    kind: "msa",
    version: 4,
    rules: [
      {
        id: "liability",
        name: "Limitation of Liability",
        instruction: "Require mutual 12+ month cap.",
        ladder: {
          standard: { label: "Standard", guidance: "24 months", approverRole: "reviewer" },
          fallback_1: {
            label: "Fallback 1",
            guidance: "12 months + 2x super-cap",
            approverRole: "legal_manager",
            autoAcceptIfCounterpartyMatches: false,
          },
          fallback_2: { label: "Fallback 2", guidance: "12 months flat", approverRole: "general_counsel" },
          walk_away: { label: "Walk-away", guidance: "Below 6 months", requiresExecutiveException: true },
        },
        conditionalApprovers: [
          { when: "dealVariables.contractValueUsd >= 1000000", approverRole: "finance_sox", reason: "SOX >= $1M" },
        ],
      },
    ],
  });
  assert.equal(custom.rules[0].conditionalApprovers.length, 1);
  assert.equal(custom.rules[0].conditionalApprovers[0].approverRole, "finance_sox");
});

test("starterMsa exposes conditional approvers and computePlaybookScorecard summarizes outcomes", () => {
  const pb = starterMsa();
  const liab = pb.rules.find((r) => r.id === "liability");
  assert.ok(liab.conditionalApprovers.some((c) => c.approverRole === "finance_sox"));
  assert.ok(liab.conditionalApprovers.some((c) => c.approverRole === "privacy_dpo"));

  const doc = {
    findings: [
      { ruleId: "payment", outcome: "Passed", clauseId: "p1" },
      { ruleId: "law", outcome: "Fallback acceptable", clauseId: "p9" },
      { ruleId: "liability", outcome: "Flagged", clauseId: "p6" },
    ],
    changes: [
      { id: "c1", ruleId: "liability", clauseId: "p6", status: "proposed", escalated: true },
    ],
  };
  const card = computePlaybookScorecard(doc, pb);
  assert.equal(card.evaluated, 3);
  assert.equal(card.withinPlaybook, 2);
  assert.equal(card.passRate, 67);
  assert.equal(card.status, "escalation_required");
  assert.equal(card.counts.escalated, 1);
});

test("firstPassPayload injects defined terms, scope disclosure, and collectFirstPass emits 6 glass-box stages", async () => {
  const doc = {
    revision: 2,
    clauses: [
      { id: "p1", kind: "p", text: '1. "Client Data" means all data provided by Client.' },
      { id: "p2", kind: "p", text: "2. Provider liability shall not exceed three (3) months of fees." },
    ],
    changes: [],
    comments: [],
    settings: { party: "Buyer", style: "Market", jurisdiction: "New York" },
  };
  const payload = firstPassPayload(doc, doc.settings);
  assert.ok(payload.definedTerms.some((t) => t.term === "Client Data"));
  assert.equal(payload.scopeDisclosure.clausesTotal, 2);

  const seen = [];
  await collectFirstPass(
    doc,
    { settings: doc.settings },
    {
      enabled: true,
      onStage: (stage) => seen.push(stage.id),
      complete: async () => JSON.stringify({ findings: [] }),
    },
  );
  assert.deepEqual(
    seen,
    FIRST_PASS_STAGES.map((s) => s.id),
  );
});
