import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import { answerReportQuestion, REPORT_EXAMPLES } from "../src/domain/reports.js";
import { PRIVILEGE_HEADER } from "../src/domain/privilege.js";
import { seedBusinessUnits, seedVendors } from "../src/domain/vendors.js";
import { createHandler } from "../src/server/server.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { Workspace } from "../src/server/access.js";

const units = seedBusinessUnits();
const vendors = seedVendors();

const docs = [
  {
    id: "msa-a",
    title: "Northstar MSA",
    businessUnitId: units[0].id,
    vendorId: vendors[0].id,
    lifecycle: { state: "active" },
    dealVariables: { contractValueUsd: 240_000 },
    clauses: [{ id: "c1", kind: "p", text: "Annual fees of $240,000." }],
    changes: [],
  },
  {
    id: "msa-b",
    title: "Helios NDA",
    businessUnitId: units[1].id,
    vendorId: vendors[1]?.id,
    lifecycle: { state: "internal_review" },
    dealVariables: {},
    clauses: [{ id: "c2", kind: "p", text: "Mutual confidentiality for 3 years." }],
    changes: [],
  },
];

test("the same recorded question produces the same chart, table, and fingerprint", () => {
  const question = "How many contracts are in each business unit?";
  const first = answerReportQuestion(question, { docs, businessUnits: units, vendors });
  const second = answerReportQuestion(question, { docs, businessUnits: units, vendors });
  assert.equal(first.abstained, false);
  assert.equal(first.planId, "contracts_by_business_unit");
  assert.equal(first.fingerprint, second.fingerprint);
  assert.deepEqual(first.chart.series, second.chart.series);
  assert.equal(first.dataProvenance, "derived_strictly_from_workspace_records");
  assert.match(first.csv, new RegExp(PRIVILEGE_HEADER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const ap = first.chart.series.find((row) => row.label === units[0].name);
  const rai = first.chart.series.find((row) => row.label === units[1].name);
  assert.equal(ap.value, 1);
  assert.equal(rai.value, 1);
});

test("recorded contract values stay unresolved when a matter has no amount", () => {
  const report = answerReportQuestion("What is the recorded contract value by business unit?", {
    docs,
    businessUnits: units,
    vendors,
  });
  assert.equal(report.abstained, false);
  const ap = report.rows.find((row) => row["Business unit"] === units[0].name);
  const rai = report.rows.find((row) => row["Business unit"] === units[1].name);
  assert.equal(ap["Known value (USD)"], 240_000);
  assert.equal(rai["Known value (USD)"], "");
  assert.equal(rai.Unresolved, 1);
  assert.equal(report.unresolvedCount, 1);
});

test("market, forecast, and unsupported questions abstain", () => {
  const market = answerReportQuestion("What is the market rate for liability caps?", { docs, businessUnits: units });
  const forecast = answerReportQuestion("Forecast next year's revenue from this portfolio", { docs });
  const unknown = answerReportQuestion("Which clauses mention penguins?", { docs });
  assert.equal(market.abstained, true);
  assert.equal(forecast.abstained, true);
  assert.equal(unknown.abstained, true);
  assert.match(market.reason, /market practice/);
  assert.equal(market.chart, null);
});

test("demo workspace reports use recorded demo figures", () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-reports-demo-"));
  const store = new Workspace({ folder });
  try {
    seedDemoWorkspace(store, new Date("2026-12-27T15:00:00Z"));
    const payload = {
      docs: [...store.documents()],
      businessUnits: store.readCollection("business-units", seedBusinessUnits),
      vendors: store.readCollection("vendors", seedVendors),
      obligations: store.readCollection("obligations", []),
      now: new Date("2026-12-27T15:00:00Z"),
    };
    const counts = answerReportQuestion(REPORT_EXAMPLES[0], payload);
    assert.equal(counts.abstained, false);
    assert.equal(
      counts.chart.series.reduce((sum, row) => sum + row.value, 0),
      payload.docs.length,
    );
    const renewals = answerReportQuestion("What is the upcoming renewal spend by month?", payload);
    assert.equal(renewals.abstained, false);
    assert.ok(renewals.chart.series.some((row) => row.value > 0));
    const hosting = payload.docs.find((doc) => doc.id === "demo-exam-hosting");
    assert.equal(hosting.dealVariables.contractValueUsd, 2_160_000);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("HTTP reports stay deterministic with QUILL_AI_KEY unset", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-reports-http-"));
  const handler = createHandler({ folder, env: {} });
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const catalog = await fetch(`${origin}/api/v1`).then((res) => res.json());
  assert.ok(catalog.endpoints.some((row) => row.path === "/api/v1/analytics/reports"));

  const asked = await fetch(`${origin}/api/v1/analytics/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question: "How many contracts are in each lifecycle stage?" }),
  });
  const body = await asked.json();
  assert.equal(asked.status, 200, body.error);
  assert.equal(body.report.abstained, false);
  assert.equal(body.report.planId, "contracts_by_lifecycle");
  assert.ok(body.report.chart.series.length >= 1);

  const csv = await fetch(
    `${origin}/api/v1/analytics/reports?question=${encodeURIComponent("How many contracts are in each lifecycle stage?")}&format=csv`,
  );
  const text = await csv.text();
  assert.equal(csv.status, 200);
  assert.match(csv.headers.get("content-type"), /text\/csv/);
  assert.match(text, /PRIVILEGED AND CONFIDENTIAL/);
  assert.match(text, /Lifecycle stage/);

  const abstain = await fetch(`${origin}/api/v1/analytics/reports`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ question: "What is the industry benchmark for cycle time?" }),
  });
  const abstained = await abstain.json();
  assert.equal(abstain.status, 200, abstained.error);
  assert.equal(abstained.report.abstained, true);
});
