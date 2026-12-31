import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { createWorkflowSession, seedWorkflows } from "../src/domain/workflows.js";
import { seedBusinessUnits } from "../src/domain/vendors.js";
import { Workspace } from "../src/server/access.js";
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

async function intakeApi(t, previous) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-intake-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
    workflowRuntime: "local",
  };
  if (previous) new Workspace(options).writeCollection("workflow-sessions", [previous]);
  const handler = createHandler(options);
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
  const get = async (route) => (await fetch(base + route)).json();
  const runtime = (id) => handler.workflowRuntime.getWorkflow(`intake-${id}`);
  return { base, post, get, runtime };
}

test("HTTP workflow API handles headless pre-fill, kickout -> Review Desk creation, Data Manager update, and push", async (t) => {
  const { base, post, runtime } = await intakeApi(t);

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
  assert.equal(runtime(ndaRes.data.session.id).state.variables.confidentialityYears, 5);
  const reopen = await post("workflows/sessions/update", {
    sessionId: ndaRes.data.session.id, expectedRevision: 2, draft: true,
  });
  assert.equal(reopen.status, 200);
  assert.equal(reopen.data.session.status, "in_progress");
  assert.equal(reopen.data.session.generatedArtifacts.length, 1);

  const pushed = await post("workflows/sessions/push", {
    sessionId: ndaRes.data.session.id,
    targetWorkflowId: "wf-vendor-order",
  });
  assert.equal(pushed.status, 200);
  assert.equal(pushed.data.session.workflowId, "wf-vendor-order");
  assert.equal(pushed.data.session.variables.counterpartyName, "Northstar Cloud Services, LLC");
});

test("a saved draft resumes in place and only the current revision can route it to legal", async (t) => {
  const { post, get, runtime } = await intakeApi(t);
  const workflowId = "wf-enterprise-saas";
  const draft = await post("workflows/sessions", {
    workflowId,
    draft: true,
    businessUnitId: "bu-assessment-platforms",
    answers: {
      counterpartyName: "Halvorsen Analytics, Inc.",
      contractValueUsd: 90_000,
      effectiveDate: "2026-08-01",
      includesRegulatedData: true,
      externalReference: "crm-42",
    },
  });
  assert.equal(draft.status, 200);
  const { id: sessionId, continuationUrl } = draft.data.session;
  assert.equal(continuationUrl, `/?view=intake&workflow=${workflowId}&session=${sessionId}`);
  const update = (body) => post("workflows/sessions/update", { sessionId, workflowId, ...body });
  assert.equal((await update({})).status, 409);
  assert.equal((await update({ sessionId: "", expectedRevision: 1 })).status, 400);
  assert.equal((await update({ sessionId: "missing", expectedRevision: 1 })).status, 404);
  assert.equal((await update({ workflowId: "wf-mutual-nda", expectedRevision: 1 })).status, 409);
  assert.equal((await update({ businessUnitId: "unknown", expectedRevision: 1 })).status, 400);
  assert.equal((await post("workflows/sessions", { workflowId, sessionId })).status, 400);
  const saved = await update({ draft: true, expectedRevision: 1, businessUnitId: "bu-research-ai" });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.session.continuationUrl, continuationUrl);
  assert.equal(saved.data.session.status, "in_progress");
  assert.equal(saved.data.session.revision, 2);
  assert.equal(saved.data.session.linkedReviewId, null);
  assert.equal(runtime(sessionId).status, "running");
  assert.equal(runtime(sessionId).state.variables.businessUnitId, "bu-research-ai");
  assert.equal((await update({ expectedRevision: 1 })).status, 409);
  assert.equal((await get("list")).length, 1, "only the sample document exists");

  const submitted = await update({ expectedRevision: 2, openAsReview: true });
  assert.equal(submitted.status, 200);
  const { session } = submitted.data;
  assert.equal(session.id, sessionId);
  assert.equal(session.status, "kicked_out");
  assert.equal(session.variables.externalReference, "crm-42");
  const review = await get(`lifecycle?id=${session.linkedReviewId}`);
  assert.equal(review.lifecycle.state, "internal_review");
  assert.equal(review.businessUnit.id, "bu-research-ai");
  assert.equal(review.vendor.id, "vnd-halvorsen-analytics");
  assert.equal(review.dealVariables.includesRegulatedData, true);
  assert.equal((await update({ expectedRevision: 3, openAsReview: true })).status, 409);
  assert.equal((await get("list")).length, 2);
  assert.deepEqual(await get("workflows/sessions"), [session]);
  assert.equal(runtime(sessionId).status, "completed");
  assert.equal(runtime(sessionId).result.status, "kicked_out");
  assert.equal(runtime(sessionId).result.linkedReviewId, session.linkedReviewId);
  assert.equal(runtime(sessionId).signals.length, 3);

  const reuse = await post("workflows/sessions/push", {
    sessionId, expectedRevision: 3, targetWorkflowId: workflowId,
  });
  const copy = reuse.data.session;
  assert.notEqual(copy.id, sessionId);
  assert.equal(copy.pushedFromSessionId, sessionId);
  assert.equal(copy.businessUnitId, session.businessUnitId);
  assert.equal(copy.variables.includesRegulatedData, true);
  assert.equal(copy.status, "in_progress");
  assert.equal(copy.linkedReviewId, null);
  assert.deepEqual(await get("workflows/sessions"), [copy, session]);
  assert.equal((await get("list")).length, 2);
});

test("a legacy push can finish without a pre-existing workflow runtime or review", async (t) => {
  const [, , saas] = seedWorkflows();
  const previous = createWorkflowSession(saas, {
    counterpartyName: "Example Vendor", effectiveDate: "2026-10-12", contractValueUsd: 300_000,
  });
  previous.status = "kicked_out";
  previous.pushedFromSessionId = "legacy-order";
  previous.continuationUrl = `/?workflow=${saas.id}&session=${previous.id}`;
  const { post, get, runtime } = await intakeApi(t, previous);
  assert.equal(runtime(previous.id), null);
  const response = await post("workflows/sessions/update", {
    sessionId: previous.id, expectedRevision: 1, variables: { includesRegulatedData: false },
  });
  assert.equal(response.status, 200);
  const { session } = response.data;
  assert.equal(session.continuationUrl, `/?view=intake&workflow=${saas.id}&session=${previous.id}`);
  assert.ok(session.linkedReviewId);
  assert.equal(runtime(previous.id).result.linkedReviewId, session.linkedReviewId);
  assert.deepEqual(await get("workflows/sessions"), [session]);
});

test("pushed answers survive paper deflection and simultaneous submissions create one review and packet", async (t) => {
  const { post, get, runtime } = await intakeApi(t);
  const signatories = [
    { id: "one", fullName: "A Reed", title: "VP", email: "a@example.org" },
    { id: "two", fullName: "B Reed", title: "GC", email: "b@example.org" },
  ];
  const source = await post("workflows/sessions", {
    workflowId: "wf-mutual-nda",
    businessUnitId: "bu-research-ai",
    variables: { counterpartyName: "Test Vendor", effectiveDate: "2026-07-01", signatories },
  });
  const pushed = await post("workflows/sessions/push", {
    sessionId: source.data.session.id,
    targetWorkflowId: "wf-vendor-order",
    businessUnitId: "bu-assessment-platforms",
    expectedRevision: 1,
  });
  const sessionId = pushed.data.session.id;
  assert.notEqual(sessionId, source.data.session.id);
  assert.equal(pushed.data.session.variables.businessUnitId, "bu-assessment-platforms");
  assert.equal(runtime(sessionId).status, "running");
  const lineItems = [{ description: "Setup", amount: 10_000 }, { description: "Support", amount: 30_000 }];
  const offer = await post("workflows/sessions/update", {
    sessionId, expectedRevision: 1, variables: { paperOrigin: "counterparty", paymentDays: 0, lineItems },
  });
  assert.equal(offer.data.session.deflection.action, "offer_our_paper");
  assert.deepEqual(offer.data.artifacts, []);
  assert.equal(runtime(sessionId).status, "running");
  const submit = () => post("workflows/sessions/update", {
    sessionId, expectedRevision: 2, variables: { paperOrigin: "our_paper" }, openAsReview: true,
  });
  const responses = await Promise.all([submit(), submit()]);
  assert.deepEqual(responses.map((r) => r.status).sort(), [200, 409]);
  const { session, artifacts } = responses.find((r) => r.status === 200).data;
  assert.equal(session.revision, 3);
  assert.equal(session.id, sessionId);
  assert.equal(session.pushedFromSessionId, source.data.session.id);
  assert.deepEqual(session.variables.lineItems, lineItems);
  assert.deepEqual(session.variables.signatories, signatories);
  assert.equal(artifacts.length, 3);
  assert.equal(session.generatedArtifacts.length, 3);
  assert.ok(session.generatedArtifacts.every((artifact) => artifact.doc && !artifact.docxBase64));
  assert.equal((await get(`lifecycle?id=${session.linkedReviewId}`)).dealVariables.contractValueUsd, 40_000);
  assert.equal((await get("list")).length, 2);
  assert.deepEqual(await get("workflows/sessions"), [session, source.data.session]);
  assert.equal(runtime(sessionId).status, "completed");
  assert.equal(runtime(sessionId).signals.length, 3);
});

test("owners can save a custom workflow and intake evaluates it with AI unset", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });
  const { post, get } = await intakeApi(t);
  const saved = await post("workflows", {
    id: "wf-pilot-services",
    name: "Pilot services intake",
    description: "Custom intake for a scoped pilot.",
    questions: [
      { id: "q1", variable: "counterpartyName", type: "text", label: "Counterparty legal name", required: true },
      { id: "q2", variable: "needsReview", type: "boolean", label: "Needs extra review?", required: false },
      {
        id: "q3",
        variable: "reviewNote",
        type: "text",
        label: "Review note",
        required: true,
        showIf: { variable: "needsReview", op: "eq", value: true },
      },
    ],
    templates: [
      {
        id: "tpl-pilot",
        name: "Pilot summary",
        outputTitleTemplate: "{{ counterpartyName }}_Pilot.docx",
        outputMode: "docx",
        body: "Pilot intake for {{ counterpartyName }}.",
      },
    ],
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.id, "wf-pilot-services");
  const listed = await get("workflows");
  assert.ok(listed.some((wf) => wf.id === "wf-pilot-services"));
  const hidden = await post("workflows/sessions", {
    workflowId: "wf-pilot-services",
    variables: { counterpartyName: "Pilot Counterparty LLC", needsReview: false },
  });
  assert.equal(hidden.status, 200);
  assert.equal(hidden.data.session.status, "ready");
  assert.equal(hidden.data.artifacts.length, 1);
  const shown = await post("workflows/sessions", {
    workflowId: "wf-pilot-services",
    draft: true,
    variables: { counterpartyName: "Pilot Counterparty LLC", needsReview: true },
  });
  assert.equal(shown.data.session.status, "in_progress");
  assert.deepEqual(shown.data.session.missingVariables, ["reviewNote"]);
  const blocked = await post("workflows", {
    name: "Broken workflow",
    questions: [{ label: "Missing variable", type: "text" }],
  });
  assert.equal(blocked.status, 400);
});
