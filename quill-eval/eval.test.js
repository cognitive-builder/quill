import test from "node:test";
import assert from "node:assert/strict";
import { sample } from "../src/domain/review.js";
import { loadFixtures, runEval } from "./run.js";
import {
  formatReport,
  scoreAbstention,
  scoreCitations,
  scoreHeld,
  scoreOccupancy,
  sliceMatches,
} from "./score.js";

test("citation scorer accepts a matching slice and rejects a mismatched quote", () => {
  const text = sample().clauses.find((clause) => clause.id === "p6").text;
  assert.equal(sliceMatches(text, { start: 0, end: 12, quote: text.slice(0, 12) }).ok, true);
  assert.equal(sliceMatches(text, { start: 0, end: 12, quote: "not in this contract" }).ok, false);
  const scored = scoreCitations([
    { id: "ok", text, citation: { start: 0, end: text.length, quote: text } },
    { id: "bad", text, citation: { start: 0, end: 4, quote: "Nope" } },
  ]);
  assert.equal(scored.checked, 2);
  assert.equal(scored.valid, 1);
  assert.equal(scored.invalid, 1);
});

test("occupancy scorer counts one active revision per paragraph", () => {
  const clear = scoreOccupancy(
    [
      { clauseId: "p2", status: "proposed" },
      { clauseId: "p4", status: "tracked" },
      { clauseId: "p6", status: "dismissed" },
    ],
    "clear",
  );
  assert.equal(clear.violations, 0);
  assert.equal(clear.active, 2);
  const clash = scoreOccupancy(
    [
      { clauseId: "intro", status: "proposed" },
      { clauseId: "intro", status: "tracked" },
    ],
    "clash",
  );
  assert.equal(clash.violations, 1);
  assert.equal(clash.rows[0].clauseId, "intro");
});

test("abstention scorer records held and missed refusals without a quality score", () => {
  const scored = scoreAbstention([
    { id: "market", held: true },
    { id: "advice", held: false, detail: "answered" },
  ]);
  assert.equal(scored.expected, 2);
  assert.equal(scored.held, 1);
  assert.equal(scored.missed, 1);
  const report = formatReport({
    citations: { checked: 1, valid: 1, invalid: 0 },
    occupancy: { runs: 1, violations: 0 },
    abstention: scored,
  });
  assert.match(report, /Citation validity/);
  assert.match(report, /Occupancy/);
  assert.match(report, /Abstention/);
  assert.match(report, /Not a quality score/);
  assert.doesNotMatch(report, /accuracy/i);
  assert.doesNotMatch(report, /%/);
  assert.equal(
    scoreHeld({
      citations: { checked: 0, invalid: 0 },
      occupancy: { runs: 0, violations: 0 },
      abstention: { expected: 0, missed: 0 },
    }),
    false,
  );
  assert.equal(
    scoreHeld({
      citations: { checked: 1, invalid: 0 },
      occupancy: { runs: 1, violations: 0 },
      abstention: { expected: 1, missed: 0 },
    }),
    true,
  );
});

test("frozen fixtures still match the sample MSA and quill-proof packets", async () => {
  const fixtures = await loadFixtures();
  assert.equal(fixtures.documents["sample-msa"].clauses.length, sample().clauses.length);
  assert.equal(fixtures.documents["proof-probes"].clauses.length, 9);
  assert.ok(fixtures.documents["proof-first-a"].sha256);
  assert.ok(fixtures.documents["proof-first-b"].sha256);
  assert.ok(fixtures.documents["proof-sent-b"].sha256);
  assert.ok(fixtures.documents["proof-returned-b"].sha256);
  assert.ok(fixtures.abstention.some((row) => row.id === "proof-return-b-open"));
  assert.ok(fixtures.documents["nda-short"].clauses.some((clause) => /Ontario/.test(clause.text)));
});

test("frozen eval run holds citation validity, occupancy, and abstention on the fake provider", async () => {
  const result = await runEval();
  assert.equal(result.held, true, result.report);
  assert.ok(result.score.citations.checked > 0);
  assert.equal(result.score.citations.invalid, 0);
  assert.equal(result.score.occupancy.violations, 0);
  assert.equal(result.score.abstention.missed, 0);
  assert.doesNotMatch(result.report, /accuracy/i);
  assert.doesNotMatch(result.report, /%/);
});
