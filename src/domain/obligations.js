// Post-signature Obligations, Renewal Notice Extraction, Standing Alert Rules,
// Durable Renewal Timer Watch & Monthly Commitment Rollups (Layer 6).

import { extractDealMetrics } from "./risk.js";
import { calendarDate, contractDates, invoiceTerms, renewalTerms, termStatements } from "./terms.js";

export const OBLIGATION_STATUSES = ["open", "in_progress", "completed", "waived"];

export const DEFAULT_STANDING_RULES = [
  {
    id: "rule-auto-renew-optout",
    name: "In-time-to-say-no auto-renewal warning",
    description:
      "Alert Legal & BU Owner 30 days before any auto-renewal opt-out deadline on contracts >= $50,000.",
    category: "renewal",
    minValueUsd: 50_000,
    leadDays: 30,
    notifyRoles: ["legal_owner", "bu_owner"],
    enabled: true,
  },
  {
    id: "rule-security-sla",
    name: "Security breach notification compliance",
    description:
      "Flag any active contract with a mandatory security incident notice obligation (24h–72h SLA).",
    category: "security_notice",
    minValueUsd: 0,
    leadDays: 0,
    notifyRoles: ["infosec_lead", "privacy_lead"],
    enabled: true,
  },
  {
    id: "rule-compliance-audit",
    name: "Annual compliance & SOC 2 reporting",
    description: "Alert Vendor Management 30 days before recurring compliance or audit deliverables.",
    category: "compliance",
    minValueUsd: 0,
    leadDays: 30,
    notifyRoles: ["vendor_mgmt"],
    enabled: true,
  },
];

function addMonthsUtc(date, months) {
  if (!date || !months) return null;
  // The last day of a shorter target month, not a rollover into the next.
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0));
  end.setUTCDate(Math.min(date.getUTCDate(), end.getUTCDate()));
  return end;
}

function addDaysUtc(date, days) {
  return date ? new Date(date.getTime() + days * 86_400_000) : null;
}

function isoDate(date) {
  return date?.toISOString().slice(0, 10) ?? null;
}

function findCitation(doc, re) {
  for (const clause of doc?.clauses || []) {
    if (!clause?.text || clause.pendingInsert || (clause.kind && clause.kind !== "p")) continue;
    const m = clause.text.match(re);
    if (m && typeof m.index === "number") {
      const start = m.index;
      const end = Math.min(clause.text.length, start + m[0].length);
      return { clauseId: clause.id, start, end, quote: clause.text.slice(start, end) };
    }
  }
  return null;
}

function datePayment(item, date) {
  const start = calendarDate(date);
  const due = item.paymentDays && start ? addDaysUtc(start, item.paymentDays) : null;
  return {
    ...item,
    paymentStartDate: isoDate(start),
    dueDate: isoDate(due),
    alertAt: due ? addDaysUtc(start, Math.max(0, item.paymentDays - 7)).toISOString() : null,
  };
}

export function extractObligations(doc, { now = new Date() } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const metrics = extractDealMetrics(doc);
  const rows = termStatements(doc);
  const { effectiveDate, termMonths } = contractDates(rows, doc.dealVariables);
  const renewalDate = addMonthsUtc(effectiveDate, termMonths);
  const items = [];

  // The reminder lead is a workspace policy. The notice period, agreement
  // start and term must be evidenced, never supplied by that policy or "now".
  const { autoRenew, citation, noticeDays, noticeCitation } = renewalTerms(rows);
  if (autoRenew !== false && (citation || noticeCitation)) {
    const deadline = autoRenew && noticeDays ? addDaysUtc(renewalDate, -noticeDays) : null;
    const missing = [
      !autoRenew && "renewal terms",
      !effectiveDate && "effective date",
      !termMonths && "term length",
      !noticeDays && "notice period",
    ].filter(Boolean);
    items.push({
      id: `obl-${doc.id}-renewal`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "renewal",
      autoRenew,
      needsReview: !deadline,
      summary: deadline
        ? `Auto-renews on ${isoDate(renewalDate)}. Opt-out notice deadline: ${isoDate(deadline)} (${noticeDays} calendar days before renewal).`
        : `Review the ${missing.join(", ")} before scheduling a renewal deadline.`,
      effectiveDate: isoDate(effectiveDate),
      renewalDate: autoRenew ? isoDate(renewalDate) : null,
      dueDate: isoDate(deadline),
      alertAt: addDaysUtc(deadline, -30)?.toISOString() ?? null,
      noticeDays,
      contractValueUsd: metrics.contractValueUsd,
      owner: doc.owner || doc.lifecycle?.owner || "Legal Operations",
      status: "open",
      citation: noticeCitation || citation,
      createdAt: nowDate.toISOString(),
    });
  }

  const payment = invoiceTerms(rows);
  if (payment) {
    const { days, trigger, citation } = payment;
    const start =
      trigger === "invoice receipt" ? doc.dealVariables?.invoiceReceivedDate : doc.dealVariables?.invoiceDate;
    items.push(
      datePayment(
        {
          id: `obl-${doc.id}-payment`,
          docId: doc.id,
          title: doc.title || doc.matter || doc.id,
          category: "payment",
          autoRenew: false,
          summary: days
            ? `Payment within ${days} calendar days of ${trigger}.`
            : "Review the payment period and trigger before scheduling.",
          paymentDays: days,
          paymentTrigger: trigger,
          needsReview: !days,
          contractValueUsd: metrics.contractValueUsd,
          owner: "Accounts Payable",
          status: "open",
          citation,
          createdAt: nowDate.toISOString(),
        },
        start,
      ),
    );
  }

  // 3. Security incident / breach notice SLA
  const breachCit =
    findCitation(
      doc,
      /(?:security\s+incident|data\s+breach|unauthorized\s+access)[^.\n]{0,120}\b(\d{1,3})\s*(?:hours?|days?)\b/i,
    ) ||
    findCitation(
      doc,
      /\b(\d{1,3})\s*(?:hours?|days?)\b[^.\n]{0,100}(?:security\s+incident|data\s+breach|breach\s+notification)/i,
    );
  if (breachCit) {
    items.push({
      id: `obl-${doc.id}-security`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "security_notice",
      autoRenew: false,
      summary: `Mandatory incident notification SLA: "${breachCit.quote.trim()}"`,
      dueDate: null,
      alertAt: null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "InfoSec & Privacy",
      status: "open",
      citation: breachCit,
      createdAt: nowDate.toISOString(),
    });
  }

  // 4. Compliance / SOC 2 / Audit obligation
  const auditCit = findCitation(
    doc,
    /\b(?:SOC\s*2|ISO\s*27001|annual\s+audit|certificate\s+of\s+insurance|audit\s+rights?)\b[^.\n]{0,100}/i,
  );
  if (auditCit) {
    const audit = rows.find(
      (row) => row.citation.clauseId === auditCit.clauseId && row.body.includes(auditCit.quote),
    );
    const lag = audit?.amounts.find(
      (q) => q.valid && q.unit === "month" && /^after (?:the )?effective date\b/i.test(q.right),
    );
    const annualCheck = addMonthsUtc(effectiveDate, lag?.value);
    items.push({
      id: `obl-${doc.id}-compliance`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "compliance",
      autoRenew: false,
      summary: `Ongoing compliance/audit obligation: "${auditCit.quote.trim()}"`,
      dueDate: isoDate(annualCheck),
      alertAt: addDaysUtc(annualCheck, -30)?.toISOString() ?? null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Vendor Management",
      status: "open",
      citation: auditCit,
      createdAt: nowDate.toISOString(),
    });
  }

  // 5. Data return / deletion upon termination
  const delCit = findCitation(
    doc,
    /(?:return\s+or\s+destroy|delete\s+all\s+(?:client|customer)\s+data|certify\s+destruction)[^.\n]{0,100}/i,
  );
  if (delCit) {
    items.push({
      id: `obl-${doc.id}-termination-data`,
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      category: "termination_exit",
      autoRenew: false,
      summary: `Exit obligation on termination: "${delCit.quote.trim()}"`,
      dueDate: null,
      alertAt: null,
      contractValueUsd: metrics.contractValueUsd,
      owner: "Legal Operations",
      status: "open",
      citation: delCit,
      createdAt: nowDate.toISOString(),
    });
  }

  // In a protected workspace new duties go to the matter's account. Demo
  // departments and imported labels never confer responsibility on a user.
  if (Object.hasOwn(doc, "ownerUsername")) {
    for (const item of items) {
      item.ownerUsername = doc.ownerUsername;
      item.owner = doc.ownerUsername ? doc.owner : null;
    }
  }
  return items;
}

// Refresh source-derived terms without erasing the team's decisions or
// scheduling a reminder for something they already completed or waived.
export function reconcileObligations(doc, existing, options) {
  const current = new Map(existing.filter((o) => o.docId === doc.id).map((o) => [o.id, o]));
  const extracted = extractObligations(doc, options).map((next) => {
    const old = current.get(next.id);
    if (!old) return next;
    current.delete(next.id);
    if (["completed", "waived"].includes(old.status)) return old;
    const merged = { ...next, status: old.status, owner: old.owner ?? next.owner, createdAt: old.createdAt };
    if ("ownerUsername" in old || "ownerUsername" in next) {
      merged.ownerUsername = old.ownerUsername ?? null;
      merged.owner = merged.ownerUsername ? old.owner : null;
    }
    for (const key of ["note", "updatedAt", "updatedBy"]) {
      if (Object.hasOwn(old, key)) merged[key] = old[key];
    }
    return old.paymentStartDate && old.paymentTrigger === next.paymentTrigger
      ? datePayment(merged, old.paymentStartDate)
      : merged;
  });
  const retained = [...current.values()].filter((o) => ["completed", "waived"].includes(o.status));
  return {
    extracted,
    obligations: [...existing.filter((o) => o.docId !== doc.id), ...retained, ...extracted],
  };
}

// Older extracted rows encoded “unknown” as zero. Only positive amounts
// can currently be recorded or established by the deal parser.
function knownValue({ contractValueUsd: value }) {
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function evaluateStandingAlerts(
  obligations = [],
  rules = DEFAULT_STANDING_RULES,
  { now = new Date() } = {},
) {
  const nowMs = now instanceof Date ? now.getTime() : Date.parse(now);
  const alerts = [];

  for (const obl of obligations) {
    if (obl.status === "completed" || obl.status === "waived") continue;
    for (const rule of rules) {
      if (!rule.enabled) continue;
      if (rule.category !== obl.category) continue;
      const amount = knownValue(obl);
      if ((amount ?? 0) < (rule.minValueUsd || 0)) continue;

      const dueMs = Date.parse(`${obl.dueDate}T00:00:00Z`);
      const daysUntilDue = Number.isFinite(dueMs) ? Math.ceil((dueMs - nowMs) / 86_400_000) : null;
      const inWindow = rule.leadDays === 0 || (daysUntilDue !== null && daysUntilDue <= rule.leadDays);

      if (inWindow) {
        alerts.push({
          id: `alt-${rule.id}-${obl.id}`,
          ruleId: rule.id,
          ruleName: rule.name,
          obligationId: obl.id,
          docId: obl.docId,
          title: obl.title,
          category: obl.category,
          dueDate: obl.dueDate,
          daysUntilDue,
          contractValueUsd: amount,
          notifyRoles: rule.notifyRoles || [],
          urgency: daysUntilDue !== null && daysUntilDue <= 7 ? "critical" : "warning",
          message:
            obl.category === "renewal"
              ? `In time to say no: ${obl.title} opt-out deadline is ${obl.dueDate} (${daysUntilDue}d remaining; ${amount === null ? "value unknown" : `$${amount.toLocaleString("en-US")}`}).`
              : `${rule.name}: ${obl.title} — ${obl.summary}`,
        });
      }
    }
  }

  alerts.sort((a, b) => (a.daysUntilDue ?? 9999) - (b.daysUntilDue ?? 9999));
  return alerts;
}

export async function scheduleRenewalWatch(workflowRuntime, doc, obligations = []) {
  if (!workflowRuntime?.startWorkflow || !workflowRuntime?.scheduleTimer) return null;
  const wfId = `renewal-watch-${doc.id}`;
  await workflowRuntime.startWorkflow("renewal_obligation_watch", {
    workflowId: wfId,
    input: {
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      obligationCount: obligations.length,
    },
  });
  const pending = obligations.filter(
    (o) => o.alertAt && o.docId === doc.id && ["open", "in_progress"].includes(o.status),
  );
  // Re-extraction or a completion may have removed or moved a deadline.
  // Keep an unchanged timer (including its fired state) across replays.
  if (workflowRuntime.cancelTimer) {
    const wanted = new Map(pending.map((o) => [`tmr-${o.id}`, o.alertAt]));
    for (const timer of workflowRuntime.getWorkflow(wfId).timers) {
      if (wanted.get(timer.timerId) !== timer.fireAt) await workflowRuntime.cancelTimer(wfId, timer.timerId);
    }
  }
  const scheduledTimers = [];
  for (const obl of pending) {
    const timerId = await workflowRuntime.scheduleTimer(wfId, {
      timerId: `tmr-${obl.id}`,
      fireAt: obl.alertAt,
      reason: `${obl.category}: ${obl.summary}`,
    });
    scheduledTimers.push({ timerId, obligationId: obl.id, fireAt: obl.alertAt });
  }
  return { workflowId: wfId, scheduledTimers };
}

export function buildMonthlyCommitments(obligations = []) {
  const buckets = new Map();
  for (const obl of obligations) {
    if (!["open", "in_progress"].includes(obl.status) || obl.category !== "renewal") continue;
    const ym = String(obl.renewalDate || obl.dueDate || "").slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(ym)) continue;
    const entry = buckets.get(ym) || {
      month: ym,
      knownValueUsd: 0,
      unknownValueCount: 0,
      renewalCount: 0,
      autoRenewalCount: 0,
      obligationCount: 0,
      matters: [],
    };
    entry.obligationCount += 1;
    entry.renewalCount += 1;
    if (obl.autoRenew) entry.autoRenewalCount += 1;
    const amount = knownValue(obl);
    if (amount === null) entry.unknownValueCount += 1;
    else entry.knownValueUsd = Math.round((entry.knownValueUsd + amount) * 100) / 100;
    entry.totalCommitmentUsd = entry.unknownValueCount ? null : entry.knownValueUsd;
    if (!entry.matters.includes(obl.docId)) entry.matters.push(obl.docId);
    buckets.set(ym, entry);
  }
  return [...buckets.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export function updateObligationStatus(
  obligations,
  obligationId,
  { status, owner, note, paymentStartDate, actor = "Reviewer" },
) {
  if (status && !OBLIGATION_STATUSES.includes(status)) {
    throw Object.assign(new Error(`Invalid obligation status: ${status}`), { status: 400 });
  }
  let found = false;
  const now = new Date().toISOString();
  const next = (obligations || []).map((obl) => {
    if (obl.id !== obligationId) return obl;
    found = true;
    if (
      paymentStartDate !== undefined &&
      (obl.category !== "payment" || !obl.paymentDays || !calendarDate(paymentStartDate))
    ) {
      throw Object.assign(new Error("Choose a valid invoice date for a confirmed payment term."), {
        status: 400,
      });
    }
    return {
      ...(paymentStartDate === undefined ? obl : datePayment(obl, paymentStartDate)),
      ...(status ? { status } : {}),
      ...(owner !== undefined ? { owner: String(owner).slice(0, 80) } : {}),
      ...(note !== undefined ? { note: String(note).slice(0, 500) } : {}),
      updatedBy: actor,
      updatedAt: now,
    };
  });
  if (!found) throw Object.assign(new Error(`Obligation not found: ${obligationId}`), { status: 404 });
  return next;
}
