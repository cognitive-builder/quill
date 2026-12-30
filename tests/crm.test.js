import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { extractDealMetrics, scoreDocumentRisk } from "../src/domain/risk.js";
import {
  connectCrm,
  createCrmAdapter,
  crmCredentialsPresent,
  disconnectCrm,
  emptyCrmState,
  executedPackageFor,
  pullRecordedDealFields,
  writeBackCrm,
} from "../src/domain/crm.js";
import { starterMsa } from "../src/domain/playbook.js";
import { createHandler } from "../src/server/server.js";

function matter(extra = {}) {
  return {
    id: "crm-1",
    title: "Halvorsen Analytics MSA",
    revision: 1,
    businessUnitId: "bu-assessment-platforms",
    vendorId: "vnd-halvorsen-analytics",
    clauses: [{ id: "p1", kind: "p", text: "Fees are USD 87,000 for the initial term." }],
    changes: [],
    comments: [],
    dealVariables: { contractValueUsd: 87_000, estimatedCloseDate: "2026-06-15" },
    lifecycle: { state: "internal_review", history: [] },
    ...extra,
  };
}

test("disconnected CRM leaves recorded Quill deal fields for risk math", () => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  try {
    const doc = matter();
    const crm = {
      ...emptyCrmState(),
      records: {
        "crm-1": {
          docId: "crm-1",
          dealValueUsd: 495_000,
          accountTier: "Strategic",
          closeDate: "2026-12-01",
        },
      },
    };
    const skipped = pullRecordedDealFields(doc, crm);
    assert.equal(skipped.pulled, false);
    assert.equal(skipped.doc.dealVariables.contractValueUsd, 87_000);
    assert.equal(extractDealMetrics(skipped.doc).contractValueUsd, 87_000);
    const risk = scoreDocumentRisk(skipped.doc, { playbook: starterMsa() });
    assert.equal(risk.dealMetrics.contractValueUsd, 87_000);
    assert.equal(risk.dealMetrics.contractValueSource, "metadata");
  } finally {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  }
});

test("connected CRM pulls recorded deal value, account tier, and close date", () => {
  const doc = matter({ dealVariables: { contractValueUsd: 87_000 } });
  const connected = connectCrm(emptyCrmState(), { provider: "local" }, {
    docs: [doc],
    now: "2026-12-29T00:00:00.000Z",
  });
  connected.records["crm-1"] = {
    ...connected.records["crm-1"],
    dealValueUsd: 92_000,
    accountTier: "Growth",
    closeDate: "2026-07-01",
  };
  const pulled = pullRecordedDealFields(doc, connected, { now: "2026-12-29T01:00:00.000Z" });
  assert.equal(pulled.pulled, true);
  assert.equal(pulled.doc.dealVariables.contractValueUsd, 92_000);
  assert.equal(pulled.doc.dealVariables.accountTier, "Growth");
  assert.equal(pulled.doc.dealVariables.estimatedCloseDate, "2026-07-01");
  assert.equal(extractDealMetrics(pulled.doc).contractValueUsd, 92_000);
});

test("write-back requires confirmation and records the executed package", async () => {
  const doc = matter({ lifecycle: { state: "signed", history: [] } });
  const connected = connectCrm(emptyCrmState(), { provider: "salesforce" }, { docs: [doc] });
  await assert.rejects(() => writeBackCrm(doc, connected, {}), /confirmation/);
  const recorded = await writeBackCrm(doc, connected, { confirmed: true }, { env: {}, actor: "Alex" });
  assert.equal(recorded.writeback.sent, false);
  assert.equal(recorded.writeback.reviewStatus, "Signed");
  assert.equal(recorded.writeback.executedPackage.state, "signed");
  assert.equal(executedPackageFor(matter()), null);

  const disconnected = disconnectCrm(connected);
  await assert.rejects(() => writeBackCrm(doc, disconnected, { confirmed: true }), /Connect a CRM/);
});

test("Salesforce, HubSpot, and Jira adapters send only when credentials exist", async () => {
  assert.equal(crmCredentialsPresent("salesforce", {}), false);
  assert.equal(crmCredentialsPresent("hubspot", {}), false);
  assert.equal(crmCredentialsPresent("jira", {}), false);
  const local = createCrmAdapter("local", { env: {} });
  const recorded = await local.writeBack(matter(), emptyCrmState(), { confirmed: true }, { env: {} });
  assert.equal(recorded.writeback.sent, false);

  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 204, text: async () => "" };
  };
  const salesforce = createCrmAdapter("salesforce", {
    env: { SALESFORCE_ACCESS_TOKEN: "token", SALESFORCE_INSTANCE_URL: "https://example.my.salesforce.com" },
    fetchImpl,
  });
  const sentSalesforce = await salesforce.writeBack(matter(), emptyCrmState(), { confirmed: true });
  assert.equal(sentSalesforce.writeback.sent, true);

  const hubspot = createCrmAdapter("hubspot", {
    env: { HUBSPOT_ACCESS_TOKEN: "token" },
    fetchImpl,
  });
  assert.equal((await hubspot.writeBack(matter(), emptyCrmState(), { confirmed: true })).writeback.sent, true);

  const jira = createCrmAdapter("jira", {
    env: { JIRA_API_TOKEN: "token", JIRA_EMAIL: "legal@example.com", JIRA_BASE_URL: "https://jira.example.com" },
    fetchImpl,
  });
  assert.equal((await jira.writeBack(matter(), emptyCrmState(), { confirmed: true })).writeback.sent, true);
  assert.ok(calls.length >= 3);
});

test("HTTP pull before first pass and confirmed write-back work with QUILL_AI_KEY unset", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  t.after(() => {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-crm-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handler = createHandler({
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
  });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function call(route, body, status = 200) {
    const res = await fetch(`${origin}${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  }

  await call("/api/lifecycle?id=sample", {
    dealVariables: { contractValueUsd: 87_000, estimatedCloseDate: "2026-06-15" },
  });
  const disconnected = await call("/api/crm");
  assert.equal(disconnected.connected, false);

  const before = await call("/api/lifecycle?id=sample");
  const riskBefore = extractDealMetrics({ dealVariables: before.dealVariables, clauses: [] });
  assert.equal(riskBefore.contractValueUsd, 87_000);

  const connected = await call("/api/crm", { type: "connect", provider: "local" });
  assert.equal(connected.connected, true);

  const sample = await call("/api/doc?id=sample");
  const reviewed = await call("/api/v1/contracts/sample/review", {
    expectedRevision: sample.revision,
  });
  assert.ok(reviewed);

  const after = await call("/api/lifecycle?id=sample");
  assert.equal(after.dealVariables.contractValueUsd, 87_000);
  assert.ok(["Strategic", "Growth", "Standard"].includes(after.dealVariables.accountTier));
  assert.equal(after.crm.connected, true);
  assert.ok(after.crm.lastPull);

  const denied = await call("/api/crm?id=sample", { type: "writeback" }, 409);
  assert.match(denied.error, /confirmation/);

  const written = await call("/api/v1/contracts/sample/crm", { type: "writeback", confirmed: true });
  assert.equal(written.lastWriteback.reviewStatus, after.lifecycle.state === "draft" ? "Draft" : written.reviewStatus);
  assert.equal(written.lastWriteback.sent, false);

  await call("/api/crm", { type: "disconnect" });
  const still = await call("/api/lifecycle?id=sample");
  assert.equal(still.dealVariables.contractValueUsd, 87_000);
  assert.equal(still.dealMetrics.contractValueUsd, 87_000);
  const catalog = await call("/api/v1");
  assert.ok(catalog.endpoints.some((row) => row.path === "/api/v1/contracts/:id/crm"));
});
