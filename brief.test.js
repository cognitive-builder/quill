import test from "node:test";
import assert from "node:assert/strict";
import { sample } from "./review.js";
import { answerQuestion, buildBrief, detectParties } from "./brief.js";

const doc = { ...sample(), revision: 9 };

test("maps explicitly defined roles without guessing unnamed parties", () => {
  assert.deepEqual(detectParties(doc), {
    clientName: "Northstar Labs, Inc.",
    providerName: "Meridian Studio LLC",
  });
  assert.deepEqual(
    detectParties({
      clauses: [
        {
          text: 'Between Smith and Jones LLC ("Vendor") and Alpha Co., a Delaware corporation (“Customer”).',
        },
      ],
    }),
    { clientName: "Alpha Co.", providerName: "Smith and Jones LLC" },
  );
  assert.deepEqual(detectParties({ clauses: [{ text: "Acme shall deliver services to Foobar." }] }), {
    clientName: "",
    providerName: "",
  });
});

test("free-text questions surface relevant paragraphs and exact ranges", () => {
  for (const [question, id] of [
    ["What is the liability cap?", "p6"],
    ["Who owns the deliverables?", "p5"],
    ["How long do we have to pay?", "p2"],
    ["Is there an automatic renewal?", "p3"],
    ["How long does confidentiality survive?", "p4"],
    ["How can I terminate for breach?", "p8"],
    ["Which law applies?", "p9"],
    ["Who indemnifies whom?", "p7"],
    ["What about amendments?", "p10"],
  ]) {
    const evidence = answerQuestion(doc, question).evidence;
    assert.equal(evidence[0]?.clauseId, id, question);
    for (const source of evidence) {
      const clause = doc.clauses.find((c) => c.id === source.clauseId);
      assert.equal(clause.text.slice(source.start, source.end), source.quote);
      assert.equal(source.revision, doc.revision);
      assert.equal(doc.clauses[source.paragraph - 1], clause);
    }
  }
  assert.match(answerQuestion(doc, "What is the liability cap?").evidence[0].quote, /three \(3\) months/);
});

test("client summary prioritizes client language, with no pending edits or duplicate sources", () => {
  const result = answerQuestion({ ...doc, settings: { party: "Provider" } }, "Give me a client-side summary");
  assert.match(result.message, /Client summary/);
  assert.match(result.evidence[0].quote, /Client/);
  assert.ok(result.evidence.some((s) => s.clauseId === "p2"));
  assert.ok(result.evidence.some((s) => s.clauseId === "p6"));
  assert.equal(new Set(result.evidence.map((s) => s.clauseId)).size, result.evidence.length);
  const confidentiality = buildBrief(doc).found.find((item) => item.label === "Confidentiality");
  assert.match(confidentiality.evidence[0].quote, /one \(1\) year/);
  assert.doesNotMatch(confidentiality.evidence[0].quote, /three \(3\) years/);
});

test("no inferred market answers or invented evidence for absent terms", () => {
  for (const question of [
    "Is this liability cap market?",
    "What is a typical payment window?",
    "Is that fair?",
  ]) {
    const result = answerQuestion(doc, question);
    assert.match(result.message, /only quote/);
    assert.deepEqual(result.evidence, []);
  }
  assert.deepEqual(answerQuestion(doc, "What insurance is required?").evidence, []);
  const noClause = { clauses: doc.clauses.filter((c) => c.id !== "p6") };
  assert.ok(buildBrief(noClause).missing.some((item) => item.label === "Liability cap"));
  assert.deepEqual(answerQuestion(noClause, "What is the liability cap?").evidence, []);
});

test("retains conflicting cap language, including exceptions and negations", () => {
  const clauses = [
    { id: "a", text: "Liability shall not exceed $25,000 except for fraud." },
    { id: "b", text: "Liability is unlimited in case of fraud." },
  ];
  const result = answerQuestion({ clauses }, "How much is liability capped at?");
  assert.deepEqual(
    result.evidence.map((s) => s.quote),
    clauses.map((c) => c.text),
  );
});
