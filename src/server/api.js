// Versioned /api/v1/* REST API & HMAC-SHA256 Signed Lifecycle Webhooks (Layer 6).

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { checkConsistency } from "../domain/consistency.js";
import { checkHygiene } from "../domain/hygiene.js";
import { scoreDocumentRisk } from "../domain/risk.js";
import { starterMsa } from "../domain/playbook.js";
import {
  buildMonthlyCommitments,
  DEFAULT_STANDING_RULES,
  evaluateStandingAlerts,
  extractObligations,
  scheduleRenewalWatch,
  updateObligationStatus,
} from "../domain/obligations.js";
import { computeLegalOpsRoi } from "../domain/analytics.js";
import { exportProvenanceMarkdown, verifyProvenanceChain } from "../domain/provenance.js";

export const WEBHOOK_EVENTS = [
  "review.state_changed",
  "approval.requested",
  "approval.decided",
  "contract.activated",
  "renewal.window_opened",
];

export function signWebhookPayload(payloadString, secret, timestampSec = Math.floor(Date.now() / 1000)) {
  const ts = String(timestampSec);
  const sig = createHmac("sha256", String(secret))
    .update(`${ts}.${payloadString}`, "utf8")
    .digest("hex");
  return {
    timestamp: ts,
    signature: `sha256=${sig}`,
  };
}

export function verifyWebhookSignature(
  payloadString,
  signatureHeader,
  secret,
  timestampSec,
  { nowSec = Math.floor(Date.now() / 1000), toleranceSec = 300 } = {},
) {
  const ts = Number(timestampSec);
  if (!Number.isFinite(ts) || Math.abs(nowSec - ts) > toleranceSec) {
    return { valid: false, reason: "Timestamp outside replay tolerance window." };
  }
  if (typeof signatureHeader !== "string" || !signatureHeader.startsWith("sha256=")) {
    return { valid: false, reason: "Missing or malformed sha256 signature header." };
  }
  const { signature: expected } = signWebhookPayload(payloadString, secret, ts);
  const a = Buffer.from(signatureHeader, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { valid: false, reason: "HMAC signature mismatch." };
  }
  return { valid: true, reason: null };
}

function isSafeWebhookUrl(rawUrl, { allowPrivate = false } = {}) {
  try {
    const u = new URL(rawUrl);
    if (!["http:", "https:"].includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    // Always block cloud metadata & link-local SSRF targets
    if (host === "169.254.169.254" || host === "metadata.google.internal" || host.startsWith("169.254.")) {
      return false;
    }
    if (!allowPrivate) {
      if (
        host === "localhost" ||
        host === "0.0.0.0" ||
        host === "::1" ||
        host.startsWith("127.") ||
        host.startsWith("10.") ||
        host.startsWith("192.168.") ||
        /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
        /^(?:fc|fd|fe80)/i.test(host)
      ) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function createWebhookSubscription({ url, events = WEBHOOK_EVENTS, secret = null, label = "", allowPrivate = false }) {
  if (!isSafeWebhookUrl(url, { allowPrivate })) {
    throw Object.assign(new Error("Invalid or disallowed webhook URL."), { status: 400 });
  }
  const cleanEvents = (Array.isArray(events) ? events : WEBHOOK_EVENTS).filter((e) =>
    WEBHOOK_EVENTS.includes(e),
  );
  if (!cleanEvents.length) {
    throw Object.assign(new Error("Select at least one valid webhook event."), { status: 400 });
  }
  return {
    id: `whk-${randomUUID().slice(0, 8)}`,
    label: String(label || url).slice(0, 100),
    url: String(url),
    events: cleanEvents,
    secret: secret && String(secret).length >= 16 ? String(secret) : randomBytes(24).toString("hex"),
    active: true,
    createdAt: new Date().toISOString(),
  };
}

export async function dispatchWebhookEvent(
  subscriptions = [],
  eventType,
  data = {},
  { deliver = null, nowSec = Math.floor(Date.now() / 1000) } = {},
) {
  const deliveries = [];
  const matching = (subscriptions || []).filter(
    (s) => s.active && Array.isArray(s.events) && s.events.includes(eventType),
  );

  for (const sub of matching) {
    const envelope = {
      id: `evt-${randomUUID().slice(0, 8)}`,
      event: eventType,
      apiVersion: "v1",
      createdAt: new Date(nowSec * 1000).toISOString(),
      data,
    };
    const body = JSON.stringify(envelope);
    const { timestamp, signature } = signWebhookPayload(body, sub.secret, nowSec);
    const headers = {
      "Content-Type": "application/json",
      "X-Quill-Event": eventType,
      "X-Quill-Delivery": envelope.id,
      "X-Quill-Timestamp": timestamp,
      "X-Quill-Signature": signature,
    };

    let ok = false;
    let statusCode = 0;
    let error = null;
    try {
      if (typeof deliver === "function") {
        const res = await deliver({ url: sub.url, headers, body, subscription: sub });
        ok = Boolean(res?.ok ?? true);
        statusCode = Number(res?.status || (ok ? 200 : 500));
      } else {
        const res = await fetch(sub.url, {
          method: "POST",
          headers,
          body,
          signal: AbortSignal.timeout(5000),
        });
        ok = res.ok;
        statusCode = res.status;
      }
    } catch (err) {
      ok = false;
      error = err?.message || "Delivery failed";
    }

    deliveries.push({
      id: envelope.id,
      subscriptionId: sub.id,
      url: sub.url,
      event: eventType,
      timestamp,
      signature,
      statusCode,
      ok,
      error,
    });
  }

  return deliveries;
}

export async function handleV1Api({
  req,
  res,
  url,
  route,
  post,
  actor,
  store,
  requestBody,
  check,
  json,
  workflowRuntime,
  getBusinessUnits,
  getVendors,
  getWorkflowSessions,
  getMemory,
  getObligations,
  getProvenance,
  getWebhooks,
  getWebhookDeliveries,
  emitWebhook,
  recordProvenance,
}) {
  // GET /api/v1/contracts
  if (req.method === "GET" && route === "/api/v1/contracts") {
    const docs = [...store.documents()];
    return json({
      apiVersion: "v1",
      count: docs.length,
      contracts: docs.map((d) => {
        const risk = scoreDocumentRisk(d, { playbook: d.settings?.playbook || starterMsa() });
        return {
          id: d.id,
          title: d.title,
          matter: d.matter,
          revision: d.revision,
          businessUnitId: d.businessUnitId || null,
          vendorId: d.vendorId || null,
          lifecycleState: d.lifecycle?.state || "draft",
          ballInCourt: d.lifecycle?.ballInCourt || "legal",
          overallRiskScore: risk.overallScore,
          contractValueUsd: risk.dealMetrics?.contractValueUsd || 0,
          updatedAt: d.updatedAt,
        };
      }),
    });
  }

  // GET /api/v1/contracts/:id
  const contractMatch = route.match(/^\/api\/v1\/contracts\/([^/]+)$/);
  if (req.method === "GET" && contractMatch) {
    const contractId = decodeURIComponent(contractMatch[1]);
    check(store.has(contractId), "Contract not found", 404);
    const doc = store.load(contractId);
    const risk = scoreDocumentRisk(doc, { playbook: doc.settings?.playbook || starterMsa() });
    const consistency = checkConsistency(doc);
    const hygiene = checkHygiene(doc);
    const obligations = getObligations().filter((o) => o.docId === doc.id);
    const provenance = verifyProvenanceChain(getProvenance());
    return json({
      apiVersion: "v1",
      contract: {
        id: doc.id,
        title: doc.title,
        matter: doc.matter,
        revision: doc.revision,
        lifecycle: doc.lifecycle || { state: "draft" },
        risk,
        consistencySummary: consistency.summary,
        hygienePassed: hygiene.passed,
        obligations,
        provenanceVerified: provenance.valid,
      },
    });
  }

  // GET /api/v1/obligations
  if (req.method === "GET" && route === "/api/v1/obligations") {
    const docId = url.searchParams.get("docId");
    const all = getObligations();
    const filtered = docId ? all.filter((o) => o.docId === docId) : all;
    const alerts = evaluateStandingAlerts(filtered, DEFAULT_STANDING_RULES);
    const commitments = buildMonthlyCommitments(filtered);
    return json({
      apiVersion: "v1",
      obligations: filtered,
      alerts,
      standingRules: DEFAULT_STANDING_RULES,
      monthlyCommitments: commitments,
    });
  }

  // POST /api/v1/obligations (extract, update status, fire due timers)
  if (post && route === "/api/v1/obligations") {
    store.authorize(actor, "round");
    const body = await requestBody(req, 65_536);
    let obligations = getObligations();

    if (body.type === "extract" || !body.type) {
      const targetDocId = body.docId || url.searchParams.get("id") || "sample";
      check(store.has(targetDocId), "Document not found", 404);
      const doc = store.load(targetDocId);
      const extracted = extractObligations(doc);
      // Merge: replace non-completed items for this docId, preserve completed/waived
      const kept = obligations.filter(
        (o) => o.docId !== doc.id || o.status === "completed" || o.status === "waived",
      );
      const keptIds = new Set(kept.map((o) => o.id));
      obligations = [...kept, ...extracted.filter((e) => !keptIds.has(e.id))];
      store.writeCollection("obligations", obligations);
      const watch = await scheduleRenewalWatch(workflowRuntime, doc, extracted);
      recordProvenance({
        docId: doc.id,
        eventType: "obligations.extracted",
        actor: actor.name || "Reviewer",
        outputSummary: `Extracted ${extracted.length} obligation(s) and scheduled ${watch?.scheduledTimers?.length || 0} durable timer(s).`,
        citations: extracted.filter((e) => e.citation),
      });
      return json({
        apiVersion: "v1",
        extracted,
        watch,
        alerts: evaluateStandingAlerts(obligations, DEFAULT_STANDING_RULES),
        monthlyCommitments: buildMonthlyCommitments(obligations),
      });
    }

    if (body.type === "update") {
      obligations = updateObligationStatus(obligations, body.obligationId, {
        status: body.status,
        owner: body.owner,
        note: body.note,
        actor: actor.name || "Reviewer",
      });
      store.writeCollection("obligations", obligations);
      return json({ apiVersion: "v1", obligations });
    }

    if (body.type === "fire_timers") {
      const asOf = body.asOf || new Date().toISOString();
      const fired = workflowRuntime.fireDueTimers ? await workflowRuntime.fireDueTimers(asOf) : [];
      if (fired.length) {
        await emitWebhook("renewal.window_opened", { asOf, fired });
      }
      return json({ apiVersion: "v1", fired });
    }

    check(false, "Unknown obligations action.");
  }

  // GET /api/v1/analytics/roi
  if (req.method === "GET" && route === "/api/v1/analytics/roi") {
    const baseline = Number(url.searchParams.get("baselineDays")) || 14;
    const roi = computeLegalOpsRoi([...store.documents()], {
      businessUnits: getBusinessUnits(),
      workflowSessions: getWorkflowSessions(),
      memoryStore: getMemory(),
      baselineCycleDays: baseline,
    });
    return json({ apiVersion: "v1", roi });
  }

  // GET /api/v1/provenance
  if (req.method === "GET" && route === "/api/v1/provenance") {
    const ledger = getProvenance();
    const docId = url.searchParams.get("docId") || null;
    if (url.searchParams.get("format") === "markdown") {
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
      return res.end(exportProvenanceMarkdown(ledger, { docId }));
    }
    const verification = verifyProvenanceChain(ledger);
    const entries = docId ? ledger.entries.filter((e) => e.docId === docId) : ledger.entries;
    return json({ apiVersion: "v1", verification, entries });
  }

  // GET /api/v1/webhooks
  if (req.method === "GET" && route === "/api/v1/webhooks") {
    const subs = getWebhooks().map(({ secret, ...pub }) => ({
      ...pub,
      secretHint: `${String(secret || "").slice(0, 6)}…`,
    }));
    return json({
      apiVersion: "v1",
      availableEvents: WEBHOOK_EVENTS,
      subscriptions: subs,
      recentDeliveries: getWebhookDeliveries().slice(-25).reverse(),
    });
  }

  // POST /api/v1/webhooks (owner-only in protected mode)
  if (post && route === "/api/v1/webhooks") {
    store.require(req, store.protectedMode);
    store.authorize(actor, "round");
    const body = await requestBody(req, 32_768);
    let subs = getWebhooks();

    if (body.type === "create" || !body.type) {
      const sub = createWebhookSubscription({
        url: body.url,
        events: body.events,
        secret: body.secret,
        label: body.label,
      });
      subs = [...subs, sub];
      store.writeCollection("webhooks", subs);
      return json({ apiVersion: "v1", subscription: sub });
    }
    if (body.type === "toggle") {
      subs = subs.map((s) => (s.id === body.id ? { ...s, active: Boolean(body.active) } : s));
      store.writeCollection("webhooks", subs);
      return json({ apiVersion: "v1", subscriptions: subs.map(({ secret, ...p }) => p) });
    }
    if (body.type === "test") {
      const event = WEBHOOK_EVENTS.includes(body.event) ? body.event : "review.state_changed";
      const deliveries = await emitWebhook(event, { test: true, triggeredBy: actor.name || "Reviewer" });
      return json({ apiVersion: "v1", deliveries });
    }
    check(false, "Unknown webhook action.");
  }

  return null;
}
