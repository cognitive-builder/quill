#!/usr/bin/env node
// Live DBOS / Temporal workflow runner for restart-recovery evidence.
// Usage:
//   node scripts/live-workflow-runtime.js --runtime dbos --phase start --state /tmp/quill-live.json
//   node scripts/live-workflow-runtime.js --runtime dbos --phase recover --state /tmp/quill-live.json

import fs from "node:fs";
import { createWorkflowRuntime } from "../src/server/workflow-runtime.js";

function arg(name, fallback = null) {
  const idx = process.argv.indexOf(`--${name}`);
  return idx >= 0 ? process.argv[idx + 1] : fallback;
}

const kind = arg("runtime", process.env.QUILL_WORKFLOW_RUNTIME || "dbos");
const phase = arg("phase", "start");
const stateFile = arg("state", `/tmp/quill-live-${kind}.json`);
const stamp = arg("stamp", Date.now().toString(36));

function log(event, data = {}) {
  console.log(JSON.stringify({ at: new Date().toISOString(), event, ...data }));
}

function runtimeOptions() {
  if (kind === "dbos") {
    return {
      kind: "dbos",
      dbos: {
        databaseUrl:
          process.env.DBOS_DATABASE_URL ||
          process.env.DBOS_SYSTEM_DATABASE_URL ||
          "postgres://quill:quill@localhost:5432/quill",
        appName: process.env.QUILL_DBOS_APP_NAME || "quill-clm",
      },
    };
  }
  return {
    kind: "temporal",
    temporal: {
      address: process.env.TEMPORAL_ADDRESS || "localhost:7233",
      taskQueue: process.env.TEMPORAL_TASK_QUEUE || "quill-clm",
    },
  };
}

async function startPhase(runtime) {
  const ids = {
    approval: `live-approval-${stamp}`,
    intake: `live-intake-${stamp}`,
    renewal: `live-renewal-${stamp}`,
    batch: `live-batch-${stamp}`,
  };
  const fireAt = new Date(Date.now() + 4000).toISOString();

  const approval = await runtime.startWorkflow("contract_approval_cycle", {
    workflowId: ids.approval,
    input: {
      reviewId: "rev-live",
      title: "Live MSA",
      slaDueAt: new Date(Date.now() + 86_400_000).toISOString(),
      stepIds: ["legal", "finance"],
    },
    initialState: { remainingOpen: 2 },
  });
  await runtime.signalWorkflow(ids.approval, "nudgeApprover", { stepId: "legal" });
  log("approval.started", { workflow: runtime.getWorkflow(ids.approval) || approval });

  const intake = await runtime.startWorkflow("guided_intake_session", {
    workflowId: ids.intake,
    input: { sessionId: "sess-live", workflowId: "wf-enterprise-saas", title: "Live intake" },
  });
  await runtime.signalWorkflow(ids.intake, "submitAnswers", {
    status: "in_progress",
    variables: { counterpartyName: "Northwind" },
  });
  log("intake.started", { workflow: runtime.getWorkflow(ids.intake) || intake });

  const renewal = await runtime.startWorkflow("renewal_obligation_watch", {
    workflowId: ids.renewal,
    input: {
      docId: "doc-live",
      title: "Live renewal",
      alerts: [{ obligationId: "obl-live", daysBefore: 90, fireAt, title: "90-day renewal notice" }],
    },
  });
  log("renewal.started", { workflow: runtime.getWorkflow(ids.renewal) || renewal, fireAt });

  const batch = await runtime.startWorkflow("batch_matrix_extraction", {
    workflowId: ids.batch,
    input: { matrixId: "mx-live", docCount: 4 },
  });
  const executions = [];
  const batchResults = await runtime.enqueueBatch(
    "live_extract",
    ["alpha", "bravo", "charlie", "delta"],
    async (item, idx) => {
      executions.push({ item, idx, at: new Date().toISOString() });
      return { item, idx, extracted: item.toUpperCase() };
    },
    { concurrency: 2, workflowId: ids.batch },
  );
  await runtime.signalWorkflow(ids.batch, "batchProgress", {
    completedCells: 2,
    totalCells: 4,
  });
  log("batch.partial", {
    workflow: runtime.getWorkflow(ids.batch) || batch,
    batchResults,
    executions,
  });

  const state = { kind, stamp, ids, fireAt, executions };
  fs.writeFileSync(stateFile, JSON.stringify(state, null, 2));
  log("phase.start.complete", { stateFile, ids });
  if (process.argv.includes("--hold")) {
    log("phase.start.holding", { pid: process.pid });
    await new Promise(() => {});
  }
}

async function recoverPhase(runtime) {
  const state = JSON.parse(fs.readFileSync(stateFile, "utf8"));
  await runtime.refresh();
  const listed = runtime.listWorkflows();
  log("recover.listed", {
    count: listed.length,
    ids: listed.map((w) => w.workflowId),
    workflows: listed.filter((w) => Object.values(state.ids).includes(w.workflowId)),
  });

  for (const [name, id] of Object.entries(state.ids)) {
    const wf = runtime.getWorkflow(id) || (await runtime.queryWorkflow(id));
    if (!wf) throw new Error(`Missing ${name} workflow ${id} after restart`);
    log(`recover.${name}`, { workflow: wf });
  }

  const approval = await runtime.signalWorkflow(state.ids.approval, "approvalDecision", {
    stepId: "legal",
    decision: "approved",
    remainingOpen: 1,
  });
  const approvalDone = await runtime.signalWorkflow(state.ids.approval, "approvalDecision", {
    stepId: "finance",
    decision: "approved",
    remainingOpen: 0,
  });
  log("recover.approval.completed", { approval, approvalDone });

  const intakeDone = await runtime.signalWorkflow(state.ids.intake, "submitAnswers", {
    status: "completed",
    variables: { counterpartyName: "Northwind", termMonths: 12 },
  });
  log("recover.intake.completed", { intakeDone });

  const waitMs = Math.max(0, Date.parse(state.fireAt) - Date.now()) + 1500;
  await new Promise((resolve) => setTimeout(resolve, waitMs));
  await runtime.refresh();
  const renewal = runtime.getWorkflow(state.ids.renewal) || (await runtime.queryWorkflow(state.ids.renewal));
  log("recover.renewal.timer", { renewal, fired: renewal.timers?.some((t) => t.fired) || renewal.pendingTimers === 0 });

  let replayExecutions = 0;
  const replay = await runtime.enqueueBatch(
    "live_extract",
    ["alpha", "bravo", "charlie", "delta"],
    async (item, idx) => {
      replayExecutions += 1;
      return { item, idx, extracted: `${item.toUpperCase()}-replay` };
    },
    { concurrency: 2, workflowId: state.ids.batch },
  );
  const batchDone = await runtime.signalWorkflow(state.ids.batch, "batchProgress", {
    completedCells: 4,
    totalCells: 4,
  });
  log("recover.batch", { replay, replayExecutions, batchDone });
  log("phase.recover.complete", {
    approvalStatus: approvalDone.status,
    intakeStatus: intakeDone.status,
    renewalTimers: renewal.timers,
    batchStatus: batchDone.status,
  });
}

const runtime = createWorkflowRuntime(runtimeOptions());
try {
  await runtime.init();
  if (phase === "recover") await recoverPhase(runtime);
  else await startPhase(runtime);
} catch (err) {
  console.error(JSON.stringify({ event: "live.error", message: err.message, stack: err.stack }));
  process.exitCode = 1;
} finally {
  try {
    await runtime.close();
  } catch (err) {
    console.error(JSON.stringify({ event: "live.close", message: err.message }));
  }
  process.exit(process.exitCode || 0);
}
