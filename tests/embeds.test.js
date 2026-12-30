import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { embedSnippet, verifiedCitations, verifiedFindings } from "../src/domain/embeds.js";
import { createHandler } from "../src/server/server.js";

test("embed helpers keep only verified quotes and build a titled iframe snippet", () => {
  const findings = verifiedFindings({
    findings: [
      { title: "Cap", evidence: { clauseId: "p4", quote: "Liability is capped at fees paid." } },
      { title: "Unverified", evidence: null },
    ],
  });
  assert.equal(findings.length, 1);
  assert.equal(verifiedCitations({ evidence: [{ quote: "Fees are payable in thirty days." }, { quote: "" }] }).length, 1);
  const snippet = embedSnippet({ origin: "http://127.0.0.1:4183", kind: "contract", id: "sample" });
  assert.match(snippet, /embed\.html\?kind=contract/);
  assert.match(snippet, /title="Quill contract summary"/);
});

test("HTTP embed page is framable and intake stays unconfirmed until asked", async (t) => {
  const previous = process.env.QUILL_AI_KEY;
  delete process.env.QUILL_AI_KEY;
  t.after(() => {
    if (previous == null) delete process.env.QUILL_AI_KEY;
    else process.env.QUILL_AI_KEY = previous;
  });
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-embeds-"));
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

  const desk = await fetch(`${origin}/`);
  assert.equal(desk.headers.get("x-frame-options"), "SAMEORIGIN");
  const embed = await fetch(`${origin}/embed.html`);
  assert.equal(embed.status, 200);
  assert.equal(embed.headers.get("x-frame-options"), null);
  assert.match(embed.headers.get("content-security-policy") || "", /frame-ancestors/);
  const word = await fetch(`${origin}/word.html`);
  assert.equal(word.status, 200);
  assert.equal(word.headers.get("x-frame-options"), null);

  const catalog = await fetch(`${origin}/api/v1`).then((res) => res.json());
  assert.match(catalog.embeds, /hosted widgets/i);
  assert.ok(catalog.endpoints.some((row) => row.path === "/api/v1/intake"));

  const review = await fetch(`${origin}/api/v1/contracts/sample/review`).then((res) => res.json());
  assert.ok(verifiedFindings(review).every((row) => row.evidence.quote));

  const asked = await fetch(`${origin}/api/v1/qa`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ scope: "document", docId: "sample", question: "What is the liability cap?" }),
  }).then((res) => res.json());
  if (verifiedCitations(asked).length === 0) assert.ok(asked.abstained || !asked.answer);

  const workflows = await fetch(`${origin}/api/v1/intake`).then((res) => res.json());
  assert.ok(workflows.workflows.some((row) => row.id === "wf-mutual-nda"));

  const answers = {
    counterpartyName: "Northwind Traders",
    purpose: "Evaluate a pilot",
    effectiveDate: "2026-12-29",
    governingLaw: "Delaware",
    confidentialityYears: 2,
    signatories: [{ fullName: "Jordan Lee", title: "Counsel", email: "jordan.lee@example.com" }],
  };
  const preview = await fetch(`${origin}/api/v1/intake`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workflowId: "wf-mutual-nda", answers, confirmed: false }),
  }).then((res) => res.json());
  assert.equal(preview.created, false);
  assert.equal(preview.confirmed, false);
  const before = await fetch(`${origin}/api/workflows/sessions`).then((res) => res.json());
  const beforeCount = Array.isArray(before) ? before.length : (before.sessions || []).length;

  const saved = await fetch(`${origin}/api/v1/intake`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ workflowId: "wf-mutual-nda", answers, confirmed: true }),
  }).then((res) => res.json());
  assert.equal(saved.created, true);
  assert.equal(saved.confirmed, true);
  assert.ok(saved.session?.id);
  const after = await fetch(`${origin}/api/workflows/sessions`).then((res) => res.json());
  const afterCount = Array.isArray(after) ? after.length : (after.sessions || []).length;
  assert.equal(afterCount, beforeCount + 1);
});
