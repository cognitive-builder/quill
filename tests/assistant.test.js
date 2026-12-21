import assert from "node:assert/strict";
import test from "node:test";
import { fakeProvider } from "../src/domain/model.js";
import { sample } from "../src/domain/review.js";
import { assistant, forgetAssistantDocument } from "../src/server/assistant.js";
import { HANDBOOK_NOT_COVERED } from "../src/domain/handbook.js";

const alice = { username: "alice", name: "Reviewer" };
const bob = { username: "bob", name: "Reviewer" };
const ask = { type: "ask", scope: "document", docId: "a", question: "What is the liability cap?" };
const portfolio = { ...ask, scope: "portfolio", question: "Which contracts have liability caps?" };
const attached = { ...ask, scope: "attachment", attachmentId: "terms", question: "When are invoices due?" };
const latest = (response) => response.threads[0].turns.at(-1);

function fixture({ protectedMode = true, enabled = false } = {}) {
  const a = { ...sample(), id: "a", title: "Alpha", revision: 4 };
  const b = {
    id: "b", title: "Bravo", revision: 1,
    clauses: [{ id: "p6", kind: "p", text: "Total liability shall not exceed $500." }],
  };
  const file = {
    id: "terms", projectId: "project", name: "Terms.txt",
    text: "Reference details 📄\r\n\r\n  Invoices are due in 45 days.\r\nInternal contacts",
  };
  const project = { id: file.projectId, reviewIds: ["a"], attachments: [{ id: file.id, name: file.name }] };
  const docs = new Map([[a.id, a], [b.id, b]]);
  const denied = new Set();
  const usage = [];
  let saved;
  const store = {
    protectedMode, aiEnabled: () => enabled,
    has: (id) => docs.has(id) && !denied.has(id),
    load: (id) => docs.get(id),
    documents: () => docs.values(),
    projectForReview: (id) => project.reviewIds.includes(id) ? project : null,
    loadAttachment: (projectId, id) => {
      assert.equal(projectId, project.id);
      assert.equal(id, file.id);
      return file;
    },
    readCollection(key, fallback) {
      assert.equal(key, "assistant");
      return saved ? JSON.parse(saved) : fallback;
    },
    writeCollection(key, rows) {
      assert.equal(key, "assistant");
      saved = JSON.stringify(rows);
    },
  };
  const call = (body = null, { actor = alice, ...options } = {}) =>
    assistant({
      store, actor, body, provider: fakeProvider(), authorize: () => actor,
      rememberUsage: (...args) => usage.push(args), ...options,
    });
  return { store, call, a, b, docs, denied, file, project, usage };
}

test("local history follows up using current accepted text, orders by last activity and deletes one thread", async () => {
  const { call, a, usage } = fixture();
  const before = structuredClone(a);
  const [first] = (await call(ask)).threads;
  const [second] = (await call({ ...ask, question: "How long does confidentiality survive?" })).threads;
  assert.match(second.turns[0].evidence[0].quote, /one \(1\) year/);
  assert.doesNotMatch(JSON.stringify(second), /three \(3\) years/);
  assert.deepEqual(a, before);
  const cap = a.clauses.find((item) => item.id === "p6");
  cap.text = "Total liability is capped at $600 except for fraud.";
  a.revision++;
  await call({ ...ask, threadId: first.id, question: "Any exceptions?" });
  const { threads } = await call();
  assert.deepEqual(threads.map((item) => item.id), [first.id, second.id]);
  assert.equal(threads[0].title, ask.question);
  assert.equal(threads[0].turns.length, 2);
  const followUp = threads[0].turns[1];
  assert.equal(followUp.source, "local");
  assert.equal(followUp.evidence[0].quote, cap.text);
  assert.equal(followUp.evidence[0].revision, a.revision);
  assert.deepEqual(usage, []);
  assert.deepEqual((await call({ type: "delete", threadId: first.id })).threads.map((item) => item.id), [second.id]);
  await assert.rejects(call({ ...ask, threadId: first.id }), { status: 404 });
});

test("local cap answers retain exceptions in the answer as well as the underlying source", async () => {
  const { a, call } = fixture();
  const paragraph = a.clauses.find((c) => c.id === "p6");
  const sentence = "Total liability shall not exceed the preceding three (3) months of fees.";
  paragraph.text = `${sentence} This does not apply to fraud or willful misconduct.`;
  a.changes = [{
    clauseId: paragraph.id, status: "proposed", before: paragraph.text,
    after: paragraph.text.replace("three (3)", "twelve (12)"),
  }];
  const turn = latest(await call(ask));
  assert.equal(turn.message, `Accepted text: “${paragraph.text}”`);
  assert.equal(turn.evidence[0].quote, paragraph.text);
  assert.doesNotMatch(JSON.stringify(await call()), /twelve \(12\)/);
  const exceptions = latest(await call({ ...ask, question: "What exceptions to liability apply?" }));
  assert.match(exceptions.message, /fraud or willful misconduct/);
});

test("protected conversations belong to usernames; demo history is shared", async () => {
  const { call } = fixture();
  const [thread] = (await call({ ...ask, owner: bob.username })).threads;
  assert.deepEqual(Object.keys(thread).sort(), ["id", "title", "turns", "updatedAt"]);
  assert.deepEqual(await call(null, { actor: bob }), { threads: [] });
  await assert.rejects(call(null, { actor: {} }), { status: 401 });
  for (const body of [ask, { type: "delete" }]) {
    await assert.rejects(call({ ...body, threadId: thread.id }, { actor: bob }), { status: 404 });
  }
  const demo = fixture({ protectedMode: false });
  await demo.call(ask, { actor: {} });
  assert.equal((await demo.call(null, { actor: bob })).threads.length, 1);
});

test("history caps apply independently to each user and conversation", async () => {
  const { call } = fixture();
  await call(ask, { actor: bob });
  for (let i = 0; i < 23; i++) await call(ask);
  const { threads } = await call();
  assert.equal(threads.length, 20);
  for (let i = 0; i < 23; i++) await call({ ...ask, threadId: threads[0].id, question: `Payment ${i}?` });
  const [thread] = (await call()).threads;
  assert.equal(thread.turns.length, 20);
  assert.equal(thread.turns[0].question, "Payment 3?");
  assert.equal((await call(null, { actor: bob })).threads.length, 1);
});

test("clause selections are validated and only the selected accepted text reaches the provider", async () => {
  const { call, a, usage } = fixture({ enabled: true });
  const before = structuredClone(a);
  const text = a.clauses.find((item) => item.id === "p6").text;
  const quote = "three (3) months";
  const start = text.indexOf(quote);
  const selection = { clauseId: "p6", revision: a.revision, quote, start, end: start + quote.length };
  const body = { ...ask, scope: "clause", clauseId: "p6", selection };
  for (const change of [{ revision: 3 }, { start: -1 }, { quote: "invented" }, { clauseId: "p5" }, { end: start }]) {
    await assert.rejects(call({ ...body, selection: { ...selection, ...change } }), { status: 409 });
  }
  await assert.rejects(call({ ...body, scope: "document" }), { status: 400 });
  assert.deepEqual(usage, []);
  let sent;
  const provider = { complete({ input }) {
    sent = JSON.parse(input);
    return { answer: quote, citations: sent.spans, action: { type: "decide", status: "accepted" } };
  } };
  const turn = latest(await call(body, { provider }));
  assert.deepEqual(sent.spans.map((item) => item.quote), [quote]);
  assert.doesNotMatch(JSON.stringify(sent), /consequential|invoice|Maya Chen/);
  assert.equal(turn.source, "ai");
  assert.equal(turn.action, undefined);
  assert.deepEqual(turn.evidence, [{
    ...selection, docId: "a", title: a.title, heading: "6. Limitation of Liability",
    paragraph: a.clauses.findIndex((item) => item.id === "p6") + 1,
  }]);
  assert.deepEqual(usage, [[alice, "AI Ask Quill", "a", "ask-quill-v2"]]);
  assert.deepEqual(a, before);
});

test("only supported requests and accepted paragraphs are searchable", async () => {
  const { call } = fixture();
  for (const patch of [
    { type: "decide" }, { scope: "all" }, { scope: "clause", clauseId: "h6" },
    { question: " " }, { question: "x".repeat(2001) },
  ]) {
    await assert.rejects(call({ ...ask, ...patch }), { status: 400 });
  }
  await assert.rejects(call({ ...ask, docId: "missing" }), { status: 404 });
  assert.deepEqual(await call(), { threads: [] });
  const turn = latest(await call({ ...ask, scope: "clause", clauseId: "p2", question: "Explain this clause." }));
  assert.deepEqual(turn.evidence.map((span) => span.clauseId), ["p2"]);
});

test("linked attachments use file-relative UTF-16 offsets and disappear on unlink", async () => {
  const { call, project, file } = fixture({ enabled: true });
  const turn = latest(await call(attached));
  const [span] = turn.evidence;
  assert.equal(turn.source, "ai");
  assert.equal(span.fileName, file.name);
  assert.equal(span.attachmentId, file.id);
  assert.equal(file.text.slice(span.start, span.end), span.quote);
  assert.equal(span.quote, "  Invoices are due in 45 days.");
  await assert.rejects(call({ ...attached, docId: "b", projectId: project.id }), { status: 404 });
  await assert.rejects(call({ ...attached, attachmentId: "unlinked" }), { status: 404 });
  project.reviewIds = [];
  assert.deepEqual(await call(), { threads: [] });
});

test("local overview and deadline prompts cite substantive file lines without crossing into the contract", async () => {
  const { call, file } = fixture();
  file.text = "Payment terms\nInvoices are due in 45 days.\nDelivery within 3 weeks.";
  for (const question of ["Summarize the key terms in this file.", "Which deadlines are mentioned?"]) {
    const turn = latest(await call({ ...attached, question }));
    assert.deepEqual(turn.evidence.map((span) => span.quote), file.text.split("\n").slice(1));
    for (const span of turn.evidence) assert.equal(file.text.slice(span.start, span.end), span.quote);
  }
});

test("portfolio spans resolve repeated clause IDs, exclude inaccessible documents and are forgotten for all users", async () => {
  const { call, store, denied } = fixture();
  const [thread] = (await call(portfolio)).threads;
  const spans = thread.turns[0].evidence;
  assert.deepEqual(spans.map((span) => span.docId).sort(), ["a", "b"]);
  for (const span of spans) {
    assert.equal(span.clauseId, "p6");
    const clause = store.load(span.docId).clauses.find((item) => item.id === span.clauseId);
    assert.equal(clause.text.slice(span.start, span.end), span.quote);
  }
  await call({ ...ask, docId: "b" }, { actor: bob });
  denied.add("b");
  assert.deepEqual(await call(), { threads: [] });
  await assert.rejects(call({ ...ask, threadId: thread.id }), { status: 404 });
  const result = await call(portfolio);
  assert.deepEqual(latest(result).evidence.map((span) => span.docId), ["a"]);
  assert.doesNotMatch(JSON.stringify(result), /Bravo|\$500/);
  forgetAssistantDocument(store, "b");
  denied.clear();
  assert.deepEqual(await call(null, { actor: bob }), { threads: [] });
  assert.equal((await call()).threads.length, 1);
});

test("portfolio warnings follow the cited review, never the model, draft wording or a later revision", async () => {
  const { call, store, a, b, denied } = fixture({ enabled: true });
  a.changes = [
    { clauseId: "p6", status: "rejected" },
    { clauseId: "unrelated", status: "proposed" },
  ];
  b.changes = [{ clauseId: "p6", status: "tracked", before: b.clauses[0].text, after: "Internal draft $8,000." }];
  let input;
  const turn = latest(await call(portfolio, { provider: { complete(request) {
    input = request.input;
    return fakeProvider().complete(request);
  } } }));
  assert.equal(turn.evidence.find((c) => c.docId === a.id).pendingStatus, undefined);
  assert.equal(turn.evidence.find((c) => c.docId === b.id).pendingStatus, "tracked");
  assert.doesNotMatch(JSON.stringify(turn), /Internal draft/);
  assert.doesNotMatch(input, /pendingStatus|Internal draft/);
  assert.doesNotMatch(JSON.stringify(store.readCollection("assistant")), /pendingStatus|Internal draft/);
  b.revision++;
  b.changes[0].status = "proposed";
  const old = latest(await call()).evidence.find((c) => c.docId === b.id);
  assert.equal(old.currentRevision, b.revision);
  assert.equal(old.pendingStatus, undefined);
  assert.equal(latest(await call(portfolio)).evidence.find((c) => c.docId === b.id).pendingStatus, "proposed");
  denied.add(b.id);
  assert.deepEqual(await call(), { threads: [] });
});

test("ranking cannot drop another contract and even non-match counts depend on access", async () => {
  const { call, denied, docs } = fixture({ enabled: true });
  docs.set("other", { id: "other", revision: 1, clauses: [{ id: "p6", text: "Effective next month." }] });
  const turn = latest(await call(portfolio));
  assert.equal(turn.source, "ai");
  assert.equal(turn.evidence.length, 2);
  assert.equal(turn.coverage.scannedDocs, 3);
  assert.equal(turn.coverage.matchedDocs, 2);
  assert.equal(turn.contextDocIds, undefined);
  denied.add("other");
  assert.deepEqual(await call(), { threads: [] });
});

test("an exact citation never validates a reversed conclusion or a swapped party", async () => {
  const { a, call } = fixture({ enabled: true });
  const text = "Provider shall not renew automatically. Only Client may extend the term.";
  a.clauses = [{ id: "term", kind: "p", text }];
  for (const answer of ["Provider shall renew automatically.", "Only Provider may extend the term.", "renew automatically."]) {
    const turn = latest(await call({ ...ask, question: "Explain the renewal clause." }, {
      provider: { complete: ({ input }) => ({ answer, citations: JSON.parse(input).spans }) },
    }));
    assert.equal(turn.source, "fallback");
    assert.equal(turn.message, `Accepted text: “${text}”`);
  }
  const echoed = latest(await call({ ...ask, question: "Which contracts renew automatically?" }, {
    provider: { complete: ({ input }) => {
      const spans = JSON.parse(input).spans;
      return { answer: spans[0].quote, citations: [spans[0]] };
    } },
  }));
  assert.equal(echoed.source, "local");
  assert.match(echoed.message, /rules out automatic renewal/);
});

test("affirmative, negative, conditional and conflicting renewals remain distinct even with AI on", async () => {
  const { a, b, call, docs, denied, usage } = fixture({ enabled: true });
  const yes = { id: "p", kind: "p", text: "The agreement renews automatically unless either party opts out." };
  const no = { ...yes, id: "q", text: "This agreement shall not automatically renew." };
  a.clauses = [yes, { ...no, pendingInsert: true }];
  b.clauses = [no, { ...yes, kind: "heading" }];
  b.changes = [{ clauseId: no.id, status: "tracked", before: no.text, after: yes.text }];
  docs.set("c", { id: "c", revision: 2, clauses: [yes, no] });
  docs.set("d", { id: "d", revision: 3, clauses: [{ ...yes, text: "The agreement may renew automatically with approval." }] });
  docs.set("e", { id: "e", revision: 4, clauses: [yes] });
  denied.add("e");
  for (const [question, expected] of [
    ["Which contracts renew automatically?", "a"], ["Which agreements auto-renew?", "a"],
    ["Which contracts renew?", "a"], ["Which contracts do not renew?", "b"],
    ["Which contracts don't automatically renew?", "b"], ["List contracts without automatic renewal.", "b"],
  ]) {
    const turn = latest(await call({ ...portfolio, question }));
    assert.deepEqual(turn.evidence.map((e) => e.docId), [expected]);
    assert.equal(turn.coverage.scannedDocs, 4);
    assert.equal(turn.coverage.oppositeDocs, 1);
    const otherDoc = expected === "a" ? b : a;
    const [other] = turn.coverage.oppositeCitations;
    assert.equal(turn.coverage.oppositeCitations.length, 1);
    assert.equal(other.docId, otherDoc.id);
    assert.equal(other.revision, otherDoc.revision);
    assert.equal(other.clauseId, otherDoc.clauses[0].id);
    assert.equal(other.quote, otherDoc.clauses[0].text.slice(other.start, other.end));
    assert.equal(other.pendingStatus, otherDoc === b ? "tracked" : undefined);
    assert.equal(turn.coverage.conflictingDocs, 1);
    assert.equal(turn.coverage.unresolvedDocs, 2);
    assert.deepEqual(turn.coverage.reviewNeeded.map(({ docId, reason }) => [docId, reason]), [
      ["c", "Conflicting provisions"], ["d", "Conditional or unclear wording"],
    ]);
    assert.ok(turn.coverage.reviewNeeded.every((item) => !item.quote));
    assert.equal(turn.source, "local");
  }
  const conflict = latest(await call({ ...ask, docId: "c", question: "Does this agreement renew automatically?" }));
  assert.match(conflict.message, /conflict/i);
  assert.deepEqual(conflict.evidence.map((s) => s.quote), [yes.text, no.text]);
  assert.deepEqual(usage, []);
  denied.add("d");
  assert.deepEqual((await call()).threads.map((t) => t.id).length, 1);
});

test("a renewal question with zero matches has bounded, separate evidence for the opposite direction", async () => {
  const { call, docs, denied } = fixture();
  docs.clear();
  for (let i = 0; i < 101; i++) {
    const id = `no-${String(i).padStart(3, "0")}`;
    docs.set(id, { id, revision: 1, title: "Same title",
      clauses: [{ id: "term", kind: "p", text: "The Agreement shall not automatically renew." }] });
  }
  const turn = latest(await call({ ...portfolio, docId: "no-000", question: "Which contracts auto-renew?" }));
  assert.deepEqual(turn.evidence, []);
  assert.equal(turn.coverage.matchedDocs, 0);
  assert.equal(turn.coverage.oppositeDocs, 101);
  assert.equal(turn.coverage.oppositeCitations.length, 100);
  assert.equal(turn.coverage.oppositeCitations.at(-1).docId, "no-099");
  assert.match(turn.message, /Showing 100 of 101 contrary provisions/);
  denied.add("no-100");
  assert.deepEqual(await call(), { threads: [] }, "An undisplayed record still affects the answer");
});

test("coverage is counted before limiting citations, and provider inputs remain bounded", async () => {
  const { docs, call } = fixture({ enabled: true });
  for (let i = 0; i < 101; i++) docs.set(`doc-${i}`, {
    id: `doc-${i}`, title: `Extra ${i}`, revision: 1,
    clauses: [{ id: "p6", kind: "p", text: "Total liability shall not exceed $500." }],
  });
  let sent;
  const turn = latest(await call(portfolio, { provider: { complete(req) {
    sent = JSON.parse(req.input);
    return fakeProvider().complete(req);
  } } }));
  assert.equal(sent.spans.length, 5);
  assert.equal(turn.coverage.matchedDocs, 103);
  assert.equal(turn.evidence.length, 100);
  assert.match(turn.message, /Showing 100 of 103/);
});

test("Ask Quill accepts an exact shorter citation and still rejects unverified wording", async () => {
  const { a, call } = fixture({ enabled: true });
  const payment = a.clauses.find((clause) => clause.id === "p2");
  const due = "Client shall pay all undisputed invoices within fifteen (15) days of receipt.";
  const pending = payment.text.replace("fifteen (15)", "thirty (30)");
  const liability = a.clauses.find((clause) => clause.id === "p6").text;
  a.changes = [{
    clauseId: "p2", status: "proposed", before: payment.text, after: pending,
  }];
  const question = { ...ask, question: "When are undisputed invoices due?" };
  const local = latest(await call(question, { provider: null }));
  assert.equal(local.evidence[0].clauseId, "p2");
  assert.equal(local.evidence[0].quote, payment.text);

  const shorter = latest(await call(question, {
    provider: { complete: ({ input }) => {
      const span = JSON.parse(input).spans[0];
      const start = span.quote.indexOf(due);
      return {
        answer: due,
        citations: [{ clauseId: span.clauseId, start: span.start + start, end: span.start + start + due.length, quote: due }],
      };
    } },
  }));
  assert.equal(shorter.source, "ai");
  assert.equal(shorter.generated, true);
  assert.equal(shorter.evidence[0].quote, payment.text);
  assert.match(shorter.evidence[0].quote, /fifteen \(15\) days/);
  assert.doesNotMatch(JSON.stringify(shorter.evidence), /thirty \(30\)/);

  const full = latest(await call(question, {
    provider: { complete: ({ input }) => {
      const spans = JSON.parse(input).spans;
      return { answer: spans[0].quote, citations: [spans[0]] };
    } },
  }));
  assert.equal(full.source, "ai");
  assert.equal(full.evidence[0].quote, payment.text);

  for (const provider of [
    { complete: ({ input }) => {
      const span = JSON.parse(input).spans[0];
      const quote = "Undisputed invoices are payable within fifteen days.";
      return { answer: quote, citations: [{ clauseId: span.clauseId, start: span.start, end: span.start + quote.length, quote }] };
    } },
    { complete: ({ input }) => {
      const span = JSON.parse(input).spans[0];
      return { answer: pending, citations: [{ clauseId: span.clauseId, start: span.start, end: span.start + pending.length, quote: pending }] };
    } },
    { complete: ({ input }) => {
      const span = JSON.parse(input).spans[0];
      return { answer: liability, citations: [{ clauseId: "p6", start: 0, end: liability.length, quote: liability }] };
    } },
    { complete: ({ input }) => {
      const span = JSON.parse(input).spans[0];
      const quote = "Invoices are due on receipt.";
      return { answer: quote, citations: [{ clauseId: span.clauseId, start: span.start, end: span.start + quote.length, quote }] };
    } },
    { complete: ({ input }) => {
      const span = JSON.parse(input).spans[0];
      return { answer: "in", citations: [{ clauseId: span.clauseId, start: span.start, end: span.start + 4, quote: "in" }] };
    } },
  ]) {
    const turn = latest(await call(question, { provider }));
    assert.equal(turn.source, "fallback");
    assert.equal(turn.generated, false);
    assert.deepEqual(turn.evidence, local.evidence);
    assert.doesNotMatch(JSON.stringify(turn.evidence), /thirty \(30\)/);
  }

  const miscounted = latest(await call(question, {
    provider: { complete: ({ input }) => {
      const span = JSON.parse(input).spans[0];
      const start = span.quote.indexOf(due);
      return {
        answer: due,
        citations: [{ clauseId: span.clauseId, start: span.start + start, end: span.start + start + due.length + 2, quote: due }],
      };
    } },
  }));
  assert.equal(miscounted.source, "ai");
  assert.equal(miscounted.evidence[0].quote, payment.text);
  assert.doesNotMatch(JSON.stringify(miscounted.evidence), /thirty \(30\)/);
});

test("empty results and advice bypass AI; provider errors, unsupported claims and bad citations keep local evidence", async () => {
  const { call, usage } = fixture({ enabled: true });
  for (const question of ["Give me legal advice on liability", "Is this cap fair?", "What insurance is required?"]) {
    assert.deepEqual(latest(await call({ ...ask, question })).evidence, []);
  }
  const portfolioAdvice = latest(await call({
    ...portfolio,
    question: "What is the market-standard liability cap for SaaS contracts?",
  }));
  assert.equal(portfolioAdvice.message, "I can only quote recorded contracts. I can’t verify market practice or give legal advice.");
  assert.deepEqual(portfolioAdvice.evidence, []);
  assert.doesNotMatch(portfolioAdvice.message, /this contract/);
  const local = latest(await call(ask, { provider: null }));
  assert.equal(local.source, "local");
  assert.deepEqual(usage, []);
  for (const provider of [
    fakeProvider({ mode: "invalid" }), fakeProvider({ mode: "schema" }), fakeProvider({ mode: "empty" }),
    fakeProvider({ delayMs: 100 }),
    { complete() { throw Error("private-key"); } },
    { complete: ({ input }) => ({ answer: "Liability is $9000.", citations: JSON.parse(input).spans }) },
    { complete: ({ input }) => ({ answer: "You should accept the liability cap.", citations: JSON.parse(input).spans }) },
  ]) {
    const turn = latest(await call(ask, { provider, timeoutMs: 10, secrets: ["private-key"] }));
    assert.equal(turn.source, "fallback");
    assert.deepEqual(turn.evidence, local.evidence);
    assert.equal(turn.message, local.message);
  }
  assert.doesNotMatch(JSON.stringify(await call()), /private-key|\$9000/);
});

test("recheck identity and every source after awaiting the provider, including on fallback", async () => {
  const { call, denied, a, file, usage } = fixture({ enabled: true });
  await assert.rejects(call(ask, { authorize: () => bob, provider: fakeProvider({ mode: "invalid" }) }), { status: 401 });
  await assert.rejects(call(attached, { authorize: () => { file.text = "Different wording"; } }), { status: 409 });
  await assert.rejects(call(portfolio, { authorize: () => { denied.add("b"); } }), { status: 404 });
  await assert.rejects(call(ask, { authorize: () => { a.revision++; } }), { status: 409 });
  assert.deepEqual(await call(), { threads: [] });
  assert.deepEqual(usage, []);
});

test("handbook questions quote the source handbook with AI off and abstain when it does not cover the question", async () => {
  const { call, usage } = fixture({ enabled: false });
  const playbook = latest(await call({ type: "ask", scope: "handbook", question: "What is a playbook?" }));
  assert.equal(playbook.scope, "handbook");
  assert.equal(playbook.source, "local");
  assert.equal(playbook.generated, false);
  assert.equal(playbook.evidence[0].handbook, true);
  assert.match(playbook.evidence[0].quote, /Saved review rules/);
  const send = latest(await call({
    type: "ask", scope: "portfolio", docId: "a", question: "How do I send the redline?",
  }));
  assert.equal(send.scope, "handbook");
  assert.equal(send.evidence[0].heading, "5.8 Send the redline");
  const missing = latest(await call({
    type: "ask", scope: "handbook", question: "What is the market-standard liability cap for SaaS contracts?",
  }));
  assert.equal(missing.message, HANDBOOK_NOT_COVERED);
  assert.deepEqual(missing.evidence, []);
  const renewal = latest(await call({
    type: "ask", scope: "document", docId: "a", question: "What is the liability cap?",
  }));
  assert.equal(renewal.scope, "document");
  assert.ok(renewal.evidence.length);
  assert.deepEqual(usage, []);
});

test("slow completions preserve concurrent writes and cannot resurrect deleted threads", async () => {
  const { call } = fixture({ enabled: true });
  const [first] = (await call(ask)).threads;
  const followUp = { ...ask, threadId: first.id, question: "What does that mean?" };
  let history;
  const provider = { async complete(request) {
    history = JSON.parse(request.input).history;
    await call(ask, { actor: bob, provider: null });
    return fakeProvider().complete(request);
  } };
  await call(followUp, { provider });
  assert.deepEqual(history, [ask.question]);
  assert.equal((await call(null, { actor: bob })).threads.length, 1);
  const pending = call(followUp);
  await call({ type: "delete", threadId: first.id });
  await assert.rejects(pending, { status: 404 });
  assert.deepEqual(await call(), { threads: [] });
});
