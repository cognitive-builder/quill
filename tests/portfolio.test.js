import test from "node:test";
import assert from "node:assert/strict";
import { answerPortfolioQuestion, buildHorizonBrief, buildPortfolioRiskMap, searchRepository } from "../src/domain/portfolio.js";
import { riskLayout } from "../src/client/risk-layout.js";

const now = "2026-05-04T12:00:00Z";

function contract(id, ruleId = "liability") {
  return {
    id,
    title: "Supplier MSA",
    matter: `Deal ${id}`,
    owner: `Counsel ${id}`,
    clauses: [{ id: "p1", kind: "p", text: "Annual fees of $120,000." }],
    changes: [{ id: "c1", clauseId: "p1", ruleId, status: "proposed", escalated: true }],
  };
}

test("long affirmative and negative excerpts include the actual renewal wording at paragraph-relative offsets", () => {
  const docs = ["automatically renews", "shall not automatically renew"].map((term, i) => ({
    ...contract(String(i)),
    clauses: [{ id: "term", kind: "p", text: `Scope. ${"Service ".repeat(630)}agreement ${term} at each anniversary.` }],
  }));
  const page = answerPortfolioQuestion(docs, "Which contracts renew automatically?");
  const [yes] = page.citations;
  const [no] = page.oppositeCitations;
  assert.match(yes.quote, /automatically renews/);
  assert.match(no.quote, /shall not automatically renew/);
  for (const item of [yes, no]) {
    assert.equal(item.excerpt, true);
    assert.ok(item.quote.length <= 4000);
    assert.equal(docs[item.docId].clauses[0].text.slice(item.start, item.end), item.quote);
  }
});

test("Morning brief groups the same issue without losing distinct matters, IDs or per-contract details", () => {
  const docs = Array.from({ length: 48 }, (_, i) => contract(`doc-${i}`));
  docs[1].title = "  SUPPLIER   msa ";
  docs[1].changes.push({ ...docs[1].changes[0], id: "c2" });
  docs.push(contract("different-clause", "payment"), { ...contract("different-title"), title: "Supplier NDA" });
  const horizon = buildHorizonBrief(docs, { now });
  assert.equal(horizon.urgent.length, 3);
  assert.equal(horizon.urgentContractCount, 50);
  assert.match(horizon.headline, /3 urgent issues across 50 contracts/);
  const [group, otherRule, otherTitle] = horizon.urgent;
  assert.equal(group.kind, "walk_away_risk");
  assert.equal(group.count, 48);
  assert.equal(group.docId, "doc-0");
  assert.deepEqual(group.docIds, docs.slice(0, 48).map((d) => d.id));
  assert.deepEqual(group.affected.map((d) => d.docId), group.docIds);
  assert.equal(group.affected[1].owner, "Counsel doc-1");
  assert.equal(group.affected[1].matter, "Deal doc-1");
  assert.match(group.affected[1].summary, /2 clause/);
  assert.deepEqual(otherRule.docIds, ["different-clause"]);
  assert.deepEqual(otherTitle.docIds, ["different-title"]);
});

test("Approval flags group varying ages, deduplicate an ID and preserve separate approval requirements", () => {
  const pending = { status: "pending", approverRole: "finance", requestedAt: "2026-05-02T12:00:00Z" };
  const docs = [
    {
      id: "a",
      title: "Amendment",
      approvals: [pending, { ...pending }, { ...pending, approverRole: "privacy" }],
    },
    {
      id: "b",
      title: "Amendment",
      approvals: [
        { ...pending, requestedAt: "2026-05-03T12:00:00Z" },
        { ...pending, approverRole: "legal", requestedAt: "2026-05-03T12:01:00Z" },
        { ...pending, status: "approved" },
      ],
    },
  ];
  const { urgent, urgentContractCount } = buildHorizonBrief(docs, { now });
  assert.equal(urgent.length, 2);
  assert.equal(urgentContractCount, 2);
  assert.deepEqual(urgent[0].docIds, ["a", "b"]);
  assert.match(urgent[0].affected[0].summary, /48h/);
  assert.match(urgent[0].affected[1].summary, /24h/);
  assert.deepEqual(urgent[1].docIds, ["a"]);
  assert.match(urgent[1].summary, /privacy/);
});

test("compact approval summaries preserve distinct routing reasons", () => {
  const step = { status: "pending", approverLabel: "Finance", requestedAt: "2026-05-02T12:00:00Z" };
  const approvals = ["High value", "High value", "Risk score"].map((reason) => ({
    ...step, logicCondition: `Auto-route triggered: ${reason}`,
  }));
  const { urgent } = buildHorizonBrief([{ id: "a", title: "MSA", approvals }], { now });
  assert.deepEqual(urgent.map((u) => u.affected[0].reason), ["High value", "Risk score"]);
  assert.ok(urgent.every((u) => u.summary === "Finance approval pending · 48h waiting"));
});

test("brief leads with unresolved hidden changes and spreads equal urgency across matters", () => {
  const approvals = ["legal", "finance"].map((role) => ({
    id: role, status: "pending", approverRole: role,
    requestedAt: "2026-05-02T12:00:00Z", slaDueAt: "2026-05-03T12:00:00Z",
  }));
  const returned = (id) => ({
    id, title: `Return ${id}`, rounds: [{ id: "sent", returns: [{ issues: [
      { id: "done", tracking: "Untracked", decisions: [{ decision: "accept" }] },
      { id: `${id}-diff`, tracking: "Mixed" },
    ] }] }],
  });
  const { urgent } = buildHorizonBrief([
    { id: "a", approvals }, { id: "b", approvals: [approvals[0]] }, returned("c"), returned("d"),
  ], { now });
  assert.deepEqual(urgent.map((issue) => issue.docId), ["c", "d", "a", "b", "a"]);
  assert.deepEqual(urgent.map((issue) => issue.affected[0].sourceId), ["c-diff", "d-diff", "legal", "legal", "finance"]);
});

test("risk markers separate coincident points without crossing thresholds on desktop and phone", () => {
  const points = [0, 99_999, 100_000, 2_400_000].flatMap((contractValueUsd) =>
    [0, 64, 65, 100, 100, 100].map((overallRiskScore) => ({ contractValueUsd, overallRiskScore })),
  );
  for (const phone of [true, false]) {
    const { markers, radius, splitX, splitY, pad, W, H } = riskLayout(points, phone);
    assert.equal(markers.length, points.length);
    assert.deepEqual(markers, riskLayout(points, phone).markers);
    for (const [i, { cx, cy }] of markers.entries()) {
      assert.equal(cx >= splitX, points[i].contractValueUsd >= 100_000);
      assert.equal(cy <= splitY, points[i].overallRiskScore >= 65);
      assert.ok(cx - radius >= pad.l && cx + radius <= W - pad.r);
      assert.ok(cy - radius >= pad.t && cy + radius <= H - pad.b);
      for (const other of markers.slice(i + 1)) {
        assert.ok(Math.hypot(cx - other.cx, cy - other.cy) > 2 * radius);
      }
    }
  }
});

const returnedDraft = {
  rounds: [{
    returns: [{
      issues: [
        { tracking: "Mixed" },
        { tracking: "Untracked", decisions: [{ decision: "accept" }] },
        { tracking: "Tracked" },
      ],
    }],
  }],
};

test("Closed contracts do not leak stale hidden changes or pending approvals into any review queue", () => {
  const docs = ["active", "cancelled", "expired", "terminated", "archived", "executed"].map((state) => ({
    ...contract(state),
    ...returnedDraft,
    lifecycle: { state, ballInCourt: "counterparty" },
    approvals: [{ status: "pending", slaDueAt: "2026-04-01T12:00:00Z" }],
  }));
  const brief = buildHorizonBrief(docs, { now });
  assert.deepEqual(brief.urgent, []);
  assert.equal(brief.urgentContractCount, 0);
  assert.deepEqual(brief.waitingInternal, []);
  assert.deepEqual(brief.waitingCounterparty, []);
  assert.deepEqual(brief.bottlenecks, []);
  assert.deepEqual(brief.readyToActivate.map((r) => r.docId), ["executed"]);
});

test("Risk map, brief and hidden-only search agree about unresolved redlines", () => {
  const docs = [{ ...contract("a"), ...returnedDraft }, contract("b")];
  const map = buildPortfolioRiskMap(docs);
  assert.equal(map.totalContracts, 2);
  assert.equal(map.totalPortfolioValueUsd, 240_000);
  assert.equal(map.points[0].owner, "Counsel a");
  assert.deepEqual(map.points.map((p) => p.hiddenRedlineCount), [1, 0]);
  const { urgent } = buildHorizonBrief(docs, { now });
  assert.deepEqual(urgent.map((u) => u.kind), ["hidden_redline", "walk_away_risk"]);
  assert.deepEqual(urgent[0].docIds, ["a"]);
  const search = searchRepository(docs, "fees", { hasHiddenRedlines: true });
  assert.deepEqual(search.results.map((r) => r.docId), ["a"]);
  assert.equal(search.results[0].hiddenRedlineCount, 1);
  assert.equal(buildPortfolioRiskMap([]).averageRiskScore, null);
});

test("portfolio coverage is independent for value, score, modeled exposure and plotted contracts", () => {
  const docs = [
    { id: "draft", clauses: [{ id: "a", text: "Maintain $5,000,000 of insurance." }] },
    { id: "priced", dealVariables: { contractValueUsd: 2_000_000 } },
    { id: "signal", clauses: [{ id: "b", text: "Fees: $50,000. Provider accepts unlimited liability." }] },
    { id: "reviewed", clauses: [{ id: "c", text: "Payment Net 30." }], rules: [{ clauseId: "c", ruleId: "payment", outcome: "Passed" }] },
  ];
  const map = buildPortfolioRiskMap(docs);
  assert.equal(map.totalContracts, 4);
  assert.equal(map.valuedCount, 2);
  assert.equal(map.inferredValueCount, 1);
  assert.equal(map.totalPortfolioValueUsd, 2_050_000);
  assert.equal(map.scoredCount, 2);
  assert.equal(map.averageRiskScore, 50);
  assert.equal(map.totalEstimatedExposureUsd, null);
  assert.equal(map.estimatedExposureCount, 0);
  assert.equal(map.points[0].quadrant, "high_risk_low_value");
  assert.equal(map.points[0].contractValueSource, "inferred");
  assert.ok(map.points.slice(1).every((p) => p.quadrant == null));
  assert.equal(Object.values(map.quadrants).reduce((sum, n) => sum + n), 1);
  for (const compact of [false, true]) {
    const layout = riskLayout(map.points, compact);
    assert.deepEqual(layout.points.map((p) => p.docId), ["signal"]);
    assert.equal(layout.markers.length, 1);
    assert.equal(layout.maxVal, 250_000);
  }

  const ids = (filters) => searchRepository(docs, "", filters).results.map((r) => r.docId).sort();
  assert.deepEqual(ids({ maxRisk: 44 }), ["reviewed"]);
  assert.deepEqual(ids({ minRisk: 0 }), ["reviewed", "signal"]);
  assert.deepEqual(ids({ minValueUsd: 0 }), ["priced", "signal"]);
  assert.deepEqual(ids({ minValueUsd: 100_000 }), ["priced"]);
  const draft = searchRepository(docs).results.find((r) => r.docId === "draft");
  assert.equal(draft.overallRiskScore, null);
  assert.equal(draft.contractValueUsd, null);
  const brief = buildHorizonBrief(docs, { now });
  assert.equal(brief.urgent.length, 1);
  assert.match(brief.urgent[0].summary, /unlimited liability/i);
  assert.equal(brief.waitingInternal.find((d) => d.docId === "draft").overallRiskScore, null);
});

test("no observation differs from a partial estimate; unlimited risk never gets a dollar ceiling", () => {
  const unpriced = { id: "draft", clauses: [{ id: "p", text: "The penalty is $60,000." }] };
  const empty = buildPortfolioRiskMap([unpriced]);
  assert.equal(empty.averageRiskScore, null);
  assert.equal(empty.totalPortfolioValueUsd, null);
  assert.equal(empty.totalEstimatedExposureUsd, null);
  assert.deepEqual(riskLayout(empty.points, false).markers, []);
  const unlimited = { ...contract("uncapped"), clauses: [{ id: "p1", text: "Fees: $90K. Liability is unlimited." }] };
  const bounded = {
    ...contract("bounded", "payment"),
    clauses: [{ id: "p1", kind: "p", text: "Annual fees of $120,000. Aggregate liability shall not exceed $18,000." }],
  };
  const mixed = buildPortfolioRiskMap([unpriced, bounded, unlimited]);
  assert.equal(mixed.estimatedExposureCount, 1);
  assert.equal(mixed.totalEstimatedExposureUsd, 18_000);
  assert.equal(buildHorizonBrief([unlimited], { now }).urgent.length, 1);
});

test("Repeated titles remain individually reachable beyond the old search and risk limits", () => {
  const docs = Array.from({ length: 45 }, (_, i) => contract(String(i)));
  assert.deepEqual(buildPortfolioRiskMap(docs).points.map((p) => p.docId), docs.map((d) => d.id));
  const result = searchRepository(docs, "fees");
  assert.equal(result.total, 45);
  assert.deepEqual(result.results.map((r) => r.docId), docs.map((d) => d.id));
  assert.equal(searchRepository(docs, "fees", { limit: 2 }).results.length, 2);
});
