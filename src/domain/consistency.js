// Deterministic post-redline and document consistency checks:
// 1) Defined-term extraction and terminology drift detection
// 2) Internal section cross-reference verification
// 3) Undefined capitalized term detection for inserted/repeated legal terms

const SYNONYM_GROUPS = [
  {
    family: "data",
    variants: ["Client Data", "Customer Data", "Company Data", "Buyer Data", "Subscriber Data"],
  },
  {
    family: "client_party",
    variants: ["Client", "Customer", "Buyer", "Subscriber"],
  },
  {
    family: "provider_party",
    variants: ["Provider", "Vendor", "Supplier", "Contractor", "Consultant"],
  },
  {
    family: "deliverables",
    variants: ["Deliverables", "Work Product"],
  },
  {
    family: "confidential_info",
    variants: ["Confidential Information", "Proprietary Information"],
  },
  {
    family: "order_doc",
    variants: ["Statement of Work", "Order Form", "Work Order"],
  },
];

// High-signal multi-word legal terms worth flagging if capitalized & undefined.
const LEGAL_DEFINED_CANDIDATES = new Set([
  "Personal Data",
  "Personal Information",
  "Health Data",
  "Protected Health Information",
  "Security Incident",
  "Data Breach",
  "Authorized Users",
  "Sub-Processor",
  "Sub-Processors",
  "Subprocessor",
  "Subprocessors",
  "Client Data",
  "Customer Data",
  "Confidential Information",
  "Intellectual Property",
  "Background IP",
  "Audit Logs",
  "Service Credits",
  "Service Level",
  "Service Levels",
  "Change Order",
  "Foreground IP",
  "Service Levels",
  "Force Majeure",
  "Data Processing Addendum",
  "Order Form",
  "Statement of Work",
]);

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function definedTermReplacements(doc) {
  const { byKey } = extractDefinitions(doc);
  const replacements = [];
  for (const group of SYNONYM_GROUPS) {
    const defined = group.variants.filter((variant) => byKey.has(variant.toLowerCase()));
    if (defined.length !== 1) continue;
    const canonical = byKey.get(defined[0].toLowerCase()).term;
    for (const variant of group.variants) {
      if (variant.toLowerCase() === canonical.toLowerCase()) continue;
      replacements.push({ from: variant, to: canonical, family: group.family });
    }
  }
  return replacements.sort((a, b) => b.from.length - a.from.length || a.from.localeCompare(b.from));
}

// Rewrite house or generic synonyms to the contract's defined terms.
// Longer phrases run first so "Client Data" is not split by a later "Client" rule.
export function adoptDefinedTerms(doc, text) {
  if (typeof text !== "string" || !text) return text;
  let next = text;
  for (const { from, to } of definedTermReplacements(doc)) {
    const pattern = new RegExp(`\\b${escapeRegex(from)}(?:['’]s)?\\b`, "g");
    next = next.replace(pattern, (match) => {
      if (!from.includes(" ") && match[0] !== match[0].toUpperCase()) return match;
      return to + match.slice(from.length);
    });
  }
  return next;
}

export function translateFindingTerms(doc, finding) {
  if (!finding) return finding;
  const after = typeof finding.after === "string" ? adoptDefinedTerms(doc, finding.after) : finding.after;
  const fallback =
    typeof finding.fallback === "string" ? adoptDefinedTerms(doc, finding.fallback) : finding.fallback;
  const preferred =
    typeof finding.preferred === "string" ? adoptDefinedTerms(doc, finding.preferred) : finding.preferred;
  const next = { ...finding, after, fallback, preferred };
  if (
    next.outcome === "Flagged" &&
    typeof next.after === "string" &&
    typeof next.before === "string" &&
    next.after === next.before
  ) {
    next.outcome = "Passed";
  }
  return next;
}

function activeChangeFor(doc, clauseId) {
  return (doc.changes || []).find(
    (c) => c.clauseId === clauseId && (c.status === "tracked" || c.status === "proposed"),
  );
}

function effectiveClauses(doc) {
  return (doc.clauses || []).map((clause, index) => {
    const change = activeChangeFor(doc, clause.id);
    return {
      ...clause,
      paragraph: index + 1,
      workingText: change ? change.after : clause.text,
      hasActiveChange: Boolean(change),
      activeChange: change || null,
    };
  });
}

export function extractDefinitions(doc) {
  const rows = effectiveClauses(doc);
  const terms = [];
  const byKey = new Map();
  const patterns = [
    /\(\s*(?:(?:the|each,?\s+an?|collectively,?\s*(?:the)?)\s+)?[“"]([^”"]{2,80})[”"]\s*\)/gi,
    /[“"]([^”"]{2,80})[”"]\s+(?:means|shall mean|refers to|has the meaning)/gi,
  ];
  for (const row of rows) {
    if (!row.workingText) continue;
    for (const pattern of patterns) {
      pattern.lastIndex = 0;
      for (const match of row.workingText.matchAll(pattern)) {
        const term = (match[1] || "").trim().replace(/[.,;:]+$/, "");
        const key = term.toLowerCase();
        if (!term || term.length < 2 || byKey.has(key)) continue;
        const entry = {
          term,
          key,
          clauseId: row.id,
          paragraph: row.paragraph,
          start: match.index,
          end: match.index + match[0].length,
          quote: match[0],
        };
        byKey.set(key, entry);
        terms.push(entry);
      }
    }
  }
  return { terms, byKey };
}

export function extractSectionIndex(doc) {
  const rows = effectiveClauses(doc);
  const sections = new Map();
  const headingPattern = /^(?:(?:Section|Article|Clause|§)\s*)?(\d+(?:\.\d+)*)(?:[.)]|\s+-|\s+—)?\s+(.+)$/i;
  for (const row of rows) {
    const text = (row.workingText || "").trim();
    if (!text) continue;
    const m = text.match(headingPattern);
    if (m) {
      const num = m[1];
      if (!sections.has(num)) {
        sections.set(num, {
          number: num,
          clauseId: row.id,
          paragraph: row.paragraph,
          heading: m[2].trim().slice(0, 80),
          kind: row.kind,
        });
      }
    }
  }
  return sections;
}

function nearestExistingSection(target, sections) {
  const parts = target.split(".").map(Number);
  if (parts.some((n) => !Number.isFinite(n))) return null;
  const prefix = parts.slice(0, -1).join(".");
  const last = parts[parts.length - 1];
  const candidates = [];
  for (const num of sections.keys()) {
    const segs = num.split(".").map(Number);
    if (segs.length !== parts.length) continue;
    if (segs.slice(0, -1).join(".") !== prefix) continue;
    const dist = Math.abs(segs[segs.length - 1] - last);
    if (dist > 0 && dist <= 2) candidates.push({ num, dist });
  }
  candidates.sort((a, b) => a.dist - b.dist || a.num.localeCompare(b.num));
  return candidates[0]?.num || null;
}

function definitionsTargetClause(rows) {
  const defHeadingIdx = rows.findIndex(
    (r) => r.kind === "heading" && /\bdefinitions?\b/i.test(r.workingText || ""),
  );
  if (defHeadingIdx !== -1 && rows[defHeadingIdx + 1]?.kind === "p") {
    return rows[defHeadingIdx + 1];
  }
  return rows.find((r) => r.kind === "p") || rows[0] || null;
}

function replaceAt(text, start, end, replacement) {
  return text.slice(0, start) + replacement + text.slice(end);
}

function coveredByLongerVariant(text, start, found) {
  for (const group of SYNONYM_GROUPS) {
    for (const variant of group.variants) {
      if (variant.length <= found.length) continue;
      if (text.slice(start, start + variant.length).toLowerCase() !== variant.toLowerCase()) continue;
      const after = text[start + variant.length];
      if (!after || !/[A-Za-z0-9]/.test(after)) return true;
    }
  }
  return false;
}

export function checkConsistency(doc) {
  const rows = effectiveClauses(doc);
  const { terms, byKey } = extractDefinitions(doc);
  const sections = extractSectionIndex(doc);
  const issues = [];
  const references = [];
  let checkedReferences = 0;

  // 1) Defined-term drift (e.g., contract defines "Client Data" but text uses "Customer Data")
  for (const group of SYNONYM_GROUPS) {
    const definedInGroup = group.variants.filter((v) => byKey.has(v.toLowerCase()));
    if (definedInGroup.length !== 1) continue;
    const canonical = definedInGroup[0];
    const unwanted = group.variants.filter((v) => v.toLowerCase() !== canonical.toLowerCase());
    for (const row of rows) {
      if (row.kind === "title" || !row.workingText) continue;
      const occupied = [];
      const ranked = [...unwanted].sort((a, b) => b.length - a.length || a.localeCompare(b));
      for (const wrong of ranked) {
        const re = new RegExp(`\\b${escapeRegex(wrong)}\\b`, "g");
        for (const match of row.workingText.matchAll(re)) {
          const start = match.index;
          const end = start + match[0].length;
          if (occupied.some((span) => start < span.end && end > span.start)) continue;
          if (coveredByLongerVariant(row.workingText, start, match[0])) continue;
          occupied.push({ start, end });
          // Skip lowercase generic references for single-word terms like "client" or "provider"
          // unless capitalized as a defined term.
          if (!wrong.includes(" ") && match[0][0] !== match[0][0].toUpperCase()) continue;
          const proposedAfter = replaceAt(row.workingText, start, end, canonical);
          issues.push({
            id: `con:term:${row.id}:${start}:${wrong.toLowerCase().replace(/\s+/g, "-")}`,
            kind: "term_mismatch",
            severity: row.hasActiveChange ? "high" : "warning",
            clauseId: row.id,
            paragraph: row.paragraph,
            inActiveRedline: row.hasActiveChange,
            title: `Use defined term “${canonical}” instead of “${match[0]}”`,
            reason: `This contract defines “${canonical}” (¶ ${byKey.get(canonical.toLowerCase()).paragraph}), so “${match[0]}” creates defined-term ambiguity.`,
            found: match[0],
            expected: canonical,
            start,
            end,
            quote: match[0],
            fixable: !row.nativeOnly,
            fixAction: row.nativeOnly
              ? null
              : {
                  type: "replace_term",
                  clauseId: row.id,
                  before: row.workingText,
                  after: proposedAfter,
                  label: `Replace with “${canonical}”`,
                },
          });
        }
      }
    }
  }

  // 2) Internal section cross-references ("Section 14.3", "§ 7.4", "Clause 2.1")
  if (sections.size > 0) {
    const refPattern = /\b(Sections?|Clauses?|§)\s*(\d+(?:\.\d+)*)(?!\s*%)/g;
    for (const row of rows) {
      if (row.kind === "heading" || row.kind === "title" || !row.workingText) continue;
      refPattern.lastIndex = 0;
      for (const match of row.workingText.matchAll(refPattern)) {
        const prefix = match[1];
        const refNum = match[2];
        const start = match.index;
        const end = start + match[0].length;
        // Skip leading paragraph numbering if at start of paragraph
        if (start === 0) continue;
        const recordChecked = (target) => {
          checkedReferences++;
          references.push({
            id: `con:ok:${row.id}:${start}:${refNum}`,
            status: "checked",
            text: match[0],
            clauseId: row.id,
            paragraph: row.paragraph,
            start,
            end,
            target,
            heading: sections.get(target)?.heading || null,
          });
        };
        if (sections.has(refNum)) {
          recordChecked(refNum);
          continue;
        }
        // If referencing a subsection (e.g. 14.3) where only top-level headings exist (1..14),
        // check whether the parent section exists AND whether ANY subsections exist in the doc.
        const hasSubsections = [...sections.keys()].some((k) => k.includes("."));
        const topNum = refNum.split(".")[0];
        if (refNum.includes(".") && !hasSubsections && sections.has(topNum)) {
          recordChecked(topNum);
          continue;
        }
        const suggestion = nearestExistingSection(refNum, sections);
        const replacement = suggestion ? `${prefix} ${suggestion}` : null;
        references.push({
          id: `con:bad:${row.id}:${start}:${refNum}`,
          status: "broken",
          text: match[0],
          clauseId: row.id,
          paragraph: row.paragraph,
          start,
          end,
          target: refNum,
          heading: null,
        });
        issues.push({
          id: `con:xref:${row.id}:${start}:${refNum}`,
          kind: "broken_cross_reference",
          severity: "high",
          clauseId: row.id,
          paragraph: row.paragraph,
          inActiveRedline: row.hasActiveChange,
          title: `Broken cross-reference: ${match[0]}`,
          reason: suggestion
            ? `${match[0]} does not exist in this agreement. Nearest existing section is ${prefix} ${suggestion} (${sections.get(suggestion).heading}).`
            : `${match[0]} does not match any numbered section in this agreement.`,
          found: match[0],
          expected: replacement,
          start,
          end,
          quote: match[0],
          fixable: Boolean(replacement) && !row.nativeOnly,
          fixAction:
            replacement && !row.nativeOnly
              ? {
                  type: "fix_cross_reference",
                  clauseId: row.id,
                  before: row.workingText,
                  after: replaceAt(row.workingText, start, end, replacement),
                  label: `Update to ${replacement}`,
                }
              : null,
        });
      }
    }
  }

  // 3) Undefined capitalized legal terms introduced in active redlines or repeated 2+ times
  const occurrences = new Map();
  for (const row of rows) {
    if (row.kind === "title" || row.kind === "heading" || !row.workingText) continue;
    for (const candidate of LEGAL_DEFINED_CANDIDATES) {
      if (byKey.has(candidate.toLowerCase())) continue;
      // Don't double-report terms already caught as synonym mismatches
      if (issues.some((i) => i.kind === "term_mismatch" && i.found.toLowerCase() === candidate.toLowerCase()))
        continue;
      const re = new RegExp(`\\b${escapeRegex(candidate)}\\b`, "g");
      for (const match of row.workingText.matchAll(re)) {
        const list = occurrences.get(candidate) || [];
        list.push({
          clauseId: row.id,
          paragraph: row.paragraph,
          start: match.index,
          end: match.index + match[0].length,
          inActiveRedline: row.hasActiveChange,
        });
        occurrences.set(candidate, list);
      }
    }
  }

  const defTarget = definitionsTargetClause(rows);
  for (const [term, hits] of occurrences.entries()) {
    const inRedline = hits.some((h) => h.inActiveRedline);
    if (!inRedline && hits.length < 2) continue;
    const first = hits[0];
    const stub = ` “${term}” means [define ${term} as applicable to this Agreement].`;
    issues.push({
      id: `con:undef:${term.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
      kind: "missing_definition",
      severity: inRedline ? "warning" : "info",
      clauseId: first.clauseId,
      paragraph: first.paragraph,
      inActiveRedline: inRedline,
      title: `Undefined capitalized term: “${term}”`,
      reason: inRedline
        ? `“${term}” appears in an active redline but is not defined anywhere in this agreement.`
        : `“${term}” is capitalized ${hits.length} times (starting at ¶ ${first.paragraph}) without a definition.`,
      found: term,
      expected: `Define “${term}”`,
      start: first.start,
      end: first.end,
      quote: term,
      fixable: Boolean(defTarget && !defTarget.nativeOnly),
      fixAction:
        defTarget && !defTarget.nativeOnly
          ? {
              type: "add_definition",
              clauseId: defTarget.id,
              before: defTarget.workingText,
              after: `${defTarget.workingText.trimEnd()}${stub}`,
              label: `Add definition stub in ¶ ${defTarget.paragraph}`,
            }
          : null,
    });
  }

  const rank = { high: 0, warning: 1, info: 2 };
  issues.sort((a, b) => (rank[a.severity] ?? 3) - (rank[b.severity] ?? 3) || a.paragraph - b.paragraph);

  return {
    revision: doc.revision || 1,
    definedTerms: terms,
    replacements: definedTermReplacements(doc),
    sectionsIndexed: [...sections.values()],
    references,
    checkedReferences,
    summary: {
      total: issues.length,
      high: issues.filter((i) => i.severity === "high").length,
      warning: issues.filter((i) => i.severity === "warning").length,
      autoFixable: issues.filter((i) => i.fixable).length,
    },
    issues,
  };
}

export function buildConsistencyFixProposal(doc, issueId) {
  const report = checkConsistency(doc);
  const issue = report.issues.find((item) => item.id === issueId);
  if (!issue || !issue.fixable || !issue.fixAction) return null;
  const targetClause = (doc.clauses || []).find((c) => c.id === issue.fixAction.clauseId);
  if (!targetClause) return null;
  const existing = activeChangeFor(doc, targetClause.id);
  return {
    issue,
    changeId: existing?.id || null,
    clauseId: targetClause.id,
    after: issue.fixAction.after,
    title: issue.title,
    reason: `Consistency QA: ${issue.reason}`,
  };
}
