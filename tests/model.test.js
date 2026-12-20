import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { checkOpenAI } from "../scripts/check-openai.js";
import { sample } from "../src/domain/review.js";
import { create } from "../src/server/state.js";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";
import {
  briefSchema,
  complete,
  DEFAULT_AI_MODEL,
  DEFAULT_AI_TIMEOUT_MS,
  fakeProvider,
  httpProvider,
  OPENAI_ENDPOINT,
  redact,
  resolveProvider,
  supportsTemperature,
  validateSchema,
} from "../src/domain/model.js";
import { briefSystem, PROMPT_VERSION } from "../src/domain/prompts.js";

const doc = { ...sample(), revision: 4 };

test("OpenAI check requires an exact synthetic response; configuration, substitutes and fallback never count", async () => {
  for (const provider of [null, fakeProvider(), httpProvider({ endpoint: "https://example.test" })])
    await assert.rejects(checkOpenAI(provider), /No request sent/);
  let count = 0;
  const provider = httpProvider({
    endpoint: OPENAI_ENDPOINT,
    key: "fixture-only",
    model: DEFAULT_AI_MODEL,
    async fetchImpl(url, request) {
      assert.equal(url, OPENAI_ENDPOINT);
      const input = JSON.parse(JSON.parse(request.body).messages[1].content);
      assert.deepEqual(input.history, []);
      assert.equal(input.spans.length, 1);
      const span = input.spans[0];
      assert.equal(span.title, "Example only");
      const answer = ++count === 1 ? span.quote : "Supplier must pay all taxes.";
      const content = JSON.stringify({ answer, citations: [span] });
      return Response.json({ choices: [{ message: { content } }] });
    },
  });
  await checkOpenAI(provider);
  await assert.rejects(checkOpenAI(provider), /not a successful check/);
  assert.equal(count, 2);
});

test("schema validation accepts cited JSON and rejects unstructured output", () => {
  const span = {
    answer: "The cap is in the cited paragraph.",
    citations: [{ clauseId: "p6", start: 0, end: 12, quote: "Each party’s" }],
  };
  assert.deepEqual(validateSchema(briefSchema, span), span);
  assert.throws(
    () => validateSchema(briefSchema, { text: "nope" }),
    /Missing|Invalid/,
  );
  assert.throws(() => validateSchema(briefSchema, "not json"), /JSON/);
});

test("fake provider cites retrieved spans and times out without leaking secrets", async () => {
  const input = JSON.stringify({
    question: "What is the liability cap?",
    spans: [
      {
        clauseId: "p6",
        start: 0,
        end: doc.clauses.find((c) => c.id === "p6").text.length,
        quote: doc.clauses.find((c) => c.id === "p6").text,
      },
    ],
  });
  const cited = await complete(
    fakeProvider(),
    { system: briefSystem, input, schema: briefSchema },
    { timeoutMs: 200 },
  );
  assert.equal(
    cited.citations[0].quote,
    doc.clauses.find((c) => c.id === "p6").text,
  );
  await assert.rejects(
    () =>
      complete(
        fakeProvider({ delayMs: 80 }),
        { system: briefSystem, input, schema: briefSchema },
        { timeoutMs: 10 },
      ),
    /timed out/,
  );
  assert.equal(
    redact("Bearer super-secret-key", ["super-secret-key"]),
    "Bearer [redacted]",
  );
  assert.equal(resolveProvider({}), null);
  assert.equal(resolveProvider({ QUILL_AI_PROVIDER: "fake" }).name, "fake");
  assert.equal(
    resolveProvider({
      QUILL_AI_KEY: "abc",
      QUILL_AI_ENDPOINT: "https://example.test",
    }).name,
    "configured",
  );
});

test("HTTP provider keeps the key on the request and redacts it from errors", async () => {
  const key = "live-test-key-not-real";
  let seen = "";
  const provider = httpProvider({
    endpoint: "https://example.test/v1/chat",
    key,
    model: "test-model",
    fetchImpl: async (_url, options) => {
      seen = options.headers.Authorization;
      return {
        ok: false,
        json: async () => ({ error: { message: `bad key ${key}` } }),
      };
    },
  });
  await assert.rejects(
    () =>
      complete(
        provider,
        { system: briefSystem, input: "{}", schema: briefSchema },
        { secrets: [key] },
      ),
    (error) => {
      assert.equal(seen, `Bearer ${key}`);
      assert.doesNotMatch(error.message, new RegExp(key));
      return true;
    },
  );
});

test("HTTP provider defaults to gpt-5.4 and handles reasoning-model temperature rules", async () => {
  assert.equal(DEFAULT_AI_MODEL, "gpt-5.4");
  assert.equal(DEFAULT_AI_TIMEOUT_MS, 30000);
  assert.equal(supportsTemperature("gpt-5.4"), true);
  assert.equal(supportsTemperature("gpt-5.4-mini"), true);
  assert.equal(supportsTemperature("gpt-5.4", "low"), false);
  assert.equal(supportsTemperature("gpt-5.6-luna"), false);
  assert.equal(supportsTemperature("gpt-5.6-luna", "none"), true);
  assert.equal(supportsTemperature("gpt-6-luna", "none"), true);
  assert.equal(supportsTemperature("gpt-6.1-sol"), false);
  assert.equal(supportsTemperature("gpt-6.2-astra"), false);
  assert.equal(supportsTemperature("gpt-6.2-astra", "none"), false);
  assert.equal(supportsTemperature("o3-mini"), false);

  const sent = [];
  const fetchImpl = async (_url, options) => {
    sent.push(JSON.parse(options.body));
    return {
      ok: true,
      json: async () => ({
        choices: [{ message: { content: JSON.stringify({ answer: "ok", citations: [] }) } }],
      }),
    };
  };

  await complete(
    httpProvider({ endpoint: "https://example.test/v1/chat", key: "k", model: DEFAULT_AI_MODEL, fetchImpl }),
    { system: briefSystem, input: "{}", schema: briefSchema },
  );
  await complete(
    httpProvider({ endpoint: "https://example.test/v1/chat", key: "k", model: "gpt-6.2-astra", fetchImpl }),
    { system: briefSystem, input: "{}", schema: briefSchema },
  );
  await complete(
    httpProvider({
      endpoint: "https://example.test/v1/chat",
      key: "k",
      model: "gpt-5.6-terra",
      reasoningEffort: "low",
      fetchImpl,
    }),
    { system: briefSystem, input: "{}", schema: briefSchema },
  );
  await complete(
    httpProvider({
      endpoint: "https://example.test/v1/chat",
      key: "k",
      model: "gpt-5.6-luna",
      reasoningEffort: "none",
      fetchImpl,
    }),
    { system: briefSystem, input: "{}", schema: briefSchema },
  );

  assert.equal(sent[0].model, "gpt-5.4");
  assert.equal(sent[0].temperature, 0);
  assert.equal("reasoning_effort" in sent[0], false);

  assert.equal(sent[1].model, "gpt-6.2-astra");
  assert.equal("temperature" in sent[1], false);
  assert.equal("reasoning_effort" in sent[1], false);

  assert.equal(sent[2].model, "gpt-5.6-terra");
  assert.equal("temperature" in sent[2], false);
  assert.equal(sent[2].reasoning_effort, "low");

  assert.equal(sent[3].model, "gpt-5.6-luna");
  assert.equal(sent[3].temperature, 0);
  assert.equal(sent[3].reasoning_effort, "none");
});

test("resolveProvider defaults to gpt-5.4 and forwards QUILL_AI_REASONING_EFFORT", async (t) => {
  const received = [];
  const server = http
    .createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      received.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { content: JSON.stringify({ answer: "ok", citations: [] }) } }],
        }),
      );
    })
    .listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => server.close());
  const endpoint = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;

  const def = resolveProvider({ QUILL_AI_KEY: "k", QUILL_AI_ENDPOINT: endpoint });
  await complete(def, { system: briefSystem, input: "{}", schema: briefSchema });

  const custom = resolveProvider({
    QUILL_AI_KEY: "k",
    QUILL_AI_ENDPOINT: endpoint,
    QUILL_AI_MODEL: "gpt-6.1-sol",
    QUILL_AI_REASONING_EFFORT: "medium",
  });
  await complete(custom, { system: briefSystem, input: "{}", schema: briefSchema });

  assert.equal(received[0].model, "gpt-5.4");
  assert.equal(received[0].temperature, 0);
  assert.equal(received[1].model, "gpt-6.1-sol");
  assert.equal("temperature" in received[1], false);
  assert.equal(received[1].reasoning_effort, "medium");
});

function options(t, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-ai-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
    ...extra,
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
  const request = (route, cookie, body) =>
    fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(cookie && { cookie }),
      },
      body: body && JSON.stringify(body),
    });
  const call = async (route, cookie, body, status = 200) => {
    const res = await request(route, cookie, body);
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  return { call, request };
}

test("OpenAI secret selects the fixed service, stays off until enabled and never crosses gateways", async (t) => {
  const env = { OPENAI_API_KEY: "test-only-credential", QUILL_AI_MODEL: "gpt-5.4" };
  const { call } = await serve(t, options(t, { env }));
  const status = await call("ai");
  assert.equal(status.enabled, false);
  assert.equal(status.provider, "configured");
  assert.equal(status.model, env.QUILL_AI_MODEL);
  assert.equal(status.service, "OpenAI");
  assert.equal(JSON.stringify(status).includes(env.OPENAI_API_KEY), false);
  assert.equal(resolveProvider({ ...env, QUILL_AI_ENDPOINT: "https://example.test" }), null);
  assert.equal(resolveProvider({ QUILL_AI_KEY: "gateway-only" }), null);
  const provider = resolveProvider({
    ...env,
    QUILL_AI_ENDPOINT: "https://example.test",
    QUILL_AI_KEY: "gateway-only",
  });
  assert.equal(provider.service, "Custom provider");
});

test("assist stays local when AI is off, cites with the fake provider, and never bumps revision", async (t) => {
  const config = options(t, {
    ai: { provider: fakeProvider(), timeoutMs: 40 },
  });
  const { call } = await serve(t, config);
  const before = await call("doc");
  const status = await call("ai");
  assert.equal(status.enabled, false);
  assert.equal(status.provider, "fake");
  assert.equal(status.promptVersion, PROMPT_VERSION);
  assert.equal(status.canConfigure, true);
  assert.ok(Array.isArray(status.usage));
  const local = await call("assist", null, {
    question: "What is the liability cap?",
  });
  assert.equal(local.generated, false);
  assert.equal(local.source, "local");
  assert.match(local.evidence[0].quote, /three \(3\) months/);
  await call("ai", null, { enabled: true });
  const cited = await call("assist", null, {
    question: "What is the liability cap?",
  });
  assert.equal(cited.generated, true);
  assert.equal(cited.promptVersion, PROMPT_VERSION);
  const clause = before.clauses.find(
    (c) => c.id === cited.evidence[0].clauseId,
  );
  assert.equal(
    clause.text.slice(cited.evidence[0].start, cited.evidence[0].end),
    cited.evidence[0].quote,
  );
  const refused = await call("assist", null, {
    question: "Is this liability cap market?",
  });
  assert.match(refused.message, /only quote/);
  assert.deepEqual(refused.evidence, []);
  assert.equal((await call("doc")).revision, before.revision);
});

test("invalid fake citations and timeouts fall back without changing the review", async (t) => {
  const config = options(t, {
    ai: { provider: fakeProvider({ mode: "invalid" }), timeoutMs: 30 },
  });
  const { call } = await serve(t, config);
  await call("ai", null, { enabled: true });
  const fallback = await call("assist", null, {
    question: "What is the liability cap?",
  });
  assert.equal(fallback.source, "fallback");
  assert.equal(fallback.generated, false);
  assert.match(fallback.evidence[0].quote, /three \(3\) months/);
  const timeoutConfig = options(t, {
    ai: { provider: fakeProvider({ delayMs: 80 }), timeoutMs: 15 },
  });
  const timed = await serve(t, timeoutConfig);
  await timed.call("ai", null, { enabled: true });
  const revision = (await timed.call("doc")).revision;
  const late = await timed.call("assist", null, {
    question: "When are invoices due?",
  });
  assert.equal(late.source, "fallback");
  assert.equal((await timed.call("doc")).revision, revision);
});

test("protected roles can ask Brief, only owners configure AI, and the activity log omits questions", async (t) => {
  const owner = {
    name: "Jamie Owner",
    username: "jamie",
    password: "long test passphrase",
  };
  const config = options(t, {
    protectedMode: true,
    ai: { provider: fakeProvider() },
  });
  await Workspace.init(config, owner);
  const { call, request } = await serve(t, config);
  const login = async (user) => {
    const res = await request("login", null, user);
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie").split(";")[0];
  };
  const admin = await login(owner);
  await call("access", admin, {
    type: "add",
    username: "sam",
    name: "Sam Editor",
    password: "reviewer test password",
    role: "reviewer",
  });
  await call("access", admin, {
    type: "add",
    username: "vic",
    name: "Vic Viewer",
    password: "viewer test password",
    role: "viewer",
  });
  const editor = await login({
    username: "sam",
    password: "reviewer test password",
  });
  const viewer = await login({
    username: "vic",
    password: "viewer test password",
  });
  await call("ai", editor, { enabled: true }, 403);
  await call("ai", viewer, { enabled: true }, 403);
  await call("ai", admin, { enabled: true });
  const asked = await call("assist", viewer, {
    question: "Who owns the deliverables?",
  });
  assert.equal(asked.generated, true);
  assert.match(asked.evidence[0].quote, /deliverables/);
  const { activity } = await call("access", admin);
  const assist = activity.find((entry) => entry.event === "AI assist");
  assert.equal(assist.actor, "vic");
  assert.equal(assist.documentId, "sample");
  assert.ok(
    activity.every(
      (entry) =>
        !/deliverables|Who owns|live-test-key/i.test(JSON.stringify(entry)),
    ),
  );
  const blob = fs.readFileSync(path.join(config.folder, "access.enc"));
  assert.ok(!blob.includes("Who owns the deliverables?"));
});

test("create() sample still loads for assist fixtures", () => {
  assert.equal(create("sample").clauses.find((c) => c.id === "p6").id, "p6");
});
