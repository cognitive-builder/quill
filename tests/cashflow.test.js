import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { buildCashFlowRollup, extractCommercialTerms } from "../src/domain/cashflow.js";
import { createHandler } from "../src/server/server.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { Workspace } from "../src/server/access.js";

const annualMsa = {
  id: "msa-annual",
  title: "Northstar Cloud Enterprise MSA",
  lifecycle: { state: "active" },
  dealVariables: { effectiveDate: "2026-01-15", termMonths: 12, contractValueUsd: 240_000 },
  clauses: [
    {
      id: "c1",
      kind: "p",
      text: "This Agreement is effective as of January 15, 2026 for an initial term of 12 months with annual fees of $240,000. It shall automatically renew for successive 12-month periods unless either party provides 60 days prior written notice of non-renewal.",
    },
  ],
};

const termMsa = {
  id: "msa-term",
  title: "Exam Hosting MSA",
  lifecycle: { state: "active" },
  dealVariables: { effectiveDate: "2026-01-30", termMonths: 12, contractValueUsd: 2_160_000 },
  clauses: [
    {
      id: "fees",
      kind: "p",
      text: "Fees for the initial term total USD 2,160,000. Provider shall invoice Client on the Effective Date. Client shall pay undisputed amounts within 30 days of invoice receipt.",
    },
    {
      id: "term",
      kind: "p",
      text: "The initial term is 12 months from the Effective Date. This Agreement automatically renews for successive terms of equal length unless either party provides 30 days’ written notice of non-renewal.",
    },
    {
      id: "availability",
      kind: "p",
      text: "Monthly uptime must reach 99.9%. Client earns a service credit of 10% of the monthly fee for any month below that threshold.",
    },
  ],
};

test("extracts annual billing from the recorded fee clause and keeps the stated amount", () => {
  const terms = extractCommercialTerms(annualMsa);
  assert.equal(terms.amountUsd, 240_000);
  assert.equal(terms.billingFrequency, "annual");
  assert.equal(terms.effectiveDate, "2026-01-15");
  assert.equal(terms.renewalDate, "2027-01-15");
  assert.equal(terms.escalatorPercent, null);
  assert.equal(terms.escalatorUnresolved, false);
  assert.deepEqual(terms.missing, []);
});

test("does not treat an SLA monthly fee mention as a billing frequency", () => {
  const terms = extractCommercialTerms(termMsa);
  assert.equal(terms.billingFrequency, "term");
  assert.equal(terms.invoiceOnEffectiveDate, true);
  assert.equal(terms.amountUsd, 2_160_000);
});

test("monthly projection uses recorded annual fees and does not invent a monthly split", () => {
  const rollup = buildCashFlowRollup([annualMsa], { now: new Date("2026-12-27T00:00:00Z") });
  const jan = rollup.monthly.find((row) => row.month === "2027-01");
  assert.equal(jan.totalCommitmentUsd, 240_000);
  assert.equal(jan.renewalCount, 1);
  assert.equal(rollup.monthly.find((row) => row.month === "2026-12").totalCommitmentUsd, 0);
  assert.equal(rollup.knownRenewalUsd, 240_000);
  assert.equal(rollup.unresolvedCount, 0);
});

test("term-total invoices stay on the recorded effective date", () => {
  const upcoming = {
    ...termMsa,
    dealVariables: { ...termMsa.dealVariables, effectiveDate: "2027-01-30" },
    clauses: termMsa.clauses.map((clause) =>
      clause.id === "term"
        ? { ...clause, text: "The initial term is 12 months from the Effective Date. This Agreement shall not automatically renew." }
        : clause,
    ),
  };
  const rollup = buildCashFlowRollup([upcoming], { now: new Date("2026-12-27T00:00:00Z") });
  const jan = rollup.monthly.find((row) => row.month === "2027-01");
  assert.equal(jan.invoiceCount, 1);
  assert.equal(jan.totalCommitmentUsd, 2_160_000);
  assert.equal(rollup.events[0].date, "2027-01-30");
  assert.equal(rollup.monthly.filter((row) => row.invoiceCount).length, 1);
});

test("missing billing frequency stays unresolved and never fabricates a monthly schedule", () => {
  const doc = {
    ...annualMsa,
    id: "no-frequency",
    clauses: [
      {
        id: "c1",
        kind: "p",
        text: "This Agreement is effective as of January 15, 2026 for an initial term of 12 months. Fees are USD 240,000.",
      },
    ],
  };
  const terms = extractCommercialTerms(doc);
  assert.equal(terms.billingFrequency, null);
  assert.ok(terms.missing.includes("billing frequency"));
  const rollup = buildCashFlowRollup([doc], { now: new Date("2026-12-27T00:00:00Z") });
  assert.equal(rollup.unresolvedCount, 1);
  assert.equal(rollup.totalUpcomingUsd, null);
  assert.ok(rollup.monthly.every((row) => row.invoiceCount === 0));
});

test("unknown amounts stay unknown and keep the portfolio total unresolved", () => {
  const doc = {
    ...annualMsa,
    id: "no-amount",
    dealVariables: { effectiveDate: "2026-01-15", termMonths: 12 },
    clauses: [
      {
        id: "c1",
        kind: "p",
        text: "This Agreement is effective as of January 15, 2026 for an initial term of 12 months with annual fees. It shall automatically renew for successive 12-month periods unless either party provides 60 days prior written notice of non-renewal.",
      },
    ],
  };
  const rollup = buildCashFlowRollup([doc, annualMsa], { now: new Date("2026-12-27T00:00:00Z") });
  assert.equal(rollup.unresolved.some((row) => row.docId === "no-amount" && row.reasons.includes("amount")), true);
  assert.equal(rollup.totalUpcomingUsd, null);
  assert.equal(rollup.totalRenewalUsd, null);
  const jan = rollup.monthly.find((row) => row.month === "2027-01");
  assert.equal(jan.knownValueUsd, 240_000);
  assert.equal(jan.unknownValueCount, 1);
  assert.equal(jan.totalCommitmentUsd, null);
});

test("recorded escalators change renewal spend; a hinted escalator without a percent stays unresolved", () => {
  const escalated = {
    ...annualMsa,
    id: "escalated",
    clauses: [
      {
        id: "c1",
        kind: "p",
        text: "This Agreement is effective as of January 15, 2026 for an initial term of 12 months with annual fees of $240,000. Fees increase by 3% on each renewal. It shall automatically renew for successive 12-month periods unless either party provides 60 days prior written notice of non-renewal.",
      },
    ],
  };
  const hinted = {
    ...annualMsa,
    id: "hinted",
    clauses: [
      {
        id: "c1",
        kind: "p",
        text: "This Agreement is effective as of January 15, 2026 for an initial term of 12 months with annual fees of $240,000. Fees escalate on renewal. It shall automatically renew for successive 12-month periods unless either party provides 60 days prior written notice of non-renewal.",
      },
    ],
  };
  const recorded = extractCommercialTerms(escalated);
  assert.equal(recorded.escalatorPercent, 3);
  const hintedTerms = extractCommercialTerms(hinted);
  assert.equal(hintedTerms.escalatorPercent, null);
  assert.equal(hintedTerms.escalatorUnresolved, true);

  const recordedRollup = buildCashFlowRollup([escalated], { now: new Date("2026-12-27T00:00:00Z") });
  assert.equal(recordedRollup.renewalSpend[0].amountUsd, 247_200);
  assert.equal(recordedRollup.knownRenewalUsd, 247_200);

  const hintedRollup = buildCashFlowRollup([hinted], { now: new Date("2026-12-27T00:00:00Z") });
  assert.equal(hintedRollup.renewalSpend[0].amountUsd, null);
  assert.equal(hintedRollup.totalRenewalUsd, null);
  assert.ok(hintedRollup.unresolved[0].reasons.includes("escalator"));
});

test("a recorded invoice target is scheduled without inventing a billing cadence", () => {
  const doc = {
    id: "order-form",
    title: "Captioning Order Form",
    lifecycle: { state: "active" },
    dealVariables: { contractValueUsd: 39_800, effectiveDate: "2026-12-22", termMonths: 2 },
    clauses: [
      {
        id: "fees",
        kind: "p",
        text: "Total Contract Value: USD 39800. Invoices are payable Net 30 days (initial invoice target 2026-12-29).",
      },
    ],
  };
  const terms = extractCommercialTerms(doc);
  assert.equal(terms.amountUsd, 39_800);
  assert.equal(terms.invoiceDate, "2026-12-29");
  assert.equal(terms.billingFrequency, null);
  const rollup = buildCashFlowRollup([doc], { now: new Date("2026-12-27T00:00:00Z") });
  const dec = rollup.monthly.find((row) => row.month === "2026-12");
  assert.equal(dec.invoiceCount, 1);
  assert.equal(dec.knownValueUsd, 39_800);
  assert.equal(rollup.unresolvedCount, 1);
  assert.ok(rollup.unresolved[0].reasons.includes("billing frequency"));
  assert.equal(rollup.totalUpcomingUsd, null);
});

test("draft contracts stay out of the cash-flow rollup", () => {
  const rollup = buildCashFlowRollup([{ ...annualMsa, lifecycle: { state: "draft" } }], {
    now: new Date("2026-12-27T00:00:00Z"),
  });
  assert.equal(rollup.contractCount, 0);
  assert.equal(rollup.events.length, 0);
});

test("demo workspace cash-flow uses recorded demo fees and leaves missing figures unresolved", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-cashflow-demo-"));
  const store = new Workspace({ folder });
  try {
    seedDemoWorkspace(store, new Date("2026-12-27T15:00:00Z"));
    const docs = [...store.documents()];
    const rollup = buildCashFlowRollup(docs, { now: new Date("2026-12-27T15:00:00Z") });
    assert.ok(rollup.contractCount >= 8);
    const hosting = rollup.contracts.find((row) => row.docId === "demo-exam-hosting");
    assert.equal(hosting.amountUsd, 2_160_000);
    assert.equal(hosting.billingFrequency, "term");
    assert.equal(hosting.invoiceOnEffectiveDate, true);
    assert.ok(rollup.renewalSpend.some((row) => row.docId === "demo-exam-hosting" && row.amountUsd === 2_160_000));
    assert.ok(rollup.monthly.some((row) => row.renewalCount > 0));
    const illustrations = rollup.contracts.find((row) => row.docId === "demo-illustrations");
    assert.equal(illustrations.invoiceDate, "2026-12-29");
    assert.ok(rollup.events.some((event) => event.docId === "demo-illustrations" && event.amountUsd === 39_800));
    assert.ok(rollup.unresolved.some((row) => row.docId === "demo-captions" && row.reasons.includes("billing frequency")));
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("HTTP obligations payload includes a deterministic cash-flow rollup with AI unset", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-cashflow-http-"));
  const handler = createHandler({ folder });
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/obligations`);
  const body = await res.json();
  assert.equal(res.status, 200, body.error);
  assert.ok(body.cashFlow);
  assert.equal(Array.isArray(body.cashFlow.monthly), true);
  assert.equal(body.cashFlow.horizonMonths, 12);
});
