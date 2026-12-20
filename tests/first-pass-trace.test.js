import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { create, update } from "../src/server/state.js";
import { defaults } from "../src/domain/review.js";
import { FIRST_PASS_STAGES, finishApprovalRouter, runFirstPassTrace } from "../src/domain/firstpass.js";
import { buildScopeDisclosure } from "../src/domain/hygiene.js";
import { createHandler } from "../src/server/server.js";

test("six-stage first-pass trace uses the glass-box labels and records timings with AI off", async () => {
  const doc = create("sample");
  const seen = [];
  const traced = await runFirstPassTrace(
    doc,
    { settings: defaults },
    {
      enabled: false,
      paceMs: 0,
      onStage: (stage) => seen.push(stage),
    },
  );
  const reviewed = update(doc, { type: "run", expectedRevision: doc.revision, settings: defaults }, "Test reviewer");
  const finished = await finishApprovalRouter(reviewed, { paceMs: 0, stages: traced.stages });
  assert.deepEqual(
    FIRST_PASS_STAGES.map((stage) => stage.label),
    [
      "Paper intake",
      "Clause matcher",
      "Deviation scorer",
      "Redline drafter",
      "Consistency checker",
      "Approval router",
    ],
  );
  assert.deepEqual(
    finished.stages.map((stage) => stage.label),
    FIRST_PASS_STAGES.map((stage) => stage.label),
  );
  assert.ok(finished.stages.every((stage) => stage.status === "done" && Number.isFinite(stage.elapsedMs)));
  assert.ok(seen.some((stage) => stage.status === "running" && stage.label === "Paper intake"));
  assert.equal(reviewed.changes.filter((change) => change.source === "playbook" && change.status === "proposed").length, 6);
});

test("deterministic scope disclosure lists clauses, exhibits, missing schedules, and evidence spans with AI off", () => {
  const doc = {
    revision: 3,
    clauses: [
      { id: "title", kind: "title", text: "Clinic Hosting MSA" },
      {
        id: "intro",
        kind: "p",
        text: "Provider shall host the platform and comply with Exhibit B and Schedule 2.",
      },
      { id: "h1", kind: "heading", text: "1. Fees and Payment" },
      {
        id: "p1",
        kind: "p",
        text: "Client shall pay all undisputed invoices within fifteen (15) days of receipt.",
      },
      { id: "ex", kind: "heading", text: "Exhibit A — Security Standards" },
      { id: "exp", kind: "p", text: "Provider maintains encryption at rest." },
    ],
    changes: [],
    comments: [],
    rules: [
      {
        ruleId: "payment",
        clauseId: "p1",
        title: "Payment terms",
        evidence: (() => {
          const text = "Client shall pay all undisputed invoices within fifteen (15) days of receipt.";
          const start = text.indexOf("fifteen (15) days");
          return { start, end: start + "fifteen (15) days".length, quote: "fifteen (15) days" };
        })(),
      },
    ],
    settings: { ...defaults, reviewScopeMode: "entire" },
  };
  const scope = buildScopeDisclosure(doc, { aiEnabled: false });
  assert.equal(scope.aiEnabled, false);
  assert.ok(scope.clausesRead.some((clause) => clause.id === "p1"));
  assert.ok(scope.exhibitsRead.some((label) => /Exhibit A/i.test(label)));
  assert.ok(scope.missingSchedules.includes("Exhibit B"));
  assert.ok(scope.missingSchedules.includes("Schedule 2"));
  const payment = doc.rules[0].evidence;
  assert.ok(
    scope.evidenceSpans.some(
      (span) => span.quote === "fifteen (15) days" && span.start === payment.start && span.end === payment.end,
    ),
  );
  assert.doesNotMatch(JSON.stringify(scope), /market[- ]standard/i);
});

function options(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-first-pass-trace-"));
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
  return { base, call };
}

async function readSse(url, onEvent, signal) {
  const res = await fetch(url, { signal, headers: { Accept: "text/event-stream" } });
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const parts = buffer.split("\n\n");
    buffer = parts.pop();
    for (const part of parts) {
      const event = part.match(/^event: (.+)$/m)?.[1];
      const data = part.match(/^data: (.+)$/m)?.[1];
      if (event && data) onEvent(event, data);
    }
  }
}

test("review SSE streams the six timed stages and returns a deterministic disclosure", async (t) => {
  const { base, call } = await serve(t, options(t));
  const before = await call("doc");
  const events = [];
  const abort = new AbortController();
  const reading = readSse(`${base}events?id=sample&name=Alex`, (event, data) => {
    if (event === "progress") events.push(JSON.parse(data));
  }, abort.signal).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 80));
  const reviewed = await call("action?id=sample", {
    author: "Alex",
    action: { type: "run", expectedRevision: before.revision, settings: before.settings },
  });
  for (let i = 0; i < 40 && !events.some((stage) => stage.status === "complete"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  abort.abort();
  await reading;
  const done = events.filter((stage) => stage.status === "done");
  assert.deepEqual(
    done.map((stage) => stage.label),
    FIRST_PASS_STAGES.map((stage) => stage.label),
  );
  assert.ok(done.every((stage) => Number.isFinite(stage.elapsedMs)));
  assert.ok(events.some((stage) => stage.status === "complete"));
  assert.equal(reviewed.firstPassTrace.stages.length, 6);
  assert.equal(reviewed.scopeDisclosure.aiEnabled, false);
  assert.ok(reviewed.scopeDisclosure.clausesRead.length > 0);
  assert.ok(reviewed.scopeDisclosure.evidenceSpans.length > 0);
  assert.equal(
    reviewed.changes.filter((change) => change.source === "playbook" && change.status === "proposed").length,
    6,
  );
  assert.doesNotMatch(JSON.stringify(reviewed.scopeDisclosure), /market[- ]standard/i);
});
