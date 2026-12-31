// Deterministic Guided Intake, Conditional Show-If, Repeating Items (1-level nesting
// + cross-references), CSV Lookups, Business-Day Calculations, Paper Deflection / Kickout,
// Data Manager, and Cross-Workflow Push (Layer 3). Zero eval() / new Function().

import { resolveEffectivePolicy } from "./vendors.js";

export const QUESTION_TYPES = Object.freeze([
  "text",
  "email",
  "number",
  "date",
  "boolean",
  "single_select",
  "repeating_item",
  "entity_ref",
]);

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const SHOW_IF_OPS = new Set(["eq", "neq", "gt", "gte", "lt", "lte", "in"]);

function randomId() {
  return globalThis.crypto.randomUUID();
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

const BLOCKED_PATH_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export function getPath(obj, dotPath) {
  if (!dotPath || typeof dotPath !== "string") return undefined;
  return dotPath.split(".").reduce((acc, key) => {
    if (acc == null || typeof acc !== "object" || BLOCKED_PATH_KEYS.has(key)) return undefined;
    if (!Object.prototype.hasOwnProperty.call(acc, key)) return undefined;
    return acc[key];
  }, obj);
}

// --- Business-day date helpers ---
function parseIsoDate(input) {
  if (!input || typeof input !== "string") return null;
  const m = input.trim().match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return null;
  return new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
}

function formatIsoDate(date) {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function nextBusinessDay(isoDate) {
  const d = parseIsoDate(isoDate);
  if (!d) return "";
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) {
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return formatIsoDate(d);
}

export function addBusinessDays(isoDate, days) {
  const d = parseIsoDate(isoDate);
  if (!d) return "";
  const count = Number(days) || 0;
  const step = count >= 0 ? 1 : -1;
  let remaining = Math.abs(Math.trunc(count));
  while (remaining > 0) {
    d.setUTCDate(d.getUTCDate() + step);
    const wd = d.getUTCDay();
    if (wd !== 0 && wd !== 6) remaining--;
  }
  return formatIsoDate(d);
}

export function dateDiff(startIso, endIso, mode = "calendar") {
  const a = parseIsoDate(startIso);
  const b = parseIsoDate(endIso);
  if (!a || !b) return 0;
  if (mode === "business") {
    const sign = b >= a ? 1 : -1;
    const cur = new Date(Math.min(a.getTime(), b.getTime()));
    const target = Math.max(a.getTime(), b.getTime());
    let days = 0;
    while (cur.getTime() < target) {
      cur.setUTCDate(cur.getUTCDate() + 1);
      const wd = cur.getUTCDay();
      if (wd !== 0 && wd !== 6) days++;
    }
    return days * sign;
  }
  return Math.round((b.getTime() - a.getTime()) / 86_400_000);
}

// --- CSV Lookup Table support ---
export function parseCsvTable(csvText) {
  const lines = String(csvText || "")
    .trim()
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length < 2) return [];
  const headers = lines[0].split(",").map((h) => h.trim());
  return lines.slice(1).map((line) => {
    const cells = line.split(",").map((c) => c.trim());
    const row = {};
    headers.forEach((h, i) => {
      row[h] = cells[i] ?? "";
    });
    return row;
  });
}

export function lookupCsv(rows, matchColumn, key) {
  const needle = String(key ?? "").trim().toLowerCase();
  return (rows || []).find((r) => String(r[matchColumn] ?? "").trim().toLowerCase() === needle) || null;
}

// --- Safe Condition Evaluator (no eval/Function) ---
function parseLiteral(token, vars) {
  const t = token.trim();
  if (t === "true") return true;
  if (t === "false") return false;
  if (t === "null") return null;
  if ((t.startsWith("'") && t.endsWith("'")) || (t.startsWith('"') && t.endsWith('"'))) {
    return t.slice(1, -1);
  }
  if (/^-?\d+(?:\.\d+)?$/.test(t)) return Number(t);
  return getPath(vars, t);
}

function evalAtom(expr, vars) {
  const trimmed = expr.trim();
  if (!trimmed) return true;
  if (trimmed.startsWith("!")) return !evalAtom(trimmed.slice(1), vars);
  const m = trimmed.match(/^(.+?)\s*(==|!=|>=|<=|>|<)\s*(.+)$/);
  if (!m) {
    return Boolean(parseLiteral(trimmed, vars));
  }
  const left = parseLiteral(m[1], vars);
  const op = m[2];
  const right = parseLiteral(m[3], vars);
  if (op === "==") return left === right;
  if (op === "!=") return left !== right;
  if (op === ">=") return Number(left) >= Number(right);
  if (op === "<=") return Number(left) <= Number(right);
  if (op === ">") return Number(left) > Number(right);
  if (op === "<") return Number(left) < Number(right);
  return false;
}

export function evaluateCondition(condition, vars = {}) {
  if (condition == null || condition === true) return true;
  if (condition === false) return false;
  if (typeof condition === "object" && condition.variable) {
    const val = getPath(vars, condition.variable);
    const op = condition.op || "eq";
    if (op === "eq") return val === condition.value;
    if (op === "neq") return val !== condition.value;
    if (op === "gt") return Number(val) > Number(condition.value);
    if (op === "gte") return Number(val) >= Number(condition.value);
    if (op === "lt") return Number(val) < Number(condition.value);
    if (op === "lte") return Number(val) <= Number(condition.value);
    if (op === "in") return Array.isArray(condition.value) && condition.value.includes(val);
    return Boolean(val);
  }
  const str = String(condition).trim();
  if (!str) return true;
  // Support OR of AND clauses cleanly
  return str.split(/\s*\|\|\s*/).some((orPart) => orPart.split(/\s*&&\s*/).every((andPart) => evalAtom(andPart, vars)));
}

// --- Safe Deterministic Arithmetic & Date Calculation Evaluator ---
function tokenizeMath(expr) {
  const tokens = [];
  const re = /\s*(\d+(?:\.\d+)?|[a-zA-Z_][a-zA-Z0-9_.]*|[+\-*/()])\s*/g;
  let pos = 0;
  while (pos < expr.length) {
    re.lastIndex = pos;
    const m = re.exec(expr);
    if (!m || m.index !== pos) return null;
    tokens.push(m[1]);
    pos = re.lastIndex;
  }
  return tokens;
}

function evalArithmetic(expr, vars) {
  const tokens = tokenizeMath(expr);
  if (!tokens || !tokens.length) return 0;
  let idx = 0;
  const peek = () => tokens[idx];
  const take = () => tokens[idx++];

  function parseExpr() {
    let val = parseTerm();
    while (peek() === "+" || peek() === "-") {
      const op = take();
      const rhs = parseTerm();
      val = op === "+" ? val + rhs : val - rhs;
    }
    return val;
  }
  function parseTerm() {
    let val = parseFactor();
    while (peek() === "*" || peek() === "/") {
      const op = take();
      const rhs = parseFactor();
      val = op === "*" ? val * rhs : rhs === 0 ? 0 : val / rhs;
    }
    return val;
  }
  function parseFactor() {
    if (peek() === "(") {
      take();
      const val = parseExpr();
      if (peek() === ")") take();
      return val;
    }
    if (peek() === "-") {
      take();
      return -parseFactor();
    }
    const tok = take();
    if (tok == null) return 0;
    if (/^\d+(?:\.\d+)?$/.test(tok)) return Number(tok);
    return Number(getPath(vars, tok)) || 0;
  }
  const result = parseExpr();
  return Number.isFinite(result) ? Math.round(result * 100) / 100 : 0;
}

export function evaluateCalculation(formula, vars, csvTables = {}) {
  const f = String(formula || "").trim();
  if (!f) return null;

  const fnMatch = f.match(/^([a-zA-Z_][a-zA-Z0-9_]*)\((.*)\)$/);
  if (fnMatch) {
    const fnName = fnMatch[1];
    const args = fnMatch[2]
      .split(",")
      .map((a) => a.trim())
      .filter((a) => a.length > 0)
      .map((a) => parseLiteral(a, vars));
    if (fnName === "addBusinessDays") return addBusinessDays(args[0], args[1]);
    if (fnName === "nextBusinessDay") return nextBusinessDay(args[0]);
    if (fnName === "dateDiff") return dateDiff(args[0], args[1], args[2] || "calendar");
    if (fnName === "sumItems") {
      const list = Array.isArray(args[0]) ? args[0] : [];
      const field = String(args[1] || "amount");
      return list.reduce((sum, item) => sum + (Number(item?.[field]) || 0), 0);
    }
    if (fnName === "countItems") {
      return Array.isArray(args[0]) ? args[0].length : 0;
    }
    if (fnName === "lookupCsv") {
      const tableName = String(args[0] || "");
      const matchCol = String(args[1] || "");
      const key = args[2];
      const returnCol = String(args[3] || "");
      const row = lookupCsv(csvTables[tableName] || [], matchCol, key);
      return row ? row[returnCol] ?? "" : "";
    }
  }
  return evalArithmetic(f, vars);
}

function normalizeShowIf(showIf, questionLabel) {
  if (showIf == null || showIf === "" || showIf === true) return undefined;
  if (showIf === false) return false;
  if (typeof showIf === "string") {
    const text = showIf.trim().slice(0, 240);
    return text || undefined;
  }
  if (typeof showIf !== "object" || Array.isArray(showIf)) {
    fail(`Show-if for ${questionLabel} must be a condition.`);
  }
  const variable = String(showIf.variable || "").trim();
  if (!VARIABLE_NAME.test(variable)) fail(`Show-if for ${questionLabel} needs a variable name.`);
  const op = String(showIf.op || "eq").trim();
  if (!SHOW_IF_OPS.has(op)) fail(`Show-if for ${questionLabel} uses an unsupported comparison.`);
  return { variable, op, value: showIf.value };
}

function normalizeAttribute(raw, index, parentLabel) {
  if (!raw || typeof raw !== "object") fail(`Repeating field ${index + 1} on ${parentLabel} is incomplete.`);
  const variable = String(raw.variable || "").trim();
  if (!VARIABLE_NAME.test(variable)) fail(`Repeating field ${index + 1} on ${parentLabel} needs a variable name.`);
  const type = String(raw.type || "text").trim();
  if (!["text", "email", "number", "date", "boolean", "single_select"].includes(type)) {
    fail(`Repeating field ${variable} on ${parentLabel} uses an unsupported type.`);
  }
  const attribute = {
    variable,
    type,
    required: raw.required === true,
    label: String(raw.label || "").trim().slice(0, 120) || undefined,
  };
  if (type === "single_select") {
    const choices = Array.isArray(raw.choices) ? raw.choices.map((c) => String(c).trim()).filter(Boolean) : [];
    if (!choices.length) fail(`Repeating field ${variable} on ${parentLabel} needs at least one choice.`);
    attribute.choices = choices.slice(0, 40);
  }
  return attribute;
}

function normalizeQuestion(raw, index, seen) {
  if (!raw || typeof raw !== "object") fail(`Question ${index + 1} is incomplete.`);
  const label = String(raw.label || "").trim().slice(0, 160);
  if (!label) fail(`Question ${index + 1} needs a label.`);
  const variable = String(raw.variable || "").trim();
  if (!VARIABLE_NAME.test(variable)) fail(`Question "${label}" needs a variable name such as counterpartyName.`);
  if (seen.has(variable)) fail(`Variable ${variable} is used more than once.`);
  seen.add(variable);
  const type = String(raw.type || "text").trim();
  if (!QUESTION_TYPES.includes(type)) fail(`Question "${label}" uses an unsupported field type.`);
  const question = {
    id: String(raw.id || `q-${randomId().slice(0, 8)}`).trim().slice(0, 80),
    variable,
    type,
    label,
    required: raw.required === true,
  };
  const showIf = normalizeShowIf(raw.showIf, label);
  if (showIf !== undefined) question.showIf = showIf;
  if (type === "single_select") {
    const choices = Array.isArray(raw.choices) ? raw.choices.map((c) => String(c).trim()).filter(Boolean) : [];
    if (!choices.length) fail(`Question "${label}" needs at least one choice.`);
    question.choices = [...new Set(choices)].slice(0, 40);
  }
  if (type === "repeating_item") {
    const attributes = Array.isArray(raw.attributes) ? raw.attributes : [];
    if (!attributes.length) fail(`Question "${label}" needs at least one repeating field.`);
    const attrSeen = new Set();
    question.attributes = attributes.map((attr, i) => {
      const next = normalizeAttribute(attr, i, label);
      if (attrSeen.has(next.variable)) fail(`Repeating field ${next.variable} is used more than once on "${label}".`);
      attrSeen.add(next.variable);
      return next;
    });
  }
  if (type === "entity_ref") {
    const sourceVariable = String(raw.sourceVariable || "").trim();
    if (!VARIABLE_NAME.test(sourceVariable)) fail(`Question "${label}" needs a source list variable.`);
    question.sourceVariable = sourceVariable;
  }
  return question;
}

export function validateWorkflowTemplate(raw) {
  if (!raw || typeof raw !== "object") fail("Provide a workflow template object.");
  const name = String(raw.name || "").trim().slice(0, 120);
  if (!name) fail("Workflow name is required.");
  const questions = Array.isArray(raw.questions) ? raw.questions : [];
  if (!questions.length) fail("Workflow requires at least one question.");
  const seen = new Set();
  const normalized = questions.map((question, index) => normalizeQuestion(question, index, seen));
  for (const question of normalized) {
    if (question.type === "entity_ref" && !seen.has(question.sourceVariable)) {
      fail(`Question "${question.label}" refers to a missing list variable.`);
    }
  }
  return {
    id: String(raw.id || `wf-${randomId().slice(0, 8)}`).trim().slice(0, 80),
    name,
    description: String(raw.description || "").trim().slice(0, 500),
    businessUnitId: raw.businessUnitId || null,
    version: Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1,
    csvTables: raw.csvTables && typeof raw.csvTables === "object" ? raw.csvTables : {},
    deflectionRules: Array.isArray(raw.deflectionRules) ? raw.deflectionRules : [],
    questions: normalized,
    calculations: Array.isArray(raw.calculations) ? raw.calculations : [],
    templates: Array.isArray(raw.templates) ? raw.templates : [],
  };
}

export function computeSessionVariables(workflow, rawVars = {}, { businessUnit = null, globalPolicy = null } = {}) {
  const policy = resolveEffectivePolicy(globalPolicy || undefined, businessUnit);
  const vars = {
    ...structuredClone(rawVars || {}),
    buDeflectionThresholdUsd: policy.paperDeflectionThresholdUsd,
    buEscalationValueUsd: policy.earlyEscalationValueUsd,
  };

  // Resolve entity cross-references (e.g. primarySignatoryId -> primarySignatory object)
  for (const q of workflow.questions || []) {
    if (q.type === "entity_ref" && q.sourceVariable) {
      delete vars[`${q.variable}Resolved`];
      if (!vars[q.variable]) continue;
      const list = Array.isArray(vars[q.sourceVariable]) ? vars[q.sourceVariable] : [];
      const found = list.find((item) => item?.id === vars[q.variable] || item?.fullName === vars[q.variable]);
      if (found) vars[`${q.variable}Resolved`] = found;
    }
  }

  // Parse CSV tables
  const parsedTables = {};
  for (const [tableName, csv] of Object.entries(workflow.csvTables || {})) {
    parsedTables[tableName] = Array.isArray(csv) ? csv : parseCsvTable(csv);
  }

  // Evaluate calculations in order
  for (const calc of workflow.calculations || []) {
    if (!calc?.variable || !calc?.formula) continue;
    vars[calc.variable] = evaluateCalculation(calc.formula, vars, parsedTables);
  }
  return vars;
}

export function evaluateDeflection(workflow, vars, { businessUnit = null, globalPolicy = null } = {}) {
  const policy = resolveEffectivePolicy(globalPolicy || undefined, businessUnit);
  const ctx = {
    ...vars,
    buDeflectionThresholdUsd: policy.paperDeflectionThresholdUsd,
    buEscalationValueUsd: policy.earlyEscalationValueUsd,
  };
  for (const rule of workflow.deflectionRules || []) {
    if (evaluateCondition(rule.condition, ctx)) {
      return {
        matched: true,
        ruleId: rule.id,
        action: rule.action,
        message: rule.message,
        targetPlaybookId: rule.targetPlaybookId || null,
        targetWorkflowId: rule.targetWorkflowId || null,
      };
    }
  }
  return {
    matched: false,
    ruleId: null,
    action: "proceed_self_serve",
    message: "Eligible for deterministic self-serve document generation.",
    targetPlaybookId: null,
    targetWorkflowId: null,
  };
}

export function evaluateWorkflowSession(workflow, rawVars = {}, { businessUnit = null, globalPolicy = null } = {}) {
  const vars = computeSessionVariables(workflow, rawVars, { businessUnit, globalPolicy });
  const visibleQuestions = (workflow.questions || []).filter((q) => evaluateCondition(q.showIf, vars));
  const blank = (value) => value == null || (typeof value === "string" && !value.trim());
  const missingVariables = visibleQuestions
    .filter((q) => {
      const val = vars[q.variable];
      if (q.type !== "repeating_item") return q.required && blank(val);
      if (!Array.isArray(val) || !val.length) return q.required;
      return Array.isArray(q.attributes) &&
        val.some((item) => q.attributes.some((attr) => attr.required && blank(item?.[attr.variable])));
    })
    .map((q) => q.variable);

  const deflection = evaluateDeflection(workflow, vars, { businessUnit, globalPolicy });
  const status = missingVariables.length
    ? "in_progress"
    : deflection.action === "kickout_to_review_desk" ? "kicked_out" : "ready";

  return {
    variables: vars,
    visibleQuestions,
    missingVariables,
    deflection,
    status,
  };
}

function sessionAnswers(workflow, id, answers, { businessUnit, draft, globalPolicy }) {
  const input = { ...answers };
  const businessUnitId = businessUnit === undefined
    ? input.businessUnitId ?? input.buId ?? workflow.businessUnitId ?? null
    : businessUnit?.id ?? null;
  if (businessUnitId || "businessUnitId" in input) input.businessUnitId = businessUnitId;
  if ("buId" in input) input.buId = businessUnitId;
  const { status, variables, missingVariables, deflection } = evaluateWorkflowSession(workflow, input, { businessUnit, globalPolicy });
  return {
    businessUnitId,
    status: draft ? "in_progress" : status,
    variables,
    missingVariables,
    deflection,
    continuationUrl: `/?view=intake&workflow=${encodeURIComponent(workflow.id)}&session=${encodeURIComponent(id)}`,
    generatedArtifacts: [],
  };
}

export function createWorkflowSession(workflow, partialVars = {}, { id, createdBy = "Alex Morgan", businessUnit, draft, globalPolicy } = {}) {
  const sessionId = id || `wfs-${randomId()}`;
  const now = new Date().toISOString();
  return {
    id: sessionId,
    workflowId: workflow.id,
    workflowName: workflow.name,
    ...sessionAnswers(workflow, sessionId, partialVars, { businessUnit, draft, globalPolicy }),
    linkedReviewId: null,
    revision: 1,
    createdBy,
    createdAt: now,
    updatedAt: now,
  };
}

// HTTP requests supply the current registry entry. Standalone edits/copies
// without a registry can still use the policy from the last evaluation.
function savedUnit(session) {
  const { buDeflectionThresholdUsd, buEscalationValueUsd } = session?.variables || {};
  if (!session?.businessUnitId || buDeflectionThresholdUsd == null || buEscalationValueUsd == null) return;
  return {
    id: session.businessUnitId,
    policyOverrides: {
      paperDeflectionThresholdUsd: buDeflectionThresholdUsd,
      earlyEscalationValueUsd: buEscalationValueUsd,
    },
  };
}

export function updateWorkflowSession(workflow, session, patchVars = {}, { businessUnit, draft, expectedRevision, globalPolicy } = {}) {
  if (workflow.id !== session.workflowId) fail("The saved intake belongs to a different workflow.", 409);
  if (expectedRevision !== undefined && expectedRevision !== session.revision)
    fail("This intake has changed. Reload the saved intake before continuing.", 409);
  if (session.linkedReviewId) fail("This intake already has a linked review. Open it or reuse the details.", 409);
  const merged = { ...session.variables, ...patchVars };
  if (!merged.businessUnitId && session.businessUnitId) merged.businessUnitId = session.businessUnitId;
  if (businessUnit === undefined && merged.businessUnitId === session.businessUnitId) businessUnit = savedUnit(session);
  const next = {
    ...session,
    ...sessionAnswers(workflow, session.id, merged, { businessUnit, draft, globalPolicy }),
    revision: (session.revision || 1) + 1,
    updatedAt: new Date().toISOString(),
  };
  // A draft edit keeps the last assembled packet until counsel regenerates.
  if (draft && session.generatedArtifacts?.length) next.generatedArtifacts = session.generatedArtifacts;
  if (draft && session.completedAt) next.completedAt = session.completedAt;
  return next;
}

export function pushSessionToWorkflow(sourceSession, targetWorkflow, { createdBy = "Alex Morgan", businessUnit, globalPolicy } = {}) {
  const targetVarNames = new Set((targetWorkflow.questions || []).map((q) => q.variable));
  const carried = {};
  for (const [key, val] of Object.entries(sourceSession?.variables || {})) {
    // An unfinished order's computed subtotal (including zero) is not an answer.
    if (key === "contractValueUsd" && sourceSession.missingVariables?.includes("lineItems")) continue;
    if (targetVarNames.has(key) || ["counterpartyName", "effectiveDate", "governingLaw", "signatories", "businessUnitId"].includes(key)) {
      carried[key] = structuredClone(val);
    }
  }
  if (sourceSession?.businessUnitId) carried.businessUnitId = sourceSession.businessUnitId;
  if (businessUnit === undefined) businessUnit = savedUnit(sourceSession);
  // A copy is a pre-fill, not permission to submit even when every answer matched.
  const next = createWorkflowSession(targetWorkflow, carried, { createdBy, businessUnit, draft: true, globalPolicy });
  return {
    ...next,
    pushedFromSessionId: sourceSession?.id || null,
    pushedFromWorkflowId: sourceSession?.workflowId || null,
  };
}

// --- 3 Production-Style Synthetic Starter Workflows ---
export function seedWorkflows() {
  return [
    validateWorkflowTemplate({
      id: "wf-mutual-nda",
      name: "Mutual NDA Self-Serve",
      description: "Deterministic mutual non-disclosure agreement with repeating signatories, venue lookup, and notice-date calculation.",
      version: 1,
      csvTables: {
        venues: "state,courts,noticeEmail\nNew York,New York County NY,legal-ny@meridianglobal.example\nDelaware,New Castle County DE,legal-de@meridianglobal.example\nCalifornia,Santa Clara County CA,legal-ca@meridianglobal.example",
      },
      deflectionRules: [],
      questions: [
        { id: "q1", variable: "counterpartyName", type: "text", label: "Counterparty legal name", required: true },
        { id: "q2", variable: "purpose", type: "text", label: "Business purpose", required: true },
        { id: "q3", variable: "effectiveDate", type: "date", label: "Effective date (YYYY-MM-DD)", required: true },
        { id: "q4", variable: "governingLaw", type: "single_select", label: "Governing law", choices: ["New York", "Delaware", "California"], required: true },
        { id: "q5", variable: "confidentialityYears", type: "number", label: "Survival term (years)", required: true },
        { id: "q6", variable: "includeAiBan", type: "boolean", label: "Include AI model training prohibition?", required: false },
        {
          id: "q7",
          variable: "signatories",
          type: "repeating_item",
          label: "Authorized Signatories",
          required: true,
          attributes: [
            { variable: "fullName", type: "text", label: "Full name", required: true },
            { variable: "title", type: "text", label: "Title", required: true },
            { variable: "email", type: "email", label: "Email", required: true },
          ],
        },
        {
          id: "q8",
          variable: "primarySignatory",
          type: "entity_ref",
          sourceVariable: "signatories",
          label: "Primary notice signatory",
          required: false,
        },
      ],
      calculations: [
        { variable: "noticeDeadlineDate", formula: "addBusinessDays(effectiveDate, 10)" },
        { variable: "venueCourts", formula: "lookupCsv('venues', 'state', governingLaw, 'courts')" },
        { variable: "legalNoticeEmail", formula: "lookupCsv('venues', 'state', governingLaw, 'noticeEmail')" },
        { variable: "signatoryCount", formula: "countItems(signatories)" },
      ],
      templates: [
        {
          id: "tpl-mutual-nda",
          name: "Mutual NDA Standard",
          outputTitleTemplate: "{{ counterpartyName }}_Mutual_NDA_{{ effectiveDate }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "true",
          body: [
            "MUTUAL NON-DISCLOSURE AGREEMENT",
            "",
            'This Mutual Non-Disclosure Agreement ("Agreement") is effective as of {{ effectiveDate }} between Meridian Global, Inc. ("Meridian") and {{ counterpartyName }} ("Counterparty") for the purpose of {{ purpose }}.',
            "",
            "{{ number_iterator() }}. Confidentiality Obligation",
            "Each receiving party shall protect the disclosing party's Confidential Information using at least reasonable care for {{ confidentialityYears }} years following disclosure.",
            "",
            "{%p if includeAiBan %}{{ number_iterator() }}. AI Model Training Restriction",
            "Neither party may use the other party's Confidential Information to train, fine-tune, or evaluate artificial intelligence or machine learning models.{%p endif %}",
            "",
            "{{ number_iterator() }}. Breach Notice & Governing Law",
            "Notice of any suspected unauthorized disclosure must be delivered to {{ legalNoticeEmail }} by {{ noticeDeadlineDate }} (10 business days). This Agreement is governed by the laws of {{ governingLaw }}, with exclusive venue in {{ venueCourts }}.",
            "",
            "{{ number_iterator() }}. Execution ({{ signatoryCount }} Signatories)",
            "{% for sig in signatories %}Signatory: {{ sig.fullName }}, {{ sig.title }} ({{ sig.email }}){% endfor %}",
          ].join("\n"),
        },
      ],
    }),

    validateWorkflowTemplate({
      id: "wf-vendor-order",
      name: "Standard Vendor Order Form (< $50k Paper Deflection)",
      description: "Deflects low-value third-party paper onto Meridian's standard Order Form while computing line-item totals and signatory packets.",
      version: 1,
      deflectionRules: [
        {
          id: "deflect-low-value",
          condition: "paperOrigin == 'counterparty' && contractValueUsd < buDeflectionThresholdUsd",
          action: "offer_our_paper",
          message:
            "Contract value is below your Business Unit's paper-deflection threshold. Generate Meridian's Standard Vendor Order Form instead of reviewing third-party paper.",
        },
        {
          id: "kickout-high-value",
          condition: "contractValueUsd >= 250000",
          action: "kickout_to_review_desk",
          targetPlaybookId: "starter:msa",
          message: "Deal value is $250,000 or more. Routed to Legal Review Desk with pre-filled deal metadata.",
        },
      ],
      questions: [
        { id: "q1", variable: "counterpartyName", type: "text", label: "Vendor legal name", required: true },
        { id: "q2", variable: "paperOrigin", type: "single_select", label: "Paper origin", choices: ["our_paper", "counterparty"], required: true },
        { id: "q3", variable: "effectiveDate", type: "date", label: "Start date (YYYY-MM-DD)", required: true },
        { id: "q4", variable: "paymentDays", type: "number", label: "Payment terms (days)", required: true },
        {
          id: "q5",
          variable: "lineItems",
          type: "repeating_item",
          label: "Order Line Items",
          required: true,
          attributes: [
            { variable: "description", type: "text", label: "Description", required: true },
            { variable: "amount", type: "number", label: "Amount (USD)", required: true },
          ],
        },
        {
          id: "q6",
          variable: "signatories",
          type: "repeating_item",
          label: "Signatories",
          showIf: { variable: "paperOrigin", op: "eq", value: "our_paper" },
          required: false,
          attributes: [
            { variable: "fullName", type: "text", label: "Full name", required: true },
            { variable: "title", type: "text", label: "Title", required: true },
          ],
        },
      ],
      calculations: [
        { variable: "contractValueUsd", formula: "sumItems(lineItems, 'amount')" },
        { variable: "firstInvoiceDate", formula: "addBusinessDays(effectiveDate, 5)" },
        { variable: "defaultLiabilityCapUsd", formula: "contractValueUsd * 2" },
      ],
      templates: [
        {
          id: "tpl-order-form",
          name: "Standard Vendor Order Form",
          outputTitleTemplate: "{{ counterpartyName }}_Order_Form_{{ effectiveDate }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "paperOrigin == 'our_paper'",
          body: [
            "MERIDIAN STANDARD VENDOR ORDER FORM",
            "",
            "This Order Form is entered into as of {{ effectiveDate }} between Meridian Global, Inc. and {{ counterpartyName }}.",
            "",
            "{{ number_iterator() }}. Scope & Fees",
            "{% for item in lineItems %}- {{ item.description }}: USD {{ item.amount }}{% endfor %}",
            "Total Contract Value: USD {{ contractValueUsd }}. Invoices are payable Net {{ paymentDays }} days (initial invoice target {{ firstInvoiceDate }}).",
            "",
            "{{ number_iterator() }}. Limitation of Liability",
            "{% include_clause \"standard_cap\" %}",
          ].join("\n"),
        },
        {
          id: "tpl-signatory-certificate",
          name: "Individual Signatory Certificate",
          outputTitleTemplate: "{{ counterpartyName }}_Signatory_{{ item.fullName }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "paperOrigin == 'our_paper'",
          generateMultipleFor: "signatories",
          body: [
            "SIGNATORY AUTHORIZATION CERTIFICATE",
            "",
            "Authorized Signatory: {{ item.fullName }} ({{ item.title }}) for {{ counterpartyName }} under Order Form effective {{ effectiveDate }} (Total Value USD {{ contractValueUsd }}).",
          ].join("\n"),
        },
      ],
    }),

    validateWorkflowTemplate({
      id: "wf-enterprise-saas",
      name: "Enterprise SaaS Intake (Kickout -> Review Desk)",
      description: "Captures structured deal variables and automatically routes high-value or regulated-data agreements into Quill's Legal Review Desk.",
      version: 1,
      deflectionRules: [
        {
          id: "kickout-enterprise",
          condition: "contractValueUsd >= 250000 || includesRegulatedData == true",
          action: "kickout_to_review_desk",
          targetPlaybookId: "starter:msa",
          message:
            "Deal exceeds self-serve guardrails (value >= $250k or regulated personal/assessment data). Routed to Legal Review Desk with pre-filled deal variables.",
        },
      ],
      questions: [
        { id: "q1", variable: "counterpartyName", type: "text", label: "Vendor legal name", required: true },
        { id: "q2", variable: "contractValueUsd", type: "number", label: "Annualized contract value (USD)", required: true },
        { id: "q3", variable: "effectiveDate", type: "date", label: "Target effective date", required: true },
        { id: "q4", variable: "includesRegulatedData", type: "boolean", label: "Includes PII or regulated assessment data?", required: true },
        { id: "q5", variable: "businessUnitId", type: "text", label: "Business Unit ID", required: false },
      ],
      calculations: [
        { variable: "slaTargetDate", formula: "addBusinessDays(effectiveDate, 3)" },
      ],
      templates: [
        {
          id: "tpl-saas-summary",
          name: "Enterprise SaaS Standard Order",
          outputTitleTemplate: "{{ counterpartyName }}_SaaS_Agreement_{{ effectiveDate }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "contractValueUsd < 250000 && includesRegulatedData == false",
          body: [
            "STANDARD SAAS SUBSCRIPTION AGREEMENT",
            "",
            "Effective {{ effectiveDate }} between Meridian Global, Inc. and {{ counterpartyName }} for USD {{ contractValueUsd }} annually.",
            "",
            "{{ number_iterator() }}. Service Commitments",
            "Provider shall maintain 99.9% monthly uptime and deliver services consistent with Meridian security standards.",
          ].join("\n"),
        },
      ],
    }),

    validateWorkflowTemplate({
      id: "wf-commercial-packet",
      name: "Commercial packet",
      description:
        "One questionnaire assembles a governed packet: Mutual NDA, optional DPA and order form, and a counsel cover memo held for legal review.",
      version: 1,
      csvTables: {
        venues:
          "state,courts,noticeEmail\nNew York,New York County NY,legal-ny@meridianglobal.example\nDelaware,New Castle County DE,legal-de@meridianglobal.example\nCalifornia,Santa Clara County CA,legal-ca@meridianglobal.example",
      },
      deflectionRules: [],
      questions: [
        { id: "q1", variable: "counterpartyName", type: "text", label: "Counterparty legal name", required: true },
        { id: "q2", variable: "purpose", type: "text", label: "Business purpose", required: true },
        { id: "q3", variable: "effectiveDate", type: "date", label: "Effective date (YYYY-MM-DD)", required: true },
        {
          id: "q4",
          variable: "governingLaw",
          type: "single_select",
          label: "Governing law",
          choices: ["New York", "Delaware", "California"],
          required: true,
        },
        { id: "q5", variable: "confidentialityYears", type: "number", label: "Survival term (years)", required: true },
        { id: "q6", variable: "includeDpa", type: "boolean", label: "Include a data processing addendum?", required: true },
        { id: "q7", variable: "includeOrderForm", type: "boolean", label: "Include an order form?", required: true },
        {
          id: "q8",
          variable: "contractValueUsd",
          type: "number",
          label: "Order value (USD)",
          showIf: { variable: "includeOrderForm", op: "eq", value: true },
          required: true,
        },
        {
          id: "q9",
          variable: "paymentDays",
          type: "number",
          label: "Payment terms (days)",
          showIf: { variable: "includeOrderForm", op: "eq", value: true },
          required: true,
        },
        {
          id: "q10",
          variable: "signatories",
          type: "repeating_item",
          label: "Authorized Signatories",
          required: true,
          attributes: [
            { variable: "fullName", type: "text", label: "Full name", required: true },
            { variable: "title", type: "text", label: "Title", required: true },
            { variable: "email", type: "email", label: "Email", required: true },
          ],
        },
      ],
      calculations: [
        { variable: "noticeDeadlineDate", formula: "addBusinessDays(effectiveDate, 10)" },
        { variable: "venueCourts", formula: "lookupCsv('venues', 'state', governingLaw, 'courts')" },
        { variable: "legalNoticeEmail", formula: "lookupCsv('venues', 'state', governingLaw, 'noticeEmail')" },
        { variable: "signatoryCount", formula: "countItems(signatories)" },
      ],
      templates: [
        {
          id: "tpl-packet-nda",
          name: "Mutual NDA",
          outputTitleTemplate: "{{ counterpartyName }}_Mutual_NDA_{{ effectiveDate }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "true",
          body: [
            "MUTUAL NON-DISCLOSURE AGREEMENT",
            "",
            'This Mutual Non-Disclosure Agreement ("Agreement") is effective as of {{ effectiveDate }} between Meridian Global, Inc. ("Meridian") and {{ counterpartyName }} ("Counterparty") for the purpose of {{ purpose }}.',
            "",
            "{{ number_iterator() }}. Confidentiality Obligation",
            "Each receiving party shall protect the disclosing party's Confidential Information using at least reasonable care for {{ confidentialityYears }} years following disclosure.",
            "",
            "{{ number_iterator() }}. Breach Notice & Governing Law",
            "Notice of any suspected unauthorized disclosure must be delivered to {{ legalNoticeEmail }} by {{ noticeDeadlineDate }} (10 business days). This Agreement is governed by the laws of {{ governingLaw }}, with exclusive venue in {{ venueCourts }}.",
            "",
            "{{ number_iterator() }}. Execution ({{ signatoryCount }} Signatories)",
            "{% for sig in signatories %}Signatory: {{ sig.fullName }}, {{ sig.title }} ({{ sig.email }}){% endfor %}",
          ].join("\n"),
        },
        {
          id: "tpl-packet-dpa",
          name: "Data processing addendum",
          outputTitleTemplate: "{{ counterpartyName }}_DPA_{{ effectiveDate }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "includeDpa == true",
          body: [
            "DATA PROCESSING ADDENDUM",
            "",
            "This Data Processing Addendum is effective as of {{ effectiveDate }} between Meridian Global, Inc. and {{ counterpartyName }}.",
            "",
            "{{ number_iterator() }}. Processing Purpose",
            "Processor shall process personal data only to perform the services described as {{ purpose }}.",
            "",
            "{{ number_iterator() }}. Governing Law",
            "This Addendum is governed by the laws of {{ governingLaw }}.",
          ].join("\n"),
        },
        {
          id: "tpl-packet-order",
          name: "Commercial order form",
          outputTitleTemplate: "{{ counterpartyName }}_Order_Form_{{ effectiveDate }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "includeOrderForm == true",
          body: [
            "MERIDIAN COMMERCIAL ORDER FORM",
            "",
            "This Order Form is entered into as of {{ effectiveDate }} between Meridian Global, Inc. and {{ counterpartyName }}.",
            "",
            "{{ number_iterator() }}. Fees",
            "Total Contract Value: USD {{ contractValueUsd }}. Invoices are payable Net {{ paymentDays }} days.",
          ].join("\n"),
        },
        {
          id: "tpl-packet-counsel-cover",
          name: "Counsel cover memo",
          outputTitleTemplate: "{{ counterpartyName }}_Counsel_Cover_{{ effectiveDate }}.docx",
          outputMode: "docx",
          hideFromRequester: true,
          generateWhen: "true",
          body: [
            "COUNSEL COVER MEMO",
            "",
            "Packet for {{ counterpartyName }} effective {{ effectiveDate }}. Purpose: {{ purpose }}. Governing law: {{ governingLaw }}.",
            "Counsel reviews this memo with the assembled packet before release.",
          ].join("\n"),
        },
      ],
    }),
  ];
}
