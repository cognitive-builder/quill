// Event-sourced, JSONL-journaled in-process Durable Workflow Runtime adapter.
// Survives process restarts, memoizes completed steps for idempotent replay,
// supports human signals, durable timers, queries, and bounded batch queues.

import fs from "node:fs";
import path from "node:path";
import { createCipheriv, createDecipheriv, randomBytes, randomUUID } from "node:crypto";

export class LocalDurableRuntime {
  constructor({ journalFile = null, journal = null, cipherKey = null, aad = "quill-workflow-journal", now = () => new Date().toISOString() } = {}) {
    this.kind = journal ? "postgres" : "local";
    this.journal = journal;
    this.journalFile = journalFile;
    this.cipherKey = cipherKey ? Buffer.from(cipherKey) : null;
    this.aad = Buffer.from(String(aad || "quill-workflow-journal"), "utf8");
    this.now = now;
    this.workflows = new Map();
    this.idempotencyIndex = new Map();
    this.handlers = new Map();
    if (journal) for (const event of journal.events) this._apply(event);
    if (journalFile) this._replay();
  }

  _encodeLine(event) {
    const raw = JSON.stringify(event);
    if (!this.cipherKey) return raw;
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.cipherKey, iv);
    cipher.setAAD(this.aad);
    const ciphertext = Buffer.concat([cipher.update(raw, "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `enc:${iv.toString("hex")}:${tag.toString("hex")}:${ciphertext.toString("hex")}`;
  }

  _decodeLine(line) {
    if (line.startsWith("enc:")) {
      if (!this.cipherKey) throw new Error("Encrypted workflow journal requires cipherKey.");
      const parts = line.split(":");
      if (parts.length !== 4) throw new Error("Malformed encrypted journal line.");
      const iv = Buffer.from(parts[1], "hex");
      const tag = Buffer.from(parts[2], "hex");
      const ct = Buffer.from(parts[3], "hex");
      const decipher = createDecipheriv("aes-256-gcm", this.cipherKey, iv);
      decipher.setAAD(this.aad);
      decipher.setAuthTag(tag);
      const plain = Buffer.concat([decipher.update(ct), decipher.final()]).toString("utf8");
      return JSON.parse(plain);
    }
    return JSON.parse(line);
  }

  _append(event) {
    if (this.journal) return this.journal.append(event);
    if (!this.journalFile) return;
    fs.mkdirSync(path.dirname(this.journalFile), { recursive: true });
    fs.appendFileSync(this.journalFile, `${this._encodeLine(event)}\n`, { encoding: "utf8", mode: 0o600 });
  }

  _apply(event) {
    if (event.type === "workflow.started") {
      const wf = {
        workflowId: event.workflowId,
        workflowType: event.workflowType,
        idempotencyKey: event.idempotencyKey || null,
        status: "running",
        input: event.input || {},
        state: event.initialState || {},
        steps: {},
        signals: [],
        timers: [],
        result: null,
        error: null,
        createdAt: event.at,
        updatedAt: event.at,
      };
      this.workflows.set(wf.workflowId, wf);
      if (wf.idempotencyKey) this.idempotencyIndex.set(wf.idempotencyKey, wf.workflowId);
      return;
    }
    const wf = this.workflows.get(event.workflowId);
    if (!wf) return;
    wf.updatedAt = event.at;
    if (event.type === "step.completed") {
      wf.steps[event.stepName] = { status: "completed", output: event.output, at: event.at };
    } else if (event.type === "step.failed") {
      wf.steps[event.stepName] = { status: "failed", error: event.error, at: event.at };
    } else if (event.type === "workflow.signaled") {
      wf.signals.push({ name: event.signalName, payload: event.payload, at: event.at });
      if (event.statePatch && typeof event.statePatch === "object") {
        wf.state = { ...wf.state, ...event.statePatch };
      }
    } else if (event.type === "timer.scheduled") {
      wf.timers.push({
        timerId: event.timerId,
        fireAt: event.fireAt,
        reason: event.reason || "",
        fired: false,
        at: event.at,
      });
    } else if (event.type === "timer.cancelled") {
      wf.timers = wf.timers.filter((t) => t.timerId !== event.timerId);
    } else if (event.type === "timer.fired") {
      const timer = wf.timers.find((t) => t.timerId === event.timerId);
      if (timer) {
        timer.fired = true;
        timer.firedAt = event.at;
      }
    } else if (event.type === "workflow.completed") {
      wf.status = "completed";
      wf.result = event.result;
    } else if (event.type === "workflow.failed") {
      wf.status = "failed";
      wf.error = event.error;
    } else if (event.type === "workflow.cancelled") {
      wf.status = "cancelled";
      wf.error = event.reason || "Cancelled";
    }
  }

  _replay() {
    if (!this.journalFile || !fs.existsSync(this.journalFile)) return;
    const raw = fs.readFileSync(this.journalFile, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      if (!line.trim()) continue;
      try {
        this._apply(this._decodeLine(line));
      } catch {
        // Ignore truncated trailing line after crash
      }
    }
  }

  _record(event) {
    this._apply(event);
    this._append(event);
  }

  registerWorkflow(workflowType, definition) {
    this.handlers.set(workflowType, definition);
  }

  async startWorkflow(workflowType, { workflowId, input = {}, idempotencyKey = null, initialState = {} } = {}) {
    if (idempotencyKey && this.idempotencyIndex.has(idempotencyKey)) {
      const existingId = this.idempotencyIndex.get(idempotencyKey);
      return this.getWorkflow(existingId);
    }
    const id = workflowId || `${workflowType}-${randomUUID().slice(0, 12)}`;
    if (this.workflows.has(id)) return this.getWorkflow(id);
    this._record({
      type: "workflow.started",
      workflowId: id,
      workflowType,
      idempotencyKey,
      input,
      initialState,
      at: this.now(),
    });
    const def = this.handlers.get(workflowType);
    if (def?.onStart) {
      try {
        const res = await def.onStart(this._ctx(id), input);
        if (res?.complete) {
          this._record({ type: "workflow.completed", workflowId: id, result: res.result ?? null, at: this.now() });
        }
      } catch (err) {
        this._record({ type: "workflow.failed", workflowId: id, error: err.message, at: this.now() });
        throw err;
      }
    }
    return this.getWorkflow(id);
  }

  _ctx(workflowId) {
    return {
      workflowId,
      runStep: (stepName, fn) => this.runStep(workflowId, stepName, fn),
      scheduleTimer: (timer) => this.scheduleTimer(workflowId, timer),
      complete: (result) => this.completeWorkflow(workflowId, result),
    };
  }

  async runStep(workflowId, stepName, fn) {
    const wf = this.workflows.get(workflowId);
    if (!wf) throw Object.assign(new Error(`Workflow not found: ${workflowId}`), { status: 404 });
    // Durable memoization: return recorded step output if already completed before restart
    if (wf.steps[stepName]?.status === "completed") {
      return wf.steps[stepName].output;
    }
    try {
      const output = await fn();
      this._record({ type: "step.completed", workflowId, stepName, output, at: this.now() });
      return output;
    } catch (err) {
      this._record({ type: "step.failed", workflowId, stepName, error: err.message, at: this.now() });
      throw err;
    }
  }

  async signalWorkflow(workflowId, signalName, payload = {}) {
    const wf = this.workflows.get(workflowId);
    if (!wf) throw Object.assign(new Error(`Workflow not found: ${workflowId}`), { status: 404 });
    const def = this.handlers.get(wf.workflowType);
    let statePatch = null;
    let completion = null;
    if (def?.onSignal) {
      const outcome = await def.onSignal(this._ctx(workflowId), wf, signalName, payload);
      if (outcome?.statePatch) statePatch = outcome.statePatch;
      if (outcome?.complete) completion = outcome.result ?? true;
    }
    this._record({
      type: "workflow.signaled",
      workflowId,
      signalName,
      payload,
      statePatch,
      at: this.now(),
    });
    if (completion !== null) {
      this._record({ type: "workflow.completed", workflowId, result: completion, at: this.now() });
    }
    return this.getWorkflow(workflowId);
  }

  async queryWorkflow(workflowId, queryName = "status") {
    const wf = this.workflows.get(workflowId);
    if (!wf) throw Object.assign(new Error(`Workflow not found: ${workflowId}`), { status: 404 });
    const def = this.handlers.get(wf.workflowType);
    if (def?.onQuery) return def.onQuery(wf, queryName);
    return {
      workflowId: wf.workflowId,
      workflowType: wf.workflowType,
      status: wf.status,
      state: wf.state,
      stepCount: Object.keys(wf.steps).length,
      signalCount: wf.signals.length,
      pendingTimers: wf.timers.filter((t) => !t.fired).length,
    };
  }

  async scheduleTimer(workflowId, { timerId, fireAt, reason = "" }) {
    const wf = this.workflows.get(workflowId);
    if (!wf) throw Object.assign(new Error(`Workflow not found: ${workflowId}`), { status: 404 });
    const id = timerId || `tmr-${randomUUID().slice(0, 8)}`;
    if (!wf.timers.some((t) => t.timerId === id)) {
      this._record({ type: "timer.scheduled", workflowId, timerId: id, fireAt, reason, at: this.now() });
    }
    return id;
  }

  async cancelTimer(workflowId, timerId) {
    if (this.workflows.get(workflowId)?.timers.some((t) => t.timerId === timerId))
      this._record({ type: "timer.cancelled", workflowId, timerId, at: this.now() });
  }

  async fireDueTimers(asOfIso = this.now()) {
    const cutoff = Date.parse(asOfIso);
    const fired = [];
    for (const wf of this.workflows.values()) {
      if (wf.status !== "running") continue;
      for (const timer of wf.timers) {
        if (!timer.fired && Date.parse(timer.fireAt) <= cutoff) {
          this._record({ type: "timer.fired", workflowId: wf.workflowId, timerId: timer.timerId, at: asOfIso });
          fired.push({ workflowId: wf.workflowId, timerId: timer.timerId, reason: timer.reason });
        }
      }
    }
    return fired;
  }

  async completeWorkflow(workflowId, result = null) {
    const wf = this.workflows.get(workflowId);
    if (!wf) throw Object.assign(new Error(`Workflow not found: ${workflowId}`), { status: 404 });
    if (wf.status === "running") {
      this._record({ type: "workflow.completed", workflowId, result, at: this.now() });
    }
    return this.getWorkflow(workflowId);
  }

  async cancelWorkflow(workflowId, reason = "Cancelled by user") {
    const wf = this.workflows.get(workflowId);
    if (!wf) throw Object.assign(new Error(`Workflow not found: ${workflowId}`), { status: 404 });
    if (wf.status === "running") {
      this._record({ type: "workflow.cancelled", workflowId, reason, at: this.now() });
    }
    return this.getWorkflow(workflowId);
  }

  async enqueueBatch(queueName, items, workerFn, { concurrency = 4, workflowId = null } = {}) {
    const limit = Math.max(1, Math.min(32, concurrency));
    const results = new Array(items.length);
    let cursor = 0;
    const runNext = async () => {
      while (cursor < items.length) {
        const idx = cursor++;
        const item = items[idx];
        const exec = () => workerFn(item, idx);
        results[idx] = workflowId ? await this.runStep(workflowId, `${queueName}:${idx}`, exec) : await exec();
      }
    };
    await Promise.all(Array.from({ length: Math.min(limit, items.length) }, runNext));
    return results;
  }

  getWorkflow(workflowId) {
    const wf = this.workflows.get(workflowId);
    return wf ? structuredClone(wf) : null;
  }

  listWorkflows({ workflowType = null, status = null } = {}) {
    return [...this.workflows.values()]
      .filter((wf) => (!workflowType || wf.workflowType === workflowType) && (!status || wf.status === status))
      .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
      .map((wf) => structuredClone(wf));
  }

  info() {
    return {
      kind: this.kind,
      durable: Boolean(this.journalFile || this.journal),
      journalFile: this.journalFile ? path.basename(this.journalFile) : null,
      workflowCount: this.workflows.size,
      runningCount: [...this.workflows.values()].filter((w) => w.status === "running").length,
    };
  }

  async init() {}

  async refresh() {}

  async close() {}
}
