import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createServer } from "node:http";
import { once } from "node:events";
import {
  applyStandingLeadDays,
  buildMonthlyCommitments,
  DEFAULT_STANDING_RULES,
  describeStandingRule,
  evaluateStandingAlerts,
  extractObligations,
  parseStandingRuleEnglish,
  readStandingRules,
  reconcileObligations,
  scheduleRenewalWatch,
  updateObligationStatus,
  validateStandingRule,
} from "../src/domain/obligations.js";
import { createHandler } from "../src/server/server.js";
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
  const undated = obs.find((item) => !item.dueDate);
  if (undated) {
    const confirmed = updateObligationStatus(obs, undated.id, { dueDate: "2026-12-01", actor: "Maya Lin" });
    assert.equal(confirmed.find((item) => item.id === undated.id).dueDate, "2026-12-01");
  }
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

test("unknown renewal amounts never become zero or silently complete a partial total", () => {
  const notice = { category: "renewal", status: "open", renewalDate: "2027-04-01", dueDate: "2027-03-01" };
  for (const value of [null, 0, undefined]) {
    const row = { ...notice, docId: "missing", contractValueUsd: value };
    const [unknown] = buildMonthlyCommitments([row]);
    assert.equal(unknown.totalCommitmentUsd, null);
    assert.equal(unknown.unknownValueCount, 1);
    const [mixed] = buildMonthlyCommitments([row, { ...notice, docId: "known", contractValueUsd: 102.35 }]);
    assert.equal(mixed.totalCommitmentUsd, null);
    assert.equal(mixed.knownValueUsd, 102.35);
    assert.equal(mixed.renewalCount, 2);
    const [alert] = evaluateStandingAlerts([row], [{ category: "renewal", enabled: true, leadDays: 10 }], {
      now: new Date("2027-02-28"),
    });
    assert.match(alert.message, /value unknown/);
    assert.equal(alert.contractValueUsd, null);
  }
});

test("Layer 6 Obligations: schedules durable renewal_obligation_watch timers in WorkflowRuntime", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-obl-wf-"));
  const runtime = createWorkflowRuntime({ kind: "local", folder });
  try {
    const doc = structuredClone(activeMsa);
    doc.dealVariables = { invoiceReceivedDate: "2026-01-20" };
    doc.clauses[2].text = "Provider shall deliver a SOC 2 report eleven months after the Effective Date.";
    const obs = extractObligations(doc, { now: new Date("2026-01-20T00:00:00Z") });
    const watch = await scheduleRenewalWatch(runtime, activeMsa, obs);
    assert.equal(watch.workflowId, "renewal-watch-msa-active-1");
    assert.deepEqual(
      watch.scheduledTimers.map((t) => t.fireAt),
      ["2026-10-17T00:00:00.000Z", "2026-02-27T00:00:00.000Z", "2026-11-15T00:00:00.000Z"],
    );

    // Advance clock past opt-out alert date and confirm durable timer fires
    const fired = await runtime.fireDueTimers("2026-11-01T00:00:00Z");
    assert.ok(fired.some((t) => t.timerId === `tmr-obl-${activeMsa.id}-renewal`));
  } finally {
    runtime.close?.();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

const renewal = (text, dealVariables = {}) => ({
  id: "term",
  owner: "Maya",
  dealVariables,
  clauses: [{ id: "t", text, kind: "p" }],
});

test("renewal evidence is distinct from term duration, expiry, cure and termination", () => {
  const lead = "Effective date: 2028-01-31. Initial term: one month. ";
  const extension =
    "The agreement renews automatically for 12-month terms unless either party gives twenty-one (21) days’ notice of non-renewal.";
  const [item] = extractObligations(
    renewal(lead + extension + " Termination for cause requires 45 days’ notice."),
  );
  assert.equal(item.noticeDays, 21);
  assert.equal(item.renewalDate, "2028-02-29");
  assert.equal(item.dueDate, "2028-02-08");
  assert.equal(item.owner, "Maya");
  assert.equal(item.citation.start, lead.length);
  assert.equal(item.citation.quote, extension.slice(0, -1));
  for (const text of [
    "This agreement does not automatically renew.",
    "There is no automatic renewal.",
    "This Agreement will not renew automatically.",
    "Either party may terminate on 30 days’ notice.",
    "A breach may be cured within 60 days after notice.",
  ])
    assert.deepEqual(extractObligations(renewal(lead + text)), [], text);
});

test("conflicting or missing renewal facts are flagged, never converted into default deadlines", () => {
  const lead = "Effective 2026-03-01. Initial term: 12 months. ";
  const clause = "Automatically renews unless either party gives ninety (90) days’ notice of non-renewal.";
  for (const text of [
    "An invoice is dated 2024-05-04. " + clause,
    lead + "Automatically renews. Termination requires 10 days' notice.",
    lead.replace("03-01", "02-30") + clause,
    lead + clause.replace("90", "60"),
    lead + clause.replace("days", "business days"),
    lead + clause.replace("ninety (90)", "30 or 60"),
    lead + clause + " Notice of non-renewal must be given 45 days before expiry.",
    lead + clause + " The agreement shall not automatically renew.",
    lead + clause.replace("Automatically", "Subject to mutual consent, automatically"),
    lead + "It automatically renews provided that both parties agree. Renewal requires 30 days’ notice.",
    lead + "It automatically renews only with prior written consent unless terminated on 30 days’ notice.",
    lead + clause + " This clause is deleted in its entirety.",
    lead + clause + " Renewal requires separate written approval.",
    lead + "The agreement does not auto-renew, but renewal is automatic after year 3.",
    lead + "The agreement does not renew automatically unless directed.",
  ]) {
    const [item] = extractObligations(renewal(text));
    assert.equal(item.needsReview, true, text);
    assert.equal(item.dueDate, null);
    assert.equal(item.alertAt, null);
    assert.deepEqual(evaluateStandingAlerts([item]), []);
  }
});

test("an uncertain payment trigger, conflicting period or business calendar cannot start a calendar-day timer", () => {
  for (const text of [
    "Invoices are due within fifteen (30) days of receipt.",
    "Invoices are due within 15 business days of receipt.",
    "Payment due in 30 days after acceptance.",
    "Invoices must be paid within 20 days of receipt. Payment terms are Net 60.",
  ]) {
    const [item] = extractObligations(
      renewal(text, { invoiceReceivedDate: "2026-01-01", invoiceDate: "2026-01-01" }),
    );
    assert.equal(item.needsReview, true, text);
    assert.equal(item.dueDate, null);
    assert.equal(item.alertAt, null);
  }
});

test("moving or closing a deadline replaces stale timers and preserves manual decisions across restarts", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-renew-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const runtime = createWorkflowRuntime({ folder });
  const doc = structuredClone(activeMsa);
  const items = extractObligations(doc);
  const id = items[0].id;
  await scheduleRenewalWatch(runtime, doc, items);
  const inProgress = updateObligationStatus(items, id, {
    owner: "Assigned reviewer",
    status: "in_progress",
    note: "Awaiting confirmation",
    actor: "Manager",
  });
  doc.clauses[0].text = doc.clauses[0].text.replace("60 days", "90 days");
  const { obligations } = reconcileObligations(doc, inProgress);
  const next = obligations[0];
  assert.equal(next.owner, "Assigned reviewer");
  assert.equal(next.updatedBy, "Manager");
  assert.equal(next.updatedAt, inProgress[0].updatedAt);
  assert.equal(next.note, "Awaiting confirmation");
  assert.equal(next.status, "in_progress");
  assert.equal(next.dueDate, "2026-10-17");
  const { workflowId } = await scheduleRenewalWatch(runtime, doc, obligations);
  const replay = createWorkflowRuntime({ folder });
  assert.deepEqual(
    replay.getWorkflow(workflowId).timers.map((x) => x.fireAt),
    ["2026-09-17T00:00:00.000Z"],
  );
  const done = updateObligationStatus(obligations, id, { status: "waived" });
  const { extracted } = reconcileObligations(doc, done);
  assert.deepEqual(extracted[0], done[0]);
  await scheduleRenewalWatch(replay, doc, extracted);
  assert.deepEqual(await createWorkflowRuntime({ folder }).fireDueTimers("2027-01-01T00:00:00Z"), []);
  assert.deepEqual(buildMonthlyCommitments(extracted), []);
});

test("HTTP: invoice receipt starts the 15-day clock and survives re-extraction, completion cancels it", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-invoice-"));
  const handler = createHandler({ folder });
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const post = async (body, status = 200) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api/v1/obligations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, result.error);
    return result;
  };
  const extract = { type: "extract", docId: "sample" };
  const payment = (await post(extract)).extracted.find((o) => o.category === "payment");
  assert.equal(payment.paymentDays, 15);
  assert.equal(payment.dueDate, null);
  assert.equal(payment.alertAt, null);
  const update = { type: "update", obligationId: payment.id };
  await post({ ...update, paymentStartDate: "2026-02-29" }, 400);
  await post({ ...update, paymentStartDate: "2028-02-29", owner: "Finance", status: "in_progress" });
  const next = await post(extract);
  const recorded = next.extracted.find((o) => o.id === payment.id);
  assert.equal(recorded.owner, "Finance");
  assert.equal(recorded.dueDate, "2028-03-15");
  assert.equal(recorded.alertAt, "2028-03-08T00:00:00.000Z");
  assert.ok(next.watch.scheduledTimers.some((s) => s.obligationId === payment.id));
  await post({ ...update, status: "completed" });
  const done = await post(extract);
  assert.equal(done.extracted.find((o) => o.id === payment.id).status, "completed");
  assert.ok(!done.watch.scheduledTimers.some((s) => s.obligationId === payment.id));
});

test("owners can author standing rules in plain English and evaluation stays deterministic", () => {
  const parsed = parseStandingRuleEnglish(
    "Alert legal owner and vendor owner 60 days before auto-renewal opt-out deadline on contracts at or above $50,000",
  );
  assert.equal(parsed.category, "renewal");
  assert.equal(parsed.leadDays, 60);
  assert.equal(parsed.minValueUsd, 50_000);
  assert.deepEqual(parsed.notifyRoles, ["legal_owner", "vendor_owner"]);
  assert.match(describeStandingRule(parsed), /60 days before any auto-renewal opt-out deadline/);

  const saved = validateStandingRule({
    ...parsed,
    id: "rule-sixty-day-optout",
    name: "Sixty-day opt-out watch",
    assignedOwner: "Legal Operations",
    enabled: true,
  });
  const rules = readStandingRules([saved]);
  const obs = extractObligations(activeMsa, {
    now: new Date("2026-01-20T00:00:00Z"),
    standingRules: rules,
  });
  const renewal = obs.find((item) => item.category === "renewal");
  assert.equal(renewal.dueDate, "2026-11-16");
  assert.equal(renewal.alertAt, "2026-09-17T00:00:00.000Z");

  const outsideDefault = evaluateStandingAlerts(obs, DEFAULT_STANDING_RULES, {
    now: new Date("2026-09-20T00:00:00Z"),
  });
  assert.ok(!outsideDefault.some((alert) => alert.category === "renewal"));
  const insideSaved = evaluateStandingAlerts(obs, rules, { now: new Date("2026-09-20T00:00:00Z") });
  assert.ok(insideSaved.some((alert) => alert.ruleId === "rule-sixty-day-optout" && alert.assignedOwner === "Legal Operations"));

  const paused = evaluateStandingAlerts(obs, [{ ...saved, enabled: false }], {
    now: new Date("2026-09-20T00:00:00Z"),
  });
  assert.deepEqual(paused, []);
  assert.equal(applyStandingLeadDays(obs, rules).find((item) => item.category === "renewal").alertAt, renewal.alertAt);
});

test("HTTP: saved standing rules persist, drive alerts, and stay owner-authored", async (t) => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-standing-"));
  const handler = createHandler({ folder });
  const server = createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  const getJson = async (path) => {
    const res = await fetch(`${origin}${path}`);
    const result = await res.json();
    assert.equal(res.status, 200, result.error);
    return result;
  };
  const post = async (body, status = 200) => {
    const res = await fetch(`${origin}/api/v1/obligations`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    const result = await res.json();
    assert.equal(res.status, status, result.error);
    return result;
  };

  const initial = await getJson("/api/v1/obligations");
  assert.equal(initial.standingRules.length, 3);
  assert.equal(initial.canEditStandingRules, true);
  assert.equal(initial.standingRules[0].leadDays, 30);

  const saved = await post({
    type: "save_rule",
    rule: {
      id: "rule-auto-renew-optout",
      name: "Sixty-day opt-out watch",
      description: "Alert legal owner and vendor owner 60 days before auto-renewal opt-out deadline on contracts at or above $50,000",
      category: "renewal",
      leadDays: 60,
      minValueUsd: 50_000,
      notifyRoles: ["legal_owner", "vendor_owner"],
      assignedOwner: "Legal Operations",
      enabled: true,
    },
  });
  assert.equal(saved.standingRules.find((rule) => rule.id === "rule-auto-renew-optout").leadDays, 60);

  const listed = await getJson("/api/v1/obligations");
  assert.equal(listed.standingRules.find((rule) => rule.id === "rule-auto-renew-optout").assignedOwner, "Legal Operations");
  const horizon = await getJson("/api/portfolio");
  assert.equal(horizon.horizon.renewalOptOutDays, 60);
  assert.equal(horizon.horizon.renewalRuleActive, true);

  await post({ type: "save_rule", rule: { name: "" } }, 400);
  const paused = await post({
    type: "save_rule",
    rule: {
      ...listed.standingRules.find((rule) => rule.id === "rule-auto-renew-optout"),
      enabled: false,
    },
  });
  assert.equal(paused.standingRules.find((rule) => rule.id === "rule-auto-renew-optout").enabled, false);
  const pausedHorizon = await getJson("/api/portfolio");
  assert.equal(pausedHorizon.horizon.renewalRuleActive, false);
  assert.deepEqual(pausedHorizon.horizon.queues.renewalOptOuts, []);
});

const postSignature = {
  id: "msa-post-signature",
  title: "Northstar Hosting MSA",
  owner: "Maya Lin",
  dealVariables: { effectiveDate: "2026-01-15", termMonths: 12, contractValueUsd: 240_000 },
  clauses: [
    {
      id: "term",
      kind: "p",
      text: "This Agreement is effective as of January 15, 2026 for an initial term of 12 months with annual fees of $240,000. It shall automatically renew for successive 12-month periods unless either party provides 60 days prior written notice of non-renewal.",
    },
    {
      id: "sla",
      kind: "p",
      text: "Monthly uptime must reach 99.9%. Client earns a service credit of 10% of the monthly fee for any month below that threshold.",
    },
    {
      id: "insurance",
      kind: "p",
      text: "Provider shall maintain a current certificate of insurance and deliver a renewed certificate annually.",
    },
    {
      id: "qbr",
      kind: "p",
      text: "The parties shall hold a quarterly business review to confirm service performance and open commitments.",
    },
    {
      id: "confidentiality",
      kind: "p",
      text: "Each party shall protect the confidential information of the other. These obligations shall survive termination for a period of three (3) years.",
    },
    {
      id: "indemnity",
      kind: "p",
      text: "Each party shall defend and indemnify the other. Indemnity obligations survive termination for 3 years.",
    },
  ],
};

test("broader post-signature duties keep recorded cadence and leave missing dates unresolved", () => {
  const items = extractObligations(postSignature, { now: new Date("2026-01-20T00:00:00Z") });
  const sla = items.find((item) => item.category === "sla_credit");
  const insurance = items.find((item) => item.category === "insurance");
  const review = items.find((item) => item.category === "business_review");
  const confidentiality = items.find((item) => item.survivalKind === "confidentiality");
  const indemnity = items.find((item) => item.survivalKind === "indemnity");

  assert.equal(sla.creditPercent, 10);
  assert.equal(sla.cadence, "monthly");
  assert.equal(sla.dueDate, null);
  assert.equal(sla.alertAt, null);
  assert.match(sla.citation.quote, /service credit of 10%/);
  assert.equal(sla.contractValueUsd, 240_000);

  assert.equal(insurance.cadence, "annual");
  assert.equal(insurance.dueDate, null);
  assert.equal(insurance.needsReview, true);
  assert.equal(insurance.alertAt, null);

  assert.equal(review.cadence, "quarterly");
  assert.equal(review.dueDate, null);
  assert.equal(review.needsReview, true);

  assert.equal(confidentiality.survivalMonths, 36);
  assert.equal(confidentiality.dueDate, null);
  assert.equal(indemnity.survivalMonths, 36);
  assert.equal(indemnity.dueDate, null);

  const missingAmount = extractObligations({
    ...postSignature,
    clauses: postSignature.clauses.map((clause) =>
      clause.id === "sla"
        ? { ...clause, text: "Client earns a service credit for any month below the uptime threshold." }
        : clause,
    ),
  });
  const unresolvedCredit = missingAmount.find((item) => item.category === "sla_credit");
  assert.equal(unresolvedCredit.creditPercent, null);
  assert.equal(unresolvedCredit.needsReview, true);
  assert.doesNotMatch(unresolvedCredit.summary, /\$/);

  const datedInsurance = extractObligations({
    ...postSignature,
    clauses: postSignature.clauses.map((clause) =>
      clause.id === "insurance"
        ? {
            ...clause,
            text: "Provider shall deliver a renewed certificate of insurance eleven months after the Effective Date and annually thereafter.",
          }
        : clause,
    ),
  }).find((item) => item.category === "insurance");
  assert.equal(datedInsurance.dueDate, "2026-12-15");
  assert.equal(datedInsurance.cadence, "annual");
  assert.equal(datedInsurance.needsReview, false);

  const alerts = evaluateStandingAlerts(items, DEFAULT_STANDING_RULES, {
    now: new Date("2026-10-27T00:00:00Z"),
  });
  assert.ok(alerts.some((alert) => alert.category === "renewal" && alert.message.includes("In time to say no")));

  const insuranceRule = parseStandingRuleEnglish(
    "Alert vendor management 30 days before insurance certificate renewal",
  );
  assert.equal(insuranceRule.category, "insurance");
  const insuranceAlerts = evaluateStandingAlerts(
    [{ ...datedInsurance, status: "open" }],
    [{ ...insuranceRule, enabled: true, minValueUsd: 0 }],
    { now: new Date("2026-11-20T00:00:00Z") },
  );
  assert.equal(insuranceAlerts.length, 1);
});

test("confirming an undated obligation records the chosen date", () => {
  const items = extractObligations(activeMsa);
  const undated = items.find((item) => !item.dueDate);
  assert.ok(undated, "sample MSA extraction includes an undated obligation");
  const confirmed = updateObligationStatus(items, undated.id, { dueDate: "2026-12-01", actor: "Maya Lin" });
  const next = confirmed.find((item) => item.id === undated.id);
  assert.equal(next.dueDate, "2026-12-01");
  assert.equal(next.needsReview, false);
  assert.throws(() => updateObligationStatus(items, undated.id, { dueDate: "not-a-date" }), /valid obligation date/);
});
