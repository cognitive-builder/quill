import test from "node:test";
import assert from "node:assert/strict";
import { defaults } from "../src/domain/review.js";
import {
  analyzeReturnedWord,
  applyRound,
  hiddenRedlines,
  latestWordRoundTrip,
  wordRoundTripVersions,
} from "../src/domain/rounds.js";
import { create, update } from "../src/server/state.js";

const act = (doc, action, role = "owner") =>
  update(doc, { expectedRevision: doc.revision, ...action }, "Alex", role);

function matter() {
  return create("word-trip", {
    title: "Word trip MSA",
    clauses: [
      { id: "p1", kind: "p", text: "Client shall pay invoices within fifteen (15) days of receipt." },
      { id: "p2", kind: "p", text: "Each party’s liability is capped at fees paid in the prior twelve (12) months." },
      { id: "p3", kind: "p", text: "This Agreement is governed by the laws of New York." },
    ],
  });
}

test("a returned Word draft becomes the next version and runs stored analysis", () => {
  const opened = matter();
  const before = opened.clauses.map((clause) => clause.text);
  const sent = act(opened, { type: "round", name: "Round 1", mode: "redline" });
  const round = sent.rounds.at(-1);
  const compared = act(sent, {
    type: "return",
    roundId: round.id,
    name: "Vendor reply.docx",
    doc: {
      clauses: [
        { id: "r1", kind: "p", text: "Client shall pay invoices within fifteen (15) days of receipt." },
        { id: "r2", kind: "p", text: "Each party’s liability is capped at fees paid in the prior one (1) month." },
        { id: "r3", kind: "p", text: "This Agreement is governed by the laws of New York." },
      ],
    },
  });

  const versions = wordRoundTripVersions(compared);
  assert.deepEqual(
    versions.map((version) => [version.n, version.kind, version.name]),
    [
      [1, "sent", "Round 1"],
      [2, "returned", "Vendor reply.docx"],
    ],
  );
  assert.equal(latestWordRoundTrip(compared).n, 2);
  assert.equal(compared.rounds.at(-1).returns.at(-1).wordVersion, 2);
  assert.equal(compared.rounds.at(-1).returns.at(-1).revision, compared.revision);
  assert.equal(compared.versions.at(-1).label, "Ingested Word return · Vendor reply.docx · Word v2");
  assert.deepEqual(
    compared.clauses.map((clause) => clause.text),
    before,
  );

  const analysis = analyzeReturnedWord(compared);
  assert.equal(analysis.wordVersion, 2);
  assert.equal(analysis.reviewScopeMode, "since_version");
  assert.equal(analysis.reviewScopeLabel, "Review Changes Since Version");
  assert.equal(analysis.baselineRoundId, round.id);
  assert.deepEqual(analysis.changedClauseIds, ["p2"]);
  assert.equal(analysis.changedCount, 1);
  assert.equal(analysis.hiddenCount, 1);
  assert.equal(analysis.trackedCount, 0);
  assert.equal(analysis.returnedAt, compared.rounds.at(-1).returns.at(-1).createdAt);
  assert.equal(analysis.sentAt, round.createdAt);
  assert.equal(analysis.counterpartyChannel, "word");
  assert.equal(compared.settings.reviewScopeMode, "since_version");
  assert.equal(compared.settings.baselineRoundId, round.id);

  const hidden = hiddenRedlines(compared);
  assert.equal(hidden.wordVersion, 2);
  assert.equal(hidden.count, 1);
  assert.equal(hidden.items[0].clauseId, "p2");
});

test("a second Word return increments the version and keeps analysis on stored timestamps", () => {
  const sent = act(matter(), { type: "round", name: "Round 1", mode: "clean" });
  const first = act(sent, {
    type: "return",
    roundId: sent.rounds.at(-1).id,
    name: "First reply.docx",
    doc: {
      clauses: sent.rounds.at(-1).sent.map(({ id, kind, text }) => ({
        id,
        kind,
        text: id === "p1" ? `${text} Written consent is required.` : text,
      })),
    },
  });
  const second = act(first, {
    type: "return",
    roundId: first.rounds.at(-1).id,
    name: "Second reply.docx",
    doc: {
      clauses: first.rounds.at(-1).sent.map(({ id, kind, text }) => ({
        id,
        kind,
        text: id === "p3" ? "This Agreement is governed by the laws of Delaware." : text,
      })),
    },
  });
  assert.deepEqual(
    wordRoundTripVersions(second).map((version) => version.n),
    [1, 2, 3],
  );
  const analysis = analyzeReturnedWord(second);
  assert.equal(analysis.wordVersion, 3);
  assert.equal(analysis.returnName, "Second reply.docx");
  assert.deepEqual(analysis.changedClauseIds, ["p3"]);
  assert.equal(analysis.returnedAt, second.rounds.at(-1).returns.at(-1).createdAt);
});

test("Word round-trip analysis stays deterministic with cited AI unset", () => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  try {
    const doc = matter();
    applyRound(doc, { type: "round", name: "Sent", mode: "redline" }, "Alex", "owner");
    applyRound(
      doc,
      {
        type: "return",
        roundId: doc.rounds.at(-1).id,
        name: "Reply.docx",
        doc: {
          clauses: doc.rounds.at(-1).sent.map(({ id, kind, text }) => ({ id, kind, text })),
        },
      },
      "Alex",
      "owner",
    );
    const analysis = analyzeReturnedWord(doc);
    assert.equal(analysis.changedCount, 0);
    assert.equal(analysis.hiddenCount, 0);
    assert.equal(analysis.counterpartyChannel, "word");
    assert.equal(doc.settings.reviewScopeMode, "since_version");
  } finally {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  }
});

test("reviewing changes since the ingested Word version stays on the returned clauses", () => {
  const sent = act(matter(), { type: "round", name: "Round 1", mode: "clean" });
  const compared = act(sent, {
    type: "return",
    roundId: sent.rounds.at(-1).id,
    name: "Reply.docx",
    doc: {
      clauses: sent.rounds.at(-1).sent.map(({ id, kind, text }) => ({
        id,
        kind,
        text: id === "p2" ? text.replace("twelve (12) months", "one (1) month") : text,
      })),
    },
  });
  const reviewed = act(compared, {
    type: "run",
    settings: { ...defaults, ...compared.settings },
  });
  assert.equal(reviewed.settings.reviewScopeMode, "since_version");
  assert.ok(reviewed.rules.every((row) => !row.clauseId || row.clauseId === "p2"));
});
