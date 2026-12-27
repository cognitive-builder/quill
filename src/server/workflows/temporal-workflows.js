// Temporal workflow definitions for Quill CLM.
// This file is bundled into the Temporal workflow sandbox: no Node.js APIs.

import {
  condition,
  defineQuery,
  defineSignal,
  proxyActivities,
  setHandler,
  sleep,
  workflowInfo,
} from "@temporalio/workflow";

const commandSignal = defineSignal("quillCommand");
const statusQuery = defineQuery("status");
const recordQuery = defineQuery("record");
const pendingQuery = defineQuery("pendingApprovals");
const progressQuery = defineQuery("progress");
const missingQuery = defineQuery("missingVariables");
const alertsQuery = defineQuery("upcomingAlerts");

const activities = proxyActivities({
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 5, initialInterval: "2s", backoffCoefficient: 2 },
});

function nextDelayMs(record) {
  const pending = (record.timers || []).filter((t) => !t.fired && t.fireAt);
  if (!pending.length) return null;
  const next = Math.min(...pending.map((t) => Date.parse(t.fireAt)));
  if (!Number.isFinite(next)) return null;
  return Math.max(0, next - Date.now());
}

async function runClmWorkflow(workflowType, payload = {}) {
  const input = payload.input || payload;
  const initialState = payload.initialState || {};
  let record = await activities.startRecord({
    workflowId: payload.workflowId || workflowInfo().workflowId,
    workflowType,
    input,
    initialState,
  });
  const commands = [];

  setHandler(commandSignal, (command) => {
    commands.push(command || {});
  });
  setHandler(statusQuery, () => record);
  setHandler(recordQuery, () => record);
  setHandler(pendingQuery, () => ({
    remainingOpen: record.state?.remainingOpen ?? null,
    status: record.status,
  }));
  setHandler(progressQuery, () => ({
    completedCells: record.state?.completedCells ?? 0,
    totalCells: record.state?.totalCells ?? 0,
    status: record.status,
  }));
  setHandler(missingQuery, () => ({
    variables: record.state?.variables || {},
    status: record.status,
  }));
  setHandler(alertsQuery, () => ({
    timers: record.timers || [],
    status: record.status,
  }));

  while (record.status === "running") {
    const delay = nextDelayMs(record);
    if (commands.length) {
      const command = commands.shift();
      record = await activities.applyCommand({ record, command });
      continue;
    }
    if (delay === 0) {
      record = await activities.fireDueTimers({ record, asOf: new Date().toISOString() });
      continue;
    }
    await Promise.race([
      condition(() => commands.length > 0 || record.status !== "running"),
      delay == null ? sleep("1 hour") : sleep(delay),
    ]);
    if (!commands.length && record.status === "running") {
      record = await activities.fireDueTimers({ record, asOf: new Date().toISOString() });
    }
  }
  return record.result;
}

export async function contractApprovalLifecycleWorkflow(payload) {
  return runClmWorkflow("contract_approval_cycle", payload);
}

export async function guidedIntakeSessionWorkflow(payload) {
  return runClmWorkflow("guided_intake_session", payload);
}

export async function batchMatrixExtractionWorkflow(payload) {
  return runClmWorkflow("batch_matrix_extraction", payload);
}

export async function renewalObligationWatchWorkflow(payload) {
  return runClmWorkflow("renewal_obligation_watch", payload);
}

export async function quillClmWorkflow(payload) {
  return runClmWorkflow(payload.workflowType, payload);
}
