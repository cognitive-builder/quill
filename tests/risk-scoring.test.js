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
  assert.equal(result.clauseScores[0].exposureUsd, 1_500_000);

  assert.equal(result.acceptCandidates.length, 1);
  assert.equal(result.acceptCandidates[0].ruleId, "law");
  assert.equal(result.acceptCandidates[0].triage, "accept_candidate");

  // Missing clause hints for PII without DPA, AI without training ban, SaaS without SLA
  const hintIds = result.missingClauseHints.map((h) => h.id);
  assert.ok(hintIds.includes("hint:dpa-security"));
  assert.ok(hintIds.includes("hint:ai-training"));
  assert.ok(hintIds.includes("hint:sla"));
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
