import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { createHandler } from "../src/server/server.js";
import { verifyWebhookSignature } from "../src/server/api.js";

test("Full 6-Layer Quill CLM Platform E2E: Intake -> Review -> Risk -> Approvals -> Activate -> Obligations -> Matrix -> Copilot -> ROI -> Provenance -> MCP", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-full-platform-"));
  const deliveredWebhooks = [];
  const serve = createHandler({
    folder,
    webhookDeliver: async (req) => {
      deliveredWebhooks.push(req);
      return { ok: true, status: 200 };
    },
  });
  const server = http.createServer(serve);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  const postJson = async (url, body) => {
    const res = await fetch(`${base}${url}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.ok, true, `POST ${url} failed (${res.status}): ${JSON.stringify(data)}`);
    return data;
  };
  const getJson = async (url) => {
    const res = await fetch(`${base}${url}`);
    const data = await res.json();
    assert.equal(res.ok, true, `GET ${url} failed (${res.status}): ${JSON.stringify(data)}`);
    return data;
  };

  try {
    // 0. Register a signed webhook receiver for all lifecycle + renewal events (Layer 6)
    const { subscription: whSub } = await postJson("/api/v1/webhooks", {
      type: "create",
      label: "Platform Audit Receiver",
      url: "https://hooks.example.com/platform-audit",
    });

    // One matter from intake all the way through activation. Do not switch
    // to the pre-reviewed sample when a preceding step failed to link it.
    const intake = await postJson("/api/workflows/sessions", {
      workflowId: "wf-vendor-order",
      businessUnitId: "bu-assessment-platforms",
      openAsReview: true,
      answers: {
        counterpartyName: "Northstar Cloud Services, LLC",
        paperOrigin: "our_paper",
        effectiveDate: "2026-09-14",
        lineItems: [{ description: "Reserve additional exam capacity", amount: 43000 }],
        paymentDays: 21,
      },
    });
    const reviewId = intake.session.linkedReviewId;
    assert.ok(reviewId && reviewId !== "sample");
    assert.equal(intake.session.generatedArtifacts.length, 1);

    // 2. Layer 1 & 2: Consistency, Hygiene, Risk & Pre-flight Cover Email
    const cons = await getJson(`/api/consistency?id=${encodeURIComponent(reviewId)}`);
    assert.ok(cons.summary);
    const hyg = await getJson(`/api/hygiene?id=${encodeURIComponent(reviewId)}`);
    assert.equal(typeof hyg.passed, "boolean");
    const risk = await getJson(`/api/risk?id=${encodeURIComponent(reviewId)}`);
    assert.equal(risk.risk.dealMetrics.contractValueUsd, 43000);
    const cover = await postJson(`/api/cover-email?id=${encodeURIComponent(reviewId)}`, {
      recipientName: "Northstar Legal",
    });
    assert.ok(cover.body);

    // 3. Layer 4: Lifecycle transitions -> Signature -> Activate Contract (triggers Layer 6 auto-obligations & webhook!)
    const lifecycle = `/api/lifecycle?id=${reviewId}`;
    const decisions = `/api/approvals?id=${reviewId}`;
    await postJson(lifecycle, { to: "internal_review", vendorId: "vnd-northstar-cloud" });
    await postJson(lifecycle, { to: "approval" });
    let { approvals } = await postJson(decisions, { type: "evaluate" });
    assert.ok(approvals.some((s) => s.approverRole === "privacy_dpo" && s.status === "pending"));
    for (const step of approvals) {
      ({ approvals } = await postJson(decisions, { type: "decide", decision: "approved", stepId: step.id }));
    }
    assert.ok(approvals.every((s) => s.status === "approved"));
    await postJson(lifecycle, { to: "ready_for_signature" });
    await postJson(lifecycle, { to: "out_for_signature" });
    const signature = await postJson(lifecycle, { to: "signed" });
    assert.equal(signature.gate.canActivate, true, signature.gate.blockers.join(" "));
    const active = await postJson(lifecycle, {
      to: "active", confirmActivate: true, reason: "Verified signed order",
    });
    assert.equal(active.doc.id, reviewId);
    assert.equal(active.lifecycle.state, "active");

    // Verify signed contract.activated webhook arrived with valid HMAC signature
    const activatedWh = deliveredWebhooks.find((w) => w.headers["X-Quill-Event"] === "contract.activated");
    assert.ok(activatedWh, "Expected contract.activated webhook on Activate Contract");
    const sigCheck = verifyWebhookSignature(
      activatedWh.body,
      activatedWh.headers["X-Quill-Signature"],
      whSub.secret,
      activatedWh.headers["X-Quill-Timestamp"],
    );
    assert.equal(sigCheck.valid, true);

    // 4. Layer 5: Tabular Matrix, Contract Family, Portfolio Risk Map, Memory & Deal Desk Copilot
    const mtx = await postJson("/api/matrix", { type: "create", name: "Platform Matrix" });
    assert.equal(mtx.matrix.rows.find((r) => r.docId === reviewId).cells.contract_value.value, "$43,000");

    const fam = await postJson("/api/families", {
      type: "create",
      name: "Northstar Family",
      counterparty: "Northstar Cloud Inc.",
      members: [{ docId: reviewId, docType: "msa" }],
    });
    assert.equal(fam.family.memberCount, 1);

    const portfolio = await getJson("/api/portfolio");
    assert.equal(portfolio.riskMap.points.find((p) => p.docId === reviewId).lifecycleState, "active");

    const copilot = await postJson("/api/copilot", {
      docId: reviewId,
      question: "Assess risk, hygiene readiness, and counterparty history",
    });
    assert.equal(copilot.readOnly, true);
    assert.ok(copilot.trace.length >= 1);

    const specialists = await getJson("/api/specialists");
    assert.equal(specialists.catalog.length, 5);
    const specialistRun = await postJson("/api/specialists", {
      type: "run",
      presetId: "sales_contract",
      docId: reviewId,
    });
    assert.equal(specialistRun.run.mode, "deterministic");
    assert.equal(specialistRun.run.docId, reviewId);

    // 5. Layer 6: Obligations, Legal Ops ROI, Provenance Chain Verification & MCP Endpoint
    const obs = await getJson(`/api/v1/obligations?docId=${reviewId}`);
    const payment = obs.obligations.find((o) => o.category === "payment");
    assert.equal(payment.paymentDays, 21);
    assert.equal(payment.dueDate, null, "A target invoice date is not an observed invoice");
    const posted = await postJson("/api/v1/obligations", {
      type: "update", obligationId: payment.id, paymentStartDate: "2026-09-22",
    });
    assert.equal(posted.obligations.find((o) => o.id === payment.id).dueDate, "2026-10-13");

    const roi = await getJson("/api/v1/analytics/roi");
    assert.equal(roi.roi.dataProvenance, "derived_strictly_from_workspace_records");
    assert.ok(roi.roi.totals.activeContracts >= 1);

    const prov = await getJson("/api/v1/provenance");
    assert.equal(prov.verification.valid, true);
    assert.ok(prov.verification.checkedCount >= 5);

    const mcp = await postJson("/mcp", {
      jsonrpc: "2.0",
      id: 42,
      method: "tools/call",
      params: { name: "quill_verify_provenance", arguments: {} },
    });
    assert.equal(mcp.result.structuredContent.valid, true);
  } finally {
    serve.dispose();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
