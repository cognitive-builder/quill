import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";
import {
  createWebhookSubscription,
  dispatchWebhookEvent,
  isPrivateOrReservedIp,
  isSafeWebhookUrl,
  validateResolvedWebhookHost,
} from "../src/server/api.js";
import { createWorkflowRuntime } from "../src/server/workflow-runtime.js";
import { getPath } from "../src/domain/workflows.js";
import { renderTemplateText } from "../src/domain/assembly.js";
import { evaluateApprovals } from "../src/domain/approvals.js";
import { runDealDeskCopilot } from "../src/domain/agent.js";
import { create } from "../src/server/state.js";

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function withProtectedServer(fn) {
  const dir = tmpDir("quill-sec-prot-");
  const keyFile = path.join(tmpDir("quill-sec-key-"), "ws.key");
  await Workspace.init(
    { folder: dir, keyFile },
    { username: "owner", name: "Owner Counsel", password: "correct horse battery staple" },
  );
  const webhookCalls = [];
  const handler = createHandler({
    folder: dir,
    protectedMode: true,
    keyFile,
    webhookDeliver: async (payload) => {
      webhookCalls.push(payload);
      return { ok: true, status: 200 };
    },
  });
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await fn({ dir, keyFile, baseUrl, webhookCalls });
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.dirname(keyFile), { recursive: true, force: true });
  }
}

async function login(baseUrl, username, password) {
  const res = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  const setCookie = res.headers.get("set-cookie");
  assert.ok(setCookie, "Expected session cookie");
  return setCookie.split(";")[0];
}

test("Finding #1 & #2: protected mode /api/mcp accepts Path=/api cookie & POST /api/vendors enforces reviewer/viewer RBAC", async () => {
  await withProtectedServer(async ({ baseUrl }) => {
    const ownerCookie = await login(baseUrl, "owner", "correct horse battery staple");

    // Add reviewer and viewer accounts
    for (const acct of [
      { username: "rev1", name: "Reviewer One", password: "reviewer passphrase 1234", role: "reviewer" },
      { username: "view1", name: "Viewer One", password: "viewer passphrase 1234", role: "viewer" },
    ]) {
      const r = await fetch(`${baseUrl}/api/access`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie },
        body: JSON.stringify({ type: "add", ...acct }),
      });
      assert.equal(r.status, 200);
    }

    const revCookie = await login(baseUrl, "rev1", "reviewer passphrase 1234");
    const viewCookie = await login(baseUrl, "view1", "viewer passphrase 1234");

    // Unauthenticated /api/mcp -> 401
    const unauthMcp = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    assert.equal(unauthMcp.status, 401);

    // Authenticated /api/mcp with Path=/api cookie -> 200 with the workspace tools
    const authMcp = await fetch(`${baseUrl}/api/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list" }),
    });
    assert.equal(authMcp.status, 200);
    const mcpBody = await authMcp.json();
    assert.equal(mcpBody.result.tools.length, 10);

    // Reviewer can upsert a vendor profile; Viewer gets 403
    const revVendor = await fetch(`${baseUrl}/api/vendors`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: revCookie },
      body: JSON.stringify({ legalName: "Acme Cloud LLC", criticality: "medium", riskScore: 40 }),
    });
    assert.equal(revVendor.status, 200);

    const viewVendor = await fetch(`${baseUrl}/api/vendors`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: viewCookie },
      body: JSON.stringify({ legalName: "Blocked Vendor LLC", criticality: "low", riskScore: 10 }),
    });
    assert.equal(viewVendor.status, 403);
  });
});

test("Finding #3: domain-separated HMAC secret, email-approval provenance + webhook, and 429 probe rate limit", async () => {
  await withProtectedServer(async ({ dir, keyFile, baseUrl, webhookCalls }) => {
    const ws = new Workspace({ folder: dir, protectedMode: true, keyFile });
    assert.notEqual(ws.approvalSecret(), ws.key.toString("hex"), "approvalSecret must be domain-separated from raw AES key");
    assert.notEqual(
      ws.workflowJournalKey().toString("hex"),
      ws.key.toString("hex"),
      "workflowJournalKey must be domain-separated from raw AES key",
    );
    assert.notEqual(ws.approvalSecret(), ws.workflowJournalKey().toString("hex"));

    const ownerCookie = await login(baseUrl, "owner", "correct horse battery staple");

    // Register a webhook to verify email-link approval dispatches approval.decided
    const whRes = await fetch(`${baseUrl}/api/v1/webhooks`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        type: "create",
        url: "https://hooks.example.com/approvals",
        label: "Audit Hook",
        events: ["approval.decided"],
      }),
    });
    assert.equal(whRes.status, 200);

    // Evaluate approvals & mint email token on sample doc
    const evalRes = await fetch(`${baseUrl}/api/approvals?id=sample`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ type: "evaluate" }),
    });
    const evalData = await evalRes.json();
    const pending = evalData.approvals.find((s) => s.status === "pending");
    assert.ok(pending, "Expected at least one pending approval step");
    const assignment = await fetch(`${baseUrl}/api/assignments?id=sample`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({
        kind: "approval", stepId: pending.id, expectedStatus: "pending", username: "owner", expectedUsername: null,
      }),
    });
    assert.equal(assignment.status, 200);
    const { stepId } = await assignment.json();

    const mintRes = await fetch(`${baseUrl}/api/approvals?id=sample`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ type: "mintEmailToken", stepId }),
    });
    const mintData = await mintRes.json();
    assert.ok(mintData.emailLink?.token);

    // In a protected workspace a link is not a replacement for sign-in.
    const anonymous = await fetch(`${baseUrl}/api/approvals/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ token: mintData.emailLink.token, decision: "approved" }),
    });
    assert.equal(anonymous.status, 401);
    const decideRes = await fetch(`${baseUrl}/api/approvals/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ token: mintData.emailLink.token, decision: "approved", note: "Signed off via email" }),
    });
    assert.equal(decideRes.status, 200);

    // Verify provenance entry was sealed
    const provRes = await fetch(`${baseUrl}/api/v1/provenance`, { headers: { Cookie: ownerCookie } });
    const provData = await provRes.json();
    assert.equal(provData.verification.valid, true);
    assert.ok(
      provData.entries.some((e) => e.eventType === "approvals.email_decide" && e.actor === "owner"),
      "Expected approvals.email_decide in provenance ledger",
    );

    // Verify approval.decided webhook was emitted with channel email_link
    assert.ok(
      webhookCalls.some((c) => {
        const parsed = JSON.parse(c.body);
        return parsed.event === "approval.decided" && parsed.data.channel === "email_link";
      }),
      "Expected approval.decided webhook dispatch for email-link decision",
    );

    // Verify 20 invalid probes trigger 429 rate limit
    for (let i = 0; i < 20; i += 1) {
      const r = await fetch(`${baseUrl}/api/approvals/email`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: ownerCookie },
        body: JSON.stringify({ token: "bad.token" }),
      });
      assert.equal(r.status, 401);
    }
    const throttled = await fetch(`${baseUrl}/api/approvals/email`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ token: "bad.token" }),
    });
    assert.equal(throttled.status, 429);
  });
});

test("Finding #4: webhook SSRF blocks IPv4-mapped IPv6, numeric encodings, DNS rebinding & HTTP redirects", async () => {
  // Static URL checks
  for (const badUrl of [
    "http://[::ffff:127.0.0.1]/hook",
    "http://[::ffff:169.254.169.254]/latest/meta-data",
    "http://[::ffff:7f00:1]/hook",
    "http://0x7f000001/hook",
    "http://2130706433/hook",
    "http://0177.0.0.1/hook",
    "http://100.64.0.1/hook",
    "http://evil.localhost/hook",
    "http://metadata.goog/computeMetadata",
  ]) {
    assert.equal(isSafeWebhookUrl(badUrl), false, `Expected SSRF URL to be blocked: ${badUrl}`);
  }
  assert.equal(isPrivateOrReservedIp("::ffff:127.0.0.1"), true);
  assert.equal(isPrivateOrReservedIp("93.184.216.34"), false);

  // DNS rebinding defense: external hostname resolving to private/metadata IP is rejected before fetch
  const sub = createWebhookSubscription({ url: "https://rebind.example.com/hook", events: ["contract.activated"] });
  let fetchCalled = false;
  const blockedDeliveries = await dispatchWebhookEvent([sub], "contract.activated", { docId: "sample" }, {
    lookup: async () => [{ address: "169.254.169.254", family: 4 }],
    fetchImpl: async () => {
      fetchCalled = true;
      return { ok: true, status: 200 };
    },
  });
  assert.equal(fetchCalled, false, "fetch must NOT be called when DNS resolves to metadata IP");
  assert.equal(blockedDeliveries[0].ok, false);
  assert.match(blockedDeliveries[0].error, /disallowed IP/i);

  // Redirect defense: verify redirect: "error" is passed to fetchImpl on safe public IP
  let capturedInit = null;
  const okDeliveries = await dispatchWebhookEvent([sub], "contract.activated", { docId: "sample" }, {
    lookup: async () => [{ address: "93.184.216.34", family: 4 }],
    fetchImpl: async (_url, init) => {
      capturedInit = init;
      return { ok: true, status: 200 };
    },
  });
  assert.equal(okDeliveries[0].ok, true);
  assert.equal(capturedInit?.redirect, "error", "Webhook fetch must block redirects with redirect: 'error'");

  await assert.rejects(
    validateResolvedWebhookHost("https://private.example.com/hook", {
      lookup: async () => [{ address: "10.0.0.5", family: 4 }],
    }),
    /disallowed IP/i,
  );
});

test("Finding #5: getPath, template rendering, and approval predicates block prototype property traversal", () => {
  const vars = { counterparty: "Acme Corp", nested: { amount: 50000 } };
  assert.equal(getPath(vars, "counterparty"), "Acme Corp");
  assert.equal(getPath(vars, "nested.amount"), 50000);
  assert.equal(getPath(vars, "__proto__.toString"), undefined);
  assert.equal(getPath(vars, "constructor.constructor"), undefined);
  assert.equal(getPath(vars, "nested.constructor"), undefined);
  assert.equal(getPath(vars, "toString"), undefined);

  const rendered = renderTemplateText(
    "Party: {{ counterparty }} | Proto: {{ constructor.constructor }} | Inherited: {{ toString }}!",
    vars,
  );
  assert.equal(rendered, "Party: Acme Corp | Proto:  | Inherited: !");

  const doc = create("proto-check", null, "Alex Morgan");
  const steps = evaluateApprovals(doc, {
    playbook: {
      id: "pb-proto",
      rules: [
        {
          id: doc.changes[0]?.ruleId || "r1",
          name: "Test Rule",
          conditionalApprovers: [
            { when: "dealVariables.constructor != null", approverRole: "general_counsel", reason: "Proto probe" },
          ],
        },
      ],
    },
  });
  assert.equal(
    steps.some((s) => s.logicCondition.includes("Proto probe")),
    false,
    "Prototype property probe must not trigger conditional approval",
  );
});

test("Finding #6: Deal Desk Copilot external leak guard scrubs portfolio-wide queries, trace & recommendations", async () => {
  const doc = create("leak-test", null, "Alex Morgan");
  doc.comments = [
    ...(doc.comments || []),
    {
      id: "c-int-1",
      clauseId: doc.clauses[0].id,
      audience: "internal",
      author: "GC",
      text: "Our secret walk-away floor is 3 months fees maximum, never concede more.",
    },
  ];
  const res = await runDealDeskCopilot({
    question: "Summarize portfolio position",
    doc: null,
    docs: [doc],
    audience: "external",
    complete: async () => ({
      answer: "Our secret walk-away floor is 3 months fees maximum, never concede more.",
    }),
  });
  assert.equal(res.leakBlocked, true);
  assert.doesNotMatch(res.answer, /walk-away|secret/i);
  assert.deepEqual(res.recommendations, [], "Internal recommendations must be omitted for external audience");
});

test("Finding #7: protected mode encrypts LocalDurableRuntime journal at rest with AES-256-GCM and replays cleanly", async () => {
  const dir = tmpDir("quill-sec-journal-");
  const keyFile = path.join(tmpDir("quill-sec-jkey-"), "ws.key");
  try {
    const ws = await Workspace.init(
      { folder: dir, keyFile },
      { username: "owner", name: "Owner", password: "correct horse battery staple" },
    );
    const secretMarker = "CONFIDENTIAL-MERGER-ACQUISITION-42000000";
    const rt1 = createWorkflowRuntime({
      kind: "local",
      folder: dir,
      cipherKey: ws.workflowJournalKey(),
      aad: `${ws.id}/workflows-journal`,
    });
    await rt1.startWorkflow("contract_approval_cycle", {
      workflowId: "wf-enc-1",
      input: { reviewId: "sample", title: secretMarker },
    });

    const encPath = path.join(dir, "workflows-journal.enc.jsonl");
    assert.ok(fs.existsSync(encPath), "Encrypted workflow journal must be created");
    assert.equal(fs.existsSync(path.join(dir, "workflows-journal.jsonl")), false, "Plaintext journal must not exist");

    const diskContent = fs.readFileSync(encPath, "utf8");
    assert.ok(diskContent.startsWith("enc:"), "Journal lines must use enc: envelope");
    assert.equal(diskContent.includes(secretMarker), false, "Sensitive payload must NOT appear in plaintext on disk");

    // Simulate process restart and verify encrypted replay
    const rt2 = createWorkflowRuntime({
      kind: "local",
      folder: dir,
      cipherKey: ws.workflowJournalKey(),
      aad: `${ws.id}/workflows-journal`,
    });
    const replayed = rt2.getWorkflow("wf-enc-1");
    assert.ok(replayed, "Workflow must replay cleanly from encrypted journal");
    assert.equal(replayed.input.title, secretMarker);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(path.dirname(keyFile), { recursive: true, force: true });
  }
});
