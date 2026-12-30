// SHA-256 Hash-Chained Tamper-Evident Provenance Ledger (Layer 6).
// Captures every AI assist, playbook run, lifecycle transition, approval decision,
// and MCP tool invocation with verifiable cryptographic continuity.
// Wave 1 item 12: per-matter governed AI actions, verified spans, human
// acceptance/override, and JSON/PDF audit export. Extra fields live in hashed
// metadata so existing chain verification stays intact.

import { createHash, randomUUID } from "node:crypto";
import { privilegeBanner, privilegeMeta } from "./privilege.js";

export const GENESIS_HASH = "0".repeat(64);

const SECRET_KEY = /(?:key|secret|token|password|authorization|cookie|passphrase)/i;
const GOVERNED_EVENT =
  /^(?:first_pass\.|human\.|brief\.|rewrite\.|redlines\.|cover_email\.|playbook\.|copilot\.|specialist\.|word\.chat|approvals\.(?:decide|email_decide))/;

export function canonicalJson(value) {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
}

export function sha256Hex(text) {
  return createHash("sha256").update(String(text || ""), "utf8").digest("hex");
}

function hashPayload(entry) {
  return canonicalJson({
    seq: entry.seq,
    id: entry.id,
    timestamp: entry.timestamp,
    docId: entry.docId,
    eventType: entry.eventType,
    actor: entry.actor,
    model: entry.model,
    promptVersion: entry.promptVersion,
    inputHash: entry.inputHash,
    outputSummary: entry.outputSummary,
    citationCount: entry.citationCount,
    metadata: entry.metadata,
    prevHash: entry.prevHash,
  });
}

export function computeEntryHash(entry) {
  return sha256Hex(`${entry.prevHash}|${hashPayload(entry)}`);
}

export function createProvenanceLedger(initial = null) {
  if (initial && Array.isArray(initial.entries)) {
    return {
      version: 1,
      entries: [...initial.entries],
      updatedAt: initial.updatedAt || new Date().toISOString(),
    };
  }
  return {
    version: 1,
    entries: [],
    updatedAt: new Date().toISOString(),
  };
}

function clip(value, max) {
  return String(value ?? "").slice(0, max);
}

export function sanitizeProvenanceMetadata(metadata) {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) return {};
  const out = {};
  for (const [key, value] of Object.entries(metadata)) {
    if (SECRET_KEY.test(key)) continue;
    if (value && typeof value === "object" && !Array.isArray(value)) {
      out[key] = sanitizeProvenanceMetadata(value);
      continue;
    }
    if (Array.isArray(value)) {
      out[key] = value.map((item) =>
        item && typeof item === "object" && !Array.isArray(item) ? sanitizeProvenanceMetadata(item) : item,
      );
      continue;
    }
    out[key] = value;
  }
  return out;
}

export function verifiedSpansFromDoc(doc, { limit = 40 } = {}) {
  const spans = [];
  const seen = new Set();
  const push = (clauseId, evidence, source) => {
    if (!clauseId || !evidence?.quote) return;
    const start = Number.isInteger(evidence.start) ? evidence.start : 0;
    const end = Number.isInteger(evidence.end) ? evidence.end : start + String(evidence.quote).length;
    const quote = clip(evidence.quote, 400);
    const key = `${clauseId}:${start}:${end}:${quote}`;
    if (seen.has(key)) return;
    seen.add(key);
    spans.push({
      clauseId,
      start,
      end,
      quote,
      verified: true,
      source: source || "playbook",
    });
  };
  for (const rule of doc?.rules || []) push(rule.clauseId, rule.evidence, rule.source || "playbook");
  for (const change of doc?.changes || []) {
    if (!["proposed", "tracked", "accepted", "dismissed", "rejected"].includes(change.status)) continue;
    push(change.clauseId, change.evidence || change.span, change.source || change.origin || "review");
  }
  return spans.slice(0, limit);
}

export function playbookProvenance(doc) {
  const settings = doc?.settings || {};
  const playbook = settings.playbook || {};
  return {
    playbookId: settings.playbookId || playbook.id || null,
    playbookVersion: settings.playbookVersion || playbook.version || 1,
    playbookName: playbook.name || null,
  };
}

function openChangeCount(doc) {
  return (doc?.changes || []).filter((change) => ["proposed", "tracked"].includes(change.status)).length;
}

export function firstPassProvenanceEntry(doc, { actor, model, promptVersion, aiEnabled }) {
  const spans = verifiedSpansFromDoc(doc);
  const book = playbookProvenance(doc);
  return {
    docId: doc.id,
    eventType: "first_pass.run",
    actor,
    model: model || "deterministic",
    promptVersion: promptVersion || null,
    input: { revision: doc.revision, playbookId: book.playbookId, playbookVersion: book.playbookVersion },
    outputSummary: `First-pass review completed at v${doc.revision} (${openChangeCount(doc)} open items).`,
    citations: spans,
    metadata: {
      governed: true,
      ...book,
      verifiedSpans: spans,
      aiEnabled: Boolean(aiEnabled),
    },
  };
}

export function humanDecisionProvenanceEntry(doc, { actor, status, ids = [] }) {
  const selected = (doc?.changes || []).filter((change) => ids.includes(change.id));
  const spans = verifiedSpansFromDoc({ rules: [], changes: selected });
  const book = playbookProvenance(doc);
  const override = status === "dismissed" || status === "rejected";
  return {
    docId: doc.id,
    eventType: override ? "human.override" : "human.accept",
    actor,
    model: "human",
    outputSummary: `${override ? "Overrode" : "Accepted"} ${ids.length} change${ids.length === 1 ? "" : "s"} (${status}).`,
    citations: spans,
    metadata: {
      governed: true,
      ...book,
      verifiedSpans: spans,
      humanDecision: status,
      changeIds: ids.slice(0, 40),
    },
  };
}

export function isGovernedAction(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (entry.metadata?.governed === true) return true;
  return GOVERNED_EVENT.test(String(entry.eventType || ""));
}

export function matterEntries(ledger, docId) {
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  if (!docId) return entries;
  return entries.filter((entry) => entry.docId === docId);
}

export function governedActionCount(ledger, docId = null) {
  return matterEntries(ledger, docId).filter(isGovernedAction).length;
}

export function provenanceLabel(count) {
  const n = Number(count) || 0;
  return `Provenance · ${n} governed action${n === 1 ? "" : "s"}`;
}

export function publicProvenanceEntry(entry) {
  const metadata = entry?.metadata && typeof entry.metadata === "object" ? entry.metadata : {};
  return {
    seq: entry.seq,
    id: entry.id,
    timestamp: entry.timestamp,
    docId: entry.docId || null,
    eventType: entry.eventType,
    actor: entry.actor,
    model: entry.model,
    promptVersion: entry.promptVersion || null,
    outputSummary: entry.outputSummary || "",
    citationCount: entry.citationCount || 0,
    hash: entry.hash,
    prevHash: entry.prevHash,
    governed: isGovernedAction(entry),
    playbookId: metadata.playbookId || null,
    playbookVersion: metadata.playbookVersion ?? null,
    playbookName: metadata.playbookName || null,
    verifiedSpans: Array.isArray(metadata.verifiedSpans) ? metadata.verifiedSpans : [],
    humanDecision: metadata.humanDecision || null,
    emailLinkAt: metadata.emailLinkAt || null,
    aiEnabled: metadata.aiEnabled === true,
  };
}

export function matterProvenanceView(ledger, docId) {
  const verification = verifyProvenanceChain(ledger);
  const entries = matterEntries(ledger, docId).map(publicProvenanceEntry);
  const governed = entries.filter((entry) => entry.governed);
  const latestPass = [...governed].reverse().find((entry) => String(entry.eventType).startsWith("first_pass."));
  return {
    docId: docId || null,
    label: provenanceLabel(governed.length),
    governedActionCount: governed.length,
    verification: {
      valid: verification.valid,
      checkedCount: verification.checkedCount,
      totalCount: verification.totalCount,
      headHash: verification.headHash || null,
      brokenAtSeq: verification.brokenAtSeq,
      reason: verification.reason,
    },
    playbookId: latestPass?.playbookId || null,
    playbookVersion: latestPass?.playbookVersion ?? null,
    playbookName: latestPass?.playbookName || null,
    model: latestPass?.model || (governed.at(-1)?.model ?? null),
    promptVersion: latestPass?.promptVersion || null,
    aiEnabled: latestPass?.aiEnabled === true,
    entries,
  };
}

export function appendProvenanceEntry(
  ledger,
  {
    docId = null,
    eventType,
    actor = "System",
    model = "deterministic",
    promptVersion = null,
    input = "",
    outputSummary = "",
    citations = [],
    metadata = {},
    timestamp = new Date().toISOString(),
  },
) {
  if (!eventType || typeof eventType !== "string") {
    throw Object.assign(new Error("eventType is required for provenance entry."), { status: 400 });
  }
  const base = createProvenanceLedger(ledger);
  const prev = base.entries.at(-1);
  const prevHash = prev ? prev.hash : GENESIS_HASH;
  const seq = (prev?.seq || 0) + 1;
  const entry = {
    seq,
    id: `prv-${randomUUID().slice(0, 8)}`,
    timestamp,
    docId: docId || null,
    eventType: String(eventType).slice(0, 80),
    actor: String(actor || "System").slice(0, 80),
    model: String(model || "deterministic").slice(0, 80),
    promptVersion: promptVersion ? String(promptVersion).slice(0, 60) : null,
    inputHash: sha256Hex(typeof input === "string" ? input : canonicalJson(input)),
    outputSummary: String(outputSummary || "").slice(0, 500),
    citationCount: Array.isArray(citations) ? citations.length : Number(citations) || 0,
    metadata: sanitizeProvenanceMetadata(metadata && typeof metadata === "object" ? metadata : {}),
    prevHash,
    hash: "",
  };
  entry.hash = computeEntryHash(entry);
  return {
    version: 1,
    entries: [...base.entries, entry],
    updatedAt: timestamp,
  };
}

export function verifyProvenanceChain(ledger) {
  const entries = Array.isArray(ledger?.entries) ? ledger.entries : [];
  let expectedPrev = GENESIS_HASH;

  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i];
    if (entry.seq !== i + 1) {
      return {
        valid: false,
        checkedCount: i,
        totalCount: entries.length,
        brokenAtSeq: entry.seq ?? i + 1,
        reason: `Sequence gap or reorder at index ${i}: expected seq ${i + 1}, got ${entry.seq}.`,
      };
    }
    if (entry.prevHash !== expectedPrev) {
      return {
        valid: false,
        checkedCount: i,
        totalCount: entries.length,
        brokenAtSeq: entry.seq,
        reason: `Broken prevHash link at seq ${entry.seq}.`,
      };
    }
    const recomputed = computeEntryHash(entry);
    if (recomputed !== entry.hash) {
      return {
        valid: false,
        checkedCount: i,
        totalCount: entries.length,
        brokenAtSeq: entry.seq,
        reason: `Hash mismatch at seq ${entry.seq}: payload was altered after sealing.`,
      };
    }
    expectedPrev = entry.hash;
  }

  return {
    valid: true,
    checkedCount: entries.length,
    totalCount: entries.length,
    headHash: expectedPrev,
    brokenAtSeq: null,
    reason: null,
  };
}

export function exportProvenanceMarkdown(ledger, { docId = null } = {}) {
  const verification = verifyProvenanceChain(ledger);
  const entries = matterEntries(ledger, docId);
  const lines = [
    privilegeBanner(),
    "",
    `# Quill Provenance Audit Ledger${docId ? ` — ${docId}` : ""}`,
    "",
    `- Chain integrity: **${verification.valid ? "VERIFIED" : "TAMPERED"}** (${verification.checkedCount}/${verification.totalCount} entries checked)`,
    `- Head SHA-256: \`${verification.headHash || "n/a"}\``,
    `- ${provenanceLabel(governedActionCount(ledger, docId))}`,
    "",
    "| Seq | Timestamp (UTC) | Matter | Event | Actor | Model | Citations | Hash (prefix) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const e of entries) {
    lines.push(
      `| ${e.seq} | ${e.timestamp} | ${e.docId || "workspace"} | ${e.eventType} | ${e.actor} | ${e.model} | ${e.citationCount} | \`${e.hash.slice(0, 12)}\` |`,
    );
  }
  return lines.join("\n");
}

export function exportProvenanceJson(ledger, { docId = null, exportedAt = new Date().toISOString() } = {}) {
  const view = matterProvenanceView(ledger, docId);
  return {
    format: "quill-provenance-audit",
    version: 1,
    privilege: privilegeMeta(),
    exportedAt,
    purpose: "SOC 2, SOX, and legal discovery audit trail",
    docId: docId || null,
    label: view.label,
    governedActionCount: view.governedActionCount,
    playbookId: view.playbookId,
    playbookVersion: view.playbookVersion,
    model: view.model,
    promptVersion: view.promptVersion,
    verification: view.verification,
    entries: view.entries,
  };
}

function pdfEscape(text) {
  return String(text || "")
    .replace(/[^\x09\x0a\x0d\x20-\x7e]/g, "?")
    .replace(/\\/g, "\\\\")
    .replace(/\(/g, "\\(")
    .replace(/\)/g, "\\)");
}

function wrapPdfLine(text, width = 92) {
  const source = String(text || "");
  if (source.length <= width) return [source];
  const lines = [];
  let rest = source;
  while (rest.length > width) {
    let cut = rest.lastIndexOf(" ", width);
    if (cut < 24) cut = width;
    lines.push(rest.slice(0, cut));
    rest = rest.slice(cut).trimStart();
  }
  if (rest) lines.push(rest);
  return lines;
}

export function exportProvenancePdf(ledger, { docId = null, exportedAt = new Date().toISOString() } = {}) {
  const bundle = exportProvenanceJson(ledger, { docId, exportedAt });
  const lines = [
    privilegeBanner(),
    "Quill governed AI provenance audit",
    bundle.label,
    `Matter: ${bundle.docId || "workspace"}`,
    `Exported: ${bundle.exportedAt}`,
    `Chain: ${bundle.verification.valid ? "VERIFIED" : "TAMPERED"} (${bundle.verification.checkedCount}/${bundle.verification.totalCount})`,
    `Head SHA-256: ${bundle.verification.headHash || "n/a"}`,
    `Playbook: ${bundle.playbookId || "n/a"} v${bundle.playbookVersion ?? "n/a"}`,
    `Model: ${bundle.model || "n/a"}${bundle.promptVersion ? ` | ${bundle.promptVersion}` : ""}`,
    "Counts come only from recorded workspace actions.",
    "",
  ];
  if (!bundle.entries.length) {
    lines.push("No provenance entries sealed for this matter yet.");
  }
  for (const entry of bundle.entries) {
    lines.push(`#${entry.seq} ${entry.timestamp} | ${entry.eventType}`);
    lines.push(`Actor ${entry.actor} | Model ${entry.model}${entry.promptVersion ? ` | ${entry.promptVersion}` : ""}`);
    if (entry.playbookVersion != null) {
      lines.push(`Playbook ${entry.playbookName || entry.playbookId || "workspace"} v${entry.playbookVersion}`);
    }
    if (entry.humanDecision) lines.push(`Human decision: ${entry.humanDecision}`);
    if (entry.emailLinkAt) lines.push(`Approver email-link timestamp: ${entry.emailLinkAt}`);
    if (entry.outputSummary) lines.push(entry.outputSummary);
    for (const span of entry.verifiedSpans.slice(0, 8)) {
      lines.push(`Verified span ${span.clauseId} [${span.start}-${span.end}]: ${span.quote}`);
    }
    lines.push(`Hash ${entry.hash}`);
    lines.push("");
  }

  const wrapped = lines.flatMap((line) => wrapPdfLine(line));
  const pages = [];
  const pageSize = 48;
  for (let i = 0; i < wrapped.length; i += pageSize) pages.push(wrapped.slice(i, i + pageSize));
  if (!pages.length) pages.push(["Quill governed AI provenance audit"]);

  const objects = [];
  const add = (body) => {
    objects.push(body);
    return objects.length;
  };
  const fontId = add("<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>");
  const pageIds = [];
  for (const pageLines of pages) {
    const content = [
      "BT",
      "/F1 9 Tf",
      "50 760 Td",
      "12 TL",
      ...pageLines.map((line, index) => `${index ? "T* " : ""}(${pdfEscape(line)}) Tj`),
      "ET",
    ].join("\n");
    const contentId = add(`<< /Length ${Buffer.byteLength(content, "utf8")} >>\nstream\n${content}\nendstream`);
    pageIds.push({ contentId });
  }
  const pagesId = objects.length + pageIds.length + 1;
  for (const page of pageIds) {
    page.id = add(
      `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 612 792] /Contents ${page.contentId} 0 R /Resources << /Font << /F1 ${fontId} 0 R >> >> >>`,
    );
  }
  add(`<< /Type /Pages /Kids [${pageIds.map((page) => `${page.id} 0 R`).join(" ")}] /Count ${pageIds.length} >>`);
  const catalogId = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`);

  let offset = 0;
  const chunks = ["%PDF-1.4\n"];
  offset = Buffer.byteLength(chunks[0], "utf8");
  const xref = [0];
  objects.forEach((body, index) => {
    xref.push(offset);
    const obj = `${index + 1} 0 obj\n${body}\nendobj\n`;
    chunks.push(obj);
    offset += Buffer.byteLength(obj, "utf8");
  });
  const xrefStart = offset;
  let xrefTable = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xrefTable += `${String(xref[i]).padStart(10, "0")} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
  chunks.push(xrefTable, trailer);
  return Buffer.from(chunks.join(""), "utf8");
}
