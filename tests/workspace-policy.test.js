import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { analyze } from "../src/domain/review.js";
import { evaluateApprovals } from "../src/domain/approvals.js";
import { scoreDocumentRisk } from "../src/domain/risk.js";
import { createWorkflowSession, seedWorkflows } from "../src/domain/workflows.js";
import { seedBusinessUnits, seedVendors } from "../src/domain/vendors.js";
import {
  DEFAULT_WORKSPACE_POLICY,
  applyGoverningLawPolicy,
  policyStatements,
  validateWorkspacePolicy,
} from "../src/domain/workspace-policy.js";
import { createHandler } from "../src/server/server.js";
import { create } from "../src/server/state.js";

function uploaded(...lines) {
  return create("supplier", {
    title: "Supplier services agreement",
    clauses: lines.map((text, i) => ({ id: `p${i + 1}`, kind: "p", text })),
  });
}

async function api(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-policy-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handler = createHandler({
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
    workflowRuntime: "local",
  });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const call = async (route, body) => {
    const res = await fetch(base + route, body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    return { status: res.status, data: await res.json() };
  };
  return { call };
}

test("plain-English policy statements use saved workspace figures and do not invent market statistics", () => {
  const policy = validateWorkspacePolicy({
    turnaroundTargetBusinessDays: 5,
    earlyEscalationRiskScore: 80,
    earlyEscalationValueUsd: 2_000_000,
    paperDeflectionThresholdUsd: 40_000,
    autoAcceptFallback1GoverningLaw: true,
    privilegeHeadersOnInternalNotes: true,
  });
  const labels = policyStatements(policy).map((item) => item.label).join("\n");
  assert.match(labels, /5 business days/);
  assert.match(labels, /risk is 80 or higher/);
  assert.match(labels, /\$2,000,000/);
  assert.match(labels, /under \$40,000/);
  assert.match(labels, /Auto-accept vetted Fallback 1/);
  assert.match(labels, /privilege headers/);
  assert.doesNotMatch(labels, /market[- ]standard|ROI|dispute history/i);
});

test("a governing-law heading stored as a paragraph is not scored when the next sentence is the accepted clause", () => {
  const doc = uploaded(
    "1. Governing Law",
    "This Agreement shall be governed by the laws of the State of Delaware without regard to its conflict of laws principles.",
  );
  const settings = {
    jurisdiction: "New York",
    workspacePolicy: { ...DEFAULT_WORKSPACE_POLICY, autoAcceptFallback1GoverningLaw: true },
  };
  const rows = analyze(doc, settings).filter((row) => row.ruleId === "law" && row.clauseId);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].clauseId, "p2");
  assert.equal(rows[0].outcome, "Passed");
  assert.equal(rows[0].autoAccepted, true);
  assert.equal(
    analyze(doc, settings).some((row) => row.clauseId === "p1"),
    false,
  );

  const sampleLaw = analyze(
    {
      clauses: [
        { id: "h9", kind: "heading", text: "9. Governing Law" },
        {
          id: "p9",
          kind: "p",
          text: "This Agreement shall be governed by the laws of the State of New York without regard to its conflict of laws principles.",
        },
      ],
    },
    { jurisdiction: "New York", workspacePolicy: DEFAULT_WORKSPACE_POLICY },
  ).find((row) => row.ruleId === "law");
  assert.equal(sampleLaw.clauseId, "p9");
  assert.equal(sampleLaw.outcome, "Passed");
});

test("deterministic review auto-accepts vetted Fallback 1 governing law only when the toggle is on", () => {
  const doc = uploaded(
    "This Agreement shall be governed by the laws of the State of Delaware without regard to its conflict of laws principles.",
  );
  const off = analyze(doc, { jurisdiction: "New York", workspacePolicy: DEFAULT_WORKSPACE_POLICY });
  const lawOff = off.find((row) => row.ruleId === "law");
  assert.equal(lawOff.outcome, "Fallback acceptable");
  assert.equal(lawOff.acceptCandidate, true);

  const on = analyze(doc, {
    jurisdiction: "New York",
    workspacePolicy: { ...DEFAULT_WORKSPACE_POLICY, autoAcceptFallback1GoverningLaw: true },
  });
  const lawOn = on.find((row) => row.ruleId === "law");
  assert.equal(lawOn.outcome, "Passed");
  assert.equal(lawOn.acceptCandidate, false);
  assert.equal(lawOn.autoAccepted, true);
  assert.match(lawOn.reason, /Delaware/);
});

test("early-escalation and SOX routing follow saved thresholds", () => {
  const doc = {
    clauses: [
      { id: "p1", kind: "p", text: "Annual SaaS platform fees are $2,000,000 for analytics services." },
      { id: "p2", kind: "p", text: "Provider aggregate liability is limited to three (3) months of fees." },
      { id: "p3", kind: "p", text: "This Agreement is governed by the laws of Delaware." },
    ],
    findings: [
      { id: "f1", ruleId: "confidentiality", clauseId: "p2", outcome: "Flagged", priority: "High", title: "Confidentiality" },
    ],
    changes: [],
    comments: [],
    settings: { jurisdiction: "New York" },
  };
  const baseline = scoreDocumentRisk(doc, { policy: DEFAULT_WORKSPACE_POLICY });
  assert.equal(baseline.dealMetrics.contractValueUsd, 2_000_000);
  assert.ok(baseline.overallScore >= 75);
  assert.equal(baseline.clauseScores.some((item) => item.triage === "escalate"), false);
  assert.equal(baseline.escalateEarly, true);

  const raised = scoreDocumentRisk(doc, {
    policy: { ...DEFAULT_WORKSPACE_POLICY, earlyEscalationValueUsd: 5_000_000, earlyEscalationRiskScore: 99 },
  });
  assert.equal(raised.escalateEarly, false);

  const vendor = seedVendors()[0];
  const bu = { ...seedBusinessUnits()[0], policyOverrides: {} };
  const withSox = evaluateApprovals(doc, {
    businessUnit: bu,
    vendor,
    globalPolicy: { ...DEFAULT_WORKSPACE_POLICY, requireSoxForHighValue: true, earlyEscalationValueUsd: 1_000_000 },
  });
  assert.ok(withSox.some((step) => step.approverRole === "finance_sox"));

  const withoutSox = evaluateApprovals(doc, {
    businessUnit: bu,
    vendor,
    globalPolicy: { ...DEFAULT_WORKSPACE_POLICY, requireSoxForHighValue: false },
  });
  assert.equal(withoutSox.some((step) => step.approverRole === "finance_sox" && step.ruleIds?.includes("deal_value_threshold")), false);

  const withoutPrivacy = evaluateApprovals(doc, {
    businessUnit: bu,
    vendor,
    globalPolicy: { ...DEFAULT_WORKSPACE_POLICY, requireDpaForRegulatedData: false },
  });
  assert.equal(withoutPrivacy.some((step) => step.ruleIds?.includes("vendor_dpa") || (step.approverRole === "privacy_dpo" && /regulated data/.test(step.logicCondition || ""))), false);
});

test("paper deflection honors a saved workspace threshold when the business unit has no override", () => {
  const [, orderForm] = seedWorkflows();
  const session = createWorkflowSession(
    orderForm,
    {
      counterpartyName: "Vanguard Learning Media, Inc.",
      paperOrigin: "counterparty",
      effectiveDate: "2026-07-01",
      paymentDays: 30,
      lineItems: [{ description: "License", amount: 40_000 }],
    },
    { globalPolicy: { ...DEFAULT_WORKSPACE_POLICY, paperDeflectionThresholdUsd: 35_000 } },
  );
  assert.equal(session.deflection.action, "proceed_self_serve");

  const deflected = createWorkflowSession(
    orderForm,
    {
      counterpartyName: "Vanguard Learning Media, Inc.",
      paperOrigin: "counterparty",
      effectiveDate: "2026-07-01",
      paymentDays: 30,
      lineItems: [{ description: "License", amount: 40_000 }],
    },
    { globalPolicy: { ...DEFAULT_WORKSPACE_POLICY, paperDeflectionThresholdUsd: 50_000 } },
  );
  assert.equal(deflected.deflection.action, "offer_our_paper");
});

test("workspace policy API saves toggles and first-pass review honors them with AI unset", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  t.after(() => {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });

  const { call } = await api(t);
  const initial = await call("workspace-policy");
  assert.equal(initial.status, 200);
  assert.equal(initial.data.policy.turnaroundTargetBusinessDays, 3);
  assert.equal(initial.data.canEdit, true);

  const saved = await call("workspace-policy", {
    policy: {
      ...DEFAULT_WORKSPACE_POLICY,
      autoAcceptFallback1GoverningLaw: true,
      privilegeHeadersOnInternalNotes: true,
      turnaroundTargetBusinessDays: 4,
      requireSoxForHighValue: false,
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.policy.autoAcceptFallback1GoverningLaw, true);
  assert.equal(saved.data.policy.turnaroundTargetBusinessDays, 4);

  const imported = await call("action", {
    author: "Alex Morgan",
    action: {
      type: "import",
      doc: {
        title: "Delaware supplier MSA",
        clauses: [
          { id: "h1", kind: "p", text: "1. Governing Law" },
          {
            id: "p1",
            kind: "p",
            text: "This Agreement shall be governed by the laws of the State of Delaware without regard to its conflict of laws principles.",
          },
          { id: "h2", kind: "heading", text: "2. Limitation of Liability" },
          {
            id: "p2",
            kind: "p",
            text: "Each party’s aggregate liability shall not exceed the fees paid in the prior three months.",
          },
        ],
      },
    },
  });
  assert.equal(imported.status, 200);
  const id = imported.data.id;
  const reviewed = await call(`first-pass?id=${encodeURIComponent(id)}`, {
    author: "Alex Morgan",
    expectedRevision: imported.data.revision,
    settings: { party: "Client", style: "Market", jurisdiction: "New York" },
  });
  assert.equal(reviewed.status, 200, reviewed.data.error);
  const lawRows = (reviewed.data.rules || []).filter((row) => row.ruleId === "law" && row.clauseId);
  assert.equal(lawRows.length, 1);
  assert.equal(lawRows[0].clauseId, "p1");
  assert.equal(lawRows[0].outcome, "Passed");
  assert.equal(lawRows[0].autoAccepted, true);
  assert.equal(
    (reviewed.data.rules || []).some((row) => row.clauseId === "h1"),
    false,
  );

  const comment = await call(`action?id=${encodeURIComponent(id)}`, {
    action: {
      type: "comment",
      clauseId: "p1",
      text: "Keep Delaware as Fallback 1.",
      audience: "internal",
      expectedRevision: reviewed.data.revision,
    },
    author: "Alex Morgan",
  });
  assert.equal(comment.status, 200);
  const policy = await call("workspace-policy");
  assert.equal(policy.data.policy.privilegeHeadersOnInternalNotes, true);
});

test("applyGoverningLawPolicy leaves non-vetted fallback wording unchanged", () => {
  const row = applyGoverningLawPolicy(
    {
      ruleId: "law",
      title: "Align governing law",
      outcome: "Fallback acceptable",
      before: "laws of the State of California",
      evidence: { quote: "California" },
      acceptCandidate: true,
    },
    { workspacePolicy: { ...DEFAULT_WORKSPACE_POLICY, autoAcceptFallback1GoverningLaw: true } },
  );
  assert.equal(row.outcome, "Fallback acceptable");
});
