import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";

const owner = { name: "Jamie Owner", username: "jamie", password: "long test passphrase" };

function options(t, protectedMode = true) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode,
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
      headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
      body: body && JSON.stringify(body),
    });
  const call = async (route, cookie, body, status = 200) => {
    const res = await request(route, cookie, body);
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  const login = async (user = owner) => {
    const res = await request("login", null, user);
    assert.equal(res.status, 200);
    const cookie = res.headers.get("set-cookie");
    assert.match(cookie, /HttpOnly; SameSite=Strict/);
    return cookie.split(";")[0];
  };
  const act = (cookie, action, status) => call("action", cookie, { action, author: "Demo author" }, status);
  return { request, call, login, act };
}

test("demo keeps name labels, history, presence and plain local JSON", async (t) => {
  const config = options(t, false);
  const { request, call, act } = await serve(t, config);
  assert.deepEqual(await call("session"), { protectedMode: false, role: "owner", name: null });
  const doc = await act(null, { type: "comment", clauseId: "p2", text: "Demo comment", expectedRevision: 1 });
  assert.equal(doc.comments[0].author, "Demo author");
  assert.ok((await call("version?revision=1")).length);
  assert.equal(JSON.parse(fs.readFileSync(path.join(config.folder, "sample.json"))).revision, 2);
  const stream = await request("events?name=Jess");
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /Jess/);
  await reader.cancel();
});

test("CLI initializes once, stores account metadata and data encrypted, refuses mixed modes and wrong key", async (t) => {
  const config = options(t);
  assert.throws(() => createHandler(config), /--init/);
  const init = () =>
    spawnSync(process.execPath, ["server.js", "--init", owner.username, owner.name], {
      encoding: "utf8",
      input: owner.password + "\n",
      env: { ...process.env, QUILL_DATA: config.folder, QUILL_KEY_FILE: config.keyFile },
    });
  const result = init();
  assert.equal(result.status, 0, result.stderr);
  assert.ok(!result.stdout.includes(owner.password));
  assert.notEqual(init().status, 0);
  assert.throws(() => createHandler({ ...config, protectedMode: false }), /Protected workspace/);
  const { call, login, act } = await serve(t, config);
  for (const route of ["doc", "list", "policies", "playbooks", "events", "version", "access", "ai"])
    await call(route, null, null, 401);
  await act(null, { type: "sample" }, 401);
  await call("login", null, { ...owner, password: "incorrect password" }, 401);
  const cookie = await login();
  assert.equal((await call("session", cookie)).name, owner.name);
  const doc = await call("doc", cookie);
  for (const file of fs.readdirSync(config.folder)) {
    const data = fs.readFileSync(path.join(config.folder, file));
    for (const s of [owner.name, owner.password, owner.username, doc.title, cookie.split("=")[1]])
      assert.ok(!data.includes(s));
  }
  assert.equal(fs.statSync(config.keyFile).size, 32);
  const other = options(t);
  await Workspace.init(other, owner);
  assert.throws(() => createHandler({ ...config, keyFile: other.keyFile }));
  const otherServer = await serve(t, other);
  await otherServer.call("list", cookie, null, 401);
  const restarted = await serve(t, config);
  await restarted.call("doc", cookie, null, 401);
  assert.equal((await restarted.call("doc", await restarted.login())).title, doc.title);
});

test("account roles govern writes, versions, SSE, policies, retention and activity", async (t) => {
  let now = Date.now();
  const config = { ...options(t), now: () => now };
  await Workspace.init(config, owner);
  const { request, call, login, act } = await serve(t, config);
  const admin = await login();
  const manage = (body) => call("access", admin, body);
  const reviewer = {
    username: "sam",
    password: "reviewer test password",
    name: "Sam Editor",
    role: "reviewer",
  };
  await manage({ type: "add", ...reviewer });
  const editor = await login(reviewer);
  await call("access", editor, { type: "retention", days: 1 }, 403);
  assert.deepEqual(await call("access", editor), { days: 0 });
  for (const type of ["approve", "rename", "policy", "newOperation"])
    await act(editor, { type, expectedRevision: 1 }, 403);
  const stream = await request("events?name=Demo", editor);
  const reader = stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /\["Sam Editor"\]/);
  const doc = await act(editor, { type: "comment", clauseId: "p2", text: "Internal", expectedRevision: 1 });
  assert.equal(doc.comments[0].author, reviewer.name);
  assert.equal(doc.versions.at(-1).author, reviewer.name);
  assert.match(new TextDecoder().decode((await reader.read()).value), /update\ndata: 2/);
  await act(editor, { type: "comment", expectedRevision: 1 }, 409);
  await act(admin, { type: "policy", expectedRevision: 2, name: "Standard", settings: doc.settings });
  await act(editor, { type: "round", mode: "clean", expectedRevision: 3, name: "Round 1" });
  const [summary] = await call("list", editor);
  assert.equal(summary.matter, doc.matter);
  assert.equal(summary.owner, doc.owner);
  assert.equal(summary.lastRound, "Round 1");
  const copy = await act(editor, { type: "sample" });
  await call(`action?id=${copy.id}`, admin, {
    action: { type: "policy", expectedRevision: 1, name: "Another", settings: copy.settings },
  });
  const policies = await call("policies", editor);
  assert.equal(policies.length, 2);
  assert.equal(policies[0].author, owner.name);
  assert.equal(policies[0].version, 1);
  await manage({ type: "role", username: reviewer.username, role: "viewer" });
  // The policy and round were both saved before the account was revoked.
  let pending = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    pending += new TextDecoder().decode(value);
  }
  assert.match(pending, /update\ndata: 4/);
  await call("doc", editor, null, 401);
  const viewer = await login(reviewer);
  assert.equal((await call("doc", viewer)).comments[0].text, "Internal");
  for (const type of ["comment", "import", "sample", "run", "native", "approve", "round"])
    await act(viewer, { type }, 403);
  await manage({ type: "role", username: reviewer.username, role: "disabled" });
  await call("doc", viewer, null, 401);
  await call("login", null, reviewer, 401);
  const { activity, users } = await manage({ type: "retention", days: 2 });
  assert.ok(users.every((u) => !u.salt && !u.digest));
  assert.ok(activity.some((a) => a.actor === "sam" && a.event === "comment · v2"));
  now += 3 * 86400_000;
  await call("doc", admin, null, 401);
  const fresh = await login();
  await call("access", fresh, { type: "retention", days: 2 });
  await call(`doc?id=${copy.id}`, fresh, null, 404);
  assert.deepEqual(await call("policies", fresh), []);
  assert.equal((await call("doc", fresh)).revision, 1);
  await call("logout", fresh, {});
  await call("doc", fresh, null, 401);
});
