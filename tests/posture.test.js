import test from "node:test";
import assert from "node:assert/strict";
import { analyze, defaults, sample } from "../src/domain/review.js";
import { create, update } from "../src/server/state.js";
import { firstPassPayload } from "../src/domain/firstpass.js";
import { starterMsa } from "../src/domain/playbook.js";
import { postureLabel, reviewTriage } from "../src/domain/posture.js";
import { scoreDocumentRisk } from "../src/domain/risk.js";

const act = (doc, action) => update(doc, { expectedRevision: doc.revision, ...action }, "Test reviewer");
const doc = (...texts) => ({ clauses: texts.map((text, i) => ({ id: `c${i}`, kind: "p", text })) });
const get = (text, ruleId, settings) => analyze(doc(text), { scope: "c0", ...settings }).find((row) => row.ruleId === ruleId);

test("posture labels map Market to Balanced and Firm to Aggressive", () => {
  assert.equal(postureLabel("Light"), "Light");
  assert.equal(postureLabel("Market"), "Balanced");
  assert.equal(postureLabel("Firm"), "Aggressive");
  assert.equal(postureLabel("Aggressive"), "Aggressive");
});

test("party and posture change deterministic redline assertiveness", () => {
  const payment = "Client must pay invoices within 15 days of receipt.";
  const late = "Client must pay invoices within 45 days of receipt.";
  const clientBalanced = get(payment, "payment", { party: "Client", style: "Market" });
  const providerBalanced = get(late, "payment", { party: "Provider", style: "Market" });
  const providerFallback = get(payment, "payment", { party: "Provider", style: "Market" });
  const clientAggressive = get(payment, "payment", { party: "Client", style: "Firm" });
  assert.equal(clientBalanced.outcome, "Flagged");
  assert.match(clientBalanced.after, /thirty \(30\) days/);
  assert.equal(providerBalanced.outcome, "Flagged");
  assert.match(providerBalanced.after, /ten \(10\) days/);
  assert.equal(providerFallback.outcome, "Fallback acceptable");
  assert.equal(clientAggressive.outcome, "Flagged");
  assert.match(clientAggressive.after, /forty-five \(45\) days/);
});

test("Light posture skips low-priority nitpicks and still flags walk-away cure wording", () => {
  const nitpick = "Either party may terminate this Agreement for material breach if the breaching party fails to cure such breach within fifty (50) days after written notice.";
  const walkAway = sample().clauses.find((clause) => clause.id === "p8").text;
  assert.equal(get(nitpick, "cure", { style: "Market" }).outcome, "Flagged");
  assert.equal(get(nitpick, "cure", { style: "Light" }).outcome, "Passed");
  assert.match(get(nitpick, "cure", { style: "Light" }).reason, /Light posture/);
  assert.equal(analyze(sample(), { ...defaults, style: "Light" }).find((row) => row.ruleId === "cure").outcome, "Flagged");
  assert.equal(get(walkAway, "cure", { style: "Light" }).outcome, "Flagged");
});

test("Fallback 1 wording is Accept? triage and does not create a redline, with AI off", () => {
  const payment = get("Client must pay invoices within twenty (20) days of receipt.", "payment");
  assert.equal(payment.outcome, "Fallback acceptable");
  assert.equal(payment.acceptCandidate, true);
  const liability = get(
    "Each party’s aggregate liability under this Agreement shall not exceed the fees paid in the six (6) months preceding the event giving rise to the claim.",
    "liability",
  );
  assert.equal(liability.outcome, "Fallback acceptable");
  const law = get("This Agreement shall be governed by the laws of the State of Delaware.", "law");
  assert.equal(law.outcome, "Fallback acceptable");

  const opened = create("fallback-pay", {
    title: "Fallback MSA",
    clauses: [
      { id: "p2", kind: "p", text: "Client shall pay all undisputed invoices within twenty (20) days of receipt." },
      { id: "p9", kind: "p", text: "This Agreement shall be governed by the laws of the State of Delaware." },
      { id: "p10", kind: "p", text: "Any amendment must be in writing and signed by both parties." },
    ],
  });
  const ran = act(opened, { type: "run", settings: defaults });
  assert.equal(ran.rules.find((row) => row.ruleId === "payment").outcome, "Fallback acceptable");
  assert.equal(ran.rules.find((row) => row.ruleId === "law").outcome, "Fallback acceptable");
  assert.equal(
    ran.changes.filter((change) => ["payment", "law"].includes(change.ruleId) && change.status === "proposed").length,
    0,
  );
  const triage = reviewTriage(ran);
  assert.equal(triage.acceptCount, 2);
  assert.ok(triage.matchedCount >= 1);
  const risk = scoreDocumentRisk(ran, { playbook: starterMsa() });
  assert.ok(risk.acceptCandidates.length >= 2);
  assert.doesNotMatch(JSON.stringify(triage), /market standard|%\s*of papers/i);
});

test("first-pass payload carries party, posture, and playbook-grounded assertiveness", () => {
  const payload = firstPassPayload(sample(), { ...defaults, party: "Provider", style: "Firm" });
  assert.equal(payload.party, "Provider");
  assert.equal(payload.posture, "Aggressive");
  assert.match(payload.postureHint, /playbook and this contract/);
  assert.doesNotMatch(payload.postureHint, /market/i);
});

test("sample MSA baseline stays six flagged findings on Balanced Client review", () => {
  const results = analyze(sample(), defaults);
  assert.equal(results.filter((row) => row.outcome === "Flagged").length, 6);
  assert.equal(results.filter((row) => row.outcome === "Passed").length, 2);
});
