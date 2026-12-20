import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  canTransition,
  checkActivationGate,
  normalizeLifecycle,
  transitionLifecycle,
} from "../src/domain/lifecycle.js";
import { createHandler } from "../src/server/server.js";

function cleanDoc(extra = {}) {
  return {
    id: "lc-1",
    title: "Halvorsen Analytics MSA",
    businessUnitId: "bu-assessment-platforms",
    vendorId: "vnd-halvorsen-analytics",
    clauses: [
      { id: "p1", kind: "p", text: 'Agreement between Meridian Global, Inc. ("Client") and Halvorsen Analytics, Inc. ("Provider").' },
      { id: "p2", kind: "p", text: "1. Term. Twelve months from July 1, 2026." },
    ],
    changes: [],
    comments: [],
    ...extra,
  };
}

test("Contract FSM enforces valid transitions, reversible actions, and ballInCourt", () => {
  assert.equal(canTransition("draft", "internal_review"), true);
  assert.equal(canTransition("draft", "active"), false);

  let doc = cleanDoc();
  doc.lifecycle = normalizeLifecycle(doc);
  assert.equal(doc.lifecycle.state, "draft");
  assert.equal(doc.lifecycle.ballInCourt, "internal");

  doc.lifecycle = transitionLifecycle(doc, { to: "internal_review", actor: "Alex" });
  assert.equal(doc.lifecycle.state, "internal_review");

  doc.lifecycle = transitionLifecycle(doc, { to: "approval", actor: "Alex" });
  assert.equal(doc.lifecycle.state, "approval");
  assert.equal(doc.lifecycle.ballInCourt, "approvers");

  // Reversible action: cancel_approval moves approval -> internal_review cleanly
  doc.lifecycle = transitionLifecycle(doc, {
    reversibleAction: "cancel_approval",
    actor: "Alex",
    reason: "Counterparty sent revised liability cap",
  });
  assert.equal(doc.lifecycle.state, "internal_review");
  assert.equal(doc.lifecycle.history.at(-1).reversibleAction, "cancel_approval");

  // Back to approval -> cannot move to signature while approvals remain open
  doc.lifecycle = transitionLifecycle(doc, { to: "approval", actor: "Alex" });
  assert.throws(
    () =>
      transitionLifecycle(doc, {
        to: "signature",
        approvals: [{ id: "a1", status: "pending" }],
      }),
    /required approval/,
  );

  // Move to signature -> revoke_signature -> back to internal_review -> redraft -> draft
  doc.lifecycle = transitionLifecycle(doc, { to: "signature", approvals: [{ id: "a1", status: "approved" }] });
  assert.equal(doc.lifecycle.ballInCourt, "signatories");
  doc.lifecycle = transitionLifecycle(doc, { reversibleAction: "revoke_signature", actor: "Alex" });
  assert.equal(doc.lifecycle.state, "internal_review");
  doc.lifecycle = transitionLifecycle(doc, { reversibleAction: "redraft", actor: "Alex" });
  assert.equal(doc.lifecycle.state, "draft");
});

test("Activate Contract gate blocks on hygiene placeholders unless owner provides explicit override reason", () => {
  const dirty = cleanDoc({
    clauses: [
      { id: "p1", kind: "p", text: "Term is [Agreement Term] and audit date is TBD." },
    ],
  });
  dirty.lifecycle = { ...normalizeLifecycle(dirty), state: "signature" };
  const gate = checkActivationGate(dirty, { verifiedMetadata: true });
  assert.equal(gate.canActivate, false);
  assert.ok(gate.blockers.some((b) => /hygiene/i.test(b)));

  assert.throws(() => transitionLifecycle(dirty, { to: "active", role: "reviewer" }), /Activate Contract blocked/);
  assert.throws(
    () => transitionLifecycle(dirty, { to: "active", role: "owner", overrideGate: true, reason: "" }),
    /audit reason/,
  );

  const overridden = transitionLifecycle(dirty, {
    to: "active",
    role: "owner",
    overrideGate: true,
    reason: "Signed PDF executed off-system; placeholders resolved in wet-ink annex.",
  });
  assert.equal(overridden.state, "active");
  assert.equal(overridden.history.at(-1).gateOverridden, true);
});

test("HTTP /api/lifecycle persists metadata and transitions and starts durable approval workflow", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-lifecycle-"));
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

  let r = await post("lifecycle?id=sample", {
    businessUnitId: "bu-assessment-platforms",
    vendorId: "vnd-halvorsen-analytics",
    dealVariables: { contractValueUsd: 2_400_000 },
    to: "internal_review",
  });
  assert.equal(r.status, 200);
  assert.equal(r.data.lifecycle.state, "internal_review");

  r = await post("lifecycle?id=sample", { to: "approval" });
  assert.equal(r.status, 200);
  assert.equal(r.data.lifecycle.state, "approval");

  const rt = await (await fetch(base + "workflows/runtime")).json();
  assert.ok(rt.workflows.some((w) => w.workflowId === "approval-sample" && w.status === "running"));
});
