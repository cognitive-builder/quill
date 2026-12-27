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
import { buildVendorMatterRecord } from "../src/domain/vendor-record.js";
import { sample } from "../src/domain/review.js";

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
  assert.equal(vendors.find((v) => v.id === "vnd-northstar-cloud").infoSec.isoExpiry, "2027-06-30");
});

test("vendor matter record cites contract terms and keeps inferred vendors unconfirmed", () => {
  const doc = sample();
  const vendors = seedVendors();
  const inferred = matchVendorForDoc(doc, vendors);
  const record = buildVendorMatterRecord(doc, { vendor: inferred, vendorSource: "inferred" });
  assert.equal(record.vendorSource, "inferred");
  assert.equal(record.vendorConfirmed, false);
  assert.equal(record.contract.term.status, "cited");
  assert.match(record.contract.term.citation.quote, /one \(1\) year/);
  assert.equal(record.contract.autoRenewal.value, "Auto-renewal");
  assert.equal(record.contract.autoRenewal.status, "cited");
  assert.equal(record.contract.governingLaw.value, "New York");
  assert.equal(record.contract.governingLaw.status, "cited");
  assert.equal(record.contract.liabilityCap.status, "cited");
  assert.equal(record.contract.value.status, "unconfirmed");

  const recorded = buildVendorMatterRecord(
    { ...doc, vendorId: inferred.id },
    { vendor: inferred, vendorSource: "recorded" },
  );
  assert.equal(recorded.vendorConfirmed, true);
  assert.equal(recorded.vendor.isoExpiry, inferred.infoSec.isoExpiry);
  assert.deepEqual(recorded.vendor.dataCategories, inferred.infoSec.dataCategories);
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
      infoSec: {
        status: "in_review",
        dpaRequired: true,
        dataCategories: ["assessment_records"],
        subProcessors: ["Northstar Cloud Services"],
        soc2Expiry: "2027-04-30",
        isoExpiry: "2027-02-28",
      },
      annualizedSpendUsd: 900_000,
    }),
  });
  assert.equal(createdRes.status, 200);
  const created = await createdRes.json();
  assert.equal(created.legalName, "Beacon Assessment Cloud, Inc.");
  assert.equal(created.infoSec.isoExpiry, "2027-02-28");
  assert.deepEqual(created.infoSec.subProcessors, ["Northstar Cloud Services"]);

  const lifecycle = await (await fetch(base + "lifecycle?id=sample")).json();
  assert.equal(lifecycle.vendorSource, "inferred");
  assert.equal(lifecycle.vendorRecord.vendorConfirmed, false);
  assert.equal(lifecycle.vendorRecord.contract.governingLaw.status, "cited");
  assert.equal(lifecycle.gate.verifiedMetadata, false);

  // Ensure /api/list does NOT mistake col-vendors.json or col-business-units.json for contracts!
  const list = await (await fetch(base + "list")).json();
  assert.ok(list.every((item) => item.id === "sample"), "collections must never leak into document list");
});
