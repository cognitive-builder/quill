import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  checkActivationGate,
  normalizeLifecycle,
  transitionLifecycle,
} from "../src/domain/lifecycle.js";
import {
  createSignatureAdapter,
  credentialsPresent,
  envelopeSnapshot,
  issueEnvelope,
  prepareEnvelope,
} from "../src/domain/esignature.js";
import { createHandler } from "../src/server/server.js";

function matter(state = "ready_for_signature") {
  return {
    id: "sig-1",
    title: "Halvorsen Analytics MSA",
    businessUnitId: "bu-assessment-platforms",
    vendorId: "vnd-halvorsen-analytics",
    clauses: [{ id: "p1", kind: "p", text: "Fees are payable in thirty days." }],
    changes: [],
    comments: [],
    lifecycle: { state, history: [] },
  };
}

test("Prepare and Issue stay separate confirmed actions and do not activate", async () => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  try {
    const doc = matter();
    assert.throws(() => prepareEnvelope(doc, null, { provider: "docusign", recipients: [{ name: "Jordan Lee", email: "jordan@example.com" }] }), /confirmation/);
    const prepared = prepareEnvelope(doc, null, {
      confirmed: true,
      provider: "docusign",
      recipients: [{ name: "Jordan Lee", email: "jordan@example.com", role: "signatory" }],
    }, { actor: "Alex" });
    assert.equal(prepared.status, "prepared");
    assert.equal(prepared.sent, false);
    assert.equal(doc.lifecycle.state, "ready_for_signature");

    await assert.rejects(() => issueEnvelope(doc, prepared, {}), /confirmation/);
    const issued = await issueEnvelope(doc, prepared, { confirmed: true }, { env: {}, actor: "Alex" });
    assert.equal(issued.status, "issued");
    assert.equal(issued.sent, false);
    assert.match(issued.note, /credentials are configured/);
    assert.equal(doc.lifecycle.state, "ready_for_signature");

    const signed = {
      ...doc,
      clauses: [{ id: "p1", kind: "p", text: "Term is [Agreement Term] and audit date is TBD." }],
      lifecycle: { ...normalizeLifecycle(doc), state: "signed" },
    };
    assert.throws(
      () => transitionLifecycle(signed, { to: "active", role: "reviewer", confirmActivate: true }),
      /Activate Contract blocked/,
    );
    const gate = checkActivationGate(signed, { verifiedMetadata: true });
    assert.equal(gate.canActivate, false);
    assert.throws(
      () => transitionLifecycle({ ...doc, lifecycle: { ...normalizeLifecycle(doc), state: "ready_for_signature" } }, {
        to: "active",
        role: "reviewer",
        confirmActivate: true,
      }),
      /Ready for Signature to Active/,
    );
  } finally {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  }
});

test("DocuSign and Adobe Sign adapters send only when credentials exist", async () => {
  assert.equal(credentialsPresent("docusign", {}), false);
  assert.equal(credentialsPresent("adobe_sign", {}), false);
  const local = createSignatureAdapter("local", { env: {} });
  const recorded = await local.issue({ recipients: [{ name: "Jordan Lee", email: "jordan@example.com" }] }, matter());
  assert.equal(recorded.sent, false);

  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    if (String(url).includes("/envelopes")) {
      return { ok: true, status: 201, text: async () => JSON.stringify({ envelopeId: "ds-1" }) };
    }
    if (String(url).includes("transientDocuments")) {
      return { ok: true, status: 201, text: async () => JSON.stringify({ transientDocumentId: "tr-1" }) };
    }
    return { ok: true, status: 201, text: async () => JSON.stringify({ id: "as-1" }) };
  };

  const docusign = createSignatureAdapter("docusign", {
    env: { DOCUSIGN_ACCESS_TOKEN: "token", DOCUSIGN_ACCOUNT_ID: "acct" },
    fetchImpl,
  });
  const sentDocuSign = await docusign.issue(
    { recipients: [{ name: "Jordan Lee", email: "jordan@example.com" }] },
    matter(),
  );
  assert.equal(sentDocuSign.sent, true);
  assert.equal(sentDocuSign.vendorEnvelopeId, "ds-1");

  const adobe = createSignatureAdapter("adobe_sign", {
    env: { ADOBE_SIGN_ACCESS_TOKEN: "token" },
    fetchImpl,
  });
  const sentAdobe = await adobe.issue(
    { recipients: [{ name: "Jordan Lee", email: "jordan@example.com" }] },
    matter(),
  );
  assert.equal(sentAdobe.sent, true);
  assert.equal(sentAdobe.vendorEnvelopeId, "as-1");
  assert.ok(calls.length >= 3);

  const snapshot = envelopeSnapshot(matter(), { ...prepareEnvelope(matter(), null, {
    confirmed: true,
    provider: "local",
    recipients: [{ name: "Jordan Lee", email: "jordan@example.com" }],
  }) }, {});
  assert.equal(snapshot.canIssue, true);
  assert.equal(snapshot.providers.find((row) => row.id === "docusign").credentialsPresent, false);
});

test("HTTP prepare and issue record the envelope without QUILL_AI_KEY", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  t.after(() => {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-esign-"));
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
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(route, body, status = 200) {
    const res = await fetch(`${origin}${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  }

  await call("/api/lifecycle?id=sample", {
    businessUnitId: "bu-assessment-platforms",
    vendorId: "vnd-halvorsen-analytics",
    to: "internal_review",
  });
  await call("/api/lifecycle?id=sample", { to: "approval" });
  const approvals = await call("/api/approvals?id=sample");
  for (const step of approvals.approvals.filter((row) => row.status !== "superseded" && row.status !== "approved")) {
    await call("/api/approvals?id=sample", { type: "decide", stepId: step.id, decision: "approved" });
  }
  await call("/api/lifecycle?id=sample", { to: "ready_for_signature" });

  const denied = await call("/api/esignature?id=sample", {
    type: "prepare",
    provider: "adobe_sign",
    recipients: [{ name: "Jordan Lee", email: "jordan@example.com" }],
  }, 409);
  assert.match(denied.error, /confirmation/);

  const prepared = await call("/api/esignature?id=sample", {
    type: "prepare",
    confirmed: true,
    provider: "adobe_sign",
    recipients: [{ name: "Jordan Lee", email: "jordan@example.com", role: "signatory" }],
  });
  assert.equal(prepared.envelope.status, "prepared");
  assert.equal(prepared.envelope.sent, false);
  assert.equal(prepared.lifecycleState, "ready_for_signature");

  const issued = await call("/api/v1/contracts/sample/esignature", { type: "issue", confirmed: true });
  assert.equal(issued.envelope.status, "issued");
  assert.equal(issued.envelope.sent, false);
  assert.equal(issued.canIssue, false);

  const lifecycle = await call("/api/lifecycle?id=sample");
  assert.equal(lifecycle.lifecycle.state, "ready_for_signature");
  const activate = await call("/api/lifecycle?id=sample", { to: "active", confirmActivate: true }, 409);
  assert.match(activate.error, /Ready for Signature to Active|Signed/);

  const catalog = await call("/api/v1");
  assert.ok(catalog.endpoints.some((row) => row.path === "/api/v1/contracts/:id/esignature"));
});
