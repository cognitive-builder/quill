// Deterministic DOCX Template Assembly Engine & Pre-Flight Syntax Linter (Layer 3).
// Supports {{ var }}, number_iterator(), inline {% if %}, paragraph-removing {%p if %},
// repeating {% for item in list %}, composable {% include_clause "id" %}, Generate Multiple,
// and real OOXML DOCX generation with zero LLM text drift.

import { writeDocx } from "./docx.js";
import { evaluateCondition, getPath } from "./workflows.js";

export const DEFAULT_CLAUSE_LIBRARY = Object.freeze({
  standard_cap:
    "Each party's aggregate liability arising out of or related to this Order Form shall not exceed two times (2x) the total fees paid or payable hereunder (USD {{ defaultLiabilityCapUsd }}), except for confidentiality breaches or indemnification obligations.",
  mutual_indemnity:
    "Each party shall defend, indemnify, and hold harmless the other party from third-party claims arising from intellectual property infringement, gross negligence, or willful misconduct.",
  ai_training_ban:
    "Provider shall not use Client Data, prompts, or outputs to train, fine-tune, or improve any foundation or third-party machine learning model.",
});

// Pre-flight "Check for Errors" syntax linter catching malformed template tags before publish/run
export function lintTemplate(templateText) {
  const src = String(templateText || "");
  const errors = [];
  const stack = [];

  // Check unbalanced delimiters
  const openDouble = (src.match(/\{\{/g) || []).length;
  const closeDouble = (src.match(/\}\}/g) || []).length;
  if (openDouble !== closeDouble) {
    errors.push({ code: "unbalanced_var", message: `Unbalanced variable tags: ${openDouble} '{{' vs ${closeDouble} '}}'.` });
  }
  const openTag = (src.match(/\{%p?\s/g) || []).length;
  const closeTag = (src.match(/%\}/g) || []).length;
  if (openTag !== closeTag) {
    errors.push({ code: "unbalanced_block", message: `Unbalanced block tags: ${openTag} '{%' vs ${closeTag} '%}'.` });
  }

  // Empty variable tags
  if (/\{\{\s*\}\}/.test(src)) {
    errors.push({ code: "empty_var", message: "Empty variable expression '{{ }}' found." });
  }

  // Validate block tag nesting ({% if %}..{% endif %}, {%p if %}..{%p endif %}, {% for %}..{% endfor %})
  const tagRe = /\{%(p)?\s*(if\b[^%]*|else\s*|endif\s*|for\b[^%]*|endfor\s*|include_clause\b[^%]*)%\}/g;
  for (const m of src.matchAll(tagRe)) {
    const isPara = Boolean(m[1]);
    const body = m[2].trim();
    if (body.startsWith("if ")) {
      const cond = body.slice(3).trim();
      if (!cond) errors.push({ code: "empty_condition", message: "Empty condition in if block." });
      stack.push({ kind: isPara ? "p_if" : "if", index: m.index });
    } else if (body === "else") {
      const top = stack.at(-1);
      if (!top || (top.kind !== "if" && top.kind !== "p_if")) {
        errors.push({ code: "orphan_else", message: "'else' block without matching 'if'." });
      }
    } else if (body === "endif") {
      const expected = isPara ? "p_if" : "if";
      const top = stack.pop();
      if (!top || top.kind !== expected) {
        errors.push({ code: "mismatched_endif", message: `Mismatched '${isPara ? "%p endif" : "% endif"}' block.` });
      }
    } else if (body.startsWith("for ")) {
      if (!/^for\s+[a-zA-Z_][a-zA-Z0-9_]*\s+in\s+[a-zA-Z_][a-zA-Z0-9_.]*$/.test(body)) {
        errors.push({ code: "invalid_for", message: `Malformed loop syntax: '${body}'. Use 'for item in collection'.` });
      }
      stack.push({ kind: "for", index: m.index });
    } else if (body === "endfor") {
      const top = stack.pop();
      if (!top || top.kind !== "for") {
        errors.push({ code: "mismatched_endfor", message: "Mismatched 'endfor' without matching 'for'." });
      }
    } else if (body.startsWith("include_clause")) {
      if (!/^include_clause\s+["'][a-zA-Z0-9_-]+["']$/.test(body)) {
        errors.push({ code: "invalid_include", message: `Malformed include_clause syntax: '${body}'.` });
      }
    }
  }

  for (const unclosed of stack) {
    errors.push({ code: "unclosed_block", message: `Unclosed '${unclosed.kind}' block starting at offset ${unclosed.index}.` });
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

function interpolateVars(text, vars, counter) {
  return text.replace(/\{\{\s*([^}]+?)\s*\}\}/g, (_match, expr) => {
    const clean = expr.trim();
    if (clean === "number_iterator()") {
      counter.value += 1;
      return String(counter.value);
    }
    const val = getPath(vars, clean);
    if (val === undefined || val === null) return "";
    if (typeof val === "number") return String(val);
    return String(val);
  });
}

export function renderTemplateText(templateText, variables = {}, { clauses = DEFAULT_CLAUSE_LIBRARY } = {}) {
  const lint = lintTemplate(templateText);
  if (!lint.valid) {
    throw Object.assign(new Error(`Template syntax error: ${lint.errors.map((e) => e.message).join(" ")}`), {
      status: 400,
      errors: lint.errors,
    });
  }

  const vars = variables || {};
  const clauseMap = { ...DEFAULT_CLAUSE_LIBRARY, ...(clauses || {}) };

  // 1) Expand composable sub-templates {% include_clause "id" %}
  let out = String(templateText || "").replace(
    /\{%\s*include_clause\s+["']([a-zA-Z0-9_-]+)["']\s*%\}/g,
    (_m, clauseKey) => clauseMap[clauseKey] || "",
  );

  // 2) Clean paragraph-removing conditionals {%p if cond %}...{%p endif %}
  out = out.replace(/\{%p\s+if\s+([^%]+?)%\}([\s\S]*?)\{%p\s+endif\s*%\}/g, (_m, cond, body) => {
    return evaluateCondition(cond, vars) ? body : "__QUILL_REMOVE_PARA__";
  });

  // 3) Inline conditionals {% if cond %}...{% else %}...{% endif %}
  out = out.replace(/\{%\s*if\s+([^%]+?)%\}([\s\S]*?)\{%\s*endif\s*%\}/g, (_m, cond, body) => {
    const [thenPart, elsePart = ""] = body.split(/\{%\s*else\s*%\}/);
    return evaluateCondition(cond, vars) ? thenPart : elsePart;
  });

  // 4) Repeating loops {% for item in list %}...{% endfor %} (supports nested loops / 1-level nesting)
  const counter = { value: 0 };
  out = out.replace(
    /\{%\s*for\s+([a-zA-Z_][a-zA-Z0-9_]*)\s+in\s+([a-zA-Z_][a-zA-Z0-9_.]*)\s*%\}([\s\S]*?)\{%\s*endfor\s*%\}/g,
    (_m, itemName, listPath, body) => {
      const list = getPath(vars, listPath);
      if (!Array.isArray(list) || !list.length) return "";
      return list
        .map((item, idx) =>
          interpolateVars(body, { ...vars, [itemName]: item, loopIndex: idx + 1 }, counter),
        )
        .join("\n");
    },
  );

  // 5) Final variable & number_iterator() pass
  out = interpolateVars(out, vars, counter);

  // Clean out removed paragraph markers and collapse excess blank lines
  const lines = out
    .split(/\r?\n/)
    .filter((line) => !line.includes("__QUILL_REMOVE_PARA__"))
    .map((line) => line.replace(/[ \t]+$/g, ""));

  return lines.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

export function textToClauses(renderedText, fallbackTitle = "Generated Agreement") {
  const blocks = String(renderedText || "")
    .split(/\n{1,}/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!blocks.length) {
    return {
      title: fallbackTitle,
      clauses: [{ id: "p1", kind: "p", text: fallbackTitle }],
    };
  }
  const clauses = blocks.map((text, idx) => {
    let kind = "p";
    if (idx === 0 && text.length <= 120 && (text === text.toUpperCase() || !/[.;]$/.test(text))) {
      kind = "title";
    } else if (/^\d+(?:\.\d+)?\.\s+[A-Z]/.test(text) && text.length <= 100 && !text.endsWith(".")) {
      kind = "heading";
    }
    return { id: `p${idx + 1}`, kind, text };
  });
  return {
    title: clauses[0].kind === "title" ? clauses[0].text : fallbackTitle,
    clauses,
  };
}

export async function assembleDocument(templateSpec, variables = {}, { clauses = DEFAULT_CLAUSE_LIBRARY } = {}) {
  const renderedText = renderTemplateText(templateSpec.body, variables, { clauses });
  const fileName = interpolateVars(templateSpec.outputTitleTemplate || `${templateSpec.name || "Document"}.docx`, variables, {
    value: 0,
  })
    .replace(/[^a-zA-Z0-9._-]+/g, "_")
    .replace(/^_+|_+$/g, "");
  const structured = textToClauses(renderedText, templateSpec.name || "Generated Agreement");
  const doc = {
    title: structured.title,
    clauses: structured.clauses,
    changes: [],
    comments: [],
  };
  const bytes = await writeDocx(doc, "original");
  return {
    templateId: templateSpec.id,
    name: templateSpec.name || structured.title,
    fileName: fileName.endsWith(".docx") ? fileName : `${fileName}.docx`,
    hideFromRequester: Boolean(templateSpec.hideFromRequester),
    renderedText,
    doc,
    docxBase64: Buffer.from(bytes).toString("base64"),
    byteLength: bytes.length,
  };
}

export async function generatePacket(workflow, session, { clauses = DEFAULT_CLAUSE_LIBRARY } = {}) {
  const vars = session?.variables || {};
  const artifacts = [];
  for (const tpl of workflow.templates || []) {
    const lint = lintTemplate(tpl.body || "");
    if (!lint.valid) {
      throw Object.assign(
        new Error(`Template '${tpl.name || tpl.id}' failed template check: ${lint.errors.map((e) => e.message).join(" ")}`),
        { status: 400, errors: lint.errors },
      );
    }
    if (tpl.generateWhen && !evaluateCondition(tpl.generateWhen, vars)) continue;
    if (tpl.generateMultipleFor) {
      const list = getPath(vars, tpl.generateMultipleFor);
      if (!Array.isArray(list) || !list.length) continue;
      for (const item of list) {
        artifacts.push(await assembleDocument(tpl, { ...vars, item }, { clauses }));
      }
    } else {
      artifacts.push(await assembleDocument(tpl, vars, { clauses }));
    }
  }
  return artifacts;
}
