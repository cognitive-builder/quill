import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { writeDocx } from "../src/domain/docx.js";
import { confirmReverseTag, proposeReverseTag, tagTemplateBody } from "../src/domain/reverse-tag.js";
import { createHandler } from "../src/server/server.js";

async function goldenDocx(title, lines) {
  const bytes = await writeDocx(
    {
      title,
      clauses: [
        { id: "t", kind: "title", text: title },
        ...lines.map((text, index) => ({ id: `p${index + 1}`, kind: "p", text })),
      ],
    },
    "original",
  );
  return { name: `${title.replace(/\s+/g, "-").toLowerCase()}.docx`, dataBase64: Buffer.from(bytes).toString("base64") };
}

const LABELED_NDA = [
  "This Mutual Non-Disclosure Agreement is effective as of July 1, 2026 between Meridian Global, Inc. and Halvorsen Analytics, Inc.",
  "Counterparty legal name: Halvorsen Analytics, Inc.",
  "Business purpose: Evaluation of assessment analytics",
  "Effective date: 2026-07-01",
  "Governing law: New York",
  "Survival term: 3 years",
  "Signatory: Alex Morgan, VP Legal (alex@meridianglobal.example)",
  "Signatory: Dana Lindqvist, General Counsel (dana@halvorsen.example)",
];

const PLACEHOLDER_NDA = [
  "This Agreement is effective as of [Effective Date] between Meridian Global, Inc. and [Counterparty Name].",
  "Purpose: [Business Purpose]",
  "Governing law: [Governing Law]",
];

test("golden labeled DOCX drafts variables and a questionnaire with quotes from the document", async () => {
  const file = await goldenDocx("Mutual NDA golden", LABELED_NDA);
  const proposal = await proposeReverseTag({ file });
  assert.equal(proposal.confirmed, false);
  assert.equal(proposal.saved, false);
  const names = proposal.fields.map((field) => field.variable);
  assert.ok(names.includes("counterpartyName"));
  assert.ok(names.includes("purpose"));
  assert.ok(names.includes("effectiveDate"));
  assert.ok(names.includes("governingLaw"));
  assert.ok(names.includes("confidentialityYears"));
  assert.ok(names.includes("signatories"));
  assert.equal(names.includes("signatory"), false);
  const counterparty = proposal.fields.find((field) => field.variable === "counterpartyName");
  assert.equal(counterparty.sample, "Halvorsen Analytics, Inc.");
  assert.match(counterparty.quote, /Halvorsen Analytics/);
  assert.equal(proposal.fields.find((field) => field.variable === "effectiveDate").sample, "2026-07-01");
  assert.equal(proposal.fields.find((field) => field.variable === "confidentialityYears").sample, 3);
  assert.equal(proposal.workflow.questions.length, proposal.fields.length);
  assert.match(proposal.workflow.templates[0].body, /\{\{\s*counterpartyName\s*\}\}/);
  assert.match(proposal.workflow.templates[0].body, /\{\{\s*effectiveDate\s*\}\}/);
  assert.ok(proposal.quotes.every((quote) => LABELED_NDA.concat("Mutual NDA golden").some((line) => line.includes(quote) || quote.includes(line.slice(0, 24)))));
});

test("placeholder DOCX drafts fields from bracket slots without inventing sample values", async () => {
  const file = await goldenDocx("Placeholder NDA", PLACEHOLDER_NDA);
  const proposal = await proposeReverseTag({ file });
  const counterparty = proposal.fields.find((field) => field.variable === "counterpartyName");
  assert.ok(counterparty);
  assert.equal(counterparty.source, "placeholder");
  assert.match(counterparty.quote, /\[Counterparty Name\]/);
  assert.match(proposal.workflow.templates[0].body, /\{\{\s*counterpartyName\s*\}\}/);
  assert.doesNotMatch(proposal.workflow.templates[0].body, /\[Counterparty Name\]/);
});

test("already tagged DOCX keeps recorded variable names", async () => {
  const file = await goldenDocx("Tagged NDA", [
    "This Agreement is effective as of {{ effectiveDate }} with {{ counterpartyName }}.",
    "Purpose: {{ purpose }}",
  ]);
  const proposal = await proposeReverseTag({ file });
  assert.deepEqual(
    proposal.fields.map((field) => field.variable).sort(),
    ["counterpartyName", "effectiveDate", "purpose"],
  );
  assert.equal(proposal.fields.every((field) => field.source === "template-tag"), true);
});

test("cited AI fields stay out unless the quote matches the golden document", async () => {
  const file = await goldenDocx("Short NDA", ["Counterparty legal name: Halvorsen Analytics, Inc."]);
  const proposal = await proposeReverseTag({
    file,
    aiFields: [
      { variable: "noticeEmail", label: "Notice email", type: "email", value: "legal@halvorsen.example", quote: "Halvorsen Analytics, Inc." },
      { variable: "marketFee", label: "Market fee", type: "number", value: 999999, quote: "typical market fee" },
    ],
  });
  assert.ok(proposal.fields.some((field) => field.variable === "noticeEmail"));
  assert.equal(proposal.fields.some((field) => field.variable === "marketFee"), false);
});

test("confirm is required before a reverse-tagged workflow is saved", async () => {
  const file = await goldenDocx("Mutual NDA golden", LABELED_NDA);
  const proposal = await proposeReverseTag({ file });
  assert.throws(() => confirmReverseTag({ proposal, confirmed: false }), /Review the drafted fields/);
  const confirmed = confirmReverseTag({ proposal, workflow: proposal.workflow, confirmed: true });
  assert.equal(confirmed.saved, true);
  assert.equal(confirmed.workflow.version, 1);
  assert.equal(confirmed.workflow.questions.some((question) => question.variable === "counterpartyName"), true);
});

test("tagTemplateBody replaces recorded samples with template markers", () => {
  const body = tagTemplateBody("Counterparty legal name: Halvorsen Analytics, Inc.\nEffective date: 2026-07-01", [
    { variable: "counterpartyName", type: "text", sample: "Halvorsen Analytics, Inc.", source: "labeled" },
    { variable: "effectiveDate", type: "date", sample: "2026-07-01", source: "labeled" },
  ]);
  assert.match(body, /\{\{\s*counterpartyName\s*\}\}/);
  assert.match(body, /\{\{\s*effectiveDate\s*\}\}/);
});

function options(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-reverse-tag-"));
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

test("HTTP reverse-tag proposes with AI unset and save waits for owner confirm", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  t.after(() => {
    if (previous === undefined) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });
  const { call } = await serve(t, options(t));
  const before = await call("workflows");
  const file = await goldenDocx("Mutual NDA golden", LABELED_NDA);
  const proposal = await call("workflows/reverse-tag", { file });
  assert.equal(proposal.saved, false);
  assert.equal(proposal.confirmed, false);
  const mid = await call("workflows");
  assert.equal(mid.length, before.length, "drafting must not save a workflow");
  await call("workflows/reverse-tag/save", { proposal, workflow: proposal.workflow, confirmed: false }, 400);
  const saved = await call("workflows/reverse-tag/save", {
    proposal,
    workflow: proposal.workflow,
    confirmed: true,
  });
  assert.equal(saved.saved, true);
  const after = await call("workflows");
  assert.equal(after.length, before.length + 1);
  assert.equal(after.some((wf) => wf.id === saved.workflow.id), true);
});
