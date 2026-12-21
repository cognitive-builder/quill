import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { defaults, sample } from "../src/domain/review.js";
import { createHandler } from "../src/server/server.js";
import { readDocx } from "../src/domain/docx.js";
import { evaluatePlaybook, starterMsa, validatePlaybook } from "../src/domain/playbook.js";
import {
  decorateLibraryBook,
  exportPlaybookDocx,
  exportPlaybookJson,
  importPlaybook,
  playbookExportDoc,
  playbookVisibleInScope,
  readPlaybookUpload,
} from "../src/domain/playbook-import.js";

const labeled = `Client MSA Word Playbook
Paper: Third-Party Paper

Rule: Payment terms
Instruction: Check invoice payment timing against the imported positions.
Standard: forty-five (45) days
Fallback 1: thirty (30) days
Fallback 2: thirty (30) days with a late fee cap
Walk-away: fifteen (15) days
Approver: Reviewer
Priority: High
`;

test("deterministic import extracts a labeled Word playbook with AI off", () => {
  const draft = importPlaybook({ name: "Client MSA Word Playbook", text: labeled });
  assert.equal(draft.draft, true);
  assert.equal(draft.ai, false);
  assert.equal(draft.deterministic, true);
  assert.equal(draft.sourceKind, "word_playbook");
  assert.equal(draft.paper, "third_party");
  assert.equal(draft.rules.length, 1);
  assert.equal(draft.rules[0].preferred, "forty-five (45) days");
  assert.equal(draft.rules[0].fallback, "thirty (30) days");
  assert.deepEqual(draft.rules[0].unacceptable, ["fifteen (15) days"]);
  assert.equal(draft.rules[0].ladder.fallback_2.modelWording, "thirty (30) days with a late fee cap");
  assert.equal(draft.review.grounded, true);
  assert.doesNotMatch(JSON.stringify(draft), /market standard|typical market/i);
});

test("annotated templates and gold-standard agreements import without AI", () => {
  const annotated = importPlaybook({
    name: "Annotated payment template",
    text: "Payment\nClient shall pay invoices within thirty (30) days. [Preferred: thirty (30) days] [Fallback: twenty (20) days] [Walk-away: fifteen (15) days]",
    clauses: [
      { id: "h1", kind: "heading", text: "Payment" },
      {
        id: "p1",
        kind: "p",
        text: "Client shall pay invoices within thirty (30) days. [Preferred: thirty (30) days] [Fallback: twenty (20) days] [Walk-away: fifteen (15) days]",
      },
    ],
  });
  assert.equal(annotated.sourceKind, "annotated_template");
  assert.equal(annotated.rules[0].preferred, "thirty (30) days");
  assert.equal(annotated.rules[0].fallback, "twenty (20) days");

  const gold = importPlaybook({
    name: "Gold MSA",
    clauses: sample().clauses,
    text: sample().clauses.map((clause) => clause.text).join("\n"),
  });
  assert.equal(gold.sourceKind, "gold_standard");
  assert.ok(gold.rules.length >= 8);
  const payment = gold.rules.find((rule) => /payment/i.test(rule.name));
  assert.ok(payment);
  assert.match(payment.preferred, /fifteen \(15\) days/);
  const ran = evaluatePlaybook(sample(), validatePlaybook({ ...gold, kind: "custom" }));
  assert.ok(ran.some((row) => row.outcome === "Passed"));
});

test("JSON and DOCX exports round-trip through deterministic import", async () => {
  const source = importPlaybook({ name: "Client MSA Word Playbook", text: labeled });
  const json = exportPlaybookJson(source, { owner: "Alex Morgan" });
  assert.match(json.privilege.header, /PRIVILEGED AND CONFIDENTIAL/);
  const fromJson = importPlaybook({ name: json.name, json });
  assert.equal(fromJson.sourceKind, "json");
  assert.equal(fromJson.rules[0].preferred, "forty-five (45) days");

  const bytes = await exportPlaybookDocx(source);
  const parsed = await readDocx(bytes, "playbook.docx");
  const fromDocx = importPlaybook({
    name: parsed.title,
    text: parsed.clauses.map((clause) => clause.text).join("\n"),
    clauses: parsed.clauses,
    comments: parsed.comments,
  });
  assert.equal(fromDocx.sourceKind, "word_playbook");
  assert.equal(fromDocx.rules[0].preferred, "forty-five (45) days");
  assert.equal(fromDocx.rules[0].fallback, "thirty (30) days");
  assert.match(playbookExportDoc(source).clauses.map((clause) => clause.text).join("\n"), /Walk-away: fifteen \(15\) days/);
});

test("library scopes and badges stay on workspace facts", () => {
  const starter = decorateLibraryBook(
    { id: "starter:msa", name: "MSA starter", version: 1, starter: true, author: "Quill", playbook: starterMsa() },
    "Alex Morgan",
  );
  assert.equal(starter.library, "starters");
  assert.equal(starter.paperLabel, "Third-Party Paper");
  assert.equal(playbookVisibleInScope(starter, "starters", "Alex Morgan"), true);
  assert.equal(playbookVisibleInScope(starter, "mine", "Alex Morgan"), false);

  const mine = decorateLibraryBook(
    {
      id: "mine-1",
      name: "Mine",
      version: 1,
      starter: false,
      author: "Alex Morgan",
      createdAt: "2026-12-01T00:00:00.000Z",
      playbook: validatePlaybook({ name: "Mine", kind: "custom", paper: "our_paper", rules: starterMsa().rules.slice(0, 1) }),
    },
    "Alex Morgan",
  );
  assert.equal(mine.library, "mine");
  assert.equal(mine.paperLabel, "Our Paper");
  assert.equal(playbookVisibleInScope(mine, "mine", "Alex Morgan"), true);
  assert.equal(playbookVisibleInScope(mine, "shared", "Alex Morgan"), true);
  const hidden = decorateLibraryBook(
    {
      id: "private-1",
      name: "Private",
      version: 1,
      starter: false,
      author: "Alex Morgan",
      authorUsername: "alex",
      playbook: validatePlaybook({
        name: "Private",
        kind: "custom",
        visibility: "private",
        rules: starterMsa().rules.slice(0, 1),
      }),
    },
    "Alex Morgan",
    "alex",
  );
  assert.equal(playbookVisibleInScope(hidden, "private", "Alex Morgan", "alex"), true);
  assert.equal(playbookVisibleInScope(hidden, "shared", "Alex Morgan", "alex"), false);
  assert.equal(playbookVisibleInScope(hidden, "mine", "Someone Else", "alex"), true);
});

function options(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-playbook-import-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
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
  const call = async (route, body, status = 200) => {
    const res = await fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  return { call };
}

test("HTTP import works with AI off and stays inert until saved", async (t) => {
  const { call } = await serve(t, options(t));
  assert.equal((await call("ai")).enabled, false);
  await call("playbooks/generate?id=sample", { text: labeled, name: "Nope" }, 400);
  const before = await call("doc");
  const draft = await call("playbooks/import?id=sample", { text: labeled, name: "Client MSA Word Playbook" });
  assert.equal(draft.draft, true);
  assert.equal(draft.deterministic, true);
  const afterImport = await call("doc");
  assert.equal(afterImport.revision, before.revision);
  const saved = await call("action?id=sample", {
    author: "Alex Morgan",
    action: {
      type: "policy",
      expectedRevision: afterImport.revision,
      name: draft.name,
      settings: { ...defaults, playbook: { ...draft, name: draft.name } },
    },
  });
  const listed = await call("playbooks");
  const book = listed.find((item) => item.id === saved.policies.at(-1).id);
  assert.equal(book.paperLabel, "Third-Party Paper");
  assert.equal(book.kindLabel, "MSA");
  assert.equal(book.owner, "Alex Morgan");
  assert.ok(book.approvedAt);
  assert.equal(book.history.rules[draft.rules[0].id].offStandardPct, null);
  const ran = await call("action?id=sample", {
    author: "Alex Morgan",
    action: {
      type: "run",
      expectedRevision: saved.revision,
      settings: { ...defaults, playbookId: book.id },
    },
  });
  assert.ok(ran.rules.some((row) => row.ruleId === draft.rules[0].id));
});

test("example Word playbook text file imports", async () => {
  const text = await readFile(new URL("../examples/word-playbook.txt", import.meta.url), "utf8");
  const upload = await readPlaybookUpload({ name: "word-playbook", text });
  const draft = importPlaybook(upload);
  assert.equal(draft.rules.length, 3);
  assert.equal(draft.kind, "msa");
});
