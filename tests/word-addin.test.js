import test from "node:test";
import assert from "node:assert/strict";
import { create, update } from "../src/server/state.js";
import {
  batchReviewRows,
  counterpartyRationale,
  localChatAnswer,
  placeholderWarnings,
} from "../src/domain/word-review.js";
import { leaksInternal } from "../src/domain/redlines.js";

const act = (doc, action) => update(doc, { expectedRevision: doc.revision, ...action }, "Word Reviewer");
const proposals = (doc) => doc.changes.filter((change) => change.status === "proposed");

test("placeholder warnings and cited chat answers work with AI off", () => {
  const doc = create("placeholders", {
    title: "Template MSA",
    clauses: [
      { id: "title", kind: "title", text: "Template MSA" },
      {
        id: "p1",
        kind: "p",
        text: "This Agreement lasts for [Agreement Term] and is governed by the laws of the State of New York.",
      },
      {
        id: "p2",
        kind: "p",
        text: "Each party’s aggregate liability shall not exceed the fees paid in the twelve (12) months preceding the claim.",
      },
    ],
  });
  const warnings = placeholderWarnings(doc);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].quote, /Agreement Term/);
  const answer = localChatAnswer(doc, "What is the liability cap?");
  assert.equal(answer.generated, false);
  assert.ok(answer.citations.length >= 1);
  assert.equal(answer.citations[0].n, 1);
  assert.match(answer.citations[0].quote, /twelve \(12\) months/);
  const advice = localChatAnswer(doc, "Is this market standard?");
  assert.match(advice.message, /can’t verify market practice|cannot verify market practice|only quote/i);
  assert.equal(advice.citations.length, 0);
});

test("batch rows list CURRENT and PROPOSED wording for eligible suggestions", () => {
  const doc = create("sample");
  const rows = batchReviewRows(doc);
  assert.ok(rows.length >= 1);
  assert.ok(rows.every((row) => row.current && row.proposed && row.current !== row.proposed));
  assert.equal(rows.length, proposals(doc).filter((change) => !change.nativeOnly && !change.escalated && !change.conflict).length);
});

test("approve and add comment tracks the edit and posts a counterparty-safe Word comment", () => {
  const started = create("sample");
  const proposal = proposals(started).find((change) => change.clauseId === "p2");
  assert.ok(proposal);
  const withInternal = act(started, {
    type: "comment",
    clauseId: "p2",
    text: "Keep the negotiating limit private.",
    audience: "internal",
  });
  const rationale = counterpartyRationale(withInternal, proposal);
  assert.ok(rationale);
  assert.equal(leaksInternal(rationale, withInternal), false);
  assert.doesNotMatch(rationale, /negotiating limit private/);
  const decided = act(withInternal, {
    type: "decide",
    ids: [proposal.id],
    status: "tracked",
    comment: true,
    audience: "word",
  });
  const tracked = decided.changes.find((change) => change.id === proposal.id);
  assert.equal(tracked.status, "tracked");
  const comment = decided.comments.find((thread) => thread.id === tracked.undo.note);
  assert.equal(comment.audience, "word");
  assert.equal(comment.clauseId, "p2");
  assert.equal(comment.text, rationale);
  const undone = act(decided, { type: "undo", id: proposal.id });
  assert.equal(undone.changes.find((change) => change.id === proposal.id).status, "proposed");
  assert.equal(
    undone.comments.some((thread) => thread.id === comment.id),
    false,
  );
});

test("plain Track edit still works without adding a Word comment", () => {
  const started = create("sample");
  const proposal = proposals(started)[0];
  const before = started.comments.length;
  const decided = act(started, { type: "decide", ids: [proposal.id], status: "tracked" });
  assert.equal(decided.changes.find((change) => change.id === proposal.id).status, "tracked");
  assert.equal(decided.comments.length, before);
});
