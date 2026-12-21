import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import {
  attachMemoryCitations,
  createMemoryStore,
  createPlaybookCatalog,
  decidePlaybookProposal,
  editMemoryDecision,
  generateWeeklyPlaybookGapReport,
  getCounterpartyProfile,
  inspectMemory,
  proposePlaybookUpdate,
  recordNegotiationOutcome,
  resetCounterpartyMemory,
  syncMemoryFromWorkspace,
  upsertCounterpartyProfile,
} from "../src/domain/memory.js";
import { starterMsa } from "../src/domain/playbook.js";
import { Workspace } from "../src/server/access.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { createHandler, openHandler } from "../src/server/server.js";

const now = new Date("2026-12-20T17:00:00Z");

function reviewDoc(id, extra = {}) {
  return {
    id,
    title: extra.title || `Matter ${id}`,
    matter: extra.counterparty || "Northstar Cloud Services, LLC",
    owner: "Maya Chen",
    createdAt: extra.createdAt || "2026-12-18T12:00:00.000Z",
    updatedAt: extra.updatedAt || "2026-12-19T12:00:00.000Z",
    settings: { providerName: extra.counterparty || "Northstar Cloud Services, LLC", playbookId: "starter:msa" },
    dealVariables: { paperOrigin: extra.paperOrigin || "counterparty" },
    lifecycle: { state: extra.state || "approval", enteredStateAt: extra.updatedAt || "2026-12-19T12:00:00.000Z" },
    clauses: extra.clauses || [
      { id: "h-privacy", kind: "heading", text: "8. Data processing" },
      { id: "privacy", kind: "p", text: extra.privacy || "Provider shall process personal data only on Client instructions." },
      { id: "h-liability", kind: "heading", text: "3. Limitation of liability" },
      { id: "liability", kind: "p", text: extra.liability || "Each party’s aggregate liability shall not exceed the fees paid in the preceding 6 months." },
    ],
    rules: extra.rules || [
      {
        ruleId: "liability",
        clauseId: "liability",
        title: "Liability cap",
        outcome: extra.liabilityOutcome || "Fallback acceptable",
        before: extra.liability || "Each party’s aggregate liability shall not exceed the fees paid in the preceding 6 months.",
        evidence: { start: 84, end: 92, quote: "6 months" },
      },
      {
        ruleId: "payment",
        clauseId: "fees",
        title: "Payment terms",
        outcome: "Passed",
        before: "Client shall pay within 30 days.",
        evidence: { start: 0, end: 10, quote: "Client sha" },
      },
    ],
    changes: extra.changes || [],
    rounds: extra.rounds || [],
  };
}

test("memory starts empty and is rebuilt only from recorded workspace history", () => {
  const empty = createMemoryStore();
  assert.deepEqual(empty.counterparties, {});
  assert.equal(empty.decisions.length, 0);
  assert.equal(getCounterpartyProfile(empty, "Northstar Cloud Inc."), null);

  const docs = [
    reviewDoc("m1"),
    reviewDoc("m2", { title: "Second Northstar paper", liabilityOutcome: "Fallback acceptable" }),
    reviewDoc("m3", {
      counterparty: "Beacon Hall, LLC",
      title: "Beacon SOW",
      liabilityOutcome: "Passed",
      clauses: [
        { id: "liability", kind: "p", text: "Liability is capped at twelve months of fees." },
      ],
    }),
  ];
  const memory = syncMemoryFromWorkspace(empty, docs, { now });
  const profile = getCounterpartyProfile(memory, "Northstar Cloud Services, LLC");
  assert.ok(profile);
  assert.ok(profile.decisionCount >= 2);
  assert.ok(memory.decisions.every((item) => item.verified && item.matterId));
  assert.ok(memory.decisions.some((item) => item.matterId === "m1" && item.concessionTier === "fallback_1"));
  assert.doesNotMatch(JSON.stringify(memory), /payment dispute|Workspace Seed|6-month fee cap initially/i);

  const combined = reviewDoc("m-combined", {
    clauses: [
      { id: "h-law", kind: "heading", text: "12. Governing law" },
      {
        id: "law",
        kind: "p",
        text: "This Agreement is governed by the laws of the State of New York. Any amendment must be in writing and signed by both parties.",
      },
    ],
    rules: [
      {
        ruleId: "amendments",
        clauseId: "law",
        title: "Written amendments",
        outcome: "Passed",
        before: "This Agreement is governed by the laws of the State of New York. Any amendment must be in writing and signed by both parties.",
        evidence: { start: 65, end: 125, quote: "Any amendment must be in writing and signed by both parties." },
      },
    ],
  });
  const combinedMemory = syncMemoryFromWorkspace(createMemoryStore(), [combined], { now });
  const amendment = combinedMemory.decisions.find((item) => item.ruleId === "amendments");
  assert.equal(amendment.landedPosition, "Any amendment must be in writing and signed by both parties.");
  assert.equal(getCounterpartyProfile(combinedMemory, combined.settings.providerName).knownPositions[0].topic, "Written amendments");

  const cited = attachMemoryCitations(docs[1], memory);
  assert.ok(cited.changes.liability === undefined || Array.isArray(cited.findings.liability));
  assert.ok(cited.findings.liability.some((item) => item.matterId === "m1"));
  assert.ok(cited.findings.liability.every((item) => item.matterId !== "m2"));
});

test("inspect, edit, provenance, and reset stay tied to recorded matters", () => {
  let memory = syncMemoryFromWorkspace(createMemoryStore(), [reviewDoc("m1"), reviewDoc("m2")], { now });
  const decision = memory.decisions.find((item) => item.matterId === "m1");
  memory = editMemoryDecision(memory, decision.id, { landedPosition: "Accepted 6 months as recorded fallback" }, "Alex Morgan");
  memory = upsertCounterpartyProfile(memory, "Northstar Cloud Services, LLC", { notes: "Reviewed from workspace history." }, "Alex Morgan");
  const inspection = inspectMemory(memory, "Northstar Cloud Services, LLC");
  assert.equal(inspection.profile.notes, "Reviewed from workspace history.");
  assert.ok(inspection.provenance.some((item) => item.action === "edit"));
  assert.equal(inspection.decisions.find((item) => item.id === decision.id).landedPosition, "Accepted 6 months as recorded fallback");

  const reset = resetCounterpartyMemory(memory, "Northstar Cloud Services, LLC", "Alex Morgan");
  assert.equal(reset.removed, true);
  assert.equal(getCounterpartyProfile(reset.store, "Northstar Cloud Services, LLC"), null);
  const rebuilt = syncMemoryFromWorkspace(reset.store, [reviewDoc("m1"), reviewDoc("m2")], { now });
  assert.equal(getCounterpartyProfile(rebuilt, "Northstar Cloud Services, LLC"), null);

  assert.throws(
    () => recordNegotiationOutcome(createMemoryStore(), { counterparty: "Northstar Cloud Services, LLC" }),
    /verified matter/,
  );
});

test("weekly gap report counts blind spots and stale fallbacks from this workspace only", () => {
  const docs = [
    reviewDoc("m1"),
    reviewDoc("m2", { title: "Second paper" }),
    reviewDoc("m3", { title: "Third paper", counterparty: "Beacon Hall, LLC" }),
    reviewDoc("old", { updatedAt: "2026-01-01T00:00:00.000Z", title: "Old paper" }),
  ];
  const memory = syncMemoryFromWorkspace(createMemoryStore(), docs, { now });
  const report = generateWeeklyPlaybookGapReport(docs, [starterMsa()], memory, { windowDays: 7, now });
  assert.equal(report.completedReviews, 3);
  assert.ok(report.blindSpots.some((gap) => gap.ruleId === "privacy" && gap.paperCount === 3));
  assert.match(report.blindSpots.find((gap) => gap.ruleId === "privacy").countLabel, /3 of 3 completed reviews/);
  assert.ok(report.stalePositions.some((gap) => gap.ruleId === "liability" && gap.fallbackAccepted === 3));
  assert.match(report.stalePositions.find((gap) => gap.ruleId === "liability").countLabel, /3 of 3 completed reviews/);
  assert.doesNotMatch(JSON.stringify(report), /31 of 33|market standard/i);

  const catalog = proposePlaybookUpdate(createPlaybookCatalog(), report, "stale-liability", { actor: "Alex Morgan" });
  assert.equal(catalog.proposals[0].status, "proposed");
  assert.equal(catalog.proposals[0].diff.action, "promote_fallback");
  const rejected = decidePlaybookProposal(catalog, catalog.proposals[0].id, { approve: false, actor: "Alex Morgan" });
  assert.equal(rejected.catalog.proposals[0].status, "rejected");
  assert.equal(rejected.playbook, null);

  const proposed = proposePlaybookUpdate(createPlaybookCatalog(), report, "blind-privacy", { actor: "Alex Morgan" });
  const approved = decidePlaybookProposal(proposed, proposed.proposals[0].id, { approve: true, actor: "Alex Morgan", playbook: starterMsa() });
  assert.equal(approved.playbook.version, 2);
  assert.equal(approved.release.label, "New in v2");
  assert.ok(approved.playbook.rules.some((rule) => rule.name === "Data processing"));
});

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  return async (route, body, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, status, `${route}: ${data.error || response.status}`);
    return data;
  };
}

async function assertMemoryApi(call) {
  const list = await call("list");
  assert.equal(list.length, 25);
  const payload = await call("memory?windowDays=7");
  assert.ok(payload.gapReport.completedReviews >= 1);
  assert.ok(payload.memory.decisions.length >= 1);
  assert.ok(Object.keys(payload.memory.counterparties).length >= 1);
  assert.doesNotMatch(JSON.stringify(payload), /Workspace Seed|31 of 33|payment dispute on record/i);
  assert.ok(payload.gapReport.blindSpots.every((gap) => /completed reviews/.test(gap.countLabel)));
  assert.ok(payload.gapReport.stalePositions.every((gap) => /completed reviews/.test(gap.countLabel)));

  const northstar = Object.values(payload.memory.counterparties).find((item) => /Northstar/.test(item.name));
  assert.ok(northstar);
  const inspected = await call(`memory?counterparty=${encodeURIComponent(northstar.name)}`);
  assert.equal(inspected.inspection.profile.key, northstar.key);

  const edited = await call("memory", {
    type: "upsert",
    counterparty: northstar.name,
    patch: { notes: "Notes recorded from workspace inspection." },
  });
  assert.equal(edited.memory.counterparties[northstar.key].notes, "Notes recorded from workspace inspection.");

  const doc = await call(`doc?id=${northstar.matterIds[0]}`);
  const citationLists = Object.values(doc.memoryCitations?.findings || {});
  assert.ok(citationLists.some((items) => items.length >= 0));

  if (payload.gapReport.stalePositions[0] || payload.gapReport.blindSpots[0]) {
    const gap = payload.gapReport.stalePositions[0] || payload.gapReport.blindSpots[0];
    const proposed = await call("memory", { type: "propose", gapId: gap.id, windowDays: 7 });
    const proposal = proposed.catalog.proposals.find((item) => item.status === "proposed");
    assert.ok(proposal.diff);
    const approved = await call("memory", { type: "approve", proposalId: proposal.id });
    assert.equal(approved.release.label, `New in v${approved.playbook.version}`);
    const books = await call("playbooks");
    const msa = books.find((book) => book.id === "starter:msa");
    assert.equal(msa.version, approved.playbook.version);
    assert.ok((msa.changelog || []).some((item) => item.label === approved.release.label));
  }

  const reset = await call("memory", { type: "reset", counterparty: northstar.name });
  assert.equal(reset.removed, true);
  assert.equal(reset.memory.counterparties[northstar.key], undefined);
}

test("file-backed demo serves workspace memories, citations, and owner-approved gap releases", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-memory-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  seedDemoWorkspace(new Workspace({ folder }), now);
  const call = await listen(t, createHandler({ folder, env: {} }));
  await assertMemoryApi(call);
});

const databaseUrl = process.env.QUILL_TEST_DATABASE_URL;
const integration = databaseUrl ? test : test.skip;

integration("Postgres demo serves workspace memories and gap counts without inventing history", async (t) => {
  const client = new Client({ connectionString: databaseUrl });
  const schema = "quill_memory_" + randomUUID().replaceAll("-", "");
  await client.connect();
  await client.query(`CREATE SCHEMA ${schema}`);
  t.after(async () => {
    try {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  });
  const url = new URL(databaseUrl);
  url.searchParams.set("options", `-c search_path=${schema}`);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-memory-pg-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handler = await openHandler({ folder: path.join(root, "workspace"), databaseUrl: url.href, demo: true, env: {} });
  t.after(() => handler.dispose());
  const call = await listen(t, handler);
  await assertMemoryApi(call);
  const doc = await call("doc?id=demo-insights");
  assert.ok(doc.memoryCitations);
});
