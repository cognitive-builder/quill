import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { blueprintVisibleInScope } from "../src/domain/blueprint-catalog.js";
import {
  confirmBlueprintAutofill,
  proposeBlueprintAutofill,
  seedBlueprints,
  validateBlueprint,
} from "../src/domain/blueprints.js";
import { seedWorkflows } from "../src/domain/workflows.js";
import { writeDocx } from "../src/domain/docx.js";
import { createHandler } from "../src/server/server.js";

function buildPdf(content) {
  const raw = Buffer.from(content, "latin1");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${raw.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const bufs = [Buffer.from("%PDF-1.4\n", "latin1")];
  objects.forEach((obj, idx) => {
    bufs.push(Buffer.from(`${idx + 1} 0 obj\n${obj}\nendobj\n`, "latin1"));
  });
  bufs.push(Buffer.from(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n%%EOF\n`, "latin1"));
  return Buffer.concat(bufs);
}

const TRANSCRIPT = `
Deal call with Halvorsen Analytics, Inc.
Vendor legal name: Halvorsen Analytics, Inc.
Paper origin: our standard form
Start date: 2026-07-01
Payment terms: Net 30
Alex Morgan, VP Legal
`;

const EMAIL = `From: dana@halvorsen.example
To: alex@meridianglobal.example
Subject: Order form follow-up

Please use our standard form for Halvorsen Analytics, Inc.
Start date 2026-07-01. Invoices payable Net 30.
`;

const PRICING_PDF = buildPdf(
  [
    "BT",
    "/F1 18 Tf",
    "72 720 Td",
    "(PRICING SHEET) Tj",
    "0 -28 Td",
    "(Annual Platform Subscription: USD 35,000) Tj",
    "0 -22 Td",
    "(Halvorsen Analytics, Inc.) Tj",
    "ET",
  ].join("\n"),
);

const DPA_THREAD = `
Privacy review for Northshore Labs LLC
Vendor legal name: Northshore Labs LLC
Annualized contract value USD 180,000
Target effective date: 2026-09-15
This engagement includes personal data and GDPR processing.
`;

function workflows() {
  const list = seedWorkflows();
  return {
    order: list.find((item) => item.id === "wf-vendor-order"),
    saas: list.find((item) => item.id === "wf-enterprise-saas"),
    nda: list.find((item) => item.id === "wf-mutual-nda"),
  };
}

test("blueprint catalog seeds org and community starters and keeps My empty until saved", () => {
  const books = seedBlueprints();
  assert.equal(books.length, 3);
  assert.deepEqual(
    books.map((book) => book.name),
    ["Deal summary", "DPA check", "Amendment generator"],
  );
  assert.equal(books.filter((book) => blueprintVisibleInScope(book, "org")).length, 2);
  assert.equal(books.filter((book) => blueprintVisibleInScope(book, "community")).length, 1);
  assert.equal(books.filter((book) => blueprintVisibleInScope(book, "my", { name: "Alex Morgan" })).length, 0);
  assert.equal(books.filter((book) => blueprintVisibleInScope(book, "all")).length, 3);
});

test("deal summary proposes order fields from a transcript, pricing PDF, and email without inventing missing values", async () => {
  const books = seedBlueprints();
  const { order } = workflows();
  const proposal = await proposeBlueprintAutofill({
    blueprint: books[0],
    workflow: order,
    files: [
      { name: "deal-transcript.txt", text: TRANSCRIPT },
      { name: "pricing.pdf", dataBase64: PRICING_PDF.toString("base64") },
      { name: "thread.eml", text: EMAIL },
    ],
  });
  assert.equal(proposal.confirmed, false);
  assert.equal(proposal.generated, false);
  assert.equal(proposal.proposed.counterpartyName, "Halvorsen Analytics, Inc.");
  assert.equal(proposal.proposed.paperOrigin, "our_paper");
  assert.equal(proposal.proposed.effectiveDate, "2026-07-01");
  assert.equal(proposal.proposed.paymentDays, 30);
  assert.deepEqual(proposal.proposed.lineItems, [{ description: "Annual Platform Subscription", amount: 35000 }]);
  assert.deepEqual(proposal.proposed.signatories, [{ fullName: "Alex Morgan", title: "VP Legal" }]);
  const counterparty = proposal.fields.find((field) => field.variable === "counterpartyName");
  assert.equal(counterparty.status, "proposed");
  assert.ok(counterparty.citations.some((item) => /Halvorsen Analytics/.test(item.quote)));
  assert.ok(proposal.files.every((file) => file.chars > 0 && !("text" in file)));
});

test("DPA check leaves silent commercial fields unresolved and does not invent a value", async () => {
  const books = seedBlueprints();
  const { saas } = workflows();
  const proposal = await proposeBlueprintAutofill({
    blueprint: books[1],
    workflow: saas,
    files: [{ name: "dpa-thread.txt", text: DPA_THREAD }],
  });
  assert.equal(proposal.proposed.counterpartyName, "Northshore Labs LLC");
  assert.equal(proposal.proposed.contractValueUsd, 180000);
  assert.equal(proposal.proposed.effectiveDate, "2026-09-15");
  assert.equal(proposal.proposed.includesRegulatedData, true);
  const silent = await proposeBlueprintAutofill({
    blueprint: books[1],
    workflow: saas,
    files: [{ name: "note.txt", text: "Please review the attached privacy memo for Northshore Labs LLC." }],
  });
  assert.equal(silent.proposed.contractValueUsd, undefined);
  assert.ok(silent.unresolved.includes("contractValueUsd"));
  assert.ok(silent.unresolved.includes("includesRegulatedData"));
});

test("conflicting file values stay unresolved until a reviewer chooses one", async () => {
  const books = seedBlueprints();
  const { order } = workflows();
  const proposal = await proposeBlueprintAutofill({
    blueprint: books[0],
    workflow: order,
    files: [
      { name: "a.txt", text: "Vendor legal name: Halvorsen Analytics, Inc.\nStart date: 2026-07-01" },
      { name: "b.txt", text: "Vendor legal name: Other Vendor LLC\nStart date: 2026-08-01" },
    ],
  });
  const name = proposal.fields.find((field) => field.variable === "counterpartyName");
  const date = proposal.fields.find((field) => field.variable === "effectiveDate");
  assert.equal(name.status, "conflict");
  assert.equal(date.status, "conflict");
  assert.equal(proposal.proposed.counterpartyName, undefined);
});

test("cited AI proposals are kept only when the quote matches the source file", async () => {
  const books = seedBlueprints();
  const { saas } = workflows();
  const proposal = await proposeBlueprintAutofill({
    blueprint: books[1],
    workflow: saas,
    files: [{ name: "note.txt", text: "Northshore Labs LLC asked for a September start." }],
    aiFields: [
      { variable: "effectiveDate", value: "2026-09-15", fileName: "note.txt", quote: "September start" },
      { variable: "contractValueUsd", value: 999999, fileName: "note.txt", quote: "market standard fee" },
    ],
  });
  const date = proposal.fields.find((field) => field.variable === "effectiveDate");
  const value = proposal.fields.find((field) => field.variable === "contractValueUsd");
  assert.equal(date.status, "proposed");
  assert.equal(date.method, "cited-ai");
  assert.equal(date.value, "2026-09-15");
  assert.equal(value.status, "unresolved");
  assert.equal(proposal.proposed.contractValueUsd, undefined);
});

test("confirm is required before a draft intake exists, and generate stays off", async () => {
  const books = seedBlueprints();
  const { order } = workflows();
  const proposal = await proposeBlueprintAutofill({
    blueprint: books[0],
    workflow: order,
    files: [
      { name: "deal-transcript.txt", text: TRANSCRIPT },
      { name: "pricing.pdf", dataBase64: PRICING_PDF.toString("base64") },
    ],
  });
  assert.throws(
    () => confirmBlueprintAutofill({ blueprint: books[0], workflow: order, proposal, confirmed: false }),
    /confirm/,
  );
  const confirmed = confirmBlueprintAutofill({
    blueprint: books[0],
    workflow: order,
    proposal,
    answers: { paperOrigin: "our_paper" },
    confirmed: true,
    createdBy: "Alex Morgan",
  });
  assert.equal(confirmed.confirmed, true);
  assert.equal(confirmed.generated, false);
  assert.equal(confirmed.session.status, "in_progress");
  assert.equal(confirmed.session.variables.counterpartyName, "Halvorsen Analytics, Inc.");
  assert.equal(confirmed.session.blueprintId, "bp-deal-summary");
  assert.equal(confirmed.session.generatedArtifacts.length, 0);
});

test("DOCX sources extract readable clause text", async () => {
  const books = seedBlueprints();
  const { nda } = workflows();
  const bytes = await writeDocx(
    {
      title: "Mutual NDA draft",
      clauses: [
        { id: "t", kind: "title", text: "Mutual NDA draft" },
        { id: "p1", kind: "p", text: "Counterparty: Halvorsen Analytics, Inc." },
        { id: "p2", kind: "p", text: "Business purpose: Evaluation of assessment analytics" },
        { id: "p3", kind: "p", text: "Effective date: 2026-07-01" },
        { id: "p4", kind: "p", text: "Governing law: New York" },
        { id: "p5", kind: "p", text: "Survival term: 3 years" },
      ],
    },
    "original",
  );
  const proposal = await proposeBlueprintAutofill({
    blueprint: books[2],
    workflow: nda,
    files: [{ name: "nda-notes.docx", dataBase64: Buffer.from(bytes).toString("base64") }],
  });
  assert.equal(proposal.proposed.counterpartyName, "Halvorsen Analytics, Inc.");
  assert.equal(proposal.proposed.purpose, "Evaluation of assessment analytics");
  assert.equal(proposal.proposed.governingLaw, "New York");
  assert.equal(proposal.proposed.confidentialityYears, 3);
});

test("validateBlueprint rejects a missing workflow", () => {
  assert.throws(() => validateBlueprint({ name: "Loose" }), /workflow/);
});

function options(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-blueprints-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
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
  const call = async (route, body, status = 200) => {
    const res = await fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  return { call };
}

test("HTTP blueprint autofill proposes fields with AI unset and confirm opens a draft only", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });
  const { call } = await serve(t, options(t));
  const books = await call("blueprints");
  assert.ok(books.some((book) => book.id === "bp-deal-summary"));
  const before = await call("workflows/sessions");
  const proposal = await call("blueprints/autofill", {
    blueprintId: "bp-deal-summary",
    files: [
      { name: "deal-transcript.txt", text: TRANSCRIPT },
      { name: "pricing.pdf", dataBase64: PRICING_PDF.toString("base64") },
      { name: "thread.eml", text: EMAIL },
    ],
  });
  assert.equal(proposal.generated, false);
  const mid = await call("workflows/sessions");
  assert.equal(mid.length, before.length, "autofill must not create an intake");
  await call("blueprints/confirm", { blueprintId: "bp-deal-summary", proposal, confirmed: false }, 400);
  const confirmed = await call("blueprints/confirm", {
    blueprintId: "bp-deal-summary",
    proposal,
    answers: proposal.proposed,
    confirmed: true,
  });
  assert.equal(confirmed.generated, false);
  assert.equal(confirmed.session.status, "in_progress");
  const after = await call("workflows/sessions");
  assert.equal(after.length, before.length + 1);
  assert.equal(after[0].id, confirmed.session.id);
});
