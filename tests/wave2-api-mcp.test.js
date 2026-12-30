import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/server/server.js";
import { locateCitation } from "../src/domain/brief.js";
import { verifyAnswerCitations, verifyContractCitation } from "../src/server/platform.js";

async function openDemo(t, env = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-wave2-api-"));
  const handler = createHandler({ folder, env, demo: false });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(route, body, status = 200) {
    const res = await fetch(`${origin}${route}`, body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, `${route}: ${data.error || data.message || res.status}`);
    return data;
  }
  return { origin, request };
}

test("versioned API exposes review, playbook, cited Q&A, and lifecycle with AI unset", async (t) => {
  const { request } = await openDemo(t, {});
  const catalog = await request("/api/v1");
  assert.equal(catalog.apiVersion, "v1");
  assert.match(catalog.aiPolicy, /QUILL_AI_KEY unset/);
  assert.doesNotMatch(JSON.stringify(catalog), /Slack|Teams|procurement/i);
  assert.ok(catalog.endpoints.some((row) => row.path === "/api/v1/crm"));
  assert.ok(catalog.endpoints.some((row) => row.path === "/api/v1/qa"));
  assert.ok(catalog.mcp.tools.some((tool) => tool.name === "quill_review"));
  assert.ok(catalog.mcp.tools.some((tool) => tool.name === "quill_lifecycle"));

  const review = await request("/api/v1/contracts/sample/review");
  assert.equal(review.docId, "sample");
  assert.equal(review.aiEnabled, false);
  assert.ok(Array.isArray(review.findings));
  for (const finding of review.findings) {
    if (finding.evidence) {
      assert.equal(finding.evidence.quote, finding.evidence.quote);
      assert.ok(finding.evidence.clauseId);
    }
  }

  const ran = await request("/api/v1/contracts/sample/review", {});
  assert.equal(ran.aiEnabled, false);
  assert.equal(ran.promptVersion, null);
  assert.ok(ran.findings.length >= 1);
  const sample = await request("/api/doc?id=sample");
  for (const finding of ran.findings) {
    if (!finding.evidence) continue;
    const located = locateCitation(sample, finding.evidence);
    assert.ok(located, `unverified review evidence for ${finding.ruleId}`);
    assert.equal(located.quote, finding.evidence.quote);
  }

  const playbook = await request("/api/v1/contracts/sample/playbook");
  assert.ok(playbook.scorecard);
  assert.ok(playbook.risk);
  assert.equal(playbook.playbookId, playbook.scorecard.playbookId);

  const qa = await request("/api/v1/qa", {
    scope: "document",
    docId: "sample",
    question: "What is the liability cap?",
  });
  assert.equal(qa.aiEnabled, false);
  assert.equal(qa.source, "local");
  assert.ok(qa.citations.length >= 1);
  for (const citation of qa.citations) {
    const located = locateCitation(sample, citation);
    assert.ok(located);
    assert.equal(located.quote, citation.quote);
  }

  const advice = await request("/api/v1/qa", {
    scope: "document",
    docId: "sample",
    question: "What is the market-standard liability cap for SaaS contracts?",
  });
  assert.match(advice.message, /can’t verify market practice|cannot verify market practice|only quote/i);
  assert.equal(advice.citations.length, 0);

  const handbook = await request("/api/v1/qa", {
    scope: "handbook",
    question: "What is Ask Quill?",
  });
  assert.equal(handbook.scope, "handbook");
  if (handbook.citations.length) {
    assert.ok(handbook.citations.every((citation) => citation.handbook));
  }

  const lifecycle = await request("/api/v1/contracts/sample/lifecycle");
  assert.ok(lifecycle.lifecycle.state);
  assert.ok(Array.isArray(lifecycle.allowedTransitions));
  assert.ok(lifecycle.gate);

  const moved = await request("/api/v1/contracts/sample/lifecycle", {
    to: "internal_review",
    reason: "Start review from the versioned API",
  });
  assert.equal(moved.lifecycle.state, "internal_review");
  assert.equal(moved.lifecycle.currentlyWith, "Internal");
});

test("cited Q&A drops fabricated citations and does not invent sources", async (t) => {
  const { request } = await openDemo(t, {});
  const sample = await request("/api/doc?id=sample");
  const fabricated = verifyContractCitation(sample, {
    clauseId: sample.clauses.find((clause) => clause.kind === "p")?.id,
    start: 0,
    end: 12,
    quote: "invented market cap",
  });
  assert.equal(fabricated, null);

  const cleaned = verifyAnswerCitations(
    {
      message: "The market cap is invented.",
      evidence: [{
        docId: "sample",
        clauseId: sample.clauses.find((clause) => clause.kind === "p")?.id,
        start: 0,
        end: 12,
        quote: "invented market cap",
      }],
    },
    { store: { has: () => true, load: () => sample } },
  );
  assert.equal(cleaned.evidence.length, 0);
  assert.match(cleaned.message, /No verified source/);
});

test("MCP review, cited Q&A, and lifecycle stay citation-verified with AI unset", async (t) => {
  const { request } = await openDemo(t, {});
  const rpc = (method, params = {}, id = 1) =>
    request("/mcp", { jsonrpc: "2.0", id, method, params });

  const list = await rpc("tools/list", {}, 1);
  const names = list.result.tools.map((tool) => tool.name);
  for (const expected of ["quill_review", "quill_cited_qa", "quill_lifecycle", "quill_evaluate_playbook"]) {
    assert.ok(names.includes(expected), `Missing MCP tool ${expected}`);
  }

  const review = await rpc("tools/call", { name: "quill_review", arguments: { docId: "sample" } }, 2);
  assert.equal(review.result.structuredContent.aiEnabled, false);
  const sample = await request("/api/doc?id=sample");
  for (const finding of review.result.structuredContent.findings || []) {
    if (!finding.evidence) continue;
    assert.ok(locateCitation(sample, finding.evidence));
  }

  const qa = await rpc(
    "tools/call",
    { name: "quill_cited_qa", arguments: { docId: "sample", question: "What is the liability cap?" } },
    3,
  );
  assert.equal(qa.result.structuredContent.aiEnabled, false);
  for (const citation of qa.result.structuredContent.citations || []) {
    assert.ok(locateCitation(sample, citation));
  }

  const advice = await rpc(
    "tools/call",
    {
      name: "quill_brief_qa",
      arguments: { docId: "sample", question: "Should we accept this liability cap?" },
    },
    4,
  );
  assert.equal((advice.result.structuredContent.citations || []).length, 0);

  const life = await rpc("tools/call", { name: "quill_lifecycle", arguments: { docId: "sample" } }, 5);
  assert.ok(life.result.structuredContent.lifecycle.state);
  assert.ok(life.result.structuredContent.gate);
});
