import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  buildSurfacesView,
  confirmApprovalCard,
  confirmDraftReply,
  createDraftReply,
  exampleFileName,
  listOpenApprovals,
  readSurfaces,
  seedDemoSurfaces,
  wrapApprovalCard,
} from "../src/domain/surfaces.js";
import { createHandler } from "../src/server/server.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { Workspace } from "../src/server/access.js";

test("demo mailbox and drive catalog stays deterministic with AI unset", () => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-surfaces-demo-"));
  try {
    const store = new Workspace({ folder });
    seedDemoWorkspace(store, new Date("2026-12-29T17:00:00Z"));
    const state = readSurfaces(store.readCollection("surfaces", null), { demo: true });
    const view = buildSurfacesView(state, { docs: [...store.documents()], env: {}, aiEnabled: false });
    assert.equal(view.mail.length, 2);
    assert.equal(view.drive.length, 2);
    assert.ok(view.mail.some((item) => item.fileName === "intake-order-form.pdf"));
    assert.ok(view.mail.some((item) => item.fileName === "Aster Grove revisions.docx"));
    assert.match(view.archival, /does not archive/);
    assert.match(view.aiPolicy, /QUILL_AI_KEY unset/);
    assert.equal(view.mailboxSendReady, false);
    assert.equal(view.chatSendReady, false);
    assert.ok(view.approvals.length >= 1);
  } finally {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("draft replies stay unsent until confirm, and confirm still does not dispatch", () => {
  const state = seedDemoSurfaces(new Date("2026-12-29T17:00:00Z"));
  const drafted = createDraftReply(state, "mail-gmail-order", { now: new Date("2026-12-29T18:00:00Z") });
  assert.equal(drafted.reply.status, "draft");
  assert.equal(drafted.reply.dispatched, false);
  assert.match(drafted.reply.subject, /^Re:/);
  const confirmed = confirmDraftReply(drafted.state, drafted.reply.id, {
    credentials: false,
    now: new Date("2026-12-29T18:05:00Z"),
  });
  assert.equal(confirmed.reply.status, "confirmed");
  assert.equal(confirmed.reply.dispatched, false);
  assert.match(confirmed.reply.dispatchNote, /did not send/);
});

test("Slack and Teams cards wrap a signed approval record and stay unposted", () => {
  const approvals = listOpenApprovals([
    {
      id: "demo-insights",
      title: "Insights Platform",
      approvals: [{ id: "apr-1", status: "pending", approverLabel: "Legal Manager", assignee: "Alex Morgan" }],
    },
  ]);
  assert.equal(approvals[0].stepId, "apr-1");
  const card = wrapApprovalCard({
    channel: "slack",
    approval: approvals[0],
    signedPath: "/?view=approve&token=abc.def",
    now: new Date("2026-12-29T18:00:00Z"),
  });
  assert.equal(card.channel, "slack");
  assert.match(card.signedPath, /token=/);
  const confirmed = confirmApprovalCard({ cards: [card] }, card.id, { credentials: false });
  assert.equal(confirmed.card.dispatched, false);
  assert.match(confirmed.card.dispatchNote, /did not post/);
});

test("example files reject path traversal", () => {
  assert.equal(exampleFileName({ exampleFile: "original.docx" }), "original.docx");
  assert.throws(() => exampleFileName({ exampleFile: "../secret.docx" }), /PDF or DOCX/);
});

test("HTTP ingest opens PDF preview and DOCX review, and cards wrap signed approvals", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-surfaces-http-"));
  const handler = createHandler({ folder, demo: true });
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const getJson = async (url) => {
    const res = await fetch(`${base}${url}`);
    const body = await res.json();
    assert.equal(res.ok, true, body.error);
    return body;
  };
  const postJson = async (body, status = 200) => {
    const res = await fetch(`${base}/api/surfaces`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error);
    return data;
  };

  const before = await getJson("/api/surfaces");
  assert.equal(before.aiEnabled, false);
  assert.ok(before.connections.every((row) => row.connected));
  assert.match(before.dispatchPolicy, /does not send mail or chat/);

  const pdf = await postJson({ type: "ingest", itemId: "mail-gmail-order" });
  assert.equal(pdf.kind, "pdf");
  assert.equal(pdf.preview.sourceFormat, "pdf");
  assert.ok(pdf.preview.clauses.length > 0);
  assert.equal(pdf.preview.steps.at(-1).id, "confirm");

  const docx = await postJson({ type: "ingest", itemId: "mail-outlook-aster" });
  assert.equal(docx.kind, "docx");
  assert.ok(docx.doc.id);
  assert.match(docx.doc.clauses.map((clause) => clause.text).join("\n"), /Aster Grove|revision/i);

  const drafted = await postJson({ type: "draft_reply", itemId: "mail-gmail-order" });
  assert.equal(drafted.reply.status, "draft");
  assert.equal(drafted.reply.dispatched, false);
  const confirmed = await postJson({ type: "confirm_reply", replyId: drafted.reply.id });
  assert.equal(confirmed.reply.status, "confirmed");
  assert.equal(confirmed.reply.dispatched, false);

  const approval = before.approvals[0];
  assert.ok(approval);
  const card = await postJson({
    type: "prepare_card",
    docId: approval.docId,
    stepId: approval.stepId,
    channel: "teams",
  });
  assert.equal(card.card.channel, "teams");
  assert.match(card.card.signedPath, /view=approve&token=/);
  const posted = await postJson({ type: "confirm_card", cardId: card.card.id });
  assert.equal(posted.card.status, "confirmed");
  assert.equal(posted.card.dispatched, false);

  const catalog = await getJson("/api/v1");
  assert.doesNotMatch(JSON.stringify(catalog), /Slack|Teams|procurement/i);
  assert.ok(catalog.endpoints.some((row) => row.path === "/api/v1/crm"));
});
