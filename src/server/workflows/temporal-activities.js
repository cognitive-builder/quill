// Temporal activities run in the Node.js worker process and may call Quill handlers.

import {
  applySignal,
  applyStart,
  cancelTimerOnRecord,
  createRecord,
  fireDueTimersOnRecord,
  nowIso,
  scheduleTimerOnRecord,
} from "./records.js";

let boundRuntime = null;

export function bindTemporalRuntime(runtime) {
  boundRuntime = runtime;
}

function handlers() {
  return boundRuntime?._handlers || new Map();
}

function ctxFor(record) {
  return {
    workflowId: record.workflowId,
    runStep: async (stepName, fn) => {
      if (record.steps[stepName]?.status === "completed") return record.steps[stepName].output;
      const output = await fn();
      record.steps[stepName] = { status: "completed", output, at: nowIso() };
      return output;
    },
    scheduleTimer: async (timer) => scheduleTimerOnRecord(record, timer),
    complete: async (result) => {
      record.status = "completed";
      record.result = result ?? null;
      record.updatedAt = nowIso();
      return record;
    },
  };
}

export async function startRecord({ workflowId, workflowType, input, initialState }) {
  const record = createRecord({
    workflowId,
    workflowType,
    input,
    initialState,
    backend: "temporal",
  });
  await applyStart(handlers(), record, ctxFor(record));
  boundRuntime?._remember(record);
  return record;
}

export async function applyCommand({ record, command }) {
  const next = structuredClone(record);
  const ctx = ctxFor(next);
  const type = command?.type || "signal";
  if (type === "signal") {
    await applySignal(handlers(), next, ctx, command.signalName, command.payload || {}, command.at);
  } else if (type === "scheduleTimer") {
    scheduleTimerOnRecord(next, command);
  } else if (type === "cancelTimer") {
    cancelTimerOnRecord(next, command.timerId);
  } else if (type === "complete") {
    if (next.status === "running") {
      next.status = "completed";
      next.result = command.result ?? null;
      next.updatedAt = nowIso();
    }
  } else if (type === "cancel") {
    if (next.status === "running") {
      next.status = "cancelled";
      next.error = command.reason || "Cancelled";
      next.updatedAt = nowIso();
    }
  } else if (type === "step") {
    if (next.steps[command.stepName]?.status !== "completed") {
      next.steps[command.stepName] = {
        status: "completed",
        output: command.output,
        at: nowIso(),
      };
      next.updatedAt = nowIso();
    }
  }
  boundRuntime?._remember(next);
  return next;
}

export async function fireDueTimers({ record, asOf }) {
  const next = structuredClone(record);
  fireDueTimersOnRecord(next, asOf);
  boundRuntime?._remember(next);
  return next;
}

export async function runBatchItem({ item }) {
  return item;
}
