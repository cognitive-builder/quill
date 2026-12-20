import { test } from "node:test";
import assert from "node:assert/strict";
import { create, update, view } from "../src/server/state.js";
import { defaults } from "../src/domain/review.js";
import { focusedDiff } from "../src/domain/docx.js";

const act = (doc, action) => update(doc, { expectedRevision: doc.revision, ...action }, "Test reviewer");
const proposals = (doc) => doc.changes.filter((c) => c.status === "proposed");
const payment = (doc) => proposals(doc).find((c) => c.clauseId === "p2");

test("new and legacy matters report the real last revision without moving their creation date", () => {
  const doc = create("new", { title: "Agreement", clauses: [{ id: "p", kind: "p", text: "Terms." }] });
  assert.equal(doc.createdAt, doc.versions[0].createdAt);
  assert.equal(doc.updatedAt, doc.createdAt);
  doc.versions[0].createdAt = "2024-01-15T00:00:00Z";
  delete doc.createdAt;
  const edited = act(doc, { type: "comment", clauseId: "p", text: "Please review" });
  assert.equal(edited.createdAt, "2024-01-15T00:00:00Z");
  assert.equal(edited.updatedAt, edited.versions.at(-1).createdAt);
});

test("the guided review adapts to party, stance, instructions and jurisdiction", () => {
  const sample = create("sample");
  assert.equal(proposals(sample).length, 6);
  assert.match(payment(sample).after, /thirty \(30\)/);
  const provider = act(sample, {
    type: "run",
    settings: { ...defaults, party: "Provider", style: "Firm", jurisdiction: "Delaware" },
  });
  assert.match(payment(provider).after, /seven \(7\)/);
  assert.equal(provider.rules.find((row) => row.ruleId === "law").outcome, "Fallback acceptable");
  assert.equal(proposals(provider).some((c) => c.clauseId === "p9"), false);
  const scoped = act(sample, { type: "run", settings: { ...defaults, scope: "p2", instructions: "Net 45" } });
  assert.match(payment(scoped).after, /forty-five \(45\)/);
  assert.equal(proposals(scoped).length, 6);
  const manual = act(scoped, {
    type: "propose",
    id: payment(scoped).id,
    clauseId: "p2",
    after: "Custom payment language",
  });
  const next = act(manual, {
    type: "run",
    settings: { ...defaults, context: "applicable fees => agreed charges" },
  });
  assert.equal(payment(next).after, "Custom payment language");
  assert.match(proposals(next).find((c) => c.clauseId === "p1").after, /agreed charges/);
});
test("only accepted changes modify the base; decisions are atomic and checked against versions", () => {
  const doc = create("sample");
  const c = payment(doc);
  const decide = (d, status) => act(d, { type: "decide", ids: [c.id], status });
  assert.throws(() => decide(doc, "accepted"));
  assert.throws(() => act(doc, { type: "decide", ids: [c.id, "invalid"], status: "tracked" }));
  assert.equal(payment(doc).status, "proposed");
  const tracked = decide(doc, "tracked");
  const text = (d) => d.clauses.find((p) => p.id === c.clauseId).text;
  assert.equal(text(tracked), c.before);
  assert.equal(text(decide(tracked, "accepted")), c.after);
  assert.equal(text(decide(tracked, "rejected")), c.before);
  assert.throws(
    () => act(tracked, { type: "comment", clauseId: "p2", text: "stale", expectedRevision: 1 }),
    (e) => e.status === 409,
  );
  assert.throws(() => act(tracked, { type: "propose", clauseId: "p2", after: "Duplicate" }));
  assert.equal(view(tracked).versions[0].snapshot, undefined);
  assert.equal(tracked.versions.at(-1).snapshot.find((p) => p.id === "p2").text, c.after);
});
test("apply all adds optional rationale threads that can be resolved and replied to", () => {
  const doc = act(create("sample"), { type: "run", settings: { ...defaults, autoComment: true } });
  const tracked = act(doc, { type: "decide", ids: proposals(doc).map((c) => c.id), status: "tracked" });
  assert.equal(tracked.comments.length, 8);
  const thread = tracked.comments.at(-1);
  const resolved = act(tracked, { type: "resolve", id: thread.id });
  const reply = act(resolved, { type: "reply", id: thread.id, text: "Thanks" });
  assert.ok(resolved.comments.at(-1).resolved);
  assert.equal(reply.comments.at(-1).replies[0].text, "Thanks");
  assert.equal(reply.comments.at(-1).resolved, false);
});
test("legal quantities form a single grouped redline", () => {
  const { before, after } = payment(create("sample"));
  assert.deepEqual(
    focusedDiff(before, after)
      .filter((p) => p.added || p.removed)
      .map((p) => p.value),
    ["fifteen (15)", "thirty (30)"],
  );
});
