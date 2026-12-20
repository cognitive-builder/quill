import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "pg";
import { Workspace } from "../src/server/access.js";
import { openHandler } from "../src/server/server.js";

const account = (username, role = "reviewer") => ({
  username,
  role,
  name: `Recovery ${username}`,
  password: randomUUID(),
});
const owner = account("owner", "owner");
const granted = account("granted");
const excluded = account("excluded");

async function login(call, { username, role, password }) {
  const session = await call("login", { username, password });
  assert(session.username === username && session.role === role, "Account or role mismatch");
}

// Each start gets a new session, worker and pool. Drain all of them before copying anything.
async function withWorkspace(options, work) {
  const handler = await openHandler(options);
  const server = createServer(handler);
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}/api/`;
    let cookie;
    async function call(route, body, status = 200) {
      const response = await fetch(base + route, {
        method: body ? "POST" : "GET",
        headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
        body: JSON.stringify(body),
        redirect: "error",
      });
      const result = await response.json();
      assert.equal(response.status, status, `${route.split("?")[0]} returned HTTP ${response.status}`);
      if (response.headers.has("set-cookie")) cookie = response.headers.get("set-cookie").split(";")[0];
      return result;
    }
    await call("doc", undefined, 401);
    await login(call, owner);
    return await work(call);
  } finally {
    server.close();
    server.closeAllConnections();
    await handler.dispose();
  }
}

const original =
  "Effective date: 2020-01-01. Initial term: 12 months. " +
  "The agreement renews automatically unless either party gives 30 days’ notice of non-renewal.";
const edited = original.replace("30 days", "60 days");
const attachment = "Notice must be delivered to the contracts office.";

async function seed(call) {
  for (const user of [granted, excluded]) await call("access", { type: "add", ...user });
  const doc = { title: "Recovery exercise", clauses: [{ id: "term", kind: "p", text: original }] };
  const { id } = await call("action", { action: { type: "import", doc } });
  await call("matter-access", { docId: id, restricted: true, grants: [granted.username] });
  const edit = (expectedRevision, action) =>
    call(`action?id=${id}`, { action: { ...action, expectedRevision } });
  const proposal = await edit(1, { type: "propose", clauseId: "term", after: edited });
  const ids = [proposal.changes[0].id];
  await edit(2, { type: "decide", ids, status: "tracked" });
  const latest = await edit(3, { type: "decide", ids, status: "accepted" });
  assert.equal(latest.clauses[0].text, edited, "Edit was not applied");
  const { project } = await call("projects", { type: "create", name: "Renewals", reviewId: id });
  await call("projects", { type: "attach", projectId: project.id, name: "notices.txt", text: attachment });
  await call(`lifecycle?id=${id}`, { dealVariables: { contractValueUsd: 1_500_000 } });
  const { approvals } = await call(`approvals?id=${id}`);
  const step = approvals.find((s) => s.approverRole === "finance_sox" && s.status === "pending");
  assert(step, "Missing test approval");
  await call(`assignments?id=${id}`, {
    kind: "approval", username: granted.username, stepId: step.id,
    expectedStatus: step.status, expectedUsername: null,
  });
  await call("v1/obligations", { type: "extract", docId: id });
  return call(`doc?id=${id}`);
}

// A restart delivers the overdue reminder synchronously, without sleeping for a worker tick.
async function capture(call, doc) {
  const project = await call(`project?id=${doc.id}`);
  assert.equal(project?.attachments[0]?.text, attachment, "Missing test attachment");
  const { obligations } = await call(`v1/obligations?docId=${doc.id}`);
  assert.equal(obligations.length, 1, "Expected one renewal obligation");
  const [duty] = obligations;
  assert.equal(duty.ownerUsername, owner.username, "Wrong renewal owner");
  assert.equal(duty.dueDate, "2020-11-02", "Deadline must use the accepted 60-day term");
  const { workflows } = await call("workflows/runtime");
  const watch = workflows.find((w) => w.workflowId === `renewal-watch-${doc.id}`);
  assert(
    watch?.timers.some((t) => t.fireAt === duty.alertAt && t.fired && t.firedAt),
    "Expected a fired renewal timer",
  );
  const [item] = (await call("notifications")).notifications;
  assert(item?.docId === doc.id && item.sourceId === duty.id && !item.read, "Expected an unread reminder");
  const inbox = await call("notifications", { type: "read", id: item.id });
  assert(inbox.notifications[0].read, "Receipt was not recorded");
  return { doc, project, obligations, workflows, inbox };
}

async function verify(call, { doc, project, obligations, workflows, inbox }) {
  const route = `doc?id=${doc.id}`;
  const version = (revision) => call(`version?id=${doc.id}&revision=${revision}`);
  assert.deepEqual(await call(route), doc, "Document, redline or version history changed");
  assert.equal((await version(1))?.[0]?.text, original, "Original snapshot lost");
  assert.deepEqual(await version(doc.revision), doc.clauses, "Edited snapshot lost");
  assert.deepEqual(await call(`project?id=${doc.id}`), project, "Restored project or attachment changed");
  assert.deepEqual((await call(`v1/obligations?docId=${doc.id}`)).obligations, obligations, "Renewal changed");
  assert.deepEqual((await call("workflows/runtime")).workflows, workflows, "Workflow replay changed");
  assert.deepEqual(await call("notifications"), inbox, "Reminder or owner receipt changed");
  const matter = (await call("matter-access")).matters.find((m) => m.id === doc.id);
  assert.deepEqual(matter?.grants, [granted.username], "Matter grants changed");
  const step = doc.approvals.find((s) => s.status === "pending" && s.assigneeUsername === granted.username);
  assert(step, "Assigned approval not found");
  const decide = { type: "decide", stepId: step.id, decision: "approved" };
  await call(`approvals?id=${doc.id}`, decide, 403);
  await login(call, granted);
  assert.deepEqual(await call(route), doc, "Granted reviewer lost access");
  assert.deepEqual(await call(`project?id=${doc.id}`), project, "Granted reviewer lost the attachment");
  assert.equal((await call("notifications")).notifications.length, 0, "Reviewer inherited an owner reminder");
  const complete = { type: "update", obligationId: obligations[0].id, status: "completed" };
  await call("v1/obligations", complete, 403);
  await call(`approvals?id=${doc.id}`, decide);
  await login(call, excluded);
  await call(route, undefined, 404);
  await call(`project?projectId=${project.id}`, undefined, 404);
  await call(`v1/obligations?docId=${doc.id}`, undefined, 404);
  assert.equal((await call("notifications")).notifications.length, 0, "Restricted reminder disclosed");

  // A readable snapshot is not enough: append a workflow event and write
  // a new immutable object. Both must survive another cold start.
  await login(call, owner);
  await call("v1/obligations", complete);
  return call(`action?id=${doc.id}`, {
    action: { type: "comment", expectedRevision: doc.revision, clauseId: "term", text: "Post-restore check" },
  });
}

async function verifyRestart(call, changed) {
  assert.deepEqual(await call(`doc?id=${changed.id}`), changed, "Post-restore edit was lost");
  assert(changed.approvals.some((s) => s.status === "approved" && s.decidedBy === granted.username),
    "Post-restore account decision was lost");
  const { obligations } = await call(`v1/obligations?docId=${changed.id}`);
  assert.equal(obligations[0]?.status, "completed", "Post-restore obligation update was lost");
  const { workflows } = await call("workflows/runtime");
  const watch = workflows.find((w) => w.workflowId === `renewal-watch-${changed.id}`);
  assert.equal(watch?.timers.length, 0, "A completed renewal was rescheduled");
  assert.equal((await call("notifications")).notifications.length, 0, "A completed renewal was redelivered");
}

// Compare before the restored application runs migrations or reconciles jobs.
// The table names are a fixed allowlist, independent of the supplied URI.
async function inventory(client, tenantId) {
  const tables = [
    "quill_tenants", "quill_contracts", "quill_records", "quill_approvals", "quill_obligations",
    "quill_workflow_events", "quill_notification_jobs", "quill_notification_reads",
  ];
  await client.query("BEGIN READ ONLY");
  try {
    for (const table of tables) {
      const { rows } = await client.query(`SELECT row_security_active('${table}')
        AND NOT EXISTS (SELECT FROM ${table}) AS isolated`);
      assert(rows[0].isolated, `Unscoped rows visible or RLS inactive: ${table}`);
    }
    await client.query("SELECT set_config('quill.tenant_id', $1, true)", [tenantId]);
    const snapshot = {};
    for (const table of [...tables, "quill_migrations"]) {
      const { rows } = await client.query(`SELECT to_jsonb(t) AS entry FROM ${table} t ORDER BY 1`);
      assert(rows.length > 0, `Missing recovery data in ${table}`);
      snapshot[table] = rows;
    }
    return snapshot;
  } finally {
    await client.query("ROLLBACK");
  }
}

function postgresTools(client, schema, options) {
  // Do not pass the connection URI on argv or inherit unrelated libpq/service settings.
  const env = {
    PATH: process.env.PATH,
    PGHOST: client.host,
    PGPORT: String(client.port),
    PGUSER: client.user,
    PGPASSWORD: client.password || undefined,
    PGDATABASE: client.database,
    PGCONNECT_TIMEOUT: "5",
    PGOPTIONS: options,
  };
  const flags = ["--no-password", "--schema", schema, "--strict-names", "--enable-row-security"];
  return (tool, ...args) => {
    const result = spawnSync(tool, [...flags, ...args], { env, stdio: "ignore" });
    assert.equal(result.status, 0, `${tool} failed; check PATH, client version and database access`);
  };
}

function testConnection(searchPath) {
  const input = process.env.QUILL_TEST_DATABASE_URL;
  assert(input, "Set QUILL_TEST_DATABASE_URL to a disposable local PostgreSQL database");
  const url = new URL(input);
  assert(
    ["postgres:", "postgresql:"].includes(url.protocol) &&
      /^\/[\w-]+$/.test(url.pathname) &&
      [...url.searchParams.keys()].every((key) => ["host", "options"].includes(key)),
    "Use a local PostgreSQL URL with a simple database name and optional socket host",
  );
  url.searchParams.set("options", searchPath);
  const client = new Client({ connectionString: url.href, connectionTimeoutMillis: 5000 });
  assert(
    ["localhost", "127.0.0.1", "::1"].includes(client.host) || /^\/[^,]+$/.test(client.host),
    "Use loopback or a local PostgreSQL socket",
  );
  return { client, databaseUrl: url.href };
}

async function rehearse() {
  const schema = `quill_recovery_${randomUUID().replaceAll("-", "")}`;
  const parked = `${schema}_source`;
  const searchPath = `-c search_path=${schema}`;
  const { client, databaseUrl } = testConnection(searchPath);
  const root = fs.mkdtempSync(join(tmpdir(), "quill-recovery-"));
  const config = { databaseUrl, protectedMode: true, env: {} };
  const source = { ...config, folder: join(root, "source"), keyFile: join(root, "source.key") };
  const restored = { ...config, folder: join(root, "restored"), keyFile: join(root, "restored.key") };
  const snapshot = join(root, "backup", "workspace");
  const archive = join(root, "backup", "postgres.dump");
  const escrow = join(root, "separate.key");
  const created = [];
  async function createSchema() {
    await client.query(`CREATE SCHEMA ${schema}`);
    created.push(schema);
    assert.equal(
      (await client.query("SELECT current_schema()")).rows[0].current_schema,
      schema,
      "Wrong schema",
    );
  }
  try {
    await client.connect();
    const { rows } = await client.query(`SELECT NOT rolsuper AND NOT rolbypassrls
      AND has_database_privilege(current_database(), 'CREATE') AS allowed
      FROM pg_roles WHERE rolname = current_user`);
    assert(rows[0].allowed, "Use a non-superuser without BYPASSRLS that can create schemas");
    await createSchema();
    const { id } = await Workspace.init(source, owner);
    const doc = await withWorkspace(source, seed);
    const expected = await withWorkspace(source, (call) => capture(call, doc));
    const before = await inventory(client, id);

    fs.cpSync(source.folder, snapshot, { recursive: true });
    fs.copyFileSync(source.keyFile, escrow);
    const run = postgresTools(client, schema, `${searchPath} -c quill.tenant_id=${id}`);
    run("pg_dump", "--format=custom", "--inserts", "--file", archive);

    // pg_restore does not remap schema names. Park only our fixture, then restore
    // the schema-filtered objects into a newly created, empty namespace.
    await client.query(`ALTER SCHEMA ${schema} RENAME TO ${parked}`);
    created[0] = parked;
    await createSchema();
    run(
      "pg_restore",
      "--dbname",
      client.database,
      "--no-owner",
      "--no-privileges",
      "--single-transaction",
      "--exit-on-error",
      archive,
    );
    assert.deepEqual(await inventory(client, id), before, "Restored database rows differ before startup");
    fs.cpSync(snapshot, restored.folder, { recursive: true });
    assert.equal(fs.readFileSync(join(restored.folder, ".quill-postgres"), "utf8"), id, "Lost tenant marker");
    assert.throws(() => new Workspace(restored), { code: "ENOENT" }, "Workspace opened without its key");
    fs.copyFileSync(escrow, restored.keyFile);
    const changed = await withWorkspace(restored, (call) => verify(call, expected));
    assert.equal(changed.revision, doc.revision + 1, "Post-restore edit did not increment the revision");
    await withWorkspace(restored, (call) => verifyRestart(call, changed));
  } finally {
    try {
      if (created.length) await client.query(`DROP SCHEMA ${created.join(", ")} CASCADE`);
    } finally {
      await Promise.all([fs.promises.rm(root, { recursive: true, force: true }), client.end()]);
    }
  }
}

try {
  await rehearse();
  console.log(
    "Protected PostgreSQL recovery passed: RLS, accounts, grants, versions, attachment, deadlines, receipts and post-restore writes.",
  );
} catch (error) {
  // Never print connection strings, command output, credentials or assertion diffs.
  const reason =
    error instanceof assert.AssertionError && !error.generatedMessage
      ? error.message.split("\n")[0]
      : error.code || "Check local PostgreSQL and temporary storage";
  console.error(`Recovery rehearsal failed: ${reason}`);
  process.exitCode = 1;
}
