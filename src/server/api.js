// Versioned /api/v1/* REST API & HMAC-SHA256 Signed Lifecycle Webhooks (Layer 6).

import { createHmac, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { lookup as dnsLookup } from "node:dns/promises";
import { isIP } from "node:net";
import { checkConsistency } from "../domain/consistency.js";
import { checkHygiene } from "../domain/hygiene.js";
import { scoreDocumentRisk } from "../domain/risk.js";
import { managesMatter, mayDecide } from "../domain/assignments.js";
import { starterMsa } from "../domain/playbook.js";
import {
  applyStandingLeadDays,
  buildMonthlyCommitments,
  evaluateStandingAlerts,
  readStandingRules,
  reconcileObligations,
  scheduleRenewalWatch,
  STANDING_NOTIFY_ROLES,
  updateObligationStatus,
  validateStandingRule,
} from "../domain/obligations.js";
import { buildCashFlowRollup } from "../domain/cashflow.js";
import { computeLegalOpsRoi } from "../domain/analytics.js";
import { computeUsageDashboard } from "../domain/usage.js";
import { answerReportQuestion } from "../domain/reports.js";
import {
  exportProvenanceJson,
  exportProvenanceMarkdown,
  exportProvenancePdf,
  verifyProvenanceChain,
} from "../domain/provenance.js";
import { assignableAccounts } from "./matter-access.js";
import {
  apiCatalog,
  answerCitedQuestion,
  lifecycleSnapshot,
  playbookSnapshot,
  reviewSnapshot,
} from "./platform.js";
import { MCP_TOOLS } from "./mcp.js";
import { createWorkflowSession, evaluateWorkflowSession } from "../domain/workflows.js";
import { publicIntakeWorkflow } from "../domain/embeds.js";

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

function isMetadataIp(ip) {
  const norm = String(ip || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (norm === "169.254.169.254" || norm.startsWith("169.254.")) return true;
  if (norm.startsWith("::ffff:")) return isMetadataIp(norm.slice(7));
  if (/^::ffff:a9fe:/i.test(norm)) return true;
  return false;
}

export function isPrivateOrReservedIp(ip) {
  const norm = String(ip || "").toLowerCase().replace(/^\[|\]$/g, "").split("%")[0];
  if (!norm) return true;

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:127.0.0.1 or ::ffff:7f00:1)
  if (norm.startsWith("::ffff:")) {
    const rest = norm.slice(7);
    if (isIP(rest) === 4) return isPrivateOrReservedIp(rest);
    const hexMatch = rest.match(/^([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
    if (hexMatch) {
      const hi = parseInt(hexMatch[1], 16);
      const lo = parseInt(hexMatch[2], 16);
      const v4 = `${(hi >> 8) & 255}.${hi & 255}.${(lo >> 8) & 255}.${lo & 255}`;
      return isPrivateOrReservedIp(v4);
    }
    return true;
  }

  const ver = isIP(norm);
  if (ver === 4) {
    const parts = norm.split(".").map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true; // 0.0.0.0/8, 10.0.0.0/8, 127.0.0.0/8
    if (a === 169 && b === 254) return true; // 169.254.0.0/16 link-local / cloud metadata
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16.0.0/12
    if (a === 192 && b === 168) return true; // 192.168.0.0/16
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64.0.0/10 CGNAT
    if (a >= 224) return true; // multicast & reserved
    return false;
  }

  if (ver === 6) {
    if (norm === "::" || norm === "::1") return true;
    if (/^(?:fc|fd|fe[89ab]|ff)/i.test(norm)) return true; // ULA, link-local, multicast
    return false;
  }

  return true;
}

export function isSafeWebhookUrl(rawUrl, { allowPrivate = false } = {}) {
  try {
    const u = new URL(rawUrl);
    if (!["http:", "https:"].includes(u.protocol)) return false;
    const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
    if (!host) return false;
    // Always block cloud metadata & link-local SSRF targets
    if (host === "metadata.google.internal" || host === "metadata.goog" || isMetadataIp(host)) {
      return false;
    }
    // Reject alternate numeric IPv4 encodings (hex 0x7f000001, decimal integer 2130706433, octal 0177.0.0.1)
    if (/^(?:0x[0-9a-f]+|\d+)$/i.test(host) || /^0\d+\./.test(host)) {
      return false;
    }
    if (!allowPrivate) {
      if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local")) {
        return false;
      }
      if (isIP(host) && isPrivateOrReservedIp(host)) {
        return false;
      }
    }
    return true;
  } catch {
    return false;
  }
}

export async function validateResolvedWebhookHost(rawUrl, { allowPrivate = false, lookup = dnsLookup } = {}) {
  if (!isSafeWebhookUrl(rawUrl, { allowPrivate })) {
    throw Object.assign(new Error("Disallowed webhook URL."), { status: 400 });
  }
  const u = new URL(rawUrl);
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (isIP(host)) {
    if (isMetadataIp(host) || (!allowPrivate && isPrivateOrReservedIp(host))) {
      throw Object.assign(new Error("Webhook host resolves to a disallowed IP address."), { status: 400 });
    }
    return [host];
  }
  const records = await lookup(host, { all: true });
  const addrs = (Array.isArray(records) ? records : [records]).map((r) => r?.address || r).filter(Boolean);
  if (!addrs.length) {
    throw Object.assign(new Error("Webhook host could not be resolved."), { status: 400 });
  }
  for (const addr of addrs) {
    if (isMetadataIp(addr) || (!allowPrivate && isPrivateOrReservedIp(addr))) {
      throw Object.assign(new Error(`Webhook host resolved to disallowed IP (${addr}).`), { status: 400 });
    }
  }
  return addrs;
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
  { deliver = null, lookup = dnsLookup, fetchImpl = fetch, nowSec = Math.floor(Date.now() / 1000) } = {},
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
        await validateResolvedWebhookHost(sub.url, { allowPrivate: Boolean(sub.allowPrivate), lookup });
        const res = await fetchImpl(sub.url, {
          method: "POST",
          headers,
          body,
          redirect: "error",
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
  body,
  check,
  json,
  workflowRuntime,
  getBusinessUnits,
  getVendors,
  getWorkspacePolicy = () => ({}),
  getWorkflowSessions,
  getWorkflows,
  saveWorkflowSessions,
  getMemory,
  getObligations,
  getStandingRules = () => readStandingRules(null),
  getProvenance,
  getWebhooks,
  getWebhookDeliveries,
  emitWebhook,
  testWebhook,
  recordProvenance,
  resolvePlaybookFor,
  loadLifecycleContext,
  runReview,
  applyLifecycle,
  loadEsignature,
  applyEsignature,
  loadCrm,
  applyCrm,
  loadCrmWorkspace,
  applyCrmWorkspace,
  answerQuestion,
  aiEnabled = false,
}) {
  const playbookFor = (doc) =>
    (typeof resolvePlaybookFor === "function" ? resolvePlaybookFor(doc, actor) : null) ||
    doc.settings?.playbook ||
    starterMsa();

  // GET /api/v1
  if (req.method === "GET" && (route === "/api/v1" || route === "/api/v1/")) {
    return json(apiCatalog({ mcpTools: MCP_TOOLS }));
  }

  const reviewMatch = route.match(/^\/api\/v1\/contracts\/([^/]+)\/review$/);
  if (reviewMatch) {
    const contractId = decodeURIComponent(reviewMatch[1]);
    check(store.has(contractId), "Contract not found", 404);
    const doc = store.load(contractId);
    if (req.method === "GET") {
      return json(reviewSnapshot(doc, { playbook: playbookFor(doc), aiEnabled }));
    }
    if (post) {
      check(typeof runReview === "function", "Review runner is unavailable.", 500);
      const reviewed = await runReview({ docId: contractId, body: body || {}, actor });
      return json(reviewed);
    }
  }

  const playbookMatch = route.match(/^\/api\/v1\/contracts\/([^/]+)\/playbook$/);
  if (req.method === "GET" && playbookMatch) {
    const contractId = decodeURIComponent(playbookMatch[1]);
    check(store.has(contractId), "Contract not found", 404);
    const doc = store.load(contractId);
    return json(playbookSnapshot(doc, playbookFor(doc), getWorkspacePolicy()));
  }

  const lifecycleMatch = route.match(/^\/api\/v1\/contracts\/([^/]+)\/lifecycle$/);
  if (lifecycleMatch) {
    const contractId = decodeURIComponent(lifecycleMatch[1]);
    check(store.has(contractId), "Contract not found", 404);
    const doc = store.load(contractId);
    const context = typeof loadLifecycleContext === "function" ? loadLifecycleContext(doc) : {};
    if (req.method === "GET") {
      return json(lifecycleSnapshot(doc, context));
    }
    if (post) {
      check(typeof applyLifecycle === "function", "Lifecycle writer is unavailable.", 500);
      await applyLifecycle({ docId: contractId, body: body || {}, actor });
      const next = store.load(contractId);
      const nextContext = typeof loadLifecycleContext === "function" ? loadLifecycleContext(next) : {};
      return json(lifecycleSnapshot(next, nextContext));
    }
  }

  if (route === "/api/v1/crm") {
    if (req.method === "GET") {
      check(typeof loadCrmWorkspace === "function", "CRM reader is unavailable.", 500);
      return json(loadCrmWorkspace());
    }
    if (post) {
      check(typeof applyCrmWorkspace === "function", "CRM writer is unavailable.", 500);
      return json(await applyCrmWorkspace({ body: body || {}, actor }));
    }
  }

  const crmMatch = route.match(/^\/api\/v1\/contracts\/([^/]+)\/crm$/);
  if (crmMatch) {
    const contractId = decodeURIComponent(crmMatch[1]);
    check(store.has(contractId), "Contract not found", 404);
    const doc = store.load(contractId);
    if (req.method === "GET") {
      check(typeof loadCrm === "function", "CRM reader is unavailable.", 500);
      return json(loadCrm(doc));
    }
    if (post) {
      check(typeof applyCrm === "function", "CRM writer is unavailable.", 500);
      return json(await applyCrm({ docId: contractId, body: body || {}, actor }));
    }
  }

  const esignatureMatch = route.match(/^\/api\/v1\/contracts\/([^/]+)\/esignature$/);
  if (esignatureMatch) {
    const contractId = decodeURIComponent(esignatureMatch[1]);
    check(store.has(contractId), "Contract not found", 404);
    const doc = store.load(contractId);
    if (req.method === "GET") {
      check(typeof loadEsignature === "function", "Signature envelope reader is unavailable.", 500);
      return json(loadEsignature(doc));
    }
    if (post) {
      check(typeof applyEsignature === "function", "Signature envelope writer is unavailable.", 500);
      return json(await applyEsignature({ docId: contractId, body: body || {}, actor }));
    }
  }

  if (post && route === "/api/v1/qa") {
    check(typeof answerQuestion === "function", "Cited Q&A is unavailable.", 500);
    const answered = await answerQuestion({ body: body || {}, actor });
    return json(answered);
  }

  if (route === "/api/v1/intake") {
    check(typeof getWorkflows === "function", "Intake is unavailable.", 500);
    const workflows = getWorkflows();
    if (req.method === "GET") {
      return json({
        apiVersion: "v1",
        workflows: workflows.map(publicIntakeWorkflow),
      });
    }
    if (post) {
      store.authorize(actor, "import");
      const workflowId = typeof body?.workflowId === "string" && body.workflowId.trim()
        ? body.workflowId.trim()
        : "wf-mutual-nda";
      const workflow = workflows.find((row) => row.id === workflowId);
      check(workflow, "Workflow not found.", 404);
      const answers = body?.answers ?? body?.variables ?? {};
      check(answers && typeof answers === "object" && !Array.isArray(answers), "Provide intake answers as an object.");
      const evaluation = evaluateWorkflowSession(workflow, answers, { globalPolicy: getWorkspacePolicy() });
      if (body?.confirmed !== true) {
        return json({
          apiVersion: "v1",
          confirmed: false,
          created: false,
          workflowId: workflow.id,
          status: evaluation.status,
          missingVariables: evaluation.missingVariables,
          deflection: evaluation.deflection,
          session: null,
        });
      }
      check(
        !evaluation.missingVariables.length,
        `Add ${evaluation.missingVariables.join(", ")} before confirming.`,
      );
      check(typeof saveWorkflowSessions === "function", "Intake writer is unavailable.", 500);
      const session = createWorkflowSession(workflow, answers, {
        createdBy: actor?.name || "Alex Morgan",
        draft: true,
        globalPolicy: getWorkspacePolicy(),
      });
      const sessions = typeof getWorkflowSessions === "function" ? getWorkflowSessions() : [];
      saveWorkflowSessions([session, ...sessions]);
      store.log(actor, `Saved embed intake ${session.id}`);
      return json({
        apiVersion: "v1",
        confirmed: true,
        created: true,
        workflowId: workflow.id,
        status: session.status,
        missingVariables: session.missingVariables,
        deflection: session.deflection,
        session: {
          id: session.id,
          status: session.status,
          continuationUrl: session.continuationUrl,
        },
      });
    }
  }

  // GET /api/v1/contracts
  if (req.method === "GET" && route === "/api/v1/contracts") {
    const docs = [...store.documents()];
    return json({
      apiVersion: "v1",
      count: docs.length,
      contracts: docs.map((d) => {
        const risk = scoreDocumentRisk(d, { playbook: d.settings?.playbook || starterMsa(), policy: getWorkspacePolicy() });
        return {
          id: d.id,
          title: d.title,
          matter: d.matter,
          revision: d.revision,
          businessUnitId: d.businessUnitId || null,
          vendorId: d.vendorId || null,
          lifecycleState: d.lifecycle?.state || "draft",
          ballInCourt: d.lifecycle?.ballInCourt || "internal",
          overallRiskScore: risk.overallScore,
          contractValueUsd: risk.dealMetrics.contractValueUsd,
          contractValueSource: risk.dealMetrics.contractValueSource,
          updatedAt: d.updatedAt || d.versions?.at(-1)?.createdAt || null,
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
    const risk = scoreDocumentRisk(doc, { playbook: doc.settings?.playbook || starterMsa(), policy: getWorkspacePolicy() });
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
    const contextId = url.searchParams.get("contextId");
    if (docId && store.protectedMode) check(store.has(docId), "Document not found", 404);
    const all = getObligations();
    const filtered = docId ? all.filter((o) => o.docId === docId) : all;
    const standingRules = getStandingRules();
    const alerts = evaluateStandingAlerts(filtered, standingRules);
    const commitments = buildMonthlyCommitments(filtered);
    const cashFlow = buildCashFlowRollup([...store.documents()], { docId: docId || undefined });
    return json({
      apiVersion: "v1",
      obligations: filtered,
      ...(contextId && { canExtract: store.has(contextId) && managesMatter(actor, store.load(contextId).ownerUsername) }),
      ...(docId && store.protectedMode && actor.role === "owner" && { accounts: assignableAccounts(store, docId) }),
      alerts,
      standingRules,
      notifyRoles: STANDING_NOTIFY_ROLES,
      canEditStandingRules: !store.protectedMode || actor?.role === "owner",
      monthlyCommitments: commitments,
      cashFlow,
    });
  }

  // POST /api/v1/obligations (extract, update status, fire due timers)
  if (post && route === "/api/v1/obligations") {
    if (body.type === "save_rule" || body.type === "delete_rule") {
      store.require(req, true);
      const current = getStandingRules();
      let standingRules;
      if (body.type === "delete_rule") {
        check(typeof body.ruleId === "string" && body.ruleId, "Choose a standing rule to remove.");
        check(current.some((rule) => rule.id === body.ruleId), "Standing rule not found.", 404);
        standingRules = current.filter((rule) => rule.id !== body.ruleId);
      } else {
        const rule = validateStandingRule(body.rule || body);
        const idx = current.findIndex((item) => item.id === rule.id);
        standingRules = idx >= 0 ? current.map((item, i) => (i === idx ? rule : item)) : [...current, rule];
      }
      store.writeCollection("standing-rules", standingRules);
      const obligations = applyStandingLeadDays(getObligations(), standingRules);
      store.writeCollection("obligations", obligations);
      const watches = [];
      const byDoc = new Map();
      for (const item of obligations) {
        if (!byDoc.has(item.docId)) byDoc.set(item.docId, []);
        byDoc.get(item.docId).push(item);
      }
      for (const [docId, items] of byDoc) {
        if (!store.has(docId)) continue;
        watches.push(await scheduleRenewalWatch(workflowRuntime, store.load(docId), items));
      }
      recordProvenance({
        docId: null,
        eventType: body.type === "delete_rule" ? "standing_rules.deleted" : "standing_rules.saved",
        actor: actor.username || actor.name || "Owner",
        outputSummary:
          body.type === "delete_rule"
            ? `Removed standing alert rule ${body.ruleId}.`
            : `Saved standing alert rule ${(body.rule || body).name || (body.rule || body).id}.`,
      });
      return json({
        apiVersion: "v1",
        standingRules,
        alerts: evaluateStandingAlerts(obligations, standingRules),
        monthlyCommitments: buildMonthlyCommitments(obligations),
        cashFlow: buildCashFlowRollup([...store.documents()]),
        watches: watches.filter(Boolean),
      });
    }

    store.authorize(store.require(req), "round");
    let obligations = getObligations();
    const standingRules = getStandingRules();

    if (body.type === "extract" || !body.type) {
      const targetDocId = body.docId || url.searchParams.get("id") || "sample";
      check(store.has(targetDocId), "Document not found", 404);
      const doc = store.load(targetDocId);
      check(managesMatter(actor, doc.ownerUsername), "Only the matter or workspace owner can extract obligations.", 403);
      const { extracted, obligations: merged } = reconcileObligations(doc, obligations, { standingRules });
      const scheduled = applyStandingLeadDays(merged, standingRules);
      store.writeCollection("obligations", scheduled);
      const watch = await scheduleRenewalWatch(
        workflowRuntime,
        doc,
        scheduled.filter((item) => item.docId === doc.id),
      );
      recordProvenance({
        docId: doc.id,
        eventType: "obligations.extracted",
        actor: actor.username || actor.name || "Reviewer",
        outputSummary: `Extracted ${extracted.length} obligation(s) and scheduled ${watch?.scheduledTimers?.length || 0} durable timer(s).`,
        citations: extracted.filter((e) => e.citation),
      });
      return json({
        apiVersion: "v1",
        extracted: scheduled.filter((item) => item.docId === doc.id),
        watch,
        alerts: evaluateStandingAlerts(scheduled, standingRules),
        standingRules,
        monthlyCommitments: buildMonthlyCommitments(scheduled),
        cashFlow: buildCashFlowRollup([...store.documents()]),
      });
    }

    if (body.type === "update") {
      if (store.protectedMode) {
        const item = obligations.find((o) => o.id === body.obligationId);
        check(item, "Obligation not found.", 404);
        check(!Object.hasOwn(body, "owner") && !Object.hasOwn(body, "ownerUsername"),
          "Use account assignments to change an obligation owner.", 403);
        check(mayDecide(actor, item.ownerUsername), "Only the assigned account can update this obligation.", 403);
      }
      obligations = updateObligationStatus(obligations, body.obligationId, {
        status: body.status,
        owner: body.owner,
        note: body.note,
        paymentStartDate: body.paymentStartDate,
        dueDate: body.dueDate,
        actor: actor.username || actor.name || "Reviewer",
      });
      const { docId } = obligations.find((o) => o.id === body.obligationId);
      const doc = store.load(docId);
      const scheduled = applyStandingLeadDays(obligations, standingRules);
      store.writeCollection("obligations", scheduled);
      await scheduleRenewalWatch(workflowRuntime, doc, scheduled.filter((o) => o.docId === docId));
      return json({ apiVersion: "v1", obligations: scheduled });
    }

    if (body.type === "fire_timers") {
      store.require(req, store.protectedMode);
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
      globalPolicy: getWorkspacePolicy(),
      memoryStore: getMemory(),
      baselineCycleDays: baseline,
    });
    return json({ apiVersion: "v1", roi });
  }

  // GET/POST /api/v1/analytics/reports
  if (route === "/api/v1/analytics/reports" && (req.method === "GET" || post)) {
    const question = post ? body?.question : url.searchParams.get("question");
    const report = answerReportQuestion(question, {
      docs: [...store.documents()],
      businessUnits: getBusinessUnits(),
      vendors: getVendors(),
      obligations: getObligations(),
    });
    if (url.searchParams.get("format") === "csv") {
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="quill-report.csv"',
      });
      return res.end(report.csv);
    }
    return json({ apiVersion: "v1", report });
  }

  // GET /api/v1/analytics/usage
  if (req.method === "GET" && route === "/api/v1/analytics/usage") {
    const usageLogAvailable = !store.protectedMode || actor?.role === "owner";
    const usage = computeUsageDashboard([...store.documents()], {
      usageLog: usageLogAvailable ? store.readUsage() : [],
      workflowSessions: getWorkflowSessions(),
      businessUnits: getBusinessUnits(),
    });
    return json({
      apiVersion: "v1",
      usage: { ...usage, usageLogAvailable, usageLog: usageLogAvailable ? usage.usageLog : [] },
    });
  }

  // GET /api/v1/provenance
  if (req.method === "GET" && route === "/api/v1/provenance") {
    const ledger = getProvenance();
    const docId = url.searchParams.get("docId") || null;
    if (url.searchParams.get("format") === "markdown") {
      res.writeHead(200, { "Content-Type": "text/markdown; charset=utf-8" });
      return res.end(exportProvenanceMarkdown(ledger, { docId }));
    }
    if (url.searchParams.get("format") === "json") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="quill-provenance${docId ? `-${docId}` : ""}.json"`,
      });
      return res.end(JSON.stringify(exportProvenanceJson(ledger, { docId }), null, 2));
    }
    if (url.searchParams.get("format") === "pdf") {
      const pdf = exportProvenancePdf(ledger, { docId });
      res.writeHead(200, {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="quill-provenance${docId ? `-${docId}` : ""}.pdf"`,
      });
      return res.end(pdf);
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
      const deliveries = await testWebhook(event, { test: true, triggeredBy: actor.name || "Reviewer" });
      return json({ apiVersion: "v1", deliveries });
    }
    check(false, "Unknown webhook action.");
  }

  return null;
}
