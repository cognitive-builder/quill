// Blueprint catalog and multi-file autofill for guided intake.
// Deterministic extractors quote uploaded file text. Missing or conflicting
// values stay unresolved. Cited AI may propose extra fields only when a quote
// still matches the source file. Confirm is required before a draft intake exists.

import { readDocx } from "./docx.js";
import { readPdf } from "./pdf.js";
import { createWorkflowSession } from "./workflows.js";
import { BLUEPRINT_SCOPES, blueprintVisibleInScope } from "./blueprint-catalog.js";

export { BLUEPRINT_SCOPES, blueprintVisibleInScope };

export const BLUEPRINT_LIMITS = Object.freeze({
  files: 8,
  fileBytes: 20 * 1024 * 1024,
  fileChars: 80_000,
  name: 120,
  description: 500,
});

const KINDS = new Set(["deal_summary", "dpa_check", "amendment", "custom"]);
const SCOPES = new Set(["my", "org", "community"]);
const ID = /^[a-z0-9-]{1,80}$/;
const MONTHS = {
  january: "01", february: "02", march: "03", april: "04", may: "05", june: "06",
  july: "07", august: "08", september: "09", october: "10", november: "11", december: "12",
};
const OUR_PAPER = /\b(our (standard )?form|meridian('s)? (standard )?(order form|paper)|standard order form)\b/i;
const VENDOR_PAPER = /\b(vendor('s)? (form|paper)|their (form|paper)|counterparty paper|third[- ]party paper)\b/i;
const REGULATED_YES = /\b(pii|personal data|phi|protected health|gdpr|ccpa|student data|regulated (personal|assessment) data)\b/i;
const REGULATED_NO = /\b(no (pii|personal data|regulated data)|does not include (pii|personal data|regulated data))\b/i;
const AI_BAN = /\b((shall|may) not .{0,40}(train|fine-tune).{0,40}(ai|model)|ai model training (prohibition|restriction)|prohibit.{0,30}ai.{0,20}train)/i;
const COMPANY = /\b((?:[A-Z][A-Za-z0-9&.'’-]+(?:\s+[A-Z][A-Za-z0-9&.'’-]+){0,6}),?\s+(?:Inc\.|LLC|L\.L\.C\.|Ltd\.|Limited|Corp\.|Corporation|GmbH|PLC))\b/g;

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function check(ok, message, status = 400) {
  if (!ok) fail(message, status);
}

function randomId() {
  return globalThis.crypto.randomUUID();
}

function clip(text, max) {
  return String(text || "").trim().slice(0, max);
}

function quoteAround(text, index, length) {
  let start = Math.max(0, index - 48);
  let end = Math.min(text.length, index + length + 48);
  if (start > 0) {
    const space = text.lastIndexOf(" ", start);
    if (space >= 0 && start - space < 24) start = space + 1;
  }
  if (end < text.length) {
    const space = text.indexOf(" ", end);
    if (space >= 0 && space - end < 24) end = space;
  }
  return text.slice(start, end).replace(/\s+/g, " ").trim();
}

function citation(file, quote) {
  return {
    fileId: file.id,
    fileName: file.name,
    quote: clip(quote, 280),
  };
}

function locateQuote(file, quote) {
  const needle = String(quote || "").trim();
  if (!needle) return null;
  const hay = file.text;
  const idx = hay.toLowerCase().indexOf(needle.toLowerCase());
  if (idx < 0) return null;
  return citation(file, hay.slice(idx, idx + needle.length));
}

function asBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return null;
}

function decodeBase64(value) {
  check(typeof value === "string" && value.length > 0, "Choose a file to read.");
  const buf = Buffer.from(value, "base64");
  check(buf.length > 0, "Choose a file to read.");
  check(buf.length <= BLUEPRINT_LIMITS.fileBytes, "Each file must be 20 MB or smaller.");
  return buf;
}

function fileKind(name, bytes) {
  const lower = String(name || "").toLowerCase();
  if (/\.pdf$/.test(lower) || bytes?.subarray(0, 1024).toString("latin1").includes("%PDF-")) return "pdf";
  if (/\.docx$/.test(lower) || (bytes && bytes[0] === 0x50 && bytes[1] === 0x4b)) return "docx";
  if (/\.(txt|eml|md|csv)$/.test(lower)) return "text";
  if (!bytes) return "text";
  return null;
}

function textFromEmail(raw) {
  const text = String(raw || "");
  const split = text.search(/\r?\n\r?\n/);
  const body = split >= 0 ? text.slice(split).trim() : text;
  return body || text;
}

export function seedBlueprints() {
  return [
    validateBlueprint({
      id: "bp-deal-summary",
      name: "Deal summary",
      description: "Read a call transcript, pricing PDF, and email thread, then propose vendor order intake fields.",
      scope: "org",
      owner: "Workspace",
      workflowId: "wf-vendor-order",
      kind: "deal_summary",
      starter: true,
    }),
    validateBlueprint({
      id: "bp-dpa-check",
      name: "DPA check",
      description: "Read a DPA or privacy thread and propose enterprise SaaS intake fields, including regulated-data flags.",
      scope: "org",
      owner: "Workspace",
      workflowId: "wf-enterprise-saas",
      kind: "dpa_check",
      starter: true,
    }),
    validateBlueprint({
      id: "bp-amendment",
      name: "Amendment generator",
      description: "Collect amendment facts from an email thread and prior agreement, then open a mutual NDA intake draft.",
      scope: "community",
      owner: "Quill starters",
      workflowId: "wf-mutual-nda",
      kind: "amendment",
      starter: true,
    }),
  ];
}

export function validateBlueprint(raw) {
  check(raw && typeof raw === "object", "Provide a blueprint.");
  const name = clip(raw.name, BLUEPRINT_LIMITS.name);
  check(name, "Blueprint name is required.");
  const workflowId = clip(raw.workflowId, 80);
  check(workflowId, "Choose a workflow for this blueprint.");
  const scope = SCOPES.has(raw.scope) ? raw.scope : "my";
  const kind = KINDS.has(raw.kind) ? raw.kind : "custom";
  const id = clip(raw.id, 80) || `bp-${randomId().slice(0, 8)}`;
  check(ID.test(id), "Blueprint id must use lowercase letters, numbers, and hyphens.");
  return {
    id,
    name,
    description: clip(raw.description, BLUEPRINT_LIMITS.description),
    scope,
    owner: clip(raw.owner, 80) || "Workspace",
    ownerUsername: clip(raw.ownerUsername, 80) || null,
    workflowId,
    kind,
    starter: raw.starter === true,
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: raw.updatedAt || raw.createdAt || new Date().toISOString(),
  };
}

export async function readBlueprintSource(file, { ocrPdf } = {}) {
  check(file && typeof file === "object", "Choose a file to read.");
  const name = clip(file.name, 200);
  check(name, "Each file needs a name.");
  let text = typeof file.text === "string" ? file.text : "";
  let bytes = null;
  if (!text && file.dataBase64) bytes = decodeBase64(file.dataBase64);
  const kind = fileKind(name, bytes);
  check(kind, "Choose a TXT, EML, PDF, or DOCX file.");

  if (kind === "text") {
    if (!text && bytes) text = bytes.toString("utf8");
    if (/\.eml$/i.test(name)) text = textFromEmail(text);
  } else if (kind === "docx") {
    check(bytes, "Choose a DOCX file.");
    const parsed = await readDocx(bytes, name);
    text = [parsed.title, ...(parsed.clauses || []).map((clause) => clause.text)].filter(Boolean).join("\n");
  } else if (kind === "pdf") {
    check(bytes, "Choose a PDF file.");
    const parsed = await readPdf(bytes, name, { ocr: ocrPdf });
    text = [parsed.title, ...(parsed.clauses || []).map((clause) => clause.text)].filter(Boolean).join("\n");
  }

  text = String(text || "").replace(/\u0000/g, "").trim();
  check(text, `No readable text found in ${name}.`);
  check(text.length <= BLUEPRINT_LIMITS.fileChars, `${name} is longer than 80,000 characters.`);
  return {
    id: clip(file.id, 80) || `bpf-${randomId().slice(0, 8)}`,
    name,
    kind,
    chars: text.length,
    text,
  };
}

function collectMatches(files, pattern, mapValue) {
  const hits = [];
  for (const file of files) {
    const re = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
    let match;
    while ((match = re.exec(file.text))) {
      const value = mapValue(match, file);
      if (value == null || value === "") continue;
      hits.push({
        value,
        citation: citation(file, quoteAround(file.text, match.index, match[0].length)),
      });
    }
  }
  return hits;
}

function uniqueValues(hits) {
  const seen = new Map();
  for (const hit of hits) {
    const key = typeof hit.value === "object" ? JSON.stringify(hit.value) : String(hit.value);
    if (!seen.has(key)) seen.set(key, { value: hit.value, citations: [] });
    seen.get(key).citations.push(hit.citation);
  }
  return [...seen.values()];
}

function fieldResult(question, hits) {
  const unique = uniqueValues(hits);
  if (!unique.length) {
    return {
      variable: question.variable,
      label: question.label,
      type: question.type,
      required: Boolean(question.required),
      value: null,
      status: "unresolved",
      citations: [],
      method: "deterministic",
    };
  }
  if (unique.length > 1 && question.type !== "repeating_item") {
    return {
      variable: question.variable,
      label: question.label,
      type: question.type,
      required: Boolean(question.required),
      value: null,
      status: "conflict",
      citations: unique.flatMap((item) => item.citations).slice(0, 6),
      alternatives: unique.map((item) => item.value),
      method: "deterministic",
    };
  }
  return {
    variable: question.variable,
    label: question.label,
    type: question.type,
    required: Boolean(question.required),
    value: question.type === "repeating_item" ? unique.map((item) => item.value) : unique[0].value,
    status: "proposed",
    citations: unique.flatMap((item) => item.citations).slice(0, 6),
    method: "deterministic",
  };
}

function parseMoney(raw) {
  const n = Number(String(raw).replace(/,/g, ""));
  return Number.isFinite(n) && n >= 0 ? n : null;
}

function parseDate(raw) {
  const iso = String(raw).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (iso) return iso[0];
  const named = String(raw).match(/^([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})$/);
  if (!named) return null;
  const month = MONTHS[named[1].toLowerCase()];
  if (!month) return null;
  return `${named[3]}-${month}-${String(named[2]).padStart(2, "0")}`;
}

function labeled(files, labels) {
  const hits = [];
  const label = labels.map((item) => item.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const re = new RegExp(`(?:${label})\\s*[:\\-]\\s*([^\\n]{2,120})`, "gi");
  for (const file of files) {
    let match;
    while ((match = re.exec(file.text))) {
      hits.push({
        value: match[1].trim().replace(/[;]+$/, ""),
        citation: citation(file, quoteAround(file.text, match.index, match[0].length)),
      });
    }
  }
  return hits;
}

function extractCounterparty(files) {
  const labeledHits = labeled(files, ["Counterparty", "Vendor legal name", "Vendor", "Company", "Customer"]);
  if (labeledHits.length) return labeledHits;
  const hits = [];
  for (const file of files) {
    COMPANY.lastIndex = 0;
    let match;
    while ((match = COMPANY.exec(file.text))) {
      const name = match[1].replace(/\s+/g, " ").trim();
      if (/meridian global/i.test(name)) continue;
      hits.push({ value: name, citation: citation(file, quoteAround(file.text, match.index, match[0].length)) });
    }
  }
  return hits;
}

function extractDates(files) {
  const hits = labeled(files, ["Effective date", "Start date", "Target effective date", "Effective"]);
  hits.push(
    ...collectMatches(files, /\b(\d{4}-\d{2}-\d{2})\b/, (match) => parseDate(match[1])),
    ...collectMatches(
      files,
      /\b((?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},\s+\d{4})\b/i,
      (match) => parseDate(match[1]),
    ),
  );
  return hits.filter((hit) => hit.value);
}

function extractGoverningLaw(files, choices = []) {
  const allowed = choices.length ? choices : ["New York", "Delaware", "California"];
  const hits = [];
  for (const choice of allowed) {
    const re = new RegExp(`\\b${choice.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
    hits.push(...collectMatches(files, re, () => choice));
  }
  return hits;
}

function extractMoney(files) {
  return collectMatches(
    files,
    /(?:USD|US\$|\$)\s*([0-9]{1,3}(?:,[0-9]{3})*(?:\.[0-9]{1,2})?|[0-9]+(?:\.[0-9]{1,2})?)/i,
    (match) => parseMoney(match[1]),
  ).filter((hit) => hit.value != null);
}

function extractPaymentDays(files) {
  return collectMatches(files, /\b(?:net|payable(?:\s+in)?)\s*(\d{1,3})\b/i, (match) => Number(match[1]));
}

function extractYears(files) {
  return [
    ...labeled(files, ["Survival term", "Confidentiality term", "Term"]).flatMap((hit) => {
      const years = String(hit.value).match(/(\d+)\s*years?/i);
      return years ? [{ ...hit, value: Number(years[1]) }] : [];
    }),
    ...collectMatches(files, /\b(\d+)\s+years?\b/i, (match) => Number(match[1])),
  ];
}

function extractPurpose(files) {
  return labeled(files, ["Purpose", "Business purpose", "Subject", "Re"]);
}

function extractPaperOrigin(files) {
  const hits = [];
  for (const file of files) {
    const ours = file.text.match(OUR_PAPER);
    const theirs = file.text.match(VENDOR_PAPER);
    if (ours) hits.push({ value: "our_paper", citation: citation(file, quoteAround(file.text, ours.index, ours[0].length)) });
    if (theirs) hits.push({ value: "counterparty", citation: citation(file, quoteAround(file.text, theirs.index, theirs[0].length)) });
  }
  return hits;
}

function extractBoolean(files, yesRe, noRe) {
  const hits = [];
  for (const file of files) {
    const no = noRe ? file.text.match(noRe) : null;
    const yes = file.text.match(yesRe);
    if (no) hits.push({ value: false, citation: citation(file, quoteAround(file.text, no.index, no[0].length)) });
    else if (yes) hits.push({ value: true, citation: citation(file, quoteAround(file.text, yes.index, yes[0].length)) });
  }
  return hits;
}

function extractLineItems(files) {
  const hits = [];
  const re = /(?:^|\n)\s*(?:[-*]|\d+[.)])?\s*([A-Za-z][^\n:]{2,80}?)\s*[:\-–]\s*(?:USD|US\$|\$)\s*([0-9][0-9,]*(?:\.[0-9]{1,2})?)/gi;
  for (const file of files) {
    let match;
    while ((match = re.exec(file.text))) {
      const amount = parseMoney(match[2]);
      if (amount == null) continue;
      hits.push({
        value: { description: match[1].trim(), amount },
        citation: citation(file, quoteAround(file.text, match.index, match[0].length)),
      });
    }
  }
  if (!hits.length) {
    const money = extractMoney(files);
    if (money.length === 1) {
      hits.push({
        value: { description: "Recorded fee", amount: money[0].value },
        citation: money[0].citation,
      });
    }
  }
  return hits;
}

function extractSignatories(files) {
  const hits = [];
  const re = /([A-Z][a-z]+(?:\s+[A-Z][a-z]+)+),\s*([^,\n]{2,60})(?:,\s*([A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}))?/g;
  const companyTitle = /^(inc\.?|llc|ltd\.?|limited|corp\.?|corporation|gmbh|plc)$/i;
  for (const file of files) {
    let match;
    while ((match = re.exec(file.text))) {
      const title = match[2].trim();
      if (companyTitle.test(title) || /\b(Inc\.|LLC|Ltd\.)\b/.test(match[1])) continue;
      hits.push({
        value: {
          fullName: match[1].trim(),
          title,
          ...(match[3] ? { email: match[3] } : {}),
        },
        citation: citation(file, quoteAround(file.text, match.index, match[0].length)),
      });
    }
  }
  return hits;
}

function extractForQuestion(question, files) {
  const variable = question.variable;
  if (variable === "counterpartyName") return extractCounterparty(files);
  if (variable === "purpose") return extractPurpose(files);
  if (variable === "effectiveDate") return extractDates(files);
  if (variable === "governingLaw") return extractGoverningLaw(files, question.choices);
  if (variable === "confidentialityYears") return extractYears(files);
  if (variable === "includeAiBan") return extractBoolean(files, AI_BAN);
  if (variable === "paperOrigin") return extractPaperOrigin(files);
  if (variable === "paymentDays") return extractPaymentDays(files);
  if (variable === "contractValueUsd") return extractMoney(files);
  if (variable === "includesRegulatedData") return extractBoolean(files, REGULATED_YES, REGULATED_NO);
  if (variable === "lineItems") return extractLineItems(files);
  if (variable === "signatories") return extractSignatories(files);
  if (question.type === "email") {
    return collectMatches(files, /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i, (match) => match[0]);
  }
  if (question.type === "date") return extractDates(files);
  if (question.type === "number") return extractMoney(files);
  if (question.type === "single_select") {
    const hits = [];
    for (const choice of question.choices || []) {
      const re = new RegExp(`\\b${String(choice).replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i");
      hits.push(...collectMatches(files, re, () => choice));
    }
    return hits;
  }
  return labeled(files, [question.label, question.variable]);
}

function applyCitedAi(fields, files, aiFields) {
  if (!Array.isArray(aiFields) || !aiFields.length) return fields;
  return fields.map((field) => {
    if (field.status === "proposed") return field;
    const extra = aiFields.find((item) => item?.variable === field.variable);
    if (!extra || extra.value == null || extra.value === "") return field;
    const quote = extra.quote || extra.citation?.quote;
    const file = files.find((item) => item.id === extra.fileId || item.name === extra.fileName) || files[0];
    const cited = file ? locateQuote(file, quote) : null;
    if (!cited) return field;
    return {
      ...field,
      value: extra.value,
      status: "proposed",
      citations: [cited],
      method: "cited-ai",
    };
  });
}

export async function proposeBlueprintAutofill({
  blueprint,
  workflow,
  files,
  ocrPdf,
  aiFields = null,
} = {}) {
  const book = validateBlueprint(blueprint);
  check(workflow && workflow.id === book.workflowId, "This blueprint needs its matching workflow.");
  check(Array.isArray(files) && files.length > 0, "Drop at least one transcript, pricing file, or email thread.");
  check(files.length <= BLUEPRINT_LIMITS.files, "A blueprint run can read 8 files.");
  const sources = [];
  for (const file of files) sources.push(await readBlueprintSource(file, { ocrPdf }));

  const questions = (workflow.questions || []).filter((question) => question.variable !== "businessUnitId");
  let fields = questions.map((question) => fieldResult(question, extractForQuestion(question, sources)));
  fields = applyCitedAi(fields, sources, aiFields);

  const proposed = {};
  for (const field of fields) {
    if (field.status === "proposed") proposed[field.variable] = field.value;
  }

  return {
    blueprintId: book.id,
    blueprintName: book.name,
    workflowId: workflow.id,
    workflowName: workflow.name,
    files: sources.map(({ text, ...meta }) => meta),
    fields,
    proposed,
    unresolved: fields.filter((field) => field.status !== "proposed").map((field) => field.variable),
    confirmed: false,
    generated: false,
    method: fields.some((field) => field.method === "cited-ai") ? "deterministic+cited-ai" : "deterministic",
    steps: [
      { id: "drop", label: "Drop files", done: true },
      { id: "extract", label: "Propose fields", done: true },
      { id: "review", label: "Review", done: false },
      { id: "confirm", label: "Confirm", done: false },
      { id: "generate", label: "Generate", done: false },
    ],
  };
}

function coerceValue(question, value) {
  if (value == null || value === "") return undefined;
  if (question.type === "number") {
    const n = Number(value);
    check(Number.isFinite(n), `${question.label} needs a number.`);
    return n;
  }
  if (question.type === "boolean") {
    if (value === true || value === "true") return true;
    if (value === false || value === "false") return false;
    fail(`${question.label} needs Yes or No.`);
  }
  if (question.type === "repeating_item") {
    check(Array.isArray(value), `${question.label} needs a list.`);
    return value;
  }
  if (question.type === "single_select") {
    check(!question.choices?.length || question.choices.includes(value), `${question.label} needs one of the listed choices.`);
    return value;
  }
  return typeof value === "string" ? value.trim() : value;
}

export function confirmBlueprintAutofill({
  blueprint,
  workflow,
  proposal,
  answers = {},
  confirmed = false,
  createdBy = "Alex Morgan",
  businessUnit = null,
  globalPolicy = null,
} = {}) {
  check(confirmed === true, "Review the proposed fields and confirm before opening intake.");
  const book = validateBlueprint(blueprint);
  check(workflow && workflow.id === book.workflowId, "This blueprint needs its matching workflow.");
  check(proposal && proposal.blueprintId === book.id, "Propose fields from the dropped files before confirming.");
  check(proposal.generated !== true, "This blueprint run already opened an intake.");

  const variables = {};
  for (const question of workflow.questions || []) {
    if (question.variable === "businessUnitId") continue;
    const incoming = Object.hasOwn(answers, question.variable)
      ? answers[question.variable]
      : proposal.proposed?.[question.variable];
    const value = coerceValue(question, incoming);
    if (value !== undefined) variables[question.variable] = value;
  }

  const session = createWorkflowSession(workflow, variables, {
    createdBy,
    businessUnit,
    draft: true,
    globalPolicy,
  });
  return {
    session: {
      ...session,
      blueprintId: book.id,
      blueprintName: book.name,
    },
    confirmed: true,
    generated: false,
  };
}
