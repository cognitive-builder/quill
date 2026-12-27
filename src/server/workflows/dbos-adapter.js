// DBOS (@dbos-inc/dbos-sdk) Durable Workflow Runtime Adapter.
// Runs in-process inside Node.js backed solely by PostgreSQL — zero separate broker or cluster.
// Supports dynamic import of `@dbos-inc/dbos-sdk` in production and injected SDK in tests.

import { randomUUID } from "node:crypto";
import {
  RECORD_EVENT,
  SIGNAL_TOPIC,
  applySignal,
  applyStart,
  cancelTimerOnRecord,
  cloneRecord,
  createRecord,
  fireDueTimersOnRecord,
  mapEngineStatus,
  notFound,
  nowIso,
  queryView,
  scheduleTimerOnRecord,
} from "./records.js";

let liveRuntime = null;

export class DbosWorkflowRuntime {
  constructor({
    databaseUrl = process.env.DBOS_DATABASE_URL ||
      process.env.DBOS_SYSTEM_DATABASE_URL ||
      process.env.DATABASE_URL ||
      "",
    appName = process.env.QUILL_DBOS_APP_NAME || "quill-clm",
    sdk = null,
  } = {}) {
    this.kind = "dbos";
    this.databaseUrl = databaseUrl;
    this.appName = appName;
    this._sdk = sdk;
    this._sdkInjected = Boolean(sdk);
    this._initialized = false;
    this._handlers = new Map();
    this._queues = new Map();
    this._registered = new Map();
    this._index = new Map();
    this._liveWorkflow = null;
    this._batchWorkflow = null;
    this._batchWorkers = new Map();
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

  _dbos() {
    return this._sdk?.DBOS || this._sdk;
  }

  registerWorkflow(workflowType, definition) {
    this._handlers.set(workflowType, definition);
  }

  _ctx(record) {
    return {
      workflowId: record.workflowId,
      runStep: (stepName, fn) => this.runStep(record.workflowId, stepName, fn),
      recv: async (topic, timeoutSeconds) => this._dbos().recv(topic, { timeoutSeconds }),
      sleep: (ms) => this._dbos().sleep(ms),
      scheduleTimer: async (timer) => {
        scheduleTimerOnRecord(record, timer);
        return timer.timerId;
      },
      complete: async (result) => {
        record.status = "completed";
        record.result = result ?? null;
        record.updatedAt = nowIso();
        return record;
      },
    };
  }

  _remember(record) {
    if (!record?.workflowId) return;
    this._index.set(record.workflowId, { record: cloneRecord(record) });
  }

  async _publish(record) {
    this._remember(record);
    const DBOS = this._dbos();
    if (!this._sdkInjected && typeof DBOS.setEvent === "function" && DBOS.isWithinWorkflow?.()) {
      await DBOS.setEvent(RECORD_EVENT, cloneRecord(record));
    }
  }

  async _readRecord(workflowId, { waitSeconds = 0 } = {}) {
    const cached = this._index.get(workflowId)?.record;
    if (this._sdkInjected) return cached ? cloneRecord(cached) : null;
    const DBOS = this._dbos();
    if (typeof DBOS.getEvent === "function") {
      try {
        const event = await DBOS.getEvent(workflowId, RECORD_EVENT, { timeoutSeconds: waitSeconds });
        if (event) {
          this._remember(event);
          return cloneRecord(event);
        }
      } catch {
        // Fall through to status/cache when the event is not published yet.
      }
    }
    if (cached) return cloneRecord(cached);
    if (typeof DBOS.getWorkflowStatus === "function") {
      const status = await DBOS.getWorkflowStatus(workflowId);
      if (!status) return null;
      return createRecord({
        workflowId,
        workflowType: status.workflowName || "unknown",
        backend: "dbos",
        extra: { status: mapEngineStatus(status.status) },
      });
    }
    return null;
  }

  async _hydrate() {
    if (this._sdkInjected) return;
    const DBOS = this._dbos();
    if (typeof DBOS.listWorkflows !== "function") return;
    const listed = await DBOS.listWorkflows({ workflowName: "quillClmWorkflow" });
    for (const item of listed || []) {
      const record = await this._readRecord(item.workflowID, { waitSeconds: 0 });
      if (record) {
        if (record.status === "running") record.status = mapEngineStatus(item.status) === "running" ? "running" : mapEngineStatus(item.status);
        this._remember(record);
      }
    }
  }

  async _runLiveWorkflow(payload) {
    const runtime = liveRuntime || this;
    const DBOS = runtime._dbos();
    const workflowId = DBOS.workflowID || payload.workflowId;
    const record = createRecord({
      workflowId,
      workflowType: payload.workflowType,
      input: payload.input || {},
      initialState: payload.initialState || {},
      backend: "dbos",
    });
    if (payload.createdAt) {
      record.createdAt = payload.createdAt;
      record.updatedAt = payload.createdAt;
    }
    await applyStart(runtime._handlers, record, runtime._ctx(record));
    await runtime._publish(record);

    while (record.status === "running") {
      // Fixed recv timeout keeps recovery deterministic. Due timers are
      // evaluated after each wait rather than from a wall-clock delay.
      const message = await DBOS.recv(SIGNAL_TOPIC, { timeoutSeconds: 1 });
      if (!message) {
        fireDueTimersOnRecord(record, nowIso());
        await runtime._publish(record);
        continue;
      }
      if (message.type === "signal") {
        await applySignal(runtime._handlers, record, runtime._ctx(record), message.signalName, message.payload || {}, message.at || nowIso());
      } else if (message.type === "scheduleTimer") {
        scheduleTimerOnRecord(record, message);
      } else if (message.type === "cancelTimer") {
        cancelTimerOnRecord(record, message.timerId);
      } else if (message.type === "complete") {
        if (record.status === "running") {
          record.status = "completed";
          record.result = message.result ?? null;
          record.updatedAt = nowIso();
        }
      } else if (message.type === "cancel") {
        if (record.status === "running") {
          record.status = "cancelled";
          record.error = message.reason || "Cancelled";
          record.updatedAt = nowIso();
        }
      } else if (message.type === "step") {
        if (record.steps[message.stepName]?.status !== "completed") {
          record.steps[message.stepName] = { status: "completed", output: message.output, at: nowIso() };
          record.updatedAt = nowIso();
        }
      }
      await runtime._publish(record);
    }
    await runtime._publish(record);
    return record.result;
  }

  async _runBatchItem(payload) {
    const runtime = liveRuntime || this;
    const worker = runtime._batchWorkers.get(payload.queueName);
    if (typeof worker !== "function") {
      throw new Error(`No batch worker registered for queue ${payload.queueName}`);
    }
    const exec = () => worker(payload.item, payload.index);
    if (payload.parentWorkflowId) {
      return runtime.runStep(payload.parentWorkflowId, `batch:${payload.index}`, exec);
    }
    return exec();
  }

  async init() {
    if (this._initialized) return;
    const sdk = await this._loadSdk();
    const DBOS = sdk.DBOS || sdk;
    if (this._sdkInjected) {
      if (typeof DBOS.setConfig === "function") {
        DBOS.setConfig({ name: this.appName, databaseUrl: this.databaseUrl });
      }
      if (typeof DBOS.launch === "function") await DBOS.launch();
      this._initialized = true;
      return;
    }

    liveRuntime = this;
    if (typeof DBOS.setConfig === "function") {
      DBOS.setConfig({
        name: this.appName,
        systemDatabaseUrl: this.databaseUrl,
        databaseUrl: this.databaseUrl,
      });
    }
    this._liveWorkflow = DBOS.registerWorkflow((payload) => this._runLiveWorkflow(payload), {
      name: "quillClmWorkflow",
    });
    this._batchWorkflow = DBOS.registerWorkflow((payload) => this._runBatchItem(payload), {
      name: "quillBatchItem",
    });
    await DBOS.launch();
    this._initialized = true;
    await this._hydrate();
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

  async startWorkflow(workflowType, { workflowId, input = {}, idempotencyKey = null, initialState = {} } = {}) {
    if (this._sdkInjected) {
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

    await this.init();
    const DBOS = this._dbos();
    const id = workflowId || idempotencyKey || `${workflowType}-${randomUUID().slice(0, 12)}`;
    const existing = await this._readRecord(id, { waitSeconds: 0 });
    if (existing) return existing;
    const handle = await DBOS.startWorkflow(this._liveWorkflow, { workflowID: id })({
      workflowId: id,
      workflowType,
      input,
      initialState,
      createdAt: new Date().toISOString(),
    });
    const record = (await this._readRecord(handle.workflowID || id, { waitSeconds: 5 })) ||
      createRecord({ workflowId: id, workflowType, input, initialState, backend: "dbos" });
    this._index.set(record.workflowId, { record, handle });
    return cloneRecord(record);
  }

  async runStep(workflowId, stepName, fn) {
    await this.init();
    if (this._sdkInjected) {
      const DBOS = this._dbos();
      if (typeof DBOS.runStep === "function") {
        return DBOS.runStep(fn, { name: `${workflowId}:${stepName}` });
      }
      return fn();
    }
    const record = (await this._readRecord(workflowId, { waitSeconds: 2 })) || this.getWorkflow(workflowId);
    if (record?.steps?.[stepName]?.status === "completed") return record.steps[stepName].output;
    const DBOS = this._dbos();
    const output =
      typeof DBOS.runStep === "function" && DBOS.isWithinWorkflow?.()
        ? await DBOS.runStep(fn, { name: `${workflowId}:${stepName}` })
        : await fn();
    if (record) {
      await DBOS.send(workflowId, { type: "step", stepName, output }, SIGNAL_TOPIC);
      const updated = await this._waitFor(workflowId, (next) => next.steps?.[stepName]?.status === "completed");
      if (updated) this._remember(updated);
    }
    return output;
  }

  async signalWorkflow(workflowId, signalName, payload = {}) {
    await this.init();
    const DBOS = this._dbos();
    if (this._sdkInjected) {
      if (typeof DBOS.send === "function") await DBOS.send(workflowId, payload, signalName);
      const entry = this._index.get(workflowId);
      if (entry) {
        entry.record.updatedAt = new Date().toISOString();
        return structuredClone(entry.record);
      }
      return { workflowId, status: "signaled", signalName, backend: "dbos" };
    }
    const current = await this._readRecord(workflowId, { waitSeconds: 2 });
    if (!current) throw notFound(workflowId);
    await DBOS.send(workflowId, { type: "signal", signalName, payload, at: nowIso() }, SIGNAL_TOPIC);
    const updated = await this._waitFor(workflowId, (record) => record.signals.length > current.signals.length || record.status !== "running");
    return updated;
  }

  async queryWorkflow(workflowId, queryName = "status") {
    await this.init();
    const DBOS = this._dbos();
    if (this._sdkInjected) {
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
    const record = await this._readRecord(workflowId, { waitSeconds: 2 });
    if (!record) throw notFound(workflowId);
    return queryView(record, queryName);
  }

  async scheduleTimer(workflowId, { timerId, fireAt, reason = "" }) {
    if (this._sdkInjected) {
      const entry = this._index.get(workflowId);
      const id = timerId || `dbos-tmr-${randomUUID().slice(0, 8)}`;
      if (entry) {
        entry.record.timers = [...(entry.record.timers || []), { timerId: id, fireAt, reason }];
      }
      return id;
    }
    await this.init();
    const record = await this._readRecord(workflowId, { waitSeconds: 2 });
    if (!record) throw notFound(workflowId);
    const id = timerId || `dbos-tmr-${randomUUID().slice(0, 8)}`;
    await this._dbos().send(workflowId, { type: "scheduleTimer", timerId: id, fireAt, reason }, SIGNAL_TOPIC);
    await this._waitFor(workflowId, (next) => next.timers.some((t) => t.timerId === id));
    return id;
  }

  async cancelTimer(workflowId, timerId) {
    if (this._sdkInjected) return;
    await this.init();
    const record = await this._readRecord(workflowId, { waitSeconds: 1 });
    if (!record?.timers?.some((t) => t.timerId === timerId)) return;
    await this._dbos().send(workflowId, { type: "cancelTimer", timerId }, SIGNAL_TOPIC);
    await this._waitFor(workflowId, (next) => !next.timers.some((t) => t.timerId === timerId));
  }

  async fireDueTimers(asOfIso = nowIso()) {
    if (this._sdkInjected) return [];
    await this.init();
    await this._hydrate();
    const fired = [];
    for (const workflowId of this._index.keys()) {
      const record = await this._readRecord(workflowId, { waitSeconds: 0 });
      if (!record) continue;
      const due = fireDueTimersOnRecord(cloneRecord(record), asOfIso);
      fired.push(...due);
    }
    return fired;
  }

  async completeWorkflow(workflowId, result = null) {
    if (this._sdkInjected) {
      const entry = this._index.get(workflowId);
      if (entry) entry.record.status = "completed";
      return entry ? structuredClone(entry.record) : { workflowId, status: "completed", backend: "dbos" };
    }
    await this.init();
    const record = await this._readRecord(workflowId, { waitSeconds: 2 });
    if (!record) throw notFound(workflowId);
    if (record.status === "running") {
      await this._dbos().send(workflowId, { type: "complete", result }, SIGNAL_TOPIC);
    }
    return this._waitFor(workflowId, (next) => next.status !== "running");
  }

  async enqueueBatch(queueName, items, workerFn, { concurrency = 4, workflowId = null } = {}) {
    await this.init();
    const sdk = await this._loadSdk();
    const WorkflowQueue = sdk.WorkflowQueue;
    const DBOS = sdk.DBOS || sdk;
    if (this._sdkInjected) {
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

    this._batchWorkers.set(queueName, workerFn);
    const scopedQueue = `${this.appName}.${queueName}`.replace(/[^A-Za-z0-9._-]/g, "_");
    const queue = await DBOS.registerQueue(scopedQueue, {
      workerConcurrency: Math.max(1, Math.min(32, concurrency)),
      globalConcurrency: Math.max(1, Math.min(32, concurrency)),
    });
    this._queues.set(queueName, queue);
    const handles = [];
    for (let idx = 0; idx < items.length; idx++) {
      const itemWorkflowId = `${workflowId || queueName}-${queueName}-${idx}-${randomUUID().slice(0, 8)}`;
      handles.push(
        await DBOS.startWorkflow(this._batchWorkflow, {
          workflowID: itemWorkflowId,
          queueName: queue.name,
        })({
          queueName,
          item: items[idx],
          index: idx,
          parentWorkflowId: workflowId,
        }),
      );
    }
    return Promise.all(handles.map((h) => h.getResult()));
  }

  async cancelWorkflow(workflowId, reason = "Cancelled by user") {
    await this.init();
    const DBOS = this._dbos();
    if (this._sdkInjected) {
      if (typeof DBOS.cancelWorkflow === "function") await DBOS.cancelWorkflow(workflowId);
      const entry = this._index.get(workflowId);
      if (entry) entry.record.status = "cancelled";
      return entry ? structuredClone(entry.record) : { workflowId, status: "cancelled", backend: "dbos" };
    }
    const record = await this._readRecord(workflowId, { waitSeconds: 1 });
    if (!record) throw notFound(workflowId);
    if (record.status === "running") {
      await DBOS.send(workflowId, { type: "cancel", reason }, SIGNAL_TOPIC);
      if (typeof DBOS.cancelWorkflow === "function") {
        try {
          await DBOS.cancelWorkflow(workflowId);
        } catch {
          // The workflow may already be completing from the cancel command.
        }
      }
    }
    return (await this._readRecord(workflowId, { waitSeconds: 2 })) || { ...record, status: "cancelled" };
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

  async refresh() {
    if (!this._initialized || this._sdkInjected) return;
    await this._hydrate();
  }

  async _waitFor(workflowId, predicate, { attempts = 40, delayMs = 50 } = {}) {
    for (let i = 0; i < attempts; i++) {
      const record = await this._readRecord(workflowId, { waitSeconds: 1 });
      if (record && predicate(record)) return record;
      await new Promise((resolve) => setTimeout(resolve, delayMs));
    }
    return this._readRecord(workflowId, { waitSeconds: 1 });
  }

  async close() {
    if (this._initialized && this._sdk) {
      const DBOS = this._sdk.DBOS || this._sdk;
      if (typeof DBOS.shutdown === "function") await DBOS.shutdown();
    }
    if (liveRuntime === this) liveRuntime = null;
    this._initialized = false;
  }
}
