// Canonical Pluggable WorkflowRuntime Port for Quill CLM.
// Supports `local` (JSONL crash-recoverable event-sourced journal),
// `dbos` (Postgres-backed @dbos-inc/dbos-sdk), and `temporal` (@temporalio/*).

import path from "node:path";
import { randomUUID } from "node:crypto";
import { isOpenApproval } from "../domain/lifecycle.js";
import { LocalDurableRuntime } from "./workflows/local-adapter.js";
import { DbosWorkflowRuntime } from "./workflows/dbos-adapter.js";
import { TemporalWorkflowRuntime } from "./workflows/temporal-adapter.js";

export const SUPPORTED_RUNTIMES = ["local", "dbos", "temporal"];

const activeStepIds = (steps) => steps.filter((s) => s.status !== "superseded").map((s) => s.id).sort();

export function approvalWorkflow(runtime, doc, steps) {
  const wf = runtime.getWorkflow(doc.approvalWorkflowId || `approval-${doc.id}`);
  // A read-only preview must not advertise an earlier cycle's result.
  if (wf && steps && JSON.stringify(wf.input.stepIds) !== JSON.stringify(activeStepIds(steps))) return null;
  return wf;
}

// Workflow ids are idempotency keys. Preserve finished cycles in the journal,
// and retire obsolete timers before starting a replacement for the new scope.
export async function syncApprovalWorkflow(runtime, doc, steps) {
  const previous = approvalWorkflow(runtime, doc);
  const open = steps.filter(isOpenApproval);
  const stepIds = activeStepIds(steps);
  const slaDueAt = open.map((s) => s.slaDueAt).sort()[0] || null;
  if (previous?.status === "running") {
    if (open.length && previous.input.slaDueAt === slaDueAt &&
        JSON.stringify(previous.input.stepIds) === JSON.stringify(stepIds)) return previous.workflowId;
    await runtime.cancelWorkflow(previous.workflowId, "Approval requirements changed");
  }
  if (!open.length) return previous?.workflowId || null;
  const workflowId = previous ? `approval-${doc.id}-${randomUUID()}` : `approval-${doc.id}`;
  await runtime.startWorkflow("contract_approval_cycle", {
    workflowId,
    input: { reviewId: doc.id, title: doc.title, stepIds, slaDueAt },
    initialState: { remainingOpen: open.length },
  });
  return workflowId;
}

export function registerClmWorkflows(runtime) {
  // 1) Contract Approval Lifecycle Workflow
  runtime.registerWorkflow("contract_approval_cycle", {
    onStart: async (ctx, input) => {
      if (input.slaDueAt) {
        await ctx.scheduleTimer({
          timerId: `sla:${input.reviewId}`,
          fireAt: input.slaDueAt,
          reason: `Approval SLA due for ${input.title || input.reviewId}`,
        });
      }
      return { complete: false };
    },
    onSignal: async (_ctx, wf, signalName, payload) => {
      if (wf.status !== "running") throw Object.assign(new Error("Approval cycle has ended."), { status: 409 });
      if (signalName === "approvalDecision") {
        const complete = payload.decision === "approved" && payload.remainingOpen === 0;
        const remaining = complete ? 0 : Math.max(1, Number(payload.remainingOpen) || 1);
        return {
          statePatch: {
            lastDecision: { ...payload, remainingOpen: remaining },
            remainingOpen: remaining,
          },
          complete,
          result: complete ? { outcome: "all_approved", completedAt: new Date().toISOString() } : null,
        };
      }
      if (signalName === "cancelApproval" || signalName === "revokeSignature") {
        return {
          statePatch: { cancelledBy: payload.actor || "reviewer", reason: payload.reason || signalName },
          complete: true,
          result: { outcome: signalName },
        };
      }
      if (signalName === "nudgeApprover") {
        return {
          statePatch: {
            nudges: [...(wf.state?.nudges || []), { stepId: payload.stepId, at: new Date().toISOString() }],
          },
        };
      }
      return null;
    },
  });

  // 2) Guided Intake & Paper Deflection Workflow
  runtime.registerWorkflow("guided_intake_session", {
    onSignal: async (_ctx, _wf, signalName, payload) => {
      if (signalName === "submitAnswers") {
        return {
          statePatch: { variables: payload.variables, status: payload.status || "in_progress" },
          complete: payload.status === "completed" || payload.status === "kicked_out",
          result: payload.status === "completed" || payload.status === "kicked_out" ? payload : null,
        };
      }
      return null;
    },
  });

  // 3) Batch Multi-Doc Tabular Review Extraction Workflow
  runtime.registerWorkflow("batch_matrix_extraction", {
    onStart: async (_ctx, _input) => ({ complete: false }),
    onSignal: async (_ctx, _wf, signalName, payload) => {
      if (signalName === "batchProgress") {
        return {
          statePatch: { completedCells: payload.completedCells, totalCells: payload.totalCells },
          complete: payload.completedCells >= payload.totalCells,
          result: payload.completedCells >= payload.totalCells ? payload : null,
        };
      }
      return null;
    },
  });

  // 4) Post-Signature Renewal & Obligation Watch Workflow
  runtime.registerWorkflow("renewal_obligation_watch", {
    onStart: async (ctx, input) => {
      for (const alert of input.alerts || []) {
        await ctx.scheduleTimer({
          timerId: `renewal:${alert.obligationId}:${alert.daysBefore}`,
          fireAt: alert.fireAt,
          reason: alert.title || `Renewal alert (${alert.daysBefore}d notice)`,
        });
      }
      return { complete: false };
    },
    onSignal: async (_ctx, _wf, signalName, payload) => {
      if (signalName === "markRenewed" || signalName === "markTerminated") {
        return {
          statePatch: { resolution: signalName, note: payload.note || "" },
          complete: true,
          result: { outcome: signalName },
        };
      }
      return null;
    },
  });

  return runtime;
}

export function createWorkflowRuntime({
  kind = process.env.QUILL_WORKFLOW_RUNTIME || "local",
  folder = null,
  journalFile = null,
  cipherKey = null,
  aad = null,
  dbos = {},
  temporal = {},
  now,
} = {}) {
  const normalized = String(kind || "local").toLowerCase().trim();
  let runtime;
  if (normalized === "dbos") {
    runtime = new DbosWorkflowRuntime({
      databaseUrl:
        dbos.databaseUrl ||
        process.env.DBOS_DATABASE_URL ||
        process.env.DBOS_SYSTEM_DATABASE_URL ||
        process.env.DATABASE_URL ||
        "",
      ...dbos,
    });
  } else if (normalized === "temporal") {
    runtime = new TemporalWorkflowRuntime({
      address: temporal.address || process.env.TEMPORAL_ADDRESS || "localhost:7233",
      namespace: temporal.namespace || process.env.TEMPORAL_NAMESPACE || "default",
      taskQueue: temporal.taskQueue || process.env.TEMPORAL_TASK_QUEUE || "quill-clm",
      ...temporal,
    });
  } else {
    const defaultName = cipherKey ? "workflows-journal.enc.jsonl" : "workflows-journal.jsonl";
    const file = journalFile ?? (folder ? path.join(folder, defaultName) : null);
    runtime = new LocalDurableRuntime({ journalFile: file, cipherKey, aad, now });
  }
  return registerClmWorkflows(runtime);
}
