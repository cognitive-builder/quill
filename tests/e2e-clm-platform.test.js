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

    // 1. Layer 3: Guided Intake session with third-party paper kickout -> creates real Review Desk matter
    const intake = await postJson("/api/workflows/sessions", {
      workflowId: "wf-enterprise-saas",
      answers: {
        counterpartyName: "Northstar Cloud Inc.",
        buId: "bu-enterprise",
        contractValueUsd: 300000,
        paperSource: "third_party_paper",
        includesPersonalData: true,
      },
    });
    assert.ok(intake.session.id);
    const reviewId = intake.session.linkedReviewId || "sample";

    // 2. Layer 1 & 2: Consistency, Hygiene, Risk & Pre-flight Cover Email
    const cons = await getJson(`/api/consistency?id=${encodeURIComponent(reviewId)}`);
    assert.ok(cons.summary);
    const hyg = await getJson(`/api/hygiene?id=${encodeURIComponent(reviewId)}`);
    assert.equal(typeof hyg.passed, "boolean");
    const risk = await getJson(`/api/risk?id=${encodeURIComponent(reviewId)}`);
    assert.equal(typeof risk.risk.overallScore, "number");
    const cover = await postJson(`/api/cover-email?id=${encodeURIComponent(reviewId)}`, {
      recipientName: "Northstar Legal",
    });
    assert.ok(cover.body);

    // 3. Layer 4: Lifecycle transitions -> Signature -> Activate Contract (triggers Layer 6 auto-obligations & webhook!)
    const activeDocId = "sample";
    await postJson(`/api/lifecycle?id=${activeDocId}`, { to: "internal_review", businessUnitId: "bu-enterprise" });
    await postJson(`/api/lifecycle?id=${activeDocId}`, { to: "approval" });
    await postJson(`/api/lifecycle?id=${activeDocId}`, { to: "signature" });
    await postJson(`/api/lifecycle?id=${activeDocId}`, {
      to: "active",
      verifiedMetadata: true,
      overrideGate: true,
      reason: "GC signed off on activation for E2E test",
    });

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
    assert.ok(mtx.matrix.rows.length >= 1);

    const fam = await postJson("/api/families", {
      type: "create",
      name: "Northstar Family",
      counterparty: "Northstar Cloud Inc.",
      members: [{ docId: activeDocId, docType: "msa" }],
    });
    assert.equal(fam.family.memberCount, 1);

    const portfolio = await getJson("/api/portfolio");
    assert.ok(portfolio.riskMap.totalContracts >= 1);

    const copilot = await postJson("/api/copilot", {
      docId: activeDocId,
      question: "Assess risk, hygiene readiness, and counterparty history",
    });
    assert.equal(copilot.readOnly, true);
    assert.ok(copilot.trace.length >= 1);

    // 5. Layer 6: Obligations, Legal Ops ROI, Provenance Chain Verification & MCP Endpoint
    const obs = await getJson(`/api/v1/obligations?docId=${activeDocId}`);
    assert.ok(Array.isArray(obs.obligations));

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
