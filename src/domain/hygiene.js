import { reviewScopeMode, scopedClauseIds } from "./rounds.js";

// Deterministic pre-signature hygiene validator and explicit Scope Disclosure:
// 1) Unfilled template placeholders ([Agreement Term], [30/45], TBD, ____)
// 2) Party / legal entity name drift across recitals, body, and signature blocks
// 3) Referenced-but-missing exhibits, schedules, appendices, and addenda
// 4) Transparent Scope Disclosure summarizing exactly what was inspected

const ENTITY_SUFFIX =
  "(?:Inc\\.?|Incorporated|LLC|L\\.L\\.C\\.|Ltd\\.?|Limited|Corp\\.?|Corporation|LP|L\\.P\\.|LLP|GmbH|PLC)";

function activeChangeFor(doc, clauseId) {
  return (doc.changes || []).find(
    (c) => c.clauseId === clauseId && (c.status === "tracked" || c.status === "proposed"),
  );
}

function workingRows(doc) {
  return (doc.clauses || []).map((clause, index) => {
    const change = activeChangeFor(doc, clause.id);
    return {
      ...clause,
      paragraph: index + 1,
      workingText: change ? change.after : clause.text,
      hasActiveChange: Boolean(change),
    };
  });
}

function normalizeEntityStem(name) {
  return name
    .replace(new RegExp(`[,\\s]+${ENTITY_SUFFIX}$`, "i"), "")
    .replace(/[^a-z0-9]+/gi, " ")
    .trim()
    .toLowerCase();
}

function extractCanonicalParties(rows) {
  const parties = [];
  const intro = rows.slice(0, 6);
  const entityRe = new RegExp(
    `\\b([A-Z][A-Za-z0-9&'\\-]+(?:\\s+[A-Z][A-Za-z0-9&'\\-]+){0,5},?\\s+${ENTITY_SUFFIX})(?=\\s|\\(|,|\\.|;|$)`,
    "g",
  );
  const seen = new Set();
  for (const row of intro) {
    if (!row.workingText || row.kind === "title") continue;
    for (const match of row.workingText.matchAll(entityRe)) {
      const fullName = match[1].trim().replace(/,+$/, "");
      const stem = normalizeEntityStem(fullName);
      if (!stem || stem.length < 3 || seen.has(stem)) continue;
      seen.add(stem);
      parties.push({ fullName, stem, clauseId: row.id, paragraph: row.paragraph });
    }
  }
  return parties;
}

export function checkHygiene(doc, { attachments = [] } = {}) {
  const rows = workingRows(doc);
  const issues = [];

  // 1) Unfilled template placeholders
  const placeholderPatterns = [
    { re: /\[[^\]\n]{1,80}\]/g, label: "Bracketed placeholder" },
    { re: /\{\{[^}\n]{1,80}\}\}/g, label: "Unrendered template tag" },
    { re: /\b(?:TBD|TBC|XXX|INSERT\s+HERE)\b/g, label: "Unfilled marker" },
    { re: /_{4,}/g, label: "Blank fill-in line" },
  ];

  for (const row of rows) {
    const text = row.workingText || "";
    if (!text) continue;
    // Allow signature underline lines inside explicit Signatures sections only when blank underscores appear alone
    const isSignatureBlock =
      /signature/i.test(rows[row.paragraph - 2]?.workingText || "") ||
      /^\s*(?:by|name|title|date)\s*:/i.test(text);
    for (const { re, label } of placeholderPatterns) {
      re.lastIndex = 0;
      for (const match of text.matchAll(re)) {
        const quote = match[0];
        if (label === "Blank fill-in line" && isSignatureBlock) continue;
        // Skip common footnote / citation numbers like [1]
        if (/^\[\d{1,2}\]$/.test(quote)) continue;
        issues.push({
          id: `hyg:placeholder:${row.id}:${match.index}`,
          kind: "unfilled_placeholder",
          severity: "critical",
          clauseId: row.id,
          paragraph: row.paragraph,
          title: `${label}: ${quote}`,
          reason: `Unfilled placeholder “${quote}” remains in ¶ ${row.paragraph}. Complete or remove it before execution.`,
          quote,
          start: match.index,
          end: match.index + quote.length,
        });
      }
    }
  }

  // 2) Legal-entity name drift across the contract (e.g., "Northstar Labs, Inc." vs "Northstar Labs LLC")
  const canonicalParties = extractCanonicalParties(rows);
  if (canonicalParties.length > 0) {
    const entityRe = new RegExp(
      `\\b([A-Z][A-Za-z0-9&'\\-]+(?:\\s+[A-Z][A-Za-z0-9&'\\-]+){0,5},?\\s+${ENTITY_SUFFIX})(?=\\s|\\(|,|\\.|;|$)`,
      "g",
    );
    for (const row of rows) {
      if (!row.workingText || row.kind === "title") continue;
      entityRe.lastIndex = 0;
      for (const match of row.workingText.matchAll(entityRe)) {
        const found = match[1].trim().replace(/,+$/, "");
        const stem = normalizeEntityStem(found);
        const expected = canonicalParties.find((p) => p.stem === stem);
        if (!expected) continue;
        const normFound = found.replace(/[.,]/g, "").replace(/\s+/g, " ").toLowerCase();
        const normExpected = expected.fullName.replace(/[.,]/g, "").replace(/\s+/g, " ").toLowerCase();
        if (normFound === normExpected) continue;
        issues.push({
          id: `hyg:entity:${row.id}:${match.index}`,
          kind: "entity_mismatch",
          severity: "high",
          clauseId: row.id,
          paragraph: row.paragraph,
          title: `Entity name mismatch: “${found}”`,
          reason: `Preamble (¶ ${expected.paragraph}) identifies the party as “${expected.fullName}”, but ¶ ${row.paragraph} says “${found}”.`,
          quote: found,
          expected: expected.fullName,
          start: match.index,
          end: match.index + match[0].length,
        });
      }
    }
  }

  // 3) Referenced-but-missing exhibits, schedules, appendices, and addenda
  const scheduleRe =
    /\b((?:Exhibit|Schedule|Appendix|Annex)\s+[A-Z0-9]+(?:\.[0-9]+)?|Data Processing Addendum)\b/g;
  const presentHeadings = new Set();
  for (const row of rows) {
    const t = (row.workingText || "").trim();
    if (row.kind === "heading" || row.kind === "title" || /^(?:Exhibit|Schedule|Appendix|Annex)\s+[A-Z0-9]+/i.test(t)) {
      for (const m of t.matchAll(scheduleRe)) presentHeadings.add(m[1].toLowerCase());
    }
  }
  const attachmentNames = (attachments || []).map((a) => String(a?.name || "").toLowerCase());
  const referenced = new Map();
  for (const row of rows) {
    if (!row.workingText || row.kind === "heading" || row.kind === "title") continue;
    scheduleRe.lastIndex = 0;
    for (const match of row.workingText.matchAll(scheduleRe)) {
      const label = match[1].trim();
      const key = label.toLowerCase();
      if (!referenced.has(key)) {
        referenced.set(key, {
          label,
          clauseId: row.id,
          paragraph: row.paragraph,
          start: match.index,
          end: match.index + match[0].length,
        });
      }
    }
  }

  const missingSchedules = [];
  for (const [key, ref] of referenced.entries()) {
    const attached = attachmentNames.some((n) => n.includes(key) || (key.includes("data processing") && /\bdpa\b/i.test(n)));
    if (presentHeadings.has(key) || attached) continue;
    missingSchedules.push(ref.label);
    issues.push({
      id: `hyg:schedule:${key.replace(/[^a-z0-9]+/g, "-")}`,
      kind: "missing_schedule",
      severity: "medium",
      clauseId: ref.clauseId,
      paragraph: ref.paragraph,
      title: `Referenced attachment not included: ${ref.label}`,
      reason: `${ref.label} is referenced in ¶ ${ref.paragraph}, but no matching section or project attachment was found in this packet.`,
      quote: ref.label,
      start: ref.start,
      end: ref.end,
    });
  }

  const rank = { critical: 0, high: 1, medium: 2 };
  issues.sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || a.paragraph - b.paragraph);

  return {
    revision: doc.revision || 1,
    passed: issues.filter((i) => i.severity === "critical" || i.severity === "high").length === 0,
    canonicalParties,
    referencedSchedules: [...referenced.values()].map((r) => r.label),
    missingSchedules,
    summary: {
      total: issues.length,
      critical: issues.filter((i) => i.severity === "critical").length,
      high: issues.filter((i) => i.severity === "high").length,
      medium: issues.filter((i) => i.severity === "medium").length,
    },
    issues,
  };
}

const EXHIBIT_HEADING =
  /^(?:Exhibit|Schedule|Appendix|Annex)\s+[A-Z0-9]+(?:\.[0-9]+)?\b|^Data Processing Addendum\b/i;

function headingForClause(clauses, index) {
  for (let i = index; i >= 0; i--) {
    if (clauses[i]?.kind === "heading" || clauses[i]?.kind === "title") return clauses[i].text;
  }
  return clauses[index]?.text || "";
}

function inspectedClause(doc, clause, index, scoped) {
  if (clause.nativeOnly) return false;
  if (doc.settings?.scope) return clause.id === doc.settings.scope;
  if (scoped) return scoped.has(clause.id);
  return true;
}

function evidenceSpan(doc, row, source) {
  const clause = (doc.clauses || []).find((item) => item.id === row.clauseId);
  const evidence = row.evidence || row;
  const start = Number(evidence.start);
  const end = Number(evidence.end);
  const quote = evidence.quote || row.quote;
  if (!clause || !Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start) return null;
  if (end > clause.text.length) return null;
  const actual = clause.text.slice(start, end);
  if (quote && actual !== quote) return null;
  return {
    clauseId: clause.id,
    paragraph: (doc.clauses || []).findIndex((item) => item.id === clause.id) + 1,
    start,
    end,
    quote: actual,
    source,
    title: row.title || row.ruleId || source,
  };
}

export function buildScopeDisclosure(
  doc,
  { aiEnabled = false, promptVersion = null, attachments = [] } = {},
) {
  const clauses = doc.clauses || [];
  const hygiene = checkHygiene(doc, { attachments });
  const mode = doc.settings?.scope ? "selection" : reviewScopeMode(doc.settings || {});
  const nativeOnlyClauses = clauses.filter((c) => c.nativeOnly).length;
  const scoped = scopedClauseIds(doc, doc.settings || {});
  const clausesRead = [];
  const exhibitsRead = [];
  clauses.forEach((clause, index) => {
    if (!inspectedClause(doc, clause, index, scoped)) return;
    const label = headingForClause(clauses, index);
    clausesRead.push({
      id: clause.id,
      kind: clause.kind,
      paragraph: index + 1,
      label: clause.kind === "p" ? label : clause.text,
    });
    if ((clause.kind === "heading" || clause.kind === "title" || EXHIBIT_HEADING.test(clause.text.trim()))
      && EXHIBIT_HEADING.test(clause.text.trim())) {
      exhibitsRead.push(clause.text.trim());
    }
  });
  const inspectedClauses = clausesRead.length;

  const seen = new Set();
  const evidenceSpans = [];
  const pushSpan = (row, source) => {
    const span = evidenceSpan(doc, row, source);
    if (!span) return;
    const key = `${span.clauseId}:${span.start}:${span.end}:${span.quote}`;
    if (seen.has(key)) return;
    seen.add(key);
    evidenceSpans.push(span);
  };
  for (const rule of doc.rules || []) {
    if (rule.clauseId && rule.evidence) pushSpan(rule, rule.source === "ai" ? "ai" : "playbook");
  }
  for (const change of doc.changes || []) {
    if (change.clauseId && change.evidence) pushSpan(change, change.source === "ai" ? "ai" : "playbook");
  }
  for (const issue of hygiene.issues || []) pushSpan(issue, "hygiene");

  return {
    revision: doc.revision || 1,
    reviewScopeMode: mode,
    clausesTotal: clauses.length,
    clausesInspected: Math.max(0, inspectedClauses),
    nativeOnlyClauses,
    clausesRead,
    exhibitsRead,
    referencedSchedules: hygiene.referencedSchedules,
    missingSchedules: hygiene.missingSchedules,
    evidenceSpans,
    attachedContextFiles: [
      ...(doc.settings?.contextName ? [doc.settings.contextName] : []),
      ...(attachments || []).map((a) => a.name).filter(Boolean),
    ],
    aiEnabled: Boolean(aiEnabled),
    promptVersion: aiEnabled ? promptVersion : null,
  };
}
