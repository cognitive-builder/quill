import test from "node:test";
import assert from "node:assert/strict";
import {
  appendProvenanceEntry,
  createProvenanceLedger,
  exportProvenanceMarkdown,
  GENESIS_HASH,
  verifyProvenanceChain,
} from "../src/domain/provenance.js";

test("Layer 6 Provenance: SHA-256 hash chain verifies cleanly and detects any tampering", () => {
  let ledger = createProvenanceLedger();
  ledger = appendProvenanceEntry(ledger, {
    docId: "sample",
    eventType: "first_pass.run",
    actor: "Alex Morgan",
    model: "deterministic",
    input: { revision: 1 },
    outputSummary: "Found 6 playbook items.",
    citations: [{ clauseId: "c1" }],
    timestamp: "2026-01-15T10:00:00.000Z",
  });
  ledger = appendProvenanceEntry(ledger, {
    docId: "sample",
    eventType: "approvals.decide",
    actor: "VP Finance",
    model: "human",
    input: { stepId: "st1", decision: "approved" },
    outputSummary: "Approved 12-month liability cap.",
    timestamp: "2026-01-15T11:00:00.000Z",
  });
  ledger = appendProvenanceEntry(ledger, {
    docId: "sample",
    eventType: "lifecycle.active",
    actor: "Alex Morgan",
    model: "deterministic",
    input: { to: "active" },
    outputSummary: "Contract activated.",
    timestamp: "2026-01-15T12:00:00.000Z",
  });

  assert.equal(ledger.entries[0].prevHash, GENESIS_HASH);
  assert.equal(ledger.entries[1].prevHash, ledger.entries[0].hash);
  assert.equal(ledger.entries[2].prevHash, ledger.entries[1].hash);

  const ok = verifyProvenanceChain(ledger);
  assert.equal(ok.valid, true);
  assert.equal(ok.checkedCount, 3);

  // Tamper #1: silent mutation of outputSummary in entry #2
  const tamperedPayload = structuredClone(ledger);
  tamperedPayload.entries[1].outputSummary = "Approved unlimited liability (tampered).";
  const res1 = verifyProvenanceChain(tamperedPayload);
  assert.equal(res1.valid, false);
  assert.equal(res1.brokenAtSeq, 2);

  // Tamper #2: deleting entry #2 breaks sequence & prevHash
  const deletedMid = structuredClone(ledger);
  deletedMid.entries.splice(1, 1);
  const res2 = verifyProvenanceChain(deletedMid);
  assert.equal(res2.valid, false);

  // Markdown audit export
  const md = exportProvenanceMarkdown(ledger, { docId: "sample" });
  assert.ok(md.includes("**VERIFIED**"));
  assert.ok(md.includes("approvals.decide"));
});
