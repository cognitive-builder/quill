// CRM and ticketing sync. Pull recorded deal value, account tier, and close
// date into matter dealVariables before first pass. Write back review status
// and the executed package only after confirmation. Risk math reads recorded
// Quill fields and never calls a live CRM.

import { createHash } from "node:crypto";
import { ACCOUNT_TIERS, CRM_PROVIDER_LABELS, CRM_PROVIDERS } from "./crm-labels.js";
import { STATE_LABELS, normalizeLifecycle } from "./lifecycle.js";

export { ACCOUNT_TIERS, CRM_PROVIDER_LABELS, CRM_PROVIDERS };
export const CRM_COLLECTION = "crm-sync";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const EXECUTED_STATES = new Set(["signed", "active"]);

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

export function normalizeCrmProvider(value) {
  const id = String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (CRM_PROVIDERS.includes(id)) return id;
  fail("Choose Quill local record, Salesforce, HubSpot, or Jira.");
}

export function crmCredentials(provider, env = process.env) {
  const id = normalizeCrmProvider(provider);
  if (id === "salesforce") {
    const token = String(env.SALESFORCE_ACCESS_TOKEN || "").trim();
    const instanceUrl = String(env.SALESFORCE_INSTANCE_URL || "").trim().replace(/\/$/, "");
    if (!token || !instanceUrl) return null;
    return { token, instanceUrl };
  }
  if (id === "hubspot") {
    const token = String(env.HUBSPOT_ACCESS_TOKEN || "").trim();
    if (!token) return null;
    return { token };
  }
  if (id === "jira") {
    const token = String(env.JIRA_API_TOKEN || "").trim();
    const email = String(env.JIRA_EMAIL || "").trim();
    const baseUrl = String(env.JIRA_BASE_URL || "").trim().replace(/\/$/, "");
    if (!token || !email || !baseUrl) return null;
    return { token, email, baseUrl };
  }
  return null;
}

export function crmCredentialsPresent(provider, env = process.env) {
  return Boolean(crmCredentials(provider, env));
}

export function listCrmProviders(env = process.env) {
  return CRM_PROVIDERS.map((id) => ({
    id,
    label: CRM_PROVIDER_LABELS[id],
    credentialsPresent: crmCredentialsPresent(id, env),
  }));
}

export function emptyCrmState() {
  return {
    connected: false,
    provider: "local",
    connectedAt: null,
    records: {},
    matters: {},
  };
}

export function readCrmState(stored) {
  const base = emptyCrmState();
  if (!stored || typeof stored !== "object") return base;
  const provider = CRM_PROVIDERS.includes(stored.provider) ? stored.provider : "local";
  return {
    connected: stored.connected === true,
    provider,
    connectedAt: stored.connectedAt || null,
    records: stored.records && typeof stored.records === "object" ? stored.records : {},
    matters: stored.matters && typeof stored.matters === "object" ? stored.matters : {},
  };
}

function recordedNumber(value) {
  const amount = Number(value);
  return Number.isFinite(amount) && amount > 0 ? amount : null;
}

function recordedDate(value) {
  const text = String(value || "").trim();
  if (!ISO_DATE.test(text)) return null;
  const parsed = new Date(`${text}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(text) ? text : null;
}

function recordedTier(value) {
  const text = String(value || "").trim();
  return ACCOUNT_TIERS.includes(text) ? text : null;
}

export function accountTierFromRecordedValue(value) {
  const amount = recordedNumber(value);
  if (amount == null) return null;
  if (amount >= 1_000_000) return "Strategic";
  if (amount >= 250_000) return "Growth";
  return "Standard";
}

export function recordedCrmFields(doc, vendor = null) {
  const vars = doc?.dealVariables || {};
  const dealValueUsd = recordedNumber(vars.contractValueUsd);
  const closeDate = recordedDate(vars.estimatedCloseDate);
  const accountTier = recordedTier(vars.accountTier)
    || (vendor?.criticality === "critical" ? "Strategic"
      : vendor?.criticality === "high" ? "Growth"
        : vendor?.criticality ? "Standard"
          : accountTierFromRecordedValue(dealValueUsd));
  return { dealValueUsd, accountTier, closeDate };
}

export function seedCrmRecord(doc, vendor = null) {
  const fields = recordedCrmFields(doc, vendor);
  return {
    docId: doc.id,
    opportunityId: `opp-${doc.id}`,
    ticketKey: `LEG-${String(doc.id).replace(/[^a-zA-Z0-9]/g, "").slice(-8).toUpperCase() || "MATTER"}`,
    dealValueUsd: fields.dealValueUsd,
    accountTier: fields.accountTier,
    closeDate: fields.closeDate,
    source: "recorded",
  };
}

export function seedCrmRecords(docs, vendors = []) {
  const byId = new Map((vendors || []).map((vendor) => [vendor.id, vendor]));
  const records = {};
  for (const doc of docs || []) {
    if (!doc?.id) continue;
    records[doc.id] = seedCrmRecord(doc, byId.get(doc.vendorId) || null);
  }
  return records;
}

export function connectCrm(state, body = {}, { docs = [], vendors = [], now = new Date().toISOString() } = {}) {
  const current = readCrmState(state);
  const provider = normalizeCrmProvider(body.provider || current.provider || "local");
  const records = { ...seedCrmRecords(docs, vendors), ...current.records };
  return {
    ...current,
    connected: true,
    provider,
    connectedAt: now,
    records,
  };
}

export function disconnectCrm(state) {
  const current = readCrmState(state);
  return {
    ...current,
    connected: false,
    connectedAt: null,
  };
}

function matterLink(state, docId) {
  return state.matters[docId] || { lastPull: null, lastWriteback: null };
}

export function pullRecordedDealFields(doc, state, { now = new Date().toISOString() } = {}) {
  const current = readCrmState(state);
  if (!current.connected) {
    return { doc, state: current, pulled: false, fields: recordedCrmFields(doc) };
  }
  const record = current.records[doc.id] || seedCrmRecord(doc);
  const nextVariables = { ...(doc.dealVariables || {}) };
  const dealValueUsd = recordedNumber(record.dealValueUsd);
  const accountTier = recordedTier(record.accountTier);
  const closeDate = recordedDate(record.closeDate);
  if (dealValueUsd != null) nextVariables.contractValueUsd = dealValueUsd;
  if (accountTier) nextVariables.accountTier = accountTier;
  if (closeDate) nextVariables.estimatedCloseDate = closeDate;
  nextVariables.crmSource = {
    provider: current.provider,
    opportunityId: record.opportunityId || null,
    ticketKey: record.ticketKey || null,
    pulledAt: now,
    recorded: true,
  };
  const lastPull = {
    dealValueUsd,
    accountTier,
    closeDate,
    opportunityId: record.opportunityId || null,
    ticketKey: record.ticketKey || null,
    pulledAt: now,
    provider: current.provider,
  };
  return {
    doc: { ...doc, dealVariables: nextVariables },
    state: {
      ...current,
      records: { ...current.records, [doc.id]: { ...seedCrmRecord(doc), ...record } },
      matters: {
        ...current.matters,
        [doc.id]: { ...matterLink(current, doc.id), lastPull },
      },
    },
    pulled: true,
    fields: { dealValueUsd, accountTier, closeDate },
  };
}

export function executedPackageFor(doc) {
  const lifecycle = normalizeLifecycle(doc);
  if (!EXECUTED_STATES.has(lifecycle.state)) return null;
  const clauses = (doc.clauses || [])
    .filter((clause) => !clause.pendingInsert)
    .map((clause) => String(clause.text || ""))
    .join("\n");
  const vars = doc.dealVariables || {};
  return {
    title: doc.title || "Contract",
    state: lifecycle.state,
    stateLabel: STATE_LABELS[lifecycle.state] || lifecycle.state,
    contractValueUsd: recordedNumber(vars.contractValueUsd),
    accountTier: recordedTier(vars.accountTier),
    estimatedCloseDate: recordedDate(vars.estimatedCloseDate),
    clauseCount: (doc.clauses || []).filter((clause) => !clause.pendingInsert).length,
    digest: createHash("sha256").update(clauses).digest("hex"),
  };
}

async function readJson(res) {
  const raw = await res.text();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return { raw };
  }
}

async function sendSalesforce(payload, creds, fetchImpl) {
  if (typeof fetchImpl !== "function") fail("Salesforce write-back is unavailable.", 503);
  const opportunityId = payload.opportunityId || payload.docId;
  const res = await fetchImpl(
    `${creds.instanceUrl}/services/data/v59.0/sobjects/Opportunity/${encodeURIComponent(opportunityId)}`,
    {
      method: "PATCH",
      headers: {
        Authorization: `Bearer ${creds.token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        StageName: payload.reviewStatus,
        Description: payload.executedPackage
          ? `Quill executed package ${payload.executedPackage.digest.slice(0, 12)}`
          : `Quill review status ${payload.reviewStatus}`,
      }),
    },
  );
  if (!res.ok) {
    const data = await readJson(res);
    fail(data.message || data.error || `Salesforce returned ${res.status}.`, 502);
  }
  return { sent: true };
}

async function sendHubSpot(payload, creds, fetchImpl) {
  if (typeof fetchImpl !== "function") fail("HubSpot write-back is unavailable.", 503);
  const dealId = payload.opportunityId || payload.docId;
  const res = await fetchImpl(`https://api.hubapi.com/crm/v3/objects/deals/${encodeURIComponent(dealId)}`, {
    method: "PATCH",
    headers: {
      Authorization: `Bearer ${creds.token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      properties: {
        dealstage: payload.reviewStatus,
        description: payload.executedPackage
          ? `Quill executed package ${payload.executedPackage.digest.slice(0, 12)}`
          : `Quill review status ${payload.reviewStatus}`,
      },
    }),
  });
  if (!res.ok) {
    const data = await readJson(res);
    fail(data.message || `HubSpot returned ${res.status}.`, 502);
  }
  return { sent: true };
}

async function sendJira(payload, creds, fetchImpl) {
  if (typeof fetchImpl !== "function") fail("Jira write-back is unavailable.", 503);
  const ticketKey = payload.ticketKey || payload.docId;
  const auth = Buffer.from(`${creds.email}:${creds.token}`).toString("base64");
  const res = await fetchImpl(`${creds.baseUrl}/rest/api/3/issue/${encodeURIComponent(ticketKey)}`, {
    method: "PUT",
    headers: {
      Authorization: `Basic ${auth}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      fields: {
        summary: `${payload.title || "Matter"} · ${payload.reviewStatus}`,
      },
    }),
  });
  if (!res.ok) {
    const data = await readJson(res);
    fail(data.errorMessages?.[0] || data.message || `Jira returned ${res.status}.`, 502);
  }
  return { sent: true };
}

export async function writeBackCrm(doc, state, body = {}, {
  env = process.env,
  fetchImpl = globalThis.fetch,
  actor = "Alex",
  now = new Date().toISOString(),
} = {}) {
  if (!body.confirmed) fail("Write back review status and the executed package requires confirmation.", 409);
  const current = readCrmState(state);
  if (!current.connected) fail("Connect a CRM before writing back review status.", 409);
  const lifecycle = normalizeLifecycle(doc);
  const record = current.records[doc.id] || seedCrmRecord(doc);
  const reviewStatus = STATE_LABELS[lifecycle.state] || lifecycle.state;
  const executedPackage = executedPackageFor(doc);
  const payload = {
    docId: doc.id,
    title: doc.title,
    reviewStatus,
    executedPackage,
    opportunityId: record.opportunityId,
    ticketKey: record.ticketKey,
  };
  const creds = crmCredentials(current.provider, env);
  let sent = false;
  if (creds && current.provider !== "local") {
    if (current.provider === "salesforce") await sendSalesforce(payload, creds, fetchImpl);
    else if (current.provider === "hubspot") await sendHubSpot(payload, creds, fetchImpl);
    else if (current.provider === "jira") await sendJira(payload, creds, fetchImpl);
    sent = true;
  }
  const lastWriteback = {
    reviewStatus,
    executedPackage,
    confirmedAt: now,
    actor,
    sent,
    provider: current.provider,
    note: sent
      ? `Wrote review status to ${CRM_PROVIDER_LABELS[current.provider]}.`
      : "Recorded the write-back locally. Salesforce, HubSpot, or Jira receive it when credentials are configured.",
  };
  return {
    state: {
      ...current,
      records: { ...current.records, [doc.id]: { ...seedCrmRecord(doc), ...record } },
      matters: {
        ...current.matters,
        [doc.id]: { ...matterLink(current, doc.id), lastWriteback },
      },
    },
    writeback: lastWriteback,
  };
}

export function crmWorkspaceSnapshot(state, env = process.env) {
  const current = readCrmState(state);
  return {
    connected: current.connected,
    provider: current.provider,
    providerLabel: CRM_PROVIDER_LABELS[current.provider],
    connectedAt: current.connectedAt,
    providers: listCrmProviders(env),
    recordCount: Object.keys(current.records).length,
  };
}

export function crmMatterSnapshot(doc, state, env = process.env) {
  const current = readCrmState(state);
  const record = current.records[doc.id] || null;
  const link = matterLink(current, doc.id);
  const recorded = recordedCrmFields(doc);
  return {
    ...crmWorkspaceSnapshot(current, env),
    recorded,
    crmRecord: record,
    lastPull: link.lastPull,
    lastWriteback: link.lastWriteback,
    canPull: current.connected,
    canWriteBack: current.connected,
    executedPackage: executedPackageFor(doc),
    reviewStatus: STATE_LABELS[normalizeLifecycle(doc).state] || normalizeLifecycle(doc).state,
  };
}

export function createCrmAdapter(provider, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const id = normalizeCrmProvider(provider);
  return {
    id,
    credentialsPresent: crmCredentialsPresent(id, env),
    async writeBack(doc, state, body = {}, extra = {}) {
      return writeBackCrm(doc, { ...readCrmState(state), provider: id, connected: true }, body, {
        env,
        fetchImpl,
        ...extra,
      });
    },
  };
}
