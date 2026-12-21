import assert from "node:assert/strict";
import test from "node:test";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { create } from "../src/server/state.js";
import { createHandler } from "../src/server/server.js";
import { starterMsa } from "../src/domain/playbook.js";
import {
  canvasMissingTerms,
  clauseDisplay,
  companyProfile,
  decidePlan,
  draftingContext,
  draftingContracts,
  draftingPeople,
  filterMentions,
  insertMention,
  jurisdictionChip,
  mentionQuery,
  openDraftChanges,
  parseDraftingIntent,
} from "../src/domain/drafting.js";

test("drafting context uses recorded matter fields and never invents market or dispute facts", () => {
  const doc = create("sample");
  doc.settings = {
    ...doc.settings,
    jurisdiction: "New York",
    clientName: "Northstar Labs, Inc.",
    providerName: "Meridian Studio LLC",
  };
  const context = draftingContext(doc);
  assert.equal(context.locale, "EN-US");
  assert.equal(context.jurisdiction, "New York");
  assert.equal(context.companyProfile, "Northstar Labs, Inc. · Meridian Studio LLC");
  assert.equal(context.lifecycleLabel, "Draft");
  assert.equal(context.currentlyWith, "Internal");
  assert.doesNotMatch(JSON.stringify(context), /market|ROI|dispute|%/i);
  assert.equal(jurisdictionChip({ settings: {} }), "Not recorded");
  assert.equal(companyProfile({ settings: {} }), "Not recorded");
});

test("open draft changes stay in document order and clean view keeps accepted text", () => {
  const doc = create("sample");
  const payment = doc.clauses.find((clause) => /fifteen \(15\) days/.test(clause.text));
  doc.changes = [
    {
      id: "later",
      clauseId: doc.clauses.at(-2).id,
      status: "proposed",
      before: "b",
      after: "B",
    },
    {
      id: "pay",
      clauseId: payment.id,
      status: "tracked",
      before: payment.text,
      after: payment.text.replace("fifteen (15)", "thirty (30)"),
    },
    { id: "done", clauseId: payment.id, status: "accepted", before: "x", after: "y" },
  ];
  const open = openDraftChanges(doc);
  assert.deepEqual(open.map((change) => change.id), ["pay", "later"]);
  assert.equal(clauseDisplay(doc, payment, "clean").text, payment.text);
  assert.match(clauseDisplay(doc, payment, "tracked").text, /thirty \(30\)/);
});

test("slash and at-mentions resolve against workspace contracts and people", () => {
  const typed = "Compare /exam and ask @May";
  const slash = mentionQuery("Compare /exam", 13);
  assert.equal(slash.trigger, "/");
  assert.equal(slash.query, "exam");
  const at = mentionQuery(typed, typed.length);
  assert.equal(at.trigger, "@");
  assert.equal(at.query, "May");
  const partial = mentionQuery("Ask @May", 8);
  assert.equal(insertMention("Ask @May", partial, "Maya Chen"), "Ask @Maya Chen ");
  const contracts = draftingContracts([
    { id: "demo-exam-hosting", title: "Exam Hosting MSA", owner: "Maya Chen" },
    { id: "sample", title: "Master Services Agreement" },
  ]);
  assert.deepEqual(
    filterMentions(contracts, "exam", ["title", "id"]).map((row) => row.id),
    ["demo-exam-hosting"],
  );
  const people = draftingPeople({
    actor: "Alex Morgan",
    owner: "Maya Chen",
    owners: ["Maya Chen", "Samira Patel"],
    presence: [{ name: "Alex Morgan" }],
  });
  assert.deepEqual(people.map((row) => row.name), ["Alex Morgan", "Maya Chen", "Samira Patel"]);
});

test("copilot intents stay deterministic and rewrite remains the default drafting action", () => {
  assert.equal(parseDraftingIntent("What is the liability cap?").kind, "ask");
  assert.equal(parseDraftingIntent("Draft an internal comment").kind, "comment");
  assert.equal(parseDraftingIntent("Insert missing payment clause").kind, "insert");
  assert.equal(parseDraftingIntent("Make this mutual").kind, "rewrite");
  assert.equal(parseDraftingIntent("Make this mutual").instruction, "Make this mutual");
  const doc = create("sample");
  const missing = canvasMissingTerms(doc, starterMsa());
  assert.ok(Array.isArray(missing));
  assert.ok(missing.every((row) => row.ruleId && row.insertion));
});

test("accept and reject plans follow Quill proposal and tracked states", () => {
  assert.deepEqual(decidePlan({ id: "p", status: "proposed" }, "accept"), [
    { type: "decide", ids: ["p"], status: "tracked" },
    { type: "decide", ids: ["p"], status: "accepted" },
  ]);
  assert.deepEqual(decidePlan({ id: "t", status: "tracked" }, "reject"), [
    { type: "decide", ids: ["t"], status: "rejected" },
  ]);
  assert.deepEqual(decidePlan({ id: "p", status: "proposed" }, "reject"), [
    { type: "decide", ids: ["p"], status: "dismissed" },
  ]);
});

test("GET /api/drafting returns recorded context with AI off", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-drafting-"));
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
  const data = await (await fetch(`http://127.0.0.1:${server.address().port}/api/drafting?id=sample`)).json();
  assert.equal(data.id, "sample");
  assert.equal(data.context.locale, "EN-US");
  assert.equal(data.context.jurisdiction, "New York");
  assert.equal(data.context.lifecycleLabel, "Draft");
  assert.equal(data.context.currentlyWith, "Internal");
  assert.equal(data.ai.enabled, false);
  assert.equal(data.ai.drafting, false);
  assert.ok(Array.isArray(data.people) && data.people.length);
  assert.ok(Array.isArray(data.contracts) && data.contracts.some((row) => row.id === "sample"));
  assert.doesNotMatch(JSON.stringify(data), /market standard|ROI|dispute history/i);
});
