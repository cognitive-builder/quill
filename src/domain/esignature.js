// Signature envelopes: Prepare and Issue are separate confirmed actions.
// Lifecycle tracking stages stay in place. The local demo records the envelope
// and sends a signature request only when DocuSign or Adobe Sign credentials exist.

import { randomUUID } from "node:crypto";
import { canonicalState, normalizeLifecycle } from "./lifecycle.js";
import { PROVIDER_LABELS, SIGNATURE_PROVIDERS } from "./esignature-labels.js";

export { PROVIDER_LABELS, SIGNATURE_PROVIDERS };
export const SIGNATURE_COLLECTION = "signature-envelopes";
export const ENVELOPE_ACTION_STATES = ["ready_for_signature", "out_for_signature"];

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function text(value, max, label) {
  const next = String(value || "").trim();
  if (!next) fail(`${label} is required.`);
  if (next.length > max) fail(`${label} must be ${max} characters or fewer.`);
  return next;
}

export function normalizeProvider(value) {
  const id = String(value || "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (id === "adobe" || id === "adobesign") return "adobe_sign";
  if (SIGNATURE_PROVIDERS.includes(id)) return id;
  fail("Choose Quill local record, DocuSign, or Adobe Sign.");
}

export function providerCredentials(provider, env = process.env) {
  const id = normalizeProvider(provider);
  if (id === "docusign") {
    const token = String(env.DOCUSIGN_ACCESS_TOKEN || "").trim();
    const accountId = String(env.DOCUSIGN_ACCOUNT_ID || "").trim();
    if (!token || !accountId) return null;
    return {
      token,
      accountId,
      baseUri: String(env.DOCUSIGN_BASE_URI || "https://demo.docusign.net").replace(/\/$/, ""),
    };
  }
  if (id === "adobe_sign") {
    const token = String(env.ADOBE_SIGN_ACCESS_TOKEN || "").trim();
    if (!token) return null;
    return {
      token,
      apiAccessPoint: String(env.ADOBE_SIGN_API_ACCESS_POINT || "https://api.na1.adobesign.com").replace(/\/$/, ""),
    };
  }
  return null;
}

export function credentialsPresent(provider, env = process.env) {
  return Boolean(providerCredentials(provider, env));
}

export function listSignatureProviders(env = process.env) {
  return SIGNATURE_PROVIDERS.map((id) => ({
    id,
    label: PROVIDER_LABELS[id],
    credentialsPresent: credentialsPresent(id, env),
  }));
}

function matterText(matter) {
  const clauses = Array.isArray(matter?.clauses) ? matter.clauses : [];
  const body = clauses.map((clause) => String(clause.text || "")).filter(Boolean).join("\n\n");
  const title = String(matter?.title || "Contract");
  return `${title}\n\n${body}`.slice(0, 80_000) || title;
}

async function readJson(res) {
  const raw = await res.text();
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    return { raw };
  }
}

async function sendDocuSign(envelope, matter, creds, fetchImpl) {
  if (typeof fetchImpl !== "function") fail("DocuSign send is unavailable.", 503);
  const documentBase64 = Buffer.from(matterText(matter), "utf8").toString("base64");
  const signers = envelope.recipients.map((recipient, index) => ({
    email: recipient.email,
    name: recipient.name,
    recipientId: String(index + 1),
    routingOrder: String(index + 1),
    tabs: {
      signHereTabs: [{ documentId: "1", pageNumber: "1", xPosition: "72", yPosition: "120" }],
    },
  }));
  const res = await fetchImpl(
    `${creds.baseUri}/restapi/v2.1/accounts/${encodeURIComponent(creds.accountId)}/envelopes`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${creds.token}`,
        Accept: "application/json",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        emailSubject: `Please sign ${matter?.title || "this contract"}`,
        status: "sent",
        documents: [{
          documentBase64,
          name: `${matter?.title || "contract"}.txt`,
          fileExtension: "txt",
          documentId: "1",
        }],
        recipients: { signers },
      }),
    },
  );
  const data = await readJson(res);
  if (!res.ok) fail(data.message || data.errorCode || `DocuSign returned ${res.status}.`, 502);
  return data.envelopeId || data.envelope_id || null;
}

async function sendAdobeSign(envelope, matter, creds, fetchImpl) {
  if (typeof fetchImpl !== "function") fail("Adobe Sign send is unavailable.", 503);
  const form = new FormData();
  form.append("File", new Blob([matterText(matter)], { type: "text/plain" }), `${matter?.title || "contract"}.txt`);
  const uploaded = await fetchImpl(`${creds.apiAccessPoint}/api/rest/v6/transientDocuments`, {
    method: "POST",
    headers: { Authorization: `Bearer ${creds.token}`, Accept: "application/json" },
    body: form,
  });
  const upload = await readJson(uploaded);
  if (!uploaded.ok) fail(upload.message || `Adobe Sign returned ${uploaded.status}.`, 502);
  const transientDocumentId = upload.transientDocumentId;
  if (!transientDocumentId) fail("Adobe Sign did not return a transient document id.", 502);
  const created = await fetchImpl(`${creds.apiAccessPoint}/api/rest/v6/agreements`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${creds.token}`,
      Accept: "application/json",
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      fileInfos: [{ transientDocumentId }],
      name: matter?.title || "Contract",
      participantSetsInfo: envelope.recipients.map((recipient, index) => ({
        memberInfos: [{ email: recipient.email }],
        order: index + 1,
        role: "SIGNER",
      })),
      signatureType: "ESIGN",
      state: "IN_PROCESS",
    }),
  });
  const data = await readJson(created);
  if (!created.ok) fail(data.message || `Adobe Sign returned ${created.status}.`, 502);
  return data.id || null;
}

export function createSignatureAdapter(provider, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const id = normalizeProvider(provider);
  return {
    id,
    label: PROVIDER_LABELS[id],
    credentialsPresent: credentialsPresent(id, env),
    async issue(envelope, matter = {}) {
      const creds = providerCredentials(id, env);
      if (id === "local" || !creds) {
        return {
          sent: false,
          vendorEnvelopeId: null,
          note: id === "local"
            ? "Quill recorded this envelope on the local demo. No signature request was sent."
            : "Quill recorded this envelope. A signature request is sent only when provider credentials are configured.",
        };
      }
      try {
        const vendorEnvelopeId = id === "docusign"
          ? await sendDocuSign(envelope, matter, creds, fetchImpl)
          : await sendAdobeSign(envelope, matter, creds, fetchImpl);
        return {
          sent: true,
          vendorEnvelopeId,
          note: `${PROVIDER_LABELS[id]} accepted the signature envelope.`,
        };
      } catch (error) {
        return {
          sent: false,
          vendorEnvelopeId: null,
          note: `Quill recorded this envelope. ${PROVIDER_LABELS[id]} did not accept the send: ${error.message}`,
        };
      }
    },
  };
}

export function emptyEnvelopeStore() {
  return {};
}

export function normalizeEnvelope(record) {
  if (!record || typeof record !== "object") return null;
  const provider = SIGNATURE_PROVIDERS.includes(record.provider) ? record.provider : "local";
  const recipients = Array.isArray(record.recipients)
    ? record.recipients
      .filter((row) => row && row.name && row.email)
      .map((row) => ({
        name: String(row.name),
        email: String(row.email),
        role: row.role === "signatory" ? "signatory" : "recipient",
      }))
    : [];
  return {
    id: String(record.id || ""),
    docId: String(record.docId || ""),
    provider,
    status: record.status === "issued" ? "issued" : "prepared",
    recipients,
    preparedAt: record.preparedAt || null,
    preparedBy: record.preparedBy || null,
    issuedAt: record.issuedAt || null,
    issuedBy: record.issuedBy || null,
    sent: Boolean(record.sent),
    vendorEnvelopeId: record.vendorEnvelopeId || null,
    note: record.note || null,
  };
}

export function publicEnvelope(record) {
  const envelope = normalizeEnvelope(record);
  if (!envelope) return null;
  return {
    ...envelope,
    providerLabel: PROVIDER_LABELS[envelope.provider],
    statusLabel: envelope.status === "issued" ? "Issued" : "Prepared",
  };
}

function normalizeRecipients(input) {
  const rows = Array.isArray(input) ? input : input ? [input] : [];
  if (!rows.length) fail("Add at least one recipient.");
  if (rows.length > 8) fail("An envelope can list 8 recipients or fewer.");
  return rows.map((row) => {
    const name = text(row?.name, 80, "Recipient name");
    const email = text(row?.email, 120, "Recipient email").toLowerCase();
    if (!EMAIL.test(email)) fail("Enter a valid recipient email.");
    return { name, email, role: row?.role === "signatory" ? "signatory" : "recipient" };
  });
}

function matterState(doc) {
  return canonicalState(normalizeLifecycle(doc).state) || "draft";
}

export function envelopeSnapshot(doc, record, env = process.env) {
  const state = matterState(doc);
  const envelope = publicEnvelope(record);
  const actionable = ENVELOPE_ACTION_STATES.includes(state);
  return {
    envelope,
    providers: listSignatureProviders(env),
    lifecycleState: state,
    canPrepare: actionable && envelope?.status !== "issued",
    canIssue: actionable && envelope?.status === "prepared",
  };
}

export function prepareEnvelope(doc, current, body = {}, { actor = "Alex", now = new Date().toISOString() } = {}) {
  if (!body.confirmed) fail("Prepare envelope requires confirmation.", 409);
  const state = matterState(doc);
  if (!ENVELOPE_ACTION_STATES.includes(state)) {
    fail("Prepare envelope is available while the matter is Ready for Signature or Out for Signature.", 409);
  }
  const existing = normalizeEnvelope(current);
  if (existing?.status === "issued") {
    fail("This envelope is already issued. Revoke signature state before preparing another envelope.", 409);
  }
  const provider = normalizeProvider(body.provider || "local");
  const recipients = normalizeRecipients(body.recipients);
  return {
    id: existing?.id || randomUUID(),
    docId: doc.id,
    provider,
    status: "prepared",
    recipients,
    preparedAt: now,
    preparedBy: actor,
    issuedAt: null,
    issuedBy: null,
    sent: false,
    vendorEnvelopeId: null,
    note: "Envelope prepared. Issue signature envelope is a separate confirmed action.",
  };
}

export async function issueEnvelope(
  doc,
  current,
  body = {},
  {
    actor = "Alex",
    now = new Date().toISOString(),
    env = process.env,
    fetchImpl = globalThis.fetch,
    adapter = null,
  } = {},
) {
  if (!body.confirmed) fail("Issue signature envelope requires confirmation.", 409);
  const state = matterState(doc);
  if (!ENVELOPE_ACTION_STATES.includes(state)) {
    fail("Issue signature envelope is available while the matter is Ready for Signature or Out for Signature.", 409);
  }
  const existing = normalizeEnvelope(current);
  if (!existing || existing.status !== "prepared") {
    fail("Prepare the envelope before issuing a signature envelope.", 409);
  }
  const nextAdapter = adapter || createSignatureAdapter(existing.provider, { env, fetchImpl });
  const result = await nextAdapter.issue(existing, doc);
  return {
    ...existing,
    status: "issued",
    issuedAt: now,
    issuedBy: actor,
    sent: Boolean(result.sent),
    vendorEnvelopeId: result.vendorEnvelopeId || null,
    note: result.note,
  };
}
