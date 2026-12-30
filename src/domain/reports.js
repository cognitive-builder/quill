// Natural-language self-service reports (Wave 3 · 6.4).
// Questions map to a fixed plan. Figures come from recorded workspace
// contracts, vendor records, obligations, and cash-flow rollups.
// Missing amounts stay unresolved. Market questions abstain.

import { createHash } from "node:crypto";
import { computeLegalOpsRoi } from "./analytics.js";
import { buildCashFlowRollup } from "./cashflow.js";
import { STATE_LABELS } from "./lifecycle.js";
import { OBLIGATION_CATEGORY_LABELS } from "./obligations.js";
import { csvWithPrivilege, privilegeMeta } from "./privilege.js";
import { extractDealMetrics } from "./risk.js";

export const REPORT_EXAMPLES = [
  "How many contracts are in each business unit?",
  "What is the recorded contract value by business unit?",
  "What is the recorded contract value by vendor?",
  "How many contracts are in each lifecycle stage?",
  "How many open obligations are in each category?",
  "What is the upcoming renewal spend by month?",
  "What is the recorded annualized vendor spend by criticality?",
  "How many playbook deviations are in each clause family?",
];

const CLAUSE_LABELS = {
  liability: "Liability",
  indemnity: "Indemnity",
  ownership: "IP Rights",
  data_protection: "Data Privacy",
  confidentiality: "Confidentiality",
  payment: "Payment",
  renewal: "Renewal",
  law: "Governing law",
  cure: "Cure",
  amendments: "Amendments",
  other: "Other",
};

const MARKET =
  /\b(?:market(?:\s+rate|\s+practice|\s+standard)?|benchmark|industry(?:\s+average)?|peer(?:\s+group)?|competitor|typical(?:ly)?|gartner|forrester)\b/i;
const ADVICE = /\b(?:legal advice|should we|is it enforceable|will this hold up)\b/i;
const PREDICT = /\b(?:predict(?:ed|ion)?|forecast|churn|win rate|next year'?s revenue)\b/i;

function normalizeQuestion(question) {
  return String(question || "")
    .trim()
    .replace(/\s+/g, " ")
    .slice(0, 500);
}

function recordedValue(doc) {
  const recorded = doc?.dealVariables?.contractValueUsd;
  if (Number.isFinite(recorded) && recorded > 0) {
    return { amountUsd: recorded, source: "recorded_deal_variable", citation: null };
  }
  const metrics = extractDealMetrics(doc);
  if (metrics.contractValueSource === "inferred" && Number.isFinite(metrics.contractValueUsd) && metrics.contractValueUsd > 0) {
    return {
      amountUsd: metrics.contractValueUsd,
      source: "cited_contract_fee",
      citation: metrics.contractValueCitation,
    };
  }
  return { amountUsd: null, source: null, citation: null };
}

function buName(doc, units) {
  const unit = (units || []).find((row) => row.id === doc.businessUnitId);
  return unit?.name || "Unassigned";
}

function vendorName(doc, vendors) {
  const vendor = (vendors || []).find((row) => row.id === doc.vendorId);
  return vendor?.legalName || "No recorded vendor";
}

function quoteCsv(value) {
  const text = String(value ?? "").replaceAll('"', '""');
  return `"${/^\s*[=+\-@]/.test(text) ? "'" : ""}${text}"`;
}

function csvFromTable(columns, rows) {
  const lines = [columns.map(quoteCsv).join(",")];
  for (const row of rows) lines.push(columns.map((column) => quoteCsv(row[column])).join(","));
  return csvWithPrivilege(lines.join("\r\n"));
}

function fingerprint(planId, question, series) {
  return createHash("sha256")
    .update(JSON.stringify({ planId, question, series }))
    .digest("hex");
}

function abstain(question, reason) {
  return {
    question,
    abstained: true,
    reason,
    planId: null,
    title: null,
    summary: reason,
    chart: null,
    columns: [],
    rows: [],
    csv: csvFromTable(["Question", "Result"], [{ Question: question, Result: reason }]),
    privilege: privilegeMeta(),
    dataProvenance: "derived_strictly_from_workspace_records",
    fingerprint: fingerprint("abstain", question, []),
    unresolvedCount: 0,
    sources: [],
  };
}

function finish({ question, planId, title, summary, unit, series, columns, rows, unresolvedCount, sources }) {
  const chartSeries = series.map((row) => ({
    label: row.label,
    value: row.value,
    unresolved: Boolean(row.unresolved),
  }));
  return {
    question,
    abstained: false,
    reason: null,
    planId,
    title,
    summary,
    chart: { type: "bar", unit, series: chartSeries },
    columns,
    rows,
    csv: csvFromTable(columns, rows),
    privilege: privilegeMeta(),
    dataProvenance: "derived_strictly_from_workspace_records",
    fingerprint: fingerprint(planId, question, chartSeries),
    unresolvedCount,
    sources,
  };
}

function groupCount(docs, keyFn) {
  const groups = new Map();
  for (const doc of docs) {
    const label = keyFn(doc);
    const current = groups.get(label) || { label, value: 0, unresolved: false, members: [] };
    current.value += 1;
    current.members.push(doc);
    groups.set(label, current);
  }
  return [...groups.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
}

function groupValue(docs, keyFn) {
  const groups = new Map();
  for (const doc of docs) {
    const label = keyFn(doc);
    const current = groups.get(label) || {
      label,
      value: 0,
      knownCount: 0,
      unresolvedCount: 0,
      members: [],
    };
    const recorded = recordedValue(doc);
    if (recorded.amountUsd == null) current.unresolvedCount += 1;
    else {
      current.value += recorded.amountUsd;
      current.knownCount += 1;
    }
    current.members.push({ doc, recorded });
    groups.set(label, current);
  }
  return [...groups.values()]
    .map((row) => ({
      ...row,
      value: row.knownCount ? row.value : null,
      unresolved: row.unresolvedCount > 0,
    }))
    .sort((a, b) => (b.value || 0) - (a.value || 0) || a.label.localeCompare(b.label));
}

function matchPlan(question) {
  const q = question.toLowerCase();
  if (/\brenewal spend\b|\bupcoming renewal\b|\brenewals? by month\b/.test(q)) return "renewal_spend_by_month";
  if (/\bobligation/.test(q) && /\bcategor/.test(q)) return "obligations_by_category";
  if (/\bplaybook\b|\bdeviation/.test(q) && /\b(clause|family|families)\b/.test(q)) return "deviations_by_clause_family";
  if (/\bvendor/.test(q) && /\b(criticality|spend|annualized)\b/.test(q) && !/\bcontract value\b/.test(q)) {
    return "vendor_spend_by_criticality";
  }
  if (/\bcontract value\b|\brecorded value\b|\bdeal value\b/.test(q) && /\bvendor/.test(q)) return "value_by_vendor";
  if (/\bcontract value\b|\brecorded value\b|\bdeal value\b/.test(q) && /\b(business unit|bu)\b/.test(q)) {
    return "value_by_business_unit";
  }
  if (/\blifecycle\b|\bstage\b|\bstatus\b/.test(q) && /\bcontract/.test(q)) return "contracts_by_lifecycle";
  if (/\bhow many\b|\bcount\b|\bnumber of\b/.test(q) && /\bcontract/.test(q) && /\b(business unit|bu)\b/.test(q)) {
    return "contracts_by_business_unit";
  }
  if (/\bcontracts? by (business unit|bu)\b/.test(q)) return "contracts_by_business_unit";
  if (/\bcontract value\b|\brecorded value\b/.test(q)) return "value_by_business_unit";
  return null;
}

function contractsByBusinessUnit(question, docs, units) {
  if (!docs.length) return abstain(question, "This workspace has no recorded contracts to count.");
  const groups = groupCount(docs, (doc) => buName(doc, units));
  return finish({
    question,
    planId: "contracts_by_business_unit",
    title: "Contracts by business unit",
    summary: `${docs.length} recorded contract${docs.length === 1 ? "" : "s"} counted by business unit.`,
    unit: "contracts",
    series: groups,
    columns: ["Business unit", "Contracts"],
    rows: groups.map((row) => ({ "Business unit": row.label, Contracts: row.value })),
    unresolvedCount: 0,
    sources: docs.map((doc) => ({ docId: doc.id, title: doc.title, field: "businessUnitId" })),
  });
}

function valueByBusinessUnit(question, docs, units) {
  if (!docs.length) return abstain(question, "This workspace has no recorded contracts to total.");
  const groups = groupValue(docs, (doc) => buName(doc, units));
  const known = groups.reduce((sum, row) => sum + (row.value || 0), 0);
  const unresolvedCount = groups.reduce((sum, row) => sum + row.unresolvedCount, 0);
  if (!known && unresolvedCount === docs.length) {
    return abstain(question, "No recorded contract values are available to chart.");
  }
  return finish({
    question,
    planId: "value_by_business_unit",
    title: "Recorded contract value by business unit",
    summary: unresolvedCount
      ? `${unresolvedCount} contract${unresolvedCount === 1 ? "" : "s"} ${unresolvedCount === 1 ? "has" : "have"} no recorded value and ${unresolvedCount === 1 ? "stays" : "stay"} unresolved.`
      : "Every counted contract has a recorded or cited value.",
    unit: "usd",
    series: groups,
    columns: ["Business unit", "Known value (USD)", "Contracts with a value", "Unresolved"],
    rows: groups.map((row) => ({
      "Business unit": row.label,
      "Known value (USD)": row.value == null ? "" : row.value,
      "Contracts with a value": row.knownCount,
      Unresolved: row.unresolvedCount,
    })),
    unresolvedCount,
    sources: docs.map((doc) => ({ docId: doc.id, title: doc.title, field: "dealVariables.contractValueUsd" })),
  });
}

function valueByVendor(question, docs, vendors) {
  if (!docs.length) return abstain(question, "This workspace has no recorded contracts to total.");
  const groups = groupValue(docs, (doc) => vendorName(doc, vendors));
  const known = groups.reduce((sum, row) => sum + (row.value || 0), 0);
  const unresolvedCount = groups.reduce((sum, row) => sum + row.unresolvedCount, 0);
  if (!known && unresolvedCount === docs.length) {
    return abstain(question, "No recorded contract values are available to chart.");
  }
  return finish({
    question,
    planId: "value_by_vendor",
    title: "Recorded contract value by vendor",
    summary: unresolvedCount
      ? `${unresolvedCount} contract${unresolvedCount === 1 ? "" : "s"} ${unresolvedCount === 1 ? "has" : "have"} no recorded value and ${unresolvedCount === 1 ? "stays" : "stay"} unresolved.`
      : "Every counted contract has a recorded or cited value.",
    unit: "usd",
    series: groups,
    columns: ["Vendor", "Known value (USD)", "Contracts with a value", "Unresolved"],
    rows: groups.map((row) => ({
      Vendor: row.label,
      "Known value (USD)": row.value == null ? "" : row.value,
      "Contracts with a value": row.knownCount,
      Unresolved: row.unresolvedCount,
    })),
    unresolvedCount,
    sources: docs.map((doc) => ({ docId: doc.id, title: doc.title, field: "vendorId" })),
  });
}

function contractsByLifecycle(question, docs) {
  if (!docs.length) return abstain(question, "This workspace has no recorded contracts to count.");
  const groups = groupCount(docs, (doc) => STATE_LABELS[doc.lifecycle?.state] || "Draft");
  return finish({
    question,
    planId: "contracts_by_lifecycle",
    title: "Contracts by lifecycle stage",
    summary: `${docs.length} recorded contract${docs.length === 1 ? "" : "s"} counted by lifecycle stage.`,
    unit: "contracts",
    series: groups,
    columns: ["Lifecycle stage", "Contracts"],
    rows: groups.map((row) => ({ "Lifecycle stage": row.label, Contracts: row.value })),
    unresolvedCount: 0,
    sources: docs.map((doc) => ({ docId: doc.id, title: doc.title, field: "lifecycle.state" })),
  });
}

function obligationsByCategory(question, obligations) {
  const open = (obligations || []).filter((row) => ["open", "in_progress"].includes(row.status));
  if (!open.length) return abstain(question, "This workspace has no open obligations to count.");
  const groups = new Map();
  for (const item of open) {
    const label = OBLIGATION_CATEGORY_LABELS[item.category] || item.category || "Other";
    const current = groups.get(label) || { label, value: 0, unresolved: false };
    current.value += 1;
    if (!item.dueDate) current.unresolved = true;
    groups.set(label, current);
  }
  const series = [...groups.values()].sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  const unresolvedCount = open.filter((item) => !item.dueDate).length;
  return finish({
    question,
    planId: "obligations_by_category",
    title: "Open obligations by category",
    summary: unresolvedCount
      ? `${open.length} open obligation${open.length === 1 ? "" : "s"}. ${unresolvedCount} still need a confirmed date.`
      : `${open.length} open obligation${open.length === 1 ? "" : "s"} counted by category.`,
    unit: "obligations",
    series,
    columns: ["Category", "Open obligations", "Missing a confirmed date"],
    rows: series.map((row) => ({
      Category: row.label,
      "Open obligations": row.value,
      "Missing a confirmed date": open.filter(
        (item) => (OBLIGATION_CATEGORY_LABELS[item.category] || item.category || "Other") === row.label && !item.dueDate,
      ).length,
    })),
    unresolvedCount,
    sources: open.map((item) => ({ docId: item.docId, title: item.title, field: "obligations.category" })),
  });
}

function renewalSpendByMonth(question, docs, now) {
  const rollup = buildCashFlowRollup(docs, { now });
  if (!rollup.contractCount) return abstain(question, "This workspace has no active contracts with recorded cash-flow figures.");
  const months = new Map(rollup.monthly.map((row) => [row.month, { label: row.month, value: 0, unresolvedCount: 0 }]));
  for (const row of rollup.renewalSpend) {
    const month = String(row.date || "").slice(0, 7);
    if (!months.has(month)) continue;
    const current = months.get(month);
    if (row.amountUsd == null) current.unresolvedCount += 1;
    else current.value += row.amountUsd;
  }
  const series = [...months.values()].map((row) => ({
    label: row.label,
    value: row.unresolvedCount && !row.value ? null : row.value,
    unresolved: row.unresolvedCount > 0,
    unresolvedCount: row.unresolvedCount,
  }));
  const unresolvedCount = series.reduce((sum, row) => sum + row.unresolvedCount, 0);
  if (!rollup.renewalSpend.length) {
    return abstain(question, "No upcoming renewals with recorded dates fall in this cash-flow window.");
  }
  return finish({
    question,
    planId: "renewal_spend_by_month",
    title: "Upcoming renewal spend by month",
    summary: unresolvedCount
      ? `${unresolvedCount} renewal${unresolvedCount === 1 ? "" : "s"} have no confirmed amount and stay unresolved.`
      : "Renewal amounts come from recorded contract figures in the cash-flow window.",
    unit: "usd",
    series,
    columns: ["Month", "Known renewal spend (USD)", "Unresolved"],
    rows: series.map((row) => ({
      Month: row.label,
      "Known renewal spend (USD)": row.value == null ? "" : row.value,
      Unresolved: row.unresolvedCount,
    })),
    unresolvedCount,
    sources: rollup.renewalSpend.map((row) => ({ docId: row.docId, title: row.title, field: "renewalSpend.amountUsd" })),
  });
}

function vendorSpendByCriticality(question, vendors) {
  if (!vendors.length) return abstain(question, "This workspace has no recorded vendor profiles to total.");
  const groups = new Map();
  for (const vendor of vendors) {
    const label = vendor.criticality || "medium";
    const current = groups.get(label) || { label, value: 0, unresolvedCount: 0, knownCount: 0 };
    if (Number.isFinite(vendor.annualizedSpendUsd) && vendor.annualizedSpendUsd > 0) {
      current.value += vendor.annualizedSpendUsd;
      current.knownCount += 1;
    } else current.unresolvedCount += 1;
    groups.set(label, current);
  }
  const series = [...groups.values()]
    .map((row) => ({
      label: row.label,
      value: row.knownCount ? row.value : null,
      unresolved: row.unresolvedCount > 0,
      unresolvedCount: row.unresolvedCount,
      knownCount: row.knownCount,
    }))
    .sort((a, b) => (b.value || 0) - (a.value || 0) || a.label.localeCompare(b.label));
  const unresolvedCount = series.reduce((sum, row) => sum + row.unresolvedCount, 0);
  if (!series.some((row) => row.value)) {
    return abstain(question, "No recorded annualized vendor spend is available to chart.");
  }
  return finish({
    question,
    planId: "vendor_spend_by_criticality",
    title: "Recorded annualized vendor spend by criticality",
    summary: unresolvedCount
      ? `${unresolvedCount} vendor${unresolvedCount === 1 ? "" : "s"} have no recorded annualized spend.`
      : "Spend figures come from the vendor directory.",
    unit: "usd",
    series,
    columns: ["Criticality", "Known annualized spend (USD)", "Vendors with spend", "Unresolved"],
    rows: series.map((row) => ({
      Criticality: row.label,
      "Known annualized spend (USD)": row.value == null ? "" : row.value,
      "Vendors with spend": row.knownCount,
      Unresolved: row.unresolvedCount,
    })),
    unresolvedCount,
    sources: vendors.map((vendor) => ({ vendorId: vendor.id, title: vendor.legalName, field: "annualizedSpendUsd" })),
  });
}

function deviationsByClauseFamily(question, docs, units) {
  if (!docs.length) return abstain(question, "This workspace has no recorded contracts to score.");
  const roi = computeLegalOpsRoi(docs, { businessUnits: units });
  const totals = new Map();
  for (const family of roi.clauseFamilies) totals.set(family, { label: CLAUSE_LABELS[family] || family, value: 0, scored: 0 });
  for (const row of roi.heatmap) {
    for (const family of roi.clauseFamilies) {
      const cell = row.clauses[family];
      const current = totals.get(family);
      current.value += cell.deviations;
      current.scored += cell.total;
    }
  }
  const series = [...totals.values()]
    .filter((row) => row.scored > 0)
    .sort((a, b) => b.value - a.value || a.label.localeCompare(b.label));
  if (!series.length) return abstain(question, "No scored playbook clauses are available to chart.");
  return finish({
    question,
    planId: "deviations_by_clause_family",
    title: "Playbook deviations by clause family",
    summary: "Deviation counts come from currently scored clauses on workspace contracts.",
    unit: "deviations",
    series,
    columns: ["Clause family", "Deviations", "Scored clauses"],
    rows: series.map((row) => ({
      "Clause family": row.label,
      Deviations: row.value,
      "Scored clauses": row.scored,
    })),
    unresolvedCount: 0,
    sources: [{ field: "analytics.heatmap" }],
  });
}

export function answerReportQuestion(
  question,
  {
    docs = [],
    businessUnits = [],
    vendors = [],
    obligations = [],
    now = new Date(),
  } = {},
) {
  const asked = normalizeQuestion(question);
  if (!asked) return abstain("", "Ask a specific question about recorded workspace contracts.");
  if (MARKET.test(asked) || ADVICE.test(asked) || PREDICT.test(asked)) {
    return abstain(asked, "I can only chart recorded workspace contracts. I can’t verify market practice, forecasts, or legal advice.");
  }
  const planId = matchPlan(asked);
  if (!planId) {
    return abstain(
      asked,
      "This workspace cannot support that question from recorded contract figures. Ask about business units, vendors, lifecycle, obligations, renewal spend, or playbook deviations.",
    );
  }
  if (planId === "contracts_by_business_unit") return contractsByBusinessUnit(asked, docs, businessUnits);
  if (planId === "value_by_business_unit") return valueByBusinessUnit(asked, docs, businessUnits);
  if (planId === "value_by_vendor") return valueByVendor(asked, docs, vendors);
  if (planId === "contracts_by_lifecycle") return contractsByLifecycle(asked, docs);
  if (planId === "obligations_by_category") return obligationsByCategory(asked, obligations);
  if (planId === "renewal_spend_by_month") return renewalSpendByMonth(asked, docs, now);
  if (planId === "vendor_spend_by_criticality") return vendorSpendByCriticality(asked, vendors);
  return deviationsByClauseFamily(asked, docs, businessUnits);
}
