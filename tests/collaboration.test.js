import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { createHandler } from "../src/server/server.js";
import {
  assignCollaborator,
  emptyCollaboration,
  guestSummary,
  mintGuestLink,
  verifyGuestToken,
} from "../src/domain/collaboration.js";

function folder(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-collab-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

async function serve(t, config) {
  const handler = createHandler(config);
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await handler.dispose();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(route, { cookie, body, status = 200 } = {}) {
    const res = await fetch(`${origin}/api/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  }
  return { origin, call };
}

test("guest summary omits internal comments and playbook rationale", () => {
  const summary = guestSummary({
    title: "Services agreement",
    clauses: [{ id: "p1", kind: "p", text: "Fees are payable in thirty days." }],
    comments: [{ id: "c1", clauseId: "p1", text: "Internal leverage note", audience: "internal", author: "Counsel", replies: [] }],
    changes: [],
    findings: [{ reason: "Playbook rationale must stay inside the workspace." }],
    lifecycle: { state: "approval" },
    approvals: [{ status: "approved", approverLabel: "Finance", decidedAt: "2026-12-01T00:00:00.000Z", decisionNote: "Internal note" }],
  });
  const packed = JSON.stringify(summary);
  assert.equal(summary.clauses[0].text, "Fees are payable in thirty days.");
  assert.doesNotMatch(packed, /Internal leverage note/);
  assert.doesNotMatch(packed, /Playbook rationale/);
  assert.doesNotMatch(packed, /Internal note/);
});

test("guest tokens expire and reject a tampered signature", () => {
  const assigned = assignCollaborator(emptyCollaboration(), { role: "recipient", name: "Jordan Lee" });
  const minted = mintGuestLink(assigned.record, {
    reviewId: "sample",
    personId: assigned.person.id,
    scope: "summary",
    secret: "collaboration-test-secret",
    now: 1_000,
    ttlMs: 3600_000,
  });
  const claims = verifyGuestToken(minted.token, { secret: "collaboration-test-secret", now: 1_500 });
  assert.equal(claims.guestName, "Jordan Lee");
  assert.throws(() => verifyGuestToken(minted.token, { secret: "collaboration-test-secret", now: 1_000 + 3600_000 + 1 }), {
    status: 401,
  });
  assert.throws(() => verifyGuestToken(minted.token.slice(0, -2) + "xx", { secret: "collaboration-test-secret", now: 1_500 }), {
    status: 401,
  });
});

test("demo collaboration assigns four roles and serves a scoped guest summary", async (t) => {
  const root = folder(t);
  const { call } = await serve(t, { folder: path.join(root, "demo"), env: {} });
  const doc = await call("action", {
    body: {
      author: "Counsel",
      action: {
        type: "import",
        doc: {
          title: "Guest collaboration MSA",
          clauses: [{ id: "cap", kind: "p", text: "Liability is capped at annual fees." }],
        },
      },
    },
  });
  await call(`action?id=${doc.id}`, {
    body: { author: "Counsel", action: { type: "comment", clauseId: "cap", text: "Internal playbook rationale for counsel.", expectedRevision: doc.revision } },
  });
  const roles = [
    ["reviewer", "Riley Reviewer"],
    ["approver", "Avery Approver"],
    ["signatory", "Sam Signatory"],
    ["recipient", "Jordan Recipient"],
  ];
  let collaboration;
  for (const [role, name] of roles) {
    collaboration = await call(`collaboration?id=${doc.id}`, { body: { type: "assignRole", role, name } });
  }
  assert.deepEqual(collaboration.people.map((person) => person.role).sort(), ["approver", "recipient", "reviewer", "signatory"]);
  const recipient = collaboration.people.find((person) => person.role === "recipient");
  const minted = await call(`collaboration?id=${doc.id}`, {
    body: { type: "mintLink", personId: recipient.id, scope: "summary", ttlHours: 24 },
  });
  assert.ok(minted.guestLink.token);
  const guest = await call(`guest?token=${encodeURIComponent(minted.guestLink.token)}`);
  assert.equal(guest.seatGranted, false);
  assert.equal(guest.role, "recipient");
  assert.equal(guest.summary.clauses[0].text, "Liability is capped at annual fees.");
  const packed = JSON.stringify(guest);
  assert.doesNotMatch(packed, /Internal playbook rationale/);
  assert.equal(guest.summary.comments, undefined);
  await call(`guest?token=${encodeURIComponent(minted.guestLink.token)}`, {
    body: { token: minted.guestLink.token, type: "upload", name: "note.txt", mime: "text/plain", data: Buffer.from("hello").toString("base64") },
    status: 403,
  });
});

test("guest upload and sign-off stay scoped, and a revoked link stops working", async (t) => {
  const root = folder(t);
  const { call } = await serve(t, { folder: path.join(root, "demo"), env: {} });
  let collaboration = await call("collaboration?id=sample", {
    body: { type: "assignRole", role: "recipient", name: "Pat Recipient" },
  });
  const recipient = collaboration.people[0];
  const uploadLink = await call("collaboration?id=sample", {
    body: { type: "mintLink", personId: recipient.id, scope: "upload", ttlHours: 12 },
  });
  const uploaded = await call("guest", {
    body: {
      token: uploadLink.guestLink.token,
      type: "upload",
      name: "insurance.txt",
      mime: "text/plain",
      data: Buffer.from("certificate on file").toString("base64"),
    },
  });
  assert.equal(uploaded.uploads[0].name, "insurance.txt");
  collaboration = await call("collaboration?id=sample", {
    body: { type: "assignRole", role: "signatory", name: "Sky Signatory" },
  });
  const signatory = collaboration.people.find((person) => person.role === "signatory");
  const signLink = await call("collaboration?id=sample", {
    body: { type: "mintLink", personId: signatory.id, scope: "signoff", ttlHours: 12 },
  });
  const signed = await call("guest", {
    body: { token: signLink.guestLink.token, type: "signoff", note: "Approved for signature packet." },
  });
  assert.equal(signed.signoff.guestName, "Sky Signatory");
  await call("collaboration?id=sample", { body: { type: "revokeLink", linkId: signLink.guestLink.linkId } });
  await call(`guest?token=${encodeURIComponent(signLink.guestLink.token)}`, { status: 409 });
});

test("protected guest links never grant a workspace seat", async (t) => {
  const root = folder(t);
  const config = {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: true,
  };
  const owner = { name: "Jamie Owner", username: "jamie", password: "long test passphrase" };
  const init = spawnSync(process.execPath, ["server.js", "--init", owner.username, owner.name], {
    encoding: "utf8",
    input: owner.password + "\n",
    env: { ...process.env, QUILL_DATA: config.folder, QUILL_KEY_FILE: config.keyFile },
    cwd: "/Users/shashi/Workspace/quill-wt-guest-collab-aee1",
  });
  assert.equal(init.status, 0, init.stderr || init.stdout);
  const handler = createHandler(config);
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await handler.dispose();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(route, { cookie, body, status = 200 } = {}) {
    const res = await fetch(`${origin}/api/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return { data, cookie: res.headers.get("set-cookie") };
  }
  const session = await call("session");
  assert.equal(session.data.protectedMode, true);
  assert.equal(session.data.role, undefined);
  await call("doc?id=sample", { status: 401 });
  const login = await fetch(`${origin}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(owner),
  });
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const assigned = await call("collaboration?id=sample", {
    cookie,
    body: { type: "assignRole", role: "recipient", name: "Jordan Recipient" },
  });
  const person = assigned.data.people[0];
  const minted = await call("collaboration?id=sample", {
    cookie,
    body: { type: "mintLink", personId: person.id, scope: "summary", ttlHours: 24 },
  });
  const guest = await call(`guest?token=${encodeURIComponent(minted.data.guestLink.token)}`);
  assert.equal(guest.data.seatGranted, false);
  assert.equal(guest.data.title.length > 0, true);
  const after = await call("session");
  assert.equal(after.data.role, undefined);
  await call("doc?id=sample", { status: 401 });
  await call("list", { status: 401 });
  await call("collaboration?id=sample", { status: 401 });
});
