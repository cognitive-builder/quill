import { analyze } from "./review.js";
import { firstPassSchema, validateSchema } from "./model.js";
import { FIRST_PASS_VERSION, firstPassSystem } from "./prompts.js";
import { scopedClauseIds } from "./rounds.js";
import { definedTermReplacements, extractDefinitions } from "./consistency.js";
import { buildScopeDisclosure } from "./hygiene.js";
import { postureHint, postureLabel } from "./posture.js";

export const FIRST_PASS_STAGES = [
  { id: "scope", step: 1, total: 6, label: "Indexing clauses & defined terms" },
  { id: "rules", step: 2, total: 6, label: "Running deterministic playbook rules" },
  { id: "hygiene", step: 3, total: 6, label: "Checking consistency & hygiene" },
  { id: "ai_review", step: 4, total: 6, label: "Running cited AI review" },
  { id: "verify", step: 5, total: 6, label: "Verifying exact UTF-16 citations" },
  { id: "risk", step: 6, total: 6, label: "Computing deal risk & triage" },
];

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

export async function collectFirstPass(doc, action, { enabled, complete, onStage } = {}) {
  const emit = (index) => {
    if (typeof onStage === "function" && FIRST_PASS_STAGES[index]) onStage(FIRST_PASS_STAGES[index]);
  };
  emit(0);
  emit(1);
  emit(2);
  if (!enabled || !complete) {
    emit(5);
    return [];
  }
  if (action.ruleId && !String(action.ruleId).startsWith("ai:")) {
    emit(5);
    return [];
  }
  if (action.settings?.playbook && action.settings.playbook.kind && action.settings.playbook.kind !== "msa") {
    emit(5);
    return [];
  }
  try {
    emit(3);
    const raw = await complete({
      system: firstPassSystem,
      input: JSON.stringify(firstPassPayload(doc, action.settings, action.ruleId)),
    });
    emit(4);
    const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
    for (const finding of parsed?.findings || [])
      if (finding && finding.fallback == null) delete finding.fallback;
    const output = validateSchema(firstPassSchema, parsed);
    emit(5);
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
