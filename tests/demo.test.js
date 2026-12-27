import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { computeLegalOpsRoi } from "../src/domain/analytics.js";
import { applyApprovalDecision, buildApproverBoard, evaluateApprovals } from "../src/domain/approvals.js";
import { canTransition, checkActivationGate } from "../src/domain/lifecycle.js";
import { createMatrix } from "../src/domain/matrix.js";
import { buildMonthlyCommitments, evaluateStandingAlerts, extractObligations } from "../src/domain/obligations.js";
import { buildHorizonBrief, buildPortfolioRiskMap } from "../src/domain/portfolio.js";
import { negotiationTimeline } from "../src/domain/timeline.js";
import { evaluateWorkflowSession } from "../src/domain/workflows.js";
import { Workspace } from "../src/server/access.js";
import { DEMO_MATRIX_ID, DEMO_MATRIX_NAME, seedDemoWorkspace } from "../src/server/demo.js";
import { create, update } from "../src/server/state.js";

const now = new Date("2028-02-29T17:30:00Z");

function temporaryFolder(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-demo-test-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function seeded(t, date = now) {
  const folder = temporaryFolder(t);
  assert.equal(seedDemoWorkspace(new Workspace({ folder }), date), true);
  const store = new Workspace({ folder });
  return {
    store,
    docs: [...store.documents()],
    businessUnits: store.readCollection("business-units"),
    vendors: store.readCollection("vendors"),
  };
}

test("the server retains control of sample; restarting never replaces edits or restores deleted matters", (t) => {
  const { store, docs } = seeded(t);
  assert.equal(store.has("sample"), false);
  const marker = store.readCollection("demo-seed");
  assert.equal(marker.completedAt, now.toISOString());
  assert.equal(marker.documentCount, docs.length);
  const [edited, removed] = docs;
  store.write(store.docFile(edited.id), { ...edited, matter: "Renamed after seeding" });
  fs.unlinkSync(path.join(store.folder, store.docFile(removed.id)));
  store.write(store.docFile("sample"), create("sample"));
  const restart = new Workspace({ folder: store.folder });
  assert.equal(seedDemoWorkspace(restart), false);
  assert.equal(restart.load(edited.id).matter, "Renamed after seeding");
  assert.equal(restart.has(removed.id), false);
  assert.deepEqual(restart.readCollection("demo-seed"), marker);
  assert.equal(restart.load("sample").title, "Master Services Agreement");
});

test("protected, document-only and collection-only workspaces are never seeded", async (t) => {
  const root = temporaryFolder(t);
  const protectedStore = await Workspace.init(
    { folder: path.join(root, "protected"), keyFile: path.join(root, "key") },
    { username: "owner", name: "Test owner", password: "temporary test passphrase" },
  );
  const existing = new Workspace({ folder: path.join(root, "existing") });
  existing.write(existing.docFile("sample"), create("sample"));
  const registry = new Workspace({ folder: path.join(root, "registry") });
  registry.writeCollection("vendors", [{ id: "existing" }]);
  for (const store of [protectedStore, existing, registry]) {
    const snapshot = () => fs.readdirSync(store.folder).map((file) => [file, fs.readFileSync(path.join(store.folder, file))]);
    const before = snapshot();
    assert.equal(seedDemoWorkspace(store, now), false);
    assert.deepEqual(snapshot(), before);
  }
});

test("a conflicting write during startup is preserved and the seed is not marked complete", (t) => {
  const folder = temporaryFolder(t);
  const store = new Workspace({ folder });
  const concurrent = new Workspace({ folder });
  const write = store.write.bind(store);
  store.write = (name, value) => {
    concurrent.writeCollection("vendors", [{ id: "existing" }]);
    store.write = write;
    write(name, value);
  };
  assert.throws(() => seedDemoWorkspace(store, now), { code: "EEXIST" });
  assert.deepEqual(store.readCollection("vendors"), [{ id: "existing" }]);
  assert.equal(store.readCollection("demo-seed", null), null);
});

test("saved contracts have editable revisions, identifiable parties and real risk in all four quadrants", (t) => {
  const { docs, vendors, businessUnits } = seeded(t);
  assert.ok(docs.length >= 15 && docs.length <= 25);
  assert.equal(new Set(docs.map((d) => d.title)).size, docs.length);
  assert.ok(new Set(docs.map((d) => d.owner)).size >= 4);
  assert.ok(new Set(docs.map((d) => d.vendorId)).size >= 8);
  const map = buildPortfolioRiskMap(docs, { vendors, businessUnits });
  assert.ok(Object.values(map.quadrants).every((count) => count > 0));
  assert.ok(map.points.every((p) => p.vendorName && p.buName !== "Unassigned" && p.contractValueUsd > 0));
  assert.equal(map.totalPortfolioValueUsd, docs.reduce((total, doc) => total + doc.dealVariables.contractValueUsd, 0));
  assert.equal(map.inferredValueCount, 0);
  const drafts = map.points.filter((p) => p.lifecycleState === "draft");
  assert.ok(drafts.length && drafts.every((p) => p.overallRiskScore == null && p.quadrant == null));
  assert.ok(map.points.some((p) => p.lifecycleState === "active" && p.overallRiskScore === 10));
  assert.ok(map.points.some((p) => p.walkAwayCount && p.estimatedExposureUsd));
  assert.ok(map.points.some((p) => p.overallRiskScore >= 45 && p.overallRiskScore < 65));
  assert.ok(map.points.some((p) => p.hiddenRedlineCount > 0 && p.lifecycleState === "internal_review"));
  const matrix = createMatrix({ docs });
  for (const doc of docs) {
    const { cells } = matrix.rows.find((row) => row.docId === doc.id);
    assert.equal(cells.counterparty.value, doc.settings.providerName);
    assert.equal(cells.effective_date.value, doc.dealVariables.effectiveDate);
    assert.ok(cells.contract_value.citation);
    assert.equal(cells.contract_value.contractValueSource, "metadata");
    const cited = doc.clauses.find((c) => c.id === cells.contract_value.citation.clauseId);
    assert.match(cited.text, /fees for the initial term|total contract value/i);
    assert.equal(doc.versions.length, doc.revision);
    assert.equal(doc.versions[0].createdAt, doc.createdAt);
    assert.ok(doc.versions.every((v) => v.snapshot.length && v.createdAt <= doc.updatedAt));
    assert.ok(Date.parse(doc.updatedAt) <= now.getTime());
    const proposed = doc.changes.filter((c) => c.status === "proposed");
    if (proposed.length) {
      const next = update(doc, {
        type: "decide", status: "tracked", ids: proposed.map((c) => c.id), expectedRevision: doc.revision,
      }, doc.owner);
      assert.ok(next.changes.some((c) => c.status === "tracked"));
    }
  }
});

test("lifecycle histories pass the activation gate and pending approvals survive policy evaluation", (t) => {
  const { docs, vendors, businessUnits } = seeded(t);
  for (const state of ["draft", "internal_review", "approval", "out_for_signature", "signed", "active"]) {
    assert.ok(docs.some((d) => d.lifecycle.state === state), state);
  }
  for (const doc of docs) {
    let last = doc.createdAt;
    for (const event of doc.lifecycle.history) {
      assert.ok(canTransition(event.from, event.to));
      assert.ok(event.at > last && event.at <= doc.updatedAt);
      assert.ok(!event.gateOverridden);
      last = event.at;
    }
    if (["signed", "active"].includes(doc.lifecycle.state)) {
      assert.ok(checkActivationGate(doc, { approvals: doc.approvals }).canActivate);
      assert.ok(doc.approvals.every((s) => s.status === "approved" && s.decidedAt <= doc.updatedAt));
    }
    if (doc.lifecycle.state !== "approval") continue;
    const steps = evaluateApprovals(doc, {
      businessUnit: businessUnits.find((bu) => bu.id === doc.businessUnitId),
      vendor: vendors.find((v) => v.id === doc.vendorId),
      existingSteps: doc.approvals,
    });
    assert.deepEqual(steps, doc.approvals);
    const pending = steps.find((s) => s.status === "pending");
    assert.equal(pending.reviewId, doc.id);
    const decided = applyApprovalDecision(steps, {
      stepId: pending.id, decision: "approved", actor: pending.assignee, now: now.toISOString(),
    });
    assert.equal(decided.find((s) => s.id === pending.id).status, "approved");
  }
  const items = buildApproverBoard(docs, now.getTime()).flatMap((column) => column.items);
  assert.ok(new Set(items.map((item) => item.reviewId)).size >= 3);
  assert.ok(items.some((item) => item.overdue) && items.some((item) => !item.overdue));
  assert.ok(buildHorizonBrief(docs, { now }).urgent.some((item) => item.kind === "approval_sla"));
});

test("standing alerts and monthly commitments come from dated, verifiable clauses in active contracts", (t) => {
  for (const date of [now, new Date("2026-12-31T23:59:59Z")]) {
    const { store, docs } = seeded(t, date);
    const items = store.readCollection("obligations");
    const active = docs.filter((d) => d.lifecycle.state === "active");
    const extracted = active.flatMap((doc) => extractObligations(doc, { now: new Date(doc.lifecycle.enteredStateAt) }));
    assert.equal(items.length, extracted.length);
    for (const item of items) {
      const source = extracted.find((o) => o.id === item.id);
      assert.deepEqual(item.citation, source.citation);
      assert.equal(item.dueDate, source.dueDate);
      const doc = active.find((d) => d.id === item.docId);
      const { clauseId, start, end, quote } = item.citation;
      assert.ok(quote && doc.clauses.find((c) => c.id === clauseId).text.slice(start, end) === quote);
      if (["security_notice", "termination_exit", "survival"].includes(item.category) || !item.dueDate) {
        if (["security_notice", "termination_exit", "survival"].includes(item.category)) {
          assert.equal(item.dueDate, null, "No incident, termination, or survival clock has been recorded");
        }
        if (!item.dueDate) assert.equal(item.alertAt, null);
      } else if (item.status === "open") assert.ok(Date.parse(item.dueDate) > date.getTime());
      if (item.category === "renewal") assert.equal(source.owner, doc.owner);
    }
    assert.ok(items.some((o) => o.category === "sla_credit" && o.creditPercent === 10 && o.cadence === "monthly"));
    assert.ok(items.some((o) => o.category === "insurance" && o.cadence === "annual" && o.dueDate == null && o.needsReview));
    assert.ok(items.some((o) => o.category === "business_review" && o.cadence === "quarterly" && o.dueDate == null));
    assert.ok(items.some((o) => o.category === "survival" && o.survivalKind === "confidentiality" && o.survivalMonths));
    assert.ok(items.some((o) => o.category === "survival" && o.survivalKind === "indemnity" && o.dueDate == null));
    const alerts = evaluateStandingAlerts(items, undefined, { now: date });
    assert.ok(alerts.filter((a) => a.category === "renewal" && a.daysUntilDue > 0).length >= 3);
    assert.ok(alerts.some((a) => a.category === "renewal" && a.urgency === "critical"));
    assert.ok(alerts.some((a) => a.category === "compliance"));
    assert.ok(items.some((o) => o.category === "payment" && o.status === "completed"));
    assert.ok(items.some((o) => o.category === "payment" && o.status === "open"));
    assert.ok(buildMonthlyCommitments(items).filter((m) => m.autoRenewalCount > 0).length >= 3);
  }
});

test("Halvorsen: the accepted 90-day window and 15-day receipt term control, not proposed edits", (t) => {
  const { docs } = seeded(t, new Date("2026-12-20T15:30:00Z"));
  const doc = docs.find((d) => d.id === "demo-insights");
  const items = extractObligations(doc);
  const renewal = items.find((o) => o.category === "renewal");
  assert.equal(renewal.noticeDays, 90);
  assert.equal(renewal.renewalDate, "2028-01-03");
  assert.equal(renewal.dueDate, "2027-10-05");
  assert.equal(renewal.alertAt, "2027-09-05T00:00:00.000Z");
  assert.match(renewal.citation.quote, /ninety \(90\)/);
  const invoice = items.find((o) => o.category === "payment");
  assert.equal(invoice.paymentDays, 15);
  assert.match(invoice.citation.quote, /fifteen \(15\) days of invoice receipt/);
  assert.equal(invoice.dueDate, null, "An invoice on the effective date has not been received yet");
  const row = createMatrix({ docs: [doc] }).rows[0];
  assert.equal(row.cells.renewal_notice_days.value, "90 days");
  assert.equal(row.cells.renewal_notice_days.citation.quote, renewal.citation.quote);
});

test("linked intake, completion history and issue decisions drive longitudinal analytics", (t) => {
  const { store, docs, businessUnits } = seeded(t);
  const workflows = store.readCollection("workflows");
  const workflowSessions = store.readCollection("workflow-sessions");
  for (const s of workflowSessions) {
    const doc = docs.find((d) => d.id === s.linkedReviewId);
    const businessUnit = businessUnits.find((b) => b.id === doc.businessUnitId);
    const workflow = workflows.find((w) => w.id === s.workflowId);
    const evaluated = evaluateWorkflowSession(workflow, s.variables, { businessUnit });
    assert.equal(s.status, evaluated.status);
    assert.equal(s.variables.contractValueUsd, doc.dealVariables.contractValueUsd);
    assert.ok(s.createdAt <= doc.createdAt);
    if (s.deflection.route === "self_service") {
      const [order] = s.generatedArtifacts;
      assert.ok(order.renderedText.includes(doc.settings.providerName));
      assert.ok(order.doc.clauses.slice(2).every((c) => doc.clauses.some((p) => p.text === c.text)));
    }
  }
  const roi = computeLegalOpsRoi(docs, { businessUnits, workflowSessions, now });
  const active = docs.filter((d) => d.lifecycle.state === "active");
  assert.ok(new Set(active.map((d) => d.lifecycle.enteredStateAt.slice(0, 7))).size >= 6);
  assert.equal(roi.totals.activeContracts, active.length);
  assert.equal(roi.totals.intakeSessions, docs.length);
  assert.equal(roi.heatmap.length, businessUnits.length);
  assert.ok(roi.heatmap.every((bu) => bu.avgCycleDays > 0));
  assert.ok(roi.turnaround.slaMet > 0 && roi.turnaround.slaMet < roi.turnaround.slaTracked);
  assert.ok(roi.deflectionRatePct > 0 && roi.deflectionRatePct < 100);
  assert.ok(roi.issueLanding.proposed && roi.issueLanding.tracked && roi.issueLanding.accepted);
  assert.ok(roi.playbookAdherence.fallbackDistribution.walk_away > 0);
});

test("a fresh seed includes a usable Q4 Enterprise Review Matrix", (t) => {
  const { store, docs } = seeded(t);
  const matrices = store.readCollection("matrices");
  assert.equal(matrices.length, 1);
  const [matrix] = matrices;
  assert.equal(matrix.id, DEMO_MATRIX_ID);
  assert.equal(matrix.name, DEMO_MATRIX_NAME);
  assert.equal(matrix.visibility, "workspace");
  assert.equal(matrix.rows.length, docs.length);
  const hosting = matrix.rows.find((row) => row.docId === "demo-exam-hosting");
  assert.equal(hosting.cells.contract_value.value, "$2,160,000");
  assert.ok(hosting.cells.contract_value.citation);
  assert.equal(store.has("sample"), false);
});

test("seeded matters expose a negotiation timeline from stored history only", (t) => {
  const { store } = seeded(t);
  const doc = store.load("demo-accessibility");
  const timeline = negotiationTimeline(doc, { now: now.toISOString() });
  assert.ok(timeline.counts.versions >= 1);
  assert.ok(timeline.counts.turns >= 1);
  assert.ok(timeline.counts.returns >= 1);
  assert.ok(timeline.counts.comments >= 1);
  assert.ok(timeline.counts.lifecycle >= 1);
  assert.equal(timeline.cycleTime.recorded, true);
  const blob = JSON.stringify(timeline).toLowerCase();
  assert.equal(blob.includes("last seen"), false);
  assert.equal(blob.includes("dispute"), false);
});
