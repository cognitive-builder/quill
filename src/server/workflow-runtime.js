// Canonical Pluggable WorkflowRuntime Port for Quill CLM.
// Supports `local` (JSONL crash-recoverable event-sourced journal),
// `dbos` (Postgres-backed @dbos-inc/dbos-sdk), and `temporal` (@temporalio/*).

import path from "node:path";
import { LocalDurableRuntime } from "./workflows/local-adapter.js";
import { DbosWorkflowRuntime } from "./workflows/dbos-adapter.js";
import { TemporalWorkflowRuntime } from "./workflows/temporal-adapter.js";

export const SUPPORTED_RUNTIMES = ["local", "dbos", "temporal"];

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
      if (signalName === "approvalDecision") {
        const remaining = Number(payload.remainingOpen ?? 0);
        return {
          statePatch: {
            lastDecision: payload,
            remainingOpen: remaining,
          },
          complete: remaining === 0,
          result: remaining === 0 ? { outcome: "all_approved", completedAt: new Date().toISOString() } : null,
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
    runtime = new DbosWorkflowRuntime(dbos);
  } else if (normalized === "temporal") {
    runtime = new TemporalWorkflowRuntime(temporal);
  } else {
    const defaultName = cipherKey ? "workflows-journal.enc.jsonl" : "workflows-journal.jsonl";
    const file = journalFile ?? (folder ? path.join(folder, defaultName) : null);
    runtime = new LocalDurableRuntime({ journalFile: file, cipherKey, aad, now });
  }
  return registerClmWorkflows(runtime);
}
