import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import {
  DEFAULT_GLOBAL_POLICY,
  matchVendorForDoc,
  resolveEffectivePolicy,
  seedBusinessUnits,
  seedVendors,
  validateBusinessUnit,
  validateVendorProfile,
} from "../src/domain/vendors.js";
import { createHandler } from "../src/server/server.js";

test("synthetic Meridian Global seed dataset and Global -> BU policy inheritance work deterministically", () => {
  const bus = seedBusinessUnits();
  const vendors = seedVendors();
  assert.equal(bus.length, 3);
  assert.equal(vendors.length, 5);

  const researchBu = bus.find((b) => b.code === "RAI");
  const effective = resolveEffectivePolicy(DEFAULT_GLOBAL_POLICY, researchBu);
  assert.equal(effective.paperDeflectionThresholdUsd, 35_000);
  assert.equal(effective.earlyEscalationValueUsd, 500_000);
  assert.equal(effective.turnaroundTargetBusinessDays, 2);
  assert.equal(effective.requireDpaForRegulatedData, true);
  assert.match(effective.inheritedFrom, /Research & AI Labs/);

  const doc = {
    clauses: [{ id: "p1", text: "Agreement between Meridian Global and Halvorsen Analytics, Inc." }],
  };
  const matched = matchVendorForDoc(doc, vendors);
  assert.equal(matched?.id, "vnd-halvorsen-analytics");

  assert.throws(() => validateBusinessUnit({ code: "AP" }), /name is required/);
  assert.throws(() => validateVendorProfile({}), /legal name is required/);
});

test("HTTP /api/business-units and /api/vendors serve seeded records and persist updates without colliding with documents", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-vendors-"));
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
  const base = `http://127.0.0.1:${server.address().port}/api/`;

  const bus = await (await fetch(base + "business-units")).json();
  assert.equal(bus.length, 3);
  const vendors = await (await fetch(base + "vendors")).json();
  assert.equal(vendors.length, 5);

  const createdRes = await fetch(base + "vendors", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      legalName: "Beacon Assessment Cloud, Inc.",
      category: "Cloud Testing",
      criticality: "high",
      riskScore: 76,
      infoSec: { status: "in_review", dpaRequired: true, dataCategories: ["assessment_records"] },
      annualizedSpendUsd: 900_000,
    }),
  });
  assert.equal(createdRes.status, 200);
  const created = await createdRes.json();
  assert.equal(created.legalName, "Beacon Assessment Cloud, Inc.");

  // Ensure /api/list does NOT mistake col-vendors.json or col-business-units.json for contracts!
  const list = await (await fetch(base + "list")).json();
  assert.ok(list.every((item) => item.id === "sample"), "collections must never leak into document list");
});
