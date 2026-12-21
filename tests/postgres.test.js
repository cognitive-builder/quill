import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { Client } from "pg";
import { fakeProvider } from "../src/domain/model.js";
import { Workspace } from "../src/server/access.js";
import { openHandler } from "../src/server/server.js";
import { openPostgres } from "../src/server/postgres.js";
import { processNotifications } from "../src/server/notifications.js";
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
  const call = async (route, body, status = 200) => {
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
  return Object.assign(call, { server });
}

// The second operation must commit *before* the first one can finish.
// A time limit detects a held lock; no sleep is needed to order the events.
async function bounded(promise) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Error("Concurrent work was blocked")), 5000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function pauseNext(operation) {
  let intercept;
  return {
    async run(input) {
      const wait = intercept;
      intercept = null;
      if (wait) await wait();
      return operation(input);
    },
    async during(slowRequest, parallel, fail = false) {
      const entered = Promise.withResolvers();
      const release = Promise.withResolvers();
      intercept = async () => {
        entered.resolve();
        await release.promise;
        if (fail) throw Error("Simulated provider failure");
      };
      const request = slowRequest();
      try {
        await bounded(Promise.race([
          entered.promise.then(parallel),
          request.then(() => assert.fail("Request did not wait for the external operation")),
        ]));
      } finally {
        release.resolve();
      }
      return request;
    },
  };
}

function pauseAll(operation) {
  let gate = null;
  let entered = 0;
  const waiters = [];
  return {
    async run(input) {
      if (gate) {
        entered += 1;
        for (const waiter of waiters) waiter();
        await gate.promise;
      }
      return operation(input);
    },
    start() {
      entered = 0;
      gate = Promise.withResolvers();
    },
    waitFor(count) {
      return bounded(new Promise((resolve) => {
        const check = () => {
          if (entered >= count) resolve();
        };
        waiters.push(check);
        check();
      }));
    },
    release() {
      gate.resolve();
      gate = null;
    },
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
    const expected = structuredClone(history);
    for (const span of expected.threads[0].turns[0].evidence) {
      assert.equal(span.revision, 1);
      assert.equal(span.pendingStatus, "proposed");
      delete span.pendingStatus;
      span.currentRevision = 2;
    }
    assert.deepEqual(await reopened("assistant"), expected, "only the live revision warning may change");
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

integration("only a clean read may release a client, and resumption sees a fresh catalog", async (t) => {
  const config = workspace(t);
  await start(t, config);
  const storage = await openPostgres(config, (s) => s.storage);
  t.after(() => storage.pool.end());
  const { store } = storage;
  const profile = { lazyRuntime: true, recordsOnly: ["ai.settings"] };
  await storage.transaction(async () => {
    assert.equal(storage.tx.runtime, undefined);
    assert.equal(store.has("sample"), false);
    assert.throws(() => store.readCollection("obligations", []), /not loaded/);
    assert.equal(store.aiEnabled(), false);
    await storage.outsideTransaction(async () => {
      assert.equal(storage.tx, null);
      assert.equal(storage.pool.idleCount, storage.pool.totalCount);
      await storage.transaction(() => store.setAi(null, true), profile);
    });
    assert.equal(store.aiEnabled(), true);
  }, profile);
  let delivered = false;
  await assert.rejects(storage.transaction(async () => {
    store.setAi(null, false);
    store.afterCommit(() => { delivered = true; });
    await storage.outsideTransaction(() => assert.fail("Pending writes must not be discarded"));
  }, profile), /pending work/);
  assert.equal(delivered, false);
  await storage.transaction(() => assert.equal(store.aiEnabled(), true));
});

integration("a partial upload does not serialize the workspace or bypass route limits", async (t) => {
  const call = await start(t, workspace(t));
  const accepted = once(call.server, "request");
  const upload = http.request({
    hostname: "127.0.0.1", port: call.server.address().port, path: "/api/ai", method: "POST",
    headers: { "Content-Type": "application/json" },
  });
  const done = once(upload, "response");
  upload.write('{"enabled":');
  await accepted;
  try {
    assert.equal((await bounded(call("doc"))).revision, 1);
  } finally {
    upload.end("true}");
  }
  const [response] = await done;
  response.resume();
  assert.equal(response.statusCode, 200);
  await call("ai", { enabled: false, extra: "x".repeat(4096) }, 413);
  assert.equal((await call("ai")).enabled, true);
});

integration("slow answers cannot overwrite edits, conversations, AI settings or revoked access", async (t) => {
  const config = workspace(t, true);
  const provider = pauseNext(fakeProvider().complete);
  config.ai = { provider: { complete: provider.run }, timeoutMs: 15000 };
  const owner = { username: "admin", name: "Workspace owner", password: "temporary owner phrase" };
  const reviewer = { username: "sam", name: "Sam", role: "reviewer", password: "temporary reviewer phrase" };
  await Workspace.init(config, owner);
  const admin = await start(t, config);
  await admin("login", owner);
  await admin("access", { type: "add", ...reviewer });
  await admin("ai", { enabled: true });
  const user = await start(t, config);
  await user("login", reviewer);
  const { id } = await user("action", { action: { type: "sample" } });
  const ask = { type: "ask", docId: id, scope: "document", question: "When are invoices due?" };
  const edit = { action: { type: "comment", clauseId: "p2", text: "Check this.", expectedRevision: 1 } };

  const stale = await provider.during(
    () => user("assistant", ask, 409),
    async () => assert.equal((await user(`action?id=${id}`, edit)).revision, 2),
  );
  assert.match(stale.error, /source changed/i);
  const revoked = await provider.during(
    () => user("assistant", ask, 409),
    () => admin("matter-access", { docId: id, restricted: true, grants: [] }),
    true, // Even an otherwise valid local fallback must recheck the ACL.
  );
  assert.match(revoked.error, /access changed/i);
  await user(`doc?id=${id}`, null, 404);
  await admin("matter-access", { docId: id, restricted: false });
  assert.deepEqual((await user("assistant")).threads, []);

  const answer = await provider.during(() => user("assistant", ask), () => admin("action", edit));
  const [thread] = answer.threads;
  assert.equal(thread.turns[0].source, "ai", "an unrelated edit should not invalidate an answer");
  const followUp = { ...ask, threadId: thread.id };
  const conflict = await provider.during(
    () => user("assistant", followUp, 409),
    () => user("assistant", followUp),
  );
  assert.match(conflict.error, /conversation changed/i);
  assert.equal((await user("assistant")).threads[0].turns.length, 2);

  const disabled = await provider.during(
    () => user("assistant", ask),
    () => admin("ai", { enabled: false }),
  );
  assert.equal(disabled.threads[0].turns[0].source, "local");
  await admin("ai", { enabled: true });
  await provider.during(
    () => user("assistant", ask, 401),
    () => admin("access", { type: "role", username: reviewer.username, role: "viewer" }),
  );
  await user("login", reviewer);
  assert.deepEqual(await user("assistant"), disabled);
});

integration("first pass rechecks attached context and metadata even when the revision is unchanged", async (t) => {
  const provider = pauseNext(fakeProvider().complete);
  const config = { ...workspace(t), ai: { provider: { complete: provider.run }, timeoutMs: 15000 } };
  const a = await start(t, config);
  const b = await start(t, config);
  await a("ai", { enabled: true });
  const { project } = await a("projects", { type: "create", name: "Test deal", reviewId: "sample" });
  const { revision, settings } = await a("doc");
  const review = (status) => a("first-pass", { author: "Sam", expectedRevision: revision, settings }, status);
  await provider.during(() => review(409), () => b("projects", {
    type: "attach", projectId: project.id, name: "terms.txt", text: "Pay invoices within 45 days.",
  }), true);
  await provider.during(() => review(409), () => b("lifecycle", { businessUnitId: "bu-assessment-platforms" }));
  await provider.during(() => review(409), () => b("ai", { enabled: false }));
  assert.equal((await a("doc")).revision, revision);
  assert.deepEqual((await a("ai")).usage, []);
  await b("ai", { enabled: true });
  const updated = await review(200);
  assert.equal(updated.revision, revision + 1);
  assert.ok(updated.changes.some((change) => change.source === "ai"));
});

integration("paused AI routes leave the tenant free for another request", async (t) => {
  const provider = pauseNext(fakeProvider().complete);
  const config = { ...workspace(t), ai: { provider: { complete: provider.run }, timeoutMs: 15000 } };
  const call = await start(t, config);
  await call("ai", { enabled: true });
  const sample = await call("doc");
  await call("action", {
    author: "Sam",
    action: {
      type: "comment", clauseId: "p6", text: "Track this.", audience: "internal", expectedRevision: sample.revision,
    },
  });
  const noted = await call("doc");
  const concurrentRead = async () => assert.equal((await call("doc")).revision, noted.revision);
  const playbook = {
    name: "Payment window",
    kind: "custom",
    rules: [{
      id: "pb:pay-window",
      name: "Payment window",
      instruction: "Invoices should be payable in thirty days.",
      preferred: "thirty (30) days",
      fallback: "twenty (20) days",
      unacceptable: ["fifteen (15) days"],
      priority: "High",
      escalation: "Ask finance.",
    }],
  };

  await provider.during(
    () => call("assist", { question: "When are invoices due?" }),
    concurrentRead,
  );
  await provider.during(
    () => call("comment-draft", { clauseId: "p6", style: "internal" }),
    concurrentRead,
  );
  await provider.during(
    () => call("playbooks/generate", {
      text: noted.clauses.map((clause) => clause.text).join("\n"),
      name: "Sample draft",
    }),
    concurrentRead,
  );
  await provider.during(
    () => call("copilot", { docId: "sample", question: "What is the liability cap?" }),
    concurrentRead,
  );
  await provider.during(
    () => call("first-pass", {
      author: "Sam",
      expectedRevision: noted.revision,
      settings: { ...noted.settings, playbook },
    }),
    async () => assert.equal((await call("list")).length, 1),
  );
  const reviewed = await call("doc");
  await provider.during(
    () => call("action", {
      author: "Sam",
      action: { type: "redlines", source: "tracked", expectedRevision: reviewed.revision },
    }),
    async () => assert.equal((await call("doc")).id, "sample"),
  );
  const rewrittenFrom = await call("doc");
  const stale = await provider.during(
    () => call("action", {
      author: "Sam",
      action: {
        type: "rewrite", clauseId: "p7", instruction: "Make this mutual", expectedRevision: rewrittenFrom.revision,
      },
    }, 409),
    async () => {
      const current = await call("doc");
      await call("action", {
        author: "Sam",
        action: {
          type: "comment", clauseId: "p2", text: "Nearby edit.", expectedRevision: current.revision,
        },
      });
    },
  );
  assert.match(stale.error, /updated this document/i);
});

integration("overlapping provider calls do not serialize the tenant", async (t) => {
  const provider = pauseAll(fakeProvider().complete);
  const config = { ...workspace(t), ai: { provider: { complete: provider.run }, timeoutMs: 15000 } };
  const call = await start(t, config);
  await call("ai", { enabled: true });
  provider.start();
  const assistant = call("assistant", {
    type: "ask", docId: "sample", scope: "document", question: "When are invoices due?",
  });
  const assist = call("assist", { question: "What is the liability cap?" });
  try {
    await provider.waitFor(2);
    assert.equal((await call("list")).length, 1);
  } finally {
    provider.release();
  }
  const [thread, brief] = await Promise.all([assistant, assist]);
  assert.equal(thread.threads[0].turns[0].source, "ai");
  assert.equal(brief.source, "ai");
});

integration("re-extracting demo renewals keeps named owners on PostgreSQL", async (t) => {
  const call = await start(t, { ...workspace(t), demo: true });
  assert.equal((await call("list")).length, 25);
  const { obligations } = await call("v1/obligations");
  const notices = obligations.filter((item) => item.category === "renewal");
  assert.equal(notices.length, 7);
  for (const item of notices) {
    const { extracted } = await call("v1/obligations", { type: "extract", docId: item.docId });
    const renewed = extracted.find((row) => row.id === item.id);
    assert.equal(renewed.owner, item.owner);
    assert.equal(renewed.dueDate, item.dueDate);
  }
});

integration("webhooks observe committed changes and slow delivery does not lose a concurrent receipt", async (t) => {
  const webhook = pauseNext(() => ({ ok: true, status: 202 }));
  const config = { ...workspace(t), webhookDeliver: webhook.run };
  const call = await start(t, config);
  await call("v1/webhooks", {
    type: "create", url: "https://hooks.example.com/review", events: ["review.state_changed"],
  });
  const sendTest = () => call("v1/webhooks", { type: "test" });
  await webhook.during(() => call("lifecycle", { to: "internal_review" }), async () => {
    assert.equal((await call("lifecycle")).lifecycle.state, "internal_review");
    await sendTest();
  });
  const { deliveries } = await webhook.during(sendTest, () => call("doc"));
  assert.equal(deliveries[0].statusCode, 202);
  const { recentDeliveries } = await call("v1/webhooks");
  assert.equal(new Set(recentDeliveries.map((row) => row.id)).size, 3);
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

integration("lists, reminders and citation warnings skip version objects, with a safe fallback for older reviews", async (t) => {
  const config = { ...workspace(t), demo: true };
  const call = await start(t, config);
  const storage = await openPostgres(config, (s) => s.storage);
  t.after(() => storage.pool.end());
  const read = fs.readFileSync;
  const bodies = [];
  t.mock.method(fs, "readFileSync", (file, ...args) => {
    if (typeof file === "string" && path.dirname(file) === storage.objects) bodies.push(path.basename(file));
    return read(file, ...args);
  });

  const list = await call("list");
  assert.equal(list.length, 25);
  await call("policies");
  const books = await call("playbooks");
  const payment = books.find((book) => book.id === "starter:msa")?.history?.rules?.payment;
  assert.equal(payment?.hasHistory, true);
  assert.equal(typeof payment?.offStandardPct, "number");
  await storage.transaction(() => processNotifications(storage.tx.client, storage.tenantId, storage.store));
  assert.ok((await call("notifications")).unread > 0);
  assert.deepEqual(bodies, []);

  await call("assistant", {
    type: "ask", scope: "portfolio", docId: "sample", question: "Which contracts renew automatically?",
  });
  bodies.length = 0;
  const { threads } = await call("assistant");
  const voice = threads[0].turns[0].evidence.find((c) => c.docId === "demo-voice");
  assert.equal(voice.pendingStatus, undefined);
  assert.match(voice.quote, /60 days/);
  assert.deepEqual(bodies, [], "displaying history must not read every cited contract body");

  const item = list.find((r) => r.hasReturn);
  const object = await storage.transaction(async () => {
    const { rows: [row] } = await storage.tx.client.query(
      "SELECT object_id, metadata FROM quill_contracts WHERE contract_id=$1", [item.id],
    );
    const metadata = JSON.parse(row.metadata);
    delete metadata.indexFields;
    await storage.tx.client.query("UPDATE quill_contracts SET metadata=$1 WHERE contract_id=$2",
      [Buffer.from(JSON.stringify(metadata)), item.id]);
    return row.object_id;
  });
  assert.deepEqual((await call("list")).find((r) => r.id === item.id), item);
  assert.deepEqual(bodies, [object], "only the older review needs a body read");

  const doc = await call(`doc?id=${item.id}`);
  assert.equal(doc.indexFields, undefined);
  assert.equal(doc.rounds.at(-1).name, item.lastRound);
  await call(`action?id=${item.id}`, {
    author: "Alex", action: { type: "comment", expectedRevision: doc.revision,
      clauseId: doc.clauses.find((c) => c.kind === "p").id, text: "Version check" },
  });
  bodies.length = 0;
  const saved = (await call("list")).find((r) => r.id === item.id);
  assert.equal(saved.revision, item.revision + 1);
  assert.equal(saved.createdAt, item.createdAt);
  assert.notEqual(saved.versionAt, item.versionAt);
  assert.equal(saved.hasReturn, true);
  assert.deepEqual(bodies, [], "an ordinary save refreshed the projection");
});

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

  const storage = await openPostgres(opts, (s) => s.storage);
  t.after(() => storage.pool.end());
  const versions = () => storage.transaction(async () => {
    const { rows } = await storage.tx.client.query(
      "SELECT obligation_id, xmin::text AS version FROM quill_obligations ORDER BY ordinal",
    );
    return new Map(rows.map((r) => [r.obligation_id, r.version]));
  });
  const before = await versions();
  assert.ok(before.size > 1);
  const [item] = obligations;
  await b("v1/obligations", { type: "update", obligationId: item.id, status: "completed" });
  const after = await versions();
  assert.deepEqual([...after].filter(([id, version]) => before.get(id) !== version).map(([id]) => id), [item.id]);
  assert.deepEqual([...after.keys()], [...before.keys()]);
  const { contract } = await a(`v1/contracts/${item.docId}`);
  assert.equal(contract.obligations.find((o) => o.id === item.id).status, "completed");
  await assert.rejects(storage.transaction(() =>
    storage.store.writeCollection("obligations", [...obligations, item])), /Duplicate obligation/);
  assert.deepEqual(await versions(), after);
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
    await admin(`action?id=${doc.id}`, {
      action: { type: "policy", expectedRevision: doc.revision, name: "Restricted policy", settings: {} },
    });
    const call = await start(t, config);
    await call("login", reviewer);
    await call(`doc?id=${doc.id}`);
    assert.equal((await call("policies"))[0].name, "Restricted policy");
    await call("assistant", {
      type: "ask",
      docId: doc.id,
      scope: "document",
      question: "When are invoices due?",
    });
    await admin("matter-access", { docId: doc.id, restricted: true, grants: [] });
    await call(`doc?id=${doc.id}`, null, 404);
    assert.equal((await call("list")).length, 1);
    assert.deepEqual(await call("policies"), []);
    const restrictedPortfolio = await call("portfolio");
    assert.equal(restrictedPortfolio.riskMap.totalContracts, 1);
    assert.ok(restrictedPortfolio.horizon?.queues, "Restricted portfolio reads must load obligations for the morning brief");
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

integration("assignment, decisions and reminders follow accounts across processes, never display names", async (t) => {
  const config = workspace(t, true);
  const owner = { username: "admin", name: "Workspace owner", password: "test owner passphrase" };
  const reviewer = { username: "alex.one", role: "reviewer", name: "Alex Lee", password: "test reviewer passphrase" };
  const other = { ...reviewer, username: "alex.two" };
  await Workspace.init(config, owner);
  const admin = await start(t, config);
  await admin("login", owner);
  const inferred = await admin("lifecycle?id=sample");
  assert.equal(inferred.vendorSource, "inferred");
  const samplePortfolio = await admin("portfolio");
  const samplePoint = samplePortfolio.riskMap.points[0];
  assert.ok(samplePortfolio.horizon?.queues, "Aggregate portfolio reads must load obligations for the morning brief");
  assert.equal(samplePoint.vendorId, inferred.vendor.id);
  assert.equal(samplePoint.vendorSource, "inferred");
  const unit = { businessUnitId: "bu-assessment-platforms", verifiedMetadata: true };
  assert.equal((await admin("lifecycle?id=sample", unit)).gate.verifiedMetadata, false);
  assert.equal((await admin("lifecycle?id=sample", { vendorId: inferred.vendor.id })).gate.verifiedMetadata, true);
  assert.equal((await admin("lifecycle?id=sample", { vendorId: null })).gate.verifiedMetadata, false);
  for (const user of [reviewer, other]) await admin("access", { type: "add", ...user });
  const user = await start(t, config);
  const second = await start(t, config);
  await user("login", reviewer);
  await second("login", other);
  const { id, ownerUsername } = await user("action", { action: { type: "sample" } });
  assert.equal(ownerUsername, reviewer.username);
  const route = `approvals?id=${id}`;
  const assign = `assignments?id=${id}`;
  const obs = `v1/obligations?docId=${id}`;
  const setMatter = { kind: "matter", username: other.username, expectedUsername: reviewer.username };
  await second(assign, setMatter, 403);
  await admin(assign, setMatter);
  await admin(assign, setMatter, 409);
  assert.equal((await user("list")).find((d) => d.id === id).ownerUsername, other.username);
  const preview = await admin(route);
  assert.deepEqual(preview.accounts.map((u) => u.username), ["admin", "alex.one", "alex.two"]);
  assert.deepEqual(Object.keys(preview.accounts[0]).sort(), ["name", "username"]);
  assert.equal((await user(route)).accounts, undefined);
  assert.equal((await user(obs)).accounts, undefined);
  const overview = `v1/obligations?contextId=${id}`;
  assert.equal((await user(overview)).canExtract, false);
  assert.equal((await second(overview)).canExtract, true);
  await user(route, { type: "evaluate" }, 403);
  await user(`lifecycle?id=${id}`, { to: "internal_review" }, 403);
  await user(obs, { type: "extract", docId: id }, 403);
  const step = preview.approvals.find((s) => s.status === "pending");
  assert.equal(step.assigneeUsername, null);
  const bindStep = (s, username) => ({
    kind: "approval", username, expectedUsername: s.assigneeUsername, stepId: s.id, expectedStatus: s.status,
  });
  const decide = (stepId) => ({ type: "decide", stepId, decision: "approved", author: "admin" });
  const { stepId } = await admin(assign, bindStep(step, reviewer.username));
  assert.notEqual(stepId, step.id);
  await admin(assign, bindStep(step, other.username), 409);
  const current = (await user(route)).approvals.find((s) => s.id === stepId);
  assert.equal(current.assigneeUsername, reviewer.username);
  const board = (await second("approvals/board")).columns.flatMap((col) => col.items);
  assert.equal(board.find((s) => s.stepId === stepId).assigneeUsername, reviewer.username);
  await admin(route, decide(stepId), 403);
  await second(route, decide(stepId), 403);
  await user(route, { ...decide(stepId), channel: "email_link" }, 400);
  await admin(route, { type: "nudge", stepId });
  const { emailLink } = await admin(route, { type: "mintEmailToken", stepId });
  await second("approvals/email", { token: emailLink.token }, 403);

  const store = await openPostgres(config, (store) => store);
  t.after(() => store.storage.pool.end());
  const tick = () => store.storage.transaction(() =>
    processNotifications(store.storage.tx.client, store.storage.tenantId, store));
  await tick();
  const notice = (await user("notifications")).notifications.find((n) => n.sourceId === stepId);
  assert.ok(notice && !notice.read);
  assert.equal((await second("notifications")).unread, 0);
  await second("notifications", { type: "read", id: notice.id }, 404);
  const next = await admin(assign, bindStep(current, other.username));
  assert.equal((await user("notifications")).unread, 0, "no stale reminder before worker tick");
  await user("approvals/email", { token: emailLink.token }, 409);
  await user(route, decide(next.stepId), 403);
  const { approvals } = await second(route, decide(next.stepId));
  const approved = approvals.find((s) => s.id === next.stepId);
  assert.equal(approved.decidedBy, other.username);
  await admin(assign, bindStep(approved, reviewer.username), 409);
  await admin(assign, bindStep({ ...current, id: next.stepId, assigneeUsername: other.username }, reviewer.username), 409);

  const extract = () => second("v1/obligations", { type: "extract", docId: id });
  const [duty] = (await extract()).extracted;
  assert.equal(duty.ownerUsername, other.username);
  const bindDuty = { kind: "obligation", username: reviewer.username, expectedUsername: other.username, obligationId: duty.id };
  await admin(assign, bindDuty);
  await admin(assign, bindDuty, 409);
  assert.equal((await extract()).extracted[0].ownerUsername, reviewer.username);
  const update = { type: "update", obligationId: duty.id, status: "completed" };
  await second(obs, update, 403);
  await admin(obs, update, 403);
  await user(obs, { ...update, owner: "Alex Lee" }, 403);
  await user(obs, update);
  assert.equal((await admin(obs)).obligations.find((o) => o.id === duty.id).updatedBy, reviewer.username);
  await user(obs, { ...update, status: "open" });

  // Restoring visibility must never restore authorization or a grant made
  // before removal, even when an old session belongs to a different process.
  await admin("matter-access", { docId: id, restricted: true, grants: [reviewer.username] });
  await second(route, null, 404);
  const restricted = await admin(route);
  assert.equal(restricted.ownerUsername, null);
  assert.equal(restricted.approvals.find((s) => s.id === next.stepId).previousStatus, "approved");
  assert.deepEqual(restricted.accounts.map((u) => u.username), ["admin", "alex.one"]);
  await admin(assign, { ...setMatter, expectedUsername: null }, 400);
  await admin("matter-access", { docId: id, restricted: false });
  const unassigned = (await second(route)).approvals.find((s) => s.approverRole === current.approverRole);
  assert.equal(unassigned.assigneeUsername, null);
  assert.equal(unassigned.status, "pending");
  await second(route, decide(unassigned.id), 409);
  const last = await admin(assign, bindStep(unassigned, reviewer.username));
  await admin("access", { type: "role", username: reviewer.username, role: "viewer" });
  assert.equal((await admin(obs)).obligations.find((o) => o.id === duty.id).ownerUsername, null);
  await admin(assign, { ...setMatter, username: reviewer.username, expectedUsername: null }, 400);
  await admin("access", { type: "role", username: reviewer.username, role: "reviewer" });
  await user(route, null, 401);
  await user("login", reviewer);
  await user(route, decide(last.stepId), 409);
  await user(obs, update, 403);
});

integration("document-scoped provenance reads the sealed first-pass ledger without writing it", async (t) => {
  const call = await start(t, workspace(t));
  const sample = await call("doc?id=sample");
  const opened = await call("provenance?id=sample");
  assert.ok(opened.governedActionCount >= 1, "startup sample first-pass must seal a governed action");
  assert.equal(opened.model, "deterministic");
  assert.equal(opened.aiEnabled, false);
  assert.equal(opened.verification.valid, true);
  assert.ok(opened.entries.some((entry) => entry.eventType === "first_pass.run" && entry.model === "deterministic"));
  const created = await call("action?id=sample", { author: "Alex Morgan", action: { type: "sample" } });
  assert.ok(created.changes.some((change) => change.status === "proposed"));
  const fresh = await call(`provenance?id=${created.id}`);
  assert.ok(fresh.governedActionCount >= 1);
  assert.equal(fresh.verification.valid, true);
  assert.ok(fresh.entries.some((entry) => entry.eventType === "first_pass.run" && entry.docId === created.id));
  assert.equal(fresh.entries.every((entry) => entry.docId === created.id), true);
  const proposed = created.changes.find((change) => change.status === "proposed");
  await call(`action?id=${created.id}`, {
    author: "Alex Morgan",
    action: { type: "decide", ids: [proposed.id], status: "tracked", expectedRevision: created.revision },
  });
  const after = await call(`provenance?id=${created.id}`);
  assert.ok(after.governedActionCount > fresh.governedActionCount);
  assert.ok(after.entries.some((entry) => entry.eventType === "human.accept" && entry.humanDecision === "tracked"));
  const exported = await call(`provenance?id=${created.id}&format=json`);
  assert.equal(exported.format, "quill-provenance-audit");
  assert.equal(exported.docId, created.id);
  assert.equal(exported.verification.valid, true);
  assert.equal(sample.id, "sample");
});
