import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { defaults, sample } from "../src/domain/review.js";
import { create, update } from "../src/server/state.js";
import { fakeProvider } from "../src/domain/model.js";
import { createHandler } from "../src/server/server.js";
import { readDocx, writeDocx } from "../src/domain/docx.js";
import { prepareHandoff } from "../src/domain/handoff.js";
import {
  draftComment,
  missingPlaybookTerms,
  summarizeRedlines,
} from "../src/domain/redlines.js";
import { starterNda } from "../src/domain/playbook.js";

const act = (doc, action, role = "owner") =>
  update(doc, { expectedRevision: doc.revision, ...action }, "Test reviewer", role);

function trackOn(doc, clauseId, after, title = "Incoming redline") {
  const paragraph = doc.clauses.find((clause) => clause.id === clauseId);
  const live = doc.changes.find(
    (change) => change.clauseId === clauseId && ["tracked", "proposed"].includes(change.status),
  );
  let next = doc;
  if (live?.status === "proposed") next = act(next, { type: "decide", ids: [live.id], status: "dismissed" });
  if (live?.status === "tracked") next = act(next, { type: "decide", ids: [live.id], status: "rejected" });
  next = act(next, { type: "propose", clauseId, after, reason: title });
  const proposal = next.changes.find((change) => change.clauseId === clauseId && change.status === "proposed");
  return act(next, { type: "decide", ids: [proposal.id], status: "tracked" });
}

test("summarize lists tracked redlines and never applies a decision", () => {
  const doc = create("sample");
  const before = doc.changes.map((change) => [change.id, change.status]);
  const reviewed = act(doc, { type: "redlines", source: "tracked" });
  assert.ok(reviewed.redlineReview.items.length >= 1);
  assert.equal(
    reviewed.redlineReview.items.some((item) => item.clauseId === "p4"),
    true,
  );
  assert.deepEqual(
    reviewed.changes.map((change) => [change.id, change.status]),
    before,
  );
  assert.match(reviewed.redlineReview.summary, /No decision is applied automatically/);
});

test("playbook redline review recommends Revise or Reject on a weakened liability cap and Accept on a compliant change", () => {
  let doc = create("sample");
  const liability = doc.clauses.find((clause) => clause.id === "p6");
  doc = trackOn(doc, "p6", liability.text.replace("three (3) months", "one (1) month"), "Weaken cap");
  doc = act(doc, { type: "redlines", source: "tracked" });
  const weakened = doc.redlineReview.items.find((item) => item.clauseId === "p6");
  assert.ok(["Reject", "Revise"].includes(weakened.recommendation), weakened.recommendation);
  assert.equal(doc.changes.find((change) => change.clauseId === "p6").status, "tracked");

  let compliant = create("sample");
  compliant = act(compliant, { type: "redlines", source: "tracked" });
  const confidentiality = compliant.redlineReview.items.find((item) => item.clauseId === "p4");
  assert.equal(confidentiality.recommendation, "Accept");
  assert.equal(compliant.changes.find((change) => change.clauseId === "p4").status, "tracked");
});

test("uncovered and formatting-only redlines are listed without an action", () => {
  let doc = create("sample");
  const intro = doc.clauses.find((clause) => clause.id === "intro");
  doc = trackOn(doc, "intro", `${intro.text} `, "Trailing space");
  const other = doc.clauses.find((clause) => clause.id === "p1");
  doc = trackOn(doc, "p1", `${other.text} Written consent is required.`, "Scope note");
  doc = act(doc, { type: "redlines", source: "tracked" });
  const formatting = doc.redlineReview.items.find((item) => item.clauseId === "intro");
  const unmatched = doc.redlineReview.items.find((item) => item.clauseId === "p1");
  assert.equal(formatting.recommendation, null);
  assert.equal(unmatched.recommendation, null);
  assert.equal(formatting.covered, false);
  assert.equal(unmatched.covered, false);
  assert.equal(doc.changes.find((change) => change.clauseId === "intro").status, "tracked");
  assert.equal(doc.changes.find((change) => change.clauseId === "p1").status, "tracked");
});

test("Revise creates a proposal on current accepted text and does not rewrite history", () => {
  let doc = create("sample");
  const liability = doc.clauses.find((clause) => clause.id === "p6");
  const accepted = liability.text;
  doc = trackOn(doc, "p6", liability.text.replace("three (3) months", "one (1) month"), "Weaken cap");
  doc = act(doc, { type: "redlines", source: "tracked" });
  const item = doc.redlineReview.items.find((row) => row.clauseId === "p6");
  const revised = act(doc, { type: "reviseRedline", id: item.id, changeId: item.changeId });
  assert.equal(revised.clauses.find((clause) => clause.id === "p6").text, accepted);
  const proposal = revised.changes.find((change) => change.clauseId === "p6" && change.status === "proposed");
  assert.ok(proposal);
  assert.equal(proposal.before, accepted);
  assert.notEqual(proposal.after, accepted);
  assert.equal(revised.changes.find((change) => change.id === item.changeId).status, "rejected");
});

test("missing indemnity on a fixture is Missing and insertion stays a proposal", () => {
  const source = sample();
  const opened = create("no-indemnity", {
    title: source.title,
    clauses: source.clauses.filter((clause) => clause.id !== "p7" && clause.id !== "h7"),
  });
  const missing = missingPlaybookTerms(opened, opened.settings.playbook);
  const indemnity = missing.find((row) => row.ruleId === "indemnity");
  assert.ok(indemnity);
  assert.equal(indemnity.outcome, "Missing");
  const proposed = act(opened, { type: "insertMissing", ruleId: "indemnity", after: indemnity.insertion });
  const insertion = proposed.changes.find((change) => change.ruleId === "indemnity" && change.status === "proposed");
  assert.ok(insertion);
  assert.equal(insertion.before, "");
  assert.equal(proposed.clauses.find((clause) => clause.id === insertion.clauseId).text, "");
  assert.equal(
    proposed.clauses.some((clause) => clause.text === indemnity.insertion),
    false,
  );
});

test("counterparty comment drafts never include Internal thread text", () => {
  const doc = create("sample");
  doc.comments.push({
    id: "secret",
    clauseId: "p6",
    text: "INTERNAL_ONLY_LIMIT_EMBER941",
    author: "Alex",
    audience: "internal",
    createdAt: new Date().toISOString(),
    replies: [],
    resolved: false,
  });
  const draft = draftComment(doc, { clauseId: "p6", style: "counterparty" });
  assert.equal(draft.audience, "external");
  assert.doesNotMatch(draft.text, /INTERNAL_ONLY_LIMIT_EMBER941/);
  const internal = draftComment(doc, { clauseId: "p6", style: "internal" });
  assert.match(internal.text, /INTERNAL_ONLY_LIMIT_EMBER941/);
});

test("nativeOnly redlines stay Word-only and rewrite is refused", () => {
  const text = "Recipient shall not disclose Confidential Information for five years.";
  let doc = create("nda-native", {
    title: "NDA",
    clauses: [{ id: "p1", kind: "p", text, nativeOnly: true }],
    changes: [
      {
        id: "n1",
        clauseId: "p1",
        before: text,
        after: `${text} Counsel may receive it.`,
        status: "tracked",
        nativeOnly: true,
        title: "Native markup",
        author: "Word",
        reason: "Imported",
        priority: "Medium",
      },
    ],
  });
  doc = act(doc, { type: "redlines", source: "tracked" });
  assert.equal(doc.redlineReview.items[0].recommendation, null);
  assert.match(doc.redlineReview.items[0].reason, /Word/);
  assert.throws(() => act(doc, { type: "rewrite", clauseId: "p1", instruction: "Make this mutual" }), /Word/);
  assert.throws(() => act(doc, { type: "decide", ids: ["n1"], status: "accepted" }), /Word/);
});

test("rewrite stays a proposal and missing insertion exports as a tracked change", async () => {
  const opened = create("sample");
  const rewritten = act(opened, {
    type: "rewrite",
    clauseId: "p7",
    instruction: "Make this mutual",
  });
  const proposal = rewritten.changes.find((change) => change.clauseId === "p7" && change.status === "proposed");
  assert.ok(proposal);
  assert.equal(proposal.title, "Rewritten clause");
  assert.equal(rewritten.changes.filter((change) => change.clauseId === "p7" && change.status === "proposed").length, 1);
  assert.equal(rewritten.clauses.find((clause) => clause.id === "p7").text, opened.clauses.find((clause) => clause.id === "p7").text);
  assert.match(proposal.after, /Each party shall defend and indemnify the other party/);

  const source = sample();
  const missingDoc = create("insert-export", {
    title: "No indemnity",
    clauses: source.clauses.filter((clause) => clause.id !== "p7" && clause.id !== "h7"),
  });
  const inserted = act(missingDoc, { type: "insertMissing", ruleId: "indemnity" });
  const change = inserted.changes.find((row) => row.status === "proposed" && row.before === "");
  const tracked = act(inserted, { type: "decide", ids: [change.id], status: "tracked" });
  const bytes = await writeDocx(tracked, "redline");
  const xml = await readDocx(bytes);
  assert.ok(xml.changes.some((row) => row.after.includes("indemnify") && row.before === ""));
  await prepareHandoff(tracked, "redline");
});

test("returned demo round summarizes each changed clause without deciding", () => {
  let doc = create("sample");
  doc = act(doc, { type: "round", name: "Round 1", mode: "redline" });
  const sent = doc.rounds.at(-1).sent;
  const clauses = sent.filter((row) => row.text.trim()).map(({ id, kind, text }) => ({ id, kind, text }));
  const intro = clauses.find((row) => row.id === "intro");
  intro.text = intro.text.replace("“Agreement”", "“Service Schedule”");
  doc = act(doc, {
    type: "return",
    roundId: doc.rounds.at(-1).id,
    name: "Demo return",
    demo: true,
    doc: { clauses, changes: [] },
  });
  const issues = doc.rounds.at(-1).returns.at(-1).issues;
  const summarized = act(doc, { type: "redlines", source: "return" });
  assert.equal(summarized.redlineReview.items.length, issues.length);
  assert.ok(summarized.redlineReview.items.every((item) => item.source === "return"));
  assert.ok(summarized.rounds.at(-1).returns.at(-1).issues.every((issue) => !issue.decisions.length));
});

test("quill-proof returned packet can be summarized with no auto-decide", async () => {
  const sentBytes = await readFile(new URL("../quill-proof/pack/A/sent.docx", import.meta.url));
  const returnedBytes = await readFile(new URL("../quill-proof/pack/A/returned.docx", import.meta.url));
  const sent = await readDocx(sentBytes, "sent.docx");
  const returned = await readDocx(returnedBytes, "returned.docx");
  let doc = create("proof-return", sent);
  doc = act(doc, { type: "round", name: "Proof send", mode: "clean" });
  doc = act(doc, {
    type: "return",
    roundId: doc.rounds.at(-1).id,
    name: "returned.docx",
    doc: returned,
  });
  const issues = doc.rounds.at(-1).returns.at(-1).issues;
  assert.ok(issues.length >= 1);
  const summarized = act(doc, { type: "redlines", source: "return" });
  assert.equal(summarized.redlineReview.items.length, issues.length);
  assert.ok(summarized.rounds.at(-1).returns.at(-1).issues.every((issue) => issue.decisions.length === 0));
  assert.equal(
    summarized.clauses.map((clause) => clause.text).join("\n"),
    doc.clauses.map((clause) => clause.text).join("\n"),
  );
});

test("summarize works with two tracked changes", () => {
  let doc = create("sample");
  const payment = doc.clauses.find((clause) => clause.id === "p2");
  doc = trackOn(doc, "p2", payment.text.replace("fifteen (15) days", "thirty (30) days"), "Payment");
  const review = summarizeRedlines(doc, { source: "tracked" });
  assert.ok(review.items.length >= 2);
  assert.ok(review.items.some((item) => item.clauseId === "p2"));
  assert.ok(review.items.some((item) => item.clauseId === "p4"));
});

test("NDA starter reports missing terms against a short fixture", () => {
  const doc = create("nda-short", {
    title: "NDA",
    clauses: [{ id: "p1", kind: "p", text: "The parties will cooperate in good faith." }],
  });
  const missing = missingPlaybookTerms(doc, starterNda());
  assert.ok(missing.length >= 1);
  assert.ok(missing.every((row) => row.outcome === "Missing" && row.insertion));
});

function options(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-redlines-"));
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

test("server redline review ignores client recommendations and comment drafts stay revision-neutral", async (t) => {
  const { call } = await serve(t, options(t, { ai: { provider: fakeProvider() } }));
  const before = await call("doc");
  await call("action?id=sample", {
    author: "Alex",
    action: { type: "comment", clauseId: "p6", text: "INTERNAL_ONLY_LIMIT_EMBER941", audience: "internal", expectedRevision: before.revision },
  });
  const noted = await call("doc");
  const summarized = await call("action?id=sample", {
    author: "Alex",
    action: {
      type: "redlines",
      source: "tracked",
      expectedRevision: noted.revision,
      redlineAi: { summary: "Invented", items: [{ id: "nope", recommendation: "Accept" }] },
    },
  });
  assert.notEqual(summarized.redlineReview.summary, "Invented");
  assert.equal(summarized.changes.find((change) => change.clauseId === "p4").status, "tracked");
  await call("ai", { enabled: true });
  const draft = await call("comment-draft?id=sample", { clauseId: "p6", style: "counterparty" });
  assert.doesNotMatch(draft.text, /INTERNAL_ONLY_LIMIT_EMBER941/);
  const after = await call("doc");
  assert.equal(after.revision, summarized.revision);
  assert.equal(defaults.party, "Client");
});
