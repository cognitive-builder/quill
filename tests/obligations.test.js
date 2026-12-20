import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  buildMonthlyCommitments,
  DEFAULT_STANDING_RULES,
  evaluateStandingAlerts,
  extractObligations,
  scheduleRenewalWatch,
  updateObligationStatus,
} from "../src/domain/obligations.js";
import { createWorkflowRuntime } from "../src/server/workflow-runtime.js";

const activeMsa = {
  id: "msa-active-1",
  title: "Northstar Cloud Enterprise MSA",
  lifecycle: { state: "active", owner: "Maya Lin" },
  clauses: [
    {
      id: "c1",
      kind: "p",
      text: "This Agreement is effective as of January 15, 2026 for an initial term of 12 months with annual fees of $240,000. It shall automatically renew for successive 12-month periods unless either party provides 60 days prior written notice of non-renewal.",
    },
    {
      id: "c2",
      kind: "p",
      text: "Client shall pay undisputed invoices Net 45 from receipt. Provider shall notify Client within 48 hours of any security incident affecting Client Data.",
    },
    {
      id: "c3",
      kind: "p",
      text: "Provider shall deliver an annual SOC 2 Type II report. Upon termination, Provider shall return or destroy all Client Data within 30 days.",
    },
  ],
};

test("Layer 6 Obligations: extracts renewal opt-out, payment, security SLA, compliance & exit duties", () => {
  const obs = extractObligations(activeMsa, { now: new Date("2026-01-20T00:00:00Z") });
  const cats = obs.map((o) => o.category);
  assert.ok(cats.includes("renewal"));
  assert.ok(cats.includes("payment"));
  assert.ok(cats.includes("security_notice"));
  assert.ok(cats.includes("compliance"));
  assert.ok(cats.includes("termination_exit"));

  const renewal = obs.find((o) => o.category === "renewal");
  assert.equal(renewal.autoRenew, true);
  assert.equal(renewal.renewalDate, "2027-01-15");
  assert.equal(renewal.dueDate, "2026-11-16"); // 60 days before 2027-01-15
  assert.equal(renewal.contractValueUsd, 240_000);
  assert.ok(renewal.citation);

  // Standing alert fires "in time to say no" 20 days before opt-out deadline
  const alerts = evaluateStandingAlerts(obs, DEFAULT_STANDING_RULES, {
    now: new Date("2026-10-27T00:00:00Z"),
  });
  assert.ok(alerts.some((a) => a.category === "renewal" && a.message.includes("In time to say no")));
  assert.ok(alerts.some((a) => a.category === "security_notice"));

  // Completing an obligation removes it from open alerts
  const updated = updateObligationStatus(obs, renewal.id, { status: "completed", actor: "Maya Lin" });
  const alertsAfter = evaluateStandingAlerts(updated, DEFAULT_STANDING_RULES, {
    now: new Date("2026-10-27T00:00:00Z"),
  });
  assert.ok(!alertsAfter.some((a) => a.obligationId === renewal.id));

  // Monthly commitments rollup
  const monthly = buildMonthlyCommitments(obs);
  const jan2027 = monthly.find((m) => m.month === "2027-01");
  assert.ok(jan2027);
  assert.equal(jan2027.totalCommitmentUsd, 240_000);
  assert.equal(jan2027.autoRenewalCount, 1);
});

test("Layer 6 Obligations: schedules durable renewal_obligation_watch timers in WorkflowRuntime", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-obl-wf-"));
  const runtime = createWorkflowRuntime({ kind: "local", folder });
  try {
    const obs = extractObligations(activeMsa, { now: new Date("2026-01-20T00:00:00Z") });
    const watch = await scheduleRenewalWatch(runtime, activeMsa, obs);
    assert.equal(watch.workflowId, "renewal-watch-msa-active-1");
    assert.ok(watch.scheduledTimers.length >= 3);

    // Advance clock past opt-out alert date and confirm durable timer fires
    const fired = await runtime.fireDueTimers("2026-11-01T00:00:00Z");
    assert.ok(fired.some((t) => t.timerId === `tmr-obl-${activeMsa.id}-renewal`));
  } finally {
    runtime.close?.();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});
