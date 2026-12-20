import test from "node:test";
import assert from "node:assert/strict";
import { create, update } from "../src/server/state.js";
import { prepareHandoff } from "../src/domain/handoff.js";
const action = (doc, a, role = "reviewer", author = "Sam") =>
  update(doc, { expectedRevision: doc.revision, ...a }, author, role);
const byRule = (d, id) => d.changes.find((c) => c.ruleId === id);
const decide = (d, c, status) => action(d, { type: "decide", status, ids: [c.id] });
test("owner policy versions survive cross-matter reuse and route atomically", () => {
  const d = create("A");
  const input = {
    type: "policy",
    name: "Buyer",
    settings: {
      ...d.settings,
      context: "internal note",
      approvalRouting: "high",
      overrides: {
        liability: { preferred: "12 months", fallback: "6 months", escalation: "Finance required" },
      },
    },
  };
  assert.throws(() => action(d, input), /role/);
  const policies = action(d, input, "owner").policies;
  assert.equal(policies[0].settings.context, undefined);
  const b = update(create("B"), { ...input, expectedRevision: 1 }, "Ann", "owner", policies);
  assert.equal(b.policies[0].version, 2);
  const reviewed = action(b, {
    type: "run",
    settings: { ...policies[0].settings, policyId: policies[0].id, policyVersion: 1 },
  });
  const cap = byRule(reviewed, "liability");
  assert.equal(cap.policy, "Policy v1");
  assert.equal(cap.escalated, true);
  assert.match(cap.fallback, /6 months/);
  assert.throws(() => decide(reviewed, cap, "tracked"), /approval/);
  assert.throws(() => action(reviewed, { type: "approve", id: cap.id }), /role/);
  const cleared = action(reviewed, { type: "approve", id: cap.id }, "owner", "Taylor");
  assert.equal(byRule(cleared, "liability").approvedBy, "Taylor");
  const next = action(cleared, {
    type: "propose",
    clauseId: cap.clauseId,
    id: cap.id,
    position: "Fallback",
    after: cap.fallback,
  });
  assert.equal(byRule(next, "liability").escalated, true);
  assert.throws(() => action(reviewed, { type: "run", settings: {} }, "viewer"), /role/);
});
test("overlapping edits are attributed, preserved through explicit resolution, and never bulk-tracked", async () => {
  const d = create("merge", {
    title: "Agreement",
    clauses: [
      {
        kind: "p",
        text: "Provider’s total liability is limited to the previous 3 months of fees.",
        id: "cap",
      },
      { kind: "p", text: "Client must pay within 15 days.", id: "invoice" },
    ],
  });
  const proposal = { type: "propose", clauseId: "cap", after: d.clauses[0].text.replace("3", "6") };
  let live = action(d, proposal);
  live = action(live, { type: "propose", clauseId: "invoice", after: "Client must pay within 35 days." });
  const competing = { ...proposal, after: d.clauses[0].text.replace("3", "12") };
  assert.throws(() => action(live, { ...competing, expectedRevision: 1 }), /reviewer/);
  live = action(
    live,
    { ...competing, alternative: true, base: d.clauses[0].text, baseRevision: 1 },
    "reviewer",
    "Reese",
  );
  const cap = live.changes.find((c) => c.clauseId === "cap");
  assert.equal(cap.conflict.author, "Reese");
  assert.throws(
    () => action(live, { type: "decide", ids: live.changes.map((c) => c.id), status: "tracked" }),
    /conflict/,
  );
  const resolve = { ...competing, id: cap.id, resolveConflict: true };
  assert.throws(() => action(live, resolve), /owner/);
  const chosen = action(live, resolve, "owner", "Taylor");
  const result = action(chosen, { type: "decide", status: "tracked", ids: chosen.changes.map((c) => c.id) });
  const resolved = result.changes.find((c) => c.clauseId === "cap");
  assert.equal(resolved.author, "Reese");
  assert.ok(resolved.timeline.some((t) => t.author === "Sam" && t.detail === proposal.after));
  const prepared = await prepareHandoff(result, "clean");
  assert.deepEqual(
    prepared.rows.map((r) => r.spans.map((s) => s.value).join("")),
    [competing.after, "Client must pay within 35 days."],
  );
  assert.throws(() => action(result, resolve), /owner/);
});
test("recheck only one rule; stale subset or undo cannot write any part of a batch", () => {
  let d = create("demo");
  const first = byRule(d, "payment"),
    other = byRule(d, "ownership");
  const ids = [first.id, other.id];
  const batch = { type: "decide", status: "tracked", ids };
  const original = structuredClone(d);
  const tracked = action(d, batch);
  const back = action(tracked, { type: "undo", id: first.id, all: true });
  assert.ok(back.changes.filter((c) => ids.includes(c.id)).every((c) => c.status === "proposed"));
  d = decide(back, other, "dismissed");
  assert.equal(byRule(d, "ownership").status, "dismissed");
  d = action(d, { type: "run", ruleId: "payment", settings: { ...d.settings, instructions: "Net 45" } });
  assert.equal(byRule(d, "ownership").status, "dismissed");
  assert.match(byRule(d, "payment").after, /45/);
  assert.equal(byRule(d, "payment").revision, d.revision);
  assert.throws(() => action(d, batch), /reviewed/);
  assert.throws(() => action(d, { type: "undo", id: other.id }), /newer version/);
  assert.deepEqual(
    original.changes.find((c) => c.id === first.id),
    first,
  );
});
test("changed selection and unsupported scope do not consume previous proposals", () => {
  const initial = create("demo"),
    c = byRule(initial, "payment");
  const a = {
    type: "run",
    settings: {
      ...initial.settings,
      scope: c.clauseId,
      selection: { ...c.evidence, clauseId: c.clauseId, revision: 1 },
    },
  };
  const refreshed = action(initial, a);
  assert.throws(() => action(refreshed, a), /out of date/);
  const unrelated = { ...a.settings.selection, start: 0, end: 6, quote: c.before.slice(0, 6) };
  assert.throws(
    () => action(initial, { ...a, settings: { ...a.settings, selection: unrelated } }),
    /No supported/,
  );
  assert.equal(byRule(initial, "payment").id, c.id);
});
