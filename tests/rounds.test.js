import test from "node:test";
import assert from "node:assert/strict";
import { applyRound } from "../src/domain/rounds.js";

const draft = (...lines) => ({
  revision: 1,
  title: "Terms",
  changes: [],
  comments: [],
  clauses: lines.map((text, i) => ({ id: `p${i}`, kind: "p", text })),
});
const revision = (doc, index, after, status = "tracked") => {
  const p = doc.clauses[index];
  const c = {
    id: `c${index}`,
    clauseId: p.id,
    title: "Payment terms",
    priority: "High",
    reason: "Align with the billing cycle.",
    author: "Pat",
    status,
    before: p.text,
    after,
  };
  doc.changes.push(c);
  return c;
};
const run = (doc, a, role = "owner") => applyRound(doc, a, "Alex", role);
function sent(doc, mode = "redline", name = "November terms") {
  run(doc, { type: "round", name, mode });
  return doc.rounds.at(-1);
}
function compare(doc, returned) {
  const round = doc.rounds.at(-1);
  run(doc, { type: "return", name: "Reply.docx", roundId: round.id, doc: returned });
  const result = round.returns.at(-1);
  const decide = (issue, decision = "accept", options = {}, role) =>
    run(
      doc,
      {
        type: "returnDecision",
        roundId: round.id,
        returnId: result.id,
        issueId: issue.id,
        decision,
        ...options,
      },
      role,
    );
  return { result, issues: result.issues, decide };
}

test("named rounds freeze tracked projection, exclude suggestions and retain prior rationale", () => {
  const doc = draft("Net 10", "Confidentiality", "New York");
  revision(doc, 0, "Net 30");
  revision(doc, 1, "Keep confidential", "proposed");
  revision(doc, 2, "Delaware", "rejected");
  const round = sent(doc);
  assert.deepEqual(
    round.sent.map((p) => p.text),
    ["Net 30", "Confidentiality", "New York"],
  );
  assert.equal(round.sent[2].prior.reason, "Align with the billing cycle.");
  assert.equal(sent(doc, "clean", "Clean copy").sent[0].text, "Net 30");
  assert.equal(sent(doc, "original", "Original").sent[0].text, "Net 10");
  assert.throws(() => sent(doc, "clean", "  ORIGINAL  "), /unique/);
  doc.changes[0].after = "New edit";
  doc.clauses[0].text = "Other edit";
  assert.equal(round.sent[0].pending.after, "Net 30");
  assert.equal(round.sent[0].base, "Net 10");
});

test("prioritizes silent risks and links unchanged usage; a deletion does not shift subsequent matches", () => {
  const doc = draft(
    "1. “Case File” means the report.",
    "2. Fees are USD 2,500.",
    "3. Notify us 20 days before renewal.",
    "4. Keep the Case File secure.",
    "5. Delete private records on expiry.",
    "6. Direct notices to Operations.",
  );
  const reply = draft(
    "1. “Case Record” means the report.",
    "2. Fees are USD 3,500.",
    "3. Notify us 45 days before renewal.",
    "4. Keep the Case File secure.",
    "6. Direct notices to Operations.",
  );
  revision(reply, 4, "6. Direct notices to Finance.");
  reply.comments.push({
    clauseId: "p4",
    author: "Sam",
    text: "Private.",
    audience: "external",
    replies: [{ author: "Lee", text: "Noted." }],
  });
  sent(doc);
  const { issues, result } = compare(doc, reply);
  assert.deepEqual(
    issues.map((i) => i.tags[0]),
    ["Inconsistent defined term", "Amount", "Deadline", "Deleted clause", "Wording"],
  );
  assert.deepEqual(issues[0].related, [3]);
  assert.equal(issues[1].details[0], "Amount changed from USD 2,500 to USD 3,500");
  assert.equal(issues[2].details[0], "Deadline changed from 20 days to 45 days");
  const uptime = draft("Service credits are 10% if uptime falls below 99.9%.");
  sent(uptime);
  const slipped = compare(uptime, draft("Service credits are 10% if uptime falls below 99.5%."));
  assert.equal(slipped.issues[0].details[0], "Amount changed from 99.9% to 99.5%");
  assert.equal(issues[3].target, -1);
  assert.equal(issues[4].source, 5);
  assert.equal(issues[4].target, 4);
  assert.equal(issues[4].tracking, "Tracked");
  assert.ok(issues.slice(0, 4).every((i) => i.priority === "High" && i.tracking === "Untracked"));
  assert.deepEqual(
    result.rows[4].notes.map((n) => n.audience),
    ["internal", "internal"],
  );
  assert.deepEqual(doc.comments, []);
});

test("counter is a tracked edit from returned wording; keeps superseded history and unrelated work", () => {
  const doc = draft("Pay in 15 days", "Keep this");
  const old = revision(doc, 0, "Pay in 30 days");
  const unrelated = revision(doc, 1, "Other proposal", "proposed");
  sent(doc);
  const { issues, decide } = compare(doc, draft("Pay in 45 days", "Keep this"));
  const issue = issues[0];
  assert.throws(() => decide(issue, "counter", { after: "Pay in 45 days" }), /differs/);
  assert.throws(() => decide(issue, "accept", {}, "viewer"), /Viewers/);
  const after = "Pay in 35 days";
  decide(issue, "counter", { after, reason: "Split the difference." });
  assert.equal(doc.clauses[0].text, "Pay in 45 days");
  const [change] = doc.changes;
  assert.equal(change.before, doc.clauses[0].text);
  assert.equal(change.after, after);
  assert.equal(change.status, "tracked");
  assert.equal(change.reason, "Split the difference.");
  assert.equal(old.status, "stale");
  assert.equal(old.supersededBy, change.id);
  assert.equal(unrelated.status, "proposed");
  assert.throws(() => decide(issue), /already/);
});

test("approval request preserves text, restricts resolution and keeps decision history", () => {
  const doc = draft("Net 30");
  sent(doc);
  const {
    issues: [issue],
    decide,
  } = compare(doc, draft("Net 60"));
  assert.throws(() => decide(issue, "escalate", { owner: " " }), /approval owner/);
  decide(issue, "escalate", { owner: "Finance", reason: "Cash flow" }, "reviewer");
  assert.equal(doc.clauses[0].text, "Net 30");
  assert.equal(doc.comments[0].audience, "internal");
  assert.equal(doc.comments[0].clauseId, doc.clauses[0].id);
  assert.match(doc.comments[0].text, /Finance.*\nCash flow/);
  assert.throws(() => decide(issue, "accept", {}, "reviewer"), /owner/);
  assert.throws(() => run(doc, { type: "round", mode: "clean", name: "Next" }, "reviewer"), /owner/);
  decide(issue);
  assert.equal(doc.clauses[0].text, "Net 60");
  assert.deepEqual(
    issue.decisions.map((d) => d.decision),
    ["escalate", "accept"],
  );
  assert.equal(issue.decisions[0].owner, "Finance");
  assert.equal(doc.changes[0].approvedBy, "Alex");
  assert.equal(doc.comments[0].resolved, true);
  assert.equal(doc.comments[0].replies[0].audience, "internal");
});

test("blocks stale paragraph, changed proposal, original-mode pending edits and obsolete returns", () => {
  for (const cause of ["text", "proposal", "original", "native", "escalated", "return", "round"]) {
    const doc = draft("Net 15");
    const c = revision(doc, 0, "Net 30", cause === "proposal" ? "proposed" : "tracked");
    sent(doc, cause === "original" ? "original" : "redline");
    const { issues, decide } = compare(doc, draft("Net 45"));
    if (cause === "text") doc.clauses[0].text = "Changed by Sam";
    if (cause === "proposal") c.after = "Changed proposal";
    if (cause === "native") c.nativeOnly = true;
    if (cause === "escalated") c.escalated = true;
    if (cause === "return") compare(doc, draft("Net 90"));
    if (cause === "round") sent(doc, "clean", "Next round");
    const prior = structuredClone(doc);
    assert.throws(() => decide(issues[0]), { status: 409 });
    assert.deepEqual(doc, prior);
  }
});

test("accepting moves, additions and removals in reverse preserves stable IDs and anchors", () => {
  const doc = draft("Alpha", "Bravo", "Charlie", "Delta", "Echo");
  doc.comments.push({ clauseId: "p3", text: "Legal" });
  sent(doc);
  const reply = draft("Alpha", "Charlie", "Golf", "Hotel", "Echo", "Bravo");
  const { issues, decide } = compare(doc, reply);
  assert.equal(issues.filter((i) => i.tags.includes("Moved clause")).length, 1);
  for (const i of issues.toReversed()) decide(i);
  assert.deepEqual(
    doc.clauses.map((p) => p.text).filter(Boolean),
    reply.clauses.map((p) => p.text),
  );
  assert.equal(doc.clauses.at(-1).id, "p1");
  assert.equal(doc.clauses.find((p) => p.id === doc.comments[0].clauseId).text, "");
});

test("mixed changes are not credited solely to Word; native-only returned revisions stay blocked", () => {
  const doc = draft("Fees are $50 due in 15 days.");
  const reply = draft("Fees are $75 due in 15 days.");
  const c = revision(reply, 0, "Fees are $75 due in 10 days.");
  c.nativeOnly = true;
  sent(doc);
  const { issues, decide } = compare(doc, reply);
  assert.equal(issues[0].tracking, "Mixed");
  assert.deepEqual(issues[0].tags, ["Amount", "Deadline"]);
  assert.throws(() => decide(issues[0]), /Word/);
});

test("unchanged tracked edits and repeated paragraphs are not new issues", () => {
  const doc = draft("Alpha", "Repeat", "Repeat", "Delta");
  revision(doc, 0, "Alfa");
  revision(doc, 3, "");
  sent(doc);
  assert.deepEqual(compare(doc, structuredClone(doc)).issues, []);
  assert.deepEqual(compare(doc, draft("Alfa", "Repeat", "Repeat")).issues, []);
});

test("a changed occurrence of repeated wording targets the right source; standalone prices stay paired", () => {
  const doc = draft("Net 30", "Net 30", "$49.00");
  sent(doc);
  const { issues, decide } = compare(doc, draft("Net 45", "Net 30", "$65.00"));
  assert.equal(issues.length, 2);
  assert.deepEqual(issues[0].tags, ["Deadline"]);
  assert.deepEqual(issues[1].tags, ["Amount"]);
  decide(issues[0]);
  assert.equal(doc.clauses[0].text, "Net 45");
  assert.equal(doc.clauses[1].text, "Net 30");
});

test("tracked paragraph deletion can be countered by restoring the sent text", () => {
  const doc = draft("Store all logs.", "Preserve audit access.");
  sent(doc);
  const reply = structuredClone(doc);
  revision(reply, 0, "");
  const { issues, decide } = compare(doc, reply);
  assert.equal(issues.length, 1);
  assert.equal(issues[0].tracking, "Tracked");
  assert.equal(issues[0].tags[0], "Deleted clause");
  decide(issues[0], "counter", { after: "Store all logs." });
  assert.equal(doc.changes[0].before, "");
  assert.equal(doc.changes[0].after, "Store all logs.");
  assert.equal(doc.changes[0].status, "tracked");
});
