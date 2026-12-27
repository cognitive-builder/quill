import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createWorkflowRuntime } from "../src/server/workflow-runtime.js";
import { TEMPORAL_WORKFLOW_MAP } from "../src/server/workflows/temporal-adapter.js";

test("a revision request cannot complete a workflow even with a legacy zero-open signal", async () => {
  const rt = createWorkflowRuntime({ kind: "local" });
  const { workflowId } = await rt.startWorkflow("contract_approval_cycle");
  const revision = await rt.signalWorkflow(workflowId, "approvalDecision", {
    stepId: "finance", decision: "revision_requested", remainingOpen: 0,
  });
  assert.equal(revision.status, "running");
  assert.equal(revision.result, null);
  assert.equal(revision.state.remainingOpen, 1);
  const unknown = await rt.signalWorkflow(workflowId, "approvalDecision", { stepId: "legal", decision: "approved" });
  assert.equal(unknown.status, "running", "completion requires an explicit count");
});

test("LocalDurableRuntime persists JSONL journal, memoizes steps across restarts, handles signals, timers, and batch concurrency", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-wf-local-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const journalFile = path.join(root, "workflows-journal.jsonl");

  const rt1 = createWorkflowRuntime({ kind: "local", journalFile });
  const started = await rt1.startWorkflow("contract_approval_cycle", {
    workflowId: "approval-rev-1",
    idempotencyKey: "idem-rev-1",
    input: { reviewId: "rev-1", title: "MSA", slaDueAt: "2026-06-05T12:00:00.000Z" },
  });
  assert.equal(started.status, "running");

  // Idempotency key returns existing workflow instead of duplicating
  const dup = await rt1.startWorkflow("contract_approval_cycle", { idempotencyKey: "idem-rev-1" });
  assert.equal(dup.workflowId, "approval-rev-1");

  // Step runs once and is memoized across restarts!
  let executions = 0;
  const out1 = await rt1.runStep("approval-rev-1", "compute-risk", async () => {
    executions++;
    return { score: 84 };
  });
  assert.deepEqual(out1, { score: 84 });
  assert.equal(executions, 1);

  // Simulate process restart by instantiating a brand new LocalDurableRuntime reading the same journal
  const rt2 = createWorkflowRuntime({ kind: "local", journalFile });
  const replayedOut = await rt2.runStep("approval-rev-1", "compute-risk", async () => {
    executions++;
    return { score: 999 };
  });
  assert.deepEqual(replayedOut, { score: 84 }, "replayed step must return memoized output without re-executing");
  assert.equal(executions, 1);

  // Fire due timer
  const fired = await rt2.fireDueTimers("2026-06-06T00:00:00.000Z");
  assert.equal(fired.length, 1);
  assert.equal(fired[0].timerId, "sla:rev-1");

  // Signal completion
  const completed = await rt2.signalWorkflow("approval-rev-1", "approvalDecision", {
    stepId: "apr-1",
    decision: "approved",
    remainingOpen: 0,
  });
  assert.equal(completed.status, "completed");

  // Bounded batch queue
  let active = 0;
  let maxActive = 0;
  const batchRes = await rt2.enqueueBatch(
    "matrix",
    [1, 2, 3, 4, 5, 6],
    async (n) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return n * 10;
    },
    { concurrency: 2 },
  );
  assert.deepEqual(batchRes, [10, 20, 30, 40, 50, 60]);
  assert.ok(maxActive <= 2, `concurrency cap exceeded: ${maxActive}`);
});

test("DbosWorkflowRuntime satisfies WorkflowRuntime contract against DBOS SDK and surfaces clear error when SDK missing", async () => {
  const calls = [];
  const fakeDbosSdk = {
    DBOS: {
      setConfig: (cfg) => calls.push(["setConfig", cfg]),
      launch: async () => calls.push(["launch"]),
      registerWorkflow: (fn, opts) => {
        calls.push(["registerWorkflow", opts.name]);
        return fn;
      },
      startWorkflow: (fn, opts) => async (input) => {
        calls.push(["startWorkflow", opts.workflowID || opts.queueName]);
        return {
          workflowID: opts.workflowID || "wf-q",
          getResult: async () => fn(input),
        };
      },
      runStep: async (fn, opts) => {
        calls.push(["runStep", opts.name]);
        return fn();
      },
      send: async (wfId, payload, topic) => calls.push(["send", wfId, topic, payload]),
      getWorkflowStatus: async (wfId) => ({ status: "PENDING", workflowID: wfId }),
      cancelWorkflow: async (wfId) => calls.push(["cancelWorkflow", wfId]),
      shutdown: async () => calls.push(["shutdown"]),
    },
    WorkflowQueue: class {
      constructor(name, opts) {
        this.name = name;
        this.opts = opts;
      }
    },
  };

  const rt = createWorkflowRuntime({
    kind: "dbos",
    dbos: { databaseUrl: "postgres://quill:quill@localhost:5432/quill", sdk: fakeDbosSdk },
  });
  assert.equal(rt.info().kind, "dbos");
  const wf = await rt.startWorkflow("contract_approval_cycle", {
    workflowId: "dbos-apr-1",
    input: { reviewId: "rev-1" },
  });
  assert.equal(wf.backend, "dbos");
  await rt.signalWorkflow("dbos-apr-1", "approvalDecision", { stepId: "apr-1", decision: "approved" });
  const q = await rt.queryWorkflow("dbos-apr-1");
  assert.equal(q.status, "PENDING");
  const stepRes = await rt.runStep("dbos-apr-1", "audit", async () => "ok");
  assert.equal(stepRes, "ok");
  const batch = await rt.enqueueBatch("extract", [2, 3], async (x) => x * 2, { concurrency: 2 });
  assert.deepEqual(batch, [4, 6]);
  await rt.cancelWorkflow("dbos-apr-1");
  await rt.close();

  assert.ok(calls.some((c) => c[0] === "launch"));
  assert.ok(calls.some((c) => c[0] === "send" && c[1] === "dbos-apr-1" && c[2] === "approvalDecision"));
  assert.ok(calls.some((c) => c[0] === "shutdown"));

  // Missing SDK produces helpful actionable error
  let dbosInstalled = true;
  try {
    await import("@dbos-inc/dbos-sdk");
  } catch {
    dbosInstalled = false;
  }
  if (!dbosInstalled) {
    const uninstalled = createWorkflowRuntime({ kind: "dbos" });
    await assert.rejects(
      () => uninstalled.startWorkflow("contract_approval_cycle", {}),
      (err) => err.code === "DBOS_SDK_MISSING",
    );
  }
});

test("TemporalWorkflowRuntime satisfies WorkflowRuntime contract against Temporal Client and surfaces clear error when SDK missing", async () => {
  const calls = [];
  const fakeClient = {
    workflow: {
      start: async (name, opts) => {
        calls.push(["start", name, opts.taskQueue, opts.workflowId, opts.retry]);
        return {
          workflowId: opts.workflowId,
          firstExecutionRunId: "run-999",
          signal: async (sig, payload) => calls.push(["signal", opts.workflowId, sig, payload]),
          query: async (q) => ({ query: q, state: "waiting_approvals" }),
          cancel: async () => calls.push(["cancel", opts.workflowId]),
        };
      },
      getHandle: (id) => ({
        signal: async (sig, payload) => calls.push(["signal", id, sig, payload]),
        query: async (q) => ({ query: q, state: "waiting_approvals" }),
        cancel: async () => calls.push(["cancel", id]),
      }),
    },
  };

  const rt = createWorkflowRuntime({
    kind: "temporal",
    temporal: { address: "localhost:7233", taskQueue: "quill-clm", client: fakeClient },
  });
  assert.equal(rt.info().kind, "temporal");
  assert.ok(TEMPORAL_WORKFLOW_MAP.contract_approval_cycle.signals.includes("approvalDecision"));

  const wf = await rt.startWorkflow("contract_approval_cycle", {
    workflowId: "tmp-apr-1",
    input: { reviewId: "rev-1" },
  });
  assert.equal(wf.backend, "temporal");
  assert.equal(wf.temporalName, "contractApprovalLifecycleWorkflow");
  assert.equal(wf.runId, "run-999");

  await rt.signalWorkflow("tmp-apr-1", "approvalDecision", { stepId: "apr-1", decision: "approved" });
  const status = await rt.queryWorkflow("tmp-apr-1", "status");
  assert.equal(status.state, "waiting_approvals");
  await rt.cancelWorkflow("tmp-apr-1");

  assert.ok(calls.some((c) => c[0] === "start" && c[1] === "contractApprovalLifecycleWorkflow"));
  assert.ok(calls.some((c) => c[0] === "signal" && c[2] === "approvalDecision"));
  assert.ok(calls.some((c) => c[0] === "cancel" && c[1] === "tmp-apr-1"));

  let temporalInstalled = true;
  try {
    await import("@temporalio/client");
  } catch {
    temporalInstalled = false;
  }
  if (!temporalInstalled) {
    const uninstalled = createWorkflowRuntime({ kind: "temporal" });
    await assert.rejects(
      () => uninstalled.startWorkflow("contract_approval_cycle", {}),
      (err) => err.code === "TEMPORAL_SDK_MISSING",
    );
  }
});
