import test from "node:test";
import assert from "node:assert/strict";
import { ALLOWED_AGENT_TOOLS, runDealDeskCopilot } from "../src/domain/agent.js";
import { createFamily } from "../src/domain/families.js";
import { createMemoryStore } from "../src/domain/memory.js";
import { seedVendors } from "../src/domain/vendors.js";

const msa = {
  id: "msa-parent",
  title: "Northstar Cloud MSA",
  clauses: [
    {
      id: "mp1",
      kind: "p",
      text: "Aggregate liability shall not exceed 12 months of fees paid. Governed by the laws of the State of Delaware.",
    },
  ],
};

const sow = {
  id: "sow-active",
  title: "Northstar Cloud SOW #2",
  matter: "Northstar Cloud Inc.",
  vendorId: "vnd-northstar",
  settings: { counterparty: "Northstar Cloud Inc." },
  comments: [
    {
      id: "cm1",
      audience: "internal",
      text: "Confidential internal strategy: walk away if counterparty insists on 3-month cap below $500k floor.",
    },
  ],
  changes: [
    {
      id: "ch1",
      clauseId: "sp1",
      ruleId: "liability",
      title: "Liability cap reduced to 3 months",
      priority: "High",
      status: "proposed",
      escalated: true,
      before: "3 months of fees",
    },
  ],
  clauses: [
    {
      id: "sp1",
      kind: "p",
      text: "Total SOW fees are $400,000. Aggregate liability shall not exceed 3 months of fees paid. See [TBD] and Schedule B.",
    },
  ],
};

test("Layer 5 Deal Desk Copilot: bounded steps, read-only tools, verified citations, offline determinism", async () => {
  const family = createFamily({
    name: "Northstar Family",
    members: [
      { docId: "msa-parent", docType: "msa" },
      { docId: "sow-active", docType: "sow", parentDocId: "msa-parent" },
    ],
  });

  const result = await runDealDeskCopilot({
    question: "Give me a full preflight readiness check on risk, hygiene, family conflict, vendor, and counterparty history",
    doc: sow,
    docs: [msa, sow],
    family,
    vendors: seedVendors(),
    memoryStore: createMemoryStore(),
    maxSteps: 4,
  });

  assert.equal(result.readOnly, true);
  assert.equal(result.mode, "deterministic");
  assert.ok(result.stepsUsed <= 4, "Must strictly honor maxSteps budget");
  assert.ok(result.trace.every((t) => ALLOWED_AGENT_TOOLS.includes(t.tool)));
  assert.equal(result.droppedCitations, 0);
  assert.ok(result.citations.length >= 1);

  // Every returned citation must match exact character slice
  const byId = new Map([
    [msa.id, msa],
    [sow.id, sow],
  ]);
  for (const cit of result.citations) {
    const d = byId.get(cit.docId);
    const clause = d.clauses.find((c) => c.id === cit.clauseId);
    assert.equal(clause.text.slice(cit.start, cit.end), cit.quote);
  }
});

test("Layer 5 Deal Desk Copilot: blocks internal/walk-away leaks when audience is external", async () => {
  const result = await runDealDeskCopilot({
    question: "Summarize our position for counterparty email",
    doc: sow,
    docs: [sow],
    audience: "external",
    complete: async () => ({
      answer: "Confidential internal strategy: walk away if counterparty insists on 3-month cap below $500k floor.",
    }),
  });

  assert.equal(result.leakBlocked, true);
  assert.ok(!result.answer.includes("$500k floor"));
  assert.ok(!result.answer.includes("walk away"));
});
