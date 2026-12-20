import { analyze } from "./review.js";
import { firstPassSchema, validateSchema } from "./model.js";
import { FIRST_PASS_VERSION, firstPassSystem } from "./prompts.js";
import { changedClauseIds } from "./rounds.js";

export function firstPassPayload(doc, settings = {}, ruleId) {
  const next = { ...doc.settings, ...settings };
  const changedIds = next.changedOnly ? changedClauseIds(doc) : null;
  const regex = analyze(doc, next)
    .filter((row) => !ruleId || row.ruleId === ruleId)
    .filter((row) => !changedIds || (row.clauseId && changedIds.includes(row.clauseId)))
    .map(({ ruleId, clauseId, outcome, title }) => ({ ruleId, clauseId, outcome, title }));
  const clauses = doc.clauses
    .filter((clause) => !changedIds || changedIds.includes(clause.id))
    .filter((clause) => !next.scope || clause.id === next.scope)
    .map(({ id, kind, text, nativeOnly }) => ({
      id,
      kind,
      text,
      ...(nativeOnly && { nativeOnly: true }),
    }));
  return {
    task: "first-pass",
    party: next.party,
    style: next.style,
    jurisdiction: next.jurisdiction,
    instructions: [next.projectInstructions, next.instructions].filter(Boolean).join("\n"),
    context: next.context || "",
    projectInstructions: next.projectInstructions || "",
    attachments: (next.attachments || []).map(({ id, name, text }) => ({ id, name, text })),
    clauses,
    regex,
    ...(changedIds && { changedIds }),
  };
}

export async function collectFirstPass(doc, action, { enabled, complete } = {}) {
  if (!enabled || !complete) return [];
  if (action.ruleId && !String(action.ruleId).startsWith("ai:")) return [];
  if (action.settings?.playbook && action.settings.playbook.kind && action.settings.playbook.kind !== "msa")
    return [];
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
