// Microsoft 365 and Google Workspace surfaces: mailbox and drive ingest,
// draft replies, and Slack / Teams cards that wrap signed approval records.
// Quill does not send mail or chat, and it does not archive files, until a
// later confirmed action. Deterministic with QUILL_AI_KEY unset.

import { isOpenApproval } from "./lifecycle.js";

export const SURFACE_COLLECTION = "surfaces";

export const SURFACE_PROVIDERS = Object.freeze([
  { id: "microsoft365", label: "Microsoft 365", mailbox: "Outlook", drive: "SharePoint" },
  { id: "google", label: "Google Workspace", mailbox: "Gmail", drive: "Google Drive" },
]);

export const CHAT_CHANNELS = Object.freeze([
  { id: "slack", label: "Slack" },
  { id: "teams", label: "Teams" },
]);

const FILE_NAME = /^[\w .'-]+\.(pdf|docx)$/i;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function iso(now) {
  return new Date(now).toISOString();
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

export function emptySurfaces() {
  return {
    connections: SURFACE_PROVIDERS.map((provider) => ({
      id: provider.id,
      label: provider.label,
      mailbox: provider.mailbox,
      drive: provider.drive,
      connected: false,
      connectedAt: null,
    })),
    items: [],
    replies: [],
    cards: [],
  };
}

export function seedDemoSurfaces(now = new Date()) {
  const received = iso(now.getTime() - 3 * 3600_000);
  const later = iso(now.getTime() - 90 * 60_000);
  return {
    connections: SURFACE_PROVIDERS.map((provider) => ({
      id: provider.id,
      label: provider.label,
      mailbox: provider.mailbox,
      drive: provider.drive,
      connected: true,
      connectedAt: iso(now.getTime() - 2 * 86_400_000),
    })),
    items: [
      {
        id: "mail-outlook-aster",
        source: "mailbox",
        provider: "microsoft365",
        place: "Outlook",
        from: "Jordan Hale",
        subject: "Aster Grove revisions for review",
        receivedAt: received,
        body: "Please review the attached Word draft and send comments when legal is ready.",
        fileName: "Aster Grove revisions.docx",
        exampleFile: "Aster Grove revisions.docx",
        kind: "docx",
        ingestedAt: null,
        ingestedMatterId: null,
      },
      {
        id: "mail-gmail-order",
        source: "mailbox",
        provider: "google",
        place: "Gmail",
        from: "Priya Shah",
        subject: "Order form for intake",
        receivedAt: later,
        body: "Attached is the signed order form PDF for legal intake.",
        fileName: "intake-order-form.pdf",
        exampleFile: "intake-order-form.pdf",
        kind: "pdf",
        ingestedAt: null,
        ingestedMatterId: null,
      },
      {
        id: "drive-sharepoint-original",
        source: "drive",
        provider: "microsoft365",
        place: "SharePoint",
        from: "Legal / Incoming",
        subject: "original.docx",
        receivedAt: received,
        body: "SharePoint file waiting for counsel to open it in Quill.",
        fileName: "original.docx",
        exampleFile: "original.docx",
        kind: "docx",
        ingestedAt: null,
        ingestedMatterId: null,
      },
      {
        id: "drive-gdrive-markup",
        source: "drive",
        provider: "google",
        place: "Google Drive",
        from: "Vendor packets",
        subject: "marked-up.docx",
        receivedAt: later,
        body: "Drive file with counterparty markup. Open it when you are ready.",
        fileName: "marked-up.docx",
        exampleFile: "marked-up.docx",
        kind: "docx",
        ingestedAt: null,
        ingestedMatterId: null,
      },
    ],
    replies: [],
    cards: [],
  };
}

export function readSurfaces(stored, { demo = false, now = new Date() } = {}) {
  if (stored && Array.isArray(stored.connections) && Array.isArray(stored.items)) {
    return {
      connections: stored.connections,
      items: stored.items,
      replies: Array.isArray(stored.replies) ? stored.replies : [],
      cards: Array.isArray(stored.cards) ? stored.cards : [],
    };
  }
  return demo ? seedDemoSurfaces(now) : emptySurfaces();
}

export function mailboxCredentialsConfigured(env = {}) {
  return Boolean(env.QUILL_M365_TOKEN || env.QUILL_GOOGLE_TOKEN);
}

export function chatCredentialsConfigured(env = {}) {
  return Boolean(env.QUILL_SLACK_TOKEN || env.QUILL_TEAMS_TOKEN);
}

export function exampleFileName(item) {
  const name = item?.exampleFile || item?.fileName;
  if (typeof name !== "string" || !FILE_NAME.test(name) || name.includes("..") || name.includes("/") || name.includes("\\")) {
    fail("Choose a PDF or DOCX file.");
  }
  return name;
}

export function connectionFor(state, providerId) {
  return (state.connections || []).find((row) => row.id === providerId) || null;
}

export function requireConnectedItem(state, itemId) {
  const item = (state.items || []).find((row) => row.id === itemId);
  if (!item) fail("That mailbox or drive file was not found.", 404);
  const connection = connectionFor(state, item.provider);
  if (!connection?.connected) fail("Connect the mailbox or drive before opening this file.");
  return item;
}

export function setConnection(state, providerId, connected, now = new Date()) {
  const provider = SURFACE_PROVIDERS.find((row) => row.id === providerId);
  if (!provider) fail("Choose Microsoft 365 or Google Workspace.");
  const next = clone(state);
  next.connections = next.connections.map((row) =>
    row.id === providerId
      ? { ...row, connected: Boolean(connected), connectedAt: connected ? iso(now) : null }
      : row,
  );
  return next;
}

export function markIngested(state, itemId, { matterId = null, now = new Date() } = {}) {
  const next = clone(state);
  next.items = next.items.map((item) =>
    item.id === itemId
      ? { ...item, ingestedAt: iso(now), ingestedMatterId: matterId || item.ingestedMatterId }
      : item,
  );
  return next;
}

export function draftReplyText(item) {
  const file = item.fileName ? ` I have the attached ${item.fileName}.` : "";
  return `Thank you for sending ${item.subject}.${file} Legal will review the file in Quill and follow up with comments.`;
}

export function createDraftReply(state, itemId, { body, author, now = new Date() } = {}) {
  const item = requireConnectedItem(state, itemId);
  if (item.source !== "mailbox") fail("Draft a reply from a mailbox message.");
  const text = typeof body === "string" && body.trim() ? body.trim() : draftReplyText(item);
  if (text.length > 4000) fail("Keep the draft reply under 4,000 characters.");
  const reply = {
    id: `reply-${item.id}-${now.getTime()}`,
    itemId: item.id,
    provider: item.provider,
    to: item.from,
    subject: item.subject.startsWith("Re:") ? item.subject : `Re: ${item.subject}`,
    body: text,
    author: author || "Alex Morgan",
    status: "draft",
    confirmedAt: null,
    dispatched: false,
    createdAt: iso(now),
  };
  const next = clone(state);
  next.replies = [reply, ...next.replies.filter((row) => !(row.itemId === item.id && row.status === "draft"))];
  return { state: next, reply };
}

export function saveDraftReply(state, replyId, body) {
  const reply = (state.replies || []).find((row) => row.id === replyId);
  if (!reply) fail("Draft reply not found.", 404);
  if (reply.status !== "draft") fail("Only a draft reply can be edited.", 409);
  const text = String(body || "").trim();
  if (!text) fail("Write the reply before you confirm it.");
  if (text.length > 4000) fail("Keep the draft reply under 4,000 characters.");
  const next = clone(state);
  next.replies = next.replies.map((row) => (row.id === replyId ? { ...row, body: text } : row));
  return { state: next, reply: next.replies.find((row) => row.id === replyId) };
}

export function confirmDraftReply(state, replyId, { credentials = false, now = new Date() } = {}) {
  const reply = (state.replies || []).find((row) => row.id === replyId);
  if (!reply) fail("Draft reply not found.", 404);
  if (reply.status !== "draft") fail("This reply is already confirmed.", 409);
  const dispatched = false;
  const confirmed = {
    ...reply,
    status: "confirmed",
    confirmedAt: iso(now),
    dispatched,
    dispatchNote: credentials
      ? "Confirmed. Quill recorded this reply. Live mailbox send stays off in this workspace."
      : "Confirmed. Quill recorded this reply and did not send it. Mailbox credentials are not configured.",
  };
  const next = clone(state);
  next.replies = next.replies.map((row) => (row.id === replyId ? confirmed : row));
  return { state: next, reply: confirmed };
}

export function listOpenApprovals(docs = []) {
  const rows = [];
  for (const doc of docs) {
    for (const step of doc.approvals || []) {
      if (step.status !== "pending" || !isOpenApproval(step)) continue;
      rows.push({
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        stepId: step.id,
        approverRole: step.approverRole,
        approverLabel: step.approverLabel || step.approverRole,
        assignee: step.assignee || null,
        assigneeUsername: step.assigneeUsername || null,
        status: step.status,
      });
    }
  }
  return rows;
}

export function wrapApprovalCard({ channel, approval, signedPath, now = new Date() }) {
  const surface = CHAT_CHANNELS.find((row) => row.id === channel);
  if (!surface) fail("Choose Slack or Teams.");
  if (!approval?.docId || !approval?.stepId) fail("Choose a pending approval.");
  if (typeof signedPath !== "string" || !signedPath.includes("token=")) fail("Prepare a signed approval link first.");
  return {
    id: `card-${channel}-${approval.stepId}-${now.getTime()}`,
    channel,
    channelLabel: surface.label,
    docId: approval.docId,
    title: approval.title,
    stepId: approval.stepId,
    approverLabel: approval.approverLabel,
    assignee: approval.assignee,
    signedPath,
    status: "draft",
    confirmedAt: null,
    dispatched: false,
    createdAt: iso(now),
  };
}

export function prepareApprovalCard(state, card) {
  const next = clone(state);
  next.cards = [card, ...next.cards.filter((row) => !(row.stepId === card.stepId && row.channel === card.channel && row.status === "draft"))];
  return next;
}

export function confirmApprovalCard(state, cardId, { credentials = false, now = new Date() } = {}) {
  const card = (state.cards || []).find((row) => row.id === cardId);
  if (!card) fail("Approval card not found.", 404);
  if (card.status !== "draft") fail("This card is already confirmed.", 409);
  const confirmed = {
    ...card,
    status: "confirmed",
    confirmedAt: iso(now),
    dispatched: false,
    dispatchNote: credentials
      ? `Confirmed. Quill recorded this ${card.channelLabel} card. Live chat send stays off in this workspace.`
      : `Confirmed. Quill recorded this ${card.channelLabel} card and did not post it. Chat credentials are not configured.`,
  };
  const next = clone(state);
  next.cards = next.cards.map((row) => (row.id === cardId ? confirmed : row));
  return { state: next, card: confirmed };
}

export function buildSurfacesView(state, { docs = [], env = {}, aiEnabled = false } = {}) {
  const mail = (state.items || []).filter((item) => item.source === "mailbox");
  const drive = (state.items || []).filter((item) => item.source === "drive");
  return {
    connections: state.connections || [],
    mail,
    drive,
    replies: state.replies || [],
    cards: state.cards || [],
    approvals: listOpenApprovals(docs),
    mailboxSendReady: mailboxCredentialsConfigured(env),
    chatSendReady: chatCredentialsConfigured(env),
    archival: "Files stay in the connected mailbox or drive. Quill does not archive them.",
    aiPolicy: "Mailbox ingest, draft replies, and approval cards work with QUILL_AI_KEY unset.",
    aiEnabled: Boolean(aiEnabled),
    dispatchPolicy: "Draft replies and Slack or Teams cards stay in Quill until you confirm them. Confirmation records the action. Quill does not send mail or chat from this workspace.",
  };
}
