// Cash-flow and commitment rollups from recorded fee clauses (Wave 3 · 6.3).
// Amounts, billing frequency, escalators, and dates come from the contract
// or recorded deal variables. Missing figures stay unresolved.

import { extractDealMetrics } from "./risk.js";
import { calendarDate, contractDates, renewalTerms, termStatements } from "./terms.js";

const USD =
  /(?:\bUSD\s*\$?|\bUS\$|(?<![\w$])\$)\s*((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d{1,2})?)(?:\s*(million|thousand|[mk]))?(?![\w%]|[.,]\d)/gi;
const SCALE = { k: 1_000, thousand: 1_000, m: 1_000_000, million: 1_000_000 };
const FEE_CLAUSE = /\b(?:fees?|invoices?|invoiced|subscription|pricing)\b/i;
const NOT_BILLING = /\b(?:service credits?|uptime|sla|liabilit(?:y|ies)|insurance|indemnif)/i;
const UNCERTAIN = /\b(?:if|unless|may|might|could|estimated|example|optional|proposed)\b/i;
const ESCALATOR_HINT = /\b(?:escalat\w*|increase[sd]?|adjust(?:ed|ment)?|cpi|consumer price index)\b/i;

function addMonthsUtc(date, months) {
  if (!date || !Number.isFinite(months)) return null;
  const end = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months + 1, 0));
  end.setUTCDate(Math.min(date.getUTCDate(), end.getUTCDate()));
  return end;
}

function isoDate(date) {
  return date?.toISOString().slice(0, 10) ?? null;
}

function yearMonth(date) {
  return isoDate(date)?.slice(0, 7) ?? null;
}

function parseIso(iso) {
  return calendarDate(iso);
}

function roundUsd(value) {
  return Math.round(value * 100) / 100;
}

function usdAmount(raw, scale) {
  const cents = Math.round(Number(String(raw).replaceAll(",", "")) * 100) * (SCALE[String(scale || "").toLowerCase()] || 1);
  return Number.isSafeInteger(cents) && cents > 0 ? cents / 100 : null;
}

function acceptedParagraphs(doc) {
  return (doc?.clauses || []).filter((clause) => clause?.text && !clause.pendingInsert && (!clause.kind || clause.kind === "p"));
}

function citationFor(clause, match) {
  const start = match.index;
  return { clauseId: clause.id, start, end: start + match[0].length, quote: match[0] };
}

function unique(values) {
  const known = [...new Set(values.filter((value) => value != null && value !== ""))];
  return known.length === 1 ? known[0] : known.length ? undefined : null;
}

function billingHits(text) {
  const hits = [];
  if (/\b(?:monthly fees?|fees? (?:are |shall be )?(?:payable |billed |invoiced )?monthly|invoice[sd]? monthly|billed monthly|per month)\b/i.test(text)) {
    hits.push("monthly");
  }
  if (/\b(?:quarterly fees?|fees? (?:are |shall be )?(?:payable |billed |invoiced )?quarterly|invoice[sd]? quarterly|billed quarterly|per quarter)\b/i.test(text)) {
    hits.push("quarterly");
  }
  if (/\b(?:annual(?:ly)? fees?|fees? (?:are |shall be )?(?:payable |billed |invoiced )?annual(?:ly)?|invoice[sd]? annual(?:ly)?|billed annually|per year|per annum)\b/i.test(text)) {
    hits.push("annual");
  }
  if (
    /\b(?:fees for the initial term total|one[- ]time fees?|invoice[sd]? (?:client )?on the effective date|payable on the effective date)\b/i.test(
      text,
    )
  ) {
    hits.push("term");
  }
  return hits;
}

function periodicFeeUsd(text, frequency) {
  if (!frequency || frequency === "term") return null;
  const label =
    frequency === "monthly"
      ? "monthly"
      : frequency === "quarterly"
        ? "quarterly"
        : "annual(?:ly)?|per year|per annum";
  const pattern = new RegExp(
    `\\b(?:${label})\\s+fees?\\s+(?:of|are|shall be|will be)\\s+(?:USD\\s*\\$?|US\\$|\\$)?\\s*((?:\\d{1,3}(?:,\\d{3})+|\\d+)(?:\\.\\d{1,2})?)`,
    "i",
  );
  const match = text.match(pattern);
  if (match) return usdAmount(match[1]);
  const amounts = [...text.matchAll(USD)].map((item) => usdAmount(item[1], item[2])).filter((value) => value != null);
  return amounts.length === 1 ? amounts[0] : null;
}

function extractEscalator(clauses) {
  const percents = [];
  const citations = [];
  let hinted = false;
  for (const clause of clauses) {
    if (UNCERTAIN.test(clause.text) && ESCALATOR_HINT.test(clause.text) && !/\d+(?:\.\d+)?\s*%/.test(clause.text)) {
      hinted = true;
      continue;
    }
    if (!ESCALATOR_HINT.test(clause.text) && !/\bfees?\b[^.]{0,40}\b(?:increase|adjust)/i.test(clause.text)) continue;
    hinted = true;
    for (const match of clause.text.matchAll(/\b(\d+(?:\.\d+)?)\s*%/g)) {
      const around = clause.text.slice(Math.max(0, match.index - 80), match.index + match[0].length + 80);
      if (!ESCALATOR_HINT.test(around) && !/\bfees?\b/i.test(around)) continue;
      percents.push(Number(match[1]));
      citations.push(citationFor(clause, match));
    }
  }
  const uniquePercents = [...new Set(percents.filter((value) => Number.isFinite(value) && value > 0 && value <= 100))];
  if (uniquePercents.length === 1) {
    return { escalatorPercent: uniquePercents[0], escalatorCitation: citations[0], escalatorUnresolved: false };
  }
  if (hinted || uniquePercents.length > 1) {
    return { escalatorPercent: null, escalatorCitation: citations[0] || null, escalatorUnresolved: true };
  }
  return { escalatorPercent: null, escalatorCitation: null, escalatorUnresolved: false };
}

export function extractCommercialTerms(doc) {
  const metrics = extractDealMetrics(doc);
  const rows = termStatements(doc);
  const { effectiveDate, termMonths } = contractDates(rows, doc?.dealVariables);
  const { autoRenew, citation: renewalCitation } = renewalTerms(rows);
  const feeClauses = acceptedParagraphs(doc).filter((clause) => FEE_CLAUSE.test(clause.text) && !NOT_BILLING.test(clause.text));
  const frequencies = feeClauses.flatMap((clause) => billingHits(clause.text));
  const billingFrequency = unique(frequencies);
  const frequencyConflict = billingFrequency === undefined;
  const billingCitation =
    feeClauses
      .map((clause) => {
        const match = clause.text.match(
          /\b(?:monthly fees?|quarterly fees?|annual(?:ly)? fees?|fees for the initial term total|invoice[sd]? (?:client )?on the effective date|per month|per quarter|per year|per annum)\b/i,
        );
        return match ? citationFor(clause, match) : null;
      })
      .find(Boolean) || metrics.contractValueCitation;
  const feeText = feeClauses.map((clause) => clause.text).join("\n");
  const periodic = frequencyConflict ? null : periodicFeeUsd(feeText, billingFrequency);
  const recorded = Number.isFinite(metrics.contractValueUsd) && metrics.contractValueUsd > 0 ? metrics.contractValueUsd : null;
  let amountUsd = recorded;
  let amountSource = metrics.contractValueSource;
  if (periodic != null) {
    if (recorded != null && recorded !== periodic && billingFrequency !== "term") {
      amountUsd = null;
      amountSource = null;
    } else if (recorded == null) {
      amountUsd = periodic;
      amountSource = "inferred";
    }
  }
  const escalator = extractEscalator(feeClauses.length ? feeClauses : acceptedParagraphs(doc).filter((clause) => /\bfees?\b/i.test(clause.text)));
  const endDate = addMonthsUtc(effectiveDate, termMonths);
  const renewalDate = autoRenew ? endDate : null;
  const missing = [];
  if (amountUsd == null) missing.push("amount");
  if (!billingFrequency) missing.push(frequencyConflict ? "conflicting billing frequency" : "billing frequency");
  if (!effectiveDate) missing.push("effective date");
  if ((billingFrequency === "term" || billingFrequency === "annual" || autoRenew) && !termMonths) missing.push("term length");
  const invoiceOnEffectiveDate = /\binvoice[sd]? (?:client )?on the effective date\b/i.test(feeText);
  const invoiceTarget = feeText.match(/\b(?:initial )?invoice target\s+(\d{4}-\d{2}-\d{2})\b/i);
  const invoiceDate = invoiceTarget?.[1] || (invoiceOnEffectiveDate ? isoDate(effectiveDate) : null);
  if (billingFrequency === "term" && !invoiceDate) missing.push("invoice date");
  return {
    docId: doc.id,
    title: doc.title || doc.matter || doc.id,
    lifecycleState: doc.lifecycle?.state || "draft",
    amountUsd,
    amountSource,
    amountCitation: metrics.contractValueCitation,
    billingFrequency: billingFrequency || null,
    billingCitation,
    invoiceOnEffectiveDate,
    invoiceDate,
    escalatorPercent: escalator.escalatorPercent,
    escalatorCitation: escalator.escalatorCitation,
    escalatorUnresolved: escalator.escalatorUnresolved,
    autoRenew: autoRenew ?? null,
    renewalCitation,
    effectiveDate: isoDate(effectiveDate),
    termMonths: termMonths || null,
    endDate: isoDate(endDate),
    renewalDate: isoDate(renewalDate),
    missing,
  };
}

function inWindow(iso, fromIso, toIso) {
  return iso && iso >= fromIso && iso <= toIso;
}

function applyEscalator(amount, terms, onRenewal) {
  if (!onRenewal) return { amountUsd: amount, unresolved: false };
  if (terms.escalatorUnresolved) return { amountUsd: null, unresolved: true };
  if (terms.escalatorPercent == null) return { amountUsd: amount, unresolved: false };
  if (amount == null) return { amountUsd: null, unresolved: true };
  return { amountUsd: roundUsd(amount * (1 + terms.escalatorPercent / 100)), unresolved: false };
}

function scheduleContract(terms, { fromIso, toIso }) {
  const events = [];
  const unresolved = [...terms.missing];
  if (terms.escalatorUnresolved) unresolved.push("escalator");
  const start = parseIso(terms.effectiveDate);
  const end = parseIso(terms.endDate);
  const canSchedule = terms.amountUsd != null && terms.billingFrequency && start && unresolved.filter((item) => item !== "escalator").length === 0;

  const recurring = canSchedule && ["monthly", "quarterly", "annual"].includes(terms.billingFrequency);
  if (!recurring && terms.amountUsd != null && terms.invoiceDate && inWindow(terms.invoiceDate, fromIso, toIso)) {
    events.push({
      docId: terms.docId,
      title: terms.title,
      date: terms.invoiceDate,
      month: terms.invoiceDate.slice(0, 7),
      amountUsd: terms.amountUsd,
      kind: "invoice",
      billingFrequency: terms.billingFrequency,
      citation: terms.billingCitation || terms.amountCitation,
    });
  }

  if (canSchedule && ["monthly", "quarterly", "annual"].includes(terms.billingFrequency)) {
    const step = terms.billingFrequency === "monthly" ? 1 : terms.billingFrequency === "quarterly" ? 3 : 12;
    const horizonEnd = parseIso(toIso);
    let cursor = start;
    let guard = 0;
    while (cursor && horizonEnd && cursor <= horizonEnd && guard < 240) {
      const iso = isoDate(cursor);
      const afterTerm = end && cursor >= end;
      if (afterTerm && terms.autoRenew !== true) break;
      if (afterTerm && terms.autoRenew === true && terms.escalatorUnresolved) {
        unresolved.push("escalator");
        break;
      }
      if (inWindow(iso, fromIso, toIso)) {
        const priced = applyEscalator(terms.amountUsd, terms, afterTerm);
        events.push({
          docId: terms.docId,
          title: terms.title,
          date: iso,
          month: iso.slice(0, 7),
          amountUsd: priced.amountUsd,
          kind: afterTerm ? "renewal" : "invoice",
          billingFrequency: terms.billingFrequency,
          citation: afterTerm ? terms.escalatorCitation || terms.renewalCitation || terms.billingCitation : terms.billingCitation,
        });
      }
      cursor = addMonthsUtc(cursor, step);
      guard += 1;
    }
  }

  let renewalSpend = null;
  if (terms.autoRenew === true && terms.renewalDate && inWindow(terms.renewalDate, fromIso, toIso)) {
    const priced = applyEscalator(terms.amountUsd, terms, true);
    renewalSpend = {
      docId: terms.docId,
      title: terms.title,
      date: terms.renewalDate,
      month: terms.renewalDate.slice(0, 7),
      amountUsd: priced.unresolved || terms.amountUsd == null ? null : priced.amountUsd,
      kind: "renewal",
      billingFrequency: terms.billingFrequency,
      escalatorPercent: terms.escalatorPercent,
      citation: terms.escalatorCitation || terms.renewalCitation || terms.amountCitation,
    };
    if (renewalSpend.amountUsd == null) unresolved.push(terms.amountUsd == null ? "amount" : "escalator");
    // Term-total contracts invoice once; the renewal fee is a separate upcoming spend event.
    if (terms.billingFrequency === "term" || !canSchedule) {
      events.push({
        ...renewalSpend,
        citation: renewalSpend.citation,
      });
    }
  } else if (terms.autoRenew == null && terms.renewalCitation) {
    unresolved.push("renewal terms");
  }

  return { events, unresolved: [...new Set(unresolved)], renewalSpend };
}

function monthKeys(fromIso, horizonMonths) {
  const start = parseIso(`${fromIso.slice(0, 7)}-01`);
  return Array.from({ length: horizonMonths }, (_, index) => yearMonth(addMonthsUtc(start, index)));
}

function bucketEvents(events, months) {
  return months.map((month) => {
    const slice = events.filter((event) => event.month === month);
    const unknownValueCount = slice.filter((event) => event.amountUsd == null).length;
    const knownValueUsd = roundUsd(slice.reduce((sum, event) => sum + (event.amountUsd || 0), 0));
    return {
      month,
      knownValueUsd,
      unknownValueCount,
      totalCommitmentUsd: unknownValueCount ? null : knownValueUsd,
      eventCount: slice.length,
      invoiceCount: slice.filter((event) => event.kind === "invoice").length,
      renewalCount: slice.filter((event) => event.kind === "renewal").length,
      matters: [...new Set(slice.map((event) => event.docId))],
    };
  });
}

export function buildCashFlowRollup(docs = [], { now = new Date(), horizonMonths = 12, docId } = {}) {
  const nowDate = now instanceof Date ? now : new Date(now);
  const fromIso = isoDate(new Date(Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth(), 1)));
  const toDate = addMonthsUtc(parseIso(fromIso), horizonMonths);
  const toIso = isoDate(new Date(toDate.getTime() - 86_400_000));
  const months = monthKeys(fromIso, horizonMonths);
  const selected = docs.filter((doc) => {
    if (docId && doc.id !== docId) return false;
    return (doc.lifecycle?.state || "draft") === "active";
  });

  const contracts = [];
  const events = [];
  const renewalSpend = [];
  const unresolved = [];

  for (const doc of selected) {
    const terms = extractCommercialTerms(doc);
    const scheduled = scheduleContract(terms, { fromIso, toIso });
    contracts.push({ ...terms, unresolved: scheduled.unresolved });
    events.push(...scheduled.events);
    if (scheduled.renewalSpend) renewalSpend.push(scheduled.renewalSpend);
    if (scheduled.unresolved.length) {
      unresolved.push({
        docId: terms.docId,
        title: terms.title,
        reasons: scheduled.unresolved,
        amountUsd: terms.amountUsd,
        billingFrequency: terms.billingFrequency,
        citation: terms.billingCitation || terms.amountCitation,
      });
    }
  }

  const monthly = bucketEvents(events, months);
  const unknownEventCount = events.filter((event) => event.amountUsd == null).length;
  const knownUpcomingUsd = roundUsd(events.reduce((sum, event) => sum + (event.amountUsd || 0), 0));
  const renewalUnknown = renewalSpend.filter((row) => row.amountUsd == null).length;
  const knownRenewalUsd = roundUsd(renewalSpend.reduce((sum, row) => sum + (row.amountUsd || 0), 0));

  return {
    from: fromIso,
    to: toIso,
    horizonMonths,
    contractCount: selected.length,
    knownUpcomingUsd,
    unknownEventCount,
    totalUpcomingUsd: unknownEventCount || unresolved.length ? null : knownUpcomingUsd,
    knownRenewalUsd,
    renewalUnknownCount: renewalUnknown,
    totalRenewalUsd: renewalUnknown ? null : knownRenewalUsd,
    unresolvedCount: unresolved.length,
    monthly,
    renewalSpend: renewalSpend.sort((a, b) => a.date.localeCompare(b.date) || a.docId.localeCompare(b.docId)),
    unresolved,
    contracts,
    events: events.sort((a, b) => a.date.localeCompare(b.date) || a.docId.localeCompare(b.docId)),
  };
}
