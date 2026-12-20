import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createWorkflowSession, seedWorkflows } from "../src/domain/workflows.js";
import { seedBusinessUnits } from "../src/domain/vendors.js";
import { createHandler } from "../src/server/server.js";

test("Paper Deflection respects Business Unit policy overrides and Kickout triggers on high-value or regulated deals", () => {
  const [, orderForm, saas] = seedWorkflows();
  const [apBu, raiBu] = seedBusinessUnits(); // AP threshold = $50k, RAI threshold = $35k

  // $40k counterparty paper: deflected under AP ($50k threshold), NOT deflected under RAI ($35k threshold)!
  const apSession = createWorkflowSession(
    orderForm,
    {
      counterpartyName: "Vanguard Learning Media, Inc.",
      paperOrigin: "counterparty",
      effectiveDate: "2026-07-01",
      paymentDays: 30,
      lineItems: [{ description: "License", amount: 40_000 }],
    },
    { businessUnit: apBu },
  );
  assert.equal(apSession.deflection.action, "offer_our_paper");

  const raiSession = createWorkflowSession(
    orderForm,
    {
      counterpartyName: "Vanguard Learning Media, Inc.",
      paperOrigin: "counterparty",
      effectiveDate: "2026-07-01",
      paymentDays: 30,
      lineItems: [{ description: "License", amount: 40_000 }],
    },
    { businessUnit: raiBu },
  );
  assert.equal(raiSession.deflection.action, "proceed_self_serve");

  // Regulated data triggers kickout even below $250k
  const regSession = createWorkflowSession(saas, {
    counterpartyName: "Halvorsen Analytics, Inc.",
    contractValueUsd: 90_000,
    effectiveDate: "2026-07-01",
    includesRegulatedData: true,
  });
  assert.equal(regSession.status, "kicked_out");
  assert.equal(regSession.deflection.action, "kickout_to_review_desk");
});

test("HTTP workflow API handles headless pre-fill, kickout -> Review Desk creation, Data Manager update, and push", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-intake-"));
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

  // 1) Kickout creates a real Review Desk matter with linkedReviewId and internal_review lifecycle
  const kick = await post("workflows/sessions", {
    workflowId: "wf-enterprise-saas",
    businessUnitId: "bu-assessment-platforms",
    variables: {
      counterpartyName: "Halvorsen Analytics, Inc.",
      contractValueUsd: 1_200_000,
      effectiveDate: "2026-08-01",
      includesRegulatedData: true,
    },
  });
  assert.equal(kick.status, 200);
  assert.equal(kick.data.session.status, "kicked_out");
  assert.ok(kick.data.session.linkedReviewId);

  const createdDoc = await (await fetch(`${base}doc?id=${encodeURIComponent(kick.data.session.linkedReviewId)}`)).json();
  assert.match(createdDoc.title, /Halvorsen Analytics/);
  const lc = await (await fetch(`${base}lifecycle?id=${encodeURIComponent(kick.data.session.linkedReviewId)}`)).json();
  assert.equal(lc.lifecycle.state, "internal_review");
  assert.equal(lc.vendor.id, "vnd-halvorsen-analytics");

  // 2) Self-serve NDA generates DOCX packet, then Data Manager updates & regenerates, then pushes to Order Form
  const ndaRes = await post("workflows/sessions", {
    workflowId: "wf-mutual-nda",
    variables: {
      counterpartyName: "Northstar Cloud Services, LLC",
      purpose: "Infrastructure Evaluation",
      effectiveDate: "2026-07-01",
      governingLaw: "New York",
      confidentialityYears: 3,
      includeAiBan: true,
      signatories: [{ fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridian.example" }],
    },
  });
  assert.equal(ndaRes.status, 200);
  assert.equal(ndaRes.data.artifacts.length, 1);

  const upd = await post("workflows/sessions/update", {
    sessionId: ndaRes.data.session.id,
    variables: { confidentialityYears: 5 },
  });
  assert.equal(upd.status, 200);
  assert.equal(upd.data.session.revision, 2);
  assert.match(upd.data.artifacts[0].renderedText, /5 years/);

  const pushed = await post("workflows/sessions/push", {
    sessionId: ndaRes.data.session.id,
    targetWorkflowId: "wf-vendor-order",
  });
  assert.equal(pushed.status, 200);
  assert.equal(pushed.data.session.workflowId, "wf-vendor-order");
  assert.equal(pushed.data.session.variables.counterpartyName, "Northstar Cloud Services, LLC");
});
