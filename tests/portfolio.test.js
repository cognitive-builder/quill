import test from "node:test";
import assert from "node:assert/strict";
import {
  answerPortfolioQuestion,
  briefCalendarDay,
  briefDateLabel,
  buildHorizonBrief,
  buildPortfolioRiskMap,
  CLOSE_DATE_NEAR_DAYS,
  EXTERNAL_STALL_DAYS,
  isEscalateEarly,
  queueForMatter,
  RENEWAL_OPT_OUT_DAYS,
  searchRepository,
  slaCountdown,
  waitingOnParty,
} from "../src/domain/portfolio.js";
import { filterRiskPoints, riskLayout } from "../src/client/risk-layout.js";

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

test("Horizon queues use only recorded close dates, overdue SLAs, stall clocks, returns and opt-out cutoffs", () => {
  const docs = [
    {
      id: "close-soon",
      title: "Nearing close",
      lifecycle: { state: "approval", ballInCourt: "approvers" },
      dealVariables: { estimatedCloseDate: "2026-05-10" },
    },
    {
      id: "close-later",
      title: "Later close",
      lifecycle: { state: "internal_review" },
      dealVariables: { estimatedCloseDate: "2026-06-20" },
    },
    {
      id: "close-missing",
      title: "No close date",
      lifecycle: { state: "draft" },
    },
    {
      id: "close-invented",
      title: "Bad close date",
      lifecycle: { state: "draft" },
      dealVariables: { estimatedCloseDate: "soon", effectiveDate: "2026-05-08" },
    },
    {
      id: "overdue-approval",
      title: "Overdue approval",
      lifecycle: { state: "approval" },
      approvals: [{
        id: "fin-1", status: "pending", approverRole: "finance",
        requestedAt: "2026-05-01T12:00:00Z", slaDueAt: "2026-05-02T12:00:00Z",
      }],
    },
    {
      id: "pending-approval",
      title: "Pending approval",
      lifecycle: { state: "approval" },
      approvals: [{
        id: "legal-1", status: "pending", approverRole: "legal",
        requestedAt: "2026-05-03T12:00:00Z", slaDueAt: "2026-05-06T12:00:00Z",
      }],
    },
    {
      id: "no-sla",
      title: "Approval without SLA",
      lifecycle: { state: "approval" },
      approvals: [{ id: "priv-1", status: "pending", approverRole: "privacy", requestedAt: "2026-05-01T12:00:00Z" }],
    },
    {
      id: "stalled",
      title: "Stalled draft",
      lifecycle: { state: "counterparty_review", ballInCourt: "counterparty", enteredStateAt: "2026-04-27T12:00:00Z" },
      rounds: [{ id: "r1", createdAt: "2026-04-27T12:00:00Z", returns: [] }],
    },
    {
      id: "fresh-external",
      title: "Fresh external",
      lifecycle: { state: "counterparty_review", ballInCourt: "counterparty", enteredStateAt: "2026-05-02T12:00:00Z" },
    },
    {
      id: "stall-unknown",
      title: "Stall unknown",
      lifecycle: { state: "counterparty_review", ballInCourt: "counterparty" },
    },
    {
      id: "returned",
      title: "Returned round",
      lifecycle: { state: "internal_review" },
      rounds: [{
        id: "r2", createdAt: "2026-05-01T12:00:00Z",
        returns: [{ createdAt: "2026-05-03T12:00:00Z", issues: [{ id: "u1", tracking: "Untracked" }] }],
      }],
    },
    {
      id: "active-renewal",
      title: "Active renewal",
      lifecycle: { state: "active" },
    },
    {
      id: "renewal-unknown",
      title: "Renewal unknown",
      lifecycle: { state: "active" },
    },
  ];
  const obligations = [
    {
      id: "obl-active-renewal-renewal", docId: "active-renewal", category: "renewal",
      status: "open", autoRenew: true, dueDate: "2026-05-20", renewalDate: "2026-06-19",
    },
    {
      id: "obl-renewal-unknown-renewal", docId: "renewal-unknown", category: "renewal",
      status: "open", autoRenew: true, dueDate: null, renewalDate: null,
    },
    {
      id: "obl-later", docId: "active-renewal", category: "renewal",
      status: "open", autoRenew: true, dueDate: "2026-08-01", renewalDate: "2026-09-01",
    },
  ];
  const brief = buildHorizonBrief(docs, { now, obligations });
  assert.equal(brief.briefDate, "2026-05-04");
  assert.equal(brief.briefDateLabel, "Monday, May 4, 2026");
  assert.equal(brief.briefTimeZone, "America/New_York");
  assert.equal(brief.queues.closeDates[0].daysUntilClose, 6);
  assert.equal(CLOSE_DATE_NEAR_DAYS, 14);
  assert.equal(EXTERNAL_STALL_DAYS, 5);
  assert.equal(RENEWAL_OPT_OUT_DAYS, 30);
  assert.deepEqual(brief.queues.closeDates.map((row) => row.docId), ["close-soon"]);
  assert.equal(brief.queues.closeDates[0].estimatedCloseDate, "2026-05-10");
  assert.match(brief.queues.closeDates[0].summary, /Est\. Deal Close Date 2026-05-10/);
  assert.equal(brief.coverage.closeDateMissing, 9);
  assert.deepEqual(brief.queues.overdueApprovals.map((row) => row.docId), ["overdue-approval"]);
  assert.equal(brief.queues.overdueApprovals[0].sourceId, "fin-1");
  assert.ok(!brief.queues.overdueApprovals.some((row) => row.docId === "no-sla"));
  assert.deepEqual(brief.queues.stalledExternal.map((row) => row.docId), ["stalled"]);
  assert.equal(brief.queues.stalledExternal[0].stalledDays, 7);
  assert.equal(brief.coverage.stallDurationMissing, 1);
  assert.deepEqual(brief.queues.returnedRounds.map((row) => row.docId), ["returned"]);
  assert.equal(brief.queues.returnedRounds[0].sourceId, "u1");
  assert.match(brief.queues.returnedRounds[0].summary, /2026-05-03/);
  assert.deepEqual(brief.queues.renewalOptOuts.map((row) => row.docId), ["active-renewal"]);
  assert.equal(brief.queues.renewalOptOuts[0].dueDate, "2026-05-20");
  assert.equal(brief.renewalOptOutDays, 30);
  assert.equal(brief.coverage.renewalDateMissing, 1);
  assert.doesNotMatch(JSON.stringify(brief.queues), /market standard|off standard in \d+%/i);
});

test("Horizon opt-out window reads the saved renewal standing rule and recorded dates only", () => {
  const docs = [{ id: "active-renewal", title: "Active renewal", lifecycle: { state: "active" } }];
  const obligations = [{
    id: "obl-active-renewal-renewal", docId: "active-renewal", category: "renewal",
    status: "open", autoRenew: true, dueDate: "2026-06-18", renewalDate: "2026-08-17",
  }];
  const defaultBrief = buildHorizonBrief(docs, { now, obligations });
  assert.equal(defaultBrief.queues.renewalOptOuts.length, 0);
  const widened = buildHorizonBrief(docs, {
    now,
    obligations,
    standingRules: [{ id: "rule-auto-renew-optout", category: "renewal", enabled: true, leadDays: 60 }],
  });
  assert.equal(widened.renewalOptOutDays, 60);
  assert.deepEqual(widened.queues.renewalOptOuts.map((row) => row.docId), ["active-renewal"]);
  assert.equal(widened.queues.renewalOptOuts[0].dueDate, "2026-06-18");
  const paused = buildHorizonBrief(docs, {
    now,
    obligations,
    standingRules: [{ id: "rule-auto-renew-optout", category: "renewal", enabled: false, leadDays: 60 }],
  });
  assert.equal(paused.renewalRuleActive, false);
  assert.deepEqual(paused.queues.renewalOptOuts, []);
});

test("Horizon brief date and day counts use one America/New_York calendar day", () => {
  const evening = "2026-12-21T02:00:00Z";
  assert.equal(briefCalendarDay(evening), "2026-12-20");
  assert.equal(briefDateLabel("2026-12-20"), "Sunday, December 20, 2026");
  assert.equal(briefCalendarDay("2026-12-24"), "2026-12-24");
  const brief = buildHorizonBrief([
    {
      id: "close-soon",
      title: "Nearing close",
      lifecycle: { state: "approval" },
      dealVariables: { estimatedCloseDate: "2026-12-24" },
    },
    {
      id: "stalled",
      title: "Stalled draft",
      lifecycle: { state: "counterparty_review", ballInCourt: "counterparty", enteredStateAt: "2026-12-14T02:00:00Z" },
      rounds: [{ id: "r1", createdAt: "2026-12-14T02:00:00Z", returns: [] }],
    },
    {
      id: "overdue-approval",
      title: "Overdue approval",
      lifecycle: { state: "approval" },
      approvals: [{
        id: "fin-1", status: "pending", approverRole: "finance",
        requestedAt: "2026-12-18T12:00:00Z", slaDueAt: "2026-12-20T02:00:00Z",
      }],
    },
  ], {
    now: evening,
    obligations: [{
      id: "obl-renewal", docId: "close-soon", category: "renewal",
      status: "open", autoRenew: true, dueDate: "2026-12-27", renewalDate: "2027-01-26",
    }],
  });
  assert.equal(brief.briefDate, "2026-12-20");
  assert.equal(brief.briefDateLabel, "Sunday, December 20, 2026");
  assert.equal(brief.queues.closeDates[0].daysUntilClose, 4);
  assert.match(brief.queues.closeDates[0].summary, /4 d left/);
  assert.equal(brief.queues.stalledExternal[0].stalledDays, 7);
  assert.equal(brief.queues.overdueApprovals[0].slaCountdown, "1 d overdue");
  assert.equal(brief.queues.renewalOptOuts[0].daysUntilDue, 7);
});

test("missing recorded dates stay omitted and extracted renewals never invent a cutoff", () => {
  const brief = buildHorizonBrief([
    { id: "open", title: "Open MSA", lifecycle: { state: "internal_review" } },
    {
      id: "renew-text",
      title: "Active MSA",
      lifecycle: { state: "active" },
      clauses: [{ id: "term", kind: "p", text: "This Agreement automatically renews unless either party provides 30 days' written notice." }],
    },
  ], { now });
  assert.deepEqual(brief.queues.closeDates, []);
  assert.deepEqual(brief.queues.renewalOptOuts, []);
  assert.equal(brief.coverage.closeDateMissing, 1);
  assert.ok(brief.coverage.renewalDateMissing >= 1);
});

test("log-scale bubbles place higher value to the right, higher risk upward, and keep markers on the plot", () => {
  const points = [10_000, 100_000, 1_000_000, 2_400_000].flatMap((contractValueUsd) =>
    [0, 50, 75, 100].map((overallRiskScore) => ({ contractValueUsd, overallRiskScore })),
  );
  for (const phone of [true, false]) {
    const layout = riskLayout(points, phone);
    const { markers, pad, W, H, escalateX, escalateY } = layout;
    assert.equal(markers.length, points.length);
    assert.deepEqual(markers, riskLayout(points, phone).markers);
    assert.ok(layout.maxVal > 1_000_000);
    assert.ok(escalateX > pad.l && escalateX < W - pad.r);
    assert.ok(escalateY > pad.t && escalateY < H - pad.b);
    for (const [i, marker] of markers.entries()) {
      assert.ok(marker.cx - marker.r >= pad.l - 0.5 && marker.cx + marker.r <= W - pad.r + 0.5);
      assert.ok(marker.cy - marker.r >= pad.t - 0.5 && marker.cy + marker.r <= H - pad.b + 0.5);
      if (i > 0 && points[i].contractValueUsd > points[i - 1].contractValueUsd) {
        assert.ok(marker.cx > markers[i - 1].cx);
      }
      if (i > 0 && points[i].overallRiskScore > points[i - 1].overallRiskScore
        && points[i].contractValueUsd === points[i - 1].contractValueUsd) {
        assert.ok(marker.cy < markers[i - 1].cy);
      }
    }
    const low = markers[0];
    const high = markers.at(-1);
    assert.ok(high.r > low.r);
    const million = points.findIndex((p) => p.contractValueUsd === 1_000_000 && p.overallRiskScore === 75);
    assert.ok(markers[million].cx >= escalateX - 0.5);
    assert.ok(markers[million].cy <= escalateY + 0.5);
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
  assert.deepEqual(brief.queues.closeDates, []);
  assert.deepEqual(brief.queues.overdueApprovals, []);
  assert.deepEqual(brief.queues.stalledExternal, []);
  assert.deepEqual(brief.queues.returnedRounds, []);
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
    assert.ok(layout.maxVal >= 1_200_000);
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

test("escalate-early, SLA countdown, and Agents queue stay deterministic and workspace-grounded", () => {
  assert.equal(isEscalateEarly(1_000_000, 90), false);
  assert.equal(isEscalateEarly(1_000_001, 75), true);
  assert.equal(isEscalateEarly(2_400_000, 74), false);
  assert.equal(waitingOnParty("agents"), "Agents");
  assert.equal(queueForMatter("internal_review", "agents"), "waiting_on_others");
  assert.equal(queueForMatter("internal_review", "internal"), "needs_me");
  assert.equal(queueForMatter("approval", "approvers"), "waiting_on_others");
  assert.equal(queueForMatter("signed", "internal"), "sent_signed");
  assert.equal(queueForMatter("signature", "signatories"), "sent_signed");
  assert.equal(queueForMatter("active", "none"), "sent_signed");
  assert.deepEqual(slaCountdown("2026-05-05T12:00:00Z", "2026-05-04T12:00:00Z"), {
    slaDaysLeft: 1,
    slaCountdown: "1 d left",
    slaOverdue: false,
  });
  assert.equal(slaCountdown("2026-05-04T18:00:00Z", "2026-05-04T12:00:00Z").slaCountdown, "Due today");
  assert.equal(slaCountdown("2026-05-02T12:00:00Z", "2026-05-04T12:00:00Z").slaCountdown, "2 d overdue");

  const docs = [
    {
      ...contract("escalate"),
      dealVariables: { contractValueUsd: 2_400_000 },
      lifecycle: { state: "approval", ballInCourt: "approvers", slaDueAt: "2026-05-05T12:00:00Z" },
      clauses: [{ id: "p1", kind: "p", text: "Annual fees of $2,400,000. Provider accepts unlimited liability." }],
    },
    {
      ...contract("agents"),
      owner: "Alex Morgan",
      dealVariables: { contractValueUsd: 480_000 },
      lifecycle: { state: "internal_review", ballInCourt: "agents", slaDueAt: "2026-05-06T12:00:00Z" },
    },
    {
      ...contract("mine"),
      owner: "Alex Morgan",
      dealVariables: { contractValueUsd: 86_000 },
      lifecycle: { state: "internal_review", ballInCourt: "internal", slaDueAt: "2026-05-07T12:00:00Z" },
    },
    {
      ...contract("signed"),
      dealVariables: { contractValueUsd: 536_000 },
      lifecycle: { state: "signed", ballInCourt: "internal", slaDueAt: "2026-05-08T12:00:00Z" },
    },
  ];
  const map = buildPortfolioRiskMap(docs, {
    now: "2026-05-04T12:00:00Z",
    businessUnits: [{ id: "bu-ap", name: "Assessment Platforms" }],
    vendors: [{ id: "vnd-1", legalName: "Northstar", category: "Cloud hosting" }],
  });
  const escalate = map.points.find((p) => p.docId === "escalate");
  const agents = map.points.find((p) => p.docId === "agents");
  assert.equal(map.escalateEarly.label, "Escalate early (risk 75+ & > $1M)");
  assert.equal(escalate.escalateEarly, true);
  assert.equal(escalate.slaCountdown, "1 d left");
  assert.equal(agents.waitingOn, "Agents");
  assert.equal(agents.waitingOnLabel, "Waiting on: Agents");
  assert.equal(agents.queue, "waiting_on_others");
  assert.equal(map.queues.waiting_on_others, 2);
  assert.equal(map.queues.needs_me, 1);
  assert.equal(map.queues.sent_signed, 1);
  assert.doesNotMatch(JSON.stringify(map), /market standard|off standard in \d+%/i);

  const needsMe = filterRiskPoints(map.points, { queue: "needs_me" });
  assert.deepEqual(needsMe.map((p) => p.docId), ["mine"]);
  const waiting = filterRiskPoints(map.points, { queue: "waiting_on_others" });
  assert.deepEqual(waiting.map((p) => p.docId).sort(), ["agents", "escalate"]);
});
