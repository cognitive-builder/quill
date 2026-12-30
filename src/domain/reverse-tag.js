// Reverse-tagging: draft variables and a questionnaire from a golden DOCX.
// Deterministic extractors quote the uploaded document. Missing slots stay
// unresolved. Cited AI may propose extra fields only when a quote still
// matches the source. Save stays off until an owner reviews and confirms.

import { readDocx } from "./docx.js";
import { lintTemplate } from "./assembly.js";
import { QUESTION_TYPES, validateWorkflowTemplate } from "./workflows.js";

export const REVERSE_TAG_LIMITS = Object.freeze({
  fileBytes: 20 * 1024 * 1024,
  fileChars: 80_000,
  name: 120,
  fields: 40,
});

const VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MONTHS = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};
const HOUSE_PARTY = /\bMeridian Global, Inc\.?\b/i;
const COMPANY = /\b((?:[A-Z][A-Za-z0-9&.'’-]+(?:\s+[A-Z][A-Za-z0-9&.'’-]+){0,6}),?\s+(?:Inc\.|LLC|L\.L\.C\.|Ltd\.|Limited|Corp\.|Corporation|GmbH|PLC))\b/g;
const ISO_DATE = /\b(\d{4}-\d{2}-\d{2})\b/;
const LONG_DATE = /\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),\s+(\d{4})\b/i;
const EMAIL = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const MONEY = /\b(?:USD|US\$|\$)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]+)?|[0-9]+(?:\.[0-9]+)?)\b/i;
const YEARS = /\b(\d{1,2})\s+years?\b/i;
const NET_DAYS = /\bNet\s+(\d{1,3})\b/i;
const YES = /\b(yes|true|included|applies)\b/i;
const NO = /\b(no|false|excluded|does not apply)\b/i;

const LABEL_MAP = [
  { re: /^(counterparty(?: legal)? name|vendor(?: legal)? name|client(?: legal)? name|party name)$/i, variable: "counterpartyName", type: "text", label: "Counterparty legal name" },
  { re: /^(business purpose|purpose)$/i, variable: "purpose", type: "text", label: "Business purpose" },
  { re: /^(effective date|start date|target effective date|dated as of)$/i, variable: "effectiveDate", type: "date", label: "Effective date" },
  { re: /^(governing law|choice of law)$/i, variable: "governingLaw", type: "text", label: "Governing law" },
  { re: /^(survival term(?: \(years\))?|confidentiality(?: term| years)?|term \(years\))$/i, variable: "confidentialityYears", type: "number", label: "Survival term (years)" },
  { re: /^(payment terms(?: \(days\))?|payment days)$/i, variable: "paymentDays", type: "number", label: "Payment terms (days)" },
  { re: /^(annualized contract value(?: \(usd\))?|contract value(?: \(usd\))?|annual fee)$/i, variable: "contractValueUsd", type: "number", label: "Contract value (USD)" },
  { re: /^(includes (?:pii|personal data|regulated(?: assessment)? data)|regulated data)$/i, variable: "includesRegulatedData", type: "boolean", label: "Includes PII or regulated assessment data?" },
  { re: /^(include ai(?: model)? training(?: prohibition| restriction| ban)?|ai(?: model)? training(?: prohibition| restriction| ban)?)$/i, variable: "includeAiBan", type: "boolean", label: "Include AI model training prohibition?" },
  { re: /^(paper origin)$/i, variable: "paperOrigin", type: "single_select", label: "Paper origin", choices: ["our_paper", "counterparty"] },
];

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function check(ok, message, status = 400) {
  if (!ok) fail(message, status);
}

function clip(text, max) {
  return String(text || "").trim().slice(0, max);
}

function decodeBase64(value) {
  check(typeof value === "string" && value.length > 0, "Choose a DOCX file to read.");
  const buf = Buffer.from(value, "base64");
  check(buf.length > 0, "Choose a DOCX file to read.");
  check(buf.length <= REVERSE_TAG_LIMITS.fileBytes, "The DOCX must be 20 MB or smaller.");
  return buf;
}

function camelFromLabel(label) {
  const parts = String(label || "")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 6);
  if (!parts.length) return "";
  const [first, ...rest] = parts;
  const name = first.toLowerCase() + rest.map((part) => part[0].toUpperCase() + part.slice(1).toLowerCase()).join("");
  return VARIABLE_NAME.test(name) ? name : "";
}

function uniqueVariable(base, seen) {
  let name = VARIABLE_NAME.test(base) ? base : camelFromLabel(base) || "field";
  if (!VARIABLE_NAME.test(name)) name = "field";
  if (!seen.has(name)) {
    seen.add(name);
    return name;
  }
  let n = 2;
  while (seen.has(`${name}${n}`)) n += 1;
  const next = `${name}${n}`;
  seen.add(next);
  return next;
}

function quoteAround(text, index, length) {
  let start = Math.max(0, index - 36);
  let end = Math.min(text.length, index + length + 36);
  if (start > 0) {
    const space = text.lastIndexOf(" ", start);
    if (space >= 0 && start - space < 20) start = space + 1;
  }
  if (end < text.length) {
    const space = text.indexOf(" ", end);
    if (space >= 0 && space - end < 20) end = space;
  }
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function locateQuote(text, quote) {
  const needle = String(quote || "").trim();
  if (!needle) return null;
  const idx = text.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return null;
  return text.slice(idx, idx + needle.length);
}

function parseDate(raw) {
  const text = String(raw || "").trim();
  const iso = text.match(ISO_DATE);
  if (iso) return iso[1];
  const long = text.match(LONG_DATE);
  if (!long) return "";
  const month = MONTHS[long[1].toLowerCase()];
  if (!month) return "";
  return `${long[3]}-${month}-${String(long[2]).padStart(2, "0")}`;
}

function parseNumber(raw) {
  const text = String(raw || "").trim();
  const money = text.match(MONEY);
  if (money) return Number(money[1].replace(/,/g, ""));
  const years = text.match(YEARS);
  if (years) return Number(years[1]);
  const net = text.match(NET_DAYS);
  if (net) return Number(net[1]);
  if (/^-?\d+(?:\.\d+)?$/.test(text.replace(/,/g, ""))) return Number(text.replace(/,/g, ""));
  return null;
}

function parseBoolean(raw) {
  const text = String(raw || "").trim();
  if (YES.test(text) && !NO.test(text)) return true;
  if (NO.test(text) && !YES.test(text)) return false;
  return null;
}

function inferType(variable, sample) {
  const name = String(variable || "");
  if (/email/i.test(name) || EMAIL.test(sample)) return "email";
  if (/date/i.test(name) || parseDate(sample)) return "date";
  if (/^(include|includes|has)/i.test(name) || /^(true|false|yes|no)$/i.test(String(sample || "").trim())) return "boolean";
  if (/years|days|usd|amount|value|count|term/i.test(name) || (sample && parseNumber(sample) != null && !parseDate(sample))) {
    if (parseNumber(sample) != null) return "number";
  }
  return "text";
}

function coerceSample(type, sample) {
  if (sample == null || sample === "") return "";
  if (type === "date") return parseDate(sample) || String(sample).trim();
  if (type === "number") {
    const n = parseNumber(sample);
    return n == null ? String(sample).trim() : n;
  }
  if (type === "boolean") {
    const b = parseBoolean(sample);
    return b == null ? String(sample).trim() : b;
  }
  return String(sample).trim();
}

function labelMeta(label) {
  const clean = String(label || "").replace(/[:：]\s*$/, "").trim();
  return LABEL_MAP.find((item) => item.re.test(clean)) || null;
}

function fieldRecord({ variable, type, label, sample, quote, source, required = true, choices, attributes }) {
  const record = {
    variable,
    type: QUESTION_TYPES.includes(type) ? type : "text",
    label: clip(label, 160) || variable,
    required: required !== false,
    sample: sample ?? "",
    quote: clip(quote, 280),
    source,
    status: "drafted",
  };
  if (record.type === "single_select") record.choices = choices || [];
  if (record.type === "repeating_item") record.attributes = attributes || [];
  return record;
}

function addField(fields, seen, next) {
  if (fields.length >= REVERSE_TAG_LIMITS.fields) return;
  if (!next?.quote) return;
  const existing = fields.find((field) => field.variable === next.variable);
  if (existing) return;
  fields.push(next);
  seen.add(next.variable);
}

export async function readGoldenDocx(file) {
  check(file && typeof file === "object", "Choose a DOCX file to read.");
  const name = clip(file.name, 200);
  check(name, "The file needs a name.");
  check(/\.docx$/i.test(name) || file.dataBase64, "Choose a Word document (.docx).");
  const bytes = file.dataBase64 ? decodeBase64(file.dataBase64) : null;
  check(bytes, "Choose a DOCX file.");
  check(bytes[0] === 0x50 && bytes[1] === 0x4b, "Choose an unencrypted Word document (.docx).");
  const parsed = await readDocx(bytes, name);
  const text = [parsed.title, ...(parsed.clauses || []).map((clause) => clause.text)].filter(Boolean).join("\n");
  const clean = String(text || "").replace(/\u0000/g, "").trim();
  check(clean, `No readable text found in ${name}.`);
  check(clean.length <= REVERSE_TAG_LIMITS.fileChars, `${name} is longer than 80,000 characters.`);
  return {
    name,
    title: clip(parsed.title, REVERSE_TAG_LIMITS.name) || name.replace(/\.docx$/i, ""),
    text: clean,
    chars: clean.length,
  };
}

function extractExistingTags(text, fields, seen) {
  const re = /\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g;
  let match;
  while ((match = re.exec(text))) {
    const variable = match[1];
    if (variable === "number_iterator") continue;
    const quote = locateQuote(text, match[0]);
    if (!quote) continue;
    addField(fields, seen, fieldRecord({
      variable: uniqueVariable(variable, seen),
      type: inferType(variable, ""),
      label: variable.replace(/([A-Z])/g, " $1").replace(/^./, (c) => c.toUpperCase()),
      sample: "",
      quote,
      source: "template-tag",
    }));
  }
}

function extractPlaceholders(text, fields, seen) {
  const patterns = [
    /\[([^\]\n]{2,60})\]/g,
    /<<([^>\n]{2,60})>>/g,
    /«([^»\n]{2,60})»/g,
    /\{\{([A-Z][A-Z0-9_ ]{1,40})\}\}/g,
  ];
  for (const re of patterns) {
    let match;
    while ((match = re.exec(text))) {
      const raw = match[1].trim();
      if (/^(if|endif|for|endfor|else)$/i.test(raw)) continue;
      const meta = labelMeta(raw);
      const preferred = meta?.variable || camelFromLabel(raw) || raw;
      if (seen.has(preferred)) continue;
      const variable = uniqueVariable(preferred, seen);
      const quote = locateQuote(text, match[0]);
      if (!quote) continue;
      addField(fields, seen, fieldRecord({
        variable,
        type: meta?.type || inferType(variable, ""),
        label: meta?.label || raw,
        sample: match[0],
        quote,
        source: "placeholder",
        choices: meta?.choices,
      }));
    }
  }
}

function extractLabeled(text, fields, seen) {
  const lines = text.split(/\n/);
  for (const line of lines) {
    const match = line.match(/^\s*([A-Za-z][A-Za-z0-9 /()&'-]{1,60})\s*[:：]\s*(.+?)\s*$/);
    if (!match) continue;
    const label = match[1].trim();
    const value = match[2].trim();
    if (/^(signatory|signed by|name|title|email)$/i.test(label)) continue;
    if (!value || /^_{3,}$/.test(value) || /^\[.+\]$/.test(value)) {
      const meta = labelMeta(label);
      const preferred = meta?.variable || camelFromLabel(label);
      if (preferred && seen.has(preferred)) continue;
      const variable = uniqueVariable(preferred, seen);
      const quote = locateQuote(text, line.trim());
      if (!quote) continue;
      addField(fields, seen, fieldRecord({
        variable,
        type: meta?.type || inferType(variable, ""),
        label: meta?.label || label,
        sample: value,
        quote,
        source: "blank",
        choices: meta?.choices,
      }));
      continue;
    }
    if (/\{\{\s*[A-Za-z_][A-Za-z0-9_]*\s*\}\}/.test(value)) continue;
    const meta = labelMeta(label);
    const preferred = meta?.variable || camelFromLabel(label);
    if (preferred && seen.has(preferred)) continue;
    const type = meta?.type || inferType(meta?.variable || label, value);
    const variable = uniqueVariable(preferred, seen);
    const quote = locateQuote(text, line.trim()) || locateQuote(text, value);
    if (!quote) continue;
    addField(fields, seen, fieldRecord({
      variable,
      type,
      label: meta?.label || label,
      sample: coerceSample(type, value),
      quote,
      source: "labeled",
      choices: meta?.choices,
    }));
  }
}

function extractPartyLine(text, fields, seen) {
  if (fields.some((field) => field.variable === "counterpartyName")) return;
  const between = text.match(/\bbetween\s+(.+?)\s+and\s+(.+?)(?:\s+\(|\.|,|$)/i);
  const companies = [...text.matchAll(COMPANY)].map((match) => match[1].replace(/,$/, "").trim());
  let sample = "";
  let quote = "";
  if (between) {
    const left = between[1].replace(/["“”]/g, "").trim();
    const right = between[2].replace(/["“”].*$/, "").replace(/,$/, "").trim();
    sample = HOUSE_PARTY.test(left) ? right : HOUSE_PARTY.test(right) ? left : right;
    quote = locateQuote(text, between[0]) || locateQuote(text, sample);
  } else {
    sample = companies.find((name) => !HOUSE_PARTY.test(name)) || "";
    quote = sample ? locateQuote(text, sample) : "";
  }
  if (!sample || !quote) return;
  addField(fields, seen, fieldRecord({
    variable: uniqueVariable("counterpartyName", seen),
    type: "text",
    label: "Counterparty legal name",
    sample,
    quote,
    source: "party",
  }));
}

function extractDatesAndLaw(text, fields, seen) {
  if (!fields.some((field) => field.variable === "effectiveDate")) {
    const iso = text.match(ISO_DATE);
    const long = text.match(LONG_DATE);
    const hit = iso || long;
    if (hit) {
      const sample = parseDate(hit[0]);
      const quote = locateQuote(text, hit[0]);
      if (sample && quote) {
        addField(fields, seen, fieldRecord({
          variable: uniqueVariable("effectiveDate", seen),
          type: "date",
          label: "Effective date",
          sample,
          quote,
          source: "date",
        }));
      }
    }
  }
  if (!fields.some((field) => field.variable === "governingLaw")) {
    const law = text.match(/\bgoverned by the laws of\s+([A-Z][A-Za-z]+(?:\s+[A-Z][A-Za-z]+)?)/);
    if (law) {
      const quote = locateQuote(text, law[0]);
      if (quote) {
        addField(fields, seen, fieldRecord({
          variable: uniqueVariable("governingLaw", seen),
          type: "text",
          label: "Governing law",
          sample: law[1].trim(),
          quote,
          source: "clause",
        }));
      }
    }
  }
}

function extractSignatories(text, fields, seen) {
  if (fields.some((field) => field.variable === "signatories")) return;
  const rows = [];
  const re = /(?:Signatory|Signed by|Name)\s*[:：]\s*([A-Z][A-Za-z.'’-]+(?:\s+[A-Z][A-Za-z.'’-]+)+)\s*(?:,\s*([^,\n(]{2,60}))?(?:\s*\(([^)]+)\))?/g;
  let match;
  while ((match = re.exec(text))) {
    const quote = locateQuote(text, match[0]);
    if (!quote) continue;
    rows.push({
      fullName: match[1].trim(),
      title: (match[2] || "").trim(),
      email: EMAIL.test(match[3] || "") ? match[3].trim() : "",
      quote,
    });
  }
  if (rows.length < 1) return;
  addField(fields, seen, fieldRecord({
    variable: uniqueVariable("signatories", seen),
    type: "repeating_item",
    label: "Signatories",
    sample: rows.map((row) => row.fullName).join(", "),
    quote: rows[0].quote,
    source: "signatory",
    attributes: [
      { variable: "fullName", type: "text", label: "Full name", required: true },
      { variable: "title", type: "text", label: "Title", required: Boolean(rows.some((row) => row.title)) },
      { variable: "email", type: "email", label: "Email", required: Boolean(rows.some((row) => row.email)) },
    ],
  }));
}

function applyCitedAi(fields, seen, text, aiFields) {
  if (!Array.isArray(aiFields) || !aiFields.length) return fields;
  for (const extra of aiFields) {
    if (!extra || extra.value == null || extra.value === "") continue;
    const quote = locateQuote(text, extra.quote || extra.citation?.quote);
    if (!quote) continue;
    const variable = uniqueVariable(String(extra.variable || "").trim() || camelFromLabel(extra.label), seen);
    const type = QUESTION_TYPES.includes(extra.type) ? extra.type : inferType(variable, extra.value);
    addField(fields, seen, fieldRecord({
      variable,
      type,
      label: extra.label || variable,
      sample: coerceSample(type, extra.value),
      quote,
      source: "cited-ai",
    }));
    const added = fields.find((field) => field.variable === variable);
    if (added) added.method = "cited-ai";
  }
  return fields;
}

function replaceAllLiteral(haystack, needle, replacement) {
  if (!needle) return haystack;
  return haystack.split(needle).join(replacement);
}

export function tagTemplateBody(text, fields) {
  let body = String(text || "");
  const replacements = [];
  for (const field of fields) {
    if (field.type === "repeating_item" && field.variable === "signatories") continue;
    const token = `{{ ${field.variable} }}`;
    if (field.source === "template-tag") continue;
    if (field.source === "placeholder" && field.sample) {
      replacements.push({ needle: String(field.sample), token, size: String(field.sample).length });
      continue;
    }
    const sample = field.sample;
    if (sample === "" || sample == null || typeof sample === "boolean") continue;
    const raw = String(sample);
    replacements.push({ needle: raw, token, size: raw.length });
    if (field.type === "date") {
      const long = [...body.matchAll(new RegExp(LONG_DATE.source, "gi"))];
      for (const hit of long) {
        if (parseDate(hit[0]) === sample) replacements.push({ needle: hit[0], token, size: hit[0].length });
      }
    }
    if (field.type === "number") {
      const money = [...body.matchAll(new RegExp(MONEY.source, "gi"))];
      for (const hit of money) {
        if (parseNumber(hit[0]) === sample) replacements.push({ needle: hit[0], token, size: hit[0].length });
      }
    }
  }
  replacements.sort((a, b) => b.size - a.size);
  const used = new Set();
  for (const item of replacements) {
    if (!item.needle || used.has(item.needle) || item.needle === item.token) continue;
    if (!body.includes(item.needle)) continue;
    body = replaceAllLiteral(body, item.needle, item.token);
    used.add(item.needle);
  }
  if (fields.some((field) => field.variable === "signatories") && /Signatory\s*:/i.test(body)) {
    body = body.replace(
      /(?:Signatory|Signed by)\s*[:：]\s*[^\n]+/gi,
      "{% for sig in signatories %}Signatory: {{ sig.fullName }}, {{ sig.title }} ({{ sig.email }}){% endfor %}",
    );
    body = body.replace(
      /(\{% for sig in signatories %\}[\s\S]*?\{% endfor %\}\n?)+/g,
      "{% for sig in signatories %}Signatory: {{ sig.fullName }}, {{ sig.title }} ({{ sig.email }}){% endfor %}\n",
    );
  }
  return body.trim();
}

function slugId(name) {
  const slug = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return slug ? `wf-${slug}` : `wf-golden-${Date.now().toString(36)}`;
}

function uniqueWorkflowId(base, existing) {
  const taken = new Set((existing || []).map((item) => item.id));
  if (!taken.has(base)) return base;
  let n = 2;
  while (taken.has(`${base}-${n}`)) n += 1;
  return `${base}-${n}`;
}

function questionsFromFields(fields) {
  return fields.map((field, index) => {
    const question = {
      id: `q${index + 1}`,
      variable: field.variable,
      type: field.type,
      label: field.label,
      required: field.required !== false,
    };
    if (field.type === "single_select") question.choices = field.choices?.length ? field.choices : ["Option A", "Option B"];
    if (field.type === "repeating_item") question.attributes = field.attributes;
    return question;
  });
}

export async function proposeReverseTag({ file, existingWorkflows = [], aiFields } = {}) {
  const source = await readGoldenDocx(file);
  const fields = [];
  const seen = new Set();
  extractExistingTags(source.text, fields, seen);
  extractPlaceholders(source.text, fields, seen);
  extractLabeled(source.text, fields, seen);
  extractPartyLine(source.text, fields, seen);
  extractDatesAndLaw(source.text, fields, seen);
  extractSignatories(source.text, fields, seen);
  applyCitedAi(fields, seen, source.text, aiFields);

  const questions = questionsFromFields(fields);
  const body = tagTemplateBody(source.text, fields);
  const name = source.title;
  const workflow = {
    id: uniqueWorkflowId(slugId(name), existingWorkflows),
    name,
    description: `Drafted from ${source.name}. Review the fields, then save.`,
    version: 1,
    questions,
    templates: body
      ? [{
          id: "tpl-golden",
          name: `${name} template`,
          outputTitleTemplate: "{{ counterpartyName }}.docx",
          outputMode: "docx",
          hideFromRequester: false,
          generateWhen: "true",
          body,
        }]
      : [],
  };

  return {
    confirmed: false,
    saved: false,
    source: { name: source.name, title: source.title, chars: source.chars },
    fields,
    workflow,
    quotes: fields.map((field) => field.quote).filter(Boolean),
  };
}

export function confirmReverseTag({ proposal, workflow, confirmed } = {}) {
  check(confirmed === true, "Review the drafted fields, then save.");
  check(proposal && typeof proposal === "object", "Draft the fields from a golden DOCX first.");
  check(proposal.saved !== true, "This draft is already saved.");
  const draft = workflow && typeof workflow === "object" ? workflow : proposal.workflow;
  check(draft && typeof draft === "object", "Review the drafted workflow before saving.");
  const saved = validateWorkflowTemplate(draft);
  for (const tpl of saved.templates || []) {
    const lint = lintTemplate(tpl.body || "");
    check(lint.valid, `Template '${tpl.name || tpl.id}' syntax error: ${lint.errors.map((e) => e.message).join(" ")}`);
  }
  return {
    confirmed: true,
    saved: true,
    workflow: saved,
  };
}
