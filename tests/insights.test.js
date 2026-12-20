import assert from "node:assert/strict";
import test from "node:test";
import { buildApproverBoard } from "../src/domain/approvals.js";
import { buildHorizonBrief, buildPortfolioRiskMap } from "../src/domain/portfolio.js";
import {
  assignedTo, homePriorities, matches, playbookStats, records, riskBand, sortDocs, workItems,
} from "../src/client/insights-data.js";

const points = [
  {
    docId: "a", title: "Archive license", vendorId: "acme", vendorName: "Acme Research",
    owner: "Alex", buId: "ops", lifecycleState: "active", contractValueUsd: 200, overallRiskScore: 65,
  },
  {
    docId: "b", title: "Storage", owner: "Maya", buId: "ops", lifecycleState: "approval",
    contractValueUsd: 0, overallRiskScore: 64, openChangeCount: 3,
  },
  { docId: "c", title: "Order", owner: "Alex", contractValueUsd: 100, overallRiskScore: 10, walkAwayCount: 1 },
];

test("portfolio and repository share bounds and preserve unassigned and missing-value coverage", () => {
  const docs = records(points, [], []);
  assert.deepEqual([null, 44, 45, 64, 65].map(riskBand), ["unscored", "low", "medium", "medium", "high"]);
  const ids = (filters) => docs.filter((d) => matches(d, filters)).map((d) => d.docId);
  assert.deepEqual(ids({ bu: "ops", q: "ACME Alex", risk: "high", value: "known" }), ["a"]);
  assert.deepEqual(ids({ bu: "ops", focus: "changes", value: "unknown" }), ["b"]);
  assert.deepEqual(ids({ bu: "unassigned", stage: "draft", focus: "walkaway" }), ["c"]);
  assert.deepEqual(sortDocs(docs, "value", "asc").map((d) => d.docId), ["c", "a", "b"]);
  assert.deepEqual(sortDocs(docs, "value", "desc").map((d) => d.docId), ["a", "c", "b"]);
});

test("an imported fee is labeled separately from entered value; unassessed is not low", () => {
  const map = buildPortfolioRiskMap([
    { id: "unknown", clauses: [{ id: "p", text: "Insurance requirement: $5,000,000." }] },
    { id: "fee", clauses: [{ id: "p", text: "Fees are $50,000. Provider assumes unlimited liability." }] },
    { id: "entered", dealVariables: { contractValueUsd: 110_000 }, rules: [{ outcome: "Passed" }] },
  ]);
  const docs = records(map.points, [], []);
  const ids = (filters) => docs.filter((d) => matches(d, filters)).map((d) => d.docId);
  assert.deepEqual(ids({ value: "known" }), ["fee", "entered"]);
  assert.deepEqual(ids({ value: "inferred", risk: "high" }), ["fee"]);
  assert.deepEqual(ids({ value: "metadata", risk: "low" }), ["entered"]);
  assert.deepEqual(ids({ value: "unknown", risk: "unscored" }), ["unknown"]);
  assert.deepEqual(ids({ risk: "low" }), ["entered"]);
  for (const direction of ["asc", "desc"]) {
    assert.equal(sortDocs(docs, "overallRiskScore", direction).at(-1).docId, "unknown");
  }
  assert.match(workItems(docs)[0].title, /unlimited liability/i);
});

test("a role filter and a status filter must match the same approval, and only actionable steps enter My Work", () => {
  const docs = records(points, [
    { approverRole: "finance", assignee: "Alex", items: [
      { reviewId: "b", stepId: "f1", status: "waiting_dependency", overdue: true },
      { reviewId: "c", stepId: "f2", status: "pending", assignee: "Maya" },
    ] },
    { approverRole: "legal", assignee: "Alex", items: [{ reviewId: "b", stepId: "l1", status: "pending" }] },
  ], []);
  assert.equal(matches(docs[1], { approver: "finance", focus: "pending" }), false);
  assert.equal(matches(docs[1], { approver: "finance", focus: "overdue" }), true);
  const approvals = workItems(docs).filter((i) => i.type === "approval");
  assert.equal(approvals.length, 2);
  assert.equal(assignedTo(approvals, " ALEX ")[0].id, "l1");
  assert.equal(assignedTo(approvals, "Maya")[0].id, "f2");
});

test("My Work uses each approval's own assignee and SLA even when roles are shared", () => {
  const step = { approverRole: "legal", status: "pending" };
  const contracts = [
    { id: "a", title: "Archive", owner: "Alex", lifecycle: { state: "approval", slaDueAt: "2026-12-24T12:00:00Z" },
      approvals: [{ ...step, id: "a1", assignee: "Maya", slaDueAt: "2026-12-21T12:00:00Z" }] },
    { id: "b", title: "Storage",
      approvals: [{ ...step, id: "b1", assignee: "Alex", slaDueAt: "2026-12-19T12:00:00Z" }] },
  ];
  const board = buildApproverBoard(contracts, Date.parse("2026-12-20T00:00:00Z"));
  assert.equal(board[0].assignee, null);
  const docs = records(buildPortfolioRiskMap(contracts).points, board, []);
  const tasks = workItems(docs, "2026-12-20");
  const mine = assignedTo(tasks, "Alex");
  assert.deepEqual(mine.map((item) => [item.id, item.due]), [["b1", "2026-12-19"], ["a", "2026-12-24"]]);
  assert.equal(mine[0].overdue, true);
  const [other] = assignedTo(tasks, "Maya");
  assert.equal(other.id, "a1");
  assert.equal(other.soon, true);
});

test("protected queues separate the same display name, including legacy unbound items", () => {
  const contracts = [
    { id: "a", title: "Storage", owner: "Alex", ownerUsername: "alex.one",
      approvals: [{ id: "step", approverRole: "legal", status: "pending", assignee: "Alex", assigneeUsername: "alex.two" }] },
    { id: "b", title: "Archive", owner: "Alex", ownerUsername: "alex.two" },
    { id: "old", title: "Old", owner: "Alex" },
  ];
  const docs = records(buildPortfolioRiskMap(contracts).points, buildApproverBoard(contracts), [
    { docId: "a", category: "payment", id: "invoice", status: "open", owner: "Alex", ownerUsername: "alex.one" },
  ]);
  const tasks = workItems(docs);
  const mine = (username) => assignedTo(tasks, "Alex", username).map((item) => item.id).sort();
  assert.deepEqual(mine("alex.one"), ["a", "invoice"]);
  assert.deepEqual(mine("alex.two"), ["b", "step"]);
  assert.deepEqual(mine(null), []);
  assert.deepEqual(mine("alex"), []);
  assert.ok(assignedTo(tasks, "Alex", "alex.two").every((item) => item.owner === "Alex · @alex.two"));
  for (const user of ["alex.one", "alex.two", "alex", null]) {
    assert.deepEqual(homePriorities(tasks, "Alex", user), assignedTo(tasks, "Alex", user));
  }
});

test("Home and My Work prioritize unannounced changes even when the same matter has overdue approvals", () => {
  const docs = records([
    { docId: "mine", title: "My review", owner: "Alex", lifecycleState: "draft" },
    { docId: "first", title: "MSA", owner: "Ruth", hiddenRedlineCount: 1, hiddenIssueId: "i1" },
    { docId: "second", title: "NDA", owner: "Ruth", hiddenRedlineCount: 1, hiddenIssueId: "i2" },
  ], [{ approverRole: "legal", assignee: "Alex", items: [
    { reviewId: "first", stepId: "a", status: "pending", overdue: true },
    { reviewId: "mine", stepId: "b", status: "pending", overdue: true },
  ] }], []);
  const items = workItems(docs, "2026-12-20");
  const home = homePriorities(items, "Alex");
  assert.deepEqual(home.map((entry) => entry.id), ["first", "second", "b"]);
  assert.deepEqual(items.slice(0, 2), home.slice(0, 2));
  assert.deepEqual(home[0].target, ["review", { id: "first", panel: "rounds", issue: "i1" }]);
  assert.equal(home[2].target[1].stepId, "b");
  assert.equal(items.find((entry) => entry.id === "a").target[1].stepId, "a");
});

test("important returns have the same order across owners, My Work and the brief", () => {
  const returned = (id, count, owner) => ({
    id, title: id, owner,
    rounds: [{ returns: [{ issues: Array.from({ length: count }, (_, i) => ({
      id: `${id}-${i}`, tracking: i ? "Untracked" : "Mixed",
      decisions: i ? [{ decision: "escalate" }] : [],
    })) }] }],
  });
  const docs = [returned("B", 1, "Alex"), returned("C", 2, "Ruth"), returned("A", 1, "Ruth")];
  const tasks = workItems(records(buildPortfolioRiskMap(docs).points, [], []));
  const expected = ["C", "A", "B"];
  assert.deepEqual(tasks.map((t) => t.id), expected);
  assert.deepEqual(buildHorizonBrief(docs).urgent.map((t) => t.docId), expected);
  assert.deepEqual(homePriorities(tasks, "Alex").map((t) => t.id), expected);
});

test("renewal months use renewal dates while work uses notice deadlines, excluding closed or orphan items", () => {
  const notice = { docId: "a", category: "renewal", owner: "Alex", status: "open" };
  const docs = records(points, [], [
    { ...notice, id: "1", dueDate: "2026-12-19", renewalDate: "2027-01-20" },
    { ...notice, id: "2", status: "in_progress", autoRenew: true, dueDate: "2026-12-27", renewalDate: "2027-02-20" },
    { ...notice, id: "3", status: "completed" },
    { ...notice, id: "4", status: "waived" },
    { ...notice, id: "5", docId: "missing" },
  ]);
  assert.equal(matches(docs[0], { focus: "auto", month: "2027-01" }), false);
  assert.equal(matches(docs[0], { focus: "auto", month: "2027-02" }), true);
  const mine = assignedTo(workItems(docs, "2026-12-20"), "Alex");
  assert.equal(mine.length, 3);
  assert.equal(mine[0].overdue, true);
  assert.equal(mine[1].doc.docId, "c");
  assert.equal(mine[2].soon, true);
});

test("playbook alignment weights clause counts and does not invent a denominator for empty BUs", () => {
  const heatmap = [
    { buId: "ops", clauses: { law: { total: 2, deviations: 1 } } },
    { buId: "legal", clauses: { law: { total: 8, deviations: 0 } } },
  ];
  assert.equal(playbookStats(heatmap).within, 9);
  assert.equal(playbookStats(heatmap, "ops").within, 1);
  assert.deepEqual(playbookStats(heatmap, "other"), { total: 0, within: 0, families: [] });
});
