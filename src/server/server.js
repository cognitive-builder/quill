import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createInterface } from "node:readline/promises";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { check, Workspace } from "./access.js";
import { includeSampleInDemoMatrix, seedDemoWorkspace } from "./demo.js";
import { assistant, citationView, forgetAssistantDocument } from "./assistant.js";
import { handbookPayload } from "./handbook.js";
import {
  assignableAccounts,
  approvalRuntimeInfo,
  checkEmailApprovalAccess,
  checkMatterRoute,
  installMatterAccess,
  matterPermissions,
  recheckMatterAccess,
  withMatterAccess,
} from "./matter-access.js";
import { inbox, processNotifications } from "./notifications.js";
import { create, view, update } from "./state.js";
import { assistBrief } from "../domain/brief.js";
import { checkConsistency } from "../domain/consistency.js";
import { buildScopeDisclosure, checkHygiene } from "../domain/hygiene.js";
import { confirmedIntakeDoc, extractIntake } from "../domain/intake.js";
import { readDocx } from "../domain/docx.js";
import {
  buildSurfacesView,
  chatCredentialsConfigured,
  confirmApprovalCard,
  confirmDraftReply,
  createDraftReply,
  exampleFileName,
  mailboxCredentialsConfigured,
  markIngested,
  prepareApprovalCard,
  readSurfaces,
  requireConnectedItem,
  saveDraftReply,
  setConnection,
  wrapApprovalCard,
} from "../domain/surfaces.js";
import { buildVendorMatterRecord } from "../domain/vendor-record.js";
import { defaultPdfOcr } from "../domain/ocr.js";
import { readPdf } from "../domain/pdf.js";
import { hiddenRedlines } from "../domain/rounds.js";
import {
  finishApprovalRouter,
  firstPassPaceMs,
  runFirstPassTrace,
} from "../domain/firstpass.js";
import { buildPreflightProof, composeCoverEmail } from "../domain/handoff.js";
import { acceptedPrecedent } from "../domain/inspector.js";
import { PRECEDENT_LABEL } from "../domain/precedent.js";
import { extractDealMetrics, scoreDocumentRisk } from "../domain/risk.js";
import {
  matchVendorForDoc,
  resolveEffectivePolicy,
  seedBusinessUnits,
  seedVendors,
  validateBusinessUnit,
  validateVendorProfile,
} from "../domain/vendors.js";
import {
  policyStatements,
  readWorkspacePolicy,
  validateWorkspacePolicy,
} from "../domain/workspace-policy.js";
import { checkActivationGate, currentlyWithLabel, isOpenApproval, normalizeLifecycle, transitionLifecycle } from "../domain/lifecycle.js";
import { draftingPayload, draftingPeople } from "../domain/drafting.js";
import {
  applyApprovalDecision,
  buildApproverBoard,
  buildApproverHolders,
  recordedEmailLinkDecisions,
  scopedDeviationCards,
  dependencyLabel,
  waitingLabel,
  assignedElapsed,
  decisionRecordLabel,
  evaluateApprovals,
  mintEmailApprovalToken,
  nudgeApprovalStep,
  verifyEmailApprovalToken,
} from "../domain/approvals.js";
import { approvalWorkflow, createWorkflowRuntime, syncApprovalWorkflow } from "./workflow-runtime.js";
import {
  createWorkflowSession,
  pushSessionToWorkflow,
  seedWorkflows,
  updateWorkflowSession,
  validateWorkflowTemplate,
} from "../domain/workflows.js";
import {
  confirmBlueprintAutofill,
  proposeBlueprintAutofill,
  seedBlueprints,
  validateBlueprint,
} from "../domain/blueprints.js";
import { generatePacket, lintTemplate, textToClauses } from "../domain/assembly.js";
import { confirmReverseTag, proposeReverseTag } from "../domain/reverse-tag.js";
import {
  applyCitedAiTriage,
  applyPacketDecision,
  buildFrontDoorView,
  DEFAULT_TRIAGE_RULES,
  evaluateTriage,
  mergeFrontDoorPackets,
  normalizePacket,
  seedFrontDoorPackets,
} from "../domain/front-door.js";
import {
  addMatrixColumn,
  auditMatrixCell,
  createMatrix,
  DEFAULT_MATRIX_COLUMNS,
  exportMatrixCsv,
  exportMatrixXlsx,
  matrixVisibleTo,
  rerunMatrix,
  rerunMatrixCell,
  shareMatrix,
} from "../domain/matrix.js";
import {
  buildFamilyTree,
  createFamily,
  inferDocType,
  linkFamilyMember,
  resolveFamilyPrecedence,
  reviewFamilyContext,
  unlinkFamilyMember,
} from "../domain/families.js";
import {
  buildHorizonBrief,
  buildPortfolioRiskMap,
  searchRepository,
} from "../domain/portfolio.js";
import {
  answerRepositoryQuestion,
  demoMatterTags,
  normalizeMatterTags,
  parseSearchFilters,
  removeSearchView,
  searchWorkspace,
  upsertSearchView,
} from "../domain/repository.js";
import {
  attachMemoryCitations,
  createMemoryStore,
  createPlaybookCatalog,
  decidePlaybookProposal,
  editMemoryDecision,
  generateWeeklyPlaybookGapReport,
  inspectMemory,
  playbookReleasesForLibrary,
  proposePlaybookUpdate,
  recordNegotiationOutcome,
  resetCounterpartyMemory,
  replaceMatterDecisions,
  syncMemoryFromWorkspace,
  upsertCounterpartyProfile,
  workspacePlaybook,
} from "../domain/memory.js";
import { runDealDeskCopilot } from "../domain/agent.js";
import {
  draftApproveAndSend,
  readSpecialistCatalog,
  rememberRun,
  runSpecialistReview,
  takeOverBrief,
  validateSpecialist,
} from "../domain/specialists.js";
import { managesMatter, mayDecide } from "../domain/assignments.js";
import {
  COLLABORATION_COLLECTION,
  assignCollaborator,
  decodeGuestUpload,
  emptyCollaboration,
  guestUploadFile,
  guestView,
  mintGuestLink,
  normalizeCollaboration,
  publicCollaboration,
  recordGuestSignoff,
  recordGuestUpload,
  removeCollaborator,
  revokeGuestLink,
  verifyGuestToken,
} from "../domain/collaboration.js";
import {
  SIGNATURE_COLLECTION,
  envelopeSnapshot,
  issueEnvelope,
  prepareEnvelope,
} from "../domain/esignature.js";
import {
  CRM_COLLECTION,
  connectCrm,
  crmMatterSnapshot,
  crmWorkspaceSnapshot,
  disconnectCrm,
  pullRecordedDealFields,
  readCrmState,
  seedCrmRecords,
  writeBackCrm,
} from "../domain/crm.js";
import { applyStandingLeadDays, readStandingRules, reconcileObligations, scheduleRenewalWatch } from "../domain/obligations.js";
import {
  appendProvenanceEntry,
  createProvenanceLedger,
  exportProvenanceJson,
  exportProvenancePdf,
  firstPassProvenanceEntry,
  humanDecisionProvenanceEntry,
  matterProvenanceView,
  playbookProvenance,
  verifiedSpansFromDoc,
} from "../domain/provenance.js";
import { dispatchWebhookEvent, handleV1Api } from "./api.js";
import { createMcpServer } from "./mcp.js";
import { answerCitedQuestion, reviewSnapshot } from "./platform.js";
import { loadHandbook } from "./handbook.js";
import {
  applyProjectSettings,
  PROJECT_LIMITS,
  publicProject,
  stripProjectRuntime,
  validateAttachment,
  validateProject,
} from "../domain/projects.js";
import {
  activePlaybook,
  collectCommentDraft,
  collectRedlineAi,
  collectRewriteAi,
  summarizeRedlines,
} from "../domain/redlines.js";
import {
  collectPlaybookDraft,
  collectPlaybookFindings,
  computePlaybookHistory,
  computePlaybookScorecard,
  playbookList,
  playbookVisibleTo,
  resolvePlaybook,
  starterPlaybooks,
} from "../domain/playbook.js";
import { decorateLibraryBook, importPlaybook, readPlaybookUpload } from "../domain/playbook-import.js";
import {
  briefSystem,
  CLAUSE_REWRITE_VERSION,
  COVER_EMAIL_VERSION,
  coverEmailSystem,
  FIRST_PASS_VERSION,
  PLAYBOOK_GENERATE_VERSION,
  PROMPT_VERSION,
  REDLINE_REVIEW_VERSION,
} from "../domain/prompts.js";
import {
  briefSchema,
  clauseRewriteSchema,
  commentDraftSchema,
  complete,
  coverEmailSchema,
  DEFAULT_AI_TIMEOUT_MS,
  playbookGenerateSchema,
  playbookRunSchema,
  providerLabel,
  redact,
  redlineReviewSchema,
  resolveProvider,
} from "../domain/model.js";

function broadcast(set) {
  const names = Array.from(set, (c) => c.name);
  for (const { res } of set) res.write(`event: presence\ndata: ${JSON.stringify(names)}\n\n`);
}
const types = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css",
  woff2: "font/woff2",
  woff: "font/woff",
  xml: "application/xml",
  png: "image/png",
  svg: "image/svg+xml",
};
const documentReads = new Set([
  "/api/events", "/api/doc", "/api/version", "/api/consistency", "/api/hygiene",
  "/api/risk", "/api/lifecycle", "/api/approvals", "/api/provenance", "/api/drafting",
]);

// Receive and validate the complete request before checking out a database
// client. Large imports must not raise the limit for unrelated endpoints.
const bodyLimits = {
  "/api/login": 4096, "/api/logout": 4096, "/api/access": 4096, "/api/ai": 4096,
  "/api/assignments": 4096, "/api/notifications": 4096,
  "/api/assist": 8192, "/api/comment-draft": 8192, "/api/approvals/email": 16_384,
  "/api/guest": 2_200_000, "/api/collaboration": 16_384, "/api/esignature": 16_384, "/api/crm": 16_384,
  "/api/business-units": 32_768, "/api/workspace-policy": 8_192, "/api/portfolio/qa": 32_768, "/api/v1/webhooks": 32_768,
  "/api/cover-email": 64_000, "/api/workflows/lint": 100_000, "/api/specialists": 32_768,
  "/api/search/views": 8_192, "/api/search/tags": 4_096,
  "/api/families": 128_000, "/api/memory": 128_000,
  "/api/workflows": 200_000, "/api/workflows/sessions": 200_000, "/api/workflows/sessions/update": 200_000,
  "/api/workflows/reverse-tag": 28_000_000, "/api/workflows/reverse-tag/save": 200_000,
  "/api/blueprints": 200_000, "/api/blueprints/autofill": 28_000_000, "/api/blueprints/confirm": 200_000,
  "/api/front-door": 64_000, "/api/surfaces": 64_000,
  "/api/playbooks/generate": 200_000, "/api/playbooks/import": 28_000_000, "/api/projects": 200_000,
  "/api/mcp": 262_144, "/mcp": 262_144, "/api/matrix": 512_000,
  "/api/action": 8_000_000, "/api/first-pass": 8_000_000, "/api/import-pdf": 28_000_000,
  "/api/extract-intake": 28_000_000, "/api/confirm-intake": 8_000_000,
};
async function requestBody(req, route) {
  const limit = bodyLimits[route] ?? 65_536;
  check(
    req.headers["content-type"]?.split(";")[0] === "application/json",
    "Use this workspace to make changes.",
    403,
  );
  const chunks = [];
  let n = 0;
  for await (const chunk of req) {
    n += chunk.length;
    check(n <= limit, "Request too large.", 413);
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks));
  } catch {
    check(false, "Invalid JSON request.");
  }
  check(body && typeof body === "object", "Invalid request.");
  return body;
}

function requestCatalog(url) {
  const route = url.pathname;
  if (["/api/session", "/api/login", "/api/logout"].includes(route)) return { recordsOnly: [] };
  if (["/api/list", "/api/policies", "/api/playbooks"].includes(route)) return { indexOnly: true };
  if (["/api/doc", "/api/version", "/api/events", "/api/consistency", "/api/hygiene", "/api/provenance"].includes(route)) {
    return { documentId: url.searchParams.get("id") || "sample" };
  }
  return {
    includeObligations: route.startsWith("/api/v1/contracts/") ||
      ["/api/notifications", "/api/v1/obligations", "/api/assignments",
      "/api/matter-access", "/api/access", "/api/lifecycle", "/api/esignature", "/api/crm", "/api/portfolio",
      "/api/search", "/api/search/views", "/api/portfolio/qa"].includes(route),
  };
}

export async function openHandler(options) {
  if (!options.databaseUrl) {
    const serve = createHandler(options);
    await serve.ready;
    return serve;
  }
  const { openPostgres } = await import("./postgres.js");
  return openPostgres(options, async (store) => {
    const serve = createHandler({ ...options, store });
    await serve.ready;
    await store.storage.tx.runtime.fireDueTimers(new Date().toISOString());
    await processNotifications(store.storage.tx.client, store.storage.tenantId, store);
    return serve;
  });
}

export function createHandler(options) {
  const store = installMatterAccess(options.store || new Workspace(options));
  const storage = store.storage;
  check(!options.databaseUrl || storage, "Use openHandler for PostgreSQL workspaces.");
  const clients = new Map();
  const env = options.env || process.env;
  const localRuntime = !storage && createWorkflowRuntime({
    kind: options.workflowRuntime || env.QUILL_WORKFLOW_RUNTIME || "local",
    folder: store.folder,
    cipherKey: store.workflowJournalKey(),
    aad: store.id ? `${store.id}/workflows-journal` : null,
    ...(options.workflowOptions || {}),
  });
  let emailApprovalFailures = [];
  // Defaults are read-only until the first edit. Reading them must not stage
  // a write before asynchronous assembly or provider work.
  const getWorkspacePolicy = () => readWorkspacePolicy(store.readCollection("workspace-policy", {}));
  const getBusinessUnits = () => store.readCollection("business-units", seedBusinessUnits);
  const getVendors = () => store.readCollection("vendors", seedVendors);
  const getWorkflows = () => store.readCollection("workflows", seedWorkflows);
  const getBlueprints = () => store.readCollection("blueprints", seedBlueprints);
  const getPlaybookCatalog = () => store.readCollection("playbook-releases", createPlaybookCatalog);
  const savedPlaybooks = (settings, actor) => {
    const saved =
      typeof settings?.playbookId === "string" && !settings.playbookId.startsWith("starter:")
        ? [...store.savedPolicies()].filter((item) => !actor || playbookVisibleTo(item, actor))
        : [];
    const id = settings?.playbookId || "starter:msa";
    const released = workspacePlaybook(getPlaybookCatalog(), id);
    if (released) saved.push({ id: released.id || id, name: released.name, version: released.version, playbook: released });
    return saved;
  };
  const visibleDoc = (doc, actor) => {
    if (!doc?.policies) return doc;
    return {
      ...doc,
      policies: doc.policies.filter((policy) => !policy.playbook || playbookVisibleTo(policy, actor)),
    };
  };
  function approvalInputs(doc) {
    const settings = doc.settings || {};
    const businessUnit = getBusinessUnits().find((b) => b.id === doc.businessUnitId) || null;
    const vendor = matchVendorForDoc(doc, getVendors());
    const vendorSource = !vendor ? null : vendor.id === doc.vendorId ? "recorded" : "inferred";
    return {
      businessUnit,
      vendor,
      vendorSource,
      verifiedMetadata: Boolean(businessUnit && vendorSource === "recorded"),
      playbook: resolvePlaybook(settings, savedPlaybooks(settings)),
      accounts: assignableAccounts(store, doc.id),
      existingSteps: doc.approvals || [],
      now: new Date(store.now()).toISOString(),
      globalPolicy: getWorkspacePolicy(),
    };
  }
  function savedApproval(doc, steps, stepId) {
    check(doc.approvals?.some((s) => s.id === stepId), "Approval step not found.", 404);
    const step = steps.find((s) => s.id === stepId);
    check(step && step.status !== "superseded", "This approval step has been superseded.", 409);
    return step;
  }
  function setApprovals(doc, steps) {
    doc.approvals = steps;
    if (doc.lifecycle?.activationGate) doc.lifecycle.activationGate.approvalsComplete = !steps.some(isOpenApproval);
  }
  const getWorkflowSessions = () => store.readCollection("workflow-sessions", []);
  const getFrontDoorPackets = () => {
    const stored = store.readCollection("front-door-packets", null);
    if (Array.isArray(stored)) return stored;
    return store.readCollection("demo-seed", null) ? seedFrontDoorPackets(new Date(store.now())) : [];
  };
  const examplesDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../examples");
  const getSurfaces = () => readSurfaces(store.readCollection("surfaces", null), {
    demo: Boolean(store.readCollection("demo-seed", null)),
    now: new Date(store.now()),
  });
  const surfacesView = () => buildSurfacesView(getSurfaces(), {
    docs: [...store.documents()],
    env,
    aiEnabled: store.aiEnabled() && Boolean(provider),
  });
  const readSurfaceBytes = (item) => {
    const name = exampleFileName(item);
    const file = path.join(examplesDir, name);
    check(file.startsWith(examplesDir + path.sep), "Choose a PDF or DOCX file.");
    check(fs.existsSync(file), "That file is not available in this workspace.");
    return fs.readFileSync(file);
  };
  const frontDoorView = () => buildFrontDoorView({
    packets: getFrontDoorPackets(),
    sessions: getWorkflowSessions(),
    docs: [...store.documents()],
    rules: DEFAULT_TRIAGE_RULES,
    aiAvailable: store.aiEnabled() && Boolean(provider),
  });
  const getMatrices = () => store.readCollection("matrices", []);
  const getFamilies = () => store.readCollection("families", []);
  const getMemory = () => store.readCollection("memory", createMemoryStore);
  const persistMemory = (docs = [...store.documents()]) => {
    const next = syncMemoryFromWorkspace(getMemory(), docs, { now: new Date(store.now()) });
    store.writeCollection("memory", next);
    return next;
  };
  const memoryForRead = () => {
    try {
      return persistMemory();
    } catch {
      return syncMemoryFromWorkspace(getMemory(), [...store.documents()], { now: new Date(store.now()) });
    }
  };
  const getObligations = () => store.readCollection("obligations", []);
  const getStandingRules = () => readStandingRules(store.readCollection("standing-rules", null));
  const getSpecialists = () => readSpecialistCatalog(store.readCollection("specialists", null));
  const getSpecialistRuns = () => store.readCollection("specialist-runs", []);
  const getSearchViews = () => store.readCollection("search-views", []);
  // Reading provenance must not initialize the ledger. Document-scoped
  // PostgreSQL catalogs can load the collection, but they cannot write it.
  const getProvenance = () => store.readCollection("provenance", createProvenanceLedger);
  const getWebhooks = () => store.readCollection("webhooks", []);
  const getWebhookDeliveries = () => store.readCollection("webhook-deliveries", []);
  const getCrmState = () => readCrmState(store.readCollection(CRM_COLLECTION, null));
  const saveCrmState = (state) => {
    store.writeCollection(CRM_COLLECTION, state);
    return state;
  };
  const workspaceDocs = () => [...store.documents()];
  const ensureCrmRecords = (state = getCrmState()) => {
    const current = readCrmState(state);
    const seeded = seedCrmRecords(workspaceDocs(), getVendors());
    return { ...current, records: { ...seeded, ...current.records } };
  };
  const recordProvenance = (entry) => {
    const next = appendProvenanceEntry(getProvenance(), entry);
    store.writeCollection("provenance", next);
    return next;
  };
  const aiModel = () => (store.aiEnabled() && provider ? providerLabel(provider) : "deterministic");
  const alreadyRecorded = (docId, eventType, revision) =>
    getProvenance().entries.some(
      (entry) => entry.docId === docId && entry.eventType === eventType && entry.metadata?.revision === revision,
    );
  const recordFirstPass = (doc, actor, extra = {}) => {
    const enabled = store.aiEnabled() && Boolean(provider);
    recordProvenance(
      firstPassProvenanceEntry(doc, {
        actor,
        model: enabled ? providerLabel(provider) : "deterministic",
        promptVersion: enabled ? FIRST_PASS_VERSION : null,
        aiEnabled: enabled,
        ...extra,
      }),
    );
    if (enabled && (doc.rules || []).some((rule) => rule.source === "ai")) {
      const spans = verifiedSpansFromDoc(doc).filter((span) => span.source === "ai");
      recordProvenance({
        docId: doc.id,
        eventType: "first_pass.ai",
        actor,
        model: providerLabel(provider),
        promptVersion: FIRST_PASS_VERSION,
        outputSummary: `Cited AI added ${spans.length} verified finding${spans.length === 1 ? "" : "s"}.`,
        citations: spans,
        metadata: {
          governed: true,
          ...playbookProvenance(doc),
          verifiedSpans: spans,
          aiEnabled: true,
        },
      });
    }
  };
  async function runMatterReview(user, docId, body = {}) {
    store.authorize(user, "run");
    check(store.has(docId), "Document not found", 404);
    const current = store.load(docId);
    const expectedRevision = body.expectedRevision ?? current.revision;
    check(
      expectedRevision === current.revision,
      "Another reviewer updated this document. Check the changes and retry.",
      409,
    );
    const pulledCurrent = pullCrmBeforeFirstPass(docId);
    const playbook = playbookFor({ ...pulledCurrent, settings: { ...(pulledCurrent.settings || {}), ...(body.settings || {}) } }, user);
    const linked = loadLinkedProject(docId);
    const settings = applyProjectSettings(
      {
        ...(pulledCurrent.settings || {}),
        ...(body.settings || {}),
        playbook,
        playbookId: body.settings?.playbookId || pulledCurrent.settings?.playbookId || playbook.id,
        playbookVersion: playbook.version,
        workspacePolicy: resolveEffectivePolicy(
          getWorkspacePolicy(),
          getBusinessUnits().find((b) => b.id === pulledCurrent.businessUnitId) || null,
        ),
      },
      linked.project,
      linked.attachments,
    );
    const enabled = store.aiEnabled() && Boolean(provider);
    const traced = await runFirstPassTrace(pulledCurrent, { type: "run", settings, ...(body.ruleId && { ruleId: body.ruleId }) }, {
      enabled,
      paceMs: 0,
      attachments: linked.attachments,
      playbook,
      complete: enabled
        ? (request) => complete(provider, request, { timeoutMs, secrets })
        : undefined,
      collectPlaybook: () =>
        collectPlaybookFindings(pulledCurrent, playbook, settings, {
          enabled,
          complete: enabled
            ? (request) => complete(provider, { ...request, schema: playbookRunSchema }, { timeoutMs, secrets })
            : undefined,
        }),
    });
    if (enabled) rememberUsage(user, "AI first pass", docId, FIRST_PASS_VERSION);
    let doc = update(
      store.load(docId),
      {
        type: "run",
        expectedRevision,
        settings,
        aiFindings: traced.aiFindings || [],
        playbookFindings: traced.playbookFindings || [],
        firstPassStages: traced.stages || [],
        ...(body.ruleId && { ruleId: body.ruleId }),
      },
      user.name || body.author || "Alex Morgan",
      user.role,
    );
    if (doc.settings) {
      const project = store.projectForReview(doc.id);
      doc.settings = stripProjectRuntime(doc.settings);
      if (project) doc.settings.projectId = project.id;
      else delete doc.settings.projectId;
    }
    if (doc.approvals?.length || ["approval", "ready_for_signature", "out_for_signature", "signed", "signature"].includes(doc.lifecycle?.state)) {
      await refreshMatterApprovals(doc, evaluateApprovals(doc, approvalInputs(doc)));
    }
    const finished = await finishApprovalRouter(doc, {
      paceMs: 0,
      stages: traced.stages || [],
    });
    doc.firstPassTrace = {
      stages: finished.stages,
      completedAt: new Date().toISOString(),
      aiEnabled: enabled,
    };
    doc.scopeDisclosure = buildScopeDisclosure(doc, {
      aiEnabled: enabled,
      promptVersion: enabled ? FIRST_PASS_VERSION : null,
      attachments: linked.attachments,
    });
    save(doc);
    store.log(user, `run · v${doc.revision}`, doc.id);
    recordFirstPass(doc, user.name || body.author || "Alex Morgan");
    try {
      store.writeCollection("memory", replaceMatterDecisions(getMemory(), store.load(doc.id)));
    } catch {
      // Keep the recorded review even if memory cannot be rewritten.
    }
    return {
      ...reviewSnapshot(store.load(doc.id), {
        playbook,
        aiEnabled: enabled,
        attachments: linked.attachments,
      }),
      promptVersion: enabled ? FIRST_PASS_VERSION : null,
      ...(traced.aiError ? { aiError: traced.aiError } : {}),
    };
  }
  async function applyMatterLifecycle(user, docId, body = {}) {
    store.authorize(user, "round");
    check(store.has(docId), "Document not found", 404);
    let doc = store.load(docId);
    check(managesMatter(user, doc.ownerUsername), "Only the matter or workspace owner can update the lifecycle.", 403);
    if (body.businessUnitId !== undefined) doc = { ...doc, businessUnitId: body.businessUnitId || null };
    if (body.vendorId !== undefined) doc = { ...doc, vendorId: body.vendorId || null };
    if (body.tags !== undefined) doc = { ...doc, tags: normalizeMatterTags(body.tags) };
    if (body.dealVariables && typeof body.dealVariables === "object") {
      const value = body.dealVariables.contractValueUsd;
      check(value == null || (Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.round(value * 100))),
        "Enter a positive USD amount or clear the override.");
      if (Object.hasOwn(body.dealVariables, "estimatedCloseDate")) {
        const closeDate = body.dealVariables.estimatedCloseDate;
        check(closeDate == null || closeDate === "" || /^\d{4}-\d{2}-\d{2}$/.test(closeDate),
          "Enter an estimated deal close date as YYYY-MM-DD or clear it.");
        if (closeDate) {
          const parsed = new Date(`${closeDate}T00:00:00Z`);
          check(Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(closeDate),
            "Enter a real calendar date for the estimated deal close.");
        }
      }
      if (Object.hasOwn(body.dealVariables, "accountTier")) {
        const tier = body.dealVariables.accountTier;
        check(tier == null || tier === "" || ["Strategic", "Growth", "Standard"].includes(tier),
          "Choose Strategic, Growth, or Standard, or clear the account tier.");
      }
      const nextVariables = { ...(doc.dealVariables || {}), ...body.dealVariables };
      if (nextVariables.estimatedCloseDate === "") nextVariables.estimatedCloseDate = null;
      if (nextVariables.accountTier === "") nextVariables.accountTier = null;
      doc = { ...doc, dealVariables: nextVariables };
    }
    const inputs = approvalInputs(doc);
    const { businessUnit: bu, vendor } = inputs;
    check(!body.businessUnitId || bu, "Choose a business unit from the workspace directory.");
    check(!body.vendorId || inputs.vendorSource === "recorded", "Choose a vendor from the workspace directory.");
    if (doc.lifecycle?.activationGate) doc.lifecycle.activationGate.verifiedMetadata = inputs.verifiedMetadata;
    const approvals = evaluateApprovals(doc, inputs);
    const policy = resolveEffectivePolicy(getWorkspacePolicy(), bu);
    const linked = loadLinkedProject(docId);
    if (body.to || body.reversibleAction) {
      const lifecycle = transitionLifecycle(doc, {
        to: body.to,
        reversibleAction: body.reversibleAction,
        actor: user.name || body.author || "Alex Morgan",
        role: user.role,
        reason: body.reason || "",
        policy,
        now: inputs.now,
        approvals,
        attachments: linked.attachments,
        verifiedMetadata: inputs.verifiedMetadata,
        overrideGate: Boolean(body.overrideGate),
        confirmActivate: Boolean(body.confirmActivate),
      });
      doc = { ...doc, lifecycle };
      if (body.reversibleAction === "cancel_approval" || body.reversibleAction === "revoke_signature") {
        const workflowRuntime = await resolveRuntime();
        const wf = approvalWorkflow(workflowRuntime, doc);
        if (wf?.status === "running") {
          await workflowRuntime.signalWorkflow(wf.workflowId, body.reversibleAction === "cancel_approval" ? "cancelApproval" : "revokeSignature", {
            actor: user.name || "reviewer",
            reason: body.reason || body.reversibleAction,
          });
        }
        setApprovals(doc, approvals.map((s) => s.emailTokenDigest
          ? { ...s, emailTokenDigest: null, emailTokenUsed: true } : s));
      } else if (lifecycle.state === "approval" || doc.approvals?.length) {
        await refreshMatterApprovals(doc, approvals, lifecycle.state === "approval");
      }
      recordProvenance({
        docId: doc.id,
        eventType: `lifecycle.${lifecycle.state}`,
        actor: user.name || body.author || "Alex Morgan",
        outputSummary: `Transitioned to ${lifecycle.state}${body.reversibleAction ? ` (${body.reversibleAction})` : ""}`,
      });
      await emitWebhook("review.state_changed", {
        docId: doc.id,
        title: doc.title,
        state: lifecycle.state,
        ballInCourt: lifecycle.ballInCourt,
      });
      if (lifecycle.state === "active") {
        const standingRules = getStandingRules();
        const { obligations } = reconcileObligations(doc, getObligations(), { standingRules });
        const scheduled = applyStandingLeadDays(obligations, standingRules);
        store.writeCollection("obligations", scheduled);
        const extracted = scheduled.filter((item) => item.docId === doc.id);
        const watch = await scheduleRenewalWatch(await resolveRuntime(), doc, extracted);
        await emitWebhook("contract.activated", {
          docId: doc.id,
          title: doc.title,
          obligationCount: extracted.length,
          renewalWatchId: watch?.workflowId || null,
        });
      }
    } else if (doc.approvals?.length || ["approval", "ready_for_signature", "out_for_signature", "signed", "signature"].includes(doc.lifecycle?.state)) {
      await refreshMatterApprovals(doc, approvals);
    }
    save(doc);
    store.log(user, `lifecycle · ${doc.lifecycle?.state || "metadata"}`, doc.id);
    return {
      doc: view(doc),
      lifecycle: normalizeLifecycle(doc, policy),
      gate: checkActivationGate(doc, {
        approvals,
        attachments: linked.attachments,
        verifiedMetadata: inputs.verifiedMetadata,
      }),
      businessUnit: bu,
      vendor,
      vendorSource: inputs.vendorSource,
      policy,
    };
  }
  function signatureRecord(docId) {
    const all = store.readCollection(SIGNATURE_COLLECTION, {});
    return all[docId] || null;
  }
  function saveSignatureRecord(docId, record) {
    const all = { ...store.readCollection(SIGNATURE_COLLECTION, {}) };
    all[docId] = record;
    store.writeCollection(SIGNATURE_COLLECTION, all);
    return record;
  }
  function signaturePayload(doc) {
    const collaboration = normalizeCollaboration(
      store.readCollection(COLLABORATION_COLLECTION, {})[doc.id] || emptyCollaboration(),
    );
    return {
      ...envelopeSnapshot(doc, signatureRecord(doc.id)),
      suggestedRecipients: collaboration.people
        .filter((person) => person.role === "signatory")
        .map((person) => ({ name: person.name, email: "", role: "signatory" })),
    };
  }
  async function applyMatterEsignature(user, docId, body = {}) {
    store.authorize(user, "round");
    check(store.has(docId), "Document not found", 404);
    const doc = store.load(docId);
    check(managesMatter(user, doc.ownerUsername), "Only the matter or workspace owner can prepare or issue a signature envelope.", 403);
    const current = signatureRecord(docId);
    const actorName = user.name || body.author || "Alex Morgan";
    const now = new Date(store.now()).toISOString();
    let next = current;
    if (body.type === "prepare") {
      next = prepareEnvelope(doc, current, body, { actor: actorName, now });
    } else if (body.type === "issue") {
      next = await issueEnvelope(doc, current, body, { actor: actorName, now });
    } else {
      check(false, "Unknown signature action.");
    }
    saveSignatureRecord(docId, next);
    recordProvenance({
      docId,
      eventType: `esignature.${next.status}`,
      actor: actorName,
      outputSummary: next.status === "issued"
        ? (next.sent ? "Issued signature envelope and sent a signature request" : "Issued signature envelope and recorded it without sending")
        : "Prepared signature envelope",
    });
    store.log(user, `esignature · ${next.status}`, docId);
    return signaturePayload(doc);
  }
  function crmPayload(doc = null) {
    const state = ensureCrmRecords();
    return doc ? crmMatterSnapshot(doc, state, env) : crmWorkspaceSnapshot(state, env);
  }
  function pullCrmIntoMatter(doc, { now = new Date(store.now()).toISOString() } = {}) {
    const pulled = pullRecordedDealFields(doc, ensureCrmRecords(), { now });
    if (pulled.pulled) {
      saveCrmState(pulled.state);
      save(pulled.doc);
    }
    return pulled;
  }
  function pullCrmBeforeFirstPass(docId) {
    const current = store.load(docId);
    const pulled = pullCrmIntoMatter(current);
    return pulled.pulled ? store.load(docId) : current;
  }
  async function applyWorkspaceCrm(user, body = {}) {
    check(user.role === "owner", "Only owners can manage this workspace.", 403);
    const now = new Date(store.now()).toISOString();
    if (body.type === "connect") {
      const next = connectCrm(ensureCrmRecords(), body, {
        docs: workspaceDocs(),
        vendors: getVendors(),
        now,
      });
      saveCrmState(next);
      store.log(user, `crm · connect ${next.provider}`);
      return crmPayload();
    }
    if (body.type === "disconnect") {
      saveCrmState(disconnectCrm(getCrmState()));
      store.log(user, "crm · disconnect");
      return crmPayload();
    }
    check(false, "Unknown CRM action.");
  }
  async function applyMatterCrm(user, docId, body = {}) {
    store.authorize(user, "round");
    check(store.has(docId), "Document not found", 404);
    const doc = store.load(docId);
    check(managesMatter(user, doc.ownerUsername), "Only the matter or workspace owner can pull CRM fields or write back review status.", 403);
    const actorName = user.name || body.author || "Alex Morgan";
    const now = new Date(store.now()).toISOString();
    if (body.type === "pull") {
      check(getCrmState().connected, "Connect a CRM before pulling recorded deal fields.", 409);
      const pulled = pullCrmIntoMatter(doc, { now });
      recordProvenance({
        docId,
        eventType: "crm.pull",
        actor: actorName,
        outputSummary: "Pulled recorded deal value, account tier, and close date",
      });
      store.log(user, "crm · pull", docId);
      return crmPayload(store.load(docId));
    }
    if (body.type === "writeback") {
      const result = await writeBackCrm(doc, ensureCrmRecords(), body, {
        env,
        fetchImpl: options.crmFetch || globalThis.fetch,
        actor: actorName,
        now,
      });
      saveCrmState(result.state);
      recordProvenance({
        docId,
        eventType: "crm.writeback",
        actor: actorName,
        outputSummary: result.writeback.executedPackage
          ? "Wrote back review status and the executed package"
          : "Wrote back review status",
      });
      store.log(user, "crm · writeback", docId);
      return crmPayload(doc);
    }
    check(false, "Unknown CRM action.");
  }
  const logDeliveries = (deliveries) => {
    if (deliveries.length) {
      const prev = getWebhookDeliveries();
      store.writeCollection("webhook-deliveries", [...prev, ...deliveries].slice(-200));
    }
    return deliveries;
  };
  const sendWebhook = (subs, eventType, data) =>
    dispatchWebhookEvent(subs, eventType, data, { deliver: options.webhookDeliver || null });
  const emitWebhook = async (eventType, data) => {
    const subs = getWebhooks();
    if (!subs.length) return;
    if (!storage) return logDeliveries(await sendWebhook(subs, eventType, data));
    // Notifications of real changes are best-effort, and must never escape
    // a rolled-back transaction. Reopen only the log, after network I/O.
    store.afterCommit(async () => {
      try {
        const deliveries = await sendWebhook(subs, eventType, data);
        if (deliveries.length) await storage.transaction(() => logDeliveries(deliveries), {
          lazyRuntime: true, recordsOnly: [store.collectionFile("webhook-deliveries")],
        });
      } catch {
        console.error("Quill could not deliver or log a webhook for a committed change.");
      }
    });
  };
  const resolveRuntime = async () => localRuntime || (storage ? storage.workflowRuntime() : null);
  async function notifyApprovalRequests(doc, previous) {
    const pending = new Set(previous.filter((s) => s.status === "pending").map((s) => s.id));
    const added = (doc.approvals || []).filter((s) => s.status === "pending" && !pending.has(s.id) &&
      (!store.protectedMode || s.assigneeUsername));
    if (added.length) await emitWebhook("approval.requested", {
      docId: doc.id, title: doc.title, pendingSteps: added.map((s) => s.approverRole),
    });
  }
  async function refreshMatterApprovals(doc, steps, entering = false) {
    const previous = doc.approvals || [];
    const changed = steps.length !== previous.length || steps.some((s, i) =>
      s.id !== previous[i].id || s.status !== previous[i].status || s.slaDueAt !== previous[i].slaDueAt,
    );
    if (entering || changed) doc.approvalWorkflowId = await syncApprovalWorkflow(await resolveRuntime(), doc, steps);
    setApprovals(doc, steps);
    await notifyApprovalRequests(doc, previous);
  }
  const playbookFor = (doc, user) => resolvePlaybook(doc.settings || {}, savedPlaybooks(doc.settings, user));
  const lifecycleContextFor = (doc) => {
    const inputs = approvalInputs(doc);
    const { businessUnit: bu, vendor } = inputs;
    const policy = resolveEffectivePolicy(getWorkspacePolicy(), bu);
    const linked = loadLinkedProject(doc.id);
    return {
      policy,
      approvals: evaluateApprovals(doc, inputs),
      attachments: linked.attachments,
      verifiedMetadata: inputs.verifiedMetadata,
      businessUnit: bu,
      vendor,
      vendorSource: inputs.vendorSource,
    };
  };
  const mcpServer = createMcpServer({
    store,
    getWorkflows,
    getProvenance,
    recordProvenance,
    resolvePlaybookFor: playbookFor,
    loadLifecycleContext: lifecycleContextFor,
    getWorkspacePolicy,
    aiEnabled: () => store.aiEnabled() && Boolean(provider),
  });
  const provider = resolveProvider(env, options.ai?.provider);
  const rawTimeout = Number(env.QUILL_AI_TIMEOUT_MS);
  const timeoutMs =
    options.ai?.timeoutMs ??
    (Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : DEFAULT_AI_TIMEOUT_MS);
  const secrets = [env.QUILL_AI_KEY, env.OPENAI_API_KEY].filter(Boolean).map((key) => key.trim());
  const aiPublic = (actor) => {
    const canConfigure = !store.protectedMode || actor.role === "owner";
    return {
      enabled: store.aiEnabled(),
      provider: providerLabel(provider),
      model: provider?.model ? redact(provider.model, secrets) : null,
      service: provider?.service || null,
      promptVersion: PROMPT_VERSION,
      promptVersions: {
        brief: PROMPT_VERSION,
        firstPass: FIRST_PASS_VERSION,
        playbookGenerate: PLAYBOOK_GENERATE_VERSION,
        redlineReview: REDLINE_REVIEW_VERSION,
      },
      canConfigure,
      usage: canConfigure ? store.readUsage().slice(0, 50) : [],
    };
  };
  const loadLinkedProject = (reviewId) => {
    const project = store.projectForReview(reviewId);
    if (!project) return { project: null, attachments: [] };
    return { project, attachments: store.attachmentsFor(project) };
  };
  const rememberUsage = (actor, action, documentId, promptVersion) => {
    store.logUsage(actor, action, documentId, {
      provider: providerLabel(provider),
      promptVersion,
    });
  };
  const sample = () => {
    const owner = store.meta?.users.find((u) => u.role === "owner");
    const doc = create("sample", null, owner?.name);
    if (owner) doc.ownerUsername = owner.username;
    return doc;
  };
  const saveSample = (doc) => {
    save(doc);
    recordFirstPass(doc, doc.owner || "Alex Morgan");
    return doc;
  };
  function persistSampleRouting() {
    if (!store.has("sample")) return;
    const doc = store.load("sample");
    const inputs = approvalInputs(doc);
    const steps = evaluateApprovals(doc, {
      ...inputs,
      now: doc.lifecycle?.enteredStateAt || doc.createdAt || inputs.now,
    });
    const saved = (doc.approvals || []).filter((step) => step.status !== "superseded");
    const open = steps.filter((step) => step.status !== "superseded");
    const mismatch =
      open.length !== saved.length ||
      open.some((step) => !saved.some((item) => item.id === step.id && item.status === step.status));
    if (!mismatch) return;
    setApprovals(doc, steps);
    save(doc);
  }
  function ensureDemoMatrix() {
    if (!options.demo || store.protectedMode) return;
    if (getMatrices().length) return;
    const docs = [...store.documents()];
    if (!docs.length) return;
    store.writeCollection("matrices", [
      createMatrix({
        name: "Portfolio Review Matrix",
        docs,
        createdBy: "Alex Morgan",
      }),
    ]);
  }
  async function seedDemoActivity() {
    if (!options.demo || store.protectedMode) return;
    const workflowRuntime = localRuntime || (storage ? await storage.workflowRuntime() : null);
    if (!workflowRuntime) return;
    if (workflowRuntime.listWorkflows().length) return;
    for (const doc of store.documents()) {
      const steps = doc.approvals || [];
      if (!steps.some(isOpenApproval)) continue;
      const workflowId = await syncApprovalWorkflow(workflowRuntime, doc, steps);
      if (workflowId && doc.approvalWorkflowId !== workflowId) {
        store.write(store.docFile(doc.id), { ...doc, approvalWorkflowId: workflowId });
      }
    }
    for (const session of getWorkflowSessions()) {
      const runtimeId = `intake-${session.id}`;
      if (workflowRuntime.getWorkflow(runtimeId)) continue;
      await workflowRuntime.startWorkflow("guided_intake_session", {
        workflowId: runtimeId,
        input: { sessionId: session.id, workflowId: session.workflowId, title: session.variables?.counterpartyName || session.workflowName },
      });
    }
    const obligations = getObligations();
    const byDoc = new Map();
    for (const item of obligations) {
      if (!byDoc.has(item.docId)) byDoc.set(item.docId, []);
      byDoc.get(item.docId).push(item);
    }
    for (const [docId, items] of byDoc) {
      if (!store.has(docId)) continue;
      await scheduleRenewalWatch(workflowRuntime, store.load(docId), items);
    }
  }
  store.onRevoke = (token) => {
    for (const set of clients.values())
      for (const client of set)
        if (client.token === token) {
          set.delete(client);
          client.res.end();
        }
  };
  function save(doc, creator) {
    if (store.protectedMode && creator) {
      doc.ownerUsername = creator.username;
      doc.owner = creator.name;
    }
    // Decisions and routing changes are updates even when there was no text
    // revision. Keep the version timestamp separate for the retention policy.
    doc.updatedAt = new Date(store.now()).toISOString();
    store.write(store.docFile(doc.id), doc);
    store.afterCommit(() => {
      for (const client of clients.get(doc.id) || [])
        client.res.write(`event: update\ndata: ${doc.revision}\n\n`);
    });
  }
  function emitProgress(docId, stage) {
    const payload = JSON.stringify(stage);
    for (const client of clients.get(docId) || [])
      client.res.write(`event: progress\ndata: ${payload}\n\n`);
  }
  function remove(id, owner) {
    check(store.has(id), "Document not found", 404);
    const file = store.docFile(id);
    store.unlinkReview(id);
    forgetAssistantDocument(store, id);
    const obligations = getObligations();
    const keep = obligations.filter((item) => item.docId !== id);
    if (keep.length !== obligations.length) store.writeCollection("obligations", keep);
    if (id === "sample") {
      saveSample(sample());
      persistSampleRouting();
    }
    else store.removeFile(file);
    store.log(owner, owner ? "Deleted review" : "Retention expired", id);
    store.afterCommit(() => {
      for (const client of clients.get(id) || []) client.res.end();
    });
  }
  function sweep() {
    if (!store.meta?.days) return;
    const cutoff = store.now() - store.meta.days * 86400_000;
    for (const { id, versionAt } of store.reviewIndex()) if (Date.parse(versionAt) <= cutoff) remove(id);
  }
  if (options.demo && !store.protectedMode) seedDemoWorkspace(store);
  if (!store.has("sample")) saveSample(sample());
  persistSampleRouting();
  if (options.demo && !store.protectedMode) includeSampleInDemoMatrix(store);
  ensureDemoMatrix();
  sweep();
  let maintaining = false;
  let maintenance;
  if (store.protectedMode || storage) store.afterCommit(() => {
    maintenance = setInterval(async () => {
      if (maintaining) return;
      maintaining = true;
      for (const [token, session] of store.sessions) if (session.expires <= store.now()) store.revoke(token);
      try {
        if (storage) await storage.transaction(async () => {
          sweep();
          await storage.tx.runtime.fireDueTimers(new Date().toISOString());
          await processNotifications(storage.tx.client, storage.tenantId, store);
        });
        else sweep();
      } catch {
        console.error("Quill could not process scheduled work. Check storage and key access.");
      } finally {
        maintaining = false;
      }
    }, 30_000).unref();
  });

  async function dispatch(req, res, url, body, tx) {
    const runtime = () => localRuntime || storage.workflowRuntime();
    function reauthorize(actor) {
      const current = store.require(req);
      check(current.username === actor.username && current.role === actor.role, "Sign in again.", 401);
      recheckMatterAccess(store, current);
      return current;
    }
    async function unlocked(actor, work) {
      const result = await store.outsideTransaction(work);
      reauthorize(actor);
      return result;
    }
    // Compare only inputs used for this operation, not unrelated reviews or
    // the access log. Guard the entire operation: a provider failure may turn
    // into a local fallback, but stale data or lost access must never do so.
    function modelRequest(actor, read) {
      const inputs = read();
      const enabled = store.aiEnabled() && Boolean(provider);
      const run = async (work) => {
        if (!enabled) return work();
        const result = await unlocked(actor, work);
        check(store.aiEnabled(), "AI was turned off. Refresh and try again.", 409);
        check(isDeepStrictEqual(inputs, read()), "The source changed. Refresh and try again.", 409);
        return result;
      };
      return { inputs, enabled, run };
    }
    async function notifyRequests(doc, previous) {
      const pending = new Set(previous.filter((s) => s.status === "pending").map((s) => s.id));
      const added = doc.approvals.filter((s) => s.status === "pending" && !pending.has(s.id) &&
        (!store.protectedMode || s.assigneeUsername));
      if (added.length) await emitWebhook("approval.requested", {
        docId: doc.id, title: doc.title, pendingSteps: added.map((s) => s.approverRole),
      });
    }
    async function refreshApprovalRoute(doc, steps, entering = false) {
      const previous = doc.approvals || [];
      const changed = steps.length !== previous.length || steps.some((s, i) =>
        s.id !== previous[i].id || s.status !== previous[i].status || s.slaDueAt !== previous[i].slaDueAt,
      );
      if (entering || changed) doc.approvalWorkflowId = await syncApprovalWorkflow(await runtime(), doc, steps);
      setApprovals(doc, steps);
      await notifyRequests(doc, previous);
    }
    // Removing access is permanent for existing assignments. Granting the
    // account access again must not resurrect a decision or old email link.
    async function withdrawAssignments(affected) {
      const eligible = new Map();
      for (const doc of affected) {
        const allowed = new Set(assignableAccounts(store, doc.id).map((u) => u.username));
        eligible.set(doc.id, allowed);
        let changed = false;
        if (doc.ownerUsername && !allowed.has(doc.ownerUsername)) {
          doc.ownerUsername = doc.owner = null;
          changed = true;
        }
        let reroute = false;
        for (const [role, username] of Object.entries(doc.approverUsernames || {})) {
          if (!allowed.has(username)) {
            delete doc.approverUsernames[role];
            reroute = true;
          }
        }
        if (reroute && !["active", "cancelled", "terminated", "expired"].includes(doc.lifecycle?.state)) {
          await refreshApprovalRoute(doc, evaluateApprovals(doc, approvalInputs(doc)));
        }
        if (changed || reroute) save(doc);
      }
      const obligations = getObligations();
      let changed = false;
      for (const item of obligations) {
        const allowed = eligible.get(item.docId);
        if (allowed && item.ownerUsername && !allowed.has(item.ownerUsername)) {
          item.ownerUsername = item.owner = null;
          changed = true;
        }
      }
      if (changed) store.writeCollection("obligations", obligations);
    }
    async function decideApproval(doc, steps, { stepId, decision, actor, channel, note }, user) {
      const approvals = applyApprovalDecision(steps, {
        stepId, decision, actor, channel, note, now: new Date(store.now()).toISOString(),
      });
      const remainingOpen = approvals.filter(isOpenApproval).length;
      const signal = { stepId, decision, channel, remainingOpen };
      const workflowRuntime = await runtime();
      doc.approvalWorkflowId = await syncApprovalWorkflow(workflowRuntime, doc, steps);
      const workflow = await workflowRuntime.signalWorkflow(doc.approvalWorkflowId, "approvalDecision", signal);
      setApprovals(doc, approvals);
      save(doc);
      await notifyRequests(doc, steps);
      if (user) store.log(user, "approvals:decide", doc.id);
      recordProvenance({
        docId: doc.id,
        eventType: channel === "email_link" ? "approvals.email_decide" : "approvals.decide",
        actor,
        model: "human",
        outputSummary: `Approval decision "${decision}" on step ${stepId} (${remainingOpen} open)`,
        metadata: {
          ...signal,
          governed: true,
          humanDecision: decision,
          ...playbookProvenance(doc),
          ...(channel === "email_link" ? { emailLinkAt: new Date(store.now()).toISOString() } : {}),
        },
      });
      await emitWebhook("approval.decided", { docId: doc.id, title: doc.title, actor, ...signal });
      return { ...signal, approvals, ...(user && { workflow }) };
    }
    const json = (data, status = 200) => {
      const result = JSON.stringify(data);
      const send = () => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(result);
      };
      if (tx) store.afterCommit(send);
      else send();
    };
    try {
      const route = url.pathname;
      const post = req.method === "POST";
      if (req.method === "GET" && route === "/api/session") return json(store.session(req));
      if (post && store.protectedMode && route === "/api/login")
        return json(await store.login(req, res, body));
      if (post && store.protectedMode && route === "/api/logout") {
        return json(store.logout(req, res));
      }
      // A signed link is sufficient only in the local demo. A protected
      // workspace also requires the live session of its assigned account.
      if (req.method === "GET" && route === "/api/approvals/email") {
        const nowMs = store.now();
        emailApprovalFailures = emailApprovalFailures.filter((at) => at > nowMs - 60_000);
        check(emailApprovalFailures.length < 20, "Too many invalid approval link attempts. Try again in a minute.", 429);
        const recipient = store.protectedMode ? store.require(req) : null;
        if (recipient) store.authorize(recipient, "round");
        const token = typeof url.searchParams.get("token") === "string" ? url.searchParams.get("token") : "";
        try {
          const secret = store.approvalSecret();
          const claims = verifyEmailApprovalToken(token, { secret, now: nowMs });
          check(store.has(claims.reviewId), "Document not found", 404);
          checkEmailApprovalAccess(store, claims.reviewId);
          const doc = store.load(claims.reviewId);
          const steps = evaluateApprovals(doc, approvalInputs(doc));
          const step = savedApproval(doc, steps, claims.stepId);
          check(!recipient || mayDecide(recipient, step.assigneeUsername),
            "Only the assigned account can decide this approval.", 403);
          check(step.status === "pending" && step.emailTokenDigest && claims.assignee === (step.assigneeUsername || step.assignee),
            "This approval link is no longer active.", 409);
          verifyEmailApprovalToken(token, {
            secret,
            now: nowMs,
            expectedDigest: step.emailTokenDigest,
            used: Boolean(step.emailTokenUsed),
          });
          const lifecycleState = doc.lifecycle?.state || null;
          return json({
            reviewId: doc.id,
            title: doc.title,
            stepId: step.id,
            approverLabel: step.approverLabel,
            assignee: step.assignee || null,
            status: step.status,
            logicCondition: step.logicCondition,
            scopedDeviations: scopedDeviationCards(step.logicCondition),
            dependencyLabel: dependencyLabel(step, steps),
            requestedAt: step.requestedAt || null,
            elapsedLabel: assignedElapsed(step.requestedAt, nowMs),
            waitingLabel: waitingLabel(step.requestedAt, nowMs),
            lifecycleState,
            currentlyWith: currentlyWithLabel(doc.lifecycle?.ballInCourt, lifecycleState),
            recordedDecision: decisionRecordLabel(step),
          });
        } catch (err) {
          if (err?.status === 401 || err?.status === 404) {
            emailApprovalFailures.push(nowMs);
          }
          throw err;
        }
      }
      if (req.method === "GET" && route === "/api/guest") {
        return json(readGuestPortal(url.searchParams.get("token")));
      }
      if (post && route === "/api/guest") {
        return json(writeGuestPortal(body));
      }
      if (post && route === "/api/approvals/email") {
        const nowMs = store.now();
        emailApprovalFailures = emailApprovalFailures.filter((at) => at > nowMs - 60_000);
        check(emailApprovalFailures.length < 20, "Too many invalid approval link attempts. Try again in a minute.", 429);
        const recipient = store.protectedMode ? store.require(req) : null;
        if (recipient) store.authorize(recipient, "round");
        const token = typeof body.token === "string" ? body.token : "";
        let doc;
        let steps;
        let step;
        try {
          const secret = store.approvalSecret();
          const claims = verifyEmailApprovalToken(token, { secret, now: nowMs });
          check(store.has(claims.reviewId), "Document not found", 404);
          checkEmailApprovalAccess(store, claims.reviewId);
          doc = store.load(claims.reviewId);
          steps = evaluateApprovals(doc, approvalInputs(doc));
          step = savedApproval(doc, steps, claims.stepId);
          check(!recipient || mayDecide(recipient, step.assigneeUsername),
            "Only the assigned account can decide this approval.", 403);
          check(step.status === "pending" && step.emailTokenDigest && claims.assignee === (step.assigneeUsername || step.assignee),
            "This approval link is no longer active.", 409);
          verifyEmailApprovalToken(token, {
            secret,
            now: nowMs,
            expectedDigest: step.emailTokenDigest,
            used: Boolean(step.emailTokenUsed),
          });
        } catch (err) {
          if (err?.status === 401 || err?.status === 404) {
            emailApprovalFailures.push(nowMs);
          }
          throw err;
        }
        const result = await decideApproval(doc, steps, {
          stepId: step.id,
          decision: body.decision ?? "approved",
          actor: recipient?.username || step.assignee || "Email Approver",
          channel: "email_link",
          note: typeof body.note === "string" ? body.note : "",
        }, recipient);
        return json({ ok: true, reviewId: doc.id, ...result });
      }
      const actor = store.require(req);
      return await withMatterAccess(store, actor, () => authorized(actor, route, post));
    } catch (e) {
      if (tx && !(url.pathname === "/api/login" && e.status === 401)) throw e;
      return json({ error: e.status ? e.message : "Unable to process document." }, e.status || 400);
    }

    function collaborationRecord(docId) {
      const all = store.readCollection(COLLABORATION_COLLECTION, {});
      return normalizeCollaboration(all[docId] || emptyCollaboration());
    }
    function saveCollaboration(docId, record) {
      const all = { ...store.readCollection(COLLABORATION_COLLECTION, {}) };
      all[docId] = record;
      store.writeCollection(COLLABORATION_COLLECTION, all);
      return record;
    }
    function matterIsRestricted(docId) {
      if (!store.protectedMode) return false;
      return Object.hasOwn(store.readCollection("matter-permissions", {}), docId);
    }
    function guestVendorName(doc) {
      const vendorId = doc.vendorId || doc.dealVariables?.vendorId;
      if (!vendorId) return null;
      const vendors = store.readCollection("vendors", []);
      const vendor = Array.isArray(vendors) ? vendors.find((row) => row.id === vendorId) : null;
      return vendor?.legalName || null;
    }
    function resolveGuestLink(token) {
      const nowMs = store.now();
      const secret = store.approvalSecret();
      const claims = verifyGuestToken(token, { secret, now: nowMs });
      check(store.has(claims.reviewId), "Document not found", 404);
      check(!matterIsRestricted(claims.reviewId), "Restricted matters require a decision in the workspace.", 403);
      const record = collaborationRecord(claims.reviewId);
      const link = record.links.find((row) => row.id === claims.linkId);
      check(link && !link.revoked, "This guest link is no longer active.", 409);
      verifyGuestToken(token, {
        secret,
        now: nowMs,
        expectedDigest: link.digest,
        revoked: Boolean(link.revoked),
      });
      const doc = store.load(claims.reviewId);
      return { claims, record, link, doc };
    }
    function readGuestPortal(token) {
      const value = typeof token === "string" ? token : "";
      try {
        const { claims, record, doc } = resolveGuestLink(value);
        return guestView(doc, record, claims, { vendorName: guestVendorName(doc) });
      } catch (err) {
        throw err;
      }
    }
    function writeGuestPortal(body) {
      const token = typeof body?.token === "string" ? body.token : "";
      const { claims, record, doc } = resolveGuestLink(token);
      if (body.type === "upload") {
        check(claims.scope === "upload", "This guest link cannot upload files.", 403);
        const bytes = decodeGuestUpload(body.data);
        const saved = recordGuestUpload(record, {
          linkId: claims.linkId,
          guestName: claims.guestName,
          name: body.name,
          type: body.mime,
          bytes,
        });
        store.write(guestUploadFile(doc.id, saved.upload.id, store.protectedMode), {
          id: saved.upload.id,
          reviewId: doc.id,
          name: saved.upload.name,
          type: saved.upload.type,
          data: bytes.toString("base64"),
        });
        saveCollaboration(doc.id, saved.record);
        store.log({ name: claims.guestName, role: "guest" }, "Guest uploaded a file", doc.id);
        return guestView(doc, saved.record, claims, { vendorName: guestVendorName(doc) });
      }
      if (body.type === "signoff") {
        check(claims.scope === "signoff", "This guest link cannot record a sign-off.", 403);
        const saved = recordGuestSignoff(record, {
          linkId: claims.linkId,
          guestName: claims.guestName,
          role: claims.role,
          note: body.note,
        });
        saveCollaboration(doc.id, saved.record);
        store.log({ name: claims.guestName, role: "guest" }, "Guest recorded a sign-off", doc.id);
        return guestView(doc, saved.record, claims, { vendorName: guestVendorName(doc) });
      }
      check(false, "Unknown guest action.");
    }

    async function authorized(actor, route, post) {
      checkMatterRoute(store, actor, route);
      if (route === "/api/esignature" && (post || req.method === "GET")) {
        const id = url.searchParams.get("id") || "sample";
        check(store.has(id), "Document not found", 404);
        const doc = store.load(id);
        if (post) {
          return json(await applyMatterEsignature(actor, id, body || {}));
        }
        return json(signaturePayload(doc));
      }
      if (route === "/api/crm" && (post || req.method === "GET")) {
        const matterId = url.searchParams.get("id");
        if (!matterId) {
          if (post) return json(await applyWorkspaceCrm(actor, body || {}));
          return json(crmPayload());
        }
        check(store.has(matterId), "Document not found", 404);
        const doc = store.load(matterId);
        if (post) return json(await applyMatterCrm(actor, matterId, body || {}));
        return json(crmPayload(doc));
      }
      if (route === "/api/collaboration" && (post || req.method === "GET")) {
        const id = url.searchParams.get("id") || "sample";
        check(store.has(id), "Document not found", 404);
        const doc = store.load(id);
        const manages = managesMatter(actor, doc.ownerUsername) || (!store.protectedMode && actor.role !== "viewer");
        if (post) {
          check(manages, "Only the matter or workspace owner can manage collaboration.", 403);
          check(!matterIsRestricted(id), "Restricted matters keep collaboration inside the workspace.", 403);
          let record = collaborationRecord(id);
          let guestLink = null;
          if (body.type === "assignRole") {
            const assigned = assignCollaborator(record, body);
            record = assigned.record;
          } else if (body.type === "removeRole") {
            record = removeCollaborator(record, body.personId).record;
          } else if (body.type === "mintLink") {
            const ttlHours = body.ttlHours == null ? 72 : Number(body.ttlHours);
            const minted = mintGuestLink(record, {
              reviewId: id,
              personId: body.personId,
              scope: body.scope,
              secret: store.approvalSecret(),
              ttlMs: ttlHours * 3600_000,
              now: store.now(),
            });
            record = minted.record;
            guestLink = { token: minted.token, expiresAt: minted.expiresAt, linkId: minted.link.id };
          } else if (body.type === "revokeLink") {
            record = revokeGuestLink(record, body.linkId).record;
          } else {
            check(false, "Unknown collaboration action.");
          }
          saveCollaboration(id, record);
          store.log(actor, `collaboration:${body.type}`, id);
          return json({ ...publicCollaboration(record, store.now()), ...(guestLink && { guestLink }) });
        }
        return json(publicCollaboration(collaborationRecord(id), store.now()));
      }
      if (route === "/api/matter-access" && (post || req.method === "GET")) {
        const result = matterPermissions(store, store.require(req, true), body);
        if (body) await withdrawAssignments([store.load(body.docId)]);
        if (body) store.afterCommit(() => {
          for (const client of clients.get(body.docId) || []) client.res.end();
        });
        return json(result);
      }
      if (route === "/api/notifications" && (post || req.method === "GET")) {
        const actor = store.require(req);
        const viewer = store.protectedMode
          ? actor
          : { ...actor, name: url.searchParams.get("viewer") || actor.name || "Alex Morgan" };
        return json(await inbox(tx?.client, storage?.tenantId || store.id || "local", store, viewer, body));
      }
      if (route === "/api/assistant" && (post || req.method === "GET")) {
        return json(await assistant({
          store, actor, body, provider, timeoutMs, secrets, rememberUsage,
          outside: (work) => store.outsideTransaction(work),
          authorize: () => reauthorize(actor),
        }));
      }
      if (req.method === "GET" && route === "/api/handbook") {
        return json(handbookPayload());
      }
      // Layer 6: Native Streamable HTTP Model Context Protocol (MCP) endpoint
      // Accepts both /api/mcp (receives Path=/api protected-mode cookies) and /mcp
      if (post && (route === "/mcp" || route === "/api/mcp")) {
        const rpcResponse = await mcpServer.handleJsonRpc(body, actor);
        if (!rpcResponse) {
          res.writeHead(204);
          return res.end();
        }
        return json(rpcResponse);
      }
      // Layer 6: Versioned /api/v1/* REST API, Obligations, Legal Ops ROI, Provenance & Webhooks
      if (route === "/api/v1" || route.startsWith("/api/v1/")) {
        const handled = await handleV1Api({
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
          workflowRuntime: post && route === "/api/v1/obligations" ? await runtime() : null,
          getBusinessUnits,
          getVendors,
          getWorkspacePolicy,
          getWorkflowSessions,
          getWorkflows,
          saveWorkflowSessions: (sessions) => store.writeCollection("workflow-sessions", sessions),
          getMemory,
          getObligations,
          getStandingRules,
          getProvenance,
          getWebhooks,
          getWebhookDeliveries,
          emitWebhook,
          testWebhook: async (event, data) => {
            const subs = getWebhooks();
            return logDeliveries(await unlocked(actor, () => sendWebhook(subs, event, data)));
          },
          recordProvenance,
          resolvePlaybookFor: playbookFor,
          loadLifecycleContext: lifecycleContextFor,
          aiEnabled: store.aiEnabled() && Boolean(provider),
          runReview: ({ docId, body: reviewBody, actor: user }) => runMatterReview(user, docId, reviewBody),
          applyLifecycle: ({ docId, body: lifeBody, actor: user }) => applyMatterLifecycle(user, docId, lifeBody),
          loadEsignature: (doc) => signaturePayload(doc),
          applyEsignature: ({ docId, body: signBody, actor: user }) => applyMatterEsignature(user, docId, signBody),
          loadCrm: (doc) => crmPayload(doc),
          applyCrm: ({ docId, body: crmBody, actor: user }) => applyMatterCrm(user, docId, crmBody),
          loadCrmWorkspace: () => crmPayload(),
          applyCrmWorkspace: ({ body: crmBody, actor: user }) => applyWorkspaceCrm(user, crmBody),
          answerQuestion: async ({ body: qaBody }) => {
            const enabled = store.aiEnabled() && Boolean(provider);
            return answerCitedQuestion({
              store,
              handbook: loadHandbook(),
              question: qaBody.question,
              scope: qaBody.scope || (qaBody.docId ? "document" : "document"),
              docId: qaBody.docId || "sample",
              aiEnabled: enabled,
              provider: enabled ? provider : null,
              timeoutMs,
              secrets,
              complete: enabled
                ? (request) => complete(provider, request, { timeoutMs, secrets })
                : null,
            });
          },
        });
        if (handled !== null) return handled;
      }
      if (route === "/api/ai") {
        if (post) {
          const owner = store.require(req, store.protectedMode);
          store.setAi(owner, body.enabled);
        }
        return json(aiPublic(store.require(req, post && store.protectedMode)));
      }
      if (store.protectedMode && route === "/api/access") {
        if (post) {
          const owner = store.require(req, true);
          switch (body.type) {
            case "add":
              await store.add(req, body);
              break;
            case "role":
              store.setRole(owner, body);
              await withdrawAssignments(store.documents());
              break;
            case "retention":
              check(
                Number.isInteger(body.days) && body.days >= 0 && body.days <= 3650,
                "Choose 0–3650 days.",
              );
              store.log(owner, `Set retention: ${body.days ? body.days + " days" : "manual"}`, null, {
                days: body.days,
              });
              sweep();
              break;
            case "delete":
              remove(body.id, owner);
              break;
            default:
              check(false, "Unknown setting.");
          }
        }
        return json(store.details(store.require(req)));
      }
      if (req.method === "GET" && route === "/api/list") {
        const items = [...store.reviewIndex()];
        return json(items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)));
      }
      if (req.method === "GET" && route === "/api/specialists") {
        const visible = new Set([...store.reviewIndex()].map((item) => item.id));
        return json({
          catalog: getSpecialists(),
          runs: getSpecialistRuns().filter((run) => visible.has(run.docId)),
          connectors: [
            { id: "playbooks", label: "Workspace playbooks", dispatch: false },
            { id: "memory", label: "Counterparty memory", dispatch: false },
            { id: "vendors", label: "Vendor directory", dispatch: false },
            { id: "repository", label: "Workspace repository", dispatch: false },
          ],
        });
      }
      if (post && route === "/api/specialists") {
        const user = store.require(req);
        if (body.type === "save") {
          store.authorize(user, "run");
          const preset = validateSpecialist(body.preset || body);
          const catalog = getSpecialists().map((item) => (item.id === preset.id ? preset : item));
          store.writeCollection("specialists", catalog);
          store.log(user, `Saved specialist ${preset.name}`);
          return json({ catalog, runs: getSpecialistRuns() });
        }
        if (body.type === "run") {
          store.authorize(user, "run");
          check(typeof body.docId === "string" && store.has(body.docId), "Document not found", 404);
          const preset = getSpecialists().find((item) => item.id === body.presetId);
          check(preset, "Choose a specialist agent.");
          const doc = store.load(body.docId);
          const run = runSpecialistReview({
            preset,
            doc,
            vendors: getVendors(),
            memoryStore: getMemory(),
            savedPlaybooks: [...store.savedPolicies()],
          });
          const runs = rememberRun(getSpecialistRuns(), run);
          store.writeCollection("specialist-runs", runs);
          store.log(user, `${preset.name} reviewed ${doc.title || doc.id}`, doc.id);
          recordProvenance({
            docId: doc.id,
            eventType: "specialist.run",
            actor: user.name || "Reviewer",
            model: "deterministic",
            input: preset.instructions,
            outputSummary: run.summary,
            citations: run.brief?.citations || [],
          });
          return json({ run, runs });
        }
        if (body.type === "approve_draft" || body.type === "take_over") {
          store.authorize(user, "run");
          const current = getSpecialistRuns().find((item) => item.id === body.runId);
          check(current, "Specialist run not found.", 404);
          check(store.has(current.docId), "Document not found", 404);
          const run = body.type === "approve_draft"
            ? draftApproveAndSend(current, { senderName: user.name || "Legal Team" })
            : takeOverBrief(current, { actor: user.name || "Reviewer" });
          const runs = rememberRun(getSpecialistRuns(), run);
          store.writeCollection("specialist-runs", runs);
          store.log(
            user,
            body.type === "approve_draft"
              ? `Drafted specialist reply · ${run.title}`
              : `Took over specialist brief · ${run.title}`,
            run.docId,
          );
          return json({ run, runs });
        }
        check(false, "Unknown specialist action.");
      }
      if (req.method === "GET" && (route === "/api/policies" || route === "/api/playbooks")) {
        const items = [];
        for (const policy of store.savedPolicies()) {
          if (policy.playbook && !playbookVisibleTo(policy, actor)) continue;
          const { id, name, version, settings, author, authorUsername, createdAt, playbook } = policy;
          items.push({
            id, name, version, settings, author, createdAt,
            ...(authorUsername && { authorUsername }),
            ...(playbook && { playbook }),
          });
        }
        if (route === "/api/playbooks") {
          const docs = [...store.playbookHistoryDocs()];
          const viewer = actor?.name || "";
          const catalog = getPlaybookCatalog();
          const released = playbookReleasesForLibrary(catalog, starterPlaybooks());
          const listed = playbookList(items).map((book) => {
            const next = released.find((item) => item.id === book.id);
            return next ? { ...book, ...next, starter: true } : book;
          });
          return json(
            listed
              .filter((book) => playbookVisibleTo(book, actor))
              .sort((a, b) => Number(b.starter) - Number(a.starter) || b.createdAt.localeCompare(a.createdAt))
              .map((book) => ({
                ...decorateLibraryBook(book, viewer, actor?.username),
                history: computePlaybookHistory(docs, book.playbook),
                changelog: book.changelog || catalog.books?.[book.id]?.releases || [],
              })),
          );
        }
        return json(items.sort((a, b) => b.createdAt.localeCompare(a.createdAt)));
      }
      if (req.method === "GET" && route === "/api/workspace-policy") {
        const policy = getWorkspacePolicy();
        return json({
          policy,
          statements: policyStatements(policy),
          canEdit: actor.role === "owner",
        });
      }
      if (post && route === "/api/workspace-policy") {
        const owner = store.require(req, true);
        const policy = validateWorkspacePolicy(body.policy || body);
        store.writeCollection("workspace-policy", policy);
        store.log(owner, "Saved workspace policy");
        for (const id of store.documentIds()) {
          if (!store.has(id)) continue;
          const doc = store.load(id);
          if (!doc.approvals?.length) continue;
          await refreshApprovalRoute(doc, evaluateApprovals(doc, approvalInputs(doc)));
          save(doc);
        }
        return json({
          policy,
          statements: policyStatements(policy),
          canEdit: true,
        });
      }
      if (post && route === "/api/playbooks") {
        const owner = store.require(req, true);
        check(typeof body.id === "string" && body.id, "Choose a playbook.");
        check(body.visibility === "private" || body.visibility === "shared", "Choose private or shared.");
        let found = null;
        for (const docId of store.documentIds()) {
          if (!store.has(docId)) continue;
          const doc = store.load(docId);
          const index = (doc.policies || []).findIndex((policy) => policy.id === body.id && policy.playbook);
          if (index < 0) continue;
          const policies = doc.policies.map((policy, i) => {
            if (i !== index) return policy;
            const playbook = { ...policy.playbook, visibility: body.visibility };
            return { ...policy, playbook, settings: { ...policy.settings, playbook } };
          });
          found = policies[index];
          save({ ...doc, policies });
          store.log(owner, `Updated playbook visibility · ${found.name}`, docId);
          break;
        }
        check(found, "Playbook not found", 404);
        return json({ id: found.id, visibility: found.playbook.visibility });
      }
      if (req.method === "GET" && route === "/api/business-units") {
        return json(getBusinessUnits());
      }
      if (post && route === "/api/business-units") {
        store.require(req, store.protectedMode);
        const bu = validateBusinessUnit(body);
        const list = getBusinessUnits();
        const idx = list.findIndex((x) => x.id === bu.id);
        const next = idx >= 0 ? list.map((x, i) => (i === idx ? bu : x)) : [...list, bu];
        store.writeCollection("business-units", next);
        return json(bu);
      }
      if (req.method === "GET" && route === "/api/vendors") {
        return json(getVendors());
      }
      if (post && route === "/api/vendors") {
        const user = store.require(req);
        store.authorize(user, "vendor");
        const vendor = validateVendorProfile(body);
        const list = getVendors();
        const idx = list.findIndex((x) => x.id === vendor.id);
        const next = idx >= 0 ? list.map((x, i) => (i === idx ? vendor : x)) : [...list, vendor];
        store.writeCollection("vendors", next);
        return json(vendor);
      }
      if (req.method === "GET" && route === "/api/approvals/board") {
        const docs = [...store.documents()];
        const columns = buildApproverBoard(docs);
        return json({
          columns,
          holders: buildApproverHolders(columns),
          emailLinkDecisions: recordedEmailLinkDecisions(docs),
          runtime: approvalRuntimeInfo(store, await runtime()),
        });
      }
      if (req.method === "GET" && route === "/api/workflows/runtime") {
        const workflowRuntime = await runtime();
        if (typeof workflowRuntime.refresh === "function") await workflowRuntime.refresh();
        return json({
          runtime: workflowRuntime.info(),
          workflows: workflowRuntime.listWorkflows(),
        });
      }
      if (req.method === "GET" && route === "/api/workflows") {
        return json(getWorkflows());
      }
      if (req.method === "GET" && route === "/api/blueprints") {
        return json(getBlueprints());
      }
      if (post && route === "/api/blueprints") {
        const user = store.require(req, true);
        const book = validateBlueprint({
          ...body,
          starter: false,
          scope: body.scope === "org" ? "org" : "my",
          owner: user.name || body.owner || "Alex Morgan",
          ownerUsername: user.username || null,
          updatedAt: new Date().toISOString(),
        });
        check(getWorkflows().some((wf) => wf.id === book.workflowId), "Workflow not found.", 404);
        const list = getBlueprints();
        const idx = list.findIndex((item) => item.id === book.id);
        const next = idx >= 0 ? list.map((item, i) => (i === idx ? { ...item, ...book, starter: item.starter } : item)) : [...list, book];
        store.writeCollection("blueprints", next);
        store.log(user, `Saved blueprint ${book.id}`);
        return json(book);
      }
      if (post && route === "/api/blueprints/autofill") {
        const user = store.require(req);
        store.authorize(user, "import");
        const book = getBlueprints().find((item) => item.id === body.blueprintId);
        check(book, "Blueprint not found.", 404);
        const wf = getWorkflows().find((item) => item.id === book.workflowId);
        check(wf, "Workflow not found.", 404);
        const proposal = await unlocked(user, () =>
          proposeBlueprintAutofill({
            blueprint: book,
            workflow: wf,
            files: body.files,
            ocrPdf: defaultPdfOcr,
          }));
        store.log(user, `Proposed blueprint fields ${book.id}`);
        return json(proposal);
      }
      if (post && route === "/api/blueprints/confirm") {
        const user = store.require(req);
        store.authorize(user, "import");
        const book = getBlueprints().find((item) => item.id === body.blueprintId);
        check(book, "Blueprint not found.", 404);
        const wf = getWorkflows().find((item) => item.id === book.workflowId);
        check(wf, "Workflow not found.", 404);
        const unitId = body.businessUnitId || wf.businessUnitId || null;
        const bu = getBusinessUnits().find((item) => item.id === unitId) || null;
        check(unitId == null || unitId === "" || bu, "Business unit not found. Choose an available business unit.");
        const confirmed = confirmBlueprintAutofill({
          blueprint: book,
          workflow: wf,
          proposal: body.proposal,
          answers: body.answers || {},
          confirmed: body.confirmed === true,
          createdBy: user.name || "Alex Morgan",
          businessUnit: bu,
          globalPolicy: getWorkspacePolicy(),
        });
        const sessions = getWorkflowSessions();
        store.writeCollection("workflow-sessions", [confirmed.session, ...sessions]);
        const workflowRuntime = await runtime();
        const runtimeId = `intake-${confirmed.session.id}`;
        if (!workflowRuntime.getWorkflow(runtimeId)) {
          await workflowRuntime.startWorkflow("guided_intake_session", {
            workflowId: runtimeId,
            input: { sessionId: confirmed.session.id, workflowId: wf.id },
          });
        }
        store.log(user, `Confirmed blueprint ${book.id} into draft intake ${confirmed.session.id}`);
        return json(confirmed);
      }
      if (post && route === "/api/workflows/reverse-tag") {
        const user = store.require(req, true);
        const proposal = await unlocked(user, () =>
          proposeReverseTag({
            file: body.file,
            existingWorkflows: getWorkflows(),
          }));
        store.log(user, `Drafted reverse-tag fields from ${proposal.source?.name || "DOCX"}`);
        return json(proposal);
      }
      if (post && route === "/api/workflows/reverse-tag/save") {
        const user = store.require(req, true);
        const confirmed = confirmReverseTag({
          proposal: body.proposal,
          workflow: body.workflow,
          confirmed: body.confirmed === true,
        });
        const wf = confirmed.workflow;
        const list = getWorkflows();
        const idx = list.findIndex((item) => item.id === wf.id);
        const next = idx >= 0 ? list.map((item, i) => (i === idx ? wf : item)) : [...list, wf];
        store.writeCollection("workflows", next);
        store.log(user, `Saved reverse-tagged workflow ${wf.id}`);
        return json(confirmed);
      }
      if (post && route === "/api/workflows") {
        const user = store.require(req, true);
        const wf = validateWorkflowTemplate(body);
        for (const tpl of wf.templates || []) {
          const lint = lintTemplate(tpl.body || "");
          check(lint.valid, `Template '${tpl.name || tpl.id}' syntax error: ${lint.errors.map((e) => e.message).join(" ")}`);
        }
        const list = getWorkflows();
        const idx = list.findIndex((w) => w.id === wf.id);
        const next = idx >= 0 ? list.map((w, i) => (i === idx ? wf : w)) : [...list, wf];
        store.writeCollection("workflows", next);
        store.log(user, `Saved workflow ${wf.id}`);
        return json(wf);
      }
      if (post && route === "/api/workflows/lint") {
        return json(lintTemplate(body.template || ""));
      }
      if (req.method === "GET" && route === "/api/workflows/sessions") {
        return json(getWorkflowSessions());
      }
      if (req.method === "GET" && route === "/api/front-door") {
        return json(frontDoorView());
      }
      if (req.method === "GET" && route === "/api/surfaces") {
        return json(surfacesView());
      }
      if (post && route === "/api/surfaces") {
        const user = store.require(req);
        store.authorize(user, "import");
        const now = new Date(store.now());
        const actorName = user.name || "Alex Morgan";
        let state = getSurfaces();
        if (body.type === "connect" || body.type === "disconnect") {
          state = setConnection(state, body.provider, body.type === "connect", now);
          store.writeCollection("surfaces", state);
          store.log(user, `${body.type} ${body.provider}`);
          return json({ view: surfacesView() });
        }
        if (body.type === "ingest") {
          const item = requireConnectedItem(state, body.itemId);
          const bytes = readSurfaceBytes(item);
          if (item.kind === "pdf") {
            const preview = await unlocked(user, () => extractIntake(bytes, item.fileName));
            state = markIngested(state, item.id, { now });
            store.writeCollection("surfaces", state);
            store.log(user, `Opened ${item.fileName} from ${item.place} for intake`);
            return json({ kind: "pdf", preview, view: surfacesView() });
          }
          check(item.kind === "docx", "Choose a PDF or DOCX file.");
          const parsed = await unlocked(user, () => readDocx(bytes, item.fileName));
          const doc = create(randomUUID(), parsed, actorName);
          save(doc, user);
          state = markIngested(state, item.id, { matterId: doc.id, now });
          store.writeCollection("surfaces", state);
          store.log(user, `import-docx · ${item.place} · v${doc.revision}`, doc.id);
          return json({ kind: "docx", doc: view(visibleDoc(doc, user)), view: surfacesView() });
        }
        if (body.type === "draft_reply") {
          const drafted = createDraftReply(state, body.itemId, { body: body.body, author: actorName, now });
          store.writeCollection("surfaces", drafted.state);
          store.log(user, `Draft reply for ${body.itemId}`);
          return json({ reply: drafted.reply, view: surfacesView() });
        }
        if (body.type === "save_reply") {
          const saved = saveDraftReply(state, body.replyId, body.body);
          store.writeCollection("surfaces", saved.state);
          return json({ reply: saved.reply, view: surfacesView() });
        }
        if (body.type === "confirm_reply") {
          const confirmed = confirmDraftReply(state, body.replyId, {
            credentials: mailboxCredentialsConfigured(env),
            now,
          });
          store.writeCollection("surfaces", confirmed.state);
          store.log(user, `Confirmed reply ${body.replyId}; Quill did not send mail`);
          return json({ reply: confirmed.reply, view: surfacesView() });
        }
        if (body.type === "prepare_card") {
          check(typeof body.docId === "string" && store.has(body.docId), "Document not found", 404);
          const doc = store.load(body.docId);
          checkEmailApprovalAccess(store, doc.id);
          const inputs = approvalInputs(doc);
          let steps = evaluateApprovals(doc, inputs);
          const step = savedApproval(doc, steps, body.stepId);
          check(step.status === "pending", "Only pending approvals can receive a card.", 409);
          const emailLink = mintEmailApprovalToken({
            reviewId: doc.id,
            stepId: step.id,
            assignee: step.assigneeUsername || step.assignee,
            secret: store.approvalSecret(),
            now: store.now(),
          });
          step.emailTokenDigest = emailLink.digest;
          step.emailTokenUsed = false;
          setApprovals(doc, steps);
          save(doc, user);
          const approval = {
            docId: doc.id,
            title: doc.title,
            stepId: step.id,
            approverLabel: step.approverLabel || step.approverRole,
            assignee: step.assignee || null,
          };
          const card = wrapApprovalCard({
            channel: body.channel,
            approval,
            signedPath: `/?view=approve&token=${encodeURIComponent(emailLink.token)}`,
            now,
          });
          state = prepareApprovalCard(state, card);
          store.writeCollection("surfaces", state);
          store.log(user, `Draft ${card.channelLabel} card for ${doc.id}`, doc.id);
          return json({ card, view: surfacesView() });
        }
        if (body.type === "confirm_card") {
          const confirmed = confirmApprovalCard(state, body.cardId, {
            credentials: chatCredentialsConfigured(env),
            now,
          });
          store.writeCollection("surfaces", confirmed.state);
          store.log(user, `Confirmed ${confirmed.card.channelLabel} card; Quill did not post chat`);
          return json({ card: confirmed.card, view: surfacesView() });
        }
        check(false, "Unknown mail and drive action.");
      }
      if (post && route === "/api/front-door") {
        const user = store.require(req);
        store.authorize(user, "import");
        const packets = mergeFrontDoorPackets(getFrontDoorPackets(), getWorkflowSessions());
        const now = new Date(store.now()).toISOString();
        const actorName = user.name || "Alex Morgan";
        if (body.type === "ingest") {
          const packet = normalizePacket({ ...body.packet, requester: body.packet?.requester || actorName }, { now });
          check(!packets.some((item) => item.id === packet.id), "That packet is already in the Front Door.", 409);
          store.writeCollection("front-door-packets", [packet, ...packets]);
          store.log(user, `Received Front Door packet ${packet.id}`);
          return json({ packet, view: frontDoorView() });
        }
        const targets = body.type === "triage_all"
          ? packets.filter((packet) => packet.status === "inbox")
          : packets.filter((packet) => packet.id === body.packetId);
        check(body.type === "triage_all" || targets.length, "Packet not found.", 404);
        const nextPackets = [...packets];
        const sessions = getWorkflowSessions();
        let sessionsChanged = false;
        for (const packet of targets) {
          if (packet.status !== "inbox") continue;
          let decision;
          if (body.type === "decide") {
            decision = {
              action: body.action,
              ruleId: "counsel",
              reason: body.action === "skip" ? "Counsel skipped this packet." : "Counsel opened a review for this packet.",
              citations: [],
              aiUsed: false,
            };
          } else {
            decision = evaluateTriage(packet);
            if (decision.action === "needs_human_review" && body.useAi === true && store.aiEnabled() && provider) {
              try {
                const raw = await store.outsideTransaction(() => provider.complete({
                  system: 'Return JSON only: {"action":"create_review"|"skip","quote":"exact packet wording","reason":"short reason"}. The quote must appear in the packet.',
                  input: JSON.stringify({
                    title: packet.title,
                    subject: packet.subject,
                    body: packet.body,
                    attachment: packet.attachment,
                  }),
                }));
                const cited = applyCitedAiTriage(packet, JSON.parse(raw));
                if (cited) decision = cited;
              } catch {
                // Keep the deterministic Needs Human Review result when cited AI is unavailable.
              }
            }
            if (decision.action === "needs_human_review") {
              if (body.type === "triage") check(false, "No deterministic rule matched. Create a review or skip this packet.");
              continue;
            }
          }
          let updated = applyPacketDecision(packet, decision, { actor: actorName, now });
          if (decision.action === "create_review") {
            const sourceText = packet.attachment?.text || packet.body || packet.title;
            const parsed = textToClauses(sourceText, packet.title);
            const createdDoc = create(randomUUID(), parsed, actorName);
            createdDoc.businessUnitId = packet.businessUnitId || null;
            const name = String(packet.counterpartyName || "").trim().toLowerCase();
            const vendor = packet.vendorId
              ? getVendors().find((item) => item.id === packet.vendorId)
              : name && getVendors().find((item) => item.legalName.toLowerCase().includes(name) || (item.aliases || []).some((alias) => alias.toLowerCase() === name));
            createdDoc.vendorId = vendor?.id || packet.vendorId || null;
            createdDoc.dealVariables = {
              ...(packet.counterpartyName && { counterpartyName: packet.counterpartyName }),
              ...(packet.requester && { businessRequester: packet.requester }),
            };
            createdDoc.lifecycle = transitionLifecycle(createdDoc, {
              to: "internal_review",
              actor: actorName,
              reason: decision.reason,
            });
            save(createdDoc, user);
            updated = { ...updated, linkedReviewId: createdDoc.id };
            if (packet.sessionId) {
              const index = sessions.findIndex((session) => session.id === packet.sessionId);
              if (index >= 0 && !sessions[index].linkedReviewId) {
                sessions[index] = { ...sessions[index], linkedReviewId: createdDoc.id };
                sessionsChanged = true;
              }
            }
          }
          const at = nextPackets.findIndex((item) => item.id === packet.id);
          if (at >= 0) nextPackets[at] = updated;
          else nextPackets.unshift(updated);
        }
        store.writeCollection("front-door-packets", nextPackets);
        if (sessionsChanged) store.writeCollection("workflow-sessions", sessions);
        store.log(user, body.type === "triage_all" ? "Applied Front Door triage rules" : `Triaged Front Door packet ${body.packetId}`);
        return json({ view: frontDoorView() });
      }
      const updatingIntake = route === "/api/workflows/sessions/update";
      const pushingIntake = route === "/api/workflows/sessions/push";
      if (post && (route === "/api/workflows/sessions" || updatingIntake || pushingIntake)) {
        const user = store.require(req);
        store.authorize(user, "import");
        const stale = "This intake has changed. Reload the saved intake before continuing.";
        let source;
        if (updatingIntake || pushingIntake) {
          check(typeof body.sessionId === "string" && body.sessionId.trim(), "A saved intake ID is required.");
          source = getWorkflowSessions().find((s) => s.id === body.sessionId);
          check(source, "Saved intake not found or no longer available.", 404);
          check(
            body.workflowId === undefined || body.workflowId === source.workflowId,
            "The saved intake belongs to a different workflow.", 409,
          );
          if (pushingIntake && body.expectedRevision !== undefined) check(body.expectedRevision === source.revision, stale, 409);
        } else {
          check(
            body.sessionId === undefined && body.expectedRevision === undefined,
            "Use the update endpoint to continue a saved intake.",
          );
        }
        const target = pushingIntake ? body.targetWorkflowId : source?.workflowId ?? body.workflowId;
        const wf = getWorkflows().find((w) => w.id === target);
        check(wf, "Workflow not found.", 404);
        const input = pushingIntake ? {} : body.variables ?? body.answers ?? {};
        check(typeof input === "object" && !Array.isArray(input), "Provide intake answers as an object.");
        const savedUnit = source?.businessUnitId ?? source?.variables?.businessUnitId ?? source?.variables?.buId;
        const unitId = body.businessUnitId !== undefined
          ? body.businessUnitId
          : input.businessUnitId ?? input.buId ?? savedUnit ?? wf.businessUnitId;
        const bu = getBusinessUnits().find((b) => b.id === unitId) || null;
        check(unitId == null || unitId === "" || bu, "Business unit not found. Choose an available business unit.");
        const options = {
          createdBy: user.name || body.author || "Alex Morgan",
          businessUnit: bu,
          draft: body.draft === true,
          expectedRevision: body.expectedRevision,
          globalPolicy: getWorkspacePolicy(),
        };
        const session = pushingIntake
          ? pushSessionToWorkflow(source, wf, options)
          : updatingIntake
            ? updateWorkflowSession(wf, source, input, options)
            : createWorkflowSession(wf, input, options);
        const generate = session.status === "ready" && session.deflection.action !== "offer_our_paper" &&
          body.generate !== false && (!updatingIntake || body.regenerate !== false);
        if (updatingIntake) {
          // Keep the original Data Manager regeneration API for unlinked packets.
          const packet = source.generatedArtifacts?.length;
          check(body.expectedRevision !== undefined || (packet && generate && !body.openAsReview),
            "Provide the saved intake's expectedRevision.", 409);
          if (source.completedAt || packet || ["completed", "generated", "escalated"].includes(source.status)) {
            check(packet && (generate || session.status === "kicked_out"),
              "This intake is complete. Reuse its details to start a new draft.", 409);
          }
        }
        let artifacts = [];
        let createdDoc;
        const rawValue = session.variables.contractValueUsd;
        const value = rawValue == null || String(rawValue).trim() === "" ? null : Number(rawValue);
        const dealVariables = {
          ...(Number.isFinite(value) && value >= 0 && { contractValueUsd: value }),
          ...(session.variables.effectiveDate && { effectiveDate: session.variables.effectiveDate }),
          ...(typeof session.variables.includesRegulatedData === "boolean" && {
            includesRegulatedData: session.variables.includesRegulatedData,
          }),
          ...(session.variables.paperOrigin && { paperOrigin: session.variables.paperOrigin }),
        };
        if (session.status === "kicked_out") {
          const name = String(session.variables.counterpartyName || "").trim().toLowerCase();
          const vMatch = name && getVendors().find((v) => v.legalName.toLowerCase().includes(name));
          const title = `${session.variables.counterpartyName || "Vendor"} · ${wf.name}`;
          createdDoc = create(
            randomUUID(),
            {
              title,
              clauses: [
                { id: "p1", kind: "title", text: title },
                {
                  id: "p2",
                  kind: "p",
                  text: `Intake kickout routed to Legal Review Desk. Counterparty: ${session.variables.counterpartyName || "TBD"}. Estimated Contract Value: ${dealVariables.contractValueUsd == null ? "Not provided" : `USD ${value.toLocaleString("en-US")}`}. Effective Date: ${session.variables.effectiveDate || "TBD"}.`,
                },
              ],
            },
            user.name || "Alex Morgan",
          );
          createdDoc.businessUnitId = bu?.id || null;
          createdDoc.vendorId = vMatch?.id || null;
          createdDoc.dealVariables = {
            ...dealVariables,
            ...(session.variables.counterpartyName && { counterpartyName: session.variables.counterpartyName }),
            ...(session.createdBy && { businessRequester: session.createdBy }),
          };
          createdDoc.lifecycle = transitionLifecycle(createdDoc, {
            to: "internal_review",
            actor: user.name || "Intake Router",
            reason: session.deflection.message,
          });
        } else if (generate) {
          artifacts = await unlocked(user, () => generatePacket(wf, session));
          check(isDeepStrictEqual(wf, getWorkflows().find((w) => w.id === target)) &&
            isDeepStrictEqual(bu, getBusinessUnits().find((b) => b.id === unitId) || null),
            "The workflow or business unit changed. Reload the intake and try again.", 409);
          session.generatedArtifacts = artifacts.map(({ docxBase64: _b, ...meta }) => meta);
          if (body.openAsReview && artifacts[0]?.doc) {
            // Label the workspace copy, not the legal text or the exported file.
            const id = randomUUID();
            const title = [session.variables.counterpartyName, artifacts[0].name || wf.name, id.slice(0, 8)]
              .filter(Boolean).join(" · ");
            createdDoc = create(id, { ...artifacts[0].doc, title }, user.name || "Alex Morgan");
            createdDoc.businessUnitId = bu?.id || null;
            createdDoc.dealVariables = {
              ...dealVariables,
              paperOrigin: "our_paper",
              ...(session.variables.counterpartyName && { counterpartyName: session.variables.counterpartyName }),
              ...(session.createdBy && { businessRequester: session.createdBy }),
            };
          }
        }
        if (createdDoc) session.linkedReviewId = createdDoc.id;
        session.completedAt = generate || session.status === "kicked_out" ? session.updatedAt : null;
        const runtimeId = `intake-${session.id}`;
        const workflowRuntime = await runtime();
        if (!workflowRuntime.getWorkflow(runtimeId)) {
          await workflowRuntime.startWorkflow("guided_intake_session", {
            workflowId: runtimeId,
            input: { sessionId: session.id, workflowId: wf.id },
          });
        }

        // Assembly yields to other requests. Check again immediately before
        // writing either the matter or the session.
        const sessions = getWorkflowSessions();
        if (source) check(sessions.find((s) => s.id === source.id)?.revision === source.revision, stale, 409);
        if (createdDoc) save(createdDoc, user);
        const next = updatingIntake
          ? sessions.map((s) => (s.id === session.id ? session : s))
          : [session, ...sessions];
        store.writeCollection("workflow-sessions", next);
        await workflowRuntime.signalWorkflow(runtimeId, "submitAnswers", {
          status: generate ? "completed" : session.status,
          revision: session.revision,
          linkedReviewId: session.linkedReviewId,
          variables: session.variables,
        });
        return json(pushingIntake ? { session } : { session, artifacts });
      }
      const id = url.searchParams.get("id") || "sample";
      if (post && route === "/api/assignments") {
        check(store.protectedMode, "Account assignments require a protected workspace.", 403);
        const owner = store.require(req, true);
        const doc = store.load(id);
        const account = assignableAccounts(store, id).find((u) => u.username === body.username);
        check(account, "Choose an active owner or reviewer with access to this matter.");
        check(["matter", "approval", "obligation"].includes(body.kind), "Choose an assignment type.");
        const current = (username) => check(body.expectedUsername === (username ?? null),
          "The assignment changed. Refresh before assigning again.", 409);
        let target = id;
        let stepId;
        if (body.kind === "obligation") {
          const obligations = getObligations();
          const item = obligations.find((row) => row.docId === id && row.id === body.obligationId);
          check(item, "Obligation not found.", 404);
          current(item.ownerUsername);
          item.ownerUsername = account.username;
          item.owner = account.name;
          item.updatedAt = new Date(store.now()).toISOString();
          item.updatedBy = owner.username;
          target = item.id;
          store.writeCollection("obligations", obligations);
        } else {
          if (body.kind === "matter") {
            current(doc.ownerUsername);
            doc.owner = account.name;
            doc.ownerUsername = account.username;
          } else {
            const inputs = approvalInputs(doc);
            const step = evaluateApprovals(doc, inputs).find((s) => s.id === body.stepId);
            check(step && isOpenApproval(step) && step.status === body.expectedStatus,
              "This approval changed. Refresh before assigning again.", 409);
            current(step.assigneeUsername);
            target = step.approverRole;
            doc.approverUsernames = { ...doc.approverUsernames, [target]: account.username };
            await refreshApprovalRoute(doc, evaluateApprovals(doc, inputs));
            stepId = doc.approvals.find((s) => s.approverRole === target && s.status !== "superseded").id;
          }
          save(doc);
        }
        const summary = `Assigned ${body.kind} ${target} to @${account.username}`;
        store.log(owner, summary, id);
        recordProvenance({
          docId: id, eventType: `assignment.${body.kind}`, actor: owner.username, outputSummary: summary,
          metadata: { target, previous: body.expectedUsername, username: account.username },
        });
        return json({ username: account.username, stepId });
      }
      if (req.method === "GET" && documentReads.has(route)) {
        const doc = store.load(id);
        if (route === "/api/events") {
          const set = clients.get(id) || new Set();
          clients.set(id, set);
          const client = {
            name: actor.name || (url.searchParams.get("name") || "Guest").slice(0, 80),
            token: store.token(req),
            res,
          };
          res.writeHead(200, { "Content-Type": "text/event-stream", Connection: "keep-alive" });
          set.add(client);
          broadcast(set);
          res.write(`event: update\ndata: ${doc.revision}\n\n`);
          const keepalive = setInterval(() => {
            if (!store.session(req).role) return res.end();
            res.write(": online\n\n");
          }, 15000);
          res.on("close", () => {
            clearInterval(keepalive);
            set.delete(client);
            if (!set.size) clients.delete(id);
            broadcast(set);
          });
          return;
        }
        if (route === "/api/doc") {
          store.log(actor, "Read review", id);
          return json({
            ...view(visibleDoc(doc, actor)),
            lifecycle: normalizeLifecycle(
              doc,
              resolveEffectivePolicy(getWorkspacePolicy(), getBusinessUnits().find((b) => b.id === doc.businessUnitId) || null),
            ),
            memoryCitations: attachMemoryCitations(doc, getMemory()),
          });
        }
        if (route === "/api/consistency") {
          return json(checkConsistency(doc));
        }
        if (route === "/api/hygiene") {
          const linked = loadLinkedProject(id);
          const aiEnabled = store.aiEnabled() && Boolean(provider);
          return json({
            ...checkHygiene(doc, { attachments: linked.attachments }),
            scopeDisclosure: buildScopeDisclosure(doc, {
              aiEnabled,
              promptVersion: aiEnabled ? FIRST_PASS_VERSION : null,
              attachments: linked.attachments,
            }),
            hiddenRedlines: hiddenRedlines(doc),
          });
        }
        if (route === "/api/provenance") {
          const format = url.searchParams.get("format");
          const ledger = getProvenance();
          if (format === "json") {
            res.writeHead(200, {
              "Content-Type": "application/json; charset=utf-8",
              "Content-Disposition": `attachment; filename="quill-provenance-${doc.id}.json"`,
            });
            return res.end(JSON.stringify(exportProvenanceJson(ledger, { docId: doc.id }), null, 2));
          }
          if (format === "pdf") {
            res.writeHead(200, {
              "Content-Type": "application/pdf",
              "Content-Disposition": `attachment; filename="quill-provenance-${doc.id}.pdf"`,
            });
            return res.end(exportProvenancePdf(ledger, { docId: doc.id }));
          }
          store.log(actor, "Read provenance", doc.id);
          return json(matterProvenanceView(ledger, doc.id));
        }
        if (route === "/api/risk") {
          const linked = loadLinkedProject(id);
          const playbook = resolvePlaybook(doc.settings || {}, savedPlaybooks(doc.settings, actor));
          return json({
            risk: scoreDocumentRisk(doc, {
              playbook,
              attachments: linked.attachments,
              dealContext: [linked.project?.instructions, doc.settings?.context, doc.settings?.instructions]
                .filter(Boolean)
                .join("\n"),
              policy: resolveEffectivePolicy(getWorkspacePolicy(), getBusinessUnits().find((b) => b.id === doc.businessUnitId) || null),
            }),
            scorecard: computePlaybookScorecard(doc, playbook),
          });
        }
        if (route === "/api/lifecycle") {
          const inputs = approvalInputs(doc);
          const { businessUnit: bu, vendor } = inputs;
          const policy = resolveEffectivePolicy(getWorkspacePolicy(), bu);
          const lifecycle = normalizeLifecycle(doc, policy);
          const linked = loadLinkedProject(id);
          const gate = checkActivationGate(doc, {
            approvals: evaluateApprovals(doc, inputs),
            attachments: linked.attachments,
            verifiedMetadata: inputs.verifiedMetadata,
          });
          lifecycle.activationGate = { ...lifecycle.activationGate, approvalsComplete: gate.approvalsComplete, verifiedMetadata: gate.verifiedMetadata };
          return json({
            lifecycle,
            gate,
            businessUnit: bu,
            vendor,
            vendorSource: inputs.vendorSource,
            policy,
            dealVariables: doc.dealVariables || {},
            dealMetrics: extractDealMetrics(doc),
            crm: crmPayload(doc),
            vendorRecord: buildVendorMatterRecord(doc, {
              vendor,
              vendorSource: inputs.vendorSource,
              businessUnit: bu,
            }),
            tags: normalizeMatterTags(doc.tags),
          });
        }
        if (route === "/api/drafting") {
          const playbook = resolvePlaybook(doc.settings || {}, savedPlaybooks(doc.settings, actor));
          const contracts = [...store.reviewIndex()];
          const owners = contracts.map((row) => row.owner).filter(Boolean);
          const accounts = store.protectedMode ? assignableAccounts(store, doc.id) : [];
          return json(draftingPayload(doc, {
            playbook,
            contracts,
            people: draftingPeople({
              actor: actor?.name,
              owner: doc.owner,
              owners,
              accounts,
            }),
            ai: {
              enabled: store.aiEnabled() && Boolean(provider),
              provider: providerLabel(provider),
            },
          }));
        }
        if (route === "/api/approvals") {
          const workflowRuntime = await runtime();
          const inputs = approvalInputs(doc);
          const steps = evaluateApprovals(doc, inputs);
          return json({
            approvals: steps,
            ...(inputs.accounts && actor.role === "owner" && { accounts: inputs.accounts }),
            owner: doc.owner,
            ownerUsername: doc.ownerUsername,
            workflow: approvalWorkflow(workflowRuntime, doc, steps),
            runtime: approvalRuntimeInfo(store, workflowRuntime),
          });
        }
        if (route === "/api/version") {
          store.log(actor, "Read version", id);
          return json(
            doc.versions.find((v) => v.revision === Number(url.searchParams.get("revision")))?.snapshot ||
              null,
          );
        }
      }
      if (post && route === "/api/playbooks/generate") {
        const owner = store.require(req, store.protectedMode);
        check(typeof body.text === "string" && body.text.trim(), "Choose a TXT or DOCX file with text.");
        check(body.text.length <= 50000, "Playbook source must be 50,000 characters or less.");
        const { enabled, run } = modelRequest(owner, () => store.has(id) ? store.load(id).revision : null);
        const draft = await run(() => collectPlaybookDraft(body.text, body.name, {
          enabled,
          complete: enabled
            ? (request) =>
                complete(
                  provider,
                  { ...request, schema: playbookGenerateSchema },
                  { timeoutMs, secrets },
                )
            : undefined,
        }));
        if (enabled) rememberUsage(owner, "AI playbook generate", store.has(id) ? id : null, PLAYBOOK_GENERATE_VERSION);
        return json({ ...draft, promptVersion: PLAYBOOK_GENERATE_VERSION });
      }
      if (post && route === "/api/playbooks/import") {
        store.require(req, store.protectedMode);
        check(
          (typeof body.text === "string" && body.text.trim()) ||
            (typeof body.dataBase64 === "string" && body.dataBase64) ||
            (body.json && typeof body.json === "object") ||
            (Array.isArray(body.clauses) && body.clauses.length),
          "Choose a TXT, DOCX, or JSON file with text.",
        );
        if (typeof body.text === "string") check(body.text.length <= 50000, "Playbook source must be 50,000 characters or less.");
        const upload = await readPlaybookUpload(body);
        const draft = importPlaybook({
          ...upload,
          name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : upload.name,
          paper: body.paper,
          visibility: body.visibility,
        });
        return json(draft);
      }
      if (post && route === "/api/comment-draft") {
        check(typeof body.clauseId === "string" && body.clauseId, "Choose a paragraph to draft a comment.");
        check(store.has(id), "Document not found", 404);
        const { enabled, run, inputs: { doc, playbook } } = modelRequest(actor, () => {
          const doc = store.load(id);
          return { doc, playbook: activePlaybook(doc, savedPlaybooks(doc.settings, actor)) };
        });
        const draft = await run(() => collectCommentDraft(
          doc,
          { clauseId: body.clauseId, style: body.style || "internal" },
          {
            enabled,
            playbook,
            complete: enabled
              ? (request) =>
                  complete(
                    provider,
                    { ...request, schema: commentDraftSchema },
                    { timeoutMs, secrets },
                  )
              : undefined,
          },
        ));
        if (enabled) rememberUsage(actor, "AI comment draft", id, draft.promptVersion);
        return json({ ...draft, revision: doc.revision });
      }
      if (post && route === "/api/assist") {
        check(typeof body.question === "string" && body.question.trim(), "Ask a question about this contract.");
        check(body.question.length <= 500, "Question must be 500 characters or less.");
        check(store.has(id), "Document not found", 404);
        const { enabled, run, inputs: doc } = modelRequest(actor, () => store.load(id));
        const result = await run(() => assistBrief(doc, body.question, {
          enabled,
          complete: enabled
            ? ({ question, party, spans }) =>
                complete(
                  provider,
                  {
                    system: briefSystem,
                    input: JSON.stringify({ question, party, spans }),
                    schema: briefSchema,
                  },
                  { timeoutMs, secrets },
                )
            : undefined,
        }));
        if (enabled) rememberUsage(actor, "AI assist", id, result.generated ? PROMPT_VERSION : null);
        recordProvenance({
          docId: doc.id,
          eventType: "brief.ask",
          actor: actor.name || "Reviewer",
          model: result.generated ? aiModel() : "deterministic",
          promptVersion: result.generated ? PROMPT_VERSION : null,
          input: { revision: doc.revision },
          outputSummary: result.generated
            ? "Cited brief answer recorded from verified spans."
            : "Brief used local evidence with cited AI off or unverified.",
          citations: result.citations || [],
          metadata: {
            governed: true,
            ...playbookProvenance(doc),
            verifiedSpans: (result.citations || []).map((citation) => ({
              clauseId: citation.clauseId,
              start: citation.start,
              end: citation.end,
              quote: String(citation.quote || "").slice(0, 400),
              verified: true,
              source: "brief",
            })),
            aiEnabled: Boolean(result.generated),
          },
        });
        return json({
          ...result,
          revision: doc.revision,
          promptVersion: result.generated ? PROMPT_VERSION : null,
        });
      }
      if (req.method === "GET" && route === "/api/projects") {
        const reviewId = url.searchParams.get("reviewId");
        const items = [...store.projects()].map((project) =>
          publicProject(project, store.attachmentsFor(project)),
        );
        if (reviewId) return json(items.find((item) => item.reviewIds.includes(reviewId)) || null);
        return json(items.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))));
      }
      if (req.method === "GET" && route === "/api/project") {
        const projectId = url.searchParams.get("projectId");
        const reviewId = url.searchParams.get("id") || url.searchParams.get("reviewId");
        const project = projectId ? store.loadProject(projectId) : store.projectForReview(reviewId || "sample");
        if (!project) return json(null);
        store.log(actor, "Read project", reviewId || project.reviewIds[0] || null);
        return json(publicProject(project, store.attachmentsFor(project)));
      }
      if (req.method === "GET" && route === "/api/precedent") {
        const reviewId = url.searchParams.get("id") || "sample";
        check(store.has(reviewId), "Document not found", 404);
        const doc = store.load(reviewId);
        const clauseId = url.searchParams.get("clauseId");
        const clause = doc.clauses.find((item) => item.id === clauseId) || doc.clauses.find((item) => item.kind === "p");
        const query = url.searchParams.get("q") || clause?.text || "";
        const found = acceptedPrecedent(query, [...store.documents()], { excludeId: reviewId });
        store.log(actor, "Read workspace precedent", reviewId);
        return json({ ...found, label: PRECEDENT_LABEL, clauseId: clause?.id || null });
      }
      // Layer 5: Tabular Review Matrix
      if (req.method === "GET" && route === "/api/matrix") {
        const matrices = getMatrices().filter((matrix) => matrixVisibleTo(matrix, actor));
        const matrixId = url.searchParams.get("matrixId");
        const found = matrixId ? matrices.find((m) => m.id === matrixId) : null;
        if (matrixId && url.searchParams.get("format") === "csv") {
          check(found, "Matrix not found", 404);
          res.writeHead(200, {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="${found.id}.csv"`,
          });
          return res.end(
            exportMatrixCsv(found, {
              privilegeHeader: Boolean(getWorkspacePolicy().privilegeHeadersOnInternalNotes),
            }),
          );
        }
        if (matrixId && url.searchParams.get("format") === "xlsx") {
          check(found, "Matrix not found", 404);
          const bytes = await exportMatrixXlsx(found, {
            privilegeHeader: Boolean(getWorkspacePolicy().privilegeHeadersOnInternalNotes),
          });
          res.writeHead(200, {
            "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            "Content-Disposition": `attachment; filename="${found.id}.xlsx"`,
          });
          return res.end(Buffer.from(bytes));
        }
        const accounts = store.protectedMode
          ? (store.meta?.users || [])
              .filter((user) => user.role && user.role !== "disabled")
              .map(({ username, name, role }) => ({ username, name, role }))
          : [];
        return json({
          defaultColumns: DEFAULT_MATRIX_COLUMNS,
          matrices,
          accounts,
        });
      }
      if (post && route === "/api/matrix") {
        const user = store.require(req);
        store.authorize(user, "round");
        const docs = [...store.documents()];
        let matrices = getMatrices();
        const visibleIndex = (matrixId) => {
          const idx = matrices.findIndex((m) => m.id === matrixId);
          check(idx >= 0 && matrixVisibleTo(matrices[idx], user), "Matrix not found", 404);
          return idx;
        };

        if (body.type === "create" || !body.type) {
          const selectedDocs =
            Array.isArray(body.docIds) && body.docIds.length
              ? docs.filter((d) => body.docIds.includes(d.id))
              : docs;
          const matrix = createMatrix({
            name: body.name || "Portfolio Review Matrix",
            columns: body.columns,
            docs: selectedDocs,
            createdBy: user.username || user.name || "owner",
            visibility: body.visibility,
            sharedWith: body.sharedWith,
          });
          matrices = [matrix, ...matrices];
          store.writeCollection("matrices", matrices);
          store.log(user, `Created matrix · ${matrix.name}`, null);
          return json({ matrix });
        }
        if (body.type === "audit") {
          const idx = visibleIndex(body.matrixId);
          const updated = auditMatrixCell(matrices[idx], {
            docId: body.docId,
            columnId: body.columnId,
            status: body.status,
            value: body.value,
            notes: body.notes,
            actor: user.name || body.author || "Reviewer",
          });
          matrices = matrices.map((m, i) => (i === idx ? updated : m));
          store.writeCollection("matrices", matrices);
          store.log(user, `Audited matrix cell · ${body.columnId}`, body.docId);
          return json({ matrix: updated });
        }
        if (body.type === "rerun") {
          const idx = visibleIndex(body.matrixId);
          if (body.docId && body.columnId) {
            const doc = docs.find((item) => item.id === body.docId);
            check(doc, "Document not found", 404);
            const matrix = rerunMatrixCell(matrices[idx], doc, {
              docId: body.docId,
              columnId: body.columnId,
              force: Boolean(body.force),
            });
            matrices = matrices.map((m, i) => (i === idx ? matrix : m));
            store.writeCollection("matrices", matrices);
            store.log(user, `Re-ran matrix cell · ${body.columnId}`, body.docId);
            return json({ matrix, summary: { docCount: 1, refreshedCount: 1, preservedCount: 0 } });
          }
          const { matrix, summary } = await rerunMatrix(matrices[idx], docs, {
            workflowRuntime: await runtime(),
            force: Boolean(body.force),
          });
          matrices = matrices.map((m, i) => (i === idx ? matrix : m));
          store.writeCollection("matrices", matrices);
          store.log(user, `Re-ran matrix · ${matrix.name}`, null);
          return json({ matrix, summary });
        }
        if (body.type === "column") {
          const idx = visibleIndex(body.matrixId);
          const matrix = addMatrixColumn(matrices[idx], docs, body.column || body);
          matrices = matrices.map((m, i) => (i === idx ? matrix : m));
          store.writeCollection("matrices", matrices);
          store.log(user, `Added matrix column · ${matrix.columns.at(-1).label}`, null);
          return json({ matrix });
        }
        if (body.type === "share") {
          const idx = visibleIndex(body.matrixId);
          check(
            user.role === "owner" || matrices[idx].createdBy === (user.username || user.name),
            "Only the matrix owner can change sharing.",
            403,
          );
          const matrix = shareMatrix(matrices[idx], body, user.username || user.name);
          matrices = matrices.map((m, i) => (i === idx ? matrix : m));
          store.writeCollection("matrices", matrices);
          store.log(user, `Updated matrix sharing · ${matrix.name}`, null);
          return json({ matrix });
        }
        check(false, "Unknown matrix action.");
      }
      // Layer 5: Contract Families & Cross-Doc Precedence
      if (req.method === "GET" && route === "/api/families") {
        const docs = [...store.documents()];
        const docsById = new Map(docs.map((d) => [d.id, d]));
        const families = getFamilies();
        const trees = families.map((f) => buildFamilyTree(f, docsById));
        const reviewId = url.searchParams.get("id");
        let precedence = null;
        let context = null;
        if (reviewId && docsById.has(reviewId)) {
          const fam = families.find((f) => (f.members || []).some((m) => m.docId === reviewId));
          if (fam) {
            precedence = resolveFamilyPrecedence(docsById.get(reviewId), fam, docsById, url.searchParams.get("topic"));
            context = reviewFamilyContext(docsById.get(reviewId), fam, docsById);
          }
        }
        return json({ families: trees, rawFamilies: families, precedence, context });
      }
      if (post && route === "/api/families") {
        const user = store.require(req);
        store.authorize(user, "round");
        const docs = [...store.documents()];
        const docsById = new Map(docs.map((d) => [d.id, d]));
        let families = getFamilies();

        if (body.type === "create" || !body.type) {
          const members = Array.isArray(body.members) ? body.members : [];
          for (const member of members) check(store.has(member.docId), "Document not found", 404);
          const fam = createFamily({
            name: body.name,
            counterparty: body.counterparty,
            vendorId: body.vendorId || null,
            buId: body.buId || null,
            members,
          });
          families = [fam, ...families];
          store.writeCollection("families", families);
          store.log(user, `Created contract family · ${fam.name}`, null);
          return json({ family: buildFamilyTree(fam, docsById), raw: fam });
        }
        if (body.type === "link") {
          const idx = families.findIndex((f) => f.id === body.familyId);
          check(idx >= 0, "Contract family not found", 404);
          check(store.has(body.docId), "Document not found", 404);
          if (body.parentDocId) check(store.has(body.parentDocId), "Parent document not found", 404);
          const linkedDoc = docsById.get(body.docId);
          const updated = linkFamilyMember(families[idx], {
            docId: body.docId,
            docType: body.docType || inferDocType(linkedDoc?.title),
            parentDocId: body.parentDocId || null,
            effectiveDate: body.effectiveDate || null,
            precedenceNote: body.precedenceNote || "",
          });
          families = families.map((f, i) => (i === idx ? updated : f));
          store.writeCollection("families", families);
          const precedence = resolveFamilyPrecedence(docsById.get(body.docId), updated, docsById);
          store.log(user, `Linked ${body.docType || "doc"} to family ${updated.name}`, body.docId);
          return json({ family: buildFamilyTree(updated, docsById), precedence });
        }
        if (body.type === "unlink") {
          const idx = families.findIndex((f) => f.id === body.familyId);
          check(idx >= 0, "Contract family not found", 404);
          const updated = unlinkFamilyMember(families[idx], body.docId);
          families = families.map((f, i) => (i === idx ? updated : f));
          store.writeCollection("families", families);
          store.log(user, `Unlinked document from family ${updated.name}`, body.docId);
          return json({ family: buildFamilyTree(updated, docsById) });
        }
        check(false, "Unknown family action.");
      }
      // Layer 5: Portfolio Risk Map, Horizon Brief, Faceted Cmd+K Search & Multi-Doc Q&A
      if (req.method === "GET" && route === "/api/portfolio") {
        const docs = [...store.documents()];
        const riskMap = buildPortfolioRiskMap(docs, {
          vendors: getVendors(),
          businessUnits: getBusinessUnits(),
          now: new Date(),
          policy: getWorkspacePolicy(),
        });
        const horizon = buildHorizonBrief(docs, {
          now: new Date(),
          obligations: getObligations(),
          standingRules: getStandingRules(),
        });
        return json({ riskMap, horizon });
      }
      if (req.method === "GET" && route === "/api/search") {
        const docs = [...store.documents()];
        const q = url.searchParams.get("q") || "";
        const filters = parseSearchFilters({
          facet: url.searchParams.get("facet") || "all",
          expiry: url.searchParams.get("expiry") || "",
          tags: url.searchParams.get("tags") || url.searchParams.get("tag") || "",
          owner: url.searchParams.get("owner") || "",
          counterparty: url.searchParams.get("counterparty") || "",
          buId: url.searchParams.get("buId") || undefined,
          vendorId: url.searchParams.get("vendorId") || undefined,
          lifecycleState: url.searchParams.get("lifecycleState") || undefined,
          minRisk: url.searchParams.has("minRisk") ? Number(url.searchParams.get("minRisk")) : undefined,
          maxRisk: url.searchParams.has("maxRisk") ? Number(url.searchParams.get("maxRisk")) : undefined,
          minValueUsd: url.searchParams.has("minValueUsd") ? Number(url.searchParams.get("minValueUsd")) : undefined,
          hasHiddenRedlines: url.searchParams.get("hasHiddenRedlines") === "true" ? true : undefined,
          limit: url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : undefined,
        });
        const catalog = {
          vendors: getVendors(),
          playbooks: [...store.savedPolicies()].filter((item) => playbookVisibleTo(item, actor)),
          workflows: getWorkflows(),
          obligations: getObligations(),
          now: new Date(),
        };
        const faceted = url.searchParams.has("facet") || url.searchParams.has("expiry") ||
          url.searchParams.has("tags") || url.searchParams.has("tag") || url.searchParams.has("owner") ||
          url.searchParams.has("counterparty") || url.searchParams.get("view") === "1";
        if (!faceted) return json(searchRepository(docs, q, filters));
        return json({
          ...searchWorkspace(docs, q, filters, catalog),
          views: getSearchViews(),
          aiAvailable: store.aiEnabled() && Boolean(provider),
        });
      }
      if (req.method === "GET" && route === "/api/search/views") {
        return json({ views: getSearchViews() });
      }
      if (post && route === "/api/search/views") {
        const user = store.require(req);
        store.authorize(user, "round");
        const views = getSearchViews();
        if (body.type === "delete") {
          const next = removeSearchView(views, body.id);
          store.writeCollection("search-views", next);
          store.log(user, `Deleted saved search view · ${body.id}`, null);
          return json({ views: next });
        }
        const next = upsertSearchView(views, body, {
          now: new Date(),
          id: body.id || `view-${Date.now().toString(36)}`,
        });
        store.writeCollection("search-views", next);
        store.log(user, `Saved search view · ${body.name || body.id}`, null);
        return json({ views: next, view: next.find((item) => item.id === (body.id || next.at(-1).id)) });
      }
      if (post && route === "/api/search/tags") {
        const user = store.require(req);
        store.authorize(user, "round");
        check(typeof body.docId === "string" && store.has(body.docId), "Document not found", 404);
        let doc = store.load(body.docId);
        check(managesMatter(user, doc.ownerUsername), "Only the matter or workspace owner can update tags.", 403);
        doc = { ...doc, tags: normalizeMatterTags(body.tags) };
        save(doc);
        store.log(user, `Updated matter tags · ${doc.tags.join(", ") || "none"}`, doc.id);
        return json({ docId: doc.id, tags: doc.tags });
      }
      if (post && route === "/api/portfolio/qa") {
        check(typeof body.question === "string" && body.question.trim() && body.question.length <= 2_000,
          "Ask a portfolio question of up to 2,000 characters.");
        const docs = [...store.documents()];
        const { enabled, run } = modelRequest(actor, () => docs.map((doc) => doc.id));
        const result = await run(() => answerRepositoryQuestion(docs, body.question, {
          limit: Number(body.limit),
          aiEnabled: enabled,
          complete: enabled
            ? (request) => complete(provider, request, { timeoutMs, secrets })
            : null,
        }));
        const display = citationView(store);
        return json({
          ...display.coverage(result),
          citations: display.citations(result.citations || []),
          aiAvailable: enabled,
        });
      }
      // Layer 5: Institutional Memory & Weekly Playbook Gap Report
      if (req.method === "GET" && route === "/api/memory") {
        const docs = [...store.documents()];
        const memory = memoryForRead();
        const catalog = getPlaybookCatalog();
        const playbooks = [...docs.flatMap((d) => d.policies || [])].filter((item) => playbookVisibleTo(item, actor));
        const rawWindow = url.searchParams.get("windowDays");
        const windowDays = rawWindow === "all" ? "all" : Number(rawWindow) || 7;
        const inspect = url.searchParams.get("counterparty");
        const gapReport = generateWeeklyPlaybookGapReport(docs, playbooks, memory, {
          windowDays,
          now: new Date(store.now()),
          catalog,
        });
        return json({
          memory,
          gapReport,
          catalog,
          ...(inspect ? { inspection: inspectMemory(memory, inspect) } : {}),
        });
      }
      if (post && route === "/api/memory") {
        const user = store.require(req);
        store.authorize(user, "round");
        let memory = memoryForRead();
        const author = user.name || body.author || "Reviewer";
        const docs = [...store.documents()];

        if (body.type === "upsert") {
          memory = upsertCounterpartyProfile(memory, body.counterparty, body.patch || body, author);
          store.writeCollection("memory", memory);
          store.log(user, `Updated counterparty memory · ${body.counterparty}`, null);
          return json({ memory, inspection: inspectMemory(memory, body.counterparty) });
        }
        if (body.type === "edit") {
          memory = editMemoryDecision(memory, body.decisionId, body.patch || body, author);
          store.writeCollection("memory", memory);
          store.log(user, `Edited memory decision · ${body.decisionId}`, null);
          return json({ memory });
        }
        if (body.type === "outcome") {
          check(typeof body.matterId === "string" && store.has(body.matterId), "Link the decision to a verified matter.", 404);
          memory = recordNegotiationOutcome(memory, { ...body, actor: author });
          store.writeCollection("memory", memory);
          store.log(user, `Recorded negotiation outcome · ${body.counterparty}`, body.matterId || null);
          return json({ memory });
        }
        if (body.type === "reset") {
          const result = resetCounterpartyMemory(memory, body.counterparty, author);
          store.writeCollection("memory", result.store);
          store.log(user, `Reset counterparty memory · ${body.counterparty}`, null);
          return json({ memory: result.store, removed: result.removed });
        }
        if (body.type === "propose" || body.type === "approve" || body.type === "reject") {
          check(user.role === "owner" || !store.protectedMode, "Only owners can propose or approve playbook updates.", 403);
          let catalog = getPlaybookCatalog();
          const playbooks = [...docs.flatMap((d) => d.policies || [])].filter((item) => playbookVisibleTo(item, user));
          const gapReport = generateWeeklyPlaybookGapReport(docs, playbooks, memory, {
            windowDays: body.windowDays === "all" ? "all" : Number(body.windowDays) || 7,
            now: new Date(store.now()),
            catalog,
          });
          if (body.type === "propose") {
            catalog = proposePlaybookUpdate(catalog, gapReport, body.gapId, { actor: author });
            store.writeCollection("playbook-releases", catalog);
            store.log(user, `Proposed playbook update · ${body.gapId}`, null);
            return json({ catalog, gapReport: { ...gapReport, pendingProposals: catalog.proposals.filter((item) => item.status === "proposed") } });
          }
          const decided = decidePlaybookProposal(catalog, body.proposalId, {
            approve: body.type === "approve",
            actor: author,
          });
          store.writeCollection("playbook-releases", decided.catalog);
          store.log(user, `${body.type === "approve" ? "Approved" : "Rejected"} playbook proposal · ${body.proposalId}`, null);
          return json({ catalog: decided.catalog, release: decided.release, playbook: decided.playbook });
        }
        check(false, "Unknown memory action.");
      }
      // Layer 5: Bounded Verified Deal Desk Copilot
      if (post && route === "/api/copilot") {
        check(typeof body.question === "string" && body.question.trim(), "Ask Deal Desk Copilot a question.");
        const reviewId = body.docId || url.searchParams.get("id") || null;
        const emptyMemory = createMemoryStore();
        const { enabled, run, inputs } = modelRequest(actor, () => {
          const docs = [...store.documents()].sort((a, b) => a.id.localeCompare(b.id));
          const doc = docs.find((d) => d.id === reviewId) || null;
          const family = doc ? getFamilies().find((f) => f.members?.some((m) => m.docId === doc.id)) || null : null;
          return { doc, docs, family, vendors: getVendors(), memoryStore: store.readCollection("memory", emptyMemory) };
        });
        const result = await run(() => runDealDeskCopilot({
          question: body.question,
          ...inputs,
          audience: body.audience === "external" ? "external" : "internal",
          maxSteps: Number(body.maxSteps) || 5,
          complete: enabled
            ? ({ system, user: input, schema }) =>
                complete(provider, { system, input, schema }, { timeoutMs, secrets })
            : null,
        }));
        store.log(actor, `Copilot query (${result.mode})`, inputs.doc?.id || null);
        recordProvenance({
          docId: inputs.doc?.id || null,
          eventType: "copilot.query",
          actor: actor.name || "Reviewer",
          model: result.mode === "ai_verified" ? providerLabel(provider) : "deterministic",
          input: body.question,
          outputSummary: result.answer.slice(0, 300),
          citations: result.citations,
        });
        if (result.audience === "external") return json(result);
        const display = citationView(store);
        return json({
          ...result, citations: display.citations(result.citations), exceptions: display.coverage(result.exceptions),
        });
      }
      if (post && route === "/api/projects") {
        const user = store.require(req);
        store.authorize(user, "linkProject");
        const author = user.name || body.author || "Alex Morgan";
        const now = new Date().toISOString();
        if (body.type === "create") {
          check(typeof body.name === "string" && body.name.trim(), "Enter a project name.");
          const reviewId = body.reviewId || url.searchParams.get("id") || "sample";
          check(store.has(reviewId), "Document not found", 404);
          const existing = store.projectForReview(reviewId);
          if (existing) store.unlinkReview(reviewId, { keepOrphans: true });
          const project = validateProject({
            id: randomUUID(),
            name: body.name.trim(),
            instructions: typeof body.instructions === "string" ? body.instructions : "",
            reviewIds: [reviewId],
            attachments: [],
            author,
            createdAt: now,
            updatedAt: now,
          });
          store.saveProject(project);
          const current = store.load(reviewId);
          const linked = update(
            current,
            { type: "linkProject", projectId: project.id, expectedRevision: current.revision },
            author,
            user.role,
          );
          save(linked);
          store.log(user, "Created project", reviewId);
          return json({ project: publicProject(project, []), doc: view(visibleDoc(linked, user)) });
        }
        const projectId = body.projectId || body.id;
        check(store.hasProject(projectId), "Project not found", 404);
        let project = store.loadProject(projectId);
        if (body.type === "update") {
          project = validateProject({
            ...project,
            name: typeof body.name === "string" && body.name.trim() ? body.name.trim() : project.name,
            instructions:
              typeof body.instructions === "string" ? body.instructions : project.instructions || "",
            updatedAt: now,
          });
          store.saveProject(project);
          store.log(user, "Updated project", project.reviewIds[0] || null);
          return json(publicProject(project, store.attachmentsFor(project)));
        }
        if (body.type === "attach") {
          check(project.attachments.length < PROJECT_LIMITS.attachments, "A project can keep 12 attachments.");
          const file = validateAttachment({
            id: randomUUID(),
            projectId: project.id,
            name: String(body.name || "").trim(),
            text: String(body.text || ""),
            createdAt: now,
          });
          store.saveAttachment(file);
          project = validateProject({
            ...project,
            attachments: [
              ...project.attachments,
              { id: file.id, name: file.name, chars: file.text.length, createdAt: now },
            ],
            updatedAt: now,
          });
          store.saveProject(project);
          store.log(user, "Attached project file", project.reviewIds[0] || null);
          return json(publicProject(project, store.attachmentsFor(project)));
        }
        if (body.type === "link") {
          const reviewId = body.reviewId || url.searchParams.get("id") || "sample";
          check(store.has(reviewId), "Document not found", 404);
          const previous = store.projectForReview(reviewId);
          if (previous && previous.id !== project.id) store.unlinkReview(reviewId);
          project = store.loadProject(projectId);
          if (!project.reviewIds.includes(reviewId))
            project = validateProject({
              ...project,
              reviewIds: [...project.reviewIds, reviewId],
              updatedAt: now,
            });
          store.saveProject(project);
          const current = store.load(reviewId);
          const linked = update(
            current,
            { type: "linkProject", projectId: project.id, expectedRevision: current.revision },
            author,
            user.role,
          );
          save(linked);
          store.log(user, "Linked project", reviewId);
          return json({ project: publicProject(project, store.attachmentsFor(project)), doc: view(visibleDoc(linked, user)) });
        }
        check(false, "Unknown project action.");
      }
      if (post && route === "/api/lifecycle") {
        const user = store.require(req);
        store.authorize(user, "round");
        check(store.has(id), "Document not found", 404);
        let doc = store.load(id);
        check(managesMatter(user, doc.ownerUsername), "Only the matter or workspace owner can update the lifecycle.", 403);
        if (body.businessUnitId !== undefined) doc = { ...doc, businessUnitId: body.businessUnitId || null };
        if (body.vendorId !== undefined) doc = { ...doc, vendorId: body.vendorId || null };
        if (body.tags !== undefined) doc = { ...doc, tags: normalizeMatterTags(body.tags) };
        if (body.dealVariables && typeof body.dealVariables === "object") {
          const value = body.dealVariables.contractValueUsd;
          check(value == null || (Number.isFinite(value) && value > 0 && Number.isSafeInteger(Math.round(value * 100))),
            "Enter a positive USD amount or clear the override.");
          if (Object.hasOwn(body.dealVariables, "estimatedCloseDate")) {
            const closeDate = body.dealVariables.estimatedCloseDate;
            check(closeDate == null || closeDate === "" || /^\d{4}-\d{2}-\d{2}$/.test(closeDate),
              "Enter an estimated deal close date as YYYY-MM-DD or clear it.");
            if (closeDate) {
              const parsed = new Date(`${closeDate}T00:00:00Z`);
              check(Number.isFinite(parsed.getTime()) && parsed.toISOString().startsWith(closeDate),
                "Enter a real calendar date for the estimated deal close.");
            }
          }
          if (Object.hasOwn(body.dealVariables, "accountTier")) {
            const tier = body.dealVariables.accountTier;
            check(tier == null || tier === "" || ["Strategic", "Growth", "Standard"].includes(tier),
              "Choose Strategic, Growth, or Standard, or clear the account tier.");
          }
          const nextVariables = { ...(doc.dealVariables || {}), ...body.dealVariables };
          if (nextVariables.estimatedCloseDate === "") nextVariables.estimatedCloseDate = null;
          if (nextVariables.accountTier === "") nextVariables.accountTier = null;
          doc = { ...doc, dealVariables: nextVariables };
        }
        const inputs = approvalInputs(doc);
        const { businessUnit: bu, vendor } = inputs;
        check(!body.businessUnitId || bu, "Choose a business unit from the workspace directory.");
        check(!body.vendorId || inputs.vendorSource === "recorded", "Choose a vendor from the workspace directory.");
        if (doc.lifecycle?.activationGate) doc.lifecycle.activationGate.verifiedMetadata = inputs.verifiedMetadata;
        const approvals = evaluateApprovals(doc, inputs);
        const policy = resolveEffectivePolicy(getWorkspacePolicy(), bu);
        const linked = loadLinkedProject(id);
        if (body.to || body.reversibleAction) {
          const lifecycle = transitionLifecycle(doc, {
            to: body.to,
            reversibleAction: body.reversibleAction,
            actor: user.name || body.author || "Alex Morgan",
            role: user.role,
            reason: body.reason || "",
            policy,
            now: inputs.now,
            approvals,
            attachments: linked.attachments,
            verifiedMetadata: inputs.verifiedMetadata,
            overrideGate: Boolean(body.overrideGate),
            confirmActivate: Boolean(body.confirmActivate),
          });
          doc = { ...doc, lifecycle };
          if (body.reversibleAction === "cancel_approval" || body.reversibleAction === "revoke_signature") {
            const workflowRuntime = await runtime();
            const wf = approvalWorkflow(workflowRuntime, doc);
            if (wf?.status === "running") {
              await workflowRuntime.signalWorkflow(wf.workflowId, body.reversibleAction === "cancel_approval" ? "cancelApproval" : "revokeSignature", {
                actor: user.name || "reviewer",
                reason: body.reason || body.reversibleAction,
              });
            }
            setApprovals(doc, approvals.map((s) => s.emailTokenDigest
              ? { ...s, emailTokenDigest: null, emailTokenUsed: true } : s));
          } else if (lifecycle.state === "approval" || doc.approvals?.length) {
            await refreshApprovalRoute(doc, approvals, lifecycle.state === "approval");
          }
          recordProvenance({
            docId: doc.id,
            eventType: `lifecycle.${lifecycle.state}`,
            actor: user.name || body.author || "Alex Morgan",
            outputSummary: `Transitioned to ${lifecycle.state}${body.reversibleAction ? ` (${body.reversibleAction})` : ""}`,
          });
          await emitWebhook("review.state_changed", {
            docId: doc.id,
            title: doc.title,
            state: lifecycle.state,
            ballInCourt: lifecycle.ballInCourt,
          });
          if (lifecycle.state === "active") {
            const standingRules = getStandingRules();
            const { obligations } = reconcileObligations(doc, getObligations(), { standingRules });
            const scheduled = applyStandingLeadDays(obligations, standingRules);
            store.writeCollection("obligations", scheduled);
            const extracted = scheduled.filter((item) => item.docId === doc.id);
            const watch = await scheduleRenewalWatch(await runtime(), doc, extracted);
            await emitWebhook("contract.activated", {
              docId: doc.id,
              title: doc.title,
              obligationCount: extracted.length,
              renewalWatchId: watch?.workflowId || null,
            });
          }
        } else if (doc.approvals?.length || ["approval", "ready_for_signature", "out_for_signature", "signed", "signature"].includes(doc.lifecycle?.state)) {
          await refreshApprovalRoute(doc, approvals);
        }
        save(doc);
        store.log(user, `lifecycle · ${doc.lifecycle?.state || "metadata"}`, doc.id);
        return json({
          doc: view(visibleDoc(doc, user)),
          lifecycle: normalizeLifecycle(doc, policy),
          gate: checkActivationGate(doc, {
            approvals,
            attachments: linked.attachments,
            verifiedMetadata: inputs.verifiedMetadata,
          }),
          businessUnit: bu,
          vendor,
          vendorSource: inputs.vendorSource,
          policy,
        });
      }
      if (post && route === "/api/approvals") {
        const user = store.require(req);
        store.authorize(user, "round");
        check(store.has(id), "Document not found", 404);
        const doc = store.load(id);
        const type = body.type || "evaluate";
        check(["evaluate", "decide", "nudge", "mintEmailToken"].includes(type), "Unknown approval action.");
        const manages = managesMatter(user, doc.ownerUsername);
        if (type === "evaluate") check(manages, "Only the matter or workspace owner can save routing.", 403);
        if (type === "mintEmailToken") checkEmailApprovalAccess(store, doc.id);
        const inputs = approvalInputs(doc);
        let steps = evaluateApprovals(doc, inputs);
        const step = type === "evaluate" ? null : savedApproval(doc, steps, body.stepId);
        let emailLink = null;
        if (store.protectedMode && step) {
          check(step.assigneeUsername, "A workspace owner must assign this step first.", 409);
          const assigned = mayDecide(user, step.assigneeUsername);
          if (type === "decide") check(assigned, "Only the assigned account can decide this approval.", 403);
          else check(assigned || manages, "Only the assignee or an owner can manage reminders and links.", 403);
        }
        if (type === "decide") {
          check(body.channel !== "email_link", "Use a signed approval link for email decisions.");
          let stepId = step.id;
          // A reviewer may explicitly resolve a revision request on unchanged
          // terms. Record a new grant rather than overwriting the earlier refusal.
          if (step.status === "revision_requested" && body.decision === "approved") {
            check(body.resolveRevision === true && typeof body.note === "string" && body.note.trim(),
              "A revision was requested. Review the request and explain why it is resolved.", 409);
            steps = evaluateApprovals(doc, { ...inputs, reissueStepId: step.id });
            stepId = steps.find((s) => s.approverRole === step.approverRole && s.status === "pending").id;
          }
          return json(await decideApproval(doc, steps, {
            stepId,
            decision: body.decision,
            actor: user.username || body.author || "Approver",
            channel: body.channel || "web",
            note: body.note || "",
          }, user));
        }
        if (type === "nudge") {
          steps = nudgeApprovalStep(steps, step.id, inputs.now);
        } else if (type === "mintEmailToken") {
          check(step.status === "pending", "Only pending approvals can receive an email link.", 409);
          emailLink = mintEmailApprovalToken({
            reviewId: doc.id,
            stepId: step.id,
            assignee: step.assigneeUsername || step.assignee,
            secret: store.approvalSecret(),
            now: store.now(),
          });
          step.emailTokenDigest = emailLink.digest;
          step.emailTokenUsed = false;
        }
        const workflowRuntime = await runtime();
        doc.approvalWorkflowId = await syncApprovalWorkflow(workflowRuntime, doc, steps);
        if (type === "nudge") {
          await workflowRuntime.signalWorkflow(doc.approvalWorkflowId, "nudgeApprover", { stepId: step.id });
        }
        const previous = doc.approvals || [];
        setApprovals(doc, steps);
        save(doc);
        await notifyRequests(doc, previous);
        store.log(user, `approvals:${type}`, doc.id);
        recordProvenance({
          docId: doc.id,
          eventType: `approvals.${type}`,
          actor: user.username || body.author || "Approver",
          outputSummary: `Approval action ${type} (${steps.filter(isOpenApproval).length} open)`,
        });
        return json({
          approvals: steps,
          ...(emailLink && { emailLink }),
          workflow: approvalWorkflow(workflowRuntime, doc, steps),
        });
      }
      if (post && route === "/api/cover-email") {
        const user = store.require(req);
        store.authorize(user, "round");
        check(store.has(id), "Document not found", 404);
        const doc = store.load(id);
        const enabled = store.aiEnabled() && Boolean(provider);
        const note = await composeCoverEmail(doc, {
          recipientName: typeof body.recipientName === "string" ? body.recipientName.slice(0, 80) : undefined,
          senderName:
            user.name || (typeof body.senderName === "string" ? body.senderName.slice(0, 80) : "Legal Team"),
          roundName: typeof body.roundName === "string" ? body.roundName.slice(0, 80) : "",
          tone: body.tone === "concise" ? "concise" : "collaborative",
          aiComplete: enabled
            ? (payload) =>
                complete(
                  provider,
                  {
                    system: coverEmailSystem,
                    input: JSON.stringify({
                      task: "cover-email",
                      title: doc.title,
                      subject: payload.subject,
                      deterministicBody: payload.deterministicBody,
                      topics: payload.topics,
                      tone: payload.tone,
                    }),
                    schema: coverEmailSchema,
                  },
                  { timeoutMs, secrets },
                )
            : undefined,
        });
        if (note.usedAi) {
          store.log(user, `Cover email draft · ${COVER_EMAIL_VERSION}`, doc.id);
        }
        if (!alreadyRecorded(doc.id, "cover_email.draft", doc.revision)) {
          recordProvenance({
            docId: doc.id,
            eventType: "cover_email.draft",
            actor: user.name || "Legal Team",
            model: note.usedAi ? aiModel() : "deterministic",
            promptVersion: note.usedAi ? COVER_EMAIL_VERSION : null,
            outputSummary: "Diplomatic cover email drafted. Quill does not send the email.",
            metadata: {
              governed: true,
              revision: doc.revision,
              ...playbookProvenance(doc),
              aiEnabled: Boolean(note.usedAi),
            },
          });
        }
        return json({
          ...note,
          preflight: buildPreflightProof(doc, body.mode || "redline", { recipient: "counterparty" }),
        });
      }
      if (post && route === "/api/extract-intake") {
        const user = store.require(req);
        store.authorize(user, "import");
        check(typeof body.dataBase64 === "string" && body.dataBase64.length > 0, "Choose a PDF, PNG, or JPEG file.");
        const bytes = Buffer.from(body.dataBase64, "base64");
        const preview = await unlocked(user, () =>
          extractIntake(bytes, typeof body.name === "string" ? body.name : "document"));
        return json(preview);
      }
      if (post && route === "/api/confirm-intake") {
        const user = store.require(req);
        store.authorize(user, "import");
        const author = user.name || body.author || "Alex Morgan";
        check(typeof author === "string" && author.trim() && author.length <= 80, "Enter your name.");
        const parsed = confirmedIntakeDoc(body);
        const doc = create(randomUUID(), parsed, author);
        save(doc, user);
        store.log(user, `confirm-intake · v${doc.revision}`, doc.id);
        return json(view(visibleDoc(doc, user)));
      }
      if (post && route === "/api/import-pdf") {
        const user = store.require(req);
        store.authorize(user, "import");
        const author = user.name || body.author || "Alex Morgan";
        check(typeof author === "string" && author.trim() && author.length <= 80, "Enter your name.");
        check(typeof body.dataBase64 === "string" && body.dataBase64.length > 0, "Choose a PDF file.");
        const bytes = Buffer.from(body.dataBase64, "base64");
        const parsed = await unlocked(user, () =>
          readPdf(bytes, typeof body.name === "string" ? body.name : "document.pdf", { ocr: defaultPdfOcr }));
        const doc = create(randomUUID(), parsed, author);
        save(doc, user);
        store.log(user, `import-pdf · v${doc.revision}`, doc.id);
        return json(view(visibleDoc(doc, user)));
      }
      if (post && (route === "/api/action" || route === "/api/first-pass")) {
        const user = store.require(req);
        const action =
          route === "/api/first-pass"
            ? {
                type: "run",
                expectedRevision: body.expectedRevision,
                settings: body.settings,
                ...(body.ruleId && { ruleId: body.ruleId }),
              }
            : body.action;
        check(typeof action?.type === "string", "Choose an action.");
        store.authorize(user, action.type);
        const author = user.name || body.author;
        if (typeof author !== "string" || !author.trim() || author.length > 80)
          return json({ error: "Enter your name." }, 400);
        check(store.has(id), "Document not found", 404);
        let nextAction = action;
        let aiError = null;
        const currentReview = () => {
          const current = store.load(id);
          check(
            action.expectedRevision === current.revision,
            "Another reviewer updated this document. Check the changes and retry.",
            409,
          );
          return current;
        };
        if (action.type === "redlines") {
          const { enabled, run, inputs: { current, playbook } } = modelRequest(user, () => {
            const current = currentReview();
            const settings = action.settings || current.settings || {};
            return { current, playbook: resolvePlaybook(settings, savedPlaybooks(settings, user)) };
          });
          const review = summarizeRedlines(current, {
            source: ["tracked", "return", "auto"].includes(action.source) ? action.source : "auto",
            playbook,
            settings: current.settings,
          });
          const redlineAi = await run(() => collectRedlineAi(current, review, playbook, {
            enabled,
            complete: enabled
              ? (request) =>
                  complete(provider, { ...request, schema: redlineReviewSchema }, { timeoutMs, secrets })
              : undefined,
          }));
          const { redlineAi: _ignored, playbook: _draft, ...safe } = action;
          nextAction = { ...safe, playbook, redlineAi };
          if (enabled) rememberUsage(user, "AI redline review", id, REDLINE_REVIEW_VERSION);
        }
        if (action.type === "rewrite") {
          const { enabled, run, inputs: current } = modelRequest(user, currentReview);
          const rewritten = await run(() => collectRewriteAi(current, action, {
            enabled,
            complete: enabled
              ? (request) =>
                  complete(provider, { ...request, schema: clauseRewriteSchema }, { timeoutMs, secrets })
              : undefined,
          }));
          const { rewriteAfter: _ignored, after: _after, ...safe } = action;
          nextAction = { ...safe, rewriteAfter: rewritten?.after };
        }
        if (action.type === "insertMissing") {
          const current = store.load(id);
          const playbook = resolvePlaybook(current.settings || {}, savedPlaybooks(current.settings, user));
          const linked = loadLinkedProject(id);
          const { playbook: _draft, attachments: _files, dealContext: _facts, ...safe } = action;
          nextAction = {
            ...safe,
            playbook,
            attachments: linked.attachments,
            dealContext: [linked.project?.instructions, current.settings?.context, current.settings?.instructions]
              .filter(Boolean)
              .join("\n"),
          };
        }
        if (action.type === "run") {
          pullCrmBeforeFirstPass(id);
          const { enabled, run, inputs: { current, playbook, linked } } = modelRequest(user, () => ({
            current: currentReview(),
            playbook: resolvePlaybook(action.settings || {}, savedPlaybooks(action.settings, user)),
            linked: loadLinkedProject(id),
          }));
          const settings = applyProjectSettings(
            {
              ...(action.settings || {}),
              playbook,
              playbookId: action.settings?.playbookId || playbook.id,
              playbookVersion: playbook.version,
              workspacePolicy: resolveEffectivePolicy(
                getWorkspacePolicy(),
                getBusinessUnits().find((b) => b.id === current.businessUnitId) || null,
              ),
            },
            linked.project,
            linked.attachments,
          );
          const scoped = { ...action, settings };
          const paceMs = firstPassPaceMs();
          const onStage = (stage) => emitProgress(id, stage);
          const traced = await runFirstPassTrace(current, scoped, {
            enabled,
            paceMs,
            onStage,
            attachments: linked.attachments,
            playbook,
            complete: enabled
              ? (request) => run(() => complete(provider, request, { timeoutMs, secrets }))
              : undefined,
            collectPlaybook: () =>
              run(() => collectPlaybookFindings(current, playbook, settings, {
                enabled,
                complete: enabled
                  ? (request) =>
                      complete(provider, { ...request, schema: playbookRunSchema }, { timeoutMs, secrets })
                  : undefined,
              })),
          });
          if (traced.aiError) aiError = traced.aiError;
          const aiFindings = traced.aiFindings || [];
          const playbookFindings = traced.playbookFindings || [];
          const { aiFindings: _ignored, playbookFindings: _draft, attachments: _files, ...safe } = action;
          nextAction = {
            ...safe,
            settings,
            aiFindings,
            playbookFindings,
            firstPassStages: traced.stages || [],
          };
          if (enabled) rememberUsage(user, "AI first pass", id, FIRST_PASS_VERSION);
        }
        const doc = ["import", "sample"].includes(nextAction.type)
          ? create(randomUUID(), nextAction.type === "sample" ? null : nextAction.doc, author)
          : update(
              store.load(id),
              nextAction,
              author,
              user.role,
              nextAction.type === "policy" ? [...store.savedPolicies()] : undefined,
            );
        if (nextAction.type === "policy" && user.username && doc.policies?.length) {
          const last = doc.policies.at(-1);
          last.authorUsername = user.username;
          if (last.playbook) last.playbook = { ...last.playbook, authorUsername: user.username };
        }
        if (doc.settings) {
          const linked = store.projectForReview(doc.id);
          doc.settings = stripProjectRuntime(doc.settings);
          if (linked) doc.settings.projectId = linked.id;
          else delete doc.settings.projectId;
        }
        // Persist invalidation with the edit: withdrawing it before the next
        // explicit evaluation must not make an earlier decision or link live again.
        if (doc.approvals?.length || ["approval", "ready_for_signature", "out_for_signature", "signed", "signature"].includes(doc.lifecycle?.state)) {
          await refreshApprovalRoute(doc, evaluateApprovals(doc, approvalInputs(doc)));
        }
        if (nextAction.type === "run" || route === "/api/first-pass") {
          const linked = loadLinkedProject(doc.id);
          const aiEnabled = store.aiEnabled() && Boolean(provider);
          const finished = await finishApprovalRouter(doc, {
            paceMs: firstPassPaceMs(),
            onStage: (stage) => emitProgress(id, stage),
            stages: nextAction.firstPassStages || [],
          });
          doc.firstPassTrace = {
            stages: finished.stages,
            completedAt: new Date().toISOString(),
            aiEnabled,
          };
          doc.scopeDisclosure = buildScopeDisclosure(doc, {
            aiEnabled,
            promptVersion: aiEnabled ? FIRST_PASS_VERSION : null,
            attachments: linked.attachments,
          });
          emitProgress(id, {
            id: "complete",
            status: "complete",
            stages: finished.stages,
            disclosure: doc.scopeDisclosure,
          });
        }
        save(doc, ["import", "sample"].includes(nextAction.type) ? user : null);
        store.log(user, `${nextAction.type} · v${doc.revision}`, doc.id);
        if (nextAction.type === "run" || nextAction.type === "sample" || route === "/api/first-pass") {
          recordFirstPass(doc, author);
        }
        if (nextAction.type === "decide") {
          recordProvenance(
            humanDecisionProvenanceEntry(doc, {
              actor: author,
              status: nextAction.status,
              ids: nextAction.ids || [],
            }),
          );
        }
        if (["decide", "run", "returnDecision"].includes(nextAction.type) || route === "/api/first-pass") {
          try {
            const current = store.load(doc.id);
            store.writeCollection("memory", replaceMatterDecisions(getMemory(), current));
          } catch {
            // Keep the recorded review even if memory cannot be rewritten.
          }
        }
        if (nextAction.type === "rewrite") {
          const usedAi = Boolean(nextAction.rewriteAfter);
          recordProvenance({
            docId: doc.id,
            eventType: "rewrite.propose",
            actor: author,
            model: usedAi ? aiModel() : "deterministic",
            promptVersion: usedAi ? CLAUSE_REWRITE_VERSION : null,
            outputSummary: usedAi
              ? "Cited AI rewrite proposed for reviewer confirmation."
              : "Deterministic rewrite proposed for reviewer confirmation.",
            citations: verifiedSpansFromDoc({
              rules: [],
              changes: (doc.changes || []).filter((change) => change.clauseId === nextAction.clauseId),
            }),
            metadata: {
              governed: true,
              ...playbookProvenance(doc),
              verifiedSpans: verifiedSpansFromDoc({
                rules: [],
                changes: (doc.changes || []).filter((change) => change.clauseId === nextAction.clauseId),
              }),
              aiEnabled: usedAi,
            },
          });
        }
        if (nextAction.type === "redlines") {
          const usedAi = Boolean(nextAction.redlineAi);
          recordProvenance({
            docId: doc.id,
            eventType: "redlines.review",
            actor: author,
            model: usedAi ? aiModel() : "deterministic",
            promptVersion: usedAi ? REDLINE_REVIEW_VERSION : null,
            outputSummary: `Redline review summarized ${(doc.redlineReview?.items || []).length} items.`,
            metadata: {
              governed: true,
              ...playbookProvenance(doc),
              aiEnabled: usedAi,
            },
          });
        }
        const cited = { ...view(visibleDoc(doc, user)), memoryCitations: attachMemoryCitations(doc, getMemory()) };
        return json(
          route === "/api/first-pass"
            ? {
                ...cited,
                promptVersion: store.aiEnabled() && provider ? FIRST_PASS_VERSION : null,
                ...(aiError ? { aiError } : {}),
              }
            : { ...cited, ...(aiError ? { aiError } : {}) },
        );
      }
      return json({ error: "Not found" }, 404);
    }
  }
  async function serve(req, res) {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    try {
      const url = new URL(req.url, "http://localhost");
      check(/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(req.headers.host), "Open on localhost", 403);
      const route = url.pathname;
      if (!route.startsWith("/api/") && route !== "/mcp") {
        if (route !== "/word.html" && route !== "/embed.html") res.setHeader("X-Frame-Options", "SAMEORIGIN");
        if (route === "/embed.html") res.setHeader("Content-Security-Policy", "frame-ancestors *");
        const target = route === "/" ? "index.html" : route.slice(1);
        if (!/^[\w.-]+\.(html|js|css|woff2?|png|svg|xml)$/.test(target) || !fs.existsSync(`dist/${target}`))
          return res.writeHead(404).end();
        res.setHeader("Content-Type", types[target.split(".").pop()]);
        return fs.createReadStream(`dist/${target}`).pipe(res);
      }
      res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
      const origin = `${req.socket.encrypted ? "https" : "http"}://${req.headers.host}`;
      check(!req.headers.origin || req.headers.origin === origin, "Open this workspace directly.", 403);
      check(!req.headers["sec-fetch-site"] || req.headers["sec-fetch-site"] === "same-origin",
        "Use this workspace directly.", 403);
      if (req.method === "POST" && store.protectedMode && !["/api/login", "/api/logout", "/api/guest"].includes(route)) {
        // Avoid buffering an anonymous import. Re-check the full session
        // against current account data under the lock after the upload.
        check(store.sessions.has(store.token(req)), "Sign in to this workspace.", 401);
      }
      const body = req.method === "POST" ? await requestBody(req, route) : null;
      if (!storage) return await dispatch(req, res, url, body);
      return await storage.transaction(() => dispatch(req, res, url, body, storage.tx), {
        lazyRuntime: true, ...requestCatalog(url),
      });
    } catch (error) {
      if (res.headersSent) return res.end();
      res.removeHeader("Set-Cookie");
      res.writeHead(error.status || 500, { "Content-Type": "application/json" });
      res.end(JSON.stringify({ error: error.status ? error.message : "Workspace transaction failed." }));
    }
  }
  serve.dispose = async () => {
    clearInterval(maintenance);
    await localRuntime?.close?.();
    if (storage) await storage.pool.end();
  };
  serve.workflowRuntime = localRuntime;
  serve.ready = (async () => {
    if (typeof localRuntime?.init === "function") await localRuntime.init();
    if (typeof localRuntime?.refresh === "function") await localRuntime.refresh();
    await seedDemoActivity();
  })();
  return serve;
}

async function passphrase() {
  if (!process.stdin.isTTY) {
    let input = "";
    for await (const chunk of process.stdin) input += chunk;
    return input.replace(/\r?\n$/, "");
  }
  const prompt = createInterface({ input: process.stdin, terminal: true });
  try {
    process.stdout.write("Owner passphrase (12+ characters; hidden): ");
    const password = await prompt.question("");
    process.stdout.write("\nRepeat passphrase: ");
    check(password === (await prompt.question("")), "Passphrases did not match.");
    return password;
  } finally {
    prompt.close();
    process.stdout.write("\n");
  }
}

export async function main() {
  const args = process.argv.slice(2);
  const init = args[0] === "--init";
  const protectedMode = init || args.includes("--protected");
  const options = {
    folder: process.env.QUILL_DATA || (protectedMode ? "quill-protected-v2" : "quill-demo-v2"),
    demo: process.env.QUILL_DEMO === "1" || (!process.env.QUILL_DATA && process.env.QUILL_DEMO !== "0"),
    databaseUrl: process.env.QUILL_DATABASE_URL,
    keyFile: process.env.QUILL_KEY_FILE,
    protectedMode,
  };
  if (init) {
    check(args.length === 3, 'Usage: node server.js --init username "Full Name"');
    const workspace = await Workspace.init(options, {
      username: args[1],
      name: args[2],
      password: await passphrase(),
    });
    console.log(
      `Workspace initialized. Back up the key separately: ${workspace.keyFile}\nStart with node server.js --protected`,
    );
    return;
  }
  check(
    args.every((arg) => ["--protected", "--word"].includes(arg)),
    "Use --protected and/or --word.",
  );
  const serve = await openHandler(options);
  const port = Number(process.env.PORT || 4173);
  http
    .createServer(serve)
    .listen(port, "127.0.0.1", () =>
      console.log(
        `Quill · ${protectedMode ? "Protected workspace" : "Local demo · no sign-in or encryption"} · ${options.databaseUrl ? "PostgreSQL" : "files"} · http://localhost:${port}`,
      ),
    );
  if (!args.includes("--word")) return;
  const httpsPort = Number(process.env.QUILL_HTTPS_PORT || 3000);
  const tls =
    process.env.QUILL_KEY && process.env.QUILL_CERT
      ? { key: fs.readFileSync(process.env.QUILL_KEY), cert: fs.readFileSync(process.env.QUILL_CERT) }
      : await (await import("office-addin-dev-certs")).getHttpsServerOptions();
  https
    .createServer(tls, serve)
    .listen(httpsPort, "127.0.0.1", () => console.log(`Word · https://localhost:${httpsPort}/word.html`));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
