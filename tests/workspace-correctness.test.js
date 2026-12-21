// Exercise the same persisted contract across consumers. A valid response
// shape alone does not tell a reviewer whether the decision was correct.
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { playbookStats, records } from "../src/client/insights-data.js";
import { buildApproverBoard, evaluateApprovals } from "../src/domain/approvals.js";
import { addBusinessDaysIso } from "../src/domain/lifecycle.js";
import { scoreDocumentRisk } from "../src/domain/risk.js";
import { resolveEffectivePolicy } from "../src/domain/vendors.js";
import { Workspace } from "../src/server/access.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { createHandler } from "../src/server/server.js";

async function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-journey-"));
  seedDemoWorkspace(new Workspace({ folder }), new Date("2026-12-20T15:30:00Z"));
  const handler = createHandler({ folder, env: {} });
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  return async (route, body, status = 200) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, `${route}: ${result.error || res.status}`);
    return result;
  };
}

test("a new agreement does not inherit its insurance limit as fees or Low as a default assessment", async (t) => {
  const call = await setup(t);
  async function create(title, text) {
    const doc = { title, clauses: [{ id: "p", kind: "p", text }] };
    return (await call("action", { author: "Counsel", action: { type: "import", doc } })).id;
  }
  const exposed = await create("Operations", "Fees are $50,000. Maintain $5,000,000 in insurance. Provider assumes unlimited liability.");
  const unscored = await create("Draft", "The vendor shall maintain $5,000,000 in insurance.");
  const { riskMap } = await call("portfolio");
  const { contracts } = await call("v1/contracts");
  const docs = records(riskMap.points, [], []);
  for (const [id, expected, band] of [[exposed, 50_000, "high"], [unscored, null, "unscored"]]) {
    const { risk } = await call(`risk?id=${id}`);
    const api = contracts.find((d) => d.id === id);
    const row = docs.find((d) => d.docId === id);
    assert.equal(row.risk, band);
    assert.ok(row.updatedAt);
    assert.equal(row.value, expected);
    assert.equal(api.contractValueUsd, expected);
    assert.equal(api.contractValueSource, expected ? "inferred" : null);
    assert.equal(risk.dealMetrics.contractValueUsd, expected);
    assert.equal(api.overallRiskScore, risk.overallScore);
    assert.equal(row.overallRiskScore, risk.overallScore);
    assert.deepEqual((await call(`approvals?id=${id}`)).approvals, [], "no $5M Finance trigger");
  }
  const result = await call("copilot", { docId: unscored, question: "Assess risk." });
  assert.match(result.answer, /unscored/i);
  assert.doesNotMatch(result.answer, /null\/100|\$0/);
});

test("a cleared override restores text-based Finance routing; a pending insertion is not an accepted term", () => {
  const price = { id: "p", kind: "p", text: "Total order value: USD 4 million. Liability shall be unlimited." };
  const draft = { id: "order", revision: 1, dealVariables: { contractValueUsd: null }, clauses: [{ ...price, pendingInsert: true }] };
  assert.equal(scoreDocumentRisk(draft).dealMetrics.contractValueUsd, null);
  assert.equal(scoreDocumentRisk(draft).dealMetrics.uncapped, false);
  assert.deepEqual(evaluateApprovals(draft), []);
  const accepted = { ...draft, revision: 2, clauses: [price] };
  assert.equal(scoreDocumentRisk(accepted).dealMetrics.contractValueUsd, 4_000_000);
  accepted.approvals = evaluateApprovals(accepted);
  const column = buildApproverBoard([accepted]).find((col) => col.approverRole === "finance_sox");
  assert.equal(column.items[0].contractValueUsd, 4_000_000);
  assert.equal(column.items[0].contractValueSource, "inferred");
});

test("the board, lifecycle and BU SLA agree for every routed demo step; re-extraction retains owners", async (t) => {
  const call = await setup(t);
  const units = await call("business-units");
  const board = await call("approvals/board");
  const steps = board.columns.flatMap((c) => c.items);
  assert.ok(steps.length >= 9);
  for (const item of steps) {
    const { approvals } = await call(`approvals?id=${item.reviewId}`);
    const { lifecycle } = await call(`lifecycle?id=${item.reviewId}`);
    const step = approvals.find((s) => s.id === item.stepId);
    const bu = units.find((u) => u.id === item.businessUnitId);
    const days = resolveEffectivePolicy(undefined, bu).turnaroundTargetBusinessDays;
    assert.equal(item.slaDueAt, addBusinessDaysIso(step.requestedAt, days));
    assert.equal(step.slaDueAt, item.slaDueAt);
    assert.equal(step.slaDueAt, lifecycle.slaDueAt);
  }
  const { obligations } = await call("v1/obligations");
  const notices = obligations.filter((o) => o.category === "renewal");
  assert.equal(notices.length, 7);
  for (const item of notices) {
    const { extracted } = await call("v1/obligations", { type: "extract", docId: item.docId });
    const renewed = extracted.find((o) => o.id === item.id);
    assert.equal(renewed.owner, item.owner);
    assert.equal(renewed.dueDate, item.dueDate);
  }
  const { roi } = await call("v1/analytics/roi");
  const dashboard = playbookStats(roi.heatmap);
  assert.ok(dashboard.total > 0);
  assert.equal(roi.playbookAdherence.totalClausesEvaluated, dashboard.total);
  assert.equal(roi.playbookAdherence.withinPlaybookClauses, dashboard.within);
  const { usage } = await call("v1/analytics/usage");
  assert.equal(usage.dataProvenance, "derived_strictly_from_workspace_records");
  assert.equal(usage.totals.contracts, 25);
  assert.equal(usage.recordedActivity, true);
  assert.equal(usage.playbookAdherence.totalClausesEvaluated, dashboard.total);
  assert.equal("daysSavedVsBaseline" in usage, false);
});

test("Ask Quill, Portfolio and Deal Desk find exactly the same 13 renewals out of 25", async (t) => {
  const call = await setup(t);
  const question = "Which contracts renew automatically?";
  const docId = "demo-insights";
  const ask = async (scope, question) => (await call("assistant", { type: "ask", scope, docId, question })).threads[0].turns[0];
  const portfolio = await call("portfolio/qa", { question });
  const assistant = await ask("portfolio", question);
  const copilot = await call("copilot", { docId, question });
  const expected = [
    "demo-archive", "demo-compute", "demo-continuity", "demo-exam-hosting", "demo-insights", "demo-item-bank",
    "demo-kit-delivery", "demo-overflow", "demo-recruiting", "demo-speech-corpus", "demo-storage", "demo-voice", "sample",
  ];
  for (const rows of [portfolio.citations, assistant.evidence, copilot.citations]) {
    assert.deepEqual(rows.map((item) => item.docId).sort(), expected);
    assert.deepEqual(rows.filter((c) => c.pendingStatus).map((c) => [c.docId, c.pendingStatus]).sort(), [
      ["demo-insights", "proposed"],
      ["sample", "proposed"],
    ]);
    for (const span of rows) {
      const { clauses } = await call(`doc?id=${span.docId}`);
      const text = clauses.find((c) => c.id === span.clauseId).text;
      assert.equal(text.slice(span.start, span.end), span.quote);
      assert.doesNotMatch(span.quote, /not automatically renew/i);
    }
  }
  const external = await call("copilot", { docId, question, audience: "external" });
  assert.doesNotMatch(JSON.stringify(external), /pendingStatus|Not accepted|oppositeCitations/);
  const nearby = await ask("portfolio", "Which contracts renew?");
  assert.equal(nearby.coverage.mode, "automatic_renewal");
  assert.deepEqual(nearby.evidence.map((item) => item.docId).sort(), expected);
  assert.equal(nearby.evidence.some((item) => /shall not automatically renew/i.test(item.quote)), false);
  const nearbyNo = await ask("portfolio", "Which contracts do not renew?");
  assert.equal(nearbyNo.coverage.matchedDocs, 12);
  assert.equal(nearbyNo.evidence.some((item) => expected.includes(item.docId)), false);
  const voiceRenewal = await ask("document", "Is renewal automatic?");
  assert.match(voiceRenewal.message, /automatic renewal/);
  assert.deepEqual(voiceRenewal.evidence.map((item) => item.clauseId), ["term"]);
  assert.match(voiceRenewal.evidence[0].quote, /ninety \(90\) days/);
  assert.doesNotMatch(voiceRenewal.evidence[0].quote, /thirty \(30\)/);
  const others = await ask("portfolio", "Which contracts do not auto-renew?");
  assert.equal(others.coverage.matchedDocs, 12);
  assert.equal(others.evidence.some((e) => expected.includes(e.docId)), false);
  assert.deepEqual(others.coverage.oppositeCitations, assistant.evidence);
  assert.deepEqual(assistant.coverage.oppositeCitations, others.evidence);
  const contrary = [
    "demo-accessibility", "demo-annotation", "demo-benefits", "demo-captions", "demo-controls",
    "demo-exam-hosting-amd", "demo-exam-hosting-dpa", "demo-exam-hosting-sow",
    "demo-illustrations", "demo-pilot", "demo-print-run", "demo-workbooks",
  ];
  for (const group of [portfolio, assistant.coverage, copilot.exceptions]) {
    assert.equal(group.oppositeDocs, 12);
    assert.deepEqual(group.oppositeCitations.map((row) => row.docId).sort(), contrary);
    for (const item of group.oppositeCitations) {
      const { clauses } = await call(`doc?id=${item.docId}`);
      assert.equal(clauses.find((c) => c.id === item.clauseId).text.slice(item.start, item.end), item.quote);
      assert.match(item.quote, /shall not automatically renew/);
    }
  }
  const page = await call("portfolio/qa", { question, limit: 3 });
  assert.equal(page.matchedDocs, 13);
  assert.equal(page.scannedDocs, 25);
  assert.equal(page.citations.length, 3);
  assert.match(page.answer, /Showing 3 of 13/);
  assert.equal(page.oppositeCitations.length, 3);
  assert.match(page.answer, /Showing 3 of 12/);
  const value = await ask("document", "What is the total contract value?");
  assert.match(value.message, /USD 2,400,000/);
  assert.match(value.evidence[0].quote, /Fees for the initial term total USD 2,400,000/);
});
