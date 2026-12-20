import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { buildScopeDisclosure, checkHygiene } from "../src/domain/hygiene.js";
import { createHandler } from "../src/server/server.js";

function makeDoc(clauses, extra = {}) {
  return {
    id: "hyg-test",
    title: "Enterprise SaaS MSA",
    revision: 2,
    clauses: clauses.map((c, i) =>
      typeof c === "string" ? { id: `p${i + 1}`, kind: "p", text: c } : { id: `p${i + 1}`, kind: "p", ...c },
    ),
    changes: [],
    comments: [],
    settings: { party: "Buyer", style: "Market", reviewScopeMode: "entire" },
    ...extra,
  };
}

function options(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-hygiene-"));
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
  const call = async (route, body, status = 200, cookie) => {
    const res = await fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(cookie && { cookie }),
      },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  const cookieFor = async (user) => {
    const res = await fetch(base + "session", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ user }),
    });
    return res.headers.get("set-cookie")?.split(";")[0];
  };
  return { call, cookieFor };
}

test("checkHygiene flags unfilled placeholders, entity drift, and missing schedules while ignoring footnotes and signature blanks", () => {
  const doc = makeDoc([
    'This Master Services Agreement is entered into between Meridian Global, Inc. ("Client") and Northstar Labs, Inc. ("Provider").',
    "1. Term. The initial term is [Agreement Term] with payment due within [30/45] days and start date {{EffectiveDate}}.",
    "2. Security. Provider shall comply with Exhibit B and Schedule 2, with audit date TBD and ref ____.",
    "3. Footnote reference [1] is allowed and should not trigger a placeholder alert.",
    "4. Execution. Northstar Labs LLC agrees to the foregoing terms.",
    "By: ________________________  Title: ________________________  Date: _______________",
  ]);
  const report = checkHygiene(doc);
  assert.equal(report.passed, false);

  const placeholders = report.issues.filter((i) => i.kind === "unfilled_placeholder");
  const quotes = placeholders.map((p) => p.quote);
  assert.ok(quotes.includes("[Agreement Term]"), `missing [Agreement Term] in ${quotes}`);
  assert.ok(quotes.includes("[30/45]"), `missing [30/45] in ${quotes}`);
  assert.ok(quotes.includes("{{EffectiveDate}}"), `missing {{EffectiveDate}} in ${quotes}`);
  assert.ok(quotes.includes("TBD"), `missing TBD in ${quotes}`);
  assert.ok(quotes.includes("____"), `missing ____ in ${quotes}`);
  assert.ok(!quotes.includes("[1]"), "numeric footnote [1] should not be flagged");
  assert.ok(!placeholders.some((p) => p.clauseId === "p6"), "signature block lines should not be flagged");

  const entityDrift = report.issues.find((i) => i.kind === "entity_mismatch");
  assert.ok(entityDrift, "expected entity drift for Northstar Labs LLC vs Northstar Labs, Inc.");
  assert.equal(entityDrift.expected, "Northstar Labs, Inc.");
  assert.equal(entityDrift.quote, "Northstar Labs LLC");

  const missingSchedules = report.issues.filter((i) => i.kind === "missing_schedule");
  assert.ok(missingSchedules.some((m) => /Exhibit B/i.test(m.quote)));
  assert.ok(missingSchedules.some((m) => /Schedule 2/i.test(m.quote)));

  // Attaching Exhibit B clears its missing-schedule warning
  const withAttachment = checkHygiene(doc, {
    attachments: [{ id: "a1", name: "Exhibit B - Security Addendum.pdf" }],
  });
  assert.ok(
    !withAttachment.issues.some((i) => i.kind === "missing_schedule" && /Exhibit B/i.test(i.quote)),
    "attached Exhibit B should not be flagged as missing",
  );
  assert.ok(
    withAttachment.issues.some((i) => i.kind === "missing_schedule" && /Schedule 2/i.test(i.quote)),
    "Schedule 2 remains missing",
  );
});

test("checkHygiene passes cleanly on a ready-to-sign agreement and buildScopeDisclosure reports counts", () => {
  const doc = makeDoc([
    'This Agreement is entered into between Meridian Global, Inc. ("Client") and Northstar Labs, Inc. ("Provider").',
    "1. Term. The initial term is twelve (12) months from July 1, 2026.",
    "2. Security. Provider shall comply with Exhibit A attached hereto.",
    "Exhibit A — Data Security Standards",
    "Provider maintains SOC 2 Type II certification and AES-256 encryption at rest.",
  ]);
  const report = checkHygiene(doc);
  assert.equal(report.passed, true);
  assert.equal(report.summary.total, 0);

  const scope = buildScopeDisclosure(doc, { aiEnabled: false, promptVersion: "deterministic" });
  assert.equal(scope.clausesInspected, 5);
  assert.equal(scope.clausesTotal, 5);
  assert.equal(scope.missingSchedules.length, 0);
  assert.equal(scope.aiEnabled, false);
  assert.equal(scope.reviewScopeMode, "entire");
  assert.equal(scope.clausesRead.length, 5);
  assert.ok(scope.exhibitsRead.some((label) => /Exhibit A/i.test(label)));
  assert.ok(Array.isArray(scope.evidenceSpans));
});

test("HTTP /api/hygiene returns hygiene report, scope disclosure, and hidden redlines", async (t) => {
  const { call } = await serve(t, options(t));
  const doc = await call("doc");
  const res = await call(`hygiene?id=${encodeURIComponent(doc.id)}`);
  assert.equal(typeof res.passed, "boolean");
  assert.ok(Array.isArray(res.issues));
  assert.ok(res.scopeDisclosure);
  assert.equal(typeof res.scopeDisclosure.clausesTotal, "number");
  assert.ok(res.hiddenRedlines);
  assert.equal(typeof res.hiddenRedlines.count, "number");
});
