import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { buildPreflightProof, composeCoverEmail } from "../src/domain/handoff.js";
import { createHandler } from "../src/server/server.js";

function sampleReview() {
  return {
    id: "rev-email",
    title: "Northstar Labs MSA",
    revision: 3,
    clauses: [
      { id: "p1", kind: "p", text: "1. Payment is due within 15 days." },
      { id: "p2", kind: "p", text: "2. Aggregate liability shall not exceed 3 months of fees." },
    ],
    changes: [
      {
        id: "c1",
        clauseId: "p1",
        title: "Payment terms",
        status: "tracked",
        before: "1. Payment is due within 15 days.",
        after: "1. Payment is due within 30 days.",
        author: "Alex",
      },
      {
        id: "c2",
        clauseId: "p2",
        title: "Limitation of Liability",
        status: "proposed",
        before: "2. Aggregate liability shall not exceed 3 months of fees.",
        after: "2. Aggregate liability shall not exceed 12 months of fees.",
        author: "Alex",
      },
    ],
    comments: [
      {
        id: "cm1",
        clauseId: "p2",
        audience: "internal",
        author: "GC",
        text: "Secret walk-away threshold: we can secretly accept 6 months if CFO approves.",
        resolved: false,
        replies: [],
      },
      {
        id: "cm2",
        clauseId: "p1",
        audience: "external",
        author: "Alex",
        text: "Aligned payment window with standard monthly billing.",
        resolved: false,
        replies: [],
      },
    ],
    rounds: [{ id: "r1", name: "Round 1" }],
  };
}

test("buildPreflightProof reports stripped internal comments, clean metadata, and standardized filename", () => {
  const doc = sampleReview();
  const proof = buildPreflightProof(doc, "redline", { recipient: "counterparty", includeComments: false });
  assert.equal(proof.verified, true);
  assert.equal(proof.internalCommentsRemoved, true);
  assert.equal(proof.internalCommentsStrippedCount, 1);
  assert.equal(proof.trackedChangesCount, 1);
  assert.equal(proof.proposedChangesExcluded, 1);
  assert.equal(proof.metadataCleaned, true);
  assert.equal(proof.suggestedFileName, "Northstar_Labs_MSA_Redline_R2_v3.docx");
});

test("composeCoverEmail groups tracked changes safely and rejects AI output that leaks internal notes", async () => {
  const doc = sampleReview();
  const det = await composeCoverEmail(doc, {
    recipientName: "Jordan",
    senderName: "Alex Morgan",
    roundName: "Round 2",
  });
  assert.equal(det.verifiedSafe, true);
  assert.equal(det.usedAi, false);
  assert.match(det.subject, /Northstar Labs MSA/);
  assert.match(det.body, /Payment terms/);
  assert.ok(!det.body.includes("walk-away"), "must never leak internal threshold");

  // Simulate an unsafe AI draft that leaks an internal comment -> MUST automatically fall back!
  const blocked = await composeCoverEmail(doc, {
    recipientName: "Jordan",
    senderName: "Alex Morgan",
    aiComplete: async () =>
      "Hi Jordan, please note our secret walk-away threshold: we can secretly accept 6 months if CFO approves.",
  });
  assert.equal(blocked.verifiedSafe, true);
  assert.equal(blocked.usedAi, false);
  assert.ok(!blocked.body.includes("secretly accept"));

  // Safe AI polish is accepted
  const safeAi = await composeCoverEmail(doc, {
    recipientName: "Jordan",
    senderName: "Alex Morgan",
    aiComplete: async () =>
      "Hi Jordan,\n\nAttached is our tracked markup for Northstar Labs MSA updating payment terms to align with monthly invoicing. Happy to walk through it on a quick call.\n\nBest,\nAlex Morgan",
  });
  assert.equal(safeAi.verifiedSafe, true);
  assert.equal(safeAi.usedAi, true);
  assert.match(safeAi.body, /monthly invoicing/);
});

test("HTTP POST /api/cover-email composes verified counterparty cover email", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-cover-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handler = createHandler({
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
  });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const res = await fetch(`http://127.0.0.1:${server.address().port}/api/cover-email?id=sample`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipientName: "Taylor", roundName: "Round 1", tone: "collaborative" }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.verifiedSafe, true);
  assert.ok(body.preflight.internalCommentsRemoved);
  assert.match(body.body, /Hi Taylor/);
});
