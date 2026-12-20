import test from "node:test";
import assert from "node:assert/strict";
import { defaults } from "../src/domain/review.js";
import {
  applyRound,
  changedClauseIds,
  hiddenRedlines,
  REVIEW_SCOPE_LABELS,
  reviewScopeLabel,
  reviewScopeMode,
  scopedClauseIds,
  trackedClauseIds,
} from "../src/domain/rounds.js";

import { firstPassPayload } from "../src/domain/firstpass.js";
import { create, update } from "../src/server/state.js";

const act = (doc, action, role = "owner") =>
  update(doc, { expectedRevision: doc.revision, ...action }, "Alex", role);
const proposals = (doc) => doc.changes.filter((change) => change.status === "proposed");

test("review scope labels match the three named modes", () => {
  assert.equal(REVIEW_SCOPE_LABELS.entire, "Review Entire Document");
  assert.equal(REVIEW_SCOPE_LABELS.tracked_changes, "Review Tracked Changes");
  assert.equal(REVIEW_SCOPE_LABELS.since_version, "Review Changes Since Version");
  assert.equal(reviewScopeMode({}), "entire");
  assert.equal(reviewScopeMode({ changedOnly: true }), "since_version");
  assert.equal(reviewScopeLabel({ reviewScopeMode: "tracked_changes" }), "Review Tracked Changes");
});

test("tracked-change and since-version scopes isolate the clauses under review", () => {
  const doc = create("scope-iso", {
    title: "Scope MSA",
    clauses: [
      { id: "p1", kind: "p", text: "Client shall pay invoices within fifteen (15) days of receipt." },
      { id: "p2", kind: "p", text: "Each party’s liability is capped at fees paid in the prior twelve (12) months." },
      { id: "p3", kind: "p", text: "This Agreement is governed by the laws of New York." },
    ],
  });
  doc.changes.push({
    id: "c1",
    clauseId: "p1",
    status: "tracked",
    before: doc.clauses[0].text,
    after: "Client shall pay invoices within thirty (30) days of receipt.",
    author: "Pat",
  });
  assert.deepEqual([...trackedClauseIds(doc)], ["p1"]);
  assert.equal(scopedClauseIds(doc, { reviewScopeMode: "entire" }), null);
  assert.deepEqual([...scopedClauseIds(doc, { reviewScopeMode: "tracked_changes" })], ["p1"]);

  applyRound(doc, { type: "round", name: "Round 1", mode: "redline" }, "Alex", "owner");
  const round1 = doc.rounds[0];
  applyRound(
    doc,
    {
      type: "return",
      roundId: round1.id,
      name: "Vendor reply.docx",
      doc: {
        clauses: [
          { id: "r1", kind: "p", text: "Client shall pay invoices within thirty (30) days of receipt." },
          { id: "r2", kind: "p", text: "Each party’s liability is capped at fees paid in the prior one (1) month." },
          { id: "r3", kind: "p", text: "This Agreement is governed by the laws of New York." },
        ],
      },
    },
    "Alex",
    "owner",
  );

  const sinceRound1 = scopedClauseIds(doc, {
    reviewScopeMode: "since_version",
    baselineRoundId: round1.id,
  });
  assert.ok(sinceRound1.has("p2"));
  assert.ok(!sinceRound1.has("p3"));

  const hidden = hiddenRedlines(doc);
  assert.equal(hidden.title, "Hidden/Untracked Redline Alert");
  assert.equal(hidden.count, 1);
  assert.equal(hidden.items[0].clauseId, "p2");
  assert.equal(hidden.items[0].tracking, "Untracked");

  applyRound(doc, { type: "round", name: "Round 2", mode: "clean" }, "Alex", "owner");
  const round2 = doc.rounds[1];
  const sinceRound2 = new Set(changedClauseIds(doc, round2.id));
  assert.equal(sinceRound2.has("p2"), false);
  const older = new Set(changedClauseIds(doc, round1.id));
  assert.ok(older.has("p2"));
});

test("pending tracked edits count as changes since a saved redline round", () => {
  const doc = create("scope-tracked", {
    title: "Tracked MSA",
    clauses: [
      { id: "p1", kind: "p", text: "Pay in 15 days." },
      { id: "p2", kind: "p", text: "Keep records." },
    ],
  });
  applyRound(doc, { type: "round", name: "Sent", mode: "original" }, "Alex", "owner");
  const sent = doc.rounds[0];
  doc.changes.push({
    id: "c-new",
    clauseId: "p1",
    status: "tracked",
    before: "Pay in 15 days.",
    after: "Pay in 30 days.",
    author: "Pat",
  });
  const changed = new Set(changedClauseIds(doc, sent.id));
  assert.ok(changed.has("p1"));
  assert.equal(changed.has("p2"), false);
});

test("deterministic review scope works with AI off and keeps the sample baseline", () => {
  const sample = create("sample");
  assert.equal(proposals(sample).length, 6);
  const entire = act(sample, { type: "run", settings: { ...defaults, reviewScopeMode: "entire" } });
  assert.equal(proposals(entire).length, 6);
  assert.equal(entire.settings.reviewScopeMode, "entire");

  const payment = proposals(entire).find((change) => change.clauseId === "p2");
  const tracked = act(entire, { type: "decide", ids: [payment.id], status: "tracked" });
  const scoped = act(tracked, {
    type: "run",
    settings: { ...defaults, reviewScopeMode: "tracked_changes" },
  });
  assert.equal(scoped.settings.reviewScopeMode, "tracked_changes");
  assert.ok(scoped.changes.some((change) => change.clauseId === "p2" && change.status === "tracked"));
  const trackedIds = new Set(trackedClauseIds(scoped));
  assert.ok(trackedIds.has("p2"));
  assert.equal(
    proposals(scoped).some((change) => change.source === "playbook" && !trackedIds.has(change.clauseId)),
    false,
  );
  assert.ok(scoped.rules.every((row) => !row.clauseId || trackedIds.has(row.clauseId)));

  const restored = act(scoped, { type: "run", settings: { ...defaults, reviewScopeMode: "entire" } });
  assert.ok(proposals(restored).length >= 5);
  assert.equal(restored.settings.reviewScopeMode, "entire");
});

test("changes since a saved round limit first-pass clauses and reject a missing baseline", () => {
  const opened = create("sample");
  const sent = act(opened, { type: "round", name: "Round 1", mode: "clean" });
  const round = sent.rounds.at(-1);
  const compared = act(sent, {
    type: "return",
    name: "Reply.docx",
    roundId: round.id,
    doc: {
      clauses: round.sent.map(({ id, kind, text }) => ({
        id,
        kind,
        text: id === "p1" ? `${text} Written consent is required.` : text,
      })),
    },
  });
  const issue = compared.rounds.at(-1).returns.at(-1).issues.find((row) => row.tags.includes("Wording"));
  const accepted = act(compared, {
    type: "returnDecision",
    roundId: compared.rounds.at(-1).id,
    returnId: compared.rounds.at(-1).returns.at(-1).id,
    issueId: issue.id,
    decision: "accept",
  });
  const scoped = act(accepted, {
    type: "run",
    settings: { ...defaults, reviewScopeMode: "since_version", baselineRoundId: round.id },
  });
  assert.equal(scoped.settings.baselineRoundId, round.id);
  assert.ok(scoped.rules.every((row) => !row.clauseId || row.clauseId === "p1"));
  const payload = firstPassPayload(scoped, scoped.settings);
  assert.ok(payload.clauses.every((clause) => clause.id === "p1"));
  assert.deepEqual(payload.changedIds, ["p1"]);

  assert.throws(
    () =>
      act(accepted, {
        type: "run",
        settings: { ...defaults, reviewScopeMode: "since_version", baselineRoundId: "missing-round" },
      }),
    /saved round/,
  );
  const fresh = create("no-rounds", {
    title: "Draft",
    clauses: [{ id: "p1", kind: "p", text: "Pay in 15 days." }],
  });
  assert.throws(
    () => act(fresh, { type: "run", settings: { ...defaults, reviewScopeMode: "since_version" } }),
    /Save a sent round/,
  );
});
