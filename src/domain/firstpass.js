import { analyze } from "./review.js";
import { firstPassSchema, validateSchema } from "./model.js";
import { FIRST_PASS_VERSION, firstPassSystem } from "./prompts.js";
import { scopedClauseIds } from "./rounds.js";
import { checkConsistency, definedTermReplacements, extractDefinitions } from "./consistency.js";
import { buildScopeDisclosure, checkHygiene } from "./hygiene.js";
import { postureHint, postureLabel } from "./posture.js";
import { evaluatePlaybook, usesRegexEngine } from "./playbook.js";
import { scoreDocumentRisk } from "./risk.js";

export const FIRST_PASS_STAGES = [
  { id: "intake", step: 1, total: 6, label: "Paper intake" },
  { id: "matcher", step: 2, total: 6, label: "Clause matcher" },
  { id: "scorer", step: 3, total: 6, label: "Deviation scorer" },
  { id: "drafter", step: 4, total: 6, label: "Redline drafter" },
  { id: "consistency", step: 5, total: 6, label: "Consistency checker" },
  { id: "router", step: 6, total: 6, label: "Approval router" },
];

export function firstPassPaceMs() {
  if (process.env.QUILL_FIRST_PASS_PACE_MS != null && process.env.QUILL_FIRST_PASS_PACE_MS !== "") {
    const value = Number(process.env.QUILL_FIRST_PASS_PACE_MS);
    return Number.isFinite(value) && value >= 0 ? Math.min(value, 2000) : 0;
  }
  if (process.env.NODE_TEST_CONTEXT) return 0;
  return 220;
}

function wait(ms) {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

export function firstPassPayload(doc, settings = {}, ruleId) {
  const next = { ...doc.settings, ...settings };
  const scopedSet = scopedClauseIds(doc, next);
  const changedIds = scopedSet ? [...scopedSet] : null;
  const regex = analyze(doc, next)
    .filter((row) => !ruleId || row.ruleId === ruleId)
    .filter((row) => !scopedSet || (row.clauseId && scopedSet.has(row.clauseId)))
    .map(({ ruleId, clauseId, outcome, title }) => ({ ruleId, clauseId, outcome, title }));
  const clauses = doc.clauses
    .filter((clause) => !scopedSet || scopedSet.has(clause.id))
    .filter((clause) => !next.scope || clause.id === next.scope)
    .map(({ id, kind, text, nativeOnly }) => ({
      id,
      kind,
      text,
      ...(nativeOnly && { nativeOnly: true }),
    }));
  const definitions =
    next.definedTermTranslation === false
      ? []
      : extractDefinitions(doc).terms.map(({ term, paragraph }) => ({ term, paragraph }));
  const scopeDisclosure = buildScopeDisclosure(doc, {
    aiEnabled: true,
    promptVersion: FIRST_PASS_VERSION,
    attachments: next.attachments || [],
  });
  return {
    task: "first-pass",
    party: next.party,
    style: next.style,
    posture: postureLabel(next.style),
    postureHint: postureHint(next.style),
    jurisdiction: next.jurisdiction,
    instructions: [next.projectInstructions, next.instructions].filter(Boolean).join("\n"),
    context: next.context || "",
    projectInstructions: next.projectInstructions || "",
    attachments: (next.attachments || []).map(({ id, name, text }) => ({ id, name, text })),
    definedTerms: definitions,
    definedTermReplacements:
      next.definedTermTranslation === false ? [] : definedTermReplacements(doc),
    scopeDisclosure,
    clauses,
    regex,
    ...(changedIds && { changedIds }),
  };
}

export async function collectFirstPass(doc, action, { enabled, complete } = {}) {
  if (!enabled || !complete) return [];
  if (action.ruleId && !String(action.ruleId).startsWith("ai:")) return [];
  if (action.settings?.playbook && action.settings.playbook.kind && action.settings.playbook.kind !== "msa") {
    return [];
  }
  try {
    const raw = await complete({
      system: firstPassSystem,
      input: JSON.stringify(firstPassPayload(doc, action.settings, action.ruleId)),
    });
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    for (const finding of parsed?.findings || [])
      if (finding && finding.fallback == null) delete finding.fallback;
    const output = validateSchema(firstPassSchema, parsed);
    return (output.findings || []).map((finding) => ({
      ...finding,
      promptVersion: FIRST_PASS_VERSION,
    }));
  } catch (error) {
    const failed = new Error("Cited first pass failed. Regex results were kept.");
    failed.status = 502;
    failed.cause = error;
    failed.firstPassFailed = true;
    throw failed;
  }
}

function stagePayload(stage, status, startedAt, extra = {}) {
  const endedAt = status === "running" ? null : Date.now();
  return {
    ...stage,
    status,
    startedAt,
    endedAt,
    elapsedMs: endedAt == null ? 0 : Math.max(0, endedAt - startedAt),
    ...extra,
  };
}

export async function emitFirstPassStage(stage, { onStage, paceMs = 0, detail = "", work } = {}) {
  const startedAt = Date.now();
  if (typeof onStage === "function") {
    onStage(stagePayload(stage, "running", startedAt, { detail: typeof detail === "function" ? "" : detail }));
  }
  const result = typeof work === "function" ? await work() : undefined;
  const spent = Date.now() - startedAt;
  if (paceMs > spent) await wait(paceMs - spent);
  const done = stagePayload(stage, "done", startedAt, {
    detail: typeof detail === "function" ? detail(result) : detail,
  });
  if (typeof onStage === "function") onStage(done);
  return { result, stage: done };
}

export async function runFirstPassTrace(
  doc,
  action,
  {
    enabled = false,
    complete,
    onStage,
    paceMs = firstPassPaceMs(),
    attachments = [],
    playbook,
    collectPlaybook,
  } = {},
) {
  const settings = { ...(doc.settings || {}), ...(action.settings || {}) };
  const stages = [];
  const emit = (stage) => {
    stages.push(stage);
    if (typeof onStage === "function") onStage(stage);
  };

  const intake = await emitFirstPassStage(FIRST_PASS_STAGES[0], {
    onStage: emit,
    paceMs,
    work: () => {
      const disclosure = buildScopeDisclosure(doc, {
        aiEnabled: Boolean(enabled),
        promptVersion: enabled ? FIRST_PASS_VERSION : null,
        attachments,
      });
      const definitions = extractDefinitions(doc);
      return { disclosure, definitions };
    },
    detail: (result) =>
      `Read ${result.disclosure.clausesInspected} clauses · ${result.definitions.terms.length} defined terms`,
  });

  const matcher = await emitFirstPassStage(FIRST_PASS_STAGES[1], {
    onStage: emit,
    paceMs,
    work: () => {
      const regex = analyze(doc, settings).filter((row) => !action.ruleId || row.ruleId === action.ruleId);
      const authored =
        playbook && !usesRegexEngine(playbook) ? evaluatePlaybook(doc, playbook, settings, action.ruleId) : [];
      return { regex, authored };
    },
    detail: (result) => `Matched ${result.regex.length + result.authored.length} playbook checks`,
  });

  const scorer = await emitFirstPassStage(FIRST_PASS_STAGES[2], {
    onStage: emit,
    paceMs,
    work: () =>
      scoreDocumentRisk(doc, {
        playbook: playbook || settings.playbook,
        attachments,
        dealContext: [settings.projectInstructions, settings.context, settings.instructions]
          .filter(Boolean)
          .join("\n"),
        policy: settings.workspacePolicy,
      }),
    detail: (result) =>
      result.overallScore == null
        ? "Deal risk unscored from the stated figures"
        : `Deal risk ${result.overallScore} of 100 from stated figures`,
  });

  let aiFindings = [];
  let playbookFindings = [];
  let aiError = null;
  const drafter = await emitFirstPassStage(FIRST_PASS_STAGES[3], {
    onStage: emit,
    paceMs,
    work: async () => {
      try {
        aiFindings = await collectFirstPass(doc, action, { enabled, complete });
      } catch (error) {
        if (!error?.firstPassFailed) throw error;
        aiError = error.message;
        aiFindings = [];
      }
      if (typeof collectPlaybook === "function") playbookFindings = await collectPlaybook();
      return { aiFindings, playbookFindings, aiError };
    },
    detail: (result) =>
      result.aiError
        ? "Cited first pass failed. Regex results were kept."
        : enabled
          ? `Drafted ${result.aiFindings.length} cited AI finding${result.aiFindings.length === 1 ? "" : "s"}`
          : "Drafted playbook proposals from matched deviations",
  });

  const consistency = await emitFirstPassStage(FIRST_PASS_STAGES[4], {
    onStage: emit,
    paceMs,
    work: () => ({
      consistency: checkConsistency(doc),
      hygiene: checkHygiene(doc, { attachments }),
    }),
    detail: (result) =>
      `${result.consistency.summary.total} consistency issue${
        result.consistency.summary.total === 1 ? "" : "s"
      } · ${result.hygiene.summary.total} hygiene issue${result.hygiene.summary.total === 1 ? "" : "s"}`,
  });

  return {
    aiFindings,
    playbookFindings,
    aiError,
    stages: stages.filter((stage) => stage.status === "done"),
    disclosure: buildScopeDisclosure(doc, {
      aiEnabled: Boolean(enabled),
      promptVersion: enabled ? FIRST_PASS_VERSION : null,
      attachments,
    }),
    intake: intake.result,
    matcher: matcher.result,
    risk: scorer.result,
    consistency: consistency.result,
  };
}

export async function finishApprovalRouter(doc, { onStage, paceMs = firstPassPaceMs(), stages = [] } = {}) {
  const routed = await emitFirstPassStage(FIRST_PASS_STAGES[5], {
    onStage,
    paceMs,
    work: () => {
      const proposed = (doc.changes || []).filter((change) => change.status === "proposed");
      const escalated = proposed.filter((change) => change.escalated);
      const pending = (doc.approvals || []).filter((step) => step.status === "pending");
      return { proposed: proposed.length, escalated: escalated.length, pending: pending.length };
    },
    detail: (result) =>
      result.escalated
        ? `Routed ${result.escalated} finding${result.escalated === 1 ? "" : "s"} for approval`
        : result.pending
          ? `${result.pending} approval step${result.pending === 1 ? "" : "s"} pending`
          : "No approval routing required",
  });
  return {
    stages: [...stages, routed.stage],
    routing: routed.result,
  };
}
