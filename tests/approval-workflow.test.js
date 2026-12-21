import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/server/server.js";
import { createWorkflowRuntime } from "../src/server/workflow-runtime.js";

async function openMatter(t, vendorId = "vnd-vanguard-learning", contractValueUsd = 1_500_000) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-approval-cycle-"));
  const events = [];
  const handler = createHandler({
    folder, env: {},
    webhookDeliver: async ({ body }) => {
      events.push(JSON.parse(body).data);
      return { ok: true, status: 200 };
    },
  });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  let id = "sample";
  async function request(route, body, status = 200) {
    const url = `http://127.0.0.1:${server.address().port}/api/${route}?id=${id}`;
    const res = await fetch(url, body && {
      method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, `${route}: ${result.error || res.status}`);
    return result;
  }
  await request("v1/webhooks", {
    type: "create", url: "https://hooks.example.com/review", events: ["approval.decided"],
  });
  const doc = await request("action", {
    author: "Counsel",
    action: { type: "import", doc: {
      title: "Publishing services",
      clauses: [{ id: "cap", kind: "p", text: "Liability is capped at annual fees." }],
    } },
  });
  id = doc.id;
  await request("lifecycle", {
    to: "internal_review", businessUnitId: "bu-assessment-platforms", vendorId,
    dealVariables: { contractValueUsd },
  });
  await request("lifecycle", { to: "approval" });
  const decide = (stepId, decision = "approved", status) =>
    request("approvals", { type: "decide", stepId, decision, note: "Checked the cap" }, status);
  const mint = async (stepId) => (await request("approvals", { type: "mintEmailToken", stepId })).emailLink.token;
  return { request, decide, mint, events, folder, port: server.address().port };
}

test("HTTP signature and activation recheck current terms, including metadata in the transition itself", async (t) => {
  const { request, decide, mint } = await openMatter(t);
  await request("lifecycle", { to: "ready_for_signature" }, 409); // never explicitly evaluated
  const { approvals: [finance] } = await request("approvals", { type: "evaluate" });
  const token = await mint(finance.id);
  await request("action", {
    author: "Counsel", action: { type: "comment", expectedRevision: 1, clauseId: "cap", text: "Reviewed." },
  });
  const first = await decide(finance.id);
  assert.equal(first.workflow.result.outcome, "all_approved");
  await request("approvals/email", { token, decision: "revision_requested" }, 409);
  const dealVariables = { contractValueUsd: 3_000_000 };
  await request("lifecycle", { to: "ready_for_signature", dealVariables }, 409);
  assert.equal((await request("lifecycle")).dealVariables.contractValueUsd, 1_500_000);
  const changed = await request("lifecycle", { dealVariables });
  assert.equal(changed.gate.approvalsComplete, false);
  await request("lifecycle", { to: "ready_for_signature" }, 409);
  const second = await request("approvals", { type: "evaluate" });
  assert.equal(second.approvals[1].previousStatus, "approved");
  assert.notEqual(second.approvals[0].id, finance.id);
  assert.notEqual(second.workflow.workflowId, first.workflow.workflowId);
  assert.equal(second.workflow.status, "running");
  assert.equal(second.workflow.result, null);
  assert.equal(second.workflow.timers[0].fireAt, second.approvals[0].slaDueAt);
  await decide(second.approvals[0].id);
  await request("lifecycle", { to: "ready_for_signature" });
  await request("lifecycle", { to: "out_for_signature" });
  await request("lifecycle", { to: "signed" });
  const blocked = await request("lifecycle", { to: "active", confirmActivate: true, dealVariables: { termMonths: 36 } }, 409);
  assert.match(blocked.error, /approval step/);
  await request("lifecycle", {
    to: "active", confirmActivate: true, dealVariables: { termMonths: 36 }, overrideGate: true, reason: "Signed PDF on file",
  }, 409);
  await request("lifecycle", { to: "active" }, 409);
  assert.equal((await request("lifecycle", { to: "active", confirmActivate: true })).lifecycle.state, "active");
});

test("manual transitions remain available when no approval is required", async (t) => {
  const { request } = await openMatter(t, "vnd-vanguard-learning", 25_000);
  assert.deepEqual((await request("approvals")).approvals, []);
  await request("lifecycle", { to: "ready_for_signature" });
  await request("lifecycle", { to: "out_for_signature" });
  await request("lifecycle", { to: "signed" });
  await request("lifecycle", { to: "active", confirmActivate: true, dealVariables: { contractValueUsd: 2_000_000 } }, 409);
  await request("lifecycle", { to: "active", confirmActivate: true });
});

test("withdrawing proposed wording cannot revive an earlier request or email link", async (t) => {
  const { request, mint } = await openMatter(t);
  const { approvals: [step] } = await request("approvals", { type: "evaluate" });
  const token = await mint(step.id);
  const edited = await request("action", {
    author: "Counsel",
    action: { type: "propose", expectedRevision: 1, clauseId: "cap", after: "Liability is unlimited." },
  });
  await request("action", {
    author: "Counsel",
    action: { type: "decide", expectedRevision: 2, ids: [edited.changes[0].id], status: "dismissed" },
  });
  await request("approvals/email", { token, decision: "approved" }, 409);
  const current = await request("approvals");
  assert.notEqual(current.approvals[0].id, step.id);
  assert.equal(current.workflow.status, "running");
  const board = await request("approvals/board");
  assert.equal(board.columns[0].items[0].stepId, current.approvals[0].id);
});

test("HTTP stale web decisions, reminders and links fail after a redline or reassignment without evaluation", async (t) => {
  const { request, mint, decide, events } = await openMatter(t, "vnd-northstar-cloud");
  const initial = await request("approvals", { type: "evaluate" });
  const finance = initial.approvals.find((s) => s.approverRole === "finance_sox");
  const token = await mint(finance.id);
  await request("action", {
    author: "Counsel",
    action: { type: "propose", expectedRevision: 1, clauseId: "cap", after: "Liability is unlimited." },
  });
  await request("approvals/email", { token, decision: "approved" }, 409);
  await decide(finance.id, "approved", 409);
  for (const type of ["mintEmailToken", "nudge"]) await request("approvals", { type, stepId: finance.id }, 409);

  const current = await request("approvals", { type: "evaluate" });
  const manager = current.approvals.find((s) => s.approverRole === "vendor_mgmt");
  const managerToken = await mint(manager.id);
  const { businessUnit } = await request("lifecycle");
  await request("business-units", { ...businessUnit, vendorManager: "Replacement Manager" });
  await request("approvals/email", { token: managerToken, decision: "approved" }, 409);
  await decide(manager.id, "approved", 409);
  assert.equal(events.length, 0);
  const routed = await request("approvals", { type: "evaluate" });
  assert.ok(routed.approvals.some((s) => s.assignee === "Replacement Manager" && s.status === "pending"));
  assert.equal(routed.approvals.find((s) => s.id === manager.id).status, "superseded");
});

for (const channel of ["web", "email_link"]) {
  test(`HTTP ${channel} final revision remains open through replay, cancellation and fresh approval`, async (t) => {
    const { request, decide, mint, events, folder } = await openMatter(t);
    const { approvals: [step] } = await request("approvals", { type: "evaluate" });
    const decision = "revision_requested";
    const result = channel === "web" ? await decide(step.id, decision) :
      await request("approvals/email", { token: await mint(step.id), decision, note: "Revise the cap" });
    assert.equal(result.remainingOpen, 1);
    assert.equal(events.length, 1);
    assert.equal(events[0].decision, decision);
    assert.equal(events[0].channel, channel);
    assert.equal(events[0].remainingOpen, 1);
    const { workflow } = await request("approvals");
    assert.equal(workflow.status, "running");
    assert.equal(workflow.state.remainingOpen, 1);
    assert.equal(workflow.result, null);
    const replay = createWorkflowRuntime({ kind: "local", folder });
    assert.deepEqual(replay.getWorkflow(workflow.workflowId), workflow);
    await request("lifecycle", { to: "ready_for_signature" }, 409);
    await request("lifecycle", { reversibleAction: "cancel_approval" });
    await request("lifecycle", { to: "approval", dealVariables: { liabilityCapMonths: 18 } });
    const fresh = await request("approvals", { type: "evaluate" });
    assert.equal(fresh.workflow.status, "running");
    assert.notEqual(fresh.workflow.workflowId, workflow.workflowId);
    assert.equal(fresh.approvals[0].status, "pending");
    assert.equal(fresh.approvals[1].previousStatus, decision);
    assert.equal(fresh.approvals[1].decisionChannel, channel);
    const approved = await decide(fresh.approvals[0].id);
    assert.equal(approved.workflow.result.outcome, "all_approved");
    assert.equal(events.at(-1).remainingOpen, 0);
    assert.ok((await request("v1/provenance")).verification.valid);
    await request("lifecycle", { to: "ready_for_signature" });
  });
}

test("signed email-link preview and decision record a timestamp without sending mail", async (t) => {
  const { request, mint, port } = await openMatter(t);
  const { approvals: [step] } = await request("approvals", { type: "evaluate" });
  const token = await mint(step.id);
  const previewRes = await fetch(`http://127.0.0.1:${port}/api/approvals/email?token=${encodeURIComponent(token)}`);
  const preview = await previewRes.json();
  assert.equal(previewRes.status, 200, preview.error);
  assert.equal(preview.stepId, step.id);
  assert.equal(preview.dependencyLabel, "Yours to approve");
  assert.ok(preview.waitingLabel);
  const decided = await request("approvals/email", { token, decision: "approved" });
  assert.equal(decided.approvals.find((item) => item.id === step.id).decisionChannel, "email_link");
  assert.ok(decided.approvals.find((item) => item.id === step.id).decidedAt);
  const board = await request("approvals/board");
  assert.ok(Array.isArray(board.holders));
  assert.ok(board.emailLinkDecisions.some((row) => row.stepId === step.id && /from email link/.test(row.recordLabel)));
  const replay = await fetch(`http://127.0.0.1:${port}/api/approvals/email?token=${encodeURIComponent(token)}`);
  assert.equal(replay.status, 409);
});

test("a later approval cannot clear another reviewer's revision; resolving it retains the earlier decision", async (t) => {
  const { request, decide } = await openMatter(t, "vnd-northstar-cloud");
  const { approvals: [first, ...others] } = await request("approvals", { type: "evaluate" });
  assert.ok(others.length);
  await decide(first.id, "revision_requested");
  for (const step of others) await decide(step.id);
  assert.equal((await request("approvals")).workflow.state.remainingOpen, 1);
  await request("lifecycle", { to: "ready_for_signature" }, 409);
  // An approve click from an older tab must not clear an intervening refusal.
  await decide(first.id, "approved", 409);
  const resolution = { type: "decide", stepId: first.id, decision: "approved", resolveRevision: true };
  await request("approvals", { ...resolution, note: " " }, 409);
  const resolved = await request("approvals", { ...resolution, note: "Verified the cap with counsel." });
  assert.equal(resolved.workflow.result.outcome, "all_approved");
  assert.equal(resolved.approvals.find((s) => s.id === first.id).previousStatus, "revision_requested");
  await decide(first.id, "approved", 409);
});
