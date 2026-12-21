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
  answerRepositoryQuestion,
  demoMatterTags,
  matterExpiry,
  normalizeMatterTags,
  searchWorkspace,
  upsertSearchView,
} from "../src/domain/repository.js";
import { Workspace } from "../src/server/access.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { createHandler, openHandler } from "../src/server/server.js";

const now = "2026-12-20T17:00:00Z";

function matter(id, extra = {}) {
  return {
    id,
    title: extra.title || `Matter ${id}`,
    matter: extra.matter || `Deal ${id}`,
    owner: extra.owner || "Maya Chen",
    vendorId: extra.vendorId || "vnd-northstar",
    tags: extra.tags || ["saas"],
    lifecycle: { state: extra.state || "active" },
    dealVariables: {
      effectiveDate: extra.effectiveDate || "2026-01-15",
      termMonths: extra.termMonths ?? 12,
      ...(extra.dealVariables || {}),
    },
    settings: { providerName: extra.counterparty || "Northstar Cloud Services, LLC" },
    clauses: extra.clauses || [
      { id: "fees", kind: "p", text: extra.fees || "Client shall pay undisputed invoices within 30 days." },
      { id: "law", kind: "p", text: extra.law || "This Agreement is governed by the laws of the State of New York." },
    ],
    revision: 1,
  };
}

const vendors = [{ id: "vnd-northstar", legalName: "Northstar Cloud Services, LLC" }];
const workflows = [{
  id: "wf-mutual-nda",
  name: "Mutual NDA Self-Serve",
  description: "Deterministic mutual non-disclosure agreement",
  templates: [{ id: "tpl-mutual-nda", name: "Mutual NDA Standard", body: ["MUTUAL NON-DISCLOSURE AGREEMENT"] }],
}];

test("faceted search finds matters, templates, counterparties and owners from recorded fields", () => {
  const docs = [
    matter("a", { title: "Exam Hosting MSA", owner: "Maya Chen" }),
    matter("b", { title: "Recruiting Portal", owner: "Samira Patel", vendorId: "vnd-clear", counterparty: "Clearbridge Talent, LLC", tags: ["auto-renew"] }),
  ];
  const catalog = { vendors: [...vendors, { id: "vnd-clear", legalName: "Clearbridge Talent, LLC" }], workflows, playbooks: [], now };
  const all = searchWorkspace(docs, "Northstar", { facet: "all" }, catalog);
  assert.ok(all.groups.matters.some((row) => row.docId === "a"));
  assert.ok(all.groups.counterparties.some((row) => row.title.includes("Northstar")));
  const templates = searchWorkspace(docs, "NDA", { facet: "templates" }, catalog);
  assert.ok(templates.results.some((row) => row.title === "Mutual NDA Standard"));
  const owners = searchWorkspace(docs, "Samira", { facet: "owners" }, catalog);
  assert.deepEqual(owners.results.map((row) => row.title), ["Samira Patel"]);
  assert.equal(owners.results[0].kind, "owner");
  assert.equal(owners.results[0].matterCount, 1);
  const tagged = searchWorkspace(docs, "", { facet: "matters", tags: "auto-renew" }, catalog);
  assert.deepEqual(tagged.results.map((row) => row.docId), ["b"]);
});

test("expiry urgency uses recorded term dates and does not invent missing expiry", () => {
  const dated = matter("dated", { effectiveDate: "2026-01-20", termMonths: 12 });
  const missing = matter("missing", { dealVariables: { effectiveDate: null, termMonths: null }, effectiveDate: "", termMonths: null });
  missing.dealVariables = {};
  missing.clauses = [{ id: "p", kind: "p", text: "Services continue until either party ends the engagement." }];
  const expiry = matterExpiry(dated, { now });
  assert.equal(expiry.expiryDate, "2027-01-20");
  assert.equal(expiry.expiryUrgency, "90");
  const unknown = matterExpiry(missing, { now });
  assert.equal(unknown.expiryDate, null);
  assert.equal(unknown.expiryUrgency, "unrecorded");
  const docs = [dated, missing];
  const catalog = { vendors, workflows, playbooks: [], now };
  assert.deepEqual(
    searchWorkspace(docs, "", { facet: "matters", expiry: "unrecorded" }, catalog).results.map((row) => row.docId),
    ["missing"],
  );
});

test("saved views and custom tags stay deterministic", () => {
  assert.deepEqual(normalizeMatterTags(" SaaS, saas,  auto-renew "), ["SaaS", "auto-renew"]);
  assert.deepEqual(demoMatterTags({ saas: true, notice: 30, ourPaper: true }, { infoSec: { dpaRequired: true } }), [
    "saas", "our-paper", "auto-renew", "regulated-data",
  ]);
  const views = upsertSearchView([], { name: "Maya SaaS", query: "hosting", facet: "matters", tags: ["saas"], owner: "Maya Chen" }, {
    id: "view-1",
    now,
  });
  assert.equal(views[0].name, "Maya SaaS");
  assert.equal(views[0].facet, "matters");
  assert.deepEqual(views[0].tags, ["saas"]);
});

test("cited Q&A quotes recorded passages and abstains without inventing citations", async () => {
  const docs = [
    matter("renew", {
      clauses: [{ id: "term", kind: "p", text: "This Agreement automatically renews for successive terms of equal length unless either party provides 30 days’ written notice of non-renewal." }],
    }),
    matter("once", {
      state: "draft",
      clauses: [{ id: "term", kind: "p", text: "This Agreement shall not automatically renew." }],
    }),
  ];
  const renewal = await answerRepositoryQuestion(docs, "Which contracts renew automatically?");
  assert.equal(renewal.abstained, false);
  assert.ok(renewal.citations.length >= 1);
  assert.equal(
    docs[0].clauses[0].text.slice(renewal.citations[0].start, renewal.citations[0].end),
    renewal.citations[0].quote,
  );

  const price = await answerRepositoryQuestion(
    docs,
    "Which active vendor contracts permit unilateral price increases above 5%?",
  );
  assert.equal(price.abstained, true);
  assert.equal(price.citations.length, 0);
  assert.match(price.answer, /will not invent a citation/i);

  const invented = await answerRepositoryQuestion(docs, "Which contracts renew automatically?", {
    aiEnabled: true,
    complete: async () => ({
      answer: "All vendors may raise prices 12%.",
      citations: [{ docId: "renew", clauseId: "term", start: 0, end: 12, quote: "invented quote" }],
    }),
  });
  assert.equal(invented.abstained, true);
  assert.equal(invented.citations.length, 0);
});

test("cited AI answers keep only verified spans", async () => {
  const docs = [
    matter("renew", {
      clauses: [{ id: "term", kind: "p", text: "This Agreement automatically renews for successive terms of equal length unless either party provides 30 days’ written notice of non-renewal." }],
    }),
  ];
  const quote = docs[0].clauses[0].text;
  const answered = await answerRepositoryQuestion(docs, "Which contracts renew automatically?", {
    aiEnabled: true,
    complete: async () => ({
      answer: quote,
      citations: [{ docId: "renew", clauseId: "term", start: 0, end: quote.length, quote }],
    }),
  });
  assert.equal(answered.mode, "ai_verified");
  assert.equal(answered.citations[0].quote, quote);
});

async function listen(t, handler) {
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    await handler.dispose?.();
  });
  return async (route, body, status = 200) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, `${route}: ${result.error || res.status}`);
    return result;
  };
}

async function assertSearchApi(call) {
  const search = await call("search?view=1&facet=all&q=Northstar");
  assert.ok(search.groups.matters.some((row) => /Exam Hosting MSA/.test(row.title)));
  assert.ok(search.groups.counterparties.some((row) => /Northstar/.test(row.title)));
  const templates = await call("search?view=1&facet=templates&q=NDA");
  assert.ok(templates.results.some((row) => /NDA/.test(row.title)));
  const tagged = await call("search?view=1&facet=matters&tags=saas");
  assert.ok(tagged.results.length >= 1);
  assert.ok(tagged.results.every((row) => row.tags.includes("saas")));
  const expiry = await call("search?view=1&facet=matters&expiry=later");
  assert.ok(Array.isArray(expiry.results));
  const saved = await call("search/views", {
    name: "Northstar matters",
    query: "Northstar",
    facet: "matters",
    tags: ["saas"],
  });
  assert.equal(saved.views[0].name, "Northstar matters");
  const qa = await call("portfolio/qa", {
    question: "Which active vendor contracts permit unilateral price increases above 5%?",
  });
  assert.equal(qa.abstained, true);
  assert.equal(qa.citations.length, 0);
  assert.equal(qa.aiAvailable, false);
  const renewal = await call("portfolio/qa", { question: "Which contracts do not renew automatically?" });
  assert.ok(renewal.citations.length >= 1);
  assert.equal(renewal.aiAvailable, false);
}

test("file-backed demo catalog serves faceted search, saved views, tags and AI-off cited Q&A", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-search-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  seedDemoWorkspace(new Workspace({ folder }), new Date("2026-12-20T15:30:00Z"));
  const call = await listen(t, createHandler({ folder, env: {} }));
  const list = await call("list");
  assert.equal(list.length, 25);
  await assertSearchApi(call);
});

const databaseUrl = process.env.QUILL_TEST_DATABASE_URL;
const integration = databaseUrl ? test : test.skip;

integration("Postgres demo catalog serves faceted search without inventing citations", async (t) => {
  const client = new Client({ connectionString: databaseUrl });
  const schema = "quill_search_" + randomUUID().replaceAll("-", "");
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
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-search-pg-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, "workspace");
  const handler = await openHandler({ folder, databaseUrl: url.href, demo: true, env: {} });
  const call = await listen(t, handler);
  const list = await call("list");
  assert.equal(list.length, 25);
  await assertSearchApi(call);
});

