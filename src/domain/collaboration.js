// Per-matter collaboration roles and expiring guest share links.
// Workspace seats stay owner / reviewer / viewer. A guest link never grants a seat.

import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { STATE_LABELS, currentlyWithLabel, normalizeLifecycle } from "./lifecycle.js";
import {
  COLLABORATION_ROLES,
  GUEST_SCOPES,
  ROLE_LABELS,
  SCOPE_LABELS,
  scopesForRole,
} from "./collaboration-roles.js";

export {
  COLLABORATION_ROLES,
  GUEST_SCOPES,
  ROLE_LABELS,
  SCOPE_LABELS,
  scopesForRole,
};
export const COLLABORATION_COLLECTION = "matter-collaboration";

const MAX_PEOPLE = 20;
const MAX_LINKS = 40;
const MAX_UPLOADS = 20;
const MAX_UPLOAD_BYTES = 1_500_000;
const DEFAULT_TTL_MS = 72 * 3600_000;
const MIN_TTL_MS = 3600_000;
const MAX_TTL_MS = 168 * 3600_000;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function text(value, max, label) {
  const next = String(value || "").trim();
  if (!next) fail(`${label} is required.`);
  if (next.length > max) fail(`${label} must be ${max} characters or fewer.`);
  return next;
}

export function emptyCollaboration() {
  return { people: [], links: [], uploads: [], signoffs: [] };
}

export function normalizeCollaboration(record) {
  const source = record && typeof record === "object" ? record : {};
  return {
    people: Array.isArray(source.people) ? source.people : [],
    links: Array.isArray(source.links) ? source.links : [],
    uploads: Array.isArray(source.uploads) ? source.uploads : [],
    signoffs: Array.isArray(source.signoffs) ? source.signoffs : [],
  };
}

export function assignCollaborator(record, { role, name, username = null }) {
  const next = normalizeCollaboration(record);
  if (!COLLABORATION_ROLES.includes(role)) fail("Choose Reviewer, Approver, Signatory, or Recipient.");
  const person = {
    id: randomUUID(),
    role,
    name: text(name, 80, "Name"),
    username: username ? text(username, 40, "Username") : null,
  };
  if (next.people.filter((row) => row.role === role).length >= MAX_PEOPLE) {
    fail(`This matter already has ${MAX_PEOPLE} ${ROLE_LABELS[role].toLowerCase()} seats.`);
  }
  if (next.people.some((row) => row.role === role && row.name.toLowerCase() === person.name.toLowerCase()
      && (row.username || null) === person.username)) {
    fail("That person already has this collaboration role.");
  }
  next.people = [...next.people, person];
  return { record: next, person };
}

export function removeCollaborator(record, personId) {
  const next = normalizeCollaboration(record);
  const person = next.people.find((row) => row.id === personId);
  if (!person) fail("Collaborator not found.", 404);
  next.people = next.people.filter((row) => row.id !== personId);
  next.links = next.links.map((link) =>
    link.personId === personId && !link.revoked ? { ...link, revoked: true, digest: null } : link,
  );
  return { record: next, person };
}

export function mintGuestLink(record, {
  reviewId,
  personId,
  scope,
  secret,
  ttlMs = DEFAULT_TTL_MS,
  now = Date.now(),
}) {
  const next = normalizeCollaboration(record);
  const person = next.people.find((row) => row.id === personId);
  if (!person) fail("Assign a collaboration role before preparing a guest link.", 409);
  if (!GUEST_SCOPES.includes(scope)) fail("Choose an approved summary, file upload, or sign-off link.");
  if (!scopesForRole(person.role).includes(scope)) {
    fail(`${ROLE_LABELS[person.role]} links can share ${scopesForRole(person.role).map((item) => SCOPE_LABELS[item].toLowerCase()).join(" or ")}.`);
  }
  if (!secret || secret.length < 16) fail("Guest link secret must be at least 16 characters.", 500);
  const lifetime = Number(ttlMs);
  if (!Number.isFinite(lifetime) || lifetime < MIN_TTL_MS || lifetime > MAX_TTL_MS) {
    fail("Guest links expire between 1 hour and 7 days.");
  }
  if (next.links.filter((link) => !link.revoked).length >= MAX_LINKS) {
    fail("Revoke an outstanding guest link before preparing another.");
  }
  const linkId = randomUUID();
  const nonce = randomBytes(12).toString("hex");
  const exp = now + lifetime;
  const payload = Buffer.from(JSON.stringify({
    reviewId,
    linkId,
    personId: person.id,
    role: person.role,
    scope,
    guestName: person.name,
    nonce,
    exp,
  })).toString("base64url");
  const sig = createHmac("sha256", secret).update(payload).digest("base64url");
  const token = `${payload}.${sig}`;
  const digest = createHash("sha256").update(token).digest("hex");
  const link = {
    id: linkId,
    personId: person.id,
    role: person.role,
    scope,
    guestName: person.name,
    digest,
    createdAt: new Date(now).toISOString(),
    expiresAt: new Date(exp).toISOString(),
    revoked: false,
    usedAt: null,
  };
  next.links = [...next.links, link];
  return { record: next, link, token, expiresAt: link.expiresAt };
}

export function revokeGuestLink(record, linkId) {
  const next = normalizeCollaboration(record);
  const link = next.links.find((row) => row.id === linkId);
  if (!link) fail("Guest link not found.", 404);
  next.links = next.links.map((row) =>
    row.id === linkId ? { ...row, revoked: true, digest: null } : row,
  );
  return { record: next, link };
}

export function revokeAllGuestLinks(record) {
  const next = normalizeCollaboration(record);
  next.links = next.links.map((link) =>
    link.revoked ? link : { ...link, revoked: true, digest: null },
  );
  return next;
}

export function verifyGuestToken(token, { secret, expectedDigest = null, revoked = false, now = Date.now() }) {
  if (revoked) fail("This guest link is no longer active.", 409);
  if (typeof token !== "string" || !token.includes(".")) fail("Invalid guest link.", 401);
  const [payload, sig] = token.split(".");
  if (!payload || !sig) fail("Invalid guest link.", 401);
  const expectedSig = createHmac("sha256", secret).update(payload).digest("base64url");
  const a = Buffer.from(sig);
  const b = Buffer.from(expectedSig);
  if (a.length !== b.length || !timingSafeEqual(a, b)) fail("Invalid guest signature.", 401);
  if (expectedDigest) {
    const actualDigest = createHash("sha256").update(token).digest("hex");
    const da = Buffer.from(actualDigest);
    const db = Buffer.from(expectedDigest);
    if (da.length !== db.length || !timingSafeEqual(da, db)) fail("Guest link does not match this matter.", 401);
  }
  let claims;
  try {
    claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
  } catch {
    fail("Malformed guest token.", 401);
  }
  if (!claims?.exp || now > claims.exp) fail("This guest link has expired.", 401);
  if (!GUEST_SCOPES.includes(claims.scope) || !COLLABORATION_ROLES.includes(claims.role)) {
    fail("Invalid guest link.", 401);
  }
  return claims;
}

export function publicCollaboration(record, now = Date.now()) {
  const next = normalizeCollaboration(record);
  return {
    people: next.people.map(({ id, role, name, username }) => ({ id, role, name, username })),
    links: next.links.map((link) => ({
      id: link.id,
      personId: link.personId,
      role: link.role,
      scope: link.scope,
      guestName: link.guestName,
      createdAt: link.createdAt,
      expiresAt: link.expiresAt,
      revoked: Boolean(link.revoked),
      expired: Date.parse(link.expiresAt) <= now,
      usedAt: link.usedAt || null,
    })),
    uploads: next.uploads.map(({ id, name, size, uploadedAt, guestName, linkId }) => ({
      id, name, size, uploadedAt, guestName, linkId,
    })),
    signoffs: next.signoffs.map(({ id, guestName, role, note, signedAt, linkId }) => ({
      id, guestName, role, note, signedAt, linkId,
    })),
  };
}

function acceptedText(clause, doc) {
  const change = (doc.changes || []).find((row) => row.clauseId === clause.id && row.status === "accepted");
  return change?.after || clause.text;
}

export function guestSummary(doc, { vendorName = null } = {}) {
  const lifecycle = normalizeLifecycle(doc);
  const approvals = (doc.approvals || [])
    .filter((step) => step.status === "approved")
    .map((step) => ({
      approverLabel: step.approverLabel || step.approverRole || "Approver",
      decidedAt: step.decidedAt || null,
    }));
  const value = doc.dealVariables?.contractValueUsd;
  return {
    title: doc.title,
    lifecycleState: lifecycle.state,
    lifecycleLabel: STATE_LABELS[lifecycle.state] || lifecycle.state,
    currentlyWith: currentlyWithLabel(lifecycle.ballInCourt, lifecycle.state),
    contractValueUsd: Number.isFinite(value) ? value : null,
    vendorName: vendorName || null,
    approvals,
    clauses: (doc.clauses || []).map((clause) => ({
      id: clause.id,
      kind: clause.kind || "p",
      text: acceptedText(clause, doc),
    })),
  };
}

export function guestView(doc, record, claims, extras = {}) {
  const next = normalizeCollaboration(record);
  const link = next.links.find((row) => row.id === claims.linkId);
  return {
    reviewId: doc.id,
    title: doc.title,
    guestName: claims.guestName,
    role: claims.role,
    roleLabel: ROLE_LABELS[claims.role],
    scope: claims.scope,
    scopeLabel: SCOPE_LABELS[claims.scope],
    expiresAt: link?.expiresAt || new Date(claims.exp).toISOString(),
    summary: guestSummary(doc, extras),
    uploads: claims.scope === "upload"
      ? next.uploads.filter((row) => row.linkId === claims.linkId).map(({ id, name, size, uploadedAt }) => ({
        id, name, size, uploadedAt,
      }))
      : [],
    signoff: next.signoffs.find((row) => row.linkId === claims.linkId) || null,
    seatGranted: false,
  };
}

export function recordGuestUpload(record, { linkId, guestName, name, type, bytes, now = new Date().toISOString() }) {
  const next = normalizeCollaboration(record);
  if (next.uploads.length >= MAX_UPLOADS) fail("This matter already has the maximum number of guest uploads.");
  const filename = text(name, 120, "File name");
  if (!/^[\w.\- ()]+$/.test(filename)) fail("Use a simple file name.");
  if (!Buffer.isBuffer(bytes) || !bytes.length) fail("Choose a file to upload.");
  if (bytes.length > MAX_UPLOAD_BYTES) fail("Guest uploads must be 1.5 MB or smaller.");
  const upload = {
    id: randomUUID(),
    linkId,
    guestName,
    name: filename,
    type: String(type || "application/octet-stream").slice(0, 80),
    size: bytes.length,
    uploadedAt: now,
  };
  next.uploads = [...next.uploads, upload];
  return { record: next, upload };
}

export function recordGuestSignoff(record, { linkId, guestName, role, note = "", now = new Date().toISOString() }) {
  const next = normalizeCollaboration(record);
  if (next.signoffs.some((row) => row.linkId === linkId)) fail("This guest link already recorded a sign-off.", 409);
  const signoff = {
    id: randomUUID(),
    linkId,
    guestName,
    role,
    note: String(note || "").trim().slice(0, 500),
    signedAt: now,
  };
  next.signoffs = [...next.signoffs, signoff];
  next.links = next.links.map((link) =>
    link.id === linkId ? { ...link, usedAt: now } : link,
  );
  return { record: next, signoff };
}

export function decodeGuestUpload(data) {
  if (typeof data !== "string" || !data) fail("Choose a file to upload.");
  let bytes;
  try {
    bytes = Buffer.from(data, "base64");
  } catch {
    fail("The uploaded file could not be read.");
  }
  if (!bytes.length) fail("Choose a file to upload.");
  return bytes;
}

export function guestUploadFile(reviewId, id, protectedMode) {
  if (typeof reviewId !== "string" || !/^[a-z0-9-]{1,60}$/.test(reviewId)) fail("Document not found", 404);
  if (typeof id !== "string" || !/^[0-9a-f-]{36}$/.test(id)) fail("Upload not found.", 404);
  return protectedMode ? `guest-${reviewId}--${id}.enc` : `guest-${reviewId}--${id}.json`;
}
