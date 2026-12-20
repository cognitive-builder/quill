// Multi-document Tabular Review Matrix engine (Layer 5).
// Supports typed columns, verified per-cell citations, human audit states
// (approved, flagged, locked), durable batch re-runs, and formula-safe CSV export.

import { randomUUID } from "node:crypto";
import { detectParties } from "./brief.js";
import { extractDealMetrics } from "./risk.js";

export const MATRIX_COLUMN_TYPES = ["text", "date", "boolean", "single_tag", "multi_tag"];
export const MATRIX_CELL_STATUSES = ["extracted", "approved", "flagged", "locked"];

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
  const metrics = extractDealMetrics(doc);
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
    const citation = findMatchCitation(
      doc,
      /(?:effective(?:\s+as\s+of|\s+date)?[^.\n]{0,40}?)((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+20\d{2}|20\d{2}-\d{2}-\d{2})/i,
    );
    const iso = citation ? parseIsoDate(citation.quote) : parseIsoDate(fullText);
    return { value: iso || null, confidence: iso ? 0.95 : 0.3, citation };
  }

  if (columnId === "contract_value") {
    const citation = findMatchCitation(
      doc,
      /(?:\$|USD\s*)\d+(?:,\d{3})*(?:\.\d+)?(?:\s*(?:million|thousand|M|K)\b)?/i,
    );
    const value = metrics.contractValueUsd
      ? `$${metrics.contractValueUsd.toLocaleString("en-US")}`
      : null;
    return { value, confidence: value ? 0.9 : 0.35, citation };
  }

  if (columnId === "auto_renewal") {
    // Check explicit negation FIRST so "shall not automatically renew" never extracts as true
    const noCitation = findMatchCitation(
      doc,
      /\b(?:shall\s+not\s+automatically\s+renew|does\s+not\s+automatically\s+renew|no\s+auto[- ]?renewal|expires?\s+automatically)\b[^.\n]{0,60}/i,
    );
    if (noCitation) return { value: false, confidence: 0.94, citation: noCitation };
    const yesCitation = findMatchCitation(
      doc,
      /\b(?:automatically\s+renew(?:s|ed)?|auto[- ]?renew(?:al|s)?|renew\s+for\s+successive)\b[^.\n]{0,80}/i,
    );
    if (yesCitation) return { value: true, confidence: 0.95, citation: yesCitation };
    return { value: false, confidence: 0.6, citation: null };
  }

  if (columnId === "renewal_notice_days") {
    const citation = findMatchCitation(
      doc,
      /\b(\d{1,3})\s*(?:\(\d+\)\s*)?days?['’]?\s*(?:prior\s+)?(?:written\s+)?notice[^.\n]{0,70}(?:renew|terminat|non-renewal|opt[- ]?out)/i,
    ) ||
      findMatchCitation(
        doc,
        /(?:non-renewal|renew|terminat)[^.\n]{0,70}\b(\d{1,3})\s*(?:\(\d+\)\s*)?days?\b/i,
      );
    const days = citation?.quote.match(/\b(\d{1,3})\b/)?.[1] || null;
    return { value: days ? `${days} days` : null, confidence: days ? 0.9 : 0.3, citation };
  }

  if (columnId === "liability_cap") {
    const citation = findMatchCitation(
      doc,
      /(?:aggregate|total|maximum|unlimited)?\s*liability[^.\n]{0,140}(?:exceed|limited\s+to|capped\s+at|unlimited|fees\s+paid)[^.\n]{0,80}/i,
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
    let firstCitation = null;
    const checks = [
      ["uncapped_liability", /\bunlimited\s+liability\b|\bno\s+limit(?:ation)?\s+of\s+liability\b/i],
      ["auto_renewal", /\bautomatically\s+renew(?:s|ed)?\b|\bauto[- ]?renew/i],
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

export function extractMatrixCell(doc, column) {
  const now = new Date().toISOString();
  const result = column.builtin ? extractBuiltin(doc, column.id) : extractCustomColumn(doc, column);
  const extracted = result || extractCustomColumn(doc, column);
  return {
    value: extracted.value ?? (column.type === "multi_tag" ? [] : null),
    confidence: extracted.confidence ?? 0.5,
    citation: verifyCitation(doc, extracted.citation),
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

export function createMatrix({ id, name, columns, docs = [], existing = null } = {}) {
  const now = new Date().toISOString();
  const cols = (columns?.length ? columns : DEFAULT_MATRIX_COLUMNS).map(normalizeColumn);
  const prevRowsByDoc = new Map((existing?.rows || []).map((r) => [r.docId, r]));

  const rows = docs.map((doc) => {
    const prevRow = prevRowsByDoc.get(doc.id);
    const cells = {};
    for (const col of cols) {
      const prevCell = prevRow?.cells?.[col.id];
      if (prevCell && (prevCell.status === "locked" || prevCell.status === "approved")) {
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
      if (!force && prevCell && (prevCell.status === "locked" || prevCell.status === "approved")) {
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

export function exportMatrixCsv(matrix) {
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
  return lines.join("\r\n");
}
