import test from "node:test";
import assert from "node:assert/strict";
import {
  appendProvenanceEntry,
  createProvenanceLedger,
  exportProvenanceJson,
  exportProvenanceMarkdown,
  exportProvenancePdf,
  GENESIS_HASH,
  governedActionCount,
  matterProvenanceView,
  provenanceLabel,
  sanitizeProvenanceMetadata,
  verifiedSpansFromDoc,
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

test("governed provenance records playbook version, verified spans, and human decisions without secrets", () => {
  const doc = {
    settings: { playbookId: "msa", playbookVersion: 3, playbook: { id: "msa", name: "Enterprise MSA", version: 3 } },
    rules: [
      {
        clauseId: "p2",
        source: "playbook",
        evidence: { start: 0, end: 18, quote: "fifteen (15) days" },
      },
    ],
    changes: [],
  };
  const spans = verifiedSpansFromDoc(doc);
  assert.equal(spans[0].quote, "fifteen (15) days");
  assert.equal(spans[0].verified, true);

  let ledger = createProvenanceLedger();
  ledger = appendProvenanceEntry(ledger, {
    docId: "matter-1",
    eventType: "first_pass.run",
    actor: "Alex Morgan",
    model: "deterministic",
    input: { revision: 2 },
    outputSummary: "First-pass review completed.",
    citations: spans,
    metadata: {
      governed: true,
      playbookId: "msa",
      playbookVersion: 3,
      playbookName: "Enterprise MSA",
      verifiedSpans: spans,
      aiEnabled: false,
      apiKey: "should-not-be-stored",
      QUILL_AI_KEY: "should-not-be-stored",
    },
    timestamp: "2026-01-15T10:00:00.000Z",
  });
  ledger = appendProvenanceEntry(ledger, {
    docId: "matter-1",
    eventType: "human.accept",
    actor: "Maya Chen",
    model: "human",
    outputSummary: "Tracked 1 change",
    metadata: { governed: true, humanDecision: "tracked", verifiedSpans: spans, playbookVersion: 3 },
    timestamp: "2026-01-15T10:05:00.000Z",
  });
  ledger = appendProvenanceEntry(ledger, {
    docId: "other",
    eventType: "first_pass.run",
    actor: "Alex Morgan",
    model: "deterministic",
    metadata: { governed: true },
    timestamp: "2026-01-15T10:06:00.000Z",
  });
  ledger = appendProvenanceEntry(ledger, {
    docId: "matter-1",
    eventType: "approvals.email_decide",
    actor: "owner",
    model: "human",
    metadata: {
      governed: true,
      humanDecision: "approved",
      emailLinkAt: "2026-01-15T11:00:00.000Z",
      token: "email-link-secret",
    },
    timestamp: "2026-01-15T11:00:00.000Z",
  });

  assert.equal(ledger.entries[0].metadata.apiKey, undefined);
  assert.equal(ledger.entries[0].metadata.QUILL_AI_KEY, undefined);
  assert.equal(ledger.entries[3].metadata.token, undefined);
  assert.equal(sanitizeProvenanceMetadata({ password: "x", playbookVersion: 2 }).password, undefined);

  const view = matterProvenanceView(ledger, "matter-1");
  assert.equal(view.label, "Provenance · 3 governed actions");
  assert.equal(view.governedActionCount, 3);
  assert.equal(view.playbookVersion, 3);
  assert.equal(view.model, "deterministic");
  assert.equal(view.aiEnabled, false);
  assert.equal(view.entries.length, 3);
  assert.equal(view.entries[1].humanDecision, "tracked");
  assert.equal(view.entries[2].emailLinkAt, "2026-01-15T11:00:00.000Z");
  assert.equal(governedActionCount(ledger, "matter-1"), 3);
  assert.equal(provenanceLabel(1), "Provenance · 1 governed action");
  assert.equal(verifyProvenanceChain(ledger).valid, true);

  const tampered = structuredClone(ledger);
  tampered.entries[0].metadata.playbookVersion = 99;
  assert.equal(verifyProvenanceChain(tampered).valid, false);

  const json = exportProvenanceJson(ledger, { docId: "matter-1", exportedAt: "2026-01-15T12:00:00.000Z" });
  assert.equal(json.format, "quill-provenance-audit");
  assert.equal(json.governedActionCount, 3);
  assert.equal(json.entries[0].verifiedSpans[0].quote, "fifteen (15) days");
  assert.doesNotMatch(JSON.stringify(json), /should-not-be-stored|email-link-secret|market standard/i);

  const pdf = exportProvenancePdf(ledger, { docId: "matter-1", exportedAt: "2026-01-15T12:00:00.000Z" });
  const pdfText = pdf.toString("utf8");
  assert.equal(pdf.subarray(0, 5).toString(), "%PDF-");
  assert.match(pdfText, /Provenance/);
  assert.match(pdfText, /fifteen \\\(15\\\) days/);
  assert.match(pdfText, /email-link timestamp/);
  assert.doesNotMatch(pdfText, /should-not-be-stored|email-link-secret/);
});
