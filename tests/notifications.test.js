import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { Client, Pool } from "pg";
import { inbox, processNotifications } from "../src/server/notifications.js";
import { migrate } from "../src/server/postgres.js";

const alice = { username: "alice", name: "Private reviewer" };
const bob = { username: "bob", name: "Private reviewer" };
const empty = { notifications: [], unread: 0 };

function fixture() {
  const step = {
    id: "apr-a",
    status: "pending",
    approverLabel: "Private approver",
    slaDueAt: "2020-05-02T09:00:00Z",
  };
  const doc = { id: "matter", title: "Private contract", approvals: [step] };
  const renewal = {
    id: "obl-a",
    docId: doc.id,
    status: "in_progress",
    category: "renewal",
    dueDate: "2020-05-31",
    alertAt: "2020-05-01T00:00:00Z",
    summary: "Private details",
  };
  const collections = { obligations: [renewal] };
  const store = {
    *documents() {
      yield doc;
    },
    has: (id) => id === doc.id,
    load(id) {
      assert.ok(this.has(id), "must check access before loading");
      return doc;
    },
    readCollection: (name, fallback) => collections[name] ?? fallback,
    writeCollection: (name, data) => {
      collections[name] = data;
    },
  };
  return { doc, step, renewal, collections, store };
}

test("disk inbox derives only live reminders, merges nudges and isolates read receipts", async () => {
  const { doc, step, renewal, store, collections } = fixture();
  step.lastNudgedAt = "2020-05-03T08:30:00Z";
  for (const status of ["waiting_dependency", "revision_requested", "approved", "superseded"]) {
    doc.approvals.push({ ...step, id: status, status });
  }
  collections.obligations.push(
    { ...renewal, status: "completed", id: "completed" },
    { ...renewal, status: "waived", id: "waived" },
    { ...renewal, id: "missing", docId: "gone" },
    { ...renewal, id: "future", alertAt: "2099-01-01", dueDate: "2099-02-01" },
    { id: "payment", docId: doc.id, status: "open", dueDate: "2020-05-02" },
  );
  const list = (actor, body) => inbox(null, "tenant", store, actor, body);
  const { notifications, unread } = await list(alice);
  assert.equal(unread, 3);
  assert.deepEqual(
    notifications.map((n) => n.sourceId),
    [step.id, "payment", renewal.id],
  );
  assert.equal(notifications[0].fireAt, "2020-05-03T08:30:00.000Z");
  assert.equal(notifications[1].fireAt, "2020-05-02T00:00:00.000Z");
  const body = { type: "read", id: notifications[0].id };
  assert.equal((await list(alice, body)).unread, 2);
  assert.equal((await list(alice, body)).unread, 2);
  assert.equal(collections["notification-reads"].length, 1);
  assert.equal((await list(bob)).unread, 3);
  await assert.rejects(list(alice, {}), { status: 400 });
  store.has = () => false;
  assert.deepEqual(await list(alice), empty);
  await assert.rejects(list(bob, body), { status: 404 });
});

test("unprotected demo inbox keeps approval reminders on the assigned display name", async () => {
  const { doc, step, store } = fixture();
  step.assignee = "Marcus Cole";
  const alex = { name: "Alex Morgan" };
  const marcus = { name: "Marcus Cole" };
  const alexInbox = await inbox(null, "tenant", store, alex);
  assert.equal(alexInbox.notifications.some((item) => item.kind === "approval"), false);
  assert.equal(alexInbox.notifications.some((item) => item.kind === "obligation"), true);
  const marcusInbox = await inbox(null, "tenant", store, marcus);
  assert.equal(marcusInbox.notifications.some((item) => item.sourceId === step.id), true);
});

const connectionString = process.env.QUILL_TEST_DATABASE_URL;

// Restrict every query to this test's unique schema. A fresh connection per
// transaction exercises restart behavior without relying on process state.
async function database(t) {
  const schema = `quill_notifications_${randomUUID().replaceAll("-", "")}`;
  async function transaction(tenant, run) {
    const client = new Client({ connectionString });
    await client.connect();
    try {
      await client.query("BEGIN");
      await client.query(`SET LOCAL search_path TO ${schema}`);
      await client.query("SELECT set_config('quill.tenant_id', $1, true)", [tenant]);
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    } finally {
      await client.end();
    }
  }
  await transaction("one", async (client) => {
    await client.query(`CREATE SCHEMA ${schema}`);
    await client.query("CREATE TABLE quill_tenants (tenant_id text PRIMARY KEY)");
    await client.query("INSERT INTO quill_tenants VALUES ('one'), ('two')");
    const sql = new URL("../src/server/migrations/002-notifications.sql", import.meta.url);
    await client.query(readFileSync(sql, "utf8"));
  });
  t.after(() => transaction("one", (client) => client.query(`DROP SCHEMA ${schema} CASCADE`)));
  return { transaction, schema };
}

test("PostgreSQL: upgrade early 002 jobs in place without replaying reads or deliveries",
  { skip: !connectionString }, async (t) => {
    const { transaction: tx, schema } = await database(t);
    const { store, doc, step } = fixture();
    const tick = (tenant) => tx(tenant, (client) => processNotifications(client, tenant, store));
    const list = (tenant, body) => tx(tenant, (client) => inbox(client, tenant, store, alice, body));
    assert.equal((await tick("one")).delivered, 2);
    assert.equal((await tick("two")).delivered, 2);
    const { notifications } = await list("one");
    const item = notifications.find(({ kind }) => kind === "obligation");
    await list("one", { id: item.id });
    // Reconstruct the early installation in this disposable test schema only.
    await tx("one", async (client) => {
      await client.query(`ALTER TABLE quill_notification_jobs DROP COLUMN contract_id;
        CREATE TABLE quill_migrations (version text PRIMARY KEY);
        INSERT INTO quill_migrations VALUES ('001-workspaces.sql'), ('002-notifications.sql')`);
    });
    const url = new URL(connectionString);
    url.searchParams.set("options", `-c search_path=${schema}`);
    const pool = new Pool({ connectionString: url.href });
    try {
      await migrate(pool);
      await migrate(pool);
    } finally {
      await pool.end();
    }
    step.status = "approved";
    assert.equal((await tick("one")).delivered, 0);
    assert.equal((await tick("one")).delivered, 0);
    assert.deepEqual(await list("one"), { notifications: [{ ...item, read: true }], unread: 0 });
    assert.deepEqual(await list("two"), empty, "one tenant must not reconcile another tenant's jobs");
    assert.equal((await tick("two")).delivered, 0);
    assert.equal((await list("two")).unread, 1);
    await tx("one", async (client) => {
      const { rows } = await client.query("SELECT contract_id, cancelled_at FROM quill_notification_jobs");
      assert.equal(rows.length, 2);
      assert.equal(rows.find((r) => !r.cancelled_at).contract_id, doc.id);
      assert.ok(rows.some((r) => r.cancelled_at));
    });
  });

test(
  "PostgreSQL: schedule, roll back, retry, restart and cancel without duplicate delivery",
  {
    skip: !connectionString,
  },
  async (t) => {
    const { transaction: tx } = await database(t);
    const { doc, step, renewal, store } = fixture();
    const tick = (time, tenant = "one") =>
      tx(tenant, (client) => processNotifications(client, tenant, store, new Date(time)));
    const list = (actor = alice, body = null, tenant = "one") =>
      tx(tenant, (client) => inbox(client, tenant, store, actor, body));
    const jobs = () =>
      tx(
        "one",
        async (client) =>
          (await client.query("SELECT * FROM quill_notification_jobs WHERE cancelled_at IS NULL")).rows,
      );

    assert.equal((await tick("2020-04-30")).delivered, 0);
    assert.equal((await jobs()).length, 2);
    assert.deepEqual(await list(), empty);
    await assert.rejects(
      tx("one", async (client) => {
        await processNotifications(client, "one", store, new Date(renewal.alertAt));
        assert.equal((await inbox(client, "one", store, alice)).unread, 1);
        throw new Error("interrupted before commit");
      }),
      /interrupted before commit/,
    );
    assert.deepEqual(await list(), empty);
    assert.equal((await tick(renewal.alertAt)).delivered, 1);
    const [item] = (await list()).notifications;
    assert.equal(item.kind, "obligation");
    const read = { type: "read", id: item.id };
    assert.equal((await list(alice, read)).unread, 0);
    doc.title = "Private updated title";
    assert.equal((await tick("2020-05-02")).delivered, 0);
    const again = await list(alice, read);
    assert.deepEqual(again.notifications, [{ ...item, title: doc.title, read: true }]);
    assert.equal((await list(bob)).unread, 1);
    assert.doesNotMatch(JSON.stringify(await jobs()), /Private|alice/);

    assert.deepEqual(await list(alice, null, "two"), empty);
    assert.equal((await tick(renewal.alertAt, "two")).delivered, 1);
    assert.equal((await list(alice, null, "two")).unread, 1);
    await assert.rejects(list(alice, read, "two"), { status: 404 });
    await tx("two", async (client) => {
      const results = await client.query("SELECT * FROM quill_notification_reads");
      assert.equal(results.rowCount, 0);
    });
    await assert.rejects(
      tx("two", (client) =>
        client.query(
          "INSERT INTO quill_notification_jobs (tenant_id, job_id, contract_id, fire_at) VALUES ('one', 'test', 'matter', now())",
        ),
      ),
      { code: "42501" },
    );
    assert.equal((await jobs()).length, 2);
    await tx("one", async (client) => {
      const results = await client.query("SELECT * FROM quill_notification_reads");
      assert.equal(results.rowCount, 1);
      assert.doesNotMatch(JSON.stringify(results.rows), /Private|alice/);
    });

    const original = step.slaDueAt;
    step.slaDueAt = "2020-05-04T09:00:00Z";
    assert.equal((await tick(original)).delivered, 0);
    assert.equal((await jobs()).length, 2);
    assert.equal((await tick(step.slaDueAt)).delivered, 1);
    assert.equal((await tick("2020-06-01")).delivered, 0);
    const due = await list();
    assert.equal(due.unread, 1);
    assert.equal(due.notifications[0].kind, "approval");
    store.has = () => false;
    assert.deepEqual(await list(), empty);
    await assert.rejects(list(bob, read), { status: 404 });
    store.has = (id) => doc.id === id;
    renewal.status = "completed";
    step.status = "approved";
    assert.deepEqual(await list(), empty);
    await tick("2020-06-02");
    assert.deepEqual(await jobs(), []);
    renewal.status = "open";
    assert.equal((await tick("2020-06-03")).delivered, 0);
    assert.deepEqual(await list(), again);
  },
);
