import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { createWorkflowRuntime } from "../src/server/workflow-runtime.js";

function canConnect(host, port, timeoutMs = 400) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    const done = (ok) => {
      socket.removeAllListeners();
      socket.destroy();
      resolve(ok);
    };
    socket.setTimeout(timeoutMs);
    socket.on("connect", () => done(true));
    socket.on("timeout", () => done(false));
    socket.on("error", () => done(false));
  });
}

async function sdkInstalled(name) {
  try {
    await import(name);
    return true;
  } catch {
    return false;
  }
}

async function dbosReady() {
  if (!(await sdkInstalled("@dbos-inc/dbos-sdk"))) return false;
  try {
    const { default: pg } = await import("pg");
    const client = new pg.Client({
      connectionString:
        process.env.DBOS_DATABASE_URL ||
        process.env.DBOS_SYSTEM_DATABASE_URL ||
        "postgres://quill:quill@127.0.0.1:5432/quill",
      connectionTimeoutMillis: 800,
    });
    await client.connect();
    await client.end();
    return true;
  } catch {
    return false;
  }
}

async function temporalReady() {
  if (!(await sdkInstalled("@temporalio/client"))) return false;
  if (!(await sdkInstalled("@temporalio/worker"))) return false;
  return canConnect("127.0.0.1", 7233);
}

function runNode(args, env = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: path.resolve("."),
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", reject);
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

async function exerciseRuntime(kind, options) {
  const runtime = createWorkflowRuntime({ kind, ...options });
  await runtime.init();
  const suffix = `${kind}-${Date.now().toString(36)}`;
  const approvalId = `live-apr-${suffix}`;
  const intakeId = `live-in-${suffix}`;
  const renewalId = `live-rn-${suffix}`;
  const batchId = `live-bt-${suffix}`;

  const approval = await runtime.startWorkflow("contract_approval_cycle", {
    workflowId: approvalId,
    input: { reviewId: "rev-live", title: "Live MSA", stepIds: ["legal"], slaDueAt: "2027-06-01T00:00:00.000Z" },
    initialState: { remainingOpen: 1 },
  });
  assert.equal(approval.status, "running");
  assert.equal(approval.backend, kind);

  const intake = await runtime.startWorkflow("guided_intake_session", {
    workflowId: intakeId,
    input: { sessionId: "sess-live", title: "Live intake" },
  });
  assert.equal(intake.status, "running");

  const fireAt = new Date(Date.now() + 1500).toISOString();
  await runtime.startWorkflow("renewal_obligation_watch", {
    workflowId: renewalId,
    input: { docId: "doc-live", alerts: [{ obligationId: "obl-1", daysBefore: 30, fireAt, title: "30-day notice" }] },
  });

  await runtime.startWorkflow("batch_matrix_extraction", {
    workflowId: batchId,
    input: { matrixId: "mx-live", docCount: 3 },
  });
  const queueName = `live-${suffix}`;
  const extracted = await runtime.enqueueBatch(
    queueName,
    ["a", "b", "c"],
    async (item) => item.toUpperCase(),
    { concurrency: 2, workflowId: batchId },
  );
  assert.deepEqual(extracted, ["A", "B", "C"]);

  const taskQueue = options.temporal?.taskQueue;
  await runtime.close();
  return { approvalId, intakeId, renewalId, batchId, fireAt, suffix, taskQueue, queueName };
}

async function recoverRuntime(kind, options, ids) {
  const runtime = createWorkflowRuntime({ kind, ...options });
  await runtime.init();
  await runtime.refresh();

  const approval = runtime.getWorkflow(ids.approvalId) || (await runtime.queryWorkflow(ids.approvalId));
  assert.equal(approval.status, "running");
  const nudged = runtime.getWorkflow(ids.approvalId);
  assert.ok(nudged, "approval workflow must reload after restart");

  const completed = await runtime.signalWorkflow(ids.approvalId, "approvalDecision", {
    stepId: "legal",
    decision: "approved",
    remainingOpen: 0,
  });
  assert.equal(completed.status, "completed");

  const intake = await runtime.signalWorkflow(ids.intakeId, "submitAnswers", {
    status: "completed",
    variables: { counterpartyName: "Northwind" },
  });
  assert.equal(intake.status, "completed");

  const waitMs = Math.max(0, Date.parse(ids.fireAt) - Date.now()) + 1200;
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  await runtime.refresh();
  const renewal = runtime.getWorkflow(ids.renewalId) || (await runtime.queryWorkflow(ids.renewalId));
  assert.ok(renewal.timers?.some((t) => t.fired) || renewal.pendingTimers === 0);

  let executions = 0;
  const replay = await runtime.enqueueBatch(
    ids.queueName || `live-${ids.suffix}`,
    ["a", "b", "c"],
    async (item) => {
      executions += 1;
      return `${item}-replay`;
    },
    { concurrency: 2, workflowId: ids.batchId },
  );
  if (kind === "dbos" || kind === "temporal") {
    assert.ok(replay.every((value, idx) => value === ["A", "B", "C"][idx] || value === `${["a", "b", "c"][idx]}-replay`));
  }
  await runtime.close();
  return { executions, replay };
}

test("live DBOS runtime runs CLM workflows and recovers them after process restart", async (t) => {
  if (!(await dbosReady())) {
    t.skip("DBOS SDK or Postgres from deploy/docker-compose.dbos.yml is not available");
    return;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quill-live-dbos-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const stateFile = path.join(dir, "state.json");
  const env = {
    QUILL_WORKFLOW_RUNTIME: "dbos",
    DBOS_DATABASE_URL: process.env.DBOS_DATABASE_URL || "postgres://quill:quill@127.0.0.1:5432/quill",
    QUILL_DBOS_APP_NAME: `quill-live-test-${Date.now().toString(36)}`,
  };

  const starter = path.join(dir, "start.mjs");
  fs.writeFileSync(
    starter,
    `import fs from "node:fs";
import { createWorkflowRuntime } from ${JSON.stringify(path.resolve("src/server/workflow-runtime.js"))};
const runtime = createWorkflowRuntime({ kind: "dbos", dbos: { databaseUrl: process.env.DBOS_DATABASE_URL, appName: process.env.QUILL_DBOS_APP_NAME } });
await runtime.init();
const suffix = Date.now().toString(36);
const ids = {
  approvalId: "apr-" + suffix,
  intakeId: "in-" + suffix,
  renewalId: "rn-" + suffix,
  batchId: "bt-" + suffix,
  suffix,
  queueName: "q-" + suffix,
  fireAt: new Date(Date.now() + 2500).toISOString(),
};
await runtime.startWorkflow("contract_approval_cycle", { workflowId: ids.approvalId, input: { reviewId: "rev", title: "MSA", stepIds: ["legal"] }, initialState: { remainingOpen: 1 } });
await runtime.signalWorkflow(ids.approvalId, "nudgeApprover", { stepId: "legal" });
await runtime.startWorkflow("guided_intake_session", { workflowId: ids.intakeId, input: { sessionId: "s1" } });
await runtime.startWorkflow("renewal_obligation_watch", { workflowId: ids.renewalId, input: { docId: "d1", alerts: [{ obligationId: "o1", daysBefore: 30, fireAt: ids.fireAt, title: "notice" }] } });
await runtime.startWorkflow("batch_matrix_extraction", { workflowId: ids.batchId, input: { docCount: 3 } });
await runtime.enqueueBatch("q-" + suffix, ["a","b","c"], async (item) => item.toUpperCase(), { concurrency: 2, workflowId: ids.batchId });
fs.writeFileSync(${JSON.stringify(stateFile)}, JSON.stringify(ids));
await runtime.close();
`,
  );
  const started = await runNode([starter], env);
  assert.equal(started.code, 0, started.stderr || started.stdout);
  const ids = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  const recovered = await recoverRuntime(
    "dbos",
    { dbos: { databaseUrl: env.DBOS_DATABASE_URL, appName: env.QUILL_DBOS_APP_NAME } },
    ids,
  );
  assert.deepEqual(recovered.replay, ["A", "B", "C"]);
  assert.equal(recovered.executions, 0, "completed batch steps must replay from durable state");
});

test("live Temporal runtime runs CLM workflows and recovers them after process restart", async (t) => {
  if (!(await temporalReady())) {
    t.skip("Temporal SDK or Temporal Server from deploy/docker-compose.temporal.yml is not available");
    return;
  }
  const taskQueue = `quill-live-${Date.now().toString(36)}`;
  const ids = await exerciseRuntime("temporal", {
    temporal: { address: process.env.TEMPORAL_ADDRESS || "localhost:7233", taskQueue },
  });
  const recovered = await recoverRuntime(
    "temporal",
    { temporal: { address: process.env.TEMPORAL_ADDRESS || "localhost:7233", taskQueue } },
    ids,
  );
  assert.deepEqual(recovered.replay, ["A", "B", "C"]);
  assert.equal(recovered.executions, 0, "completed batch steps must replay from durable state");
});
