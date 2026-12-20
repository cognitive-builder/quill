import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  buildConsistencyFixProposal,
  checkConsistency,
  extractDefinitions,
  extractSectionIndex,
} from "../src/domain/consistency.js";
import { applyRound, hiddenRedlines, scopedClauseIds, trackedClauseIds } from "../src/domain/rounds.js";
import { create, update } from "../src/server/state.js";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";

function makeDoc(clauses, changes = []) {
  return {
    id: "con-test",
    title: "Master Services Agreement",
    revision: 1,
    clauses: clauses.map((c, i) =>
      typeof c === "string" ? { id: `p${i + 1}`, kind: "p", text: c } : { id: `p${i + 1}`, kind: "p", ...c },
    ),
    changes,
    comments: [],
    rounds: [],
    settings: { party: "Buyer", style: "Market", jurisdiction: "New York" },
  };
}

function options(t, protectedMode = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-consistency-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode,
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
  const login = async (user) => {
    const res = await request("login", null, user);
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie")?.split(";")[0];
  };
  return { call, login };
}

test("extractDefinitions and extractSectionIndex detect canonical terms and numbered headings", () => {
  const doc = makeDoc([
    { kind: "heading", text: "1. Definitions" },
    '1.1 "Client Data" means all data submitted by Client to the Services.',
    '1.2 "Deliverables" means all custom reports created under a Statement of Work.',
    { kind: "heading", text: "14. General Provisions" },
    "14.1 Notices must be sent in writing.",
    "14.4 Survival. Sections 1.1 and 14.1 survive termination.",
  ]);
  const defs = extractDefinitions(doc);
  assert.ok(defs.byKey.has("client data"));
  assert.ok(defs.byKey.has("deliverables"));
  const sections = extractSectionIndex(doc);
  assert.ok(sections.has("1"));
  assert.ok(sections.has("1.1"));
  assert.ok(sections.has("14"));
  assert.ok(sections.has("14.1"));
  assert.ok(sections.has("14.4"));
});

test("checkConsistency flags terminology drift, broken cross-references with nearest sibling, and undefined capitalized terms", () => {
  const doc = makeDoc(
    [
      { kind: "h2", text: "1. Definitions" },
      '1.1 "Client Data" means all data provided by Client to Provider.',
      '1.2 "Provider" means Northstar Labs, Inc.',
      { kind: "h2", text: "14. Miscellaneous" },
      "14.1 Provider shall protect Customer Data in accordance with Section 14.3 and Section 1.1.",
      "14.4 Vendor shall preserve all Audit Logs and Audit Logs shall be retained for 12 months.",
    ],
    [
      {
        id: "chg-1",
        clauseId: "p5",
        status: "proposed",
        before: "14.1 Provider shall protect Customer Data in accordance with Section 14.3 and Section 1.1.",
        after: "14.1 Provider shall protect Customer Data and Security Incident records under Section 14.3 and Section 1.1.",
      },
    ],
  );
  const report = checkConsistency(doc);
  assert.equal(report.checkedReferences, 1);

  const termMismatch = report.issues.find(
    (i) => i.kind === "term_mismatch" && i.found === "Customer Data" && i.expected === "Client Data",
  );
  assert.ok(termMismatch, "expected Customer Data -> Client Data mismatch");
  assert.equal(termMismatch.fixable, true);
  assert.ok(termMismatch.fixAction.after.includes("Client Data"));

  const vendorMismatch = report.issues.find(
    (i) => i.kind === "term_mismatch" && i.found === "Vendor" && i.expected === "Provider",
  );
  assert.ok(vendorMismatch, "expected Vendor -> Provider mismatch");

  const brokenRef = report.issues.find(
    (i) => i.kind === "broken_cross_reference" && i.found === "Section 14.3",
  );
  assert.ok(brokenRef, "expected broken cross-reference Section 14.3");
  assert.equal(brokenRef.expected, "Section 14.4");
  assert.equal(brokenRef.fixable, true);
  assert.ok(brokenRef.fixAction.after.includes("Section 14.4"));

  const missingAudit = report.issues.find(
    (i) => i.kind === "missing_definition" && i.found === "Audit Logs",
  );
  assert.ok(missingAudit, "expected missing definition for repeated Audit Logs");
  assert.equal(missingAudit.fixable, true);
  assert.match(missingAudit.fixAction.after, /[“"]Audit Logs[”"] means/);

  const missingIncident = report.issues.find(
    (i) => i.kind === "missing_definition" && i.found === "Security Incident",
  );
  assert.ok(missingIncident, "expected missing definition for term introduced in redline");

  const proposal = buildConsistencyFixProposal(doc, brokenRef.id);
  assert.equal(proposal.clauseId, "p5");
  assert.ok(proposal.after.includes("Section 14.4"));
});

test("applyConsistencyFix creates a governed proposal and respects tracked-change guard", () => {
  let doc = create("con-fix", {
    title: "Consistency Fix MSA",
    clauses: [
      { id: "p1", kind: "heading", text: "1. Definitions" },
      { id: "p2", kind: "p", text: '1.1 "Client Data" means all data uploaded by Client.' },
      { id: "p3", kind: "p", text: "2.1 Provider shall keep Customer Data encrypted at rest." },
    ],
  });
  const report = checkConsistency(doc);
  const issue = report.issues.find((i) => i.kind === "term_mismatch");
  assert.ok(issue);

  assert.throws(
    () =>
      update(
        doc,
        { type: "applyConsistencyFix", issueId: issue.id, expectedRevision: doc.revision },
        "Casey",
        "viewer",
      ),
    /role/,
  );

  doc = update(
    doc,
    { type: "applyConsistencyFix", issueId: issue.id, expectedRevision: doc.revision },
    "Alex",
    "reviewer",
  );
  const fixChange = doc.changes.find((c) => c.clauseId === "p3" && c.source === "consistency");
  assert.ok(fixChange);
  assert.equal(fixChange.status, "proposed");
  assert.match(fixChange.after, /Client Data encrypted at rest/);

  // Once accepted as tracked, applying another consistency fix to the same paragraph is blocked.
  doc = update(
    doc,
    { type: "decide", ids: [fixChange.id], status: "tracked", expectedRevision: doc.revision },
    "Alex",
    "reviewer",
  );
  const doc2 = {
    ...doc,
    changes: doc.changes.map((c) =>
      c.id === fixChange.id
        ? { ...c, after: "2.1 Provider shall keep Customer Data encrypted at rest." }
        : c,
    ),
  };
  const nextIssue = checkConsistency(doc2).issues.find((i) => i.kind === "term_mismatch");
  assert.ok(nextIssue);
  assert.equal(nextIssue.fixable, true);
  assert.throws(
    () =>
      update(
        doc2,
        { type: "applyConsistencyFix", issueId: nextIssue.id, expectedRevision: doc2.revision },
        "Alex",
        "reviewer",
      ),
    /tracked change/i,
  );
});

test("3-mode review scope and hiddenRedlines isolate tracked edits, round deltas, and silent counterparty changes", () => {
  const doc = makeDoc([
    "1. Fees are payable within 30 days.",
    "2. Liability is capped at 12 months of fees.",
    "3. Either party may terminate on 30 days notice.",
  ]);
  doc.changes.push({
    id: "c1",
    clauseId: "p1",
    status: "tracked",
    before: doc.clauses[0].text,
    after: "1. Fees are payable within 45 days.",
    author: "Pat",
  });
  assert.deepEqual([...trackedClauseIds(doc)], ["p1"]);
  assert.equal(scopedClauseIds(doc, { reviewScopeMode: "entire" }), null);
  assert.deepEqual([...scopedClauseIds(doc, { reviewScopeMode: "tracked_changes" })], ["p1"]);

  // Send Round 1 and record a returned copy with an UNTRACKED (hidden) edit on clause 2.
  applyRound(doc, { type: "round", name: "Round 1", mode: "redline" }, "Alex", "owner");
  const round = doc.rounds[0];
  const returned = makeDoc([
    "1. Fees are payable within 45 days.",
    "2. Liability is capped at 1 month of fees.",
    "3. Either party may terminate on 30 days notice.",
  ]);
  applyRound(
    doc,
    { type: "return", roundId: round.id, name: "Vendor_Return_v1.docx", doc: returned },
    "Alex",
    "owner",
  );

  const sinceScope = scopedClauseIds(doc, {
    reviewScopeMode: "since_version",
    baselineRoundId: round.id,
  });
  assert.ok(sinceScope.has("p2"));
  assert.ok(!sinceScope.has("p3"));

  const hidden = hiddenRedlines(doc);
  assert.equal(hidden.count, 1);
  assert.equal(hidden.roundId, round.id);
  assert.equal(hidden.items[0].clauseId, "p2");
  assert.equal(hidden.items[0].tracking, "Untracked");
});

test("HTTP /api/consistency and applyConsistencyFix enforce permissions and return reports", async (t) => {
  const cfg = options(t, true);
  const ownerUser = { name: "Alex Owner", username: "alex", password: "long test passphrase" };
  await Workspace.init(cfg, ownerUser);
  const { call, login } = await serve(t, cfg);
  const owner = await login(ownerUser);
  await call(
    "access",
    {
      type: "add",
      name: "Morgan Viewer",
      username: "morgan",
      role: "viewer",
      password: "viewer test passphrase",
    },
    200,
    owner,
  );
  const viewer = await login({ username: "morgan", password: "viewer test passphrase" });
  const doc = await call("doc", undefined, 200, owner);
  const id = doc.id;

  const con = await call(`consistency?id=${encodeURIComponent(id)}`, undefined, 200, owner);
  assert.ok(Array.isArray(con.issues));
  assert.ok(Array.isArray(con.definedTerms));
  assert.equal(typeof con.checkedReferences, "number");

  // Viewer cannot apply fixes
  await call(
    `action?id=${encodeURIComponent(id)}`,
    {
      author: "Morgan Viewer",
      action: { type: "applyConsistencyFix", issueId: "nonexistent", expectedRevision: doc.revision },
    },
    403,
    viewer,
  );
});
