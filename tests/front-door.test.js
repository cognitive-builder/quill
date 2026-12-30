import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  applyCitedAiTriage,
  buildFrontDoorView,
  buildReviewKanban,
  evaluateTriage,
  seedFrontDoorPackets,
} from "../src/domain/front-door.js";
import { createHandler } from "../src/server/server.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { Workspace } from "../src/server/access.js";

const packets = seedFrontDoorPackets(new Date("2026-12-29T17:00:00Z"));
const contract = packets.find((packet) => packet.id === "pkt-halvorsen-msa");
const invoice = packets.find((packet) => packet.id === "pkt-northstar-renewal-invoice");
const questionnaire = packets.find((packet) => packet.id === "pkt-linden-questionnaire");

test("deterministic Front Door rules create a review for an attached contract and skip renewal invoices", () => {
  const created = evaluateTriage(contract);
  assert.equal(created.action, "create_review");
  assert.equal(created.ruleId, "create-review-if-contract-attached");
  assert.equal(created.aiUsed, false);
  assert.equal(created.citations[0].quote, "MASTER SERVICES AGREEMENT");

  const skipped = evaluateTriage(invoice);
  assert.equal(skipped.action, "skip");
  assert.equal(skipped.ruleId, "skip-automated-renewal-invoices");
  assert.match(skipped.citations[0].quote, /renewal invoice/i);

  const unmatched = evaluateTriage(questionnaire);
  assert.equal(unmatched.action, "needs_human_review");
  assert.equal(unmatched.ruleId, null);
});

test("cited AI triage keeps a packet quote and drops unverified suggestions", () => {
  const cited = applyCitedAiTriage(questionnaire, {
    action: "create_review",
    quote: "vendor security questionnaire",
    reason: "The requester asked counsel to review the questionnaire.",
  });
  assert.equal(cited.action, "create_review");
  assert.equal(cited.aiUsed, true);
  assert.equal(cited.citations[0].quote, "vendor security questionnaire");
  assert.equal(applyCitedAiTriage(questionnaire, { action: "skip", quote: "not in this packet" }), null);
});

test("Kanban columns use recorded lifecycle and Currently with, including Agents working", () => {
  const kanban = buildReviewKanban([
    { id: "a", title: "Needs counsel", owner: "Maya Chen", lifecycle: { state: "internal_review", ballInCourt: "internal" } },
    { id: "b", title: "First pass", owner: "Alex Morgan", lifecycle: { state: "internal_review", ballInCourt: "agents" } },
    { id: "c", title: "With counterparty", owner: "Priya Nair", lifecycle: { state: "counterparty_review", ballInCourt: "external" } },
    { id: "d", title: "Active MSA", owner: "Maya Chen", lifecycle: { state: "active", ballInCourt: "none" } },
  ]);
  assert.equal(kanban.agentsWorking, 1);
  assert.equal(kanban.columns.find((column) => column.id === "needs_human_review").items[0].id, "a");
  assert.equal(kanban.columns.find((column) => column.id === "agents_working").items[0].currentlyWith, "Agents");
  assert.equal(kanban.columns.find((column) => column.id === "waiting_on_others").items[0].id, "c");
  assert.equal(kanban.activeCount, 3);
});

test("demo Front Door inbox, created intake tasks, and Kanban stay deterministic with AI unset", () => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-front-door-demo-"));
  try {
    const store = new Workspace({ folder });
    seedDemoWorkspace(store, new Date("2026-12-29T17:00:00Z"));
    const view = buildFrontDoorView({
      packets: store.readCollection("front-door-packets"),
      sessions: store.readCollection("workflow-sessions"),
      docs: [...store.documents()],
    });
    assert.equal(view.inbox.length, 3);
    assert.ok(view.created.length >= 1);
    assert.equal(view.skipped.length, 0);
    assert.ok(view.counts.agentsWorking >= 1);
    assert.ok(view.kanban.columns.some((column) => column.id === "needs_human_review"));
    assert.match(view.aiPolicy, /QUILL_AI_KEY unset/);
  } finally {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("HTTP Front Door triage creates a review, skips an invoice, and leaves unmatched packets for counsel", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-front-door-http-"));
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
  const postJson = async (body) => {
    const res = await fetch(`${base}/api/front-door`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.ok, true, data.error);
    return data;
  };

  const before = await getJson("/api/front-door");
  assert.equal(before.aiAvailable, false);
  assert.ok(before.inbox.some((packet) => packet.id === "pkt-halvorsen-msa"));
  const applied = await postJson({ type: "triage_all" });
  const view = applied.view;
  const created = view.created.find((packet) => packet.id === "pkt-halvorsen-msa");
  const skipped = view.skipped.find((packet) => packet.id === "pkt-northstar-renewal-invoice");
  assert.ok(created?.linkedReviewId);
  assert.equal(skipped.status, "skipped");
  assert.ok(view.inbox.some((packet) => packet.id === "pkt-linden-questionnaire"));
  const doc = await getJson(`/api/doc?id=${created.linkedReviewId}`);
  assert.equal(doc.lifecycle.state, "internal_review");
  assert.match(doc.clauses.map((clause) => clause.text).join("\n"), /Halvorsen Analytics/);

  const decided = await postJson({ type: "decide", packetId: "pkt-linden-questionnaire", action: "create_review" });
  assert.ok(decided.view.created.some((packet) => packet.id === "pkt-linden-questionnaire" && packet.linkedReviewId));
});
