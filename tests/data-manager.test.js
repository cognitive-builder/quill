import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { generatePacket } from "../src/domain/assembly.js";
import {
  createWorkflowSession,
  pushSessionToWorkflow,
  seedWorkflows,
  updateWorkflowSession,
} from "../src/domain/workflows.js";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";

const packetAnswers = {
  counterpartyName: "Halvorsen Analytics, Inc.",
  purpose: "Cloud analytics pilot",
  effectiveDate: "2026-07-01",
  governingLaw: "New York",
  confidentialityYears: 3,
  includeDpa: true,
  includeOrderForm: false,
  signatories: [{ fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridian.example" }],
};

test("counsel edits a saved packet session, regenerates documents, and pushes shared variables", async () => {
  const workflows = seedWorkflows();
  const packet = workflows.find((wf) => wf.id === "wf-commercial-packet");
  const nda = workflows.find((wf) => wf.id === "wf-mutual-nda");
  const started = createWorkflowSession(packet, packetAnswers);
  assert.equal(started.status, "ready");
  const assembled = await generatePacket(packet, started);
  started.generatedArtifacts = assembled.map(({ docxBase64: _b, ...meta }) => meta);
  started.completedAt = started.updatedAt;
  assert.equal(assembled.length, 3);

  const edited = updateWorkflowSession(packet, started, {
    purpose: "Revised analytics pilot",
    confidentialityYears: 5,
  });
  assert.equal(edited.revision, 2);
  assert.equal(edited.status, "ready");
  const regenerated = await generatePacket(packet, edited);
  assert.match(regenerated[0].renderedText, /Revised analytics pilot/);
  assert.match(regenerated[0].renderedText, /5 years/);

  const pushed = pushSessionToWorkflow(edited, nda);
  assert.equal(pushed.workflowId, "wf-mutual-nda");
  assert.equal(pushed.pushedFromSessionId, edited.id);
  assert.equal(pushed.variables.counterpartyName, "Halvorsen Analytics, Inc.");
  assert.equal(pushed.variables.purpose, "Revised analytics pilot");
  assert.equal(pushed.variables.governingLaw, "New York");
  assert.equal(pushed.variables.signatories.length, 1);
  assert.equal(pushed.status, "in_progress");
});

async function intakeApi(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-data-manager-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const options = {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
    workflowRuntime: "local",
  };
  new Workspace(options);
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
  return { post };
}

test("HTTP Data Manager regenerates an unlinked packet and pushes shared variables", async (t) => {
  const { post } = await intakeApi(t);
  const created = await post("workflows/sessions", {
    workflowId: "wf-commercial-packet",
    variables: packetAnswers,
  });
  assert.equal(created.status, 200);
  assert.equal(created.data.artifacts.length, 3);
  assert.equal(created.data.session.generatedArtifacts.length, 3);
  assert.ok(created.data.artifacts.some((item) => item.hideFromRequester));

  const updated = await post("workflows/sessions/update", {
    sessionId: created.data.session.id,
    expectedRevision: created.data.session.revision,
    variables: { purpose: "Updated pilot purpose", confidentialityYears: 4 },
  });
  assert.equal(updated.status, 200);
  assert.equal(updated.data.session.revision, 2);
  assert.match(updated.data.artifacts[0].renderedText, /Updated pilot purpose/);
  assert.match(updated.data.artifacts[0].renderedText, /4 years/);

  const pushed = await post("workflows/sessions/push", {
    sessionId: updated.data.session.id,
    expectedRevision: updated.data.session.revision,
    targetWorkflowId: "wf-mutual-nda",
  });
  assert.equal(pushed.status, 200);
  assert.equal(pushed.data.session.workflowId, "wf-mutual-nda");
  assert.equal(pushed.data.session.variables.counterpartyName, "Halvorsen Analytics, Inc.");
  assert.equal(pushed.data.session.variables.purpose, "Updated pilot purpose");
  assert.equal(pushed.data.session.status, "in_progress");
});
