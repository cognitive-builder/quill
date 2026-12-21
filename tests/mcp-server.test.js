import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import { spawn } from "node:child_process";
import { createHandler } from "../src/server/server.js";
import {
  createWebhookSubscription,
  dispatchWebhookEvent,
  signWebhookPayload,
  verifyWebhookSignature,
} from "../src/server/api.js";

test("Layer 6 Webhooks: HMAC-SHA256 signing, replay tolerance, and SSRF metadata/private-IP protection", async () => {
  for (const blocked of [
    "http://169.254.169.254/latest/meta-data",
    "http://127.0.0.1:4173/api/list",
    "http://localhost:8080/internal",
    "http://10.0.0.5/admin",
    "http://192.168.1.1/router",
    "http://172.16.0.10/svc",
  ]) {
    assert.throws(() => createWebhookSubscription({ url: blocked }), /Invalid or disallowed/, `Should block ${blocked}`);
  }

  const sub = createWebhookSubscription({
    url: "https://hooks.example.com/quill",
    events: ["contract.activated"],
    secret: "super-secret-signing-key-32bytes!",
  });

  let captured = null;
  const deliveries = await dispatchWebhookEvent(
    [sub],
    "contract.activated",
    { docId: "sample", valueUsd: 250_000 },
    {
      nowSec: 1_770_000_000,
      deliver: async (req) => {
        captured = req;
        return { ok: true, status: 200 };
      },
    },
  );
  assert.equal(deliveries.length, 1);
  assert.equal(deliveries[0].ok, true);
  assert.ok(captured);

  const verified = verifyWebhookSignature(
    captured.body,
    captured.headers["X-Quill-Signature"],
    sub.secret,
    captured.headers["X-Quill-Timestamp"],
    { nowSec: 1_770_000_030 },
  );
  assert.equal(verified.valid, true);

  // Tampered body fails signature verification
  const tampered = verifyWebhookSignature(
    `${captured.body} `,
    captured.headers["X-Quill-Signature"],
    sub.secret,
    captured.headers["X-Quill-Timestamp"],
    { nowSec: 1_770_000_030 },
  );
  assert.equal(tampered.valid, false);

  // Expired timestamp fails replay window check
  const stale = verifyWebhookSignature(
    captured.body,
    captured.headers["X-Quill-Signature"],
    sub.secret,
    captured.headers["X-Quill-Timestamp"],
    { nowSec: 1_770_000_999 },
  );
  assert.equal(stale.valid, false);
  assert.ok(signWebhookPayload("{}", sub.secret, 100).signature.startsWith("sha256="));
});

test("Layer 6 MCP Server: Streamable HTTP (/mcp) JSON-RPC 2.0 protocol + all workspace tools", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-mcp-http-"));
  const serve = createHandler({ folder });
  const server = http.createServer(serve);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const endpoint = `http://127.0.0.1:${port}/mcp`;

  const rpc = async (method, params = {}, id = 1) =>
    fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id, method, params }),
    }).then((r) => r.json());

  try {
    const init = await rpc("initialize", {}, 1);
    assert.equal(init.result.serverInfo.name, "quill-clm-mcp");

    const list = await rpc("tools/list", {}, 2);
    const names = list.result.tools.map((t) => t.name);
    assert.equal(names.length, 10);
    for (const expected of [
      "quill_check_consistency",
      "quill_check_hygiene",
      "quill_evaluate_playbook",
      "quill_review",
      "quill_brief_qa",
      "quill_cited_qa",
      "quill_lifecycle",
      "quill_matrix_extract",
      "quill_prefill_workflow",
      "quill_verify_provenance",
    ]) {
      assert.ok(names.includes(expected), `Missing MCP tool ${expected}`);
    }

    const cons = await rpc("tools/call", { name: "quill_check_consistency", arguments: { docId: "sample" } }, 3);
    assert.equal(cons.result.isError, false);
    assert.ok(cons.result.structuredContent.summary);

    const hyg = await rpc("tools/call", { name: "quill_check_hygiene", arguments: { docId: "sample" } }, 4);
    assert.equal(typeof hyg.result.structuredContent.passed, "boolean");

    const pb = await rpc("tools/call", { name: "quill_evaluate_playbook", arguments: { docId: "sample" } }, 5);
    assert.ok(pb.result.structuredContent.risk);

    const qa = await rpc(
      "tools/call",
      { name: "quill_brief_qa", arguments: { docId: "sample", question: "What is the liability cap?" } },
      6,
    );
    assert.ok(qa.result.structuredContent.answer);

    const mtx = await rpc("tools/call", { name: "quill_matrix_extract", arguments: { name: "MCP Test" } }, 7);
    assert.ok(mtx.result.structuredContent.rows.length >= 1);

    const wf = await rpc(
      "tools/call",
      {
        name: "quill_prefill_workflow",
        arguments: { workflowId: "wf-mutual-nda", answers: { counterpartyName: "Helios Labs", paperSource: "our_paper" } },
      },
      8,
    );
    assert.ok(wf.result.structuredContent.id);

    const prov = await rpc("tools/call", { name: "quill_verify_provenance", arguments: {} }, 9);
    assert.equal(prov.result.structuredContent.valid, true);
    assert.ok(prov.result.structuredContent.checkedCount >= 6);
  } finally {
    serve.dispose();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("Layer 6 MCP Server: stdio CLI transport responds to initialize & tools/list", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-mcp-stdio-"));
  try {
    const child = spawn(process.execPath, ["src/server/mcp.js"], {
      env: { ...process.env, QUILL_DATA: folder },
      stdio: ["pipe", "pipe", "pipe"],
    });
    const responses = [];
    const done = new Promise((resolve, reject) => {
      let buf = "";
      child.stdout.on("data", (chunk) => {
        buf += chunk.toString();
        const lines = buf.split("\n");
        buf = lines.pop();
        for (const l of lines) {
          if (l.trim()) responses.push(JSON.parse(l));
        }
        if (responses.length >= 2) resolve();
      });
      child.on("error", reject);
      setTimeout(() => reject(new Error("MCP stdio timeout")), 5000);
    });

    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize" })}\n`);
    child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" })}\n`);
    await done;
    child.kill();

    assert.equal(responses[0].result.serverInfo.name, "quill-clm-mcp");
    assert.equal(responses[1].result.tools.length, 10);
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
