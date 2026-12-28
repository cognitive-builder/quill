import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { extractDealMetrics, scoreDocumentRisk } from "../src/domain/risk.js";
import { starterMsa } from "../src/domain/playbook.js";
import { createHandler } from "../src/server/server.js";
import { create, update } from "../src/server/state.js";
import { insertMissingClause } from "../src/domain/redlines.js";

function uploaded(...lines) {
  return create("supplier", {
    title: "Supplier services agreement",
    clauses: lines.map((text, i) => ({ id: `p${i + 1}`, kind: "p", text })),
  });
}

test("a fresh upload separates the fee from insurance and flags unlimited liability before review", () => {
  const text = "Fees are $50,000. Provider shall maintain $5,000,000 in insurance. Provider assumes unlimited liability.";
  const doc = uploaded(text);
  const risk = scoreDocumentRisk(doc);
  assert.equal(risk.dealMetrics.contractValueUsd, 50_000);
  assert.equal(risk.dealMetrics.contractValueSource, "inferred");
  assert.ok(risk.overallScore >= 75);
  assert.equal(risk.escalateEarly, true);
  assert.equal(risk.highRiskCount, 1);
  assert.equal(risk.totalExposureUsd, null, "an unlimited term has no defensible dollar estimate");
  const [issue] = risk.clauseScores;
  assert.equal(issue.ruleId, "liability");
  assert.equal(issue.changeId, null);
  assert.equal(issue.acceptCandidate, false);
  assert.equal(issue.citation.clauseId, "p1");
  assert.equal(text.slice(issue.citation.start, issue.citation.end), "unlimited liability");
  assert.deepEqual(doc.changes, []);
  assert.deepEqual(doc.rules, []);
});

test("an insurance requirement and a carve-out do not hide an explicit unlimited liability term", () => {
  const doc = uploaded("Provider must carry $5,000,000 in insurance and assumes unlimited liability for fraud but not negligence.");
  const risk = scoreDocumentRisk(doc);
  assert.equal(risk.dealMetrics.contractValueUsd, null);
  assert.equal(risk.dealMetrics.uncapped, true);
  assert.equal(risk.clauseScores[0].citation.quote, "unlimited liability");
  assert.equal(risk.escalateEarly, true);
});

test("only a clear price is inferred, and positive deal metadata takes precedence", () => {
  const doc = uploaded(
    "Insurance limits: $5,000,000. Implementation fee: USD 12K.",
    "Total contract value: $1.25 million. Liability is capped at USD 4 million.",
  );
  const inferred = extractDealMetrics(doc);
  assert.equal(inferred.contractValueUsd, 1_250_000);
  assert.equal(inferred.contractValueCitation.clauseId, "p2");
  doc.dealVariables = { contractValueUsd: 87_000 };
  const recorded = extractDealMetrics(doc);
  assert.equal(recorded.contractValueUsd, 87_000);
  assert.equal(recorded.contractValueSource, "metadata");
  assert.equal(recorded.contractValueCitation, null);
  assert.equal(extractDealMetrics(doc, { contractValueUsd: 23_456 }).contractValueUsd, 23_456);

  for (const [text, expected] of [
    ["Insurance: $3 million; service fees are USD 42K; late fees are $400.", 42_000],
    ["The fixed fee is $27,500.25 and the liability cap is $1,000,000.", 27_500.25],
    ["Fees: $50,000, insurance: $5,000,000.", 50_000],
    ["Payment terms: Fees are $50,000 and a $100,000 penalty applies for breach.", 50_000],
    ["Service fees: $25,000 USD.", 25_000],
    ["Fees for the initial term total USD 35000.", 35_000],
    ["Contract total: US$50K. Total fees: $50,000.", 50_000],
    ["Client shall pay Provider $50,000 for the services.", 50_000],
    ["Client shall pay a subscription fee of $500.", 500],
  ]) {
    assert.equal(extractDealMetrics(uploaded(text)).contractValueUsd, expected, text);
  }
});

test("unpriced, ambiguous, conditional and non-deal amounts do not generate a contract value", () => {
  for (const text of [
    "Provider maintains $5,000,000 in liability insurance.",
    "Aggregate liability is limited to fees of $1,200,000.",
    "Liability is capped at the lesser of fees paid and the contract value of $3,000,000.",
    "The sole remedy is the contract value of $50,000.",
    "Late fees are $1,500. The termination fee is $100,000.",
    "The liquidated damages penalty is $80,000. Attorneys’ fees are $35,000.",
    "Total insurance value: USD 8M. Reimburse expenses up to $50,000.",
    "Total amount: $2,000,000 of liability coverage.",
    "Fees shall not exceed $600,000.",
    "If approved, fees are $70,000.",
    "The proposed contract price of $200,000 is nonbinding.",
    "Fees are $15,000, subject to approval.",
    "Fees are $20,000 to $70,000.",
    "Fees are $20,000 or $70,000.",
    "Fees are $50,000, or $40,000 if prepaid.",
    "Fees are $50,000 and an additional $15,000 on delivery.",
    "Fees are $1,000, $2,000 and $3,000.",
    "Service fees: $75,000. Additional fees: $5,000.",
    "Fees: $12,000. Fees: $19,000.",
    "Total contract value: USD 300,000. Total contract value: USD 400,000.",
    "Monthly subscription fee is USD 12,000.",
    "Fees are $10,000 a month.",
    "Each customer shall pay $25,000 in fees.",
    "Fees are $1,000 per user.",
    "Fees are $1,000 annually per user.",
    "Fees are $1,000 for each location.",
    "Fees: CAD $75,000. Fees: $48,00.",
    "Consider the example of a $50,000 transaction.",
  ]) {
    const metrics = extractDealMetrics(uploaded(text));
    assert.equal(metrics.contractValueUsd, null, text);
    assert.equal(metrics.contractValueCitation, null, text);
  }
});

test("unassessed and stale drafts are unscored; a current, passed review stays low", () => {
  const draft = uploaded("Client shall pay undisputed invoices within 30 days of receipt.");
  assert.equal(scoreDocumentRisk(draft).overallScore, null);
  assert.equal(scoreDocumentRisk(draft).totalExposureUsd, null);
  const reviewed = update(draft, { type: "run", settings: draft.settings, ruleId: "payment", expectedRevision: 1 }, "Counsel");
  assert.equal(reviewed.rules[0].outcome, "Passed");
  assert.equal(scoreDocumentRisk(reviewed).overallScore, 10);
  for (const outcome of ["Stale", "Not run", "Needs review", "No supported match"]) {
    assert.equal(scoreDocumentRisk({ ...draft, rules: [{ outcome }] }).overallScore, null);
  }
});

test("one reviewed issue is not counted again as a finding, change or text signal", () => {
  const doc = uploaded("Provider’s aggregate liability is uncapped.");
  const rule = { id: "f", clauseId: "p1", ruleId: "liability", outcome: "Fallback acceptable" };
  doc.rules = [rule];
  doc.findings = [{ ...rule, ruleId: "pb:liability" }];
  doc.changes = [{ ...rule, id: "edit", status: "proposed", position: "Fallback" }];
  const risk = scoreDocumentRisk(doc);
  assert.equal(risk.clauseScores.length, 1);
  assert.equal(risk.clauseScores[0].changeId, "edit");
  assert.equal(risk.clauseScores[0].triage, "escalate");
  assert.equal(risk.acceptCandidates.length, 0);
  assert.equal(risk.highRiskCount, 1);
});

test("negated, hypothetical and insurance wording is not affirmative unlimited liability", () => {
  for (const text of [
    "Neither party assumes unlimited liability.",
    "Provider shall not have unlimited liability.",
    "Unlimited liability is expressly excluded.",
    "Liability shall not be unlimited.",
    "Would the provider accept unlimited liability?",
    "Provider maintains unlimited liability insurance.",
    "Provider will carry insurance for unlimited liability.",
    "The words ‘unlimited liability’ are deleted.",
    "Any term creating unlimited liability is void.",
  ]) {
    const risk = scoreDocumentRisk(uploaded(text));
    assert.equal(risk.dealMetrics.uncapped, false, text);
    assert.equal(risk.overallScore, null, text);
    assert.equal(risk.escalateEarly, false, text);
  }
});

test("extractDealMetrics parses USD value, term months, and liability cap lookback", () => {
  const doc = {
    clauses: [
      { id: "p1", kind: "p", text: "Total annual subscription fee is USD 2,400,000 for an initial term of three (3) years." },
      { id: "p2", kind: "p", text: "Provider aggregate liability shall not exceed fees paid in the prior three (3) months." },
    ],
    settings: { jurisdiction: "New York" },
  };
  const m = extractDealMetrics(doc);
  assert.equal(m.contractValueUsd, 2_400_000);
  assert.equal(m.termMonths, 36);
  assert.equal(m.liabilityCapMonths, 3);
  assert.equal(m.governingLaw, "New York");
});

test("scoreDocumentRisk ranks high-exposure liability above fallback Accept? candidates and detects missing clause hints", () => {
  const doc = {
    clauses: [
      { id: "p1", kind: "p", text: "Annual SaaS platform fees are $2,000,000 for AI analytics over student PII records." },
      { id: "p2", kind: "p", text: "Provider aggregate liability is limited to three (3) months of fees." },
      { id: "p3", kind: "p", text: "This Agreement is governed by the laws of Delaware." },
    ],
    findings: [
      { id: "f1", ruleId: "liability", clauseId: "p2", outcome: "Flagged", priority: "High", title: "Liability Cap" },
      { id: "f2", ruleId: "law", clauseId: "p3", outcome: "Fallback acceptable", priority: "Medium", title: "Governing Law" },
    ],
    changes: [
      {
        id: "chg-cap",
        ruleId: "liability",
        clauseId: "p2",
        status: "proposed",
        priority: "High",
        title: "Raise liability cap to 12 months",
        before: "Provider aggregate liability is limited to three (3) months of fees.",
        after: "Provider aggregate liability is limited to twelve (12) months of fees.",
      },
    ],
    comments: [],
    settings: { jurisdiction: "New York" },
  };
  const result = scoreDocumentRisk(doc, { playbook: starterMsa() });
  assert.equal(result.escalateEarly, true);
  assert.ok(result.overallScore >= 75);
  assert.ok(result.clauseScores[0].ruleId === "liability");
  assert.ok(result.clauseScores[0].score > result.clauseScores[1].score);
  assert.equal(result.clauseScores[0].exposureUsd, 500_000);
  assert.match(result.clauseScores[0].whyItMatters, /\$2,000,000/);
  assert.match(result.clauseScores[0].whyItMatters, /\$500,000/);
  assert.doesNotMatch(JSON.stringify(result), /market standard|1\.5x|0\.75|0\.15/);

  assert.equal(result.acceptCandidates.length, 1);
  assert.equal(result.acceptCandidates[0].ruleId, "law");
  assert.equal(result.acceptCandidates[0].triage, "accept_candidate");

  // Missing clause hints for PII without DPA, AI without training ban, SaaS without SLA
  const hintIds = result.missingClauseHints.map((h) => h.id);
  assert.ok(hintIds.includes("hint:dpa-security"));
  assert.ok(hintIds.includes("hint:ai-training"));
  assert.ok(hintIds.includes("hint:sla"));
});

test("patient data in deal facts surfaces a missing health-data clause with a proposed insert, AI off", () => {
  const doc = uploaded(
    "Fees for the initial term total USD 2,400,000.",
    "The initial term is 12 months from the Effective Date.",
    "Each party’s aggregate liability shall not exceed the fees paid in the three (3) months preceding the claim.",
  );
  doc.settings = { ...(doc.settings || {}), instructions: "The vendor will host the clinic program and process patient data." };
  const risk = scoreDocumentRisk(doc);
  const hint = risk.missingClauseHints.find((row) => row.id === "hint:health-data");
  assert.ok(hint);
  assert.match(hint.title, /health-data or DPA/i);
  assert.match(hint.proposedInsert, /patient data/i);
  assert.doesNotMatch(hint.proposedInsert, /\$|%|market/i);
  assert.equal(risk.dealMetrics.contractValueUsd, 2_400_000);
  assert.equal(risk.dealMetrics.termMonths, 12);
  assert.equal(risk.dealMetrics.liabilityCapMonths, 3);
  assert.equal(risk.totalExposureUsd, 600_000);
});

test("dollar exposure uses only stated figures and stays blank when the fee period is unknown", () => {
  const priced = uploaded(
    "Annual subscription fees are USD 1,200,000.",
    "Each party’s aggregate liability shall not exceed the fees paid in the six (6) months preceding the claim.",
  );
  const metrics = extractDealMetrics(priced);
  assert.equal(metrics.feePeriodMonths, 12);
  assert.equal(metrics.liabilityCapMonths, 6);
  const scored = scoreDocumentRisk({
    ...priced,
    rules: [{ id: "f", ruleId: "liability", clauseId: "p2", outcome: "Flagged", title: "Liability cap", priority: "High" }],
  });
  assert.equal(scored.clauseScores[0].exposureUsd, 600_000);
  assert.match(scored.clauseScores[0].whyItMatters, /\$600,000/);

  const unknownPeriod = uploaded(
    "Fees are $50,000.",
    "Each party’s aggregate liability shall not exceed the fees paid in the three (3) months preceding the claim.",
  );
  const unknown = scoreDocumentRisk({
    ...unknownPeriod,
    rules: [{ id: "f", ruleId: "liability", clauseId: "p2", outcome: "Flagged", title: "Liability cap", priority: "High" }],
  });
  assert.equal(unknown.dealMetrics.contractValueUsd, 50_000);
  assert.equal(unknown.dealMetrics.feePeriodMonths, null);
  assert.equal(unknown.clauseScores[0].exposureUsd, null);
  assert.match(unknown.clauseScores[0].whyItMatters, /fee period is not stated/);
});

test("each ranked issue keeps its own why-it-matters, quote, and exposure", () => {
  const doc = uploaded(
    "Annual SaaS platform fees are $2,000,000.",
    "The initial term is 12 months from the Effective Date.",
    "Provider aggregate liability is limited to three (3) months of fees.",
    "Client shall pay undisputed invoices within fifteen (15) days of receipt.",
    "Provider owns all deliverables created under this Agreement.",
  );
  doc.changes = [
    {
      id: "chg-cap",
      ruleId: "liability",
      clauseId: "p3",
      status: "proposed",
      priority: "High",
      title: "Raise liability cap to 12 months",
      before: "Provider aggregate liability is limited to three (3) months of fees.",
      after: "Provider aggregate liability is limited to twelve (12) months of fees.",
    },
    {
      id: "chg-pay",
      ruleId: "payment",
      clauseId: "p4",
      status: "proposed",
      priority: "Medium",
      title: "Extend payment terms",
      before: "Client shall pay undisputed invoices within fifteen (15) days of receipt.",
      after: "Client shall pay undisputed invoices within thirty (30) days of receipt.",
    },
    {
      id: "chg-own",
      ruleId: "ownership",
      clauseId: "p5",
      status: "proposed",
      priority: "High",
      title: "Clarify deliverable ownership",
      before: "Provider owns all deliverables created under this Agreement.",
      after: "Client owns all deliverables created under this Agreement.",
    },
  ];
  const risk = scoreDocumentRisk(doc, { playbook: starterMsa() });
  const byRule = Object.fromEntries(risk.rankedIssues.map((item) => [item.ruleId, item]));
  assert.match(byRule.liability.whyItMatters, /liability clause/i);
  assert.match(byRule.liability.quote, /three \(3\) months of fees/);
  assert.ok(byRule.liability.exposureUsd > 0 || /Exposure is not stated|uncapped|dollar/i.test(byRule.liability.exposureBasis));
  assert.match(byRule.payment.whyItMatters, /payment clause/i);
  assert.doesNotMatch(byRule.payment.whyItMatters, /Liability is limited|Stated term is 12 months/);
  assert.match(byRule.payment.quote, /fifteen \(15\) days/);
  assert.equal(byRule.payment.exposureBasis, "Exposure is not stated.");
  assert.match(byRule.ownership.whyItMatters, /ownership clause/i);
  assert.doesNotMatch(byRule.ownership.whyItMatters, /Liability is limited|Stated term is 12 months/);
  assert.match(byRule.ownership.quote, /Provider owns all deliverables/);
  assert.equal(byRule.ownership.exposureBasis, "Exposure is not stated.");
});

test("ranked clause scores stay between 0 and 100", () => {
  const doc = uploaded("Provider’s aggregate liability is uncapped.");
  doc.rules = [{ id: "f", clauseId: "p1", ruleId: "liability", outcome: "Flagged", title: "Liability cap", priority: "High" }];
  const risk = scoreDocumentRisk(doc);
  assert.ok(risk.rankedIssues.length >= 1);
  for (const issue of risk.rankedIssues) {
    assert.ok(issue.score >= 0 && issue.score <= 100);
    assert.equal(issue.rank >= 1, true);
  }
  assert.equal(risk.rankedIssues[0].score, Math.max(...risk.rankedIssues.map((item) => item.score)));
});

test("a fact-inferred health-data hint can be proposed as an insert with AI off", () => {
  const doc = uploaded("Client shall pay undisputed invoices within 30 days of receipt.");
  doc.settings = {
    ...doc.settings,
    instructions: "Vendor will process patient data for the clinic scheduling program.",
  };
  insertMissingClause(doc, { hintId: "hint:health-data" }, "Counsel", 2);
  const inserted = doc.changes.find((change) => change.status === "proposed" && change.before === "");
  assert.ok(inserted);
  assert.match(inserted.after, /patient data/i);
  assert.match(inserted.title, /health-data or DPA/i);
  assert.doesNotMatch(inserted.after, /\$\d|market standard/i);
});

test("HTTP GET /api/risk returns live risk analysis and playbook scorecard", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-risk-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handler = createHandler({
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
  });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/risk?id=sample`);
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(typeof body.risk.overallScore, "number");
  assert.ok(Array.isArray(body.risk.clauseScores));
  assert.equal(typeof body.scorecard.passRate, "number");
});
