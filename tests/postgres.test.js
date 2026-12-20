import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { Workspace } from "../src/server/access.js";
import { openHandler } from "../src/server/server.js";
import { openPostgres } from "../src/server/postgres.js";
import { create } from "../src/server/state.js";

let databaseUrl = process.env.QUILL_TEST_DATABASE_URL;
const integration = databaseUrl ? test : test.skip;
if (databaseUrl) {
  const client = new Client({ connectionString: databaseUrl });
  const schema = "quill_test_" + randomUUID().replaceAll("-", "");
  test.before(async () => {
    await client.connect();
    await client.query(`CREATE SCHEMA ${schema}`);
    const url = new URL(databaseUrl);
    url.searchParams.set("options", `-c search_path=${schema}`);
    databaseUrl = url.href;
  });
  test.after(async () => {
    try {
      await client.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await client.end();
    }
  });
}

function workspace(t, protectedMode = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-pg-test-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "key"),
    databaseUrl,
    protectedMode,
    env: {},
  };
}

async function start(t, options) {
  const handler = await openHandler(options);
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await handler.dispose();
  });
  let cookie;
  return async (route, body, status = 200) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/${route}`, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
      body: body && JSON.stringify(body),
    });
    if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
    const data = await response.json();
    assert.equal(response.status, status, `${route}: ${data.error || response.status}`);
    return data;
  };
}

integration(
  "PostgreSQL migrates local data once, separates contract text and persists assistant history",
  async (t) => {
    const config = workspace(t);
    const disk = new Workspace(config);
    const doc = create("existing");
    disk.write(disk.docFile(doc.id), doc);
    disk.saveProject({ id: "deal", reviewIds: ["existing"], attachments: [{ id: "terms" }] });
    disk.saveAttachment({
      projectId: "deal",
      id: "terms",
      name: "Terms.txt",
      text: "Termination requires 60 days of notice.",
    });
    const call = await start(t, config);
    assert.equal((await call("doc?id=existing")).title, doc.title);
    const history = await call("assistant", {
      type: "ask",
      docId: "existing",
      scope: "document",
      question: "When do we pay?",
    });
    assert.ok(history.threads[0].turns[0].evidence.length);
    await call("action?id=existing", {
      author: "Alex",
      action: { type: "comment", clauseId: "p2", text: "Check this.", expectedRevision: 1 },
    });
    assert.equal(disk.load("existing").revision, 1, "source was not overwritten");
    assert.throws(() => new Workspace({ folder: config.folder }), /QUILL_DATABASE_URL/);
    const reopened = await start(t, config);
    assert.equal((await reopened("list")).length, 2);
    assert.equal((await reopened("doc?id=existing")).revision, 2);
    assert.deepEqual(await reopened("assistant"), history);
    const storage = await openPostgres(config, (s) => s.storage);
    t.after(() => storage.pool.end());
    await storage.transaction(async () => {
      assert.equal(
        storage.store.loadAttachment("deal", "terms").text,
        "Termination requires 60 days of notice.",
      );
      const result = await storage.tx.client.query(
        "SELECT metadata,object_id FROM quill_contracts WHERE contract_id='existing'",
      );
      const { metadata, object_id } = result.rows[0];
      assert.ok(!("clauses" in JSON.parse(metadata)));
      assert.deepEqual(
        JSON.parse(fs.readFileSync(path.join(config.folder, "objects", object_id))).clauses,
        doc.clauses,
      );
    });
  },
);

integration(
  "an interrupted import retries with the original identity on either side of commit",
  async (t) => {
    const config = workspace(t);
    const marker = path.join(config.folder, ".quill-postgres");
    const pending = marker + ".pending";
    await assert.rejects(
      openPostgres(config, (store) => {
        store.writeCollection("vendors", [{ id: "rolled-back" }]);
        throw new Error("import interrupted");
      }),
      /import interrupted/,
    );
    assert.throws(() => new Workspace({ folder: config.folder }), /QUILL_DATABASE_URL/);
    const tenant = fs.readFileSync(pending, "utf8");
    const first = await openPostgres(config, (store) => {
      assert.equal(store.storage.tenantId, tenant);
      assert.deepEqual(store.readCollection("vendors", []), []);
      store.writeCollection("vendors", [{ id: "committed" }]);
      return store.storage;
    });
    await first.pool.end();
    // Simulate a crash after COMMIT but before finalizing the workspace marker.
    fs.renameSync(marker, pending);
    const resumed = await openPostgres(config, (store) => {
      assert.deepEqual(store.readCollection("vendors"), [{ id: "committed" }]);
      return store.storage;
    });
    await resumed.pool.end();
    assert.equal(fs.readFileSync(marker, "utf8"), tenant);
    assert.equal(fs.existsSync(pending), false);
  },
);

integration("RLS, atomic rollback and stale revision checks survive concurrent processes", async (t) => {
  const config = workspace(t);
  const a = await start(t, config);
  const b = await start(t, config);
  const other = await start(t, workspace(t));
  const write = {
    author: "Alex",
    action: { type: "comment", clauseId: "p2", text: "Check this.", expectedRevision: 1 },
  };
  const results = await Promise.allSettled([a("action", write), b("action", write)]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.match(results.find((r) => r.status === "rejected").reason.message, /Another reviewer/);
  assert.equal((await other("doc")).revision, 1);
  const storage = await openPostgres(config, (s) => s.storage);
  t.after(() => storage.pool.end());
  await assert.rejects(
    storage.transaction(async () => {
      storage.store.writeCollection("vendors", [{ id: "should-rollback" }]);
      await storage.tx.runtime.startWorkflow("guided_intake_session", { workflowId: "aborted" });
      throw new Error("rollback");
    }),
    /rollback/,
  );
  await storage.transaction(async () => {
    assert.equal(storage.store.readCollection("vendors", null), null);
    assert.equal(storage.tx.runtime.getWorkflow("aborted"), null);
    const tenants = await storage.tx.client.query("SELECT tenant_id FROM quill_tenants");
    assert.deepEqual(tenants.rows, [{ tenant_id: storage.tenantId }]);
    await storage.tx.runtime.startWorkflow("guided_intake_session", { workflowId: "saved" });
  });
  const reopened = await start(t, config);
  assert.equal((await reopened("workflows/runtime")).workflows[0].workflowId, "saved");
  const unscoped = await storage.pool.query("SELECT count(*) FROM quill_contracts");
  assert.equal(unscoped.rows[0].count, "0");
});

integration(
  "encrypted tenant imports accounts, protects objects, and persists changes on restart",
  async (t) => {
    const config = workspace(t, true);
    const owner = { username: "jamie", name: "Jamie Owner", password: "only for this temporary test" };
    await Workspace.init(config, owner);
    const a = await start(t, config);
    await a("doc", null, 401);
    await a("login", owner);
    const doc = await a("doc");
    await a("access", { type: "retention", days: 90 });
    const b = await start(t, config);
    await b("login", owner);
    assert.equal((await b("access")).days, 90);
    const objects = path.join(config.folder, "objects");
    const files = fs.readdirSync(objects);
    assert.ok(files.length > 0);
    for (const file of files) assert.ok(!fs.readFileSync(path.join(objects, file)).includes(doc.title));
  },
);

integration("seeded approvals and obligations round-trip as business records", async (t) => {
  const opts = { ...workspace(t), demo: true };
  const a = await start(t, opts);
  const list = await a("list");
  assert.ok(list.length >= 15);
  assert.ok(list.some((d) => d.hasReturn));
  const { obligations } = await a("v1/obligations");
  assert.ok(obligations.length);
  const { columns } = await a("approvals/board");
  assert.ok(columns.some((c) => c.pendingCount));
  const b = await start(t, opts);
  assert.deepEqual(await b("list"), list);
  assert.deepEqual((await b("v1/obligations")).obligations, obligations);
  const { notifications, unread } = await b("notifications");
  assert.ok(unread > 0);
  await b("notifications", { type: "read", id: notifications[0].id });
  assert.equal((await a("notifications")).unread, unread - 1);
});

integration(
  "matter restrictions apply to HTTP reads, aggregate queues and previous conversations",
  async (t) => {
    const config = workspace(t, true);
    const owner = { username: "owner", name: "Matter Owner", password: "temporary owner test" };
    const reviewer = {
      username: "reviewer",
      name: "Matter Reviewer",
      password: "temporary reviewer test",
      role: "reviewer",
    };
    await Workspace.init(config, owner);
    const admin = await start(t, config);
    await admin("login", owner);
    await admin("access", { type: "add", ...reviewer });
    const doc = await admin("action", { action: { type: "sample" } });
    const call = await start(t, config);
    await call("login", reviewer);
    await call(`doc?id=${doc.id}`);
    await call("assistant", {
      type: "ask",
      docId: doc.id,
      scope: "document",
      question: "When are invoices due?",
    });
    await admin("matter-access", { docId: doc.id, restricted: true, grants: [] });
    await call(`doc?id=${doc.id}`, null, 404);
    assert.equal((await call("list")).length, 1);
    assert.equal((await call("portfolio")).riskMap.totalContracts, 1);
    assert.equal((await call("assistant")).threads.length, 0);
    for (const route of ["approvals/board", "approvals?id=sample"]) {
      assert.deepEqual((await call(route)).runtime, { kind: "postgres", durable: true });
      assert.ok("workflowCount" in (await admin(route)).runtime);
    }
    await admin("matter-access", { docId: doc.id, restricted: true, grants: [reviewer.username] });
    assert.equal((await call("assistant")).threads.length, 1);
    assert.equal((await call("list")).length, 2);
    assert.ok("workflowCount" in (await call("approvals/board")).runtime);
    await call(`approvals?id=${doc.id}`, { type: "mintEmailToken", stepId: "unused" }, 403);
  },
);
