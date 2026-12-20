import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  applyApprovalDecision,
  buildApproverBoard,
  evaluateApprovals,
  mintEmailApprovalToken,
  nudgeApprovalStep,
  verifyEmailApprovalToken,
} from "../src/domain/approvals.js";
import { starterMsa } from "../src/domain/playbook.js";
import { seedBusinessUnits, seedVendors } from "../src/domain/vendors.js";
import { createHandler } from "../src/server/server.js";

test("evaluateApprovals routes Finance/SOX, Privacy/DPO, InfoSec, and GC with dependency ordering and logic conditions", () => {
  const bu = seedBusinessUnits()[0]; // Assessment Platforms
  const vendor = seedVendors()[0]; // Halvorsen Analytics (high criticality, approved_with_conditions, dpaRequired, risk 78)
  const doc = {
    id: "rev-halvorsen",
    title: "Halvorsen Analytics MSA",
    revision: 4,
    clauses: [
      { id: "p1", kind: "p", text: "1. Annual fee is USD 2,400,000." },
      { id: "p6", kind: "p", text: "6. Aggregate liability shall not exceed three (3) months of fees." },
    ],
    changes: [
      {
        id: "c1",
        ruleId: "liability",
        clauseId: "p6",
        title: "Limitation of Liability",
        status: "proposed",
        position: "Fallback",
        escalated: true,
      },
      {
        id: "c2",
        ruleId: "ownership",
        clauseId: "p1",
        title: "Deliverables IP",
        status: "proposed",
        position: "Fallback",
        escalated: false,
      },
    ],
    dealVariables: { contractValueUsd: 2_400_000 },
  };

  let steps = evaluateApprovals(doc, {
    playbook: starterMsa(),
    businessUnit: bu,
    vendor,
    dealVariables: doc.dealVariables,
  });

  const roles = steps.map((s) => s.approverRole);
  assert.ok(roles.includes("finance_sox"), "expected SOX Finance approval for >= $1M");
  assert.ok(roles.includes("privacy_dpo"), "expected Privacy/DPO for regulated data");
  assert.ok(roles.includes("infosec_lead"), "expected InfoSec for high-criticality vendor approved_with_conditions");
  assert.ok(roles.includes("general_counsel"), "expected GC for escalated clause");
  assert.ok(roles.includes("legal_manager"), "expected Legal Manager for Fallback 1 ownership");

  // GC depends on Legal Manager -> starts waiting_dependency until Legal Manager approves!
  const gc = steps.find((s) => s.approverRole === "general_counsel");
  const lm = steps.find((s) => s.approverRole === "legal_manager");
  assert.equal(gc.status, "waiting_dependency");
  assert.ok(gc.logicCondition.includes("Auto-route triggered:"));

  assert.throws(
    () => applyApprovalDecision(steps, { stepId: gc.id, decision: "approved", actor: "GC" }),
    /upstream dependency/,
  );

  steps = applyApprovalDecision(steps, { stepId: lm.id, decision: "approved", actor: "Alex Morgan" });
  const gcAfter = steps.find((s) => s.approverRole === "general_counsel");
  assert.equal(gcAfter.status, "pending", "GC step must auto-promote once Legal Manager approves");

  // Nudge & bottleneck board
  steps = nudgeApprovalStep(steps, gcAfter.id);
  assert.equal(steps.find((s) => s.id === gcAfter.id).nudgeCount, 1);

  const board = buildApproverBoard([{ ...doc, approvals: steps }]);
  assert.ok(board.some((col) => col.approverRole === "finance_sox" && col.pendingCount === 1));
});

test("single-use HMAC email approval tokens verify cleanly and block replay, tamper, and expiry", () => {
  const secret = "super-secret-workspace-key-32chars-min";
  const now = Date.now();
  const minted = mintEmailApprovalToken({
    reviewId: "rev-1",
    stepId: "apr-1",
    assignee: "Ruth Alvarez",
    secret,
    ttlMs: 60_000,
    now,
  });
  const claims = verifyEmailApprovalToken(minted.token, {
    secret,
    expectedDigest: minted.digest,
    used: false,
    now: now + 1000,
  });
  assert.equal(claims.reviewId, "rev-1");
  assert.equal(claims.stepId, "apr-1");

  // Replay blocked
  assert.throws(
    () => verifyEmailApprovalToken(minted.token, { secret, expectedDigest: minted.digest, used: true, now }),
    /already been used/,
  );
  // Tampered signature blocked
  assert.throws(
    () => verifyEmailApprovalToken(minted.token + "x", { secret, expectedDigest: minted.digest, used: false, now }),
    /Invalid approval signature/,
  );
  // Expired token blocked
  assert.throws(
    () => verifyEmailApprovalToken(minted.token, { secret, expectedDigest: minted.digest, used: false, now: now + 90_000 }),
    /expired/,
  );
});

test("HTTP zero-login /api/approvals/email completes approval once and rejects replay", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-approvals-"));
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
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const post = async (route, body) => {
    const res = await fetch(base + route, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };

  // Attach vendor + $2M value so approvals trigger deterministically
  await post("lifecycle?id=sample", {
    businessUnitId: "bu-assessment-platforms",
    vendorId: "vnd-halvorsen-analytics",
    dealVariables: { contractValueUsd: 2_000_000 },
  });
  const evalRes = await post("approvals?id=sample", { type: "evaluate" });
  assert.equal(evalRes.status, 200);
  const pendingStep = evalRes.data.approvals.find((s) => s.status === "pending");
  assert.ok(pendingStep);

  const mintRes = await post("approvals?id=sample", { type: "mintEmailToken", stepId: pendingStep.id });
  assert.equal(mintRes.status, 200);
  const token = mintRes.data.emailLink.token;

  // Zero-login approval via token
  const okRes = await post("approvals/email", { token, decision: "approved", note: "Approved via email" });
  assert.equal(okRes.status, 200);
  assert.equal(okRes.data.ok, true);

  // Replay MUST fail with 409
  const replayRes = await post("approvals/email", { token, decision: "approved" });
  assert.equal(replayRes.status, 409);

  // Approver board endpoint
  const boardRes = await (await fetch(base + "approvals/board")).json();
  assert.ok(Array.isArray(boardRes.columns));
  assert.equal(boardRes.runtime.kind, "local");
});
