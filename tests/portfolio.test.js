import test from "node:test";
import assert from "node:assert/strict";
import { buildHorizonBrief, buildPortfolioRiskMap, searchRepository } from "../src/domain/portfolio.js";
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

test("Repeated titles remain individually reachable beyond the old search and risk limits", () => {
  const docs = Array.from({ length: 45 }, (_, i) => contract(String(i)));
  assert.deepEqual(buildPortfolioRiskMap(docs).points.map((p) => p.docId), docs.map((d) => d.id));
  const result = searchRepository(docs, "fees");
  assert.equal(result.total, 45);
  assert.deepEqual(result.results.map((r) => r.docId), docs.map((d) => d.id));
  assert.equal(searchRepository(docs, "fees", { limit: 2 }).results.length, 2);
});
