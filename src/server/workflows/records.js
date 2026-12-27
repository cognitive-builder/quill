// Shared workflow-record helpers for the DBOS and Temporal adapters.
// Domain rules stay in src/domain/*; these helpers only shape durable runtime state.

export const RECORD_EVENT = "quill.record";
export const SIGNAL_TOPIC = "quill";

export function nowIso() {
  return new Date().toISOString();
}

export function createRecord({
  workflowId,
  workflowType,
  input = {},
  initialState = {},
  backend,
  extra = {},
} = {}) {
  const at = nowIso();
  return {
    workflowId,
    workflowType,
    status: "running",
    input,
    state: { ...initialState },
    steps: {},
    signals: [],
    timers: [],
    result: null,
    error: null,
    createdAt: at,
    updatedAt: at,
    backend,
    ...extra,
  };
}

export function cloneRecord(record) {
  return record ? structuredClone(record) : null;
}

export function mapEngineStatus(status) {
  const value = String(status || "").toUpperCase();
  if (["SUCCESS", "COMPLETED", "CONTINUED_AS_NEW"].includes(value)) return "completed";
  if (["CANCELLED", "CANCELED", "TERMINATED"].includes(value)) return "cancelled";
  if (["ERROR", "FAILED", "TIMED_OUT", "MAX_RECOVERY_ATTEMPTS_EXCEEDED"].includes(value)) return "failed";
  return "running";
}

export function queryView(record, queryName = "status") {
  if (!record) return null;
  return {
    workflowId: record.workflowId,
    workflowType: record.workflowType,
    queryName,
    status: record.status,
    state: record.state,
    stepCount: Object.keys(record.steps || {}).length,
    signalCount: (record.signals || []).length,
    pendingTimers: (record.timers || []).filter((t) => !t.fired).length,
    result: record.result,
    backend: record.backend,
  };
}

export function nextTimerDelayMs(record, now = Date.now()) {
  const pending = (record?.timers || []).filter((t) => !t.fired && t.fireAt);
  if (!pending.length) return null;
  const next = Math.min(...pending.map((t) => Date.parse(t.fireAt)));
  if (!Number.isFinite(next)) return null;
  return Math.max(0, next - now);
}

export function fireDueTimersOnRecord(record, asOfIso = nowIso()) {
  const cutoff = Date.parse(asOfIso);
  const fired = [];
  if (!record || record.status !== "running") return fired;
  for (const timer of record.timers || []) {
    if (!timer.fired && Date.parse(timer.fireAt) <= cutoff) {
      timer.fired = true;
      timer.firedAt = asOfIso;
      fired.push({ workflowId: record.workflowId, timerId: timer.timerId, reason: timer.reason });
    }
  }
  if (fired.length) record.updatedAt = asOfIso;
  return fired;
}

export async function applyStart(handlers, record, ctx) {
  const def = handlers.get(record.workflowType);
  if (!def?.onStart) return record;
  const res = await def.onStart(ctx, record.input);
  if (res?.complete) {
    record.status = "completed";
    record.result = res.result ?? null;
    record.updatedAt = nowIso();
  }
  return record;
}

export async function applySignal(handlers, record, ctx, signalName, payload = {}, at = nowIso()) {
  const def = handlers.get(record.workflowType);
  let statePatch = null;
  let completion = null;
  if (def?.onSignal) {
    const outcome = await def.onSignal(ctx, record, signalName, payload);
    if (outcome?.statePatch) statePatch = outcome.statePatch;
    if (outcome?.complete) completion = outcome.result ?? true;
  }
  record.signals.push({ name: signalName, payload, at });
  if (statePatch && typeof statePatch === "object") {
    record.state = { ...record.state, ...statePatch };
  }
  if (completion !== null) {
    record.status = "completed";
    record.result = completion;
  }
  record.updatedAt = at;
  return record;
}

export function scheduleTimerOnRecord(record, { timerId, fireAt, reason = "" }) {
  const id = timerId || `tmr-${Math.random().toString(16).slice(2, 10)}`;
  if (!record.timers.some((t) => t.timerId === id)) {
    record.timers.push({
      timerId: id,
      fireAt,
      reason,
      fired: false,
      at: nowIso(),
    });
    record.updatedAt = nowIso();
  }
  return id;
}

export function cancelTimerOnRecord(record, timerId) {
  if (!record) return;
  record.timers = (record.timers || []).filter((t) => t.timerId !== timerId);
  record.updatedAt = nowIso();
}

export function notFound(workflowId) {
  return Object.assign(new Error(`Workflow not found: ${workflowId}`), { status: 404 });
}
