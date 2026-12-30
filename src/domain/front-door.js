// Legal Front Door: deterministic intake triage, skip/create rules,
// Tasks Created vs Skipped audit, and a Kanban of active reviews.

import {
  CLOSED_STATES,
  currentlyWithLabel,
  normalizeLifecycle,
  STATE_LABELS,
} from "./lifecycle.js";

export const FRONT_DOOR_ACTIONS = ["create_review", "skip", "needs_human_review"];

export const DEFAULT_TRIAGE_RULES = [
  {
    id: "skip-automated-renewal-invoices",
    name: "Skip automated renewal invoices",
    description: "Skip automated renewal invoices. They stay in the audit and do not open a legal review.",
    action: "skip",
  },
  {
    id: "create-review-if-contract-attached",
    name: "Create review if contract attached",
    description: "Create a legal review when an inbound packet includes a contract.",
    action: "create_review",
  },
];

export const KANBAN_COLUMNS = [
  { id: "needs_human_review", label: "Needs Human Review" },
  { id: "agents_working", label: "Agents working" },
  { id: "waiting_on_others", label: "Waiting on others" },
  { id: "approval", label: "Approval" },
  { id: "signature", label: "Signature" },
];

const INVOICE_HINT = /\bautomated\b[\s\S]{0,80}\brenewal\b[\s\S]{0,80}\binvoice\b|\brenewal invoice\b/i;
const CONTRACT_HINT = /\b(agreement|contract|msa|nda|sow|dpa|amendment|order form)\b/i;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function clip(value, max) {
  return String(value || "").trim().slice(0, max);
}

function packetText(packet) {
  return [packet?.title, packet?.subject, packet?.body, packet?.attachment?.filename, packet?.attachment?.text]
    .filter(Boolean)
    .join("\n");
}

export function locatePacketQuote(packet, quote) {
  const needle = String(quote || "").trim();
  if (!needle) return null;
  const fields = [
    ["title", packet?.title],
    ["subject", packet?.subject],
    ["body", packet?.body],
    ["attachment", packet?.attachment?.text],
  ];
  for (const [source, text] of fields) {
    if (typeof text !== "string") continue;
    const start = text.indexOf(needle);
    if (start < 0) continue;
    return { source, quote: needle, start, end: start + needle.length };
  }
  return null;
}

export function hasContractAttachment(packet) {
  const text = String(packet?.attachment?.text || "").trim();
  const filename = String(packet?.attachment?.filename || "").trim();
  if (text.length >= 40) return true;
  if (filename && CONTRACT_HINT.test(`${filename} ${text}`)) return true;
  return packet?.kind === "contract" && text.length > 0;
}

export function isAutomatedRenewalInvoice(packet) {
  if (packet?.kind === "renewal_invoice") return true;
  return INVOICE_HINT.test(packetText(packet));
}

export function packetFromSession(session) {
  if (!session?.id) return null;
  const artifact = session.generatedArtifacts?.[0];
  const attachment = artifact?.renderedText
    ? { filename: artifact.name || `${session.workflowName || "Intake"}.docx`, text: artifact.renderedText }
    : null;
  const linked = Boolean(session.linkedReviewId);
  const unfinished = session.status === "in_progress" && !linked;
  return {
    id: `pkt-${session.id}`,
    source: "intake",
    sessionId: session.id,
    workflowId: session.workflowId,
    title: `${session.variables?.counterpartyName || "Unnamed counterparty"} · ${session.workflowName || "Intake"}`,
    requester: session.createdBy || "Intake",
    receivedAt: session.createdAt || session.updatedAt,
    kind: attachment ? "contract" : "intake",
    subject: session.workflowName || "Guided intake",
    body: [
      session.variables?.counterpartyName && `Counterparty: ${session.variables.counterpartyName}`,
      session.deflection?.message,
      session.status && `Intake status: ${session.status}`,
    ].filter(Boolean).join("\n"),
    attachment,
    businessUnitId: session.businessUnitId || session.variables?.businessUnitId || null,
    vendorId: null,
    counterpartyName: session.variables?.counterpartyName || null,
    status: linked ? "created" : unfinished ? "intake_draft" : "inbox",
    linkedReviewId: session.linkedReviewId || null,
    triage: linked
      ? {
          action: "create_review",
          ruleId: "intake-linked-review",
          reason: "Guided intake already opened a linked review.",
          citations: [],
          aiUsed: false,
        }
      : null,
  };
}

export function normalizePacket(raw, { now = new Date().toISOString() } = {}) {
  if (!raw || typeof raw !== "object") fail("Provide an inbound packet.");
  const title = clip(raw.title, 160);
  if (!title) fail("Packet title is required.");
  const attachmentText = clip(raw.attachment?.text, 20_000);
  const packet = {
    id: clip(raw.id, 80) || `pkt-${Math.random().toString(36).slice(2, 10)}`,
    source: clip(raw.source, 40) || "upload",
    sessionId: raw.sessionId || null,
    workflowId: raw.workflowId || null,
    title,
    requester: clip(raw.requester, 80) || "Front Door",
    receivedAt: raw.receivedAt || now,
    kind: ["contract", "renewal_invoice", "intake"].includes(raw.kind) ? raw.kind : "intake",
    subject: clip(raw.subject, 200) || title,
    body: clip(raw.body, 8_000),
    attachment: attachmentText
      ? { filename: clip(raw.attachment?.filename, 160) || "contract.txt", text: attachmentText }
      : null,
    businessUnitId: raw.businessUnitId || null,
    vendorId: raw.vendorId || null,
    counterpartyName: clip(raw.counterpartyName, 160) || null,
    status: ["inbox", "created", "skipped", "intake_draft"].includes(raw.status) ? raw.status : "inbox",
    linkedReviewId: raw.linkedReviewId || null,
    triage: raw.triage && typeof raw.triage === "object" ? raw.triage : null,
  };
  return packet;
}

export function evaluateTriage(packet, { rules = DEFAULT_TRIAGE_RULES } = {}) {
  const enabled = (rules || DEFAULT_TRIAGE_RULES).filter((rule) => rule && rule.enabled !== false);
  for (const rule of enabled) {
    if (rule.id === "skip-automated-renewal-invoices" && isAutomatedRenewalInvoice(packet)) {
      const citation = locatePacketQuote(packet, packet.subject) ||
        locatePacketQuote(packet, packet.title) ||
        locatePacketQuote(packet, "renewal invoice") ||
        locatePacketQuote(packet, "Automated renewal invoice");
      return {
        action: "skip",
        ruleId: rule.id,
        reason: rule.description,
        citations: citation ? [citation] : [],
        aiUsed: false,
      };
    }
    if (rule.id === "create-review-if-contract-attached" && hasContractAttachment(packet)) {
      const quote = packet.attachment?.text?.split("\n").find((line) => line.trim()) || packet.attachment?.filename;
      const citation = locatePacketQuote(packet, quote);
      return {
        action: "create_review",
        ruleId: rule.id,
        reason: rule.description,
        citations: citation ? [citation] : [],
        aiUsed: false,
      };
    }
  }
  return {
    action: "needs_human_review",
    ruleId: null,
    reason: "No deterministic rule matched. Counsel decides whether to open a review.",
    citations: [],
    aiUsed: false,
  };
}

export function applyCitedAiTriage(packet, suggestion) {
  const action = suggestion?.action;
  if (!FRONT_DOOR_ACTIONS.includes(action) || action === "needs_human_review") return null;
  const citation = locatePacketQuote(packet, suggestion?.quote);
  if (!citation) return null;
  return {
    action,
    ruleId: "cited-ai",
    reason: clip(suggestion.reason, 240) || "Cited packet text supports this triage.",
    citations: [citation],
    aiUsed: true,
  };
}

export function seedFrontDoorPackets(now = new Date()) {
  const at = (hours) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  return [
    normalizePacket({
      id: "pkt-halvorsen-msa",
      source: "upload",
      title: "Halvorsen Analytics MSA",
      requester: "Priya Shah",
      receivedAt: at(5),
      kind: "contract",
      subject: "Please review the attached MSA",
      body: "Halvorsen Analytics sent their paper for a three-year analytics platform.",
      counterpartyName: "Halvorsen Analytics, Inc.",
      attachment: {
        filename: "Halvorsen-Analytics-MSA.txt",
        text: [
          "MASTER SERVICES AGREEMENT",
          "This Master Services Agreement is entered into between Meridian Global, Inc. and Halvorsen Analytics, Inc.",
          "1. Services. Provider shall supply analytics hosting and support.",
          "2. Fees. Annual fees are USD 180,000, invoiced on the Effective Date.",
          "3. Term. The initial term is 36 months from the Effective Date.",
        ].join("\n"),
      },
    }, { now: at(5) }),
    normalizePacket({
      id: "pkt-northstar-renewal-invoice",
      source: "invoice",
      title: "Automated renewal invoice · Northstar Cloud",
      requester: "Accounts Payable",
      receivedAt: at(3),
      kind: "renewal_invoice",
      subject: "Automated renewal invoice",
      body: "This is an automated renewal invoice for Exam Hosting MSA. Amount due USD 2,160,000. No contract review is requested.",
      counterpartyName: "Northstar Cloud Services, LLC",
    }, { now: at(3) }),
    normalizePacket({
      id: "pkt-linden-questionnaire",
      source: "intake",
      title: "Vendor security questionnaire · Linden Records",
      requester: "Devon Brooks",
      receivedAt: at(1),
      kind: "intake",
      subject: "Vendor questionnaire before kickoff",
      body: "Please review the vendor security questionnaire for Linden Records. No contract is attached.",
      counterpartyName: "Linden Records, LLC",
    }, { now: at(1) }),
  ];
}

export function mergeFrontDoorPackets(stored, sessions = []) {
  const packets = [];
  const seen = new Set();
  for (const raw of stored || []) {
    const packet = normalizePacket(raw, { now: raw.receivedAt });
    packets.push(packet);
    seen.add(packet.id);
    if (packet.sessionId) seen.add(`pkt-${packet.sessionId}`);
  }
  for (const session of sessions) {
    const derived = packetFromSession(session);
    if (!derived || seen.has(derived.id) || derived.status === "intake_draft") continue;
    packets.push(derived);
    seen.add(derived.id);
  }
  return packets.sort((a, b) => String(b.receivedAt || "").localeCompare(String(a.receivedAt || "")));
}

export function kanbanColumnFor(doc) {
  const lifecycle = normalizeLifecycle(doc);
  if (CLOSED_STATES.includes(lifecycle.state)) return null;
  const currentlyWith = currentlyWithLabel(lifecycle.ballInCourt, lifecycle.state);
  if (currentlyWith === "Agents") return "agents_working";
  if (currentlyWith === "External") return "waiting_on_others";
  if (lifecycle.state === "approval") return "approval";
  if (["ready_for_signature", "out_for_signature", "signed"].includes(lifecycle.state)) return "signature";
  return "needs_human_review";
}

export function buildReviewKanban(docs = []) {
  const columns = KANBAN_COLUMNS.map((column) => ({ ...column, items: [] }));
  const byId = new Map(columns.map((column) => [column.id, column]));
  for (const doc of docs) {
    const columnId = kanbanColumnFor(doc);
    if (!columnId) continue;
    const lifecycle = normalizeLifecycle(doc);
    byId.get(columnId).items.push({
      id: doc.id,
      title: doc.title,
      owner: doc.owner || "Unassigned",
      lifecycleState: lifecycle.state,
      lifecycleLabel: STATE_LABELS[lifecycle.state] || lifecycle.state,
      currentlyWith: currentlyWithLabel(lifecycle.ballInCourt, lifecycle.state),
      vendorId: doc.vendorId || null,
      businessUnitId: doc.businessUnitId || null,
    });
  }
  for (const column of columns) {
    column.items.sort((a, b) => a.title.localeCompare(b.title));
  }
  return {
    columns,
    agentsWorking: byId.get("agents_working").items.length,
    activeCount: columns.reduce((sum, column) => sum + column.items.length, 0),
  };
}

export function previewPacket(packet, options) {
  if (packet.status !== "inbox") return packet;
  return { ...packet, recommended: evaluateTriage(packet, options) };
}

export function buildFrontDoorView({ packets = [], sessions = [], docs = [], rules = DEFAULT_TRIAGE_RULES, aiAvailable = false } = {}) {
  const merged = mergeFrontDoorPackets(packets, sessions).map((packet) => previewPacket(packet, { rules }));
  const inbox = merged.filter((packet) => packet.status === "inbox");
  const created = merged.filter((packet) => packet.status === "created");
  const skipped = merged.filter((packet) => packet.status === "skipped");
  const kanban = buildReviewKanban(docs);
  return {
    rules: (rules || DEFAULT_TRIAGE_RULES).map((rule) => ({ ...rule, enabled: rule.enabled !== false })),
    packets: merged,
    inbox,
    created,
    skipped,
    kanban,
    counts: {
      inbox: inbox.length,
      created: created.length,
      skipped: skipped.length,
      agentsWorking: kanban.agentsWorking,
      activeReviews: kanban.activeCount,
    },
    aiAvailable: Boolean(aiAvailable),
    aiPolicy: "Deterministic triage runs with QUILL_AI_KEY unset. Cited AI stays off until an owner enables it.",
  };
}

export function applyPacketDecision(packet, decision, { actor = "Front Door", now = new Date().toISOString() } = {}) {
  if (!packet) fail("Packet not found.", 404);
  if (packet.status !== "inbox") fail("This packet is already triaged.", 409);
  const action = decision?.action;
  if (!["create_review", "skip"].includes(action)) fail("Choose Create review or Skip.");
  return {
    ...packet,
    status: action === "skip" ? "skipped" : "created",
    triage: {
      action,
      ruleId: decision.ruleId || null,
      reason: clip(decision.reason, 240) || (action === "skip" ? "Skipped at the Legal Front Door." : "Review created at the Legal Front Door."),
      citations: Array.isArray(decision.citations) ? decision.citations : [],
      aiUsed: decision.aiUsed === true,
      actor,
      at: now,
    },
  };
}
