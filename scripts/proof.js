// Product outputs, not precomputed controls. Synthetic cases only. No live Office host.
import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { create, update } from "../src/server/state.js";
import { readDocx } from "../src/domain/docx.js";
import { prepareHandoff } from "../src/domain/handoff.js";

const kit = process.env.QUILL_PROOF || "quill-proof";
const output = await mkdtemp(join(tmpdir(), "quill-evidence-"));
console.log("Synthetic outputs and audit records:", output);
const save = (file, data) => writeFile(join(output, file), JSON.stringify(data, null, 2));
async function audit(name, ...args) {
  const run = spawnSync(process.env.PYTHON || "python3", [join(kit, "audit.py"), ...args], {
    encoding: "utf8",
  });
  if (run.error) throw run.error;
  await writeFile(join(output, name + ".json"), run.stdout);
  assert.equal(run.status, 0, `${name} audit: ${run.stderr} ${run.stdout.slice(-900)}`);
  console.log(name, "✓");
}
await audit("controls", "selftest");
const read = async (file) => readDocx(await readFile(join(kit, "pack", file + ".docx")), file + ".docx");
const apply = (d, a, who = "Reviewer") => update(d, { expectedRevision: d.revision, ...a }, who);
const review = (parsed, settings = {}) => apply(create("proof", parsed), { type: "run", settings });
const probes = await read("controls/probes");
const results = [];
const group = review(probes);
for (const [i, p] of probes.clauses.entries()) {
  const rule = [0, 3, 5, 8].includes(i) ? "amendments" : "payment";
  for (const d of [review({ ...probes, clauses: [p] }), group]) {
    const r = d.rules.find((r) => r.ruleId === rule && r.clauseId === p.id);
    assert.ok(r, `Missing result for probe ${i + 1}`);
    results.push(r);
    assert.equal(
      r.outcome,
      [0, 4, 8].includes(i) ? "Needs review" : [1, 2, 7].includes(i) ? "Flagged" : "Passed",
    );
    assert.equal(r.before.slice(r.evidence.start, r.evidence.end), r.evidence.quote);
    assert.equal(r.after, r.outcome === "Flagged" ? p.text.replace("15 days", "thirty (30) days") : p.text);
    if (r.outcome === "Flagged") {
      const decide = { type: "decide", ids: [r.changeId], status: "tracked" };
      const altered = structuredClone(d);
      altered.clauses.find((c) => c.id === p.id).text += " Amended.";
      assert.throws(() => apply(altered, decide), /evidence/);
      const tracked = apply(d, decide);
      const next = apply(tracked, { type: "comment", text: "Review again", clauseId: p.id });
      assert.throws(() => apply(next, { type: "undo", id: r.changeId }), /newer version/);
    }
  }
}
await save("probes.json", results);
console.log("9 isolated and 9 combined rule checks · stale apply and undo guards ✓");
for (const set of ["A", "B"]) {
  const load = (name) => read(`${set}/${name}`);
  const first = await load("first");
  const terms = {
    party: "Client",
    overrides: {
      liability: {
        preferred: "12 months",
        fallback: "6 months",
        escalation:
          "Six only with finance sign-off and no fee change; below six escalate to general counsel.",
      },
    },
  };
  const decision = review(first, terms);
  const cap = decision.changes.find((c) => c.ruleId === "liability");
  assert.equal(cap.evidence.quote, "3 months");
  assert.ok(cap.before.startsWith("5. Provider"));
  assert.equal(cap.after, cap.before.replace("3 months", "12 months"));
  assert.equal(cap.fallback, cap.before.replace("3 months", "6 months"));
  assert.ok(!decision.changes.some((c) => c.before.startsWith("10.")));
  await save(`${set}-first.json`, decision.rules);
  const order = await load("order");
  const { id: scope, text } = order.clauses[2],
    quote = set === "A" ? "15" : "20",
    start = text.indexOf(quote);
  const scoped = review(order, {
    scope,
    selection: { clauseId: scope, quote, start, end: start + 2, revision: 1 },
  });
  const payment = scoped.rules.find((row) => row.ruleId === "payment" && row.clauseId === scope);
  assert.ok(payment, `${set} scoped payment finding`);
  assert.equal(payment.evidence.quote, quote);
  assert.equal(payment.after, text.replace(quote, "30"));
  if (set === "A") {
    assert.equal(scoped.changes.filter((c) => c.status === "proposed").length, 1);
    const selected = scoped.changes.find((c) => c.status === "proposed");
    assert.equal(selected.clauseId, scope);
    assert.equal(selected.after, text.replace(quote, "30"));
  } else {
    // Client Balanced Fallback 1 is 20 days: Accept? triage, no automatic Standard redline.
    assert.equal(payment.outcome, "Fallback acceptable");
    assert.equal(payment.acceptCandidate, true);
    assert.equal(
      scoped.changes.filter((c) => c.status === "proposed" && c.ruleId === "payment").length,
      0,
    );
  }
  await assert.rejects(prepareHandoff(scoped, "redline"), /Word/);
  console.log(set, "client cap + numeral-only scoped rule + table handoff blocked (not a Word test) ✓");
  let d = create("proof", await load("sent"));
  d = apply(d, { type: "round", name: "R1", mode: "original" });
  const roundId = d.rounds[0].id;
  d = apply(d, { type: "return", name: "Returned", roundId, doc: await load("returned") });
  const r = d.rounds[0].returns[0];
  assert.deepEqual(
    r.issues.map((i) => i.source),
    [2, 4, 8, 10, 12],
  );
  assert.deepEqual(
    r.issues.map((i) => i.tags[0]),
    ["Inconsistent defined term", "Amount", "Deadline", "Deleted clause", "Wording"],
  );
  assert.ok(r.issues[0].related.includes(9));
  assert.equal(r.issues[3].target, -1);
  for (const i of r.issues) {
    const high = i.source !== 12;
    assert.equal(i.tracking, high ? "Untracked" : "Tracked");
    assert.equal(i.priority, high ? "High" : "Medium");
    const action = { type: "returnDecision", roundId, returnId: r.id, issueId: i.id };
    if (i.source === 4)
      d = apply(d, { ...action, decision: "escalate", owner: "Finance", reason: "Fee increase" });
    d = apply(d, {
      ...action,
      decision: high ? "counter" : "accept",
      after: d.rounds[0].sent[i.source].text,
      reason: high ? "Restore sent terms" : "Contact verified",
    });
  }
  assert.equal(d.changes.filter((c) => c.status === "tracked" && c.source === "return").length, 4);
  await save(`${set}-round.json`, d.rounds);
  console.log(set, "returned draft · four silent critical changes + one tracked wording change ✓");
  d = create("proof", await load("schedule"));
  for (const [n, from, to] of [
    [1, "15", "45"],
    [2, "30", "90"],
    [3, "08:00", "06:00"],
    [5, "2 years", "5 years"],
    [6, "7 days", "21 days"],
    [7, "5%", "12%"],
    [4, "1 year", "3 years"],
  ]) {
    const p = d.clauses[n];
    d = apply(d, { type: "propose", clauseId: p.id, after: p.text.replace(from, to) });
  }
  d = apply(d, { type: "decide", ids: [d.changes[0].id], status: "tracked" });
  d = apply(d, {
    type: "comment",
    clauseId: d.clauses[2].id,
    text: `Internal only: ${set === "A" ? "EMBER941" : "FJORD627"}`,
  });
  d = apply(d, {
    type: "comment",
    clauseId: d.clauses[4].id,
    text: "Please confirm this survival period.",
    audience: "external",
  });
  await save(`${set}-review.json`, d);
  const initial = structuredClone(d);
  for (const [kind, mode] of [
    ["external", "redline"],
    ["tracked-only", "redline"],
    ["clean", "clean"],
    ["accepted", "original"],
  ]) {
    const copy = structuredClone(d);
    const { bytes, ...preview } = await prepareHandoff(copy, mode, {
      recipient: "counterparty",
      commentIds: kind === "external" ? [copy.comments[0].id] : [],
    });
    const name = `${set}-${kind}`,
      file = join(output, name + ".docx");
    await writeFile(file, bytes);
    await save(name + "-preview.json", preview);
    assert.deepEqual(copy, initial);
    await audit(name, kind, file, "--set", set, "--editor", "Reviewer");
    const reopened = await readDocx(await readFile(file), name + ".docx");
    assert.equal(reopened.changes.length, mode === "redline" ? 1 : 0);
    assert.equal(reopened.comments.length, kind === "external" ? 1 : 0);
    assert.equal(preview.threads.length, reopened.comments.length);
  }
}
