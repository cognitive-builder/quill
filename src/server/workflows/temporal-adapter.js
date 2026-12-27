// Temporal (@temporalio/client + @temporalio/worker) Durable Workflow Runtime Adapter.
// Supports dedicated Temporal Server / Temporal Cloud, polyglot workers, Signals, Queries,
// durable timers, and per-Activity retry policies — with dynamic import and test injection.

import { randomUUID } from "node:crypto";
import { fileURLToPath } from "node:url";
import {
  cloneRecord,
  createRecord,
  mapEngineStatus,
  notFound,
  queryView,
} from "./records.js";
import { bindTemporalRuntime } from "./temporal-activities.js";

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
    this._clientInjected = Boolean(client);
    this._connection = null;
    this._worker = null;
    this._workerRun = null;
    this._nativeConnection = null;
    this._handlers = new Map();
    this._index = new Map();
    this._initialized = false;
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

  _remember(record) {
    if (!record?.workflowId) return;
    this._index.set(record.workflowId, { record: cloneRecord(record), handle: this._index.get(record.workflowId)?.handle });
  }

  async init() {
    if (this._initialized) return;
    if (this._clientInjected) {
      this._initialized = true;
      return;
    }
    await this._getClient();
    bindTemporalRuntime(this);
    const { NativeConnection, Worker } = await import("@temporalio/worker");
    const activities = await import("./temporal-activities.js");
    this._nativeConnection = await NativeConnection.connect({ address: this.address });
    this._worker = await Worker.create({
      connection: this._nativeConnection,
      namespace: this.namespace,
      taskQueue: this.taskQueue,
      workflowsPath: fileURLToPath(new URL("./temporal-workflows.js", import.meta.url)),
      activities,
    });
    this._workerRun = this._worker.run();
    this._initialized = true;
    await this._hydrate();
  }

  async _hydrate() {
    if (this._clientInjected) return;
    const client = await this._getClient();
    try {
      for await (const item of client.workflow.list()) {
        if (item.taskQueue !== this.taskQueue) continue;
        try {
          const handle = client.workflow.getHandle(item.workflowId);
          const record = await handle.query("record");
          if (record?.workflowId) this._remember(record);
        } catch {
          const mapped = mapEngineStatus(item.status?.name || item.status);
          this._remember(
            createRecord({
              workflowId: item.workflowId,
              workflowType: item.type || "unknown",
              backend: "temporal",
              extra: { status: mapped, runId: item.runId || null },
            }),
          );
        }
      }
    } catch {
      // Visibility listing is best-effort; known workflow ids still query directly.
    }
  }

  async _handle(workflowId) {
    const client = await this._getClient();
    return this._index.get(workflowId)?.handle || client.workflow.getHandle(workflowId);
  }

  async _readRecord(workflowId) {
    if (this._clientInjected) return this.getWorkflow(workflowId);
    try {
      const handle = await this._handle(workflowId);
      const record = await handle.query("record");
      if (record) {
        this._remember(record);
        return cloneRecord(record);
      }
    } catch {
      const cached = this.getWorkflow(workflowId);
      if (cached) return cached;
    }
    return this.getWorkflow(workflowId);
  }

  async startWorkflow(workflowType, { workflowId, input = {}, idempotencyKey = null, initialState = {} } = {}) {
    if (this._clientInjected) {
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

    await this.init();
    const client = await this._getClient();
    const spec = TEMPORAL_WORKFLOW_MAP[workflowType] || {
      temporalName: "quillClmWorkflow",
      defaultRetryPolicy: { maximumAttempts: 3 },
    };
    const id = workflowId || idempotencyKey || `${workflowType}-${randomUUID().slice(0, 12)}`;
    const existing = await this._readRecord(id);
    if (existing) return existing;
    const handle = await client.workflow.start(spec.temporalName, {
      taskQueue: this.taskQueue,
      workflowId: id,
      args: [{ workflowId: id, workflowType, input, initialState }],
      retry: spec.defaultRetryPolicy,
    });
    let record = null;
    for (let i = 0; i < 40 && !record; i++) {
      try {
        record = await handle.query("record");
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    }
    record =
      record ||
      createRecord({
        workflowId: id,
        workflowType,
        input,
        initialState,
        backend: "temporal",
        extra: {
          runId: handle.firstExecutionRunId || null,
          temporalName: spec.temporalName,
          taskQueue: this.taskQueue,
        },
      });
    record.runId = handle.firstExecutionRunId || record.runId || null;
    record.temporalName = spec.temporalName;
    record.taskQueue = this.taskQueue;
    this._index.set(record.workflowId, { record: cloneRecord(record), handle });
    return cloneRecord(record);
  }

  async runStep(workflowId, stepName, fn) {
    if (this._clientInjected) return fn();
    await this.init();
    const record = await this._readRecord(workflowId);
    if (record?.steps?.[stepName]?.status === "completed") return record.steps[stepName].output;
    const output = await fn();
    if (record) {
      const handle = await this._handle(workflowId);
      await handle.signal("quillCommand", { type: "step", stepName, output });
    }
    return output;
  }

  async signalWorkflow(workflowId, signalName, payload = {}) {
    if (this._clientInjected) {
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
    await this.init();
    const current = await this._readRecord(workflowId);
    if (!current) throw notFound(workflowId);
    const handle = await this._handle(workflowId);
    await handle.signal("quillCommand", { type: "signal", signalName, payload, at: new Date().toISOString() });
    return this._waitFor(workflowId, (record) => record.signals.length > current.signals.length || record.status !== "running");
  }

  async queryWorkflow(workflowId, queryName = "status") {
    if (this._clientInjected) {
      const client = await this._getClient();
      const handle = this._index.get(workflowId)?.handle || client.workflow.getHandle(workflowId);
      const res = await handle.query(queryName);
      return { workflowId, queryName, backend: "temporal", ...(typeof res === "object" ? res : { value: res }) };
    }
    await this.init();
    const record = await this._readRecord(workflowId);
    if (!record) throw notFound(workflowId);
    if (queryName === "status" || queryName === "record") return queryView(record, queryName);
    const handle = await this._handle(workflowId);
    try {
      const res = await handle.query(queryName);
      return { workflowId, queryName, backend: "temporal", ...(typeof res === "object" ? res : { value: res }) };
    } catch {
      return queryView(record, queryName);
    }
  }

  async scheduleTimer(workflowId, { timerId, fireAt, reason = "" }) {
    const id = timerId || `tmp-tmr-${randomUUID().slice(0, 8)}`;
    if (this._clientInjected) {
      await this.signalWorkflow(workflowId, "scheduleTimer", { timerId: id, fireAt, reason });
      return id;
    }
    await this.init();
    const record = await this._readRecord(workflowId);
    if (!record) throw notFound(workflowId);
    const handle = await this._handle(workflowId);
    await handle.signal("quillCommand", { type: "scheduleTimer", timerId: id, fireAt, reason });
    await this._waitFor(workflowId, (next) => next.timers.some((t) => t.timerId === id));
    return id;
  }

  async cancelTimer(workflowId, timerId) {
    if (this._clientInjected) return;
    await this.init();
    const record = await this._readRecord(workflowId);
    if (!record?.timers?.some((t) => t.timerId === timerId)) return;
    const handle = await this._handle(workflowId);
    await handle.signal("quillCommand", { type: "cancelTimer", timerId });
    await this._waitFor(workflowId, (next) => !next.timers.some((t) => t.timerId === timerId));
  }

  async fireDueTimers(asOfIso = new Date().toISOString()) {
    if (this._clientInjected) return [];
    await this.init();
    await this._hydrate();
    const fired = [];
    const cutoff = Date.parse(asOfIso);
    for (const entry of this._index.values()) {
      const record = await this._readRecord(entry.record.workflowId);
      if (!record || record.status !== "running") continue;
      for (const timer of record.timers || []) {
        if (!timer.fired && Date.parse(timer.fireAt) <= cutoff) {
          fired.push({ workflowId: record.workflowId, timerId: timer.timerId, reason: timer.reason });
        }
      }
    }
    return fired;
  }

  async completeWorkflow(workflowId, result = null) {
    if (this._clientInjected) {
      const entry = this._index.get(workflowId);
      if (entry) entry.record.status = "completed";
      return entry ? structuredClone(entry.record) : { workflowId, status: "completed", backend: "temporal" };
    }
    await this.init();
    const record = await this._readRecord(workflowId);
    if (!record) throw notFound(workflowId);
    if (record.status === "running") {
      const handle = await this._handle(workflowId);
      await handle.signal("quillCommand", { type: "complete", result });
    }
    return this._waitFor(workflowId, (next) => next.status !== "running");
  }

  async enqueueBatch(queueName, items, workerFn, { concurrency = 4, workflowId = null } = {}) {
    const limit = Math.max(1, Math.min(32, concurrency));
    const results = new Array(items.length);
    let cursor = 0;
    const pump = async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        const exec = () => workerFn(items[idx], idx);
        results[idx] =
          workflowId && !this._clientInjected ? await this.runStep(workflowId, `batch:${idx}`, exec) : await exec();
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, pump));
    return results;
  }

  async cancelWorkflow(workflowId, reason = "Cancelled by user") {
    if (this._clientInjected) {
      const client = await this._getClient();
      const handle = this._index.get(workflowId)?.handle || client.workflow.getHandle(workflowId);
      await handle.cancel();
      const entry = this._index.get(workflowId);
      if (entry) entry.record.status = "cancelled";
      return entry ? structuredClone(entry.record) : { workflowId, status: "cancelled", backend: "temporal" };
    }
    await this.init();
    const record = await this._readRecord(workflowId);
    if (!record) throw notFound(workflowId);
    const handle = await this._handle(workflowId);
    if (record.status === "running") {
      await handle.signal("quillCommand", { type: "cancel", reason });
      try {
        await handle.cancel();
      } catch {
        // Query the durable record even if Temporal cancel races completion.
      }
    }
    return (await this._readRecord(workflowId)) || { ...record, status: "cancelled" };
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

  async refresh() {
    if (!this._initialized || this._clientInjected) return;
    await this._hydrate();
    for (const workflowId of [...this._index.keys()]) {
      await this._readRecord(workflowId);
    }
  }

  async _queryWithTimeout(handle, queryName, timeoutMs = 2000) {
    return Promise.race([
      handle.query(queryName),
      new Promise((_, reject) => setTimeout(() => reject(new Error(`Temporal query timed out: ${queryName}`)), timeoutMs)),
    ]);
  }

  async _waitFor(workflowId, predicate, { attempts = 40, delayMs = 50 } = {}) {
    for (let i = 0; i < attempts; i++) {
      const record = await this._readRecord(workflowId);
      if (record && predicate(record)) return record;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    return this._readRecord(workflowId);
  }

  async close() {
    if (this._worker) {
      this._worker.shutdown();
      try {
        await this._workerRun;
      } catch {
        // Worker shutdown is expected during process exit.
      }
    }
    if (this._nativeConnection && typeof this._nativeConnection.close === "function") {
      try {
        await this._nativeConnection.close();
      } catch {
        // The worker may already have closed the native channel.
      }
    }
    if (this._connection && typeof this._connection.close === "function") {
      try {
        await this._connection.close();
      } catch {
        // Client retries can race shutdown; the process is exiting anyway.
      }
    }
    this._connection = null;
    this._nativeConnection = null;
    this._worker = null;
    this._initialized = false;
  }
}
