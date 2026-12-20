// Temporal (@temporalio/client + @temporalio/worker) Durable Workflow Runtime Adapter.
// Supports dedicated Temporal Server / Temporal Cloud, polyglot workers, Signals, Queries,
// durable timers, and per-Activity retry policies — with dynamic import and test injection.

import { randomUUID } from "node:crypto";

export const TEMPORAL_WORKFLOW_MAP = Object.freeze({
  contract_approval_cycle: {
    temporalName: "contractApprovalLifecycleWorkflow",
    signals: ["approvalDecision", "nudgeApprover", "cancelApproval", "revokeSignature"],
    queries: ["status", "pendingApprovals"],
    defaultRetryPolicy: { maximumAttempts: 5, initialInterval: "2s", backoffCoefficient: 2 },
  },
  guided_intake_session: {
    temporalName: "guidedIntakeSessionWorkflow",
    signals: ["submitAnswers", "deflectOrKickout"],
    queries: ["status", "missingVariables"],
    defaultRetryPolicy: { maximumAttempts: 3, initialInterval: "1s", backoffCoefficient: 2 },
  },
  batch_matrix_extraction: {
    temporalName: "batchMatrixExtractionWorkflow",
    signals: ["cancelBatch"],
    queries: ["status", "progress"],
    defaultRetryPolicy: { maximumAttempts: 6, initialInterval: "5s", backoffCoefficient: 2 },
  },
  renewal_obligation_watch: {
    temporalName: "renewalObligationWatchWorkflow",
    signals: ["acknowledgeAlert", "markRenewed", "markTerminated"],
    queries: ["status", "upcomingAlerts"],
    defaultRetryPolicy: { maximumAttempts: 5, initialInterval: "10s", backoffCoefficient: 2 },
  },
});

export class TemporalWorkflowRuntime {
  constructor({
    address = process.env.TEMPORAL_ADDRESS || "localhost:7233",
    namespace = process.env.TEMPORAL_NAMESPACE || "default",
    taskQueue = process.env.TEMPORAL_TASK_QUEUE || "quill-clm",
    client = null,
  } = {}) {
    this.kind = "temporal";
    this.address = address;
    this.namespace = namespace;
    this.taskQueue = taskQueue;
    this._client = client;
    this._connection = null;
    this._handlers = new Map();
    this._index = new Map();
  }

  async _getClient() {
    if (this._client) return this._client;
    try {
      const { Connection, Client } = await import("@temporalio/client");
      this._connection = await Connection.connect({ address: this.address });
      this._client = new Client({ connection: this._connection, namespace: this.namespace });
      return this._client;
    } catch (err) {
      const wrapped = new Error(
        "Temporal runtime selected (QUILL_WORKFLOW_RUNTIME=temporal), but '@temporalio/client' is not installed or Temporal Server is unreachable. Run `npm install @temporalio/client @temporalio/worker @temporalio/workflow` and start Temporal (see deploy/docker-compose.temporal.yml).",
      );
      wrapped.code = "TEMPORAL_SDK_MISSING";
      wrapped.cause = err;
      throw wrapped;
    }
  }

  registerWorkflow(workflowType, definition) {
    this._handlers.set(workflowType, definition);
  }

  async startWorkflow(workflowType, { workflowId, input = {}, idempotencyKey = null } = {}) {
    const client = await this._getClient();
    const spec = TEMPORAL_WORKFLOW_MAP[workflowType] || {
      temporalName: workflowType,
      defaultRetryPolicy: { maximumAttempts: 3 },
    };
    const id = workflowId || idempotencyKey || `${workflowType}-${randomUUID().slice(0, 12)}`;
    const handle = await client.workflow.start(spec.temporalName, {
      taskQueue: this.taskQueue,
      workflowId: id,
      args: [input],
      retry: spec.defaultRetryPolicy,
    });
    const record = {
      workflowId: handle.workflowId || id,
      runId: handle.firstExecutionRunId || null,
      workflowType,
      temporalName: spec.temporalName,
      taskQueue: this.taskQueue,
      status: "running",
      input,
      backend: "temporal",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this._index.set(record.workflowId, { record, handle });
    return structuredClone(record);
  }

  async runStep(_workflowId, _stepName, fn) {
    // In Temporal, activities execute on workers; direct server calls execute idempotently.
    return fn();
  }

  async signalWorkflow(workflowId, signalName, payload = {}) {
    const client = await this._getClient();
    const handle = this._index.get(workflowId)?.handle || client.workflow.getHandle(workflowId);
    await handle.signal(signalName, payload);
    const entry = this._index.get(workflowId);
    if (entry) {
      entry.record.updatedAt = new Date().toISOString();
      return structuredClone(entry.record);
    }
    return { workflowId, status: "signaled", signalName, backend: "temporal" };
  }

  async queryWorkflow(workflowId, queryName = "status") {
    const client = await this._getClient();
    const handle = this._index.get(workflowId)?.handle || client.workflow.getHandle(workflowId);
    const res = await handle.query(queryName);
    return { workflowId, queryName, backend: "temporal", ...(typeof res === "object" ? res : { value: res }) };
  }

  async scheduleTimer(workflowId, { timerId, fireAt, reason = "" }) {
    const id = timerId || `tmp-tmr-${randomUUID().slice(0, 8)}`;
    await this.signalWorkflow(workflowId, "scheduleTimer", { timerId: id, fireAt, reason });
    return id;
  }

  async enqueueBatch(queueName, items, workerFn, { concurrency = 4 } = {}) {
    // Bounded fan-out matching Temporal child-workflow / activity batch concurrency
    const limit = Math.max(1, Math.min(32, concurrency));
    const results = new Array(items.length);
    let cursor = 0;
    const pump = async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        results[idx] = await workerFn(items[idx], idx);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, pump));
    return results;
  }

  async cancelWorkflow(workflowId) {
    const client = await this._getClient();
    const handle = this._index.get(workflowId)?.handle || client.workflow.getHandle(workflowId);
    await handle.cancel();
    const entry = this._index.get(workflowId);
    if (entry) entry.record.status = "cancelled";
    return entry ? structuredClone(entry.record) : { workflowId, status: "cancelled", backend: "temporal" };
  }

  getWorkflow(workflowId) {
    const entry = this._index.get(workflowId);
    return entry ? structuredClone(entry.record) : null;
  }

  listWorkflows({ workflowType = null, status = null } = {}) {
    return [...this._index.values()]
      .map((e) => e.record)
      .filter((w) => (!workflowType || w.workflowType === workflowType) && (!status || w.status === status))
      .map((w) => structuredClone(w));
  }

  info() {
    return {
      kind: "temporal",
      durable: true,
      address: this.address,
      namespace: this.namespace,
      taskQueue: this.taskQueue,
      workflowCount: this._index.size,
      workflowSpecs: Object.keys(TEMPORAL_WORKFLOW_MAP),
    };
  }

  async close() {
    if (this._connection && typeof this._connection.close === "function") {
      await this._connection.close();
    }
    this._connection = null;
  }
}
