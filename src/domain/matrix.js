// Multi-document Tabular Review Matrix engine (Layer 5).
// Supports typed columns, verified per-cell citations, human audit states
// (approved, flagged, locked), durable batch re-runs, and formula-safe CSV/XLSX export.

import { randomUUID } from "node:crypto";
import JSZip from "jszip";
import { detectParties } from "./brief.js";
import { csvWithPrivilege, PRIVILEGE_HEADER } from "./privilege.js";
import { extractDealMetrics } from "./risk.js";
import { contractDates, renewalTerms, termStatements } from "./terms.js";

export const MATRIX_COLUMN_TYPES = ["text", "date", "boolean", "single_tag", "multi_tag"];
export const MATRIX_CELL_STATUSES = ["extracted", "approved", "flagged", "locked"];
export const MATRIX_VISIBILITY = ["workspace", "private", "shared"];
export const COLUMN_TYPE_LABELS = {
  text: "Text",
  date: "Date",
  boolean: "Boolean",
  single_tag: "Single-Tag",
  multi_tag: "Multi-Tag",
};

export const DEFAULT_MATRIX_COLUMNS = [
  { id: "counterparty", label: "Counterparty", type: "text", builtin: true },
  { id: "effective_date", label: "Effective Date", type: "date", builtin: true },
  { id: "contract_value", label: "Contract Value", type: "text", builtin: true },
  { id: "auto_renewal", label: "Auto-Renewal", type: "boolean", builtin: true },
  { id: "renewal_notice_days", label: "Notice Window (Days)", type: "text", builtin: true },
  { id: "liability_cap", label: "Liability Cap", type: "text", builtin: true },
  {
    id: "governing_law",
    label: "Governing Law",
    type: "single_tag",
    options: ["Delaware", "New York", "California", "England & Wales", "Texas", "Other"],
    builtin: true,
  },
  {
    id: "risk_tags",
    label: "Risk Flags",
    type: "multi_tag",
    options: [
      "uncapped_liability",
      "auto_renewal",
      "unilateral_amendment",
      "broad_indemnity",
      "no_dpa",
      "ip_assignment",
    ],
    builtin: true,
  },
];

function verifyCitation(doc, citation) {
  if (!citation || !citation.clauseId) return null;
  const clause = (doc?.clauses || []).find((c) => c.id === citation.clauseId);
  if (!clause || typeof clause.text !== "string") return null;
  const start = Number(citation.start);
  const end = Number(citation.end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > clause.text.length) {
    return null;
  }
  const actual = clause.text.slice(start, end);
  if (citation.quote && actual !== citation.quote) return null;
  return { clauseId: clause.id, start, end, quote: actual };
}

function findMatchCitation(doc, regex) {
  for (const clause of doc?.clauses || []) {
    if (!clause?.text) continue;
    const match = clause.text.match(regex);
    if (match && typeof match.index === "number") {
      const start = match.index;
      const end = Math.min(clause.text.length, start + match[0].length);
      return verifyCitation(doc, {
        clauseId: clause.id,
        start,
        end,
        quote: clause.text.slice(start, end),
      });
    }
  }
  return null;
}

const MONTHS = {
  january: "01",
  february: "02",
  march: "03",
  april: "04",
  may: "05",
  june: "06",
  july: "07",
  august: "08",
  september: "09",
  october: "10",
  november: "11",
  december: "12",
};

function parseIsoDate(raw) {
  if (!raw) return null;
  const iso = raw.match(/\b(20\d{2})-(\d{2})-(\d{2})\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;
  const named = raw.match(
    /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(20\d{2})\b/i,
  );
  if (named) {
    const mm = MONTHS[named[1].toLowerCase()];
    const dd = String(Number(named[2])).padStart(2, "0");
    return `${named[3]}-${mm}-${dd}`;
  }
  return null;
}

function extractBuiltin(doc, columnId) {
  const metrics = ["contract_value", "liability_cap", "risk_tags"].includes(columnId) && extractDealMetrics(doc);
  const fullText = (doc?.clauses || []).map((c) => c.text || "").join("\n");

  if (columnId === "counterparty") {
    const parties = detectParties(doc);
    const val =
      doc?.settings?.counterparty ||
      parties.providerName ||
      parties.clientName ||
      doc?.matter ||
      "Unknown";
    const escaped = String(val).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const citation =
      (val !== "Unknown" && findMatchCitation(doc, new RegExp(escaped, "i"))) ||
      findMatchCitation(doc, /\bbetween\b[^.\n]{1,120}/i);
    return { value: val, confidence: citation ? 0.92 : 0.65, citation };
  }

  if (columnId === "effective_date") {
    const { effectiveDate, effectiveCitation: citation } = contractDates(termStatements(doc), doc.dealVariables);
    const value = effectiveDate?.toISOString().slice(0, 10) ?? null;
    return { value, confidence: value && citation ? 0.95 : 0.3, citation };
  }

  if (columnId === "contract_value") {
    const { contractValueUsd, contractValueSource, contractValueCitation } = metrics;
    return {
      value: contractValueUsd == null ? null : `$${contractValueUsd.toLocaleString("en-US")}`,
      contractValueSource,
      confidence: contractValueSource === "metadata" ? 0.9 : contractValueSource === "inferred" ? 0.75 : 0.35,
      citation: contractValueCitation,
    };
  }

  if (columnId === "auto_renewal") {
    const { autoRenew: value, citation } = renewalTerms(termStatements(doc));
    return { value, confidence: value == null ? 0.3 : 0.95, citation };
  }

  if (columnId === "renewal_notice_days") {
    const { noticeDays: days, noticeCitation: citation } = renewalTerms(termStatements(doc));
    return { value: days ? `${days} days` : null, confidence: days ? 0.9 : 0.3, citation };
  }

  if (columnId === "liability_cap") {
    const citation = metrics.uncappedCitations[0] || findMatchCitation(
      doc,
      /(?:aggregate|total|maximum)?\s*liability[^.\n]{0,140}(?:exceed|limited\s+to|capped\s+at|fees\s+paid)[^.\n]{0,80}/i,
    );
    let value = null;
    if (metrics.uncapped) value = "Uncapped / Unlimited";
    else if (metrics.liabilityCapMonths) value = `${metrics.liabilityCapMonths} months fees`;
    else if (citation) value = citation.quote.slice(0, 90);
    return { value, confidence: citation ? 0.9 : 0.4, citation };
  }

  if (columnId === "governing_law") {
    const jurisdictions = [
      ["Delaware", /\bState\s+of\s+Delaware\b|\bDelaware\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?Delaware\b/i],
      ["New York", /\bState\s+of\s+New\s+York\b|\bNew\s+York\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?New\s+York\b/i],
      ["California", /\bState\s+of\s+California\b|\bCalifornia\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?California\b/i],
      ["England & Wales", /\bEngland\s+and\s+Wales\b|\bEnglish\s+law\b/i],
      ["Texas", /\bState\s+of\s+Texas\b|\bTexas\s+law\b|\blaws\s+of\s+(?:the\s+State\s+of\s+)?Texas\b/i],
    ];
    for (const [label, re] of jurisdictions) {
      const citation = findMatchCitation(doc, re);
      if (citation) return { value: label, confidence: 0.95, citation };
    }
    const generic = findMatchCitation(doc, /governed\s+by\s+the\s+laws\s+of\s+[^.\n]{3,60}/i);
    return { value: generic ? "Other" : null, confidence: generic ? 0.7 : 0.25, citation: generic };
  }

  if (columnId === "risk_tags") {
    const tags = [];
    const renewal = renewalTerms(termStatements(doc));
    let firstCitation = renewal.autoRenew ? renewal.citation : null;
    if (renewal.autoRenew) tags.push("auto_renewal");
    if (metrics.uncapped) {
      tags.push("uncapped_liability");
      firstCitation ||= metrics.uncappedCitations[0];
    }
    const checks = [
      ["unilateral_amendment", /\b(?:modify|amend|change)\s+this\s+agreement\s+at\s+any\s+time\b|\bsole\s+discretion\b[^.\n]{0,40}\b(?:amend|modify|terms)\b/i],
      ["broad_indemnity", /\bindemnify[^.\n]{0,80}\b(?:any\s+and\s+all|arising\s+out\s+of\s+or\s+relating\s+to)\b/i],
      ["ip_assignment", /\bhereby\s+assigns?\s+all\s+right,\s*title\b|\bwork\s+made\s+for\s+hire\b/i],
    ];
    for (const [tag, re] of checks) {
      const cit = findMatchCitation(doc, re);
      if (cit) {
        tags.push(tag);
        if (!firstCitation) firstCitation = cit;
      }
    }
    if (/\bpersonal\s+data\b|\bPII\b|\bGDPR\b/i.test(fullText) && !/\bdata\s+processing\s+(?:agreement|addendum)\b|\bDPA\b/i.test(fullText)) {
      tags.push("no_dpa");
      if (!firstCitation) firstCitation = findMatchCitation(doc, /\b(?:personal\s+data|PII|GDPR)\b/i);
    }
    return { value: tags, confidence: tags.length ? 0.88 : 0.75, citation: firstCitation };
  }

  return null;
}

function extractCustomColumn(doc, column) {
  const keywords = String(column.pattern || column.prompt || column.label || "")
    .toLowerCase()
    .match(/[a-z0-9]{3,}/g) || [];
  if (!keywords.length) return { value: null, confidence: 0.2, citation: null };

  let bestClause = null;
  let bestScore = 0;
  for (const clause of doc?.clauses || []) {
    if (!clause?.text || clause.kind === "title") continue;
    const lower = clause.text.toLowerCase();
    const score = keywords.filter((kw) => lower.includes(kw)).length;
    if (score > bestScore) {
      bestScore = score;
      bestClause = clause;
    }
  }
  if (!bestClause) {
    return {
      value: column.type === "boolean" ? false : column.type === "multi_tag" ? [] : null,
      confidence: 0.3,
      citation: null,
    };
  }
  const quote = bestClause.text.slice(0, Math.min(bestClause.text.length, 160));
  const citation = verifyCitation(doc, {
    clauseId: bestClause.id,
    start: 0,
    end: quote.length,
    quote,
  });

  if (column.type === "boolean") {
    return { value: bestScore >= Math.min(2, keywords.length), confidence: 0.78, citation };
  }
  if (column.type === "date") {
    return { value: parseIsoDate(bestClause.text), confidence: 0.75, citation };
  }
  if (column.type === "single_tag" && Array.isArray(column.options)) {
    const matched = column.options.find((opt) => bestClause.text.toLowerCase().includes(opt.toLowerCase())) || null;
    return { value: matched, confidence: matched ? 0.82 : 0.35, citation };
  }
  if (column.type === "multi_tag" && Array.isArray(column.options)) {
    const matched = column.options.filter((opt) => bestClause.text.toLowerCase().includes(opt.toLowerCase()));
    return { value: matched, confidence: matched.length ? 0.82 : 0.35, citation };
  }
  return { value: quote, confidence: 0.74, citation };
}

function quoteText(citation) {
  return citation?.quote ? `“${citation.quote}”` : "";
}

function displayValue(value) {
  if (Array.isArray(value)) return value.length ? value.join(", ") : "none";
  if (value == null || value === "") return "not stated";
  if (typeof value === "boolean") return value ? "true" : "false";
  return String(value);
}

function relatedCitations(doc, columnId, primary) {
  const extra = [];
  if (columnId === "liability_cap" || columnId === "risk_tags") {
    const value = extractBuiltin(doc, "contract_value");
    if (value?.citation) extra.push(value.citation);
  }
  if (columnId === "renewal_notice_days" || columnId === "risk_tags") {
    const renewal = extractBuiltin(doc, "auto_renewal");
    if (renewal?.citation) extra.push(renewal.citation);
  }
  const seen = new Set(primary ? [`${primary.clauseId}:${primary.start}:${primary.end}`] : []);
  return extra
    .map((citation) => verifyCitation(doc, citation))
    .filter((citation) => {
      if (!citation) return false;
      const key = `${citation.clauseId}:${citation.start}:${citation.end}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
}

export function explainMatrixCell(doc, column, extracted) {
  const citation = verifyCitation(doc, extracted?.citation);
  const related = relatedCitations(doc, column.id, citation);
  const value = extracted?.value ?? (column.type === "multi_tag" ? [] : null);
  const cited = quoteText(citation);
  const relatedQuotes = related.map((item) => quoteText(item)).filter(Boolean);
  const missing = value == null || value === "" || (Array.isArray(value) && !value.length && column.id !== "risk_tags");

  if (column.id === "counterparty") {
    return cited
      ? `Counterparty is ${displayValue(value)} from the cited party wording ${cited}.`
      : `Counterparty is ${displayValue(value)} from matter metadata because no matching party span was verified.`;
  }
  if (column.id === "effective_date") {
    return cited
      ? `Effective date ${displayValue(value)} is taken from the cited commencement wording ${cited}.`
      : "No effective-date wording was verified in the reviewed clauses.";
  }
  if (column.id === "contract_value") {
    if (extracted?.contractValueSource === "metadata") {
      return `Contract value ${displayValue(value)} is the recorded deal figure on this matter. Quill does not invent a market amount.`;
    }
    return cited
      ? `Contract value ${displayValue(value)} is taken from the cited fee wording ${cited}.`
      : "No contract-value figure was stated in the reviewed clauses or matter metadata.";
  }
  if (column.id === "auto_renewal") {
    if (value == null) return "The reviewed clauses do not state whether the agreement renews automatically.";
    return cited
      ? `Auto-renewal is ${displayValue(value)} because the cited renewal wording ${cited}.`
      : `Auto-renewal is ${displayValue(value)} from the renewal terms on this contract.`;
  }
  if (column.id === "renewal_notice_days") {
    const renewal = relatedQuotes[0] ? ` Related renewal wording: ${relatedQuotes[0]}.` : "";
    return cited
      ? `Notice window ${displayValue(value)} is taken from the cited non-renewal wording ${cited}.${renewal}`
      : `No notice-window wording was verified.${renewal}`;
  }
  if (column.id === "liability_cap") {
    const fee = relatedQuotes[0] ? ` Related fee wording: ${relatedQuotes[0]}.` : "";
    if (missing) return `No liability-cap wording was verified.${fee}`;
    return cited
      ? `Liability wording is ${displayValue(value)}, taken from ${cited}.${fee} These figures come only from this contract.`
      : `Liability wording is ${displayValue(value)}.${fee}`;
  }
  if (column.id === "governing_law") {
    return cited
      ? `Governing law is ${displayValue(value)} from the cited choice-of-law wording ${cited}.`
      : "No governing-law wording was verified in the reviewed clauses.";
  }
  if (column.id === "risk_tags") {
    const extras = relatedQuotes.length ? ` Related clauses: ${relatedQuotes.join(" ")}.` : "";
    if (!Array.isArray(value) || !value.length) {
      return `No listed risk flags matched the reviewed clauses.${extras}`;
    }
    return cited
      ? `Risk flags ${displayValue(value)} come from cited contract wording ${cited}.${extras}`
      : `Risk flags ${displayValue(value)} come from reviewed clauses on this contract.${extras}`;
  }

  const prompt = column.prompt || column.pattern || column.label;
  if (missing) {
    return cited
      ? `No ${COLUMN_TYPE_LABELS[column.type] || "text"} value was confirmed for “${column.label}”. Nearest cited wording: ${cited}.`
      : `No clause matched the ${column.label} column prompt “${prompt}”.`;
  }
  return cited
    ? `${column.label} is ${displayValue(value)} from cited wording ${cited} after matching the column prompt “${prompt}”.`
    : `${column.label} is ${displayValue(value)} from the reviewed clauses.`;
}

export function extractMatrixCell(doc, column) {
  const now = new Date().toISOString();
  const result = column.builtin ? extractBuiltin(doc, column.id) : extractCustomColumn(doc, column);
  const extracted = result || extractCustomColumn(doc, column);
  const citation = verifyCitation(doc, extracted.citation);
  const citations = [citation, ...relatedCitations(doc, column.id, citation)].filter(Boolean);
  return {
    value: extracted.value ?? (column.type === "multi_tag" ? [] : null),
    ...("contractValueSource" in extracted && { contractValueSource: extracted.contractValueSource }),
    confidence: extracted.confidence ?? 0.5,
    citation,
    citations,
    explanation: explainMatrixCell(doc, column, { ...extracted, citation }),
    status: "extracted",
    extractedAt: now,
    auditedBy: null,
    auditedAt: null,
    notes: "",
  };
}

export function normalizeColumn(col) {
  const type = MATRIX_COLUMN_TYPES.includes(col?.type) ? col.type : "text";
  const id = String(col?.id || col?.label || `col_${randomUUID().slice(0, 8)}`)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, "_")
    .replace(/^_|_$/g, "");
  return {
    id: id || `col_${randomUUID().slice(0, 6)}`,
    label: String(col?.label || id).trim().slice(0, 80),
    type,
    prompt: col?.prompt ? String(col.prompt).slice(0, 400) : "",
    pattern: col?.pattern ? String(col.pattern).slice(0, 200) : "",
    options: Array.isArray(col?.options) ? col.options.map((o) => String(o).slice(0, 60)) : undefined,
    builtin: Boolean(col?.builtin),
  };
}

export function normalizeShare({ visibility, sharedWith } = {}) {
  const vis = MATRIX_VISIBILITY.includes(visibility) ? visibility : "workspace";
  const names = Array.isArray(sharedWith)
    ? [...new Set(sharedWith.map((name) => String(name).trim()).filter(Boolean))].slice(0, 40)
    : [];
  return { visibility: vis, sharedWith: vis === "shared" ? names : [] };
}

export function matrixVisibleTo(matrix, actor) {
  if (!actor?.protectedMode) return true;
  if (actor.role === "owner") return true;
  const vis = matrix?.visibility || "workspace";
  if (vis === "workspace") return true;
  const username = actor.username;
  if (username && matrix?.createdBy === username) return true;
  if (vis === "private") return false;
  if (vis === "shared") return Boolean(username && (matrix.sharedWith || []).includes(username));
  return true;
}

function preservedCell(cell, force) {
  return !force && cell && (cell.status === "locked" || cell.status === "approved");
}

export function createMatrix({ id, name, columns, docs = [], existing = null, createdBy = null, visibility, sharedWith } = {}) {
  const now = new Date().toISOString();
  const cols = (columns?.length ? columns : DEFAULT_MATRIX_COLUMNS).map(normalizeColumn);
  const share = normalizeShare({
    visibility: visibility ?? existing?.visibility,
    sharedWith: sharedWith ?? existing?.sharedWith,
  });
  const prevRowsByDoc = new Map((existing?.rows || []).map((r) => [r.docId, r]));

  const rows = docs.map((doc) => {
    const prevRow = prevRowsByDoc.get(doc.id);
    const cells = {};
    for (const col of cols) {
      const prevCell = prevRow?.cells?.[col.id];
      if (preservedCell(prevCell, false)) {
        cells[col.id] = prevCell;
      } else {
        cells[col.id] = extractMatrixCell(doc, col);
      }
    }
    return {
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      matter: doc.matter || doc.title || doc.id,
      buId: doc.businessUnitId || doc.settings?.buId || null,
      vendorId: doc.vendorId || doc.settings?.vendorId || null,
      lifecycleState: doc.lifecycle?.state || "draft",
      cells,
    };
  });

  return {
    id: id || existing?.id || `mtx-${randomUUID().slice(0, 8)}`,
    name: String(name || existing?.name || "Portfolio Review Matrix").trim().slice(0, 120),
    columns: cols,
    rows,
    visibility: share.visibility,
    sharedWith: share.sharedWith,
    createdBy: existing?.createdBy || createdBy || null,
    createdAt: existing?.createdAt || now,
    updatedAt: now,
  };
}

export function auditMatrixCell(matrix, { docId, columnId, status, value, notes, actor = "Reviewer" }) {
  if (!MATRIX_CELL_STATUSES.includes(status)) {
    throw Object.assign(new Error(`Invalid cell status: ${status}`), { status: 400 });
  }
  const now = new Date().toISOString();
  let found = false;
  const rows = (matrix.rows || []).map((row) => {
    if (row.docId !== docId) return row;
    const prev = row.cells?.[columnId];
    if (!prev) return row;
    found = true;
    return {
      ...row,
      cells: {
        ...row.cells,
        [columnId]: {
          ...prev,
          ...(value !== undefined ? { value } : {}),
          ...(notes !== undefined ? { notes: String(notes).slice(0, 500) } : {}),
          status,
          auditedBy: actor,
          auditedAt: now,
        },
      },
    };
  });
  if (!found) {
    throw Object.assign(new Error(`Matrix cell not found: ${docId}/${columnId}`), { status: 404 });
  }
  return { ...matrix, rows, updatedAt: now };
}

export async function rerunMatrix(matrix, docs, { workflowRuntime = null, force = false } = {}) {
  const now = new Date().toISOString();
  const prevRowsByDoc = new Map((matrix.rows || []).map((r) => [r.docId, r]));
  let preservedCount = 0;
  let refreshedCount = 0;

  const processDoc = async (doc) => {
    const prevRow = prevRowsByDoc.get(doc.id);
    const cells = {};
    for (const col of matrix.columns || []) {
      const prevCell = prevRow?.cells?.[col.id];
      if (preservedCell(prevCell, force)) {
        cells[col.id] = prevCell;
        preservedCount += 1;
      } else {
        cells[col.id] = extractMatrixCell(doc, col);
        refreshedCount += 1;
      }
    }
    return {
      docId: doc.id,
      title: doc.title || doc.matter || doc.id,
      matter: doc.matter || doc.title || doc.id,
      buId: doc.businessUnitId || doc.settings?.buId || null,
      vendorId: doc.vendorId || doc.settings?.vendorId || null,
      lifecycleState: doc.lifecycle?.state || "draft",
      cells,
    };
  };

  let rows;
  let workflowId = null;
  if (workflowRuntime?.enqueueBatch) {
    workflowId = `matrix-${matrix.id}-${Date.now()}`;
    if (workflowRuntime.startWorkflow) {
      await workflowRuntime.startWorkflow("tabular_matrix_rerun", {
        workflowId,
        input: { matrixId: matrix.id, force, docCount: docs.length },
      });
    }
    rows = await workflowRuntime.enqueueBatch("matrix_extract", docs, processDoc, {
      concurrency: 4,
      workflowId,
    });
    if (workflowRuntime.completeWorkflow) {
      await workflowRuntime.completeWorkflow(workflowId, {
        docCount: docs.length,
        preservedCount,
        refreshedCount,
      });
    }
  } else {
    rows = [];
    for (const doc of docs) rows.push(await processDoc(doc));
  }

  return {
    matrix: { ...matrix, rows, updatedAt: now },
    summary: {
      docCount: docs.length,
      preservedCount,
      refreshedCount,
      workflowId,
    },
  };
}

function escapeCsvCell(raw) {
  let str = Array.isArray(raw) ? raw.join("; ") : raw == null ? "" : String(raw);
  // Neutralize spreadsheet formula injection (=, +, -, @, tab, CR)
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  if (/[",\r\n]/.test(str)) str = `"${str.replace(/"/g, '""')}"`;
  return str;
}

export function exportMatrixCsv(matrix, { privilegeHeader = true } = {}) {
  const headers = ["Document ID", "Matter", ...(matrix.columns || []).map((c) => c.label)];
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of matrix.rows || []) {
    const vals = [
      row.docId,
      row.matter || row.title,
      ...(matrix.columns || []).map((col) => row.cells?.[col.id]?.value),
    ];
    lines.push(vals.map(escapeCsvCell).join(","));
  }
  const csv = lines.join("\r\n");
  return privilegeHeader ? csvWithPrivilege(csv) : csv;
}

export function rerunMatrixCell(matrix, doc, { docId, columnId, force = false } = {}) {
  const column = (matrix.columns || []).find((col) => col.id === columnId);
  if (!column) throw Object.assign(new Error(`Matrix column not found: ${columnId}`), { status: 404 });
  if (!doc || doc.id !== docId) throw Object.assign(new Error(`Matrix document not found: ${docId}`), { status: 404 });
  const now = new Date().toISOString();
  let found = false;
  const rows = (matrix.rows || []).map((row) => {
    if (row.docId !== docId) return row;
    const prev = row.cells?.[columnId];
    if (!prev) return row;
    found = true;
    if (prev.status === "locked" && !force) {
      throw Object.assign(new Error("Locked cells stay unchanged until they are unlocked."), { status: 409 });
    }
    return {
      ...row,
      cells: { ...row.cells, [columnId]: extractMatrixCell(doc, column) },
    };
  });
  if (!found) throw Object.assign(new Error(`Matrix cell not found: ${docId}/${columnId}`), { status: 404 });
  return { ...matrix, rows, updatedAt: now };
}

export function addMatrixColumn(matrix, docs, column) {
  const next = normalizeColumn(column);
  if ((matrix.columns || []).some((col) => col.id === next.id)) {
    throw Object.assign(new Error(`Matrix column already exists: ${next.id}`), { status: 409 });
  }
  const docsById = new Map((docs || []).map((doc) => [doc.id, doc]));
  const now = new Date().toISOString();
  const rows = (matrix.rows || []).map((row) => {
    const doc = docsById.get(row.docId);
    return {
      ...row,
      cells: {
        ...row.cells,
        [next.id]: doc
          ? extractMatrixCell(doc, next)
          : {
              value: next.type === "multi_tag" ? [] : null,
              citation: null,
              citations: [],
              explanation: "The source contract is not available in this workspace view.",
              status: "extracted",
              extractedAt: now,
              auditedBy: null,
              auditedAt: null,
              notes: "",
            },
      },
    };
  });
  return { ...matrix, columns: [...(matrix.columns || []), next], rows, updatedAt: now };
}

export function shareMatrix(matrix, share, actor) {
  const next = normalizeShare(share);
  return {
    ...matrix,
    ...next,
    createdBy: matrix.createdBy || actor || null,
    updatedAt: new Date().toISOString(),
  };
}

function xmlEscape(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function columnLetter(index) {
  let n = index + 1;
  let label = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function xlsxCell(value, row, col) {
  let str = Array.isArray(value) ? value.join("; ") : value == null ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(str)) str = `'${str}`;
  return `<c r="${columnLetter(col)}${row}" t="inlineStr"><is><t>${xmlEscape(str)}</t></is></c>`;
}

export async function exportMatrixXlsx(matrix, { privilegeHeader = true } = {}) {
  const headers = ["Document ID", "Matter", ...(matrix.columns || []).map((c) => c.label)];
  const rows = [
    ...(privilegeHeader ? [[PRIVILEGE_HEADER]] : []),
    headers,
    ...(matrix.rows || []).map((row) => [
      row.docId,
      row.matter || row.title,
      ...(matrix.columns || []).map((col) => row.cells?.[col.id]?.value),
    ]),
  ];
  const sheetRows = rows
    .map((vals, rowIndex) => `<row r="${rowIndex + 1}">${vals.map((val, colIndex) => xlsxCell(val, rowIndex + 1, colIndex)).join("")}</row>`)
    .join("");
  const zip = new JSZip();
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>
  <Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>
</Types>`,
  );
  zip.folder("_rels").file(
    ".rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>
</Relationships>`,
  );
  zip.folder("xl").file(
    "workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
  <sheets><sheet name="Review matrix" sheetId="1" r:id="rId1"/></sheets>
</workbook>`,
  );
  zip.folder("xl").folder("_rels").file(
    "workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
</Relationships>`,
  );
  zip.folder("xl").folder("worksheets").file(
    "sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "uint8array" });
}
