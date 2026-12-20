import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { analyze, defaults, mergeFirstPass, sample } from "../src/domain/review.js";
import { create, update } from "../src/server/state.js";
import { fakeProvider } from "../src/domain/model.js";
import { collectFirstPass, firstPassPayload } from "../src/domain/firstpass.js";
import { createHandler } from "../src/server/server.js";
import { FIRST_PASS_VERSION } from "../src/domain/prompts.js";

const act = (doc, action) => update(doc, { expectedRevision: doc.revision, ...action }, "Test reviewer");
const proposals = (doc) => doc.changes.filter((change) => change.status === "proposed");
const playbook = (doc) => proposals(doc).filter((change) => change.source === "playbook");
const ai = (doc) => proposals(doc).filter((change) => change.source === "ai");

const finding = (clause, extra = {}) => ({
  clauseId: clause.id,
  start: 0,
  end: clause.text.length,
  quote: clause.text,
  after: `${clause.text} Any change in scope must be agreed in writing.`,
  reason: "Scope changes should be recorded in a signed writing.",
  priority: "Medium",
  title: "Require written scope changes",
  promptVersion: FIRST_PASS_VERSION,
  ...extra,
});

test("AI off keeps the sample MSA playbook baseline", () => {
  const doc = create("sample");
  const results = analyze(sample(), defaults);
  assert.equal(results.filter((row) => row.outcome === "Flagged").length, 6);
  assert.equal(results.filter((row) => row.outcome === "Passed").length, 2);
  assert.equal(playbook(doc).length, 6);
  assert.equal(ai(doc).length, 0);
  const rerun = act(doc, { type: "run", settings: defaults });
  assert.equal(playbook(rerun).length, 6);
  assert.equal(ai(rerun).length, 0);
  assert.deepEqual(
    rerun.rules.filter((row) => row.outcome === "Passed").map((row) => row.clauseId).sort(),
    ["p10", "p9"],
  );
});

test("valid AI findings add proposals without dropping regex hits or Passed matches", () => {
  const doc = create("sample");
  const intro = doc.clauses.find((clause) => clause.id === "intro");
  const next = act(doc, {
    type: "run",
    settings: defaults,
    aiFindings: [finding(intro), finding(doc.clauses.find((clause) => clause.id === "p9"))],
  });
  assert.equal(playbook(next).length, 6);
  assert.equal(ai(next).length, 1);
  assert.equal(ai(next)[0].clauseId, "intro");
  assert.equal(ai(next)[0].promptVersion, FIRST_PASS_VERSION);
  assert.equal(next.rules.find((row) => row.clauseId === "p9" && row.ruleId === "law").outcome, "Passed");
  const clause = next.clauses.find((row) => row.id === "intro");
  const evidence = ai(next)[0].evidence;
  assert.equal(clause.text.slice(evidence.start, evidence.end), evidence.quote);
});

test("invalid AI spans become Needs review and never become proposals", () => {
  const doc = create("sample");
  const intro = doc.clauses.find((clause) => clause.id === "intro");
  const next = act(doc, {
    type: "run",
    settings: defaults,
    aiFindings: [finding(intro, { quote: "not in this contract" })],
  });
  assert.equal(ai(next).length, 0);
  const review = next.rules.find((row) => row.source === "ai" && row.clauseId === "intro");
  assert.equal(review.outcome, "Needs review");
  assert.equal(playbook(next).length, 6);
});

test("a second AI finding on one paragraph stays blocked until the first is resolved", () => {
  const doc = create("sample");
  const intro = doc.clauses.find((clause) => clause.id === "intro");
  const next = act(doc, {
    type: "run",
    settings: defaults,
    aiFindings: [
      finding(intro),
      finding(intro, {
        after: `${intro.text} Scope changes require written approval from both parties.`,
        title: "Require dual approval for scope changes",
      }),
    ],
  });
  const rows = next.rules.filter((row) => row.source === "ai" && row.clauseId === "intro");
  assert.equal(ai(next).filter((change) => change.clauseId === "intro").length, 1);
  assert.equal(rows.filter((row) => row.outcome === "Flagged").length, 1);
  assert.equal(rows.filter((row) => row.outcome === "Pending").length, 1);
});

test("edit-before-track changes after and keeps evidence against current before", () => {
  const doc = create("sample");
  const intro = doc.clauses.find((clause) => clause.id === "intro");
  const reviewed = act(doc, { type: "run", settings: defaults, aiFindings: [finding(intro)] });
  const proposal = ai(reviewed)[0];
  const editedAfter = `${intro.text} Scope changes must be agreed in a signed writing.`;
  const edited = act(reviewed, {
    type: "propose",
    id: proposal.id,
    clauseId: "intro",
    after: editedAfter,
  });
  const change = edited.changes.find((row) => row.id === proposal.id);
  assert.equal(change.after, editedAfter);
  assert.equal(change.before, intro.text);
  assert.equal(change.source, "manual");
  assert.equal(change.origin, "ai");
  assert.equal(change.evidence.quote, proposal.evidence.quote);
  assert.equal(intro.text.slice(change.evidence.start, change.evidence.end), change.evidence.quote);
  const tracked = act(edited, { type: "decide", ids: [change.id], status: "tracked" });
  assert.equal(tracked.changes.find((row) => row.id === change.id).status, "tracked");
  const rerun = act(tracked, { type: "run", settings: defaults, aiFindings: [finding(intro)] });
  assert.equal(rerun.changes.find((row) => row.id === change.id).after, editedAfter);
});

test("nativeOnly paragraphs stay Word-only and high-priority AI findings follow approval routing", () => {
  const text = "Recipient shall not disclose Confidential Information for five years.";
  const opened = create("nda", {
    title: "NDA",
    clauses: [{ id: "p1", kind: "p", text, nativeOnly: true }],
  });
  const reviewed = act(opened, {
    type: "run",
    settings: defaults,
    aiFindings: [finding(opened.clauses[0], { after: `${text} The Recipient may share it with counsel.` })],
  });
  assert.equal(proposals(reviewed).length, 0);
  assert.equal(reviewed.rules.find((row) => row.source === "ai").outcome, "Needs review");
  assert.equal(reviewed.comments.at(-1).audience, "internal");
  assert.throws(
    () => act(reviewed, { type: "propose", clauseId: "p1", after: `${text} Counsel may receive it.` }),
    /Word/,
  );

  const sampleDoc = create("sample");
  const intro = sampleDoc.clauses.find((clause) => clause.id === "intro");
  const routed = act(sampleDoc, {
    type: "run",
    settings: { ...defaults, approvalRouting: "high" },
    aiFindings: [finding(intro, { priority: "High" })],
  });
  assert.equal(ai(routed)[0].escalated, true);
  assert.throws(() => act(routed, { type: "decide", ids: [ai(routed)[0].id], status: "tracked" }), /approval/);
});

test("returned-round first pass stays on clauses whose text changed", () => {
  const opened = create("sample");
  const sent = act(opened, { type: "round", name: "Round 1", mode: "clean" });
  const round = sent.rounds.at(-1);
  const compared = act(sent, {
    type: "return",
    name: "Reply.docx",
    roundId: round.id,
    doc: {
      clauses: round.sent.map(({ id, kind, text }) => ({
        id,
        kind,
        text: id === "p1" ? `${text} Written consent is required.` : text,
      })),
    },
  });
  const issue = compared.rounds.at(-1).returns.at(-1).issues.find((row) => row.tags.includes("Wording"));
  const accepted = act(compared, {
    type: "returnDecision",
    roundId: compared.rounds.at(-1).id,
    returnId: compared.rounds.at(-1).returns.at(-1).id,
    issueId: issue.id,
    decision: "accept",
  });
  const p1 = accepted.clauses.find((clause) => clause.id === "p1");
  const intro = accepted.clauses.find((clause) => clause.id === "intro");
  const next = act(accepted, {
    type: "run",
    settings: { ...defaults, changedOnly: true },
    aiFindings: [finding(p1), finding(intro)],
  });
  assert.ok(p1.text.includes("Written consent"));
  assert.equal(ai(next).some((change) => change.clauseId === "intro"), false);
  assert.ok(ai(next).some((change) => change.clauseId === "p1"));
  assert.equal(
    next.rules.some((row) => row.clauseId === "intro" && row.source === "ai"),
    false,
  );
});

test("fake first pass adds a grounded finding and invalid mode stays unverified", async () => {
  const doc = create("sample");
  const payload = firstPassPayload(doc, defaults);
  const cited = await collectFirstPass(
    doc,
    { settings: defaults },
    {
      enabled: true,
      complete: (request) => fakeProvider().complete(request),
    },
  );
  assert.equal(cited.length, 1);
  const clause = doc.clauses.find((row) => row.id === cited[0].clauseId);
  assert.equal(clause.text.slice(cited[0].start, cited[0].end), cited[0].quote);
  const invalid = await collectFirstPass(
    doc,
    { settings: defaults },
    {
      enabled: true,
      complete: (request) => fakeProvider({ mode: "invalid" }).complete(request),
    },
  );
  const merged = mergeFirstPass(doc, analyze(doc, defaults), invalid);
  assert.equal(merged.find((row) => row.source === "ai").outcome, "Needs review");
  assert.equal(payload.task, "first-pass");
});

function options(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-first-pass-"));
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

test("server first pass ignores client findings, keeps AI off by default, and uses the fake provider", async (t) => {
  const { call } = await serve(t, options(t, { ai: { provider: fakeProvider() } }));
  const before = await call("doc");
  assert.equal(before.changes.filter((change) => change.source === "ai").length, 0);
  const offline = await call("action?id=sample", {
    author: "Alex",
    action: {
      type: "run",
      expectedRevision: before.revision,
      settings: before.settings,
      aiFindings: [finding(before.clauses.find((clause) => clause.id === "intro"))],
    },
  });
  assert.equal(offline.changes.filter((change) => change.source === "playbook" && change.status === "proposed").length, 6);
  assert.equal(offline.changes.filter((change) => change.source === "ai").length, 0);
  await call("ai", { enabled: true });
  const online = await call("first-pass?id=sample", {
    author: "Alex",
    expectedRevision: offline.revision,
    settings: offline.settings,
    aiFindings: [
      finding(offline.clauses.find((clause) => clause.id === "p9"), {
        quote: "invented",
        after: "Invented rewrite.",
      }),
    ],
  });
  assert.equal(online.promptVersion, FIRST_PASS_VERSION);
  assert.equal(online.changes.filter((change) => change.source === "playbook" && change.status === "proposed").length, 6);
  const extra = online.changes.find((change) => change.source === "ai" && change.status === "proposed");
  assert.ok(extra);
  const clause = online.clauses.find((row) => row.id === extra.clauseId);
  assert.equal(clause.text.slice(extra.evidence.start, extra.evidence.end), extra.evidence.quote);
  assert.equal(online.rules.find((row) => row.clauseId === "p9" && row.ruleId === "law").outcome, "Passed");
});
