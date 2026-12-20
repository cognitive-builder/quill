// DBOS (@dbos-inc/dbos-sdk) Durable Workflow Runtime Adapter.
// Runs in-process inside Node.js backed solely by PostgreSQL — zero separate broker or cluster.
// Supports dynamic import of `@dbos-inc/dbos-sdk` in production and injected SDK in tests.

import { randomUUID } from "node:crypto";

export class DbosWorkflowRuntime {
  constructor({
    databaseUrl = process.env.DBOS_DATABASE_URL || process.env.DATABASE_URL || "",
    appName = "quill-clm",
    sdk = null,
  } = {}) {
    this.kind = "dbos";
    this.databaseUrl = databaseUrl;
    this.appName = appName;
    this._sdk = sdk;
    this._initialized = false;
    this._handlers = new Map();
    this._queues = new Map();
    this._registered = new Map();
    this._index = new Map();
  }

  async _loadSdk() {
    if (this._sdk) return this._sdk;
    try {
      const mod = await import("@dbos-inc/dbos-sdk");
      this._sdk = mod.DBOS ? mod : mod.default || mod;
      return this._sdk;
    } catch (err) {
      const wrapped = new Error(
        "DBOS runtime selected (QUILL_WORKFLOW_RUNTIME=dbos), but '@dbos-inc/dbos-sdk' is not installed. Run `npm install @dbos-inc/dbos-sdk` and configure DBOS_DATABASE_URL (see deploy/docker-compose.dbos.yml).",
      );
      wrapped.code = "DBOS_SDK_MISSING";
      wrapped.cause = err;
      throw wrapped;
    }
  }

  async init() {
    if (this._initialized) return;
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    if (typeof DBOS.setConfig === "function") {
      DBOS.setConfig({
        name: this.appName,
        databaseUrl: this.databaseUrl,
      });
    }
    if (typeof DBOS.launch === "function") {
      await DBOS.launch();
    }
    this._initialized = true;
  }

  registerWorkflow(workflowType, definition) {
    this._handlers.set(workflowType, definition);
  }

  async _ensureRegistered(workflowType) {
    await this.init();
    if (this._registered.has(workflowType)) return this._registered.get(workflowType);
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    const def = this._handlers.get(workflowType);
    const impl = async (input) => {
      const workflowId = DBOS.workflowID || input?.workflowId || randomUUID();
      const ctx = {
        workflowId,
        runStep: (stepName, fn) =>
          typeof DBOS.runStep === "function" ? DBOS.runStep(fn, { name: stepName }) : fn(),
        recv: (topic, timeoutSeconds) =>
          typeof DBOS.recv === "function" ? DBOS.recv(topic, timeoutSeconds) : null,
        sleep: (ms) => (typeof DBOS.sleep === "function" ? DBOS.sleep(ms) : Promise.resolve()),
        scheduleTimer: async ({ fireAt }) => {
          const delay = Math.max(0, Date.parse(fireAt) - Date.now());
          if (delay > 0 && typeof DBOS.sleep === "function") await DBOS.sleep(delay);
        },
        complete: async (result) => result,
      };
      if (def?.onStart) return def.onStart(ctx, input);
      return { started: true, workflowType, input };
    };
    const wrapped =
      typeof DBOS.registerWorkflow === "function"
        ? DBOS.registerWorkflow(impl, { name: `quill:${workflowType}` })
        : impl;
    this._registered.set(workflowType, wrapped);
    return wrapped;
  }

  async startWorkflow(workflowType, { workflowId, input = {}, idempotencyKey = null } = {}) {
    const fn = await this._ensureRegistered(workflowType);
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    const id = workflowId || idempotencyKey || `${workflowType}-${randomUUID().slice(0, 12)}`;
    const handle =
      typeof DBOS.startWorkflow === "function"
        ? await DBOS.startWorkflow(fn, { workflowID: id })(input)
        : { workflowID: id, getResult: () => fn({ ...input, workflowId: id }), getStatus: async () => ({ status: "PENDING" }) };
    const record = {
      workflowId: handle.workflowID || id,
      workflowType,
      status: "running",
      input,
      backend: "dbos",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    this._index.set(record.workflowId, { record, handle });
    return structuredClone(record);
  }

  async runStep(workflowId, stepName, fn) {
    await this.init();
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    if (typeof DBOS.runStep === "function") {
      return DBOS.runStep(fn, { name: `${workflowId}:${stepName}` });
    }
    return fn();
  }

  async signalWorkflow(workflowId, signalName, payload = {}) {
    await this.init();
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    if (typeof DBOS.send === "function") {
      await DBOS.send(workflowId, payload, signalName);
    }
    const entry = this._index.get(workflowId);
    if (entry) {
      entry.record.updatedAt = new Date().toISOString();
      return structuredClone(entry.record);
    }
    return { workflowId, status: "signaled", signalName, backend: "dbos" };
  }

  async queryWorkflow(workflowId, queryName = "status") {
    await this.init();
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    if (typeof DBOS.getWorkflowStatus === "function") {
      const status = await DBOS.getWorkflowStatus(workflowId);
      return { workflowId, queryName, backend: "dbos", ...(status || {}) };
    }
    const entry = this._index.get(workflowId);
    return {
      workflowId,
      queryName,
      backend: "dbos",
      status: entry?.record?.status || "unknown",
    };
  }

  async scheduleTimer(workflowId, { timerId, fireAt, reason = "" }) {
    const entry = this._index.get(workflowId);
    const id = timerId || `dbos-tmr-${randomUUID().slice(0, 8)}`;
    if (entry) {
      entry.record.timers = [...(entry.record.timers || []), { timerId: id, fireAt, reason }];
    }
    return id;
  }

  async enqueueBatch(queueName, items, workerFn, { concurrency = 4 } = {}) {
    await this.init();
    const sdk = await this._loadSdk();
    const WorkflowQueue = sdk.WorkflowQueue;
    const DBOS = sdk.DBOS || sdk;
    if (WorkflowQueue && typeof DBOS.startWorkflow === "function") {
      let queue = this._queues.get(queueName);
      if (!queue) {
        queue = new WorkflowQueue(queueName, { concurrency });
        this._queues.set(queueName, queue);
      }
      const handles = await Promise.all(
        items.map((item, idx) =>
          DBOS.startWorkflow(workerFn, { queueName: queue.name })(item, idx),
        ),
      );
      return Promise.all(handles.map((h) => (typeof h.getResult === "function" ? h.getResult() : h)));
    }
    // Bounded concurrency fallback if SDK stub omits WorkflowQueue
    const limit = Math.max(1, Math.min(32, concurrency));
    const results = new Array(items.length);
    let i = 0;
    const pump = async () => {
      while (i < items.length) {
        const idx = i++;
        results[idx] = await workerFn(items[idx], idx);
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, pump));
    return results;
  }

  async cancelWorkflow(workflowId) {
    await this.init();
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    if (typeof DBOS.cancelWorkflow === "function") await DBOS.cancelWorkflow(workflowId);
    const entry = this._index.get(workflowId);
    if (entry) entry.record.status = "cancelled";
    return entry ? structuredClone(entry.record) : { workflowId, status: "cancelled", backend: "dbos" };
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
      kind: "dbos",
      durable: true,
      appName: this.appName,
      configured: Boolean(this.databaseUrl),
      workflowCount: this._index.size,
    };
  }

  async close() {
    if (this._initialized && this._sdk) {
      const DBOS = this._sdk.DBOS || this._sdk;
      if (typeof DBOS.shutdown === "function") await DBOS.shutdown();
    }
    this._initialized = false;
  }
}
