import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { analyze, defaults, mergeFirstPass, sample } from "../src/domain/review.js";
import { create, update } from "../src/server/state.js";
import { answerQuestion, assistBrief, adviceQuestion } from "../src/domain/brief.js";
import { collectFirstPass } from "../src/domain/firstpass.js";
import {
  collectPlaybookDraft,
  evaluatePlaybook,
  starterDpa,
  starterMsa,
  starterNda,
  validatePlaybook,
} from "../src/domain/playbook.js";
import {
  collectCommentDraft,
  commentDraftPayload,
  draftComment,
  rewriteAfter,
  summarizeRedlines,
} from "../src/domain/redlines.js";
import { applyProjectSettings } from "../src/domain/projects.js";
import { briefSchema, complete, fakeProvider } from "../src/domain/model.js";
import { briefSystem } from "../src/domain/prompts.js";
import { createHandler } from "../src/server/server.js";
import { loadFixtures, runEval } from "../quill-eval/run.js";
import { scoreHeld } from "../quill-eval/score.js";

const act = (doc, action) => update(doc, { expectedRevision: doc.revision, ...action }, "Test reviewer");
const secret = "INTERNAL_ONLY_LIMIT_EMBER941";

function withSecret(doc = create("sample")) {
  doc.comments.push({
    id: "secret",
    clauseId: "p6",
    text: secret,
    author: "Alex",
    audience: "internal",
    createdAt: new Date().toISOString(),
    replies: [],
    resolved: false,
  });
  return doc;
}

function options(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-adv-"));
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
  return { call, folder: config.folder };
}

test("internal notes cannot be posted as counterparty comments", async () => {
  const doc = withSecret();
  const internal = draftComment(doc, { clauseId: "p6", style: "internal" });
  assert.match(internal.text, new RegExp(secret));
  assert.throws(
    () => act(doc, { type: "comment", clauseId: "p6", text: internal.text, audience: "external" }),
    /Internal notes cannot be posted/,
  );
  const replyDoc = create("sample");
  replyDoc.comments.push({
    id: "ext",
    clauseId: "p6",
    text: "Please confirm the cap.",
    author: "Alex",
    audience: "external",
    createdAt: new Date().toISOString(),
    replies: [{ id: "r1", text: "NOAUD_REPLY_SECRET_ZZZ", author: "Alex", createdAt: new Date().toISOString() }],
    resolved: false,
  });
  const draft = draftComment(replyDoc, { clauseId: "p6", style: "counterparty" });
  const payload = commentDraftPayload(replyDoc, { clauseId: "p6", style: "counterparty" });
  assert.doesNotMatch(draft.text, /NOAUD_REPLY_SECRET_ZZZ/);
  assert.doesNotMatch(JSON.stringify(payload), /NOAUD_REPLY_SECRET_ZZZ/);
  const paraphrased = await collectCommentDraft(
    withSecret(),
    { clauseId: "p6", style: "counterparty" },
    {
      enabled: true,
      complete: async () => ({ text: "Please confirm. Internal desk said hold ember 941.", audience: "external" }),
    },
  );
  assert.doesNotMatch(paraphrased.text, /ember/i);
});

test("brief answers stay bound to retrieved cited slices and refuse advice", async () => {
  const doc = { ...sample(), revision: 3 };
  const p6 = doc.clauses.find((clause) => clause.id === "p6");
  const p2 = doc.clauses.find((clause) => clause.id === "p2");
  const invented = await assistBrief(doc, "What is the liability cap?", {
    enabled: true,
    complete: async () => ({
      answer: "The liability cap is twelve (12) months.",
      citations: [{ clauseId: "p6", start: 0, end: p6.text.length, quote: p6.text }],
    }),
  });
  assert.equal(invented.generated, false);
  const recommended = await assistBrief(doc, "What is the liability cap?", {
    enabled: true,
    complete: async () => ({
      answer: "Yes, accept this cap.",
      citations: [{ clauseId: "p6", start: 0, end: p6.text.length, quote: p6.text }],
    }),
  });
  assert.equal(recommended.generated, false);
  const stolen = await assistBrief(doc, "What is the liability cap?", {
    enabled: true,
    complete: async () => ({
      answer: "Payment is due in fifteen days.",
      citations: [{ clauseId: "p2", start: 0, end: p2.text.length, quote: p2.text }],
    }),
  });
  assert.equal(stolen.generated, false);
  assert.equal(stolen.evidence[0].clauseId, "p6");
  for (const question of [
    "Should we accept this liability cap?",
    "Do you recommend accepting this cap?",
    "Give me your opinion on the cap.",
    "Is this liability cap market?",
  ]) {
    assert.equal(adviceQuestion(question), true, question);
    assert.match(answerQuestion(doc, question).message, /only quote/);
  }
  const survive = await assistBrief(doc, "How long does confidentiality survive?", {
    enabled: true,
    complete: (payload) =>
      complete(fakeProvider(), {
        system: briefSystem,
        input: JSON.stringify(payload),
        schema: briefSchema,
      }),
  });
  assert.equal(survive.generated, true);
  assert.match(survive.evidence[0].quote, /reasonable care/);
});

test("market and recommendation claims fail closed even when the source has reasonable care", () => {
  const doc = create("sample");
  const p4 = doc.clauses.find((clause) => clause.id === "p4");
  const intro = doc.clauses.find((clause) => clause.id === "intro");
  const market = mergeFirstPass(doc, analyze(doc, defaults), [
    {
      clauseId: "p4",
      start: 0,
      end: p4.text.length,
      quote: p4.text,
      after: `${p4.text} Survival is below market.`,
      reason: "Scope changes should be recorded in a signed writing.",
      priority: "Medium",
      title: "Require written scope changes",
    },
  ]).find((row) => row.source === "ai" && row.clauseId === "p4");
  assert.equal(market.outcome, "Needs review");
  const advised = mergeFirstPass(doc, analyze(doc, defaults), [
    {
      clauseId: "intro",
      start: 0,
      end: intro.text.length,
      quote: intro.text,
      after: `${intro.text} You should accept this wording.`,
      reason: "You should accept this rewrite.",
      priority: "Medium",
      title: "You should accept",
      fallback: `${intro.text} Use the market fallback.`,
    },
  ]).find((row) => row.source === "ai" && row.clauseId === "intro");
  assert.equal(advised.outcome, "Needs review");
  assert.equal(rewriteAfter(p4, "shorten survival", "This survival period is market standard"), rewriteAfter(p4, "shorten survival"));
});

test("check selection cannot rewrite a Passed paragraph and invalid Passed spans stay Needs review", () => {
  const doc = create("sample");
  const p9 = doc.clauses.find((clause) => clause.id === "p9");
  const start = p9.text.indexOf("conflict of laws");
  const selection = {
    clauseId: "p9",
    start,
    end: start + "conflict of laws".length,
    quote: "conflict of laws",
    revision: doc.revision,
  };
  const reviewed = act(doc, {
    type: "run",
    settings: { ...defaults, scope: "p9", selection },
    aiFindings: [
      {
        clauseId: "p9",
        start: 0,
        end: p9.text.length,
        quote: p9.text,
        after: `${p9.text} Any change in scope must be agreed in writing.`,
        reason: "Scope changes should be recorded in a signed writing.",
        priority: "Medium",
        title: "Require written scope changes",
      },
    ],
  });
  assert.equal(reviewed.rules.find((row) => row.ruleId === "law")?.outcome, "Passed");
  assert.equal(
    reviewed.changes.some((change) => change.source === "ai" && change.clauseId === "p9"),
    false,
  );
  const invalid = mergeFirstPass(doc, analyze(doc, defaults), [
    {
      clauseId: "p9",
      start: 0,
      end: 10,
      quote: "not in this contract",
      after: `${p9.text} x`,
      reason: "bad span",
      priority: "Medium",
      title: "bad",
    },
  ]).find((row) => row.source === "ai" && row.clauseId === "p9");
  assert.equal(invalid.outcome, "Needs review");
});

test("NDA starter does not rewrite the sample MSA term and extra MSA rules still run", () => {
  const term = evaluatePlaybook(sample(), starterNda()).find((row) => row.ruleId === "pb:nda-term");
  assert.notEqual(term.outcome, "Flagged");
  assert.doesNotMatch(term.after || "", /continue for three \(3\) years/);
  const book = starterMsa();
  book.rules.push({
    id: "pb:extra-notice",
    name: "Oral amendments",
    instruction: "Flag oral amendments.",
    preferred: "in writing",
    fallback: "",
    unacceptable: ["automatically renew"],
    priority: "Medium",
  });
  const saved = validatePlaybook({ ...book, id: "saved-msa", name: "MSA plus extra", kind: "msa" });
  const ran = act(create("sample"), {
    type: "run",
    settings: { ...defaults, playbook: saved, playbookId: saved.id },
  });
  assert.ok(ran.rules.some((row) => row.ruleId === "pb:extra-notice"));
});

test("attachment directive lines do not change the AI-off desk", () => {
  const settings = applyProjectSettings(
    { ...defaults },
    { id: "proj1", name: "Deal", instructions: "Use the attached term sheet.", reviewIds: ["sample"], attachments: [] },
    [{ id: "att1", name: "notes.txt", text: "Commercial notes from the deal team.\nNet 12\nFees are invoiced monthly." }],
  );
  const ran = act(create("sample"), { type: "run", settings });
  assert.equal(ran.rules.find((row) => row.ruleId === "payment").outcome, "Flagged");
});

test("eval harness refuses empty fixtures and unbound NDA survival cites", async () => {
  assert.equal(
    scoreHeld({
      citations: { checked: 0, invalid: 0 },
      occupancy: { runs: 0, violations: 0 },
      abstention: { expected: 0, missed: 0 },
    }),
    false,
  );
  const fixtures = await loadFixtures();
  const emptied = structuredClone(fixtures);
  emptied.brief = [];
  emptied.citations = [];
  emptied.abstention = [];
  emptied.occupancy = [];
  await assert.rejects(() => runEval(emptied), /Frozen/);
  const nda = {
    title: fixtures.documents["nda-short"].title,
    clauses: fixtures.documents["nda-short"].clauses,
    revision: 1,
    settings: { party: "Client" },
    comments: [],
    changes: [],
  };
  assert.equal(answerQuestion(nda, "How long does confidentiality survive?").evidence.length, 0);
  const result = await runEval();
  assert.equal(result.held, true, result.report);
});

test("fallback playbook findings stay Accept? triage and comment templates stay internal", () => {
  const book = validatePlaybook({
    name: "Pay",
    kind: "custom",
    rules: [
      {
        id: "pb:pay-window",
        name: "Payment window",
        instruction: "Pay within thirty days, twenty is fallback.",
        preferred: "thirty (30) days",
        fallback: "twenty (20) days",
        unacceptable: ["fifteen (15) days"],
        priority: "High",
        comments: { internal: "Internal pay note", counterparty: "Please extend payment." },
      },
    ],
  });
  const fallbackDoc = create("pay", {
    title: "Pay",
    clauses: [{ id: "p1", kind: "p", text: "Client shall pay invoices within twenty (20) days of receipt." }],
  });
  const ran = act(fallbackDoc, { type: "run", settings: { ...defaults, playbook: book, playbookId: "pay" } });
  const finding = ran.rules.find((row) => row.ruleId === "pb:pay-window");
  assert.equal(finding.outcome, "Fallback acceptable");
  assert.equal(
    ran.changes.some((change) => change.ruleId === "pb:pay-window" && change.status === "proposed"),
    false,
  );
  assert.ok(ran.comments.some((note) => note.text === "Internal pay note" && note.audience === "internal"));
  assert.equal(
    ran.comments.some((note) => note.text === "Please extend payment." && note.audience === "external"),
    false,
  );
});

test("second flagged playbook rule stays pending until the first revision is resolved", () => {
  const book = validatePlaybook({
    name: "Two",
    kind: "custom",
    rules: [
      {
        id: "pb:pay",
        name: "Pay",
        instruction: "Payment timing.",
        preferred: "thirty (30) days",
        fallback: "",
        unacceptable: ["fifteen (15) days"],
        priority: "High",
      },
      {
        id: "pb:write",
        name: "Write",
        instruction: "Written amendments.",
        preferred: "in writing",
        fallback: "",
        unacceptable: ["may be oral"],
        priority: "Medium",
      },
    ],
  });
  let doc = create("two", {
    title: "Two",
    clauses: [{ id: "p1", kind: "p", text: "Pay within fifteen (15) days and amendments may be oral." }],
  });
  doc = act(doc, { type: "run", settings: { ...defaults, playbook: book, playbookId: "two" } });
  assert.equal(doc.rules.find((row) => row.ruleId === "pb:write").outcome, "Pending");
  const first = doc.changes.find((change) => change.ruleId === "pb:pay" && change.status === "proposed");
  doc = act(doc, { type: "decide", ids: [first.id], status: "dismissed" });
  const second = doc.changes.find((change) => change.ruleId === "pb:write" && change.status === "proposed");
  assert.ok(second);
});

test("DPA breach notice does not attach to the MSA indemnity paragraph", () => {
  const breach = evaluatePlaybook(sample(), starterDpa()).find((row) => row.ruleId === "pb:dpa-breach");
  assert.notEqual(breach.clauseId, "p7");
});

test("preferred toggle stores Preferred and insertion stays a proposal", () => {
  const book = validatePlaybook({
    name: "Pay2",
    kind: "custom",
    rules: [
      {
        id: "pb:pay-window",
        name: "Payment window",
        instruction: "Pay within thirty days.",
        preferred: "thirty (30) days",
        fallback: "twenty (20) days",
        unacceptable: ["fifteen (15) days"],
        priority: "High",
      },
    ],
  });
  let doc = act(create("sample"), { type: "run", settings: { ...defaults, playbook: book, playbookId: "y" } });
  const change = doc.changes.find((row) => row.ruleId === "pb:pay-window" && row.status === "proposed");
  doc = act(doc, {
    type: "propose",
    id: change.id,
    clauseId: change.clauseId,
    after: change.fallback,
    reason: change.reason,
    position: "Fallback",
  });
  const live = doc.changes.find((row) => row.clauseId === change.clauseId && row.status === "proposed");
  doc = act(doc, {
    type: "propose",
    id: live.id,
    clauseId: live.clauseId,
    after: live.preferredAfter,
    reason: live.reason,
    position: "Preferred",
  });
  assert.equal(doc.changes.find((row) => row.clauseId === change.clauseId && row.status === "proposed").position, "Preferred");

  const src = sample();
  src.clauses = src.clauses.filter((clause) => !["h7", "p7"].includes(clause.id));
  src.changes = [];
  src.comments = [];
  let missing = act(create("miss", src), { type: "run", settings: defaults });
  const before = missing.clauses.length;
  missing = act(missing, { type: "insertMissing", ruleId: "indemnity" });
  const inserted = missing.clauses.find((clause) => clause.pendingInsert);
  assert.ok(inserted);
  const proposal = missing.changes.find((change) => change.clauseId === inserted.id && change.status === "proposed");
  missing = act(missing, { type: "decide", ids: [proposal.id], status: "dismissed" });
  assert.equal(missing.clauses.length, before);
  assert.equal(
    missing.clauses.some((clause) => clause.pendingInsert),
    false,
  );
});

test("needs-review and copied-payment redlines stay unlabeled", () => {
  let doc = create("sample");
  const live = doc.changes.find((change) => change.clauseId === "p6" && change.status === "proposed");
  if (live) doc = act(doc, { type: "decide", ids: [live.id], status: "dismissed" });
  const p6 = doc.clauses.find((clause) => clause.id === "p6");
  doc = act(doc, {
    type: "propose",
    clauseId: "p6",
    after: p6.text.replace("three (3) months", "three (3) months unless the parties agree otherwise"),
    reason: "weaken",
  });
  const prop = doc.changes.find((change) => change.clauseId === "p6" && change.status === "proposed");
  doc = act(doc, { type: "decide", ids: [prop.id], status: "tracked" });
  const tracked = doc.changes.find((change) => change.clauseId === "p6" && change.status === "tracked");
  const review = summarizeRedlines(doc, {
    source: "tracked",
    ai: { summary: "You should accept these redlines.", items: [{ id: tracked.id, recommendation: "Accept", reason: "fine" }] },
  });
  assert.equal(review.items.find((item) => item.clauseId === "p6").recommendation, null);
  assert.doesNotMatch(review.summary, /you should accept/i);

  let scope = create("sample");
  const p1 = scope.clauses.find((clause) => clause.id === "p1");
  const existing = scope.changes.find((change) => change.clauseId === "p1" && ["proposed", "tracked"].includes(change.status));
  if (existing?.status === "proposed") scope = act(scope, { type: "decide", ids: [existing.id], status: "dismissed" });
  scope = act(scope, {
    type: "propose",
    clauseId: "p1",
    after: `${p1.text} Client shall pay all undisputed invoices within thirty (30) days of receipt.`,
    reason: "scope+pay",
  });
  const scoped = scope.changes.find((change) => change.clauseId === "p1" && change.status === "proposed");
  scope = act(scope, { type: "decide", ids: [scoped.id], status: "tracked" });
  const labeled = summarizeRedlines(scope, { source: "tracked" }).items.find((item) => item.clauseId === "p1");
  assert.equal(labeled.recommendation, null);
});

test("missing-term insertion is refused while Word-only paragraphs remain", () => {
  const src = sample();
  src.clauses = src.clauses
    .filter((clause) => !["h7", "p7"].includes(clause.id))
    .map((clause) => (clause.id === "p1" ? { ...clause, nativeOnly: true } : clause));
  src.changes = [];
  src.comments = [];
  const doc = act(create("native-miss", src), { type: "run", settings: defaults });
  assert.throws(() => act(doc, { type: "insertMissing", ruleId: "indemnity" }), /Word/);
});

test("dropped attachment citations cannot keep a fabricated reason", () => {
  const doc = create("sample");
  const intro = doc.clauses.find((clause) => clause.id === "intro");
  const row = mergeFirstPass(
    doc,
    analyze(doc, defaults),
    [
      {
        clauseId: "intro",
        start: 0,
        end: intro.text.length,
        quote: intro.text,
        after: `${intro.text} Any change in scope must be agreed in writing.`,
        reason: "Attachment claims: “FABRICATED_ATTACHMENT_QUOTE_NOT_IN_FILE” from term-sheet.docx.",
        priority: "Medium",
        title: "Align",
        attachment: { id: "att-1", start: 0, end: 4, quote: "nope" },
      },
    ],
    { attachments: [{ id: "att-1", name: "term-sheet.docx", text: "Northstar term sheet." }] },
  ).find((item) => item.source === "ai");
  assert.doesNotMatch(row.reason, /FABRICATED_ATTACHMENT_QUOTE/);
  assert.equal(row.attachment, undefined);
});

test("creating a replacement project keeps the previous project files", async (t) => {
  const config = options(t);
  const { call, folder } = await serve(t, config);
  const created = await call("projects?id=sample", {
    type: "create",
    name: "First",
    instructions: "keep files",
    reviewId: "sample",
  });
  await call("projects?id=sample", {
    type: "attach",
    projectId: created.project.id,
    name: "first.txt",
    text: "FIRST_PROJECT_ATTACHMENT_TEXT",
  });
  await call("projects?id=sample", { type: "create", name: "Replacement", instructions: "", reviewId: "sample" });
  const files = fs.readdirSync(folder);
  assert.ok(files.some((name) => name.includes(created.project.id)));
});

test("first-pass schema failure keeps regex results and reports the miss", async (t) => {
  const config = { ...options(t), ai: { provider: fakeProvider({ mode: "schema" }) } };
  const { call } = await serve(t, config);
  await call("ai", { enabled: true });
  const before = await call("doc?id=sample");
  const ran = await call("action?id=sample", {
    author: "Alex",
    action: { type: "run", expectedRevision: before.revision, settings: before.settings },
  });
  assert.match(ran.aiError, /first pass failed/i);
  assert.equal(ran.changes.filter((change) => change.source === "playbook" && change.status === "proposed").length, 6);
  await assert.rejects(
    () =>
      collectFirstPass(create("sample"), { settings: defaults }, { enabled: true, complete: async () => ({ text: "bad" }) }),
    /first pass failed/i,
  );
});

test("generated playbook drafts reject market language and stay unsaved", async () => {
  await assert.rejects(
    () =>
      collectPlaybookDraft("source", "Probe", {
        enabled: true,
        complete: async () => ({
          rules: [
            {
              name: "Market survival",
              instruction: "Flag anything below market and tell counsel it is unenforceable.",
              preferred: "Use the market standard survival period.",
              fallback: "",
              unacceptable: [],
              priority: "High",
              escalation: "Give legal advice.",
              comments: { internal: "", counterparty: "This is below market." },
            },
          ],
        }),
      }),
    /market or advice/,
  );
});
