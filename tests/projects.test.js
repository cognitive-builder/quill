import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { create, update } from "../src/server/state.js";
import { fakeProvider } from "../src/domain/model.js";
import { createHandler } from "../src/server/server.js";
import { Workspace } from "../src/server/access.js";
import { lookupPrecedent, PRECEDENT_LABEL, precedentLabelSafe } from "../src/domain/precedent.js";
import { definedTerms, locateAttachmentCitation } from "../src/domain/projects.js";
import { defaults } from "../src/domain/review.js";

const TERM_SHEET =
  "Northstar term sheet. Fees are invoiced monthly. The liability cap equals fees paid in the prior three months. TERM_SHEET_CITATION_OK.";

function options(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-projects-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
    ...extra,
  };
}

async function serve(t, config) {
  const handler = createHandler(config);
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const request = (route, cookie, body) =>
    fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(cookie && { cookie }),
      },
      body: body && JSON.stringify(body),
    });
  const call = async (route, body, status = 200, cookie) => {
    const res = await request(route, cookie, body);
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  return { call, request, folder: config.folder };
}

test("precedent lookup stays inside the provided matters and uses the workspace label", () => {
  const sample = create("sample");
  const other = create("other-matter");
  other.matter = "Other workspace matter";
  const found = lookupPrecedent(sample.clauses.find((clause) => clause.id === "p2").text, [sample, other], {
    excludeId: "sample",
  });
  assert.equal(found.label, PRECEDENT_LABEL);
  assert.ok(found.results.length);
  assert.ok(found.results.every((row) => row.matterId === "other-matter"));
  assert.ok(found.results.every((row) => row.label === PRECEDENT_LABEL));
  assert.ok(precedentLabelSafe(found.label));
  assert.ok(found.results.every((row) => precedentLabelSafe(row.label) && precedentLabelSafe(row.matter)));
  const isolated = lookupPrecedent("fees paid in the prior three months", [sample], { excludeId: "none" });
  assert.ok(isolated.results.every((row) => row.matterId === "sample"));
});

test("defined terms and attachment citations verify against source text", () => {
  const doc = create("sample");
  const terms = definedTerms(doc);
  assert.ok(terms.some((item) => /agreement/i.test(item.term)));
  const citation = locateAttachmentCitation(
    [{ id: "att-1", name: "term-sheet.docx", text: TERM_SHEET }],
    { id: "att-1", start: 0, end: 18, quote: TERM_SHEET.slice(0, 18) },
  );
  assert.equal(citation.quote, TERM_SHEET.slice(0, 18));
  assert.equal(
    locateAttachmentCitation([{ id: "att-1", name: "term-sheet.docx", text: TERM_SHEET }], {
      id: "att-1",
      start: 0,
      end: 4,
      quote: "nope",
    }),
    null,
  );
});

test("project attach, cited first pass, AI off desk, and usage metadata", async (t) => {
  const config = options(t, { ai: { provider: fakeProvider() } });
  const { call, folder } = await serve(t, config);
  const created = await call("projects?id=sample", {
    type: "create",
    name: "Northstar matter",
    instructions: "Net 45",
    reviewId: "sample",
  });
  assert.equal(created.project.name, "Northstar matter");
  const attached = await call("projects?id=sample", {
    type: "attach",
    projectId: created.project.id,
    name: "term-sheet.docx",
    text: TERM_SHEET,
  });
  assert.equal(attached.attachments[0].name, "term-sheet.docx");
  const readable = await call("project?id=sample");
  assert.equal(readable.attachments[0].text, TERM_SHEET);
  const before = await call("doc");
  const offline = await call("action?id=sample", {
    author: "Alex",
    action: { type: "run", expectedRevision: before.revision, settings: { ...defaults, ...before.settings } },
  });
  assert.equal(offline.changes.filter((change) => change.source === "playbook" && change.status === "proposed").length, 6);
  assert.equal(offline.changes.filter((change) => change.source === "ai").length, 0);
  assert.equal((await call("project?id=sample")).attachments[0].text, TERM_SHEET);
  await call("ai", { enabled: true });
  const online = await call("first-pass?id=sample", {
    author: "Alex",
    expectedRevision: offline.revision,
    settings: offline.settings,
  });
  const extra = online.changes.find((change) => change.source === "ai" && change.status === "proposed");
  assert.ok(extra);
  assert.equal(extra.attachment.name, "term-sheet.docx");
  assert.equal(
    TERM_SHEET.slice(extra.attachment.start, extra.attachment.end),
    extra.attachment.quote,
  );
  assert.match(extra.reason, /term-sheet\.docx/);
  assert.doesNotMatch(JSON.stringify(extra.attachment), /market|industry standard/i);
  const status = await call("ai");
  assert.ok(status.usage.some((entry) => entry.action === "AI first pass" && entry.documentId === "sample"));
  assert.ok(status.usage.every((entry) => !("text" in entry) && !("question" in entry) && !("prompt" in entry)));
  const usageFile = fs.readFileSync(path.join(folder, "ai.usage"), "utf8");
  assert.doesNotMatch(usageFile, /TERM_SHEET_CITATION_OK|liability cap|Net 45/);
  const listed = await call("list");
  assert.ok(listed.every((item) => item.id && item.title));
});

test("precedent lookup returns only matters in this data folder", async (t) => {
  const first = options(t, { ai: { provider: fakeProvider() } });
  const second = options(t, { ai: { provider: fakeProvider() } });
  const a = await serve(t, first);
  const b = await serve(t, second);
  const copy = await b.call("action?id=sample", {
    author: "Alex",
    action: { type: "sample", expectedRevision: 1 },
  });
  assert.ok(copy.id);
  const found = await a.call("precedent?id=sample&clauseId=p2");
  assert.equal(found.label, PRECEDENT_LABEL);
  assert.ok(found.results.every((row) => row.matterId !== copy.id));
  const localCopy = await a.call("action?id=sample", {
    author: "Alex",
    action: { type: "sample", expectedRevision: 1 },
  });
  const again = await a.call("precedent?id=sample&clauseId=p2");
  assert.ok(again.results.some((row) => row.matterId === localCopy.id));
  assert.ok(again.results.every((row) => precedentLabelSafe(row.label)));
  assert.doesNotMatch(JSON.stringify(again), /"label":"Market|"market benchmark"/i);
});

test("retention delete removes project files with the review", async (t) => {
  const owner = {
    username: "alex",
    name: "Alex Morgan",
    password: "owner test password",
    role: "owner",
  };
  const config = { ...options(t), protectedMode: true };
  await Workspace.init(config, owner);
  const handler = createHandler(config);
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const login = await fetch(base + "login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: owner.username, password: owner.password }),
  });
  const cookie = login.headers.get("set-cookie").split(";")[0];
  const call = async (route, body, status = 200) => {
    const res = await fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", cookie },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  const copy = await call("action?id=sample", {
    author: owner.name,
    action: { type: "sample", expectedRevision: 1 },
  });
  const created = await call(`projects?id=${copy.id}`, {
    type: "create",
    name: "Retention matter",
    instructions: "Keep files with the review.",
    reviewId: copy.id,
  });
  await call(`projects?id=${copy.id}`, {
    type: "attach",
    projectId: created.project.id,
    name: "deal.txt",
    text: "Retention attachment text.",
  });
  const projectFile = path.join(config.folder, `project-${created.project.id}.enc`);
  const attachFile = path.join(
    config.folder,
    `attach-${created.project.id}-${(await call(`project?id=${copy.id}`)).attachments[0].id}.enc`,
  );
  assert.equal(fs.existsSync(projectFile), true);
  assert.equal(fs.existsSync(attachFile), true);
  await call("access", { type: "delete", id: copy.id });
  assert.equal(fs.existsSync(projectFile), false);
  assert.equal(fs.existsSync(attachFile), false);
  await call(`doc?id=${copy.id}`, null, 404);
  const leftover = await call("precedent?id=sample&clauseId=p2");
  assert.ok(leftover.results.every((row) => row.matterId !== copy.id));
});

test("linked project is shared by review id for Word and web", async (t) => {
  const { call } = await serve(t, options(t));
  const created = await call("projects?id=sample", {
    type: "create",
    name: "Shared matter",
    instructions: "Use the attached term sheet.",
    reviewId: "sample",
  });
  await call("projects?id=sample", {
    type: "attach",
    projectId: created.project.id,
    name: "term-sheet.docx",
    text: TERM_SHEET,
  });
  const web = await call("project?id=sample");
  const pane = await call("projects?reviewId=sample");
  assert.equal(web.id, created.project.id);
  assert.equal(pane.id, web.id);
  assert.equal(pane.attachments[0].text, TERM_SHEET);
  const doc = await call("doc");
  assert.equal(doc.settings.projectId, created.project.id);
});
