import test from "node:test";
import assert from "node:assert/strict";
import {
  computePlaybookHistory,
  computePlaybookScorecard,
  LADDER_RUNGS,
  normalizeRule,
  playbookList,
  starterMsa,
  validatePlaybook,
} from "../src/domain/playbook.js";
import { firstPassPayload, FIRST_PASS_STAGES, runFirstPassTrace } from "../src/domain/firstpass.js";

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
  assert.equal(card.rulesChecked, 3);
  assert.equal(card.needChanges, 1);
  assert.equal(card.rules.find((rule) => rule.ruleId === "payment").pill, "passed");
  assert.equal(card.rules.find((rule) => rule.ruleId === "law").pill, "passed");
  assert.equal(card.rules.find((rule) => rule.ruleId === "liability").pill, "failed");
});

test("three-position playbooks still load as four-rung ladders", () => {
  const listed = playbookList([
    {
      id: "legacy-pay",
      name: "Legacy payment",
      version: 1,
      createdAt: "2026-01-01T00:00:00.000Z",
      playbook: {
        name: "Legacy payment",
        kind: "custom",
        rules: [
          {
            id: "pb:pay-window",
            name: "Payment window",
            instruction: "Invoices should be payable in thirty days.",
            preferred: "thirty (30) days",
            fallback: "twenty (20) days",
            unacceptable: ["fifteen (15) days"],
            priority: "High",
          },
        ],
      },
    },
  ]);
  const book = listed.find((item) => item.id === "legacy-pay");
  assert.ok(book);
  for (const rung of LADDER_RUNGS) assert.ok(book.playbook.rules[0].ladder[rung]);
  assert.equal(book.playbook.rules[0].ladder.standard.modelWording, "thirty (30) days");
  assert.equal(book.playbook.rules[0].ladder.fallback_1.modelWording, "twenty (20) days");
  assert.match(book.playbook.rules[0].ladder.walk_away.guidance, /fifteen \(15\) days/);
});

test("rungs keep optional extra-approver conditions and named approvers", () => {
  const rule = normalizeRule({
    id: "privacy",
    name: "Health data",
    instruction: "Require a DPA for health data.",
    preferred: "Processor shall sign a DPA",
    ladder: {
      fallback_2: {
        label: "Fallback 2",
        guidance: "DPA within 15 days",
        modelWording: "signed DPA within 15 days",
        approverRole: "privacy_dpo",
        approverName: "Priya Shah",
        extraApprover: {
          when: "health data",
          approverRole: "privacy_dpo",
          reason: "Privacy review for health data",
        },
      },
    },
  });
  assert.equal(rule.ladder.fallback_2.approverName, "Priya Shah");
  assert.equal(rule.ladder.fallback_2.extraApprover.reason, "Privacy review for health data");
});

test("playbook history uses real workspace findings and stays empty without reviews", () => {
  const pb = starterMsa();
  const empty = computePlaybookHistory([], pb);
  assert.equal(empty.hasHistory, false);
  assert.equal(empty.rules.payment.offStandardPct, null);
  assert.equal(empty.rules.payment.papersReviewed, 0);

  const history = computePlaybookHistory(
    [
      {
        id: "a",
        updatedAt: "2026-12-01T00:00:00.000Z",
        lifecycle: { state: "internal_review" },
        rules: [
          { ruleId: "payment", outcome: "Passed" },
          { ruleId: "liability", outcome: "Flagged" },
        ],
      },
      {
        id: "b",
        updatedAt: "2026-11-01T00:00:00.000Z",
        lifecycle: { state: "active" },
        rules: [
          { ruleId: "payment", outcome: "Fallback acceptable" },
          { ruleId: "liability", outcome: "Passed" },
        ],
      },
    ],
    pb,
    { now: new Date("2026-12-20T00:00:00.000Z"), windowDays: 90 },
  );
  assert.equal(history.hasHistory, true);
  assert.equal(history.rules.payment.papersReviewed, 2);
  assert.equal(history.rules.payment.offStandard, 1);
  assert.equal(history.rules.payment.offStandardPct, 50);
  assert.equal(history.rules.payment.landing.standard, 1);
  assert.equal(history.rules.payment.landing.fallback_1, 1);
  assert.equal(history.rules.liability.openPapers, 1);
  assert.equal(history.rules.renewal.hasHistory, false);
  assert.equal(history.rules.renewal.offStandardPct, null);
});

test("scorecard reads stored review findings when AI is off", () => {
  const pb = starterMsa();
  const card = computePlaybookScorecard(
    {
      rules: [
        { ruleId: "payment", outcome: "Flagged", clauseId: "p2" },
        { ruleId: "law", outcome: "Passed", clauseId: "p9" },
      ],
    },
    pb,
  );
  assert.equal(card.rulesChecked, 2);
  assert.equal(card.needChanges, 1);
  assert.equal(card.rules.find((rule) => rule.ruleId === "payment").pill, "failed");
  assert.equal(card.rules.find((rule) => rule.ruleId === "law").pill, "passed");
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
  await runFirstPassTrace(
    doc,
    { settings: doc.settings },
    {
      enabled: true,
      paceMs: 0,
      onStage: (stage) => {
        if (stage.status === "done") seen.push(stage.id);
      },
      complete: async () => JSON.stringify({ findings: [] }),
    },
  );
  assert.deepEqual(
    seen,
    FIRST_PASS_STAGES.filter((stage) => stage.id !== "router").map((s) => s.id),
  );
});
