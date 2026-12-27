// Unified contract + vendor/TPRM matter record. Commercial fields cite
// accepted contract text or stay marked unconfirmed. Vendor directory facts
// stay separate from inferred name matches.

import { extractDealMetrics } from "./risk.js";
import { contractDates, renewalTerms, termStatements } from "./terms.js";

const LAW_PATTERNS = [
  ["Delaware", /\bState\s+of\s+Delaware\b|\bDelaware\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?Delaware\b/i],
  ["New York", /\bState\s+of\s+New\s+York\b|\bNew\s+York\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?New\s+York\b/i],
  ["California", /\bState\s+of\s+California\b|\bCalifornia\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?California\b/i],
  ["England & Wales", /\bEngland\s+and\s+Wales\b|\bEnglish\s+law\b/i],
  ["Texas", /\bState\s+of\s+Texas\b|\bTexas\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?Texas\b/i],
];

function acceptedClauses(doc) {
  return (doc?.clauses || []).filter((clause) => clause?.text && !clause.pendingInsert && (!clause.kind || clause.kind === "p"));
}

function findCitation(doc, regex) {
  for (const clause of acceptedClauses(doc)) {
    const match = clause.text.match(regex);
    if (match && typeof match.index === "number") {
      const start = match.index;
      const end = Math.min(clause.text.length, start + match[0].length);
      return { clauseId: clause.id, start, end, quote: clause.text.slice(start, end) };
    }
  }
  return null;
}

function field(label, value, citation) {
  const cited = Boolean(citation?.quote);
  return {
    label,
    value: value == null || value === "" ? null : value,
    status: cited ? "cited" : "unconfirmed",
    citation: cited ? citation : null,
  };
}

function formatUsd(amount) {
  return Number.isFinite(amount) ? `$${amount.toLocaleString("en-US")}` : null;
}

function extractTerm(doc) {
  const rows = termStatements(doc);
  const { termMonths } = contractDates(rows, doc?.dealVariables);
  const citation =
    findCitation(doc, /\binitial term is \d+ months\b/i) ||
    findCitation(doc, /\bcontinue for (?:one \(1\) year|\d+ (?:months?|years?))\b/i) ||
    findCitation(doc, /\b(?:initial term|term of this agreement)[^.\n]{0,80}/i);
  return field("Term", termMonths ? `${termMonths} months` : null, citation);
}

function extractValue(doc) {
  const cited = extractDealMetrics({ clauses: doc?.clauses || [] });
  const recorded = extractDealMetrics(doc);
  const citation = cited.contractValueCitation;
  const value = formatUsd(citation ? cited.contractValueUsd : recorded.contractValueUsd);
  return {
    ...field("Contract value", value, citation),
    source: recorded.contractValueSource,
  };
}

function extractRenewal(doc) {
  const renewal = renewalTerms(termStatements(doc));
  const value =
    renewal.autoRenew === true ? "Auto-renewal" : renewal.autoRenew === false ? "No auto-renewal" : null;
  return field("Auto-renewal", value, renewal.citation);
}

function extractGoverningLaw(doc) {
  for (const [label, regex] of LAW_PATTERNS) {
    const citation = findCitation(doc, regex);
    if (citation) return field("Governing law", label, citation);
  }
  const generic = findCitation(doc, /governed\s+by\s+the\s+laws\s+of\s+[^.\n]{3,60}/i);
  return field("Governing law", generic ? generic.quote : null, generic);
}

function extractLiabilityCap(doc) {
  const metrics = extractDealMetrics(doc);
  const citation =
    metrics.liabilityCapCitation ||
    metrics.uncappedCitations[0] ||
    findCitation(
      doc,
      /(?:aggregate|total|maximum)?\s*liability[^.\n]{0,140}(?:exceed|limited\s+to|capped\s+at|fees\s+paid)[^.\n]{0,80}/i,
    );
  let value = null;
  if (metrics.uncapped) value = "Uncapped";
  else if (metrics.liabilityCapUsd) value = formatUsd(metrics.liabilityCapUsd);
  else if (metrics.liabilityCapMonths) value = `${metrics.liabilityCapMonths} months fees`;
  else if (citation) value = citation.quote.slice(0, 90);
  return field("Liability cap", value, citation);
}

function vendorFacts(vendor) {
  if (!vendor) return null;
  const info = vendor.infoSec || {};
  return {
    id: vendor.id,
    legalName: vendor.legalName,
    criticality: vendor.criticality || null,
    riskScore: Number.isFinite(vendor.riskScore) ? vendor.riskScore : null,
    vendorOwner: vendor.vendorOwner || null,
    infoSecStatus: info.status || null,
    soc2Expiry: info.soc2Expiry || null,
    isoExpiry: info.isoExpiry || null,
    dataCategories: Array.isArray(info.dataCategories) ? info.dataCategories : [],
    subProcessors: Array.isArray(info.subProcessors) ? info.subProcessors : [],
    dpaRequired: Boolean(info.dpaRequired),
    annualizedSpendUsd: Number.isFinite(vendor.annualizedSpendUsd) ? vendor.annualizedSpendUsd : null,
  };
}

export function buildVendorMatterRecord(doc, { vendor = null, vendorSource = null, businessUnit = null } = {}) {
  const source = vendorSource === "recorded" || vendorSource === "inferred" ? vendorSource : null;
  return {
    vendorSource: source,
    vendorConfirmed: source === "recorded",
    vendor: vendorFacts(vendor),
    businessUnit: businessUnit ? { id: businessUnit.id, name: businessUnit.name, code: businessUnit.code } : null,
    contract: {
      term: extractTerm(doc),
      value: extractValue(doc),
      autoRenewal: extractRenewal(doc),
      governingLaw: extractGoverningLaw(doc),
      liabilityCap: extractLiabilityCap(doc),
    },
  };
}
