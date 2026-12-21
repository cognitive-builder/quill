import test from "node:test";
import assert from "node:assert/strict";
import { create, update } from "../src/server/state.js";
import { analyze, defaults, sample } from "../src/domain/review.js";
import { starterMsa } from "../src/domain/playbook.js";
import {
  acceptedPrecedent,
  buildPlaybookInspector,
  groupRuleEdits,
  inspectorCounts,
  INSPECTOR_MODES,
} from "../src/domain/inspector.js";
import { PRECEDENT_LABEL, precedentLabelSafe } from "../src/domain/precedent.js";

test("inspector modes stay TASKS, PLAYBOOK, and PRECEDENT", () => {
  assert.deepEqual(INSPECTOR_MODES, ["TASKS", "PLAYBOOK", "PRECEDENT"]);
});

test("groupRuleEdits keeps single-span cards and labels multi-span rules", () => {
  const groups = groupRuleEdits([
    { id: "a", ruleId: "payment", title: "Extend payment terms", status: "proposed" },
    { id: "b", ruleId: "renewal", title: "Adjust renewal notice", status: "proposed" },
    { id: "c", ruleId: "payment", title: "Extend payment terms", status: "proposed" },
    { id: "d", title: "Suggested wording", status: "proposed" },
  ]);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].ruleId, "payment");
  assert.equal(groups[0].multi, true);
  assert.equal(groups[0].label, "Proposed change(s) [2]");
  assert.equal(groups[1].multi, false);
  assert.equal(groups[2].ruleId, null);
  assert.equal(groups[2].label, "Suggested wording");
});

test("playbook inspector reports the active ladder and failure reason with AI off", () => {
  const doc = create("sample");
  const reviewed = update(doc, {
    type: "run",
    settings: { ...defaults, playbook: starterMsa() },
    expectedRevision: doc.revision,
  }, "Alex Morgan");
  const payment = reviewed.changes.find((change) => change.ruleId === "payment" && change.status === "proposed");
  assert.ok(payment);
  const inspector = buildPlaybookInspector(reviewed, starterMsa(), {
    clauseId: payment.clauseId,
    changeId: payment.id,
  });
  assert.equal(inspector.playbookName, "MSA starter");
  assert.equal(inspector.rule.id, "payment");
  assert.equal(inspector.failed, true);
  assert.match(inspector.failureReason, /fifteen|payment|unacceptable|playbook/i);
  assert.ok(inspector.ladder.standard.guidance);
  assert.ok(inspector.ladder.fallback_1.guidance);
  assert.ok(inspector.ladder.fallback_2.guidance);
  assert.ok(inspector.ladder.walk_away.guidance);
  assert.equal(inspector.rungs.length, 4);
  assert.ok(inspector.rungs.some((rung) => rung.key === "walk_away" && rung.active === false || rung.active === true));
  assert.equal(inspector.historyNote.includes("workspace history"), true);
  assert.doesNotMatch(JSON.stringify(inspector), /market standard|off standard in \d+%/i);
  const counts = inspectorCounts(reviewed);
  assert.ok(counts.tasks >= 1);
  assert.ok(counts.playbook >= 1);
});

test("accepted precedent stays workspace-only, verified, and free of market labels", () => {
  const current = create("sample");
  const other = create("other-matter");
  other.matter = "Prior accepted MSA";
  const query = current.clauses.find((clause) => clause.id === "p2").text;
  const found = acceptedPrecedent(query, [current, other], { excludeId: "sample" });
  assert.equal(found.label, PRECEDENT_LABEL);
  assert.ok(found.results.length);
  assert.ok(found.results.every((row) => row.matterId === "other-matter"));
  assert.ok(found.results.every((row) => row.verified && row.accepted && row.label === PRECEDENT_LABEL));
  assert.ok(
    found.results.every((row) => {
      const clause = other.clauses.find((item) => item.id === row.clauseId);
      if (!clause || clause.text.slice(row.start, row.end) !== row.quote) return false;
      const before = row.start === 0 ? "" : clause.text[row.start - 1];
      const after = row.end >= clause.text.length ? "" : clause.text[row.end];
      return !/\S/.test(before) && !/\S/.test(after);
    }),
  );
  assert.ok(found.results.every((row) => precedentLabelSafe(row.label) && precedentLabelSafe(row.quote)));
  assert.match(found.note, /workspace deals/);
  assert.doesNotMatch(found.note, /market/i);
});

test("regex review can flag the same payment rule on two clauses", () => {
  const doc = sample();
  doc.clauses.push(
    { id: "h-extra", kind: "heading", text: "11. Additional Fees" },
    {
      id: "p-extra",
      kind: "p",
      text: "Client shall pay all undisputed invoices within fifteen (15) days of receipt for additional services.",
    },
  );
  const rows = analyze(doc, defaults).filter((row) => row.ruleId === "payment" && row.outcome === "Flagged");
  assert.ok(rows.length >= 2, `expected two payment flags, got ${rows.length}`);
  const groups = groupRuleEdits(
    rows.map((row, index) => ({
      id: `pay-${index}`,
      ruleId: row.ruleId,
      title: row.title,
      clauseId: row.clauseId,
      status: "proposed",
    })),
  );
  assert.equal(groups.length, 1);
  assert.equal(groups[0].label, `Proposed change(s) [${rows.length}]`);
});
