import { claimedAdvice } from "./brief.js";
import { readDocx, writeDocx } from "./docx.js";
import { APPROVER_ROLE_LABELS, LADDER_RUNGS, normalizeRule, playbookAuthorUsername, validatePlaybook } from "./playbook.js";
import { privilegeMeta } from "./privilege.js";

export const PAPER_TYPES = ["third_party", "our_paper"];
export const PAPER_LABELS = {
  third_party: "Third-Party Paper",
  our_paper: "Our Paper",
};
export const LIBRARY_SCOPES = [
  ["all", "All"],
  ["mine", "My Playbooks"],
  ["shared", "Shared"],
  ["private", "Private"],
  ["starters", "Starter Templates"],
];
export const KIND_LABELS = {
  msa: "MSA",
  nda: "NDA",
  dpa: "DPA",
  custom: "Custom",
};
export const SOURCE_KIND_LABELS = {
  word_playbook: "Word playbook",
  annotated_template: "Annotated template",
  gold_standard: "Gold-standard agreement",
  json: "JSON playbook",
  authored: "Owner-authored",
};

const ROLE_BY_LABEL = Object.fromEntries(
  Object.entries(APPROVER_ROLE_LABELS).map(([role, label]) => [label.toLowerCase(), role]),
);

const SKIP_HEADING =
  /^(signatures?|signature block|in witness whereof|table of contents|recitals?|witnesseth)$/i;
const RULE_START = /^(?:rule|clause|issue|topic)\s*[:.\-–—]\s*(.+)$/i;
const MARKDOWN_HEADING = /^#{1,3}\s+(.+)$/;
const NUMBERED_HEADING = /^(?:\d+(?:\.\d+)*[.)]?)\s+([A-Z][A-Za-z0-9 /&,'’-]{2,80})$/;

const FIELD_PATTERNS = [
  ["instruction", /^(?:instruction|check|what to check|review instruction)\s*[:\-–—]\s*(.*)$/i],
  ["preferred", /^(?:standard|preferred|our position|preferred position|standard position)\s*[:\-–—]\s*(.*)$/i],
  ["fallback", /^(?:fallback(?:\s*1)?|acceptable fallback|first fallback|fallback position)\s*[:\-–—]\s*(.*)$/i],
  ["fallback2", /^(?:fallback\s*2|second fallback)\s*[:\-–—]\s*(.*)$/i],
  ["walkAway", /^(?:walk[- ]?away|unacceptable|do not accept|unacceptable example)\s*[:\-–—]\s*(.*)$/i],
  ["approver", /^(?:approver(?:\s+or\s+role)?|approved by)\s*[:\-–—]\s*(.*)$/i],
  ["priority", /^(?:priority)\s*[:\-–—]\s*(high|medium|low)\s*$/i],
  ["escalation", /^(?:escalation|escalate|escalation note)\s*[:\-–—]\s*(.*)$/i],
];

const ANNOTATION =
  /\[(preferred|standard|fallback(?:\s*1)?|fallback\s*2|walk[- ]?away|unacceptable)\s*:\s*([^\]]+)\]/gi;

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function clip(value, max) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (text.length <= max) return text;
  const sliced = text.slice(0, max);
  const cut = Math.max(sliced.lastIndexOf(" "), sliced.lastIndexOf("."));
  return (cut > max * 0.6 ? sliced.slice(0, cut) : sliced).trim();
}

function clipPhrase(value, max) {
  const text = String(value || "").trim();
  if (text.length <= max) return text;
  const sliced = text.slice(0, max);
  const cut = Math.max(sliced.lastIndexOf(" "), sliced.lastIndexOf("."));
  return (cut > max * 0.6 ? sliced.slice(0, cut) : sliced).trim();
}

function decodeBase64(dataBase64) {
  if (typeof Buffer !== "undefined") {
    const buf = Buffer.from(dataBase64, "base64");
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  const binary = atob(dataBase64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes.buffer;
}

function normalizeHaystack(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function grounded(source, value) {
  const needle = normalizeHaystack(value);
  if (!needle) return true;
  return normalizeHaystack(source).includes(needle);
}

function detectKind(name, text) {
  const blob = `${name}\n${text}`.toLowerCase();
  if (/\b(non-?disclosure|nda)\b/.test(blob)) return "nda";
  if (/\b(data processing|dpa)\b/.test(blob)) return "dpa";
  if (/\b(master services|msa)\b/.test(blob)) return "msa";
  return "custom";
}

function titleFromText(text, fallback) {
  const first = String(text || "")
    .split(/\n/)
    .map((line) => line.trim())
    .find(Boolean);
  if (
    first &&
    first.length <= 100 &&
    !RULE_START.test(first) &&
    !fieldOf(first) &&
    !/^(contract type|paper)\s*:/i.test(first)
  )
    return first;
  return fallback;
}

function detectPaper(text, fallback = "third_party") {
  if (/\b(our paper|first[- ]party paper|our form|company paper)\b/i.test(text)) return "our_paper";
  if (/\b(third[- ]party paper|counterparty paper|vendor paper)\b/i.test(text)) return "third_party";
  return PAPER_TYPES.includes(fallback) ? fallback : "third_party";
}

function headingName(text) {
  return clip(String(text || "").replace(/^\d+(?:\.\d+)*[.)]?\s*/, ""), 120);
}

function roleFromLabel(value) {
  const raw = String(value || "").trim();
  if (!raw) return { approverRole: "reviewer" };
  const known = ROLE_BY_LABEL[raw.toLowerCase()];
  if (known) return { approverRole: known };
  if (APPROVER_ROLE_LABELS[raw]) return { approverRole: raw };
  return { approverRole: "reviewer", approverName: clip(raw, 80) };
}

function sourceText({ text, clauses, comments, json }) {
  if (typeof text === "string" && text.trim()) return text;
  const parts = [];
  for (const clause of clauses || []) parts.push(clause.text || "");
  for (const comment of comments || []) parts.push(comment.text || "");
  if (json) parts.push(JSON.stringify(json));
  return parts.join("\n");
}

function fieldOf(line) {
  for (const [key, pattern] of FIELD_PATTERNS) {
    const match = line.match(pattern);
    if (match) return { key, value: match[1].trim() };
  }
  return null;
}

function emptyDraftRule(name) {
  return {
    name: headingName(name) || "Imported rule",
    instruction: "",
    preferred: "",
    fallback: "",
    fallback2: "",
    walkAway: [],
    approver: "",
    priority: "Medium",
    escalation: "",
  };
}

function finishRule(raw, index, source) {
  const name = clip(raw.name, 120);
  if (!name) return null;
  const preferred = grounded(source, raw.preferred) ? clipPhrase(raw.preferred, 2000) : "";
  const fallback = grounded(source, raw.fallback) ? clipPhrase(raw.fallback, 2000) : "";
  const fallback2 = grounded(source, raw.fallback2) ? clipPhrase(raw.fallback2, 2000) : "";
  const unacceptable = (raw.walkAway || [])
    .map((item) => clipPhrase(item, 500))
    .filter((item) => item && grounded(source, item))
    .slice(0, 8);
  let instruction = clipPhrase(raw.instruction, 2000);
  if (!instruction || !grounded(source, instruction)) {
    instruction = `Compare this clause with the imported wording for ${name}.`;
    if (!grounded(source, instruction) && claimedAdvice(source, instruction)) {
      instruction = `Check the ${name} clause against the imported wording.`;
    }
  }
  const escalation = grounded(source, raw.escalation)
    ? clip(raw.escalation, 1000)
    : fallback2
      ? clip(`Second fallback: ${fallback2}`, 1000)
      : "";
  const approver = roleFromLabel(raw.approver);
  const rule = normalizeRule(
    {
      id: `pb:import-${index + 1}`,
      name,
      instruction,
      preferred,
      fallback,
      unacceptable,
      priority: ["High", "Medium", "Low"].includes(raw.priority) ? raw.priority : "Medium",
      escalation,
      ladder: {
        standard: {
          label: "Standard",
          guidance: preferred || `Imported position for ${name}.`,
          modelWording: preferred,
          ...approver,
        },
        fallback_1: {
          label: "Fallback 1",
          guidance: fallback || `Imported first fallback for ${name}.`,
          modelWording: fallback,
          approverRole: "legal_manager",
        },
        fallback_2: {
          label: "Fallback 2",
          guidance: fallback2 || `Imported second fallback for ${name}.`,
          modelWording: fallback2,
          approverRole: "general_counsel",
        },
        walk_away: {
          label: "Walk-away",
          guidance: unacceptable.length
            ? `Unacceptable terms: ${unacceptable.join("; ")}`
            : `Do not accept terms that leave the imported ${name} wording.`,
          modelWording: "",
          approverRole: "general_counsel",
        },
      },
    },
    index,
  );
  const blob = [rule.name, rule.instruction, rule.preferred, rule.fallback, rule.escalation, ...rule.unacceptable].join(
    "\n",
  );
  if (claimedAdvice(source, blob)) {
    rule.instruction = `Check the ${rule.name} clause against the imported wording.`;
    if (claimedAdvice(source, [rule.name, rule.instruction, rule.preferred, rule.fallback, ...rule.unacceptable].join("\n")))
      return null;
  }
  return rule;
}

function parseLabeledPlaybook(text) {
  const lines = String(text || "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const rules = [];
  let current = null;
  let field = null;
  const startRule = (name) => {
    if (current) rules.push(current);
    current = emptyDraftRule(name);
    field = null;
  };
  for (const line of lines) {
    const named = line.match(RULE_START) || line.match(MARKDOWN_HEADING);
    if (named) {
      startRule(named[1]);
      continue;
    }
    const numbered = line.match(NUMBERED_HEADING);
    if (numbered && (!current || current.preferred || current.instruction || current.fallback)) {
      startRule(numbered[1]);
      continue;
    }
    const parsed = fieldOf(line);
    if (parsed) {
      if (!current) startRule("Imported rule");
      field = parsed.key;
      if (parsed.key === "walkAway") {
        if (parsed.value) current.walkAway.push(parsed.value);
      } else if (parsed.key === "priority") {
        current.priority = parsed.value[0].toUpperCase() + parsed.value.slice(1).toLowerCase();
      } else {
        current[parsed.key] = parsed.value;
      }
      continue;
    }
    if (current && field) {
      if (field === "walkAway") current.walkAway.push(line);
      else current[field] = `${current[field] ? `${current[field]} ` : ""}${line}`.trim();
    }
  }
  if (current) rules.push(current);
  return rules.filter((rule) => rule.preferred || rule.fallback || rule.walkAway.length || rule.instruction);
}

function annotationsFrom(text) {
  const found = { preferred: "", fallback: "", fallback2: "", walkAway: [] };
  for (const match of String(text || "").matchAll(ANNOTATION)) {
    const key = match[1].toLowerCase().replace(/\s+/g, " ");
    const value = match[2].trim();
    if (!value) continue;
    if (key === "preferred" || key === "standard") found.preferred = found.preferred || value;
    else if (key === "fallback" || key === "fallback 1") found.fallback = found.fallback || value;
    else if (key === "fallback 2") found.fallback2 = found.fallback2 || value;
    else found.walkAway.push(value);
  }
  const labeled = parseLabeledPlaybook(text);
  if (labeled[0]) {
    found.preferred = found.preferred || labeled[0].preferred;
    found.fallback = found.fallback || labeled[0].fallback;
    found.fallback2 = found.fallback2 || labeled[0].fallback2;
    found.walkAway.push(...labeled[0].walkAway);
    found.instruction = labeled[0].instruction;
    found.approver = labeled[0].approver;
    found.priority = labeled[0].priority;
  }
  return found;
}

function parseAnnotated({ clauses = [], comments = [], text }) {
  const rules = [];
  const byClause = new Map();
  for (const comment of comments) {
    if (!comment?.clauseId || !comment.text) continue;
    const list = byClause.get(comment.clauseId) || [];
    list.push(comment.text);
    byClause.set(comment.clauseId, list);
  }
  const blocks = clauses.length
    ? clauses
    : String(text || "")
        .split(/\n{2,}/)
        .map((block, index) => ({ id: `p${index + 1}`, kind: "p", text: block }));
  let heading = "";
  for (const clause of blocks) {
    if (clause.kind === "heading" || clause.kind === "title") {
      heading = headingName(clause.text);
      continue;
    }
    const notes = [clause.text, ...(byClause.get(clause.id) || [])].join("\n");
    const marks = annotationsFrom(notes);
    if (!marks.preferred && !marks.fallback && !marks.walkAway.length) continue;
    rules.push({
      ...emptyDraftRule(heading || headingName(clause.text).slice(0, 80) || `Clause ${rules.length + 1}`),
      ...marks,
      preferred: marks.preferred || clipPhrase(clause.text.replace(ANNOTATION, "").trim(), 2000),
    });
  }
  return rules;
}

function parseGoldStandard({ clauses = [], text }) {
  const blocks = clauses.length
    ? clauses
    : String(text || "")
        .split(/\n+/)
        .map((line, index) => ({
          id: `p${index + 1}`,
          kind: NUMBERED_HEADING.test(line) || MARKDOWN_HEADING.test(line) ? "heading" : "p",
          text: line.replace(MARKDOWN_HEADING, "$1"),
        }));
  const rules = [];
  let current = null;
  const push = () => {
    if (!current?.body.length) return;
    const preferred = clipPhrase(current.body.join(" "), 2000);
    if (!preferred) return;
    rules.push({
      ...emptyDraftRule(current.name),
      preferred,
      instruction: "",
    });
  };
  for (const clause of blocks) {
    const title = clause.kind === "title";
    const heading = clause.kind === "heading" || NUMBERED_HEADING.test(clause.text);
    if (title) continue;
    if (heading) {
      push();
      const name = headingName(clause.text.replace(MARKDOWN_HEADING, "$1"));
      current = SKIP_HEADING.test(name) ? null : { name, body: [] };
      continue;
    }
    if (!current) continue;
    if (clause.text?.trim()) current.body.push(clause.text.trim());
  }
  push();
  if (rules.length) return rules.slice(0, 40);
  const paragraphs = blocks.filter((clause) => clause.kind !== "title" && clause.text?.trim());
  return paragraphs.slice(0, 40).map((clause, index) => ({
    ...emptyDraftRule(headingName(clause.text).slice(0, 80) || `Clause ${index + 1}`),
    preferred: clipPhrase(clause.text, 2000),
  }));
}

function parseJsonPlaybook(raw, name) {
  const book = raw?.playbook && typeof raw.playbook === "object" ? raw.playbook : raw;
  if (!book || typeof book !== "object" || !Array.isArray(book.rules)) fail("JSON playbook needs a rules list.");
  return validatePlaybook({
    ...book,
    name: book.name || name || "Imported playbook",
    sourceKind: "json",
  });
}

function looksLikeJson(text) {
  const trimmed = String(text || "").trim();
  return trimmed.startsWith("{") && trimmed.endsWith("}");
}

export function libraryScopeOf(book, viewerName, viewerUsername) {
  if (book?.starter) return "starters";
  const authorUsername = playbookAuthorUsername(book);
  if (viewerUsername && authorUsername) return authorUsername === viewerUsername ? "mine" : "shared";
  // Demo labels are not protected identities. Match display names only when no
  // username was recorded.
  if (viewerUsername) return "shared";
  const author = String(book?.author || "").trim();
  const viewer = String(viewerName || "").trim();
  if (viewer && author && author.toLowerCase() === viewer.toLowerCase()) return "mine";
  return "shared";
}

export function playbookVisibleInScope(book, scope, viewerName, viewerUsername) {
  if (!scope || scope === "all") return true;
  const visibility = book?.playbook?.visibility || book?.visibility || "shared";
  if (scope === "private") return !book?.starter && visibility === "private";
  const bucket = libraryScopeOf(book, viewerName, viewerUsername);
  if (scope === "starters") return bucket === "starters";
  if (scope === "mine") return bucket === "mine";
  if (scope === "shared") return !book?.starter && visibility !== "private";
  return true;
}

export function decorateLibraryBook(book, viewerName, viewerUsername) {
  const playbook = book.playbook || {};
  const paper = PAPER_TYPES.includes(playbook.paper) ? playbook.paper : "third_party";
  const visibility = playbook.visibility === "private" ? "private" : "shared";
  return {
    ...book,
    paper,
    paperLabel: PAPER_LABELS[paper],
    kind: playbook.kind || book.kind || "custom",
    kindLabel: KIND_LABELS[playbook.kind || book.kind] || "Custom",
    owner: book.starter ? "Quill" : book.author || "Workspace",
    approvedAt: book.starter ? null : book.createdAt || null,
    visibility,
    authorUsername: playbookAuthorUsername(book),
    sourceKind: playbook.sourceKind || (book.starter ? "authored" : "authored"),
    library: libraryScopeOf(book, viewerName, viewerUsername),
  };
}

export function exportPlaybookJson(playbook, meta = {}) {
  const book = validatePlaybook(playbook);
  return {
    format: "quill-playbook",
    version: 1,
    name: book.name,
    kind: book.kind,
    paper: book.paper,
    visibility: book.visibility,
    sourceKind: book.sourceKind || meta.sourceKind || "authored",
    playbookVersion: book.version,
    owner: meta.owner || "",
    approvedAt: meta.approvedAt || null,
    ...(meta.privilegeHeader === false ? {} : { privilege: privilegeMeta() }),
    rules: book.rules,
  };
}

export function playbookExportDoc(playbook) {
  const book = validatePlaybook(playbook);
  const clauses = [
    { id: "title", kind: "title", text: book.name },
    { id: "kind", kind: "p", text: `Contract type: ${KIND_LABELS[book.kind] || "Custom"}` },
    { id: "paper", kind: "p", text: `Paper: ${PAPER_LABELS[book.paper] || PAPER_LABELS.third_party}` },
    {
      id: "note",
      kind: "p",
      text: "Quill playbook export. Import this file to restore the ladder rules for owner review.",
    },
  ];
  book.rules.forEach((rule, index) => {
    const n = index + 1;
    clauses.push({ id: `h${n}`, kind: "heading", text: `Rule: ${rule.name}` });
    clauses.push({ id: `i${n}`, kind: "p", text: `Instruction: ${rule.instruction}` });
    clauses.push({
      id: `s${n}`,
      kind: "p",
      text: `Standard: ${rule.ladder?.standard?.modelWording || rule.preferred || ""}`,
    });
    clauses.push({
      id: `f1${n}`,
      kind: "p",
      text: `Fallback 1: ${rule.ladder?.fallback_1?.modelWording || rule.fallback || ""}`,
    });
    clauses.push({
      id: `f2${n}`,
      kind: "p",
      text: `Fallback 2: ${rule.ladder?.fallback_2?.modelWording || ""}`,
    });
    const walk = (rule.unacceptable || []).join("; ") || rule.ladder?.walk_away?.guidance || "";
    clauses.push({ id: `w${n}`, kind: "p", text: `Walk-away: ${walk}` });
    clauses.push({
      id: `a${n}`,
      kind: "p",
      text: `Approver: ${rule.ladder?.standard?.approverName || APPROVER_ROLE_LABELS[rule.ladder?.standard?.approverRole] || "Reviewer"}`,
    });
    clauses.push({ id: `p${n}`, kind: "p", text: `Priority: ${rule.priority}` });
  });
  return { title: book.name, clauses, changes: [], comments: [] };
}

export async function exportPlaybookDocx(playbook, { privilegeHeader = true } = {}) {
  return writeDocx(playbookExportDoc(playbook), "clean", {
    recipient: privilegeHeader ? "internal" : "counterparty",
  });
}

export async function readPlaybookUpload({ name, text, dataBase64, json, clauses, comments } = {}) {
  if (json && typeof json === "object") {
    return { name, json, text: JSON.stringify(json), clauses: [], comments: [] };
  }
  if (typeof dataBase64 === "string" && dataBase64) {
    const parsed = await readDocx(decodeBase64(dataBase64), name || "playbook.docx");
    return {
      name: name || parsed.title,
      text: parsed.clauses.map((clause) => clause.text).join("\n"),
      clauses: parsed.clauses,
      comments: parsed.comments || [],
    };
  }
  const parsedClauses = Array.isArray(clauses) ? clauses : [];
  const parsedComments = Array.isArray(comments) ? comments : [];
  const source = typeof text === "string" && text.trim()
    ? text
    : parsedClauses.map((clause) => clause.text || "").join("\n");
  if (source.trim()) {
    if (looksLikeJson(source) && !parsedClauses.length) {
      try {
        return { name, json: JSON.parse(source), text: source, clauses: [], comments: [] };
      } catch {
        /* labeled or gold-standard text */
      }
    }
    return { name, text: source, clauses: parsedClauses, comments: parsedComments };
  }
  fail("Choose a Word playbook, annotated template, gold-standard agreement, TXT, or JSON file.");
}

export function importPlaybook(source = {}) {
  const name = clip(source.name || source.filename || "Imported playbook", 100) || "Imported playbook";
  const text = sourceText(source);
  if (!text.trim() && !source.json) fail("Choose a TXT, DOCX, or JSON file with text.");
  if (text.length > 50000) fail("Playbook source must be 50,000 characters or less.");

  let sourceKind = "gold_standard";
  let rules = [];
  let imported = null;

  if (source.json) {
    imported = parseJsonPlaybook(source.json, name);
    sourceKind = "json";
    rules = imported.rules;
  } else if (looksLikeJson(text)) {
    try {
      imported = parseJsonPlaybook(JSON.parse(text), name);
      sourceKind = "json";
      rules = imported.rules;
    } catch (error) {
      if (error.status) throw error;
    }
  }

  if (!rules.length) {
    const labeled = parseLabeledPlaybook(text);
    if (labeled.length) {
      sourceKind = "word_playbook";
      rules = labeled.map((rule, index) => finishRule(rule, index, text)).filter(Boolean);
    }
  }
  if (!rules.length) {
    const annotated = parseAnnotated(source);
    if (annotated.length) {
      sourceKind = "annotated_template";
      rules = annotated.map((rule, index) => finishRule(rule, index, text)).filter(Boolean);
    }
  }
  if (!rules.length) {
    const gold = parseGoldStandard(source);
    sourceKind = "gold_standard";
    rules = gold.map((rule, index) => finishRule(rule, index, text)).filter(Boolean);
  }
  if (!rules.length) fail("No playbook rules could be extracted from this file.");

  const playbook = validatePlaybook({
    name: imported?.name || titleFromText(text, name.replace(/\.(txt|docx|json)$/i, "")),
    kind: imported?.kind || detectKind(name, text),
    paper: imported?.paper || detectPaper(text, source.paper),
    visibility: source.visibility === "private" ? "private" : imported?.visibility || "shared",
    sourceKind,
    rules,
  });

  return {
    draft: true,
    ai: false,
    deterministic: true,
    name: playbook.name,
    kind: playbook.kind,
    paper: playbook.paper,
    visibility: playbook.visibility,
    sourceKind,
    sourceLabel: SOURCE_KIND_LABELS[sourceKind],
    rules: playbook.rules,
    review: {
      extracted: playbook.rules.length,
      grounded: playbook.rules.every(
        (rule) =>
          grounded(text, rule.preferred) &&
          grounded(text, rule.fallback) &&
          rule.unacceptable.every((item) => grounded(text, item)),
      ),
      note: "Imported rules stay inert until an owner reviews and saves a playbook version.",
    },
  };
}

export { LADDER_RUNGS };
