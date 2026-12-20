// SHA-256 Hash-Chained Tamper-Evident Provenance Ledger (Layer 6).
// Captures every AI assist, playbook run, lifecycle transition, approval decision,
// and MCP tool invocation with verifiable cryptographic continuity.

import { createHash, randomUUID } from "node:crypto";

export const GENESIS_HASH = "0".repeat(64);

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
    metadata: metadata && typeof metadata === "object" ? metadata : {},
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
  const entries = (ledger?.entries || []).filter((e) => !docId || e.docId === docId);
  const lines = [
    `# Quill Provenance Audit Ledger${docId ? ` — ${docId}` : ""}`,
    "",
    `- Chain integrity: **${verification.valid ? "VERIFIED" : "TAMPERED"}** (${verification.checkedCount}/${verification.totalCount} entries checked)`,
    `- Head SHA-256: \`${verification.headHash || "n/a"}\``,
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
