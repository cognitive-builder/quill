import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { defaults, sample } from "../src/domain/review.js";
import { create, update } from "../src/server/state.js";
import { fakeProvider } from "../src/domain/model.js";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";
import {
  collectPlaybookDraft,
  evaluatePlaybook,
  findingId,
  starterDpa,
  starterMsa,
  starterNda,
  validatePlaybook,
} from "../src/domain/playbook.js";

const act = (doc, action, role = "owner") =>
  update(doc, { expectedRevision: doc.revision, ...action }, "Test reviewer", role);

const twoRules = {
  name: "Payment and notice",
  kind: "custom",
  rules: [
    {
      id: "pb:pay-window",
      name: "Payment window",
      instruction: "Invoices should be payable in thirty days. Twenty days is fallback.",
      preferred: "thirty (30) days",
      fallback: "twenty (20) days",
      unacceptable: ["fifteen (15) days"],
      priority: "High",
      escalation: "Ask finance.",
    },
    {
      id: "pb:written-change",
      name: "Written amendments",
      instruction: "Amendments must be in writing.",
      preferred: "Any amendment must be in writing and signed by both parties.",
      fallback: "Any amendment must be in writing",
      unacceptable: ["Amendments may be oral"],
      priority: "Low",
    },
  ],
};

test("starter playbooks expose MSA regex ids plus NDA and DPA rule text", () => {
  const msa = starterMsa();
  const nda = starterNda();
  const dpa = starterDpa();
  assert.equal(msa.kind, "msa");
  assert.deepEqual(
    msa.rules.map((rule) => rule.id),
    ["payment", "renewal", "confidentiality", "ownership", "liability", "indemnity", "cure", "law", "amendments"],
  );
  assert.ok(nda.rules.every((rule) => rule.id.startsWith("pb:") && rule.instruction && rule.preferred));
  assert.ok(dpa.rules.every((rule) => rule.id.startsWith("pb:") && rule.fallback));
  assert.throws(() => validatePlaybook({ name: "Empty", rules: [] }), /1–40/);
});

test("authored rules report Passed, Fallback acceptable, Flagged, Missing, and Needs review", () => {
  const book = validatePlaybook(twoRules);
  const flagged = evaluatePlaybook(sample(), book);
  assert.equal(flagged.find((row) => row.ruleId === "pb:pay-window").outcome, "Flagged");
  assert.match(flagged.find((row) => row.ruleId === "pb:pay-window").after, /thirty \(30\) days/);
  const fallbackDoc = {
    clauses: [{ id: "p1", kind: "p", text: "Client shall pay invoices within twenty (20) days of receipt." }],
  };
  assert.equal(evaluatePlaybook(fallbackDoc, book, {}, "pb:pay-window")[0].outcome, "Fallback acceptable");
  const passedDoc = {
    clauses: [{ id: "p1", kind: "p", text: "Client shall pay invoices within thirty (30) days of receipt." }],
  };
  assert.equal(evaluatePlaybook(passedDoc, book, {}, "pb:pay-window")[0].outcome, "Passed");
  const missingDoc = { clauses: [{ id: "p1", kind: "p", text: "The parties will cooperate in good faith." }] };
  assert.equal(evaluatePlaybook(missingDoc, book, {}, "pb:pay-window")[0].outcome, "Missing");
  const reviewDoc = {
    clauses: [{ id: "p1", kind: "p", text: "Payment timing and invoice windows are described in the order form." }],
  };
  assert.equal(evaluatePlaybook(reviewDoc, book, {}, "pb:pay-window")[0].outcome, "Needs review");
});

test("save a two-rule playbook, reload, and run cites those rule ids", () => {
  const opened = create("sample");
  const saved = act(opened, { type: "policy", name: "Payment and notice", settings: { ...defaults, playbook: twoRules } });
  const policy = saved.policies.at(-1);
  assert.equal(policy.version, 1);
  assert.equal(policy.playbook.rules.length, 2);
  const reloaded = structuredClone(saved);
  const ran = act(reloaded, {
    type: "run",
    settings: { ...defaults, playbookId: policy.id, playbook: policy.playbook, playbookVersion: 1 },
  });
  const ids = ran.rules.filter((row) => row.revision === ran.revision).map((row) => row.ruleId);
  assert.deepEqual(ids.sort(), ["pb:pay-window", "pb:written-change"]);
  assert.ok(ran.rules.every((row) => row.id === findingId(row.ruleId, row.clauseId)));
  const again = act(ran, {
    type: "policy",
    name: "Payment and notice",
    settings: { ...defaults, playbook: twoRules },
  });
  assert.equal(again.policies.at(-1).version, 2);
});

test("run one rule leaves other findings unchanged", () => {
  const opened = create("sample");
  const saved = act(opened, { type: "policy", name: "Payment and notice", settings: { ...defaults, playbook: twoRules } });
  const playbook = saved.policies.at(-1).playbook;
  const all = act(saved, {
    type: "run",
    settings: { ...defaults, playbookId: saved.policies.at(-1).id, playbook },
  });
  const other = all.rules.find((row) => row.ruleId === "pb:written-change");
  const one = act(all, {
    type: "run",
    ruleId: "pb:pay-window",
    settings: { ...defaults, playbookId: saved.policies.at(-1).id, playbook },
  });
  const kept = one.rules.find((row) => row.ruleId === "pb:written-change");
  assert.equal(kept.outcome, other.outcome);
  assert.equal(kept.revision, other.revision);
  assert.equal(kept.id, other.id);
  assert.equal(one.rules.find((row) => row.ruleId === "pb:pay-window").revision, one.revision);
});

test("fallback toggle swaps wording and records position Fallback", () => {
  const opened = create("sample");
  const saved = act(opened, { type: "policy", name: "Payment and notice", settings: { ...defaults, playbook: twoRules } });
  const ran = act(saved, {
    type: "run",
    settings: { ...defaults, playbookId: saved.policies.at(-1).id, playbook: saved.policies.at(-1).playbook },
  });
  const change = ran.changes.find((row) => row.ruleId === "pb:pay-window" && row.status === "proposed");
  assert.ok(change.fallback);
  const next = act(ran, {
    type: "propose",
    id: change.id,
    clauseId: change.clauseId,
    after: change.fallback,
    position: "Fallback",
    reason: change.reason,
  });
  const toggled = next.changes.find((row) => row.id === change.id);
  assert.equal(toggled.position, "Fallback");
  assert.equal(toggled.after, change.fallback);
  assert.equal(next.rules.find((row) => row.changeId === change.id).outcome, "Fallback acceptable");
});

test("reviewer can run a playbook and cannot save", () => {
  const opened = create("sample");
  assert.throws(
    () => act(opened, { type: "policy", name: "Nope", settings: { ...defaults, playbook: twoRules } }, "reviewer"),
    /role/,
  );
  const saved = act(opened, { type: "policy", name: "Payment and notice", settings: { ...defaults, playbook: twoRules } });
  const ran = act(
    saved,
    {
      type: "run",
      settings: { ...defaults, playbookId: saved.policies.at(-1).id, playbook: saved.policies.at(-1).playbook },
    },
    "reviewer",
  );
  assert.ok(ran.rules.some((row) => row.ruleId === "pb:pay-window"));
});

test("MSA fallback override can mark a finding Fallback acceptable", () => {
  const text = "Client must pay within 30 days of receipt.";
  const doc = create("pay", { title: "Pay", clauses: [{ id: "p1", kind: "p", text }] });
  const ran = act(doc, {
    type: "run",
    settings: {
      ...defaults,
      overrides: { payment: { preferred: "forty-five (45) days", fallback: "30 days" } },
    },
  });
  assert.equal(ran.rules.find((row) => row.ruleId === "payment").outcome, "Fallback acceptable");
  assert.equal(ran.changes.filter((row) => row.ruleId === "payment" && row.status === "proposed").length, 1);
});

function options(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-playbook-"));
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
      headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
      body: body && JSON.stringify(body),
    });
  const call = async (route, cookie, body, status = 200) => {
    const res = await request(route, cookie, body);
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  return { call, request };
}

test("generated drafts stay inert until saved, and AI stays off by default", async (t) => {
  const { call } = await serve(t, options(t, { ai: { provider: fakeProvider() } }));
  const before = await call("doc");
  assert.equal((await call("ai")).enabled, false);
  await call("playbooks/generate?id=sample", null, { text: sample().clauses.map((c) => c.text).join("\n") }, 400);
  await call("ai", null, { enabled: true });
  const draft = await call("playbooks/generate?id=sample", null, {
    text: sample().clauses.map((c) => c.text).join("\n"),
    name: "Sample draft",
  });
  assert.equal(draft.draft, true);
  assert.ok(draft.rules.length);
  const afterGenerate = await call("doc");
  assert.equal(afterGenerate.revision, before.revision);
  const ran = await call("action?id=sample", null, {
    author: "Alex",
    action: {
      type: "run",
      expectedRevision: afterGenerate.revision,
      settings: { ...afterGenerate.settings, playbook: { name: "Draft", kind: "custom", rules: draft.rules } },
    },
  });
  assert.equal(ran.changes.filter((change) => change.source === "playbook" && change.status === "proposed").length, 6);
  assert.equal(
    ran.rules.some((row) => String(row.ruleId).startsWith("pb:draft-")),
    false,
  );
});

test("saved playbook run shares finding ids and reviewers cannot save over HTTP", async (t) => {
  const owner = { name: "Jamie Owner", username: "jamie", password: "long test passphrase" };
  const config = options(t, { protectedMode: true, ai: { provider: fakeProvider() } });
  await Workspace.init(config, owner);
  const { call, request } = await serve(t, config);
  const login = async (user) => {
    const res = await request("login", null, user);
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie").split(";")[0];
  };
  const admin = await login(owner);
  await call("access", admin, {
    type: "add",
    username: "sam",
    name: "Sam Editor",
    password: "reviewer test password",
    role: "reviewer",
  });
  const editor = await login({ username: "sam", password: "reviewer test password" });
  const doc = await call("doc", admin);
  await call(
    "action?id=sample",
    editor,
    {
      author: "Sam Editor",
      action: {
        type: "policy",
        expectedRevision: doc.revision,
        name: "Payment and notice",
        settings: { ...defaults, playbook: twoRules },
      },
    },
    403,
  );
  const saved = await call("action?id=sample", admin, {
    author: "Jamie Owner",
    action: {
      type: "policy",
      expectedRevision: doc.revision,
      name: "Payment and notice",
      settings: { ...defaults, playbook: twoRules },
    },
  });
  const playbooks = await call("playbooks", editor);
  assert.ok(playbooks.some((item) => item.id === "starter:nda" && item.playbook.rules.length));
  const policy = saved.policies.at(-1);
  assert.ok(policy.playbook.rules.length === 2);
  const listedBook = playbooks.find((item) => item.id === policy.id);
  assert.ok(listedBook.playbook.rules[0].ladder.standard);
  assert.ok(listedBook.playbook.rules[0].ladder.walk_away);
  assert.equal(listedBook.history.rules["pb:pay-window"].hasHistory, false);
  assert.equal(listedBook.history.rules["pb:pay-window"].offStandardPct, null);
  const ran = await call("action?id=sample", editor, {
    author: "Sam Editor",
    action: {
      type: "run",
      expectedRevision: saved.revision,
      settings: { ...defaults, playbookId: policy.id },
    },
  });
  const web = await call("doc?id=sample", editor);
  const word = await call("doc?id=sample", admin);
  assert.deepEqual(
    web.rules.map((row) => row.id),
    word.rules.map((row) => row.id),
  );
  assert.ok(ran.rules.some((row) => row.ruleId === "pb:pay-window"));
  const afterRun = (await call("playbooks", editor)).find((item) => item.id === policy.id);
  assert.equal(afterRun.history.rules["pb:pay-window"].hasHistory, true);
  assert.equal(typeof afterRun.history.rules["pb:pay-window"].offStandardPct, "number");
  const listed = await call("policies", editor);
  assert.equal(listed.find((item) => item.id === policy.id).playbook.rules[0].id, "pb:pay-window");
});

test("fake generator returns editable draft rules", async () => {
  const draft = await collectPlaybookDraft(sample().clauses.map((c) => c.text).join("\n"), "Sample", {
    enabled: true,
    complete: (request) => fakeProvider().complete(request),
  });
  assert.equal(draft.draft, true);
  assert.ok(draft.rules[0].preferred);
});
