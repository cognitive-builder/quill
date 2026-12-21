import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  applyApprovalDecision,
  assignedElapsed,
  buildApproverBoard,
  buildApproverHolders,
  decisionRecordLabel,
  dependencyLabel,
  evaluateApprovals,
  mintEmailApprovalToken,
  nudgeApprovalStep,
  recordedEmailLinkDecisions,
  scopedDeviationCards,
  verifyEmailApprovalToken,
  waitingLabel,
} from "../src/domain/approvals.js";
import { boardChipLabel } from "../src/domain/approval-board.js";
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
  assert.ok(board.flatMap((col) => col.items).every((item) => item.logicCondition && item.elapsedLabel));
});

test("bottleneck board reports holders, scoped cards, dependency pills and wait from recorded facts", () => {
  const playbook = starterMsa();
  const now = Date.parse("2026-12-21T16:00:00.000Z");
  const requestedAt = "2026-12-18T16:00:00.000Z";
  const doc = {
    id: "rev-hold",
    title: "Held MSA",
    revision: 1,
    clauses: [
      { id: "p1", kind: "p", text: "1. Deliverables remain with Provider." },
      { id: "p6", kind: "p", text: "6. Aggregate liability shall not exceed three (3) months of fees." },
    ],
    changes: [
      {
        id: "c-liability",
        ruleId: "liability",
        clauseId: "p6",
        title: "Limitation of Liability",
        status: "proposed",
        position: "Walk-away",
        rung: "walk_away",
        escalated: true,
      },
      {
        id: "c-ownership",
        ruleId: "ownership",
        clauseId: "p1",
        title: "Deliverables IP",
        status: "proposed",
        position: "Fallback",
        rung: "fallback_1",
      },
    ],
    dealVariables: { contractValueUsd: 2_400_000 },
    lifecycle: { state: "approval", ballInCourt: "internal" },
  };
  let steps = evaluateApprovals(doc, { playbook, dealVariables: doc.dealVariables, now: requestedAt });
  const gc = steps.find((step) => step.approverRole === "general_counsel");
  const lm = steps.find((step) => step.approverRole === "legal_manager");
  assert.equal(gc.status, "waiting_dependency");
  assert.equal(dependencyLabel(gc, steps), "After counsel approves");
  assert.equal(dependencyLabel(lm, steps), "Yours to approve");
  assert.equal(waitingLabel(requestedAt, now), "Waiting 3 d");
  assert.deepEqual(
    scopedDeviationCards("Auto-route triggered: Walk-away selected on Indemnity (¶ 22) · Auto-route triggered: Escalated deviation on Indemnity (¶ 22)"),
    ["Walk-away selected on Indemnity (¶ 22)", "Escalated deviation on Indemnity (¶ 22)"],
  );

  const columns = buildApproverBoard([{ ...doc, approvals: steps, lifecycle: doc.lifecycle }], now);
  const items = columns.flatMap((col) => col.items);
  assert.ok(items.every((item) => item.waitingLabel && item.dependencyLabel && item.scopedDeviations.length));
  assert.ok(items.every((item) => item.lifecycleLabel === "Approval" && item.currentlyWith === "Internal"));
  assert.ok(items.some((item) => item.holding && item.dependencyLabel === "Yours to approve"));
  assert.ok(items.some((item) => !item.holding && item.dependencyLabel === "After counsel approves"));
  const alexStep = items.find((item) => item.holding && item.assignee === "Alex Morgan");
  const otherStep = items.find((item) => item.holding && item.assignee && item.assignee !== "Alex Morgan");
  assert.ok(alexStep, "fixture needs a pending Legal Manager step for Alex Morgan");
  assert.equal(boardChipLabel(alexStep, { name: "Alex Morgan" }), "Yours to approve");
  assert.ok(otherStep, "fixture needs a pending step held by someone other than Alex");
  assert.equal(boardChipLabel(otherStep, { name: "Alex Morgan" }), `Waiting on ${otherStep.assignee}`);
  assert.equal(boardChipLabel(otherStep, { name: otherStep.assignee }), "Yours to approve");
  assert.equal(
    boardChipLabel(otherStep, { username: "alex", name: otherStep.assignee }),
    `Waiting on ${otherStep.assignee}`,
  );
  assert.equal(
    boardChipLabel({ ...otherStep, assigneeUsername: "alex" }, { username: "alex", name: "Someone Else" }),
    "Yours to approve",
  );
  const waiting = items.find((item) => !item.holding);
  assert.equal(boardChipLabel(waiting, { name: "Alex Morgan" }), "After counsel approves");
  const holders = buildApproverHolders(columns);
  assert.ok(holders.some((holder) => holder.matterCount >= 1 && holder.matters[0].reviewId === "rev-hold"));
  assert.equal(holders.some((holder) => holder.approverRole === "general_counsel"), false);

  steps = applyApprovalDecision(steps, {
    stepId: lm.id, decision: "approved", actor: lm.assignee, now: "2026-12-21T14:59:00.000Z", channel: "web",
  });
  const gcOpen = steps.find((step) => step.approverRole === "general_counsel");
  steps = applyApprovalDecision(steps, {
    stepId: gcOpen.id, decision: "approved", actor: gcOpen.assignee, channel: "email_link",
    now: "2026-12-21T14:59:00.000Z",
  });
  const recorded = recordedEmailLinkDecisions([{ ...doc, approvals: steps }], now);
  assert.equal(recorded.length, 1);
  assert.match(recorded[0].recordLabel, /Approved Dec 21, 9:59 AM ET · from email link/);
  assert.equal(decisionRecordLabel(steps.find((step) => step.id === gcOpen.id)), recorded[0].recordLabel);
});

test("selecting a playbook rung recalculates clause-scoped approvals from recorded facts", () => {
  const playbook = starterMsa();
  const doc = {
    id: "rev-rungs",
    title: "Rung routing MSA",
    revision: 2,
    clauses: [
      { id: "p1", kind: "p", text: "1. Deliverables remain with Provider." },
      { id: "p6", kind: "p", text: "6. Aggregate liability shall not exceed three (3) months of fees." },
    ],
    changes: [
      {
        id: "c-ip",
        ruleId: "ownership",
        clauseId: "p1",
        title: "Ownership of Deliverables",
        status: "proposed",
        position: "Preferred",
        rung: "standard",
      },
    ],
    dealVariables: { contractValueUsd: 2_400_000 },
  };

  const standard = evaluateApprovals(doc, { playbook, dealVariables: doc.dealVariables });
  assert.equal(standard.some((step) => step.approverRole === "legal_manager"), false);
  assert.ok(standard.some((step) => step.approverRole === "finance_sox"));
  assert.ok(standard.every((step) => step.logicCondition.startsWith("Auto-route triggered:")));

  const fallback = evaluateApprovals({
    ...doc,
    changes: [{ ...doc.changes[0], position: "Fallback", rung: "fallback_1" }],
  }, { playbook, dealVariables: doc.dealVariables });
  const manager = fallback.find((step) => step.approverRole === "legal_manager");
  assert.ok(manager, "Fallback 1 on ownership routes to Legal Manager");
  assert.match(manager.logicCondition, /Fallback 1 selected on Deliverable ownership/);

  const second = evaluateApprovals({
    ...doc,
    changes: [{ ...doc.changes[0], position: "Fallback 2", rung: "fallback_2" }],
  }, { playbook, dealVariables: doc.dealVariables });
  const counsel = second.find((step) => step.approverRole === "general_counsel");
  assert.ok(counsel, "Fallback 2 on ownership routes to General Counsel");
  assert.match(counsel.logicCondition, /Fallback 2 selected on Deliverable ownership/);
  assert.equal(second.some((step) => step.approverRole === "legal_manager"), false);

  const elapsed = assignedElapsed("2026-12-21T03:00:00.000Z", Date.parse("2026-12-21T05:10:00.000Z"));
  assert.equal(elapsed, "Assigned 2h ago");
  assert.equal(assignedElapsed(null), "Assignment time not recorded");
});

test("Finance decisions bind value, scope and wording, not comments; retired requests never revive", () => {
  const doc = {
    id: "msa", revision: 1, dealVariables: { contractValueUsd: 1_500_000, termMonths: 24 },
    clauses: [{ id: "cap", kind: "p", text: "Liability is capped at the annual fees." }],
  };
  const [first] = evaluateApprovals(doc);
  const approved = applyApprovalDecision([first], {
    stepId: first.id, decision: "approved", actor: "Finance", note: "Annual cap accepted",
  });
  const commented = {
    ...doc, revision: 2, comments: [{ clauseId: "cap", text: "Thanks." }],
    dealVariables: { termMonths: 24, contractValueUsd: 1_500_000 },
  };
  assert.deepEqual(evaluateApprovals(commented, { existingSteps: approved }), approved);

  const changed = { ...doc, dealVariables: { ...doc.dealVariables, contractValueUsd: 3_000_000 } };
  const [revalued] = evaluateApprovals(changed, { existingSteps: approved });
  assert.equal(revalued.status, "pending", "a metadata change need not increment the review revision");
  assert.notEqual(revalued.id, first.id);
  const proposal = { clauseId: "cap", ruleId: "liability", status: "proposed", after: "Liability is unlimited." };
  const expanded = { ...changed, revision: 2, changes: [proposal] };
  const routed = evaluateApprovals(expanded, { existingSteps: approved });
  assert.deepEqual(routed[0].clauseIds, ["cap"]);
  assert.equal(routed[0].status, "pending");
  assert.equal(routed[0].decidedAt, null);
  assert.notEqual(routed[0].id, first.id);
  assert.equal(routed[1].id, first.id);
  assert.equal(routed[1].status, "superseded");
  assert.equal(routed[1].previousStatus, "approved");
  assert.equal(routed[1].decisionNote, "Annual cap accepted");
  assert.equal(routed[1].revision, 1);
  assert.throws(() => applyApprovalDecision(routed, { stepId: first.id, decision: "approved" }), /superseded/);

  const revision = applyApprovalDecision(routed, { stepId: routed[0].id, decision: "revision_requested" });
  const amended = { ...expanded, changes: [{ ...proposal, after: "Liability is capped at twice annual fees." }] };
  const rerouted = evaluateApprovals(amended, { existingSteps: revision });
  assert.equal(rerouted[0].status, "pending");
  assert.equal(rerouted[1].previousStatus, "revision_requested");
  assert.deepEqual(evaluateApprovals(amended, { existingSteps: rerouted }), rerouted);
  const removed = evaluateApprovals({ ...doc, dealVariables: { contractValueUsd: 100 } }, { existingSteps: rerouted });
  assert.ok(removed.every((step) => step.status === "superseded"));
  const restored = evaluateApprovals(doc, { existingSteps: removed });
  assert.equal(restored[0].status, "pending");
  assert.equal(restored.length, 4);
  assert.equal(new Set(restored.map((step) => step.id)).size, restored.length);
});

test("a clause approval follows its scoped terms, represented party and assignment", () => {
  const doc = {
    id: "license", settings: { party: "Client" },
    clauses: [{ id: "ip", text: "Provider owns the deliverables." }, { id: "notice", text: "By mail." }],
    changes: [{ clauseId: "ip", ruleId: "ownership", status: "tracked", position: "Fallback", after: "Client has a license." }],
  };
  const accounts = [{ username: "alex", name: "Alex Morgan" }, { username: "other", name: "Alex Morgan" }];
  const unassigned = evaluateApprovals(doc, { accounts });
  assert.equal(unassigned[0].assignee, null);
  assert.throws(() => applyApprovalDecision(unassigned, {
    stepId: unassigned[0].id, decision: "approved", actor: "alex",
  }), { status: 403 });
  doc.approverUsernames = { [unassigned[0].approverRole]: "alex" };
  const [step] = evaluateApprovals(doc, { accounts });
  assert.throws(() => applyApprovalDecision([step], {
    stepId: step.id, decision: "approved", actor: "other",
  }), { status: 403 });
  doc.approvals = applyApprovalDecision([step], {
    stepId: step.id, decision: "approved", actor: "alex",
  });
  doc.clauses[1].text = "Electronic notice permitted.";
  assert.deepEqual(evaluateApprovals(doc, { accounts }), doc.approvals);
  const reassigned = evaluateApprovals({ ...doc, approverUsernames: { [step.approverRole]: "other" } }, { accounts });
  assert.equal(reassigned[0].assignee, step.assignee);
  assert.notEqual(reassigned[0].id, step.id);
  assert.equal(reassigned[1].previousStatus, "approved");
  const switched = evaluateApprovals({ ...doc, settings: { party: "Provider" } }, { accounts });
  assert.equal(switched[0].status, "pending");
  doc.changes[0].after = "Client has a revocable license.";
  assert.equal(evaluateApprovals(doc, { accounts })[0].status, "pending");
});

test("reassigning Legal or adding an upstream dependency invalidates the GC decision", () => {
  const businessUnit = seedBusinessUnits()[0];
  const doc = {
    id: "purchase",
    clauses: [{ id: "cap", text: "Annual cap" }, { id: "ip", text: "Ownership" }],
    changes: [{ ruleId: "liability", clauseId: "cap", status: "tracked", after: "No cap", escalated: true }],
  };
  const [original] = evaluateApprovals(doc, { businessUnit });
  const approved = applyApprovalDecision([original], { stepId: original.id, decision: "approved" });
  doc.changes.push({ ruleId: "ownership", clauseId: "ip", status: "proposed", after: "License", position: "Fallback" });
  const steps = evaluateApprovals(doc, { businessUnit, existingSteps: approved });
  const [gc, legal] = steps;
  assert.notEqual(gc.id, original.id);
  assert.equal(gc.status, "waiting_dependency");
  assert.deepEqual(gc.dependsOnStepIds, [legal.id]);
  const unlocked = applyApprovalDecision(steps, { stepId: legal.id, decision: "approved" });
  const signed = applyApprovalDecision(unlocked, { stepId: gc.id, decision: "approved" });
  const next = evaluateApprovals(doc, {
    businessUnit: { ...businessUnit, legalLead: "New lead" }, existingSteps: signed,
  });
  assert.equal(next[1].assignee, "New lead");
  assert.equal(next[1].status, "pending");
  assert.notEqual(next[1].id, legal.id);
  assert.notEqual(next[0].id, gc.id);
  assert.equal(next[0].status, "waiting_dependency");
  assert.deepEqual(next[0].dependsOnStepIds, [next[1].id]);
  assert.equal(next.filter((s) => s.status === "superseded").length, 3);
});

test("approval SLAs run from the original request in business days, including after a policy update", () => {
  const doc = { id: "services", dealVariables: { contractValueUsd: 2_000_000 } };
  const friday = "2026-12-18T12:00:00.000Z";
  const businessUnit = seedBusinessUnits()[0];
  const [step] = evaluateApprovals(doc, { businessUnit, now: friday });
  assert.equal(step.slaDueAt, "2026-12-23T12:00:00.000Z");
  const old = { ...step, slaDueAt: "2026-12-21T12:00:00.000Z", emailTokenDigest: "outstanding", nudgeCount: 1 };
  const now = "2026-12-21T13:00:00.000Z";
  businessUnit.policyOverrides.turnaroundTargetBusinessDays = 2;
  const [corrected] = evaluateApprovals(doc, { existingSteps: [old], businessUnit, now });
  assert.equal(corrected.id, step.id);
  assert.equal(corrected.requestedAt, friday);
  assert.equal(corrected.slaDueAt, "2026-12-22T12:00:00.000Z");
  assert.equal(corrected.emailTokenDigest, "outstanding");
  const [fresh, retired] = evaluateApprovals(doc, {
    businessUnit, existingSteps: [corrected], dealVariables: { termMonths: 36 }, now,
  });
  assert.equal(fresh.requestedAt, now);
  assert.equal(fresh.nudgeCount, 0);
  assert.equal(fresh.emailTokenDigest, null);
  assert.equal(retired.emailTokenDigest, null);
});

test("legacy decisions and links without a terms fingerprint are retired, not silently trusted", () => {
  const doc = { id: "legacy", dealVariables: { contractValueUsd: 1_500_000 } };
  const [legacy] = evaluateApprovals(doc, { now: "2026-12-18T12:00:00.000Z" });
  delete legacy.scopeDigest;
  legacy.emailTokenDigest = "legacy-link";
  legacy.slaDueAt = "2026-12-21T12:00:00.000Z";
  const [fresh] = evaluateApprovals(doc, { existingSteps: [legacy] });
  assert.notEqual(fresh.id, legacy.id);
  assert.equal(fresh.requestedAt, legacy.requestedAt);
  assert.equal(fresh.slaDueAt, "2026-12-23T12:00:00.000Z");
  assert.equal(fresh.emailTokenDigest, null);
  const decided = { ...legacy, status: "approved", decidedBy: "Earlier approver" };
  const [replacement, history] = evaluateApprovals(doc, { existingSteps: [decided] });
  assert.equal(replacement.status, "pending");
  assert.equal(history.previousStatus, "approved");
  assert.equal(history.decidedBy, decided.decidedBy);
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
