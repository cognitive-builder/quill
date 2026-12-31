import test from "node:test";
import assert from "node:assert/strict";
import {
  addBusinessDays,
  createWorkflowSession,
  dateDiff,
  evaluateCalculation,
  evaluateCondition,
  nextBusinessDay,
  parseCsvTable,
  pushSessionToWorkflow,
  seedWorkflows,
  updateWorkflowSession,
  validateWorkflowTemplate,
} from "../src/domain/workflows.js";
import { seedBusinessUnits } from "../src/domain/vendors.js";

test("business-day date math, CSV lookup, safe arithmetic, and Show-If conditions evaluate deterministically", () => {
  // 2026-07-04 is Saturday -> nextBusinessDay is Monday 2026-07-06
  assert.equal(nextBusinessDay("2026-07-04"), "2026-07-06");
  // 2026-07-01 (Wednesday) + 10 business days = 2026-07-15 (Wednesday)
  assert.equal(addBusinessDays("2026-07-01", 10), "2026-07-15");
  assert.equal(dateDiff("2026-07-01", "2026-07-15", "business"), 10);
  assert.equal(dateDiff("2026-07-01", "2026-07-15", "calendar"), 14);

  const csv = parseCsvTable("state,courts\nNew York,NY County\nDelaware,New Castle DE");
  assert.equal(evaluateCalculation("lookupCsv('t', 'state', governingLaw, 'courts')", { governingLaw: "Delaware" }, { t: csv }), "New Castle DE");
  assert.equal(evaluateCalculation("(base + extra) * 2", { base: 1000, extra: 250 }), 2500);

  assert.equal(evaluateCondition("paperOrigin == 'counterparty' && contractValueUsd < 50000", { paperOrigin: "counterparty", contractValueUsd: 30000 }), true);
  assert.equal(evaluateCondition("paperOrigin == 'counterparty' && contractValueUsd < 50000", { paperOrigin: "our_paper", contractValueUsd: 30000 }), false);
});

test("starter Mutual NDA workflow computes CSV venues, notice deadlines, entity cross-refs, Data Manager edit, and Cross-Workflow Push", () => {
  const [nda, orderForm] = seedWorkflows();
  // Partial pre-fill leaves missingVariables + continuationUrl
  const partial = createWorkflowSession(nda, {
    counterpartyName: "Halvorsen Analytics, Inc.",
    effectiveDate: "2026-07-01",
    governingLaw: "Delaware",
  });
  assert.equal(partial.status, "in_progress");
  assert.ok(partial.missingVariables.includes("purpose"));
  assert.ok(partial.missingVariables.includes("signatories"));
  assert.match(partial.continuationUrl, /workflow=wf-mutual-nda/);
  assert.equal(partial.variables.noticeDeadlineDate, "2026-07-15");
  assert.equal(partial.variables.venueCourts, "New Castle County DE");

  // Edit & complete session in Data Manager
  const completed = updateWorkflowSession(nda, partial, {
    purpose: "Cloud Analytics Pilot",
    confidentialityYears: 5,
    includeAiBan: true,
    signatories: [
      { id: "s1", fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridian.example" },
      { id: "s2", fullName: "Dana Lindqvist", title: "GC", email: "dana@halvorsen.example" },
    ],
    primarySignatory: "s2",
  });
  assert.equal(completed.status, "ready");
  assert.equal(completed.revision, 2);
  assert.equal(completed.variables.signatoryCount, 2);
  assert.equal(completed.variables.primarySignatoryResolved.fullName, "Dana Lindqvist");
  const partialSignatory = updateWorkflowSession(nda, completed, {
    signatories: [{ fullName: "New signer" }],
  });
  assert.deepEqual(partialSignatory.missingVariables, ["signatories"]);
  assert.equal(partialSignatory.variables.primarySignatoryResolved, undefined);

  // Push completed NDA session into Order Form workflow carrying matching variables
  const pushed = pushSessionToWorkflow(completed, orderForm);
  assert.equal(pushed.workflowId, "wf-vendor-order");
  assert.equal(pushed.pushedFromSessionId, completed.id);
  assert.equal(pushed.variables.counterpartyName, "Halvorsen Analytics, Inc.");
  assert.equal(pushed.variables.effectiveDate, "2026-07-01");
  assert.equal(pushed.variables.signatories.length, 2);
});

test("continuations keep one identity, re-evaluate the selected unit and preserve repeated answers", () => {
  const [, order, saas] = seedWorkflows();
  const [ap, rai] = seedBusinessUnits();
  const partial = createWorkflowSession(order, {
    counterpartyName: "Test Vendor",
    paperOrigin: "counterparty",
    effectiveDate: "2026-06-01",
    paymentDays: 0,
    lineItems: [{ description: "Setup", amount: 40_000 }, { description: "Pilot", amount: "" }],
    signatories: [{ fullName: "A", title: "VP" }, { fullName: "B", title: "GC" }],
    externalReference: "CRM-123",
  }, { id: "vendor & pilot", businessUnit: ap });
  const url = "/?view=intake&workflow=wf-vendor-order&session=vendor%20%26%20pilot";
  assert.equal(partial.continuationUrl, url);
  assert.deepEqual(partial.missingVariables, ["lineItems"]);
  assert.equal(pushSessionToWorkflow(partial, saas).variables.contractValueUsd, undefined);
  const legacy = { ...partial, continuationUrl: url.replace("view=intake&", "") };
  const updated = updateWorkflowSession(order, legacy, {
    lineItems: [partial.variables.lineItems[0], { description: "Pilot", amount: 0 }],
  }, { businessUnit: rai, expectedRevision: 1 });
  assert.equal(updated.continuationUrl, url);
  assert.equal(updated.id, partial.id);
  assert.equal(updated.status, "ready");
  assert.equal(updated.businessUnitId, rai.id);
  assert.equal(updated.variables.businessUnitId, rai.id);
  assert.equal(updated.variables.externalReference, "CRM-123");
  assert.deepEqual(updated.variables.signatories, partial.variables.signatories);
  assert.equal(updated.variables.contractValueUsd, 40_000);
  assert.equal(updated.deflection.action, "proceed_self_serve");
  assert.equal(updateWorkflowSession(order, updated).deflection.action, "proceed_self_serve");
  assert.equal(pushSessionToWorkflow(updated, saas).variables.buDeflectionThresholdUsd, 35_000);
  assert.throws(() => updateWorkflowSession(order, updated, {}, { expectedRevision: 1 }), { status: 409 });
});

test("incomplete, explicitly saved and copied high-value answers are not submissions", () => {
  const [, , saas] = seedWorkflows();
  const partial = createWorkflowSession(saas, { contractValueUsd: 300_000 });
  assert.equal(partial.status, "in_progress");
  const draft = updateWorkflowSession(saas, partial, {
    counterpartyName: "Test Vendor",
    effectiveDate: "2026-06-01",
    includesRegulatedData: false,
  }, { draft: true });
  assert.equal(draft.status, "in_progress");
  assert.deepEqual(draft.missingVariables, []);
  const submitted = updateWorkflowSession(saas, draft);
  assert.equal(submitted.status, "kicked_out");
  const copied = pushSessionToWorkflow(submitted, saas);
  assert.notEqual(copied.id, submitted.id);
  assert.equal(copied.status, "in_progress");
  assert.equal(copied.variables.includesRegulatedData, false);
  assert.equal(copied.continuationUrl, `/?view=intake&workflow=${saas.id}&session=${copied.id}`);
});

test("workflow templates validate typed fields, variable names, Show-if, and repeating items", () => {
  const starters = seedWorkflows();
  assert.equal(starters.length, 4);
  assert.equal(starters[3].id, "wf-commercial-packet");
  assert.ok(starters.every((wf) => wf.questions.every((q) => q.variable && q.type && q.label)));

  const custom = validateWorkflowTemplate({
    name: "Pilot intake",
    questions: [
      { variable: "counterpartyName", type: "text", label: "Counterparty legal name", required: true },
      {
        variable: "needsDpa",
        type: "boolean",
        label: "Needs a DPA?",
        required: true,
      },
      {
        variable: "dpaNotes",
        type: "text",
        label: "DPA notes",
        showIf: { variable: "needsDpa", op: "eq", value: true },
        required: true,
      },
      {
        variable: "contacts",
        type: "repeating_item",
        label: "Contacts",
        required: true,
        attributes: [{ variable: "fullName", type: "text", label: "Full name", required: true }],
      },
    ],
  });
  assert.equal(custom.questions[2].showIf.variable, "needsDpa");
  const hidden = createWorkflowSession(custom, {
    counterpartyName: "Northstar Cloud Services, LLC",
    needsDpa: false,
    contacts: [{ fullName: "Alex Morgan" }],
  });
  assert.equal(hidden.status, "ready");
  assert.ok(!hidden.missingVariables.includes("dpaNotes"));
  const shown = createWorkflowSession(custom, {
    counterpartyName: "Northstar Cloud Services, LLC",
    needsDpa: true,
    contacts: [{ fullName: "Alex Morgan" }],
  });
  assert.deepEqual(shown.missingVariables, ["dpaNotes"]);

  assert.throws(() => validateWorkflowTemplate({ name: "Broken", questions: [{ label: "Name" }] }), /variable name/);
  assert.throws(
    () =>
      validateWorkflowTemplate({
        name: "Broken",
        questions: [
          { variable: "name", type: "text", label: "Name", required: true },
          { variable: "name", type: "text", label: "Also name", required: true },
        ],
      }),
    /more than once/,
  );
});
