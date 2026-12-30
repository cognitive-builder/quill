import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import {
  defaultSpecialist,
  defaultSpecialistCatalog,
  draftApproveAndSend,
  runSpecialistReview,
  takeOverBrief,
  validateSpecialist,
} from "../src/domain/specialists.js";
import { createMemoryStore, upsertCounterpartyProfile } from "../src/domain/memory.js";
import { sample } from "../src/domain/review.js";
import { seedVendors } from "../src/domain/vendors.js";
import { createHandler } from "../src/server/server.js";

const salesDoc = {
  ...sample(),
  id: "sample",
  matter: "Meridian Studio LLC",
  settings: { counterparty: "Meridian Studio LLC" },
};

const mutualNda = {
  id: "nda-clear",
  title: "Mutual NDA",
  matter: "Northstar Cloud Services, LLC",
  settings: { counterparty: "Northstar Cloud Services, LLC" },
  clauses: [
    { id: "title", kind: "title", text: "Mutual NDA" },
    { id: "p1", kind: "p", text: "Each party shall protect the confidential information of the other." },
    { id: "p2", kind: "p", text: "Confidential Information means non-public information disclosed by either party." },
    { id: "p3", kind: "p", text: "The obligations do not apply to information that is or becomes public other than by breach." },
    { id: "p4", kind: "p", text: "Confidentiality duties survive for three (3) years after termination." },
    { id: "p5", kind: "p", text: "On request the recipient shall return or destroy all confidential information." },
    { id: "p6", kind: "p", text: "No license is granted under this Agreement." },
    { id: "p7", kind: "p", text: "A party may disclose information required by law, provided the recipient gives prior notice when legally permitted." },
    { id: "p8", kind: "p", text: "This Agreement is governed by the laws of the State of New York." },
  ],
};

test("specialist catalog ships five named presets with workspace pointers", () => {
  const catalog = defaultSpecialistCatalog();
  assert.deepEqual(
    catalog.map((item) => item.id),
    ["sales_contract", "mutual_nda", "procurement", "privacy_dpa", "vendor_screening"],
  );
  for (const preset of catalog) {
    assert.ok(preset.instructions);
    assert.ok(preset.knowledge.playbookId.startsWith("starter:"));
    assert.equal(preset.memories.source, "workspace-memory");
    assert.ok(preset.connectors.includes("memory"));
  }
  const saved = validateSpecialist({
    ...defaultSpecialist("sales_contract"),
    instructions: "Escalate payment deviations on sales paper.",
  });
  assert.equal(saved.instructions, "Escalate payment deviations on sales paper.");
});

test("sales specialist escalates sample MSA playbook breaches with verified clause citations", () => {
  const memory = upsertCounterpartyProfile(createMemoryStore(), "Meridian Studio LLC", {
    notes: "Prefers net 30.",
  });
  const run = runSpecialistReview({
    preset: defaultSpecialist("sales_contract"),
    doc: salesDoc,
    vendors: seedVendors(),
    memoryStore: memory,
  });
  assert.equal(run.mode, "deterministic");
  assert.equal(run.inPlaybook, false);
  assert.ok(run.brief);
  assert.ok(run.brief.breaches.length >= 1);
  assert.equal(run.brief.dispatch, false);
  const cited = run.brief.breaches.find((item) => item.citation);
  assert.ok(cited, "Expected a verified clause citation");
  const clause = salesDoc.clauses.find((item) => item.id === cited.citation.clauseId);
  assert.equal(clause.text.slice(cited.citation.start, cited.citation.end), cited.citation.quote);
  assert.match(run.brief.memory.quote, /Meridian Studio LLC|recorded/i);
});

test("mutual NDA specialist clears an in-playbook agreement", () => {
  const run = runSpecialistReview({
    preset: defaultSpecialist("mutual_nda"),
    doc: mutualNda,
    memoryStore: createMemoryStore(),
  });
  assert.equal(run.inPlaybook, true);
  assert.equal(run.status, "cleared");
  assert.equal(run.brief, null);
  assert.equal(run.firstPass.breaches, 0);
});

test("vendor screening uses recorded directory facts and does not invent a vendor", () => {
  const unmatched = runSpecialistReview({
    preset: defaultSpecialist("vendor_screening"),
    doc: {
      id: "unknown-vendor",
      title: "Unknown Vendor MSA",
      clauses: [{ id: "p1", kind: "p", text: "Provider shall host the service." }],
    },
    vendors: seedVendors(),
  });
  assert.equal(unmatched.inPlaybook, false);
  assert.ok(unmatched.brief.breaches.some((item) => item.ruleId === "vendor:directory"));

  const hosting = runSpecialistReview({
    preset: defaultSpecialist("vendor_screening"),
    doc: {
      id: "demo-exam-hosting",
      title: "Exam Hosting MSA",
      vendorId: "vnd-northstar-cloud",
      clauses: [
        { id: "p1", kind: "p", text: "Provider shall process candidate personal data only to host examinations." },
      ],
    },
    vendors: seedVendors(),
    now: new Date("2026-12-29T12:00:00Z"),
  });
  assert.equal(hosting.vendor.id, "vnd-northstar-cloud");
  assert.equal(hosting.brief?.breaches.some((item) => item.ruleId === "vendor:directory") || false, false);
});

test("approve and send drafts a reply and take over records the reviewer", () => {
  const run = runSpecialistReview({
    preset: defaultSpecialist("sales_contract"),
    doc: salesDoc,
    vendors: seedVendors(),
  });
  const drafted = draftApproveAndSend(run, { senderName: "Alex Morgan" });
  assert.equal(drafted.brief.status, "drafted");
  assert.equal(drafted.brief.draft.sent, false);
  assert.equal(drafted.brief.draft.dispatch, false);
  assert.match(drafted.brief.draft.body, /Quill does not send email/);
  const taken = takeOverBrief(run, { actor: "Alex Morgan" });
  assert.equal(taken.brief.status, "taken_over");
  assert.equal(taken.brief.takenOverBy, "Alex Morgan");
});

test("specialist API runs with QUILL_AI_KEY unset and keeps dispatch off", async () => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-specialists-"));
  const serve = createHandler({ folder, demo: false });
  const server = http.createServer(serve);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const catalog = await (await fetch(`${base}/api/specialists`)).json();
    assert.equal(catalog.catalog.length, 5);
    const listed = await (await fetch(`${base}/api/list`)).json();
    const docId = listed[0]?.id || "sample";
    const ran = await fetch(`${base}/api/specialists`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "run", presetId: "sales_contract", docId }),
    });
    const payload = await ran.json();
    assert.equal(ran.ok, true, payload.error);
    assert.equal(payload.run.mode, "deterministic");
    if (payload.run.brief) {
      const drafted = await fetch(`${base}/api/specialists`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "approve_draft", runId: payload.run.id }),
      });
      const draftPayload = await drafted.json();
      assert.equal(drafted.ok, true, draftPayload.error);
      assert.equal(draftPayload.run.brief.draft.sent, false);
      assert.equal(draftPayload.run.brief.dispatch, false);
    }
    const saved = await fetch(`${base}/api/specialists`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "save",
        preset: { ...catalog.catalog[0], instructions: "Keep sales payment at the recorded playbook." },
      }),
    });
    const savedPayload = await saved.json();
    assert.equal(saved.ok, true, savedPayload.error);
    assert.equal(savedPayload.catalog[0].instructions, "Keep sales payment at the recorded playbook.");
  } finally {
    server.close();
    if (previous != null) process.env.QUILL_AI_KEY = previous;
  }
});
