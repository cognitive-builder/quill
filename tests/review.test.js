import test from "node:test";
import assert from "node:assert/strict";
import { analyze, defaults, parseInstructions, ruleNames, sample } from "../src/domain/review.js";

const doc = (...texts) => ({ clauses: texts.map((text, i) => ({ id: `c${i}`, kind: "p", text })) });
const review = (text, settings = {}) => analyze(doc(text), { scope: "c0", ...settings });
const get = (text, ruleId, settings) => review(text, settings).find((r) => r.ruleId === ruleId);
const select = (text, quote) => {
  const start = text.lastIndexOf(quote);
  return { clauseId: "c0", start, end: start + quote.length, quote, revision: 1 };
};

test("sample counts, rule identity, and evidence refer to accepted paragraphs", () => {
  const msa = sample();
  const results = analyze(msa, defaults);
  assert.equal(defaults.style, "Market");
  assert.deepEqual(
    results.map((r) => r.ruleId),
    Object.keys(ruleNames),
  );
  assert.equal(results.filter((r) => r.outcome === "Flagged").length, 6);
  assert.equal(results.filter((r) => r.outcome === "Passed").length, 2);
  assert.deepEqual(
    results.filter((r) => r.outcome === "Pending").map((r) => r.clauseId),
    ["p4"],
  );
  for (const r of results) {
    for (const key of ["title", "priority", "rule", "reason", "escalation"]) assert.ok(r[key]);
    assert.equal(r.fallback, null);
    const { start, end, quote } = r.evidence;
    assert.ok(quote);
    assert.equal(r.before, msa.clauses.find((c) => c.id === r.clauseId).text);
    assert.equal(r.before.slice(start, end), quote);
    assert.ok(r.after.startsWith(r.before.slice(0, start)));
    assert.ok(r.after.endsWith(r.before.slice(end)));
    assert.equal(get(r.after, r.ruleId).outcome, "Passed");
  }
});

test("binds payment to the actual action, not the first or last matching duration", () => {
  for (const punctuation of [". ", "; ", "；", "\n"]) {
    const a = `🗓 Obligations must be cured within 7 days${punctuation}`;
    const b = `${punctuation}Provider must resolve disputes within 15 days.`;
    const text = `${a}Client must pay invoices within 15 days${b}`;
    const r = get(text, "payment");
    assert.equal(r.after, `${a}Client must pay invoices within thirty (30) days${b}`);
    assert.equal(r.evidence.start, text.indexOf("15 days"));
    assert.equal(get(text, "cure").outcome, "Passed");
  }
  const proof = "Undisputed invoices must be settled no later than 15 days after delivery.";
  assert.equal(get(proof, "payment").after, proof.replace("15 days", "thirty (30) days"));
  assert.equal(get("Invoices are due in 15 days.", "payment").outcome, "Flagged");
  assert.equal(get("Client must pay invoices — within: 15 days.", "payment").outcome, "Flagged");
  assert.equal(
    get("Client must pay invoices within twenty‑one (21) business days.", "payment").after,
    "Client must pay invoices within thirty (30) business days.",
  );
});

test("ambiguous, inconsistent or conditional language never silently passes or edits", () => {
  for (const text of [
    "Client must pay within 15 days of receipt or 45 days after delivery, as applicable.",
    "Client must pay within 15–45 days.",
    "Client must pay invoices within fifteen (30) days.",
    "Client must not pay invoices within 15 days.",
    "Client must pay invoices within 15 days unless the goods are damaged.",
    "If approved, invoices must be settled within 30 days.",
    "Client must pay within 15 days?",
    "Client must pay a deposit within 15 days. Client must pay invoices within 45 days.",
    "Provider must pay invoices within 15 days.",
    "Invoices must be disputed within 30 days.",
    "Disputed invoices are due in 15 days.",
  ]) {
    const r = get(text, "payment", { overrides: { payment: { preferred: "45 days", fallback: "30 days" } } });
    assert.equal(r.outcome, "Needs review", text);
    assert.equal(r.after, text);
    assert.equal(r.fallback, null);
  }
});

test("a positive written-amendment obligation is required, with local polarity", () => {
  for (const text of [
    "An amendment need not be in writing.",
    "No amendment is required to be in writing unless a director objects.",
    "Amendments must be in writing only if requested.",
    "Amendments may be in writing.",
    "It is not true that all amendments must be in writing.",
  ])
    assert.equal(get(text, "amendments").outcome, "Needs review", text);
  for (const text of [
    "All amendments must be in writing.",
    "Amendments need not be oral; all amendments must be in writing.",
    "A change is valid only in writing and signed by both parties.",
  ])
    assert.equal(get(text, "amendments").outcome, "Passed", text);
});

test("different rules can propose independent changes on one accepted paragraph", () => {
  const text = "Provider must cure defects within 60 days. Client must pay within 15 days.";
  const [payment, cure] = review(text);
  assert.equal(payment.outcome, "Flagged");
  assert.equal(cure.outcome, "Flagged");
  assert.equal(payment.after, text.replace("15 days", "thirty (30) days"));
  assert.equal(cure.after, text.replace("60 days", "thirty (30) days"));
});

test("selection disambiguates repeated targets without hiding negation or cutting the edit", () => {
  const text = "Client must pay within 15 days. Client must pay within 15 days.";
  assert.equal(get(text, "payment").outcome, "Needs review");
  const selection = select(text, "15 days");
  const r = analyze(doc(text, text), { selection })[0];
  assert.equal(r.clauseId, "c0");
  assert.equal(r.after, text.slice(0, selection.start) + "thirty (30) days.");
  assert.equal(r.evidence.start, selection.start);
  assert.deepEqual(review(text, { selection: { ...selection, quote: "16 days" } }), []);
  assert.equal(
    review(text, { selection: select(text, "15") })[0].after,
    text.slice(0, selection.start) + "30 days.",
  );
  assert.deepEqual(review(text, { selection: select(text, "1") }), []);
  assert.deepEqual(review(text, { selection, scope: "c1" }), []);
  const negative = "It is not required that Client must pay within 15 days.";
  assert.ok(
    !review(negative, { selection: select(negative, "15 days") }).some((v) => v.outcome === "Flagged"),
  );
});

test("preferred, fallback and escalation override only the matched span and stay literal", () => {
  const text = "Invoice disputes expire in 5 days. Client must pay within 30 days of receipt.";
  const override = {
    enabled: true,
    preferred: "forty-five (45) days",
    fallback: "35 days ($&)",
    escalation: "Ask finance.",
  };
  const settings = { overrides: { payment: override } };
  const r = get(text, "payment", settings);
  assert.equal(r.outcome, "Flagged");
  assert.equal(r.after, text.replace("30 days", override.preferred));
  assert.equal(
    r.fallback,
    text.replace("30 days", () => override.fallback),
  );
  assert.equal(r.escalation, override.escalation);
  assert.ok(r.rule.includes(override.preferred));
  assert.equal(get(r.after, "payment", settings).outcome, "Passed");
  assert.equal(get(text, "payment", { overrides: { payment: { enabled: false } } }), undefined);
});

test("only whole instructions are recognized; direct instructions precede context", () => {
  const settings = {
    instructions: " Net‑45 \r\nbad => input => extra\nAvoid Net 7\n\n fee => charge ",
    context: "Net 60\nfee => price\n$1 => $&\nNet 0\n => missing\nx => x",
  };
  assert.deepEqual(parseInstructions(settings), {
    recognized: ["Net‑45", "fee => charge", "$1 => $&"],
    ignored: [
      "bad => input => extra",
      "Avoid Net 7",
      "Net 60",
      "fee => price",
      "Net 0",
      "=> missing",
      "x => x",
    ],
  });
  const text = "The fee is $1. Client must pay within 15 days.";
  const [fee, amount, payment] = review(text, settings);
  assert.equal(fee.after, text.replace("fee", "charge"));
  assert.equal(
    amount.after,
    text.replace("$1", () => "$&"),
  );
  assert.equal(payment.after, text.replace("15 days", "forty-five (45) days"));
  assert.equal(get(text, "payment", { context: "Payment terms: 45 days" }).after, payment.after);
});

test("exact wording is case-sensitive, occurrence-specific, and never a global substitution", () => {
  const context = "fee => charge";
  const text = "Fee: fee plus fee.";
  assert.equal(review(text, { context })[0].outcome, "Needs review");
  assert.equal(analyze(doc("fee", "fee"), { context })[0].outcome, "Needs review");
  assert.equal(review(text, { context, selection: select(text, "fee") })[0].after, "Fee: fee plus charge.");
  assert.equal(review("Fee", { context })[0].outcome, "No supported match");
  assert.equal(review("aaa", { instructions: "aa => z" })[0].outcome, "Needs review");
  assert.ok(analyze(doc("Unrelated.")).every((r) => r.outcome === "No supported match"));
});

test("other time-based rules bind purpose, party, and unit", () => {
  for (const [ruleId, text, quote] of [
    ["liability", "Provider’s total liability is limited to the previous 3 months of fees.", "3 months"],
    [
      "liability",
      "Provider’s aggregate liability shall not exceed fees paid over the preceding 3 months.",
      "3 months",
    ],
    ["confidentiality", "Confidential information remains protected for 1 year after termination.", "1 year"],
    ["confidentiality", "Confidentiality continues for 1 year after expiry.", "1 year"],
    [
      "renewal",
      "To avoid annual renewal, Client must give at least 45 days’ notice before expiry.",
      "45 days",
    ],
    [
      "renewal",
      "This agreement renews annually unless Client opts out at least 60 days before renewal.",
      "60 days",
    ],
  ]) {
    const r = get(text, ruleId);
    assert.equal(r.outcome, ruleId === "renewal" ? "Fallback acceptable" : "Flagged", text);
    assert.equal(r.evidence.quote, quote);
  }
  assert.equal(
    get("Client’s liability is capped at fees for 6 months.", "liability").outcome,
    "Needs review",
  );
});
