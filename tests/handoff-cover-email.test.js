import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  buildPreflightProof,
  composeCoverEmail,
  matterBusinessRequester,
  prepareHandoff,
  redlineFileName,
} from "../src/domain/handoff.js";
import { fakeProvider } from "../src/domain/model.js";
import { createHandler } from "../src/server/server.js";

const NOW = new Date("2026-12-20T17:00:00.000Z");

function sampleReview(extra = {}) {
  return {
    id: "rev-email",
    title: "Northstar Labs MSA",
    revision: 3,
    settings: {
      party: "Client",
      clientName: "Northstar Labs, Inc.",
      providerName: "Meridian Studio LLC",
    },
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
        reason: "Finance privately needs a monthly cycle and a walk-away at 45 days.",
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
    ...extra,
  };
}

async function serve(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-cover-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handler = createHandler({
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
    ...extra,
  });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  return `http://127.0.0.1:${server.address().port}`;
}

test("buildPreflightProof reports tracked changes, stripped internal comments, cleaned metadata, and dated filename", () => {
  const doc = sampleReview();
  const proof = buildPreflightProof(doc, "redline", {
    recipient: "counterparty",
    includeComments: false,
    now: NOW,
  });
  assert.equal(proof.verified, true);
  assert.equal(proof.internalCommentsRemoved, true);
  assert.equal(proof.internalCommentsStrippedCount, 1);
  assert.equal(proof.trackedChangesCount, 1);
  assert.equal(proof.proposedChangesExcluded, 1);
  assert.equal(proof.metadataCleaned, true);
  assert.equal(proof.suggestedFileName, "Meridian_Studio_LLC_Northstar_Labs_MSA_Redline_20261220.docx");
  assert.equal(
    proof.proofLine,
    "1 tracked change · internal comments removed · Word author/revision metadata cleaned",
  );
  assert.equal(
    redlineFileName({ title: "Agreement" }, { now: NOW }),
    "Counterparty_Agreement_Redline_20261220.docx",
  );
  assert.equal(
    redlineFileName(
      {
        title: "Halvorsen Analytics · Candidate Analytics MSA",
        settings: { party: "Client", providerName: "Halvorsen Analytics, Inc." },
      },
      { now: NOW },
    ),
    "Halvorsen_Analytics_Inc_Candidate_Analytics_MSA_Redline_20261220.docx",
  );
});

test("prepareHandoff inspects the outbound package and proves internal comments are gone", async () => {
  const doc = sampleReview();
  const file = await prepareHandoff(doc, "redline", { recipient: "counterparty", now: NOW });
  assert.equal(file.preflight.verified, true);
  assert.equal(file.preflight.trackedChangesCount, 1);
  assert.equal(file.preflight.internalCommentsRemoved, true);
  assert.equal(file.preflight.metadataCleaned, true);
  assert.equal(file.threads.length, 0);
  assert.ok(!JSON.stringify(file.threads).includes("walk-away"));
  assert.match(file.preflight.suggestedFileName, /_Redline_20261220\.docx$/);
});

test("composeCoverEmail stays diplomatic, omits Cc without a requester fact, and rejects leaking AI output", async () => {
  const doc = sampleReview();
  const det = await composeCoverEmail(doc, {
    recipientName: "Jordan",
    senderName: "Alex Morgan",
    roundName: "Round 2",
    now: NOW,
  });
  assert.equal(det.verifiedSafe, true);
  assert.equal(det.usedAi, false);
  assert.equal(det.ccIncluded, false);
  assert.equal(det.cc, "");
  assert.equal(matterBusinessRequester(doc), null);
  assert.match(det.subject, /Northstar Labs MSA/);
  assert.match(det.body, /Payment terms/);
  assert.match(det.body, /Summary of proposed revisions/);
  assert.ok(!det.body.includes("walk-away"), "must never leak internal threshold");
  assert.ok(!det.body.includes("Finance privately"), "must never leak internal rationale");
  assert.ok(!/market standard|%\s+of\s+(papers|deals)/i.test(det.body));

  const blocked = await composeCoverEmail(doc, {
    recipientName: "Jordan",
    senderName: "Alex Morgan",
    aiComplete: async () =>
      "Hi Jordan, please note our secret walk-away threshold: we can secretly accept 6 months if CFO approves.",
  });
  assert.equal(blocked.verifiedSafe, true);
  assert.equal(blocked.usedAi, false);
  assert.ok(!blocked.body.includes("secretly accept"));

  const market = await composeCoverEmail(doc, {
    recipientName: "Jordan",
    aiComplete: async () => ({
      subject: "Markup",
      body: "Hi Jordan, market standard is that 80% of deals accept this cap. Please confirm the attached draft today.",
    }),
  });
  assert.equal(market.usedAi, false);
  assert.ok(!/80% of deals/.test(market.body));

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

test("composeCoverEmail auto-CCs the business requester only when that fact exists", async () => {
  const without = await composeCoverEmail(sampleReview(), { recipientName: "Jordan" });
  assert.equal(without.ccIncluded, false);

  const withFact = sampleReview({
    dealVariables: { businessRequester: { name: "Priya Nair", email: "priya.nair@meridian.example" } },
  });
  const drafted = await composeCoverEmail(withFact, { recipientName: "Jordan" });
  assert.equal(drafted.ccIncluded, true);
  assert.equal(drafted.cc, "Priya Nair <priya.nair@meridian.example>");
  assert.ok(!drafted.body.includes("Priya"), "Cc belongs on the envelope, not as invented body rationale");
});

test("HTTP POST /api/cover-email composes a usable draft when AI is off", async (t) => {
  const origin = await serve(t);
  const res = await fetch(`${origin}/api/cover-email?id=sample`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipientName: "Taylor", roundName: "Round 1", tone: "collaborative" }),
  });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.verifiedSafe, true);
  assert.equal(body.usedAi, false);
  assert.equal(body.ccIncluded, false);
  assert.ok(body.preflight.internalCommentsRemoved);
  assert.match(body.preflight.proofLine, /tracked change/);
  assert.match(body.preflight.suggestedFileName, /_Redline_\d{8}\.docx$/);
  assert.match(body.body, /Hi Taylor/);
  assert.ok(!/walk-away|market standard/i.test(body.body));
});

test("HTTP POST /api/cover-email can polish with AI and still falls back when the model leaks", async (t) => {
  const origin = await serve(t, { ai: { provider: fakeProvider() } });
  await fetch(`${origin}/api/ai`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  const polished = await fetch(`${origin}/api/cover-email?id=sample`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipientName: "Taylor" }),
  });
  assert.equal(polished.status, 200);
  const safe = await polished.json();
  assert.equal(safe.verifiedSafe, true);
  assert.equal(safe.usedAi, true);
  assert.match(safe.body, /Hi Taylor/);

  const leakOrigin = await serve(t, { ai: { provider: fakeProvider({ mode: "invalid" }) } });
  await fetch(`${leakOrigin}/api/ai`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled: true }),
  });
  const leaked = await fetch(`${leakOrigin}/api/cover-email?id=sample`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ recipientName: "Taylor" }),
  });
  const fallback = await leaked.json();
  assert.equal(fallback.usedAi, false);
  assert.ok(!/walk-away|80% of deals/i.test(fallback.body));
  assert.match(fallback.body, /Hi Taylor/);
});
