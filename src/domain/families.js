// Contract Family hierarchy & cross-document precedence lookup.
// Models MSA -> DPA -> SOW -> Amendment trees and flags parent/child
// conflicts with verified exact clause citations. Deterministic with AI off.

import { randomUUID } from "node:crypto";
import { extractDealMetrics } from "./risk.js";

export const DOC_TYPES = ["msa", "dpa", "baa", "sow", "order_form", "amendment", "side_letter", "nda", "sla"];

export const DOC_TYPE_LABELS = {
  msa: "MSA",
  dpa: "DPA",
  baa: "BAA",
  sow: "SOW",
  order_form: "Order Form",
  amendment: "Amendment",
  side_letter: "Side Letter",
  nda: "NDA",
  sla: "SLA",
};

export const GOVERNING_TOPICS = [
  { id: "liability", label: "Limitation of liability" },
  { id: "governing_law", label: "Governing law" },
  { id: "precedence", label: "Order of precedence" },
  { id: "payment", label: "Payment" },
  { id: "data_protection", label: "Data protection" },
];

const TOPIC_PATTERNS = {
  liability: /(?:aggregate|total|maximum|unlimited)?\s*liability[^.\n]{0,200}(?:exceed|limited\s+to|capped|unlimited)[^.\n]{0,80}/i,
  governing_law: /governed\s+by\s+the\s+laws\s+of\s+[^.\n]{3,80}/i,
  payment: /(?:pay undisputed amounts within|undisputed invoices within|payment terms|net\s*\d+)[^.\n]{0,120}/i,
  renewal: /(?:initial\s+term|automatically\s+renew|auto[- ]?renew|non-renewal)[^.\n]{0,120}/i,
  data_protection: /(?:personal\s+data|security\s+incident|breach\s+notification|GDPR)[^.\n]{0,140}/i,
  precedence: /(?:in\s+the\s+event\s+of\s+(?:a\s+)?conflict|order\s+of\s+precedence|controls?\s+over|supersedes?)[^.\n]{0,160}/i,
  ip_ownership: /(?:intellectual\s+property|deliverables|work\s+product|ownership)[^.\n]{0,140}/i,
};

const EXPLICIT_CONTROL =
  /\b(?:this\s+(?:sow|statement\s+of\s+work|amendment|order\s+form|addendum|dpa|side\s+letter)|supplement)\s+(?:shall\s+)?(?:control|prevail|supersede)/i;

export function docTypeLabel(docType) {
  return DOC_TYPE_LABELS[docType] || String(docType || "Document").toUpperCase();
}

export function inferDocType(title = "") {
  const text = String(title || "").toLowerCase();
  if (/\bamendment\b/.test(text)) return "amendment";
  if (/\b(dpa|data processing(?:\s+addendum|\s+agreement)?)\b/.test(text)) return "dpa";
  if (/\b(baa|business associate)\b/.test(text)) return "baa";
  if (/\bside letter\b/.test(text)) return "side_letter";
  if (/\b(sow|statement of work)\b/.test(text)) return "sow";
  if (/\border form\b/.test(text)) return "order_form";
  if (/\b(nda|non-?disclosure)\b/.test(text)) return "nda";
  if (/\bsla\b|service levels?\b/.test(text)) return "sla";
  if (/\b(msa|master services)\b/.test(text)) return "msa";
  return "sow";
}

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function lookupDoc(docsById, id) {
  if (!id) return null;
  return docsById instanceof Map ? docsById.get(id) : docsById?.[id] || null;
}

function findTopicClause(doc, topic) {
  const re = TOPIC_PATTERNS[topic];
  if (!re || !doc?.clauses) return null;
  for (const clause of doc.clauses) {
    if (!clause?.text || clause.kind === "heading" || clause.kind === "title") continue;
    const match = clause.text.match(re);
    if (match && typeof match.index === "number") {
      const start = match.index;
      const sentence = clause.text.slice(start).search(/[.!?](?:\s|$)/);
      const end = Math.min(
        clause.text.length,
        sentence === -1 ? start + match[0].length : start + sentence,
      );
      return {
        docId: doc.id,
        title: doc.title || doc.matter || doc.id,
        clauseId: clause.id,
        start,
        end,
        quote: clause.text.slice(start, end),
        text: clause.text,
      };
    }
  }
  return null;
}

export function createFamily({ id, name, counterparty = "", vendorId = null, buId = null, members = [] } = {}) {
  const now = new Date().toISOString();
  const family = {
    id: id || `fam-${randomUUID().slice(0, 8)}`,
    name: String(name || "Contract Family").trim().slice(0, 120),
    counterparty: String(counterparty || "").trim().slice(0, 120),
    vendorId: vendorId || null,
    buId: buId || null,
    members: [],
    createdAt: now,
    updatedAt: now,
  };
  if (!family.name) fail("Enter a family name.");
  for (const member of members) {
    Object.assign(family, linkFamilyMember(family, member));
  }
  return family;
}

function createsCycle(members, docId, parentDocId) {
  if (!parentDocId) return false;
  if (parentDocId === docId) return true;
  const parentMap = new Map(members.map((m) => [m.docId, m.parentDocId || null]));
  parentMap.set(docId, parentDocId);
  const visited = new Set([docId]);
  let cursor = parentDocId;
  while (cursor) {
    if (visited.has(cursor)) return true;
    visited.add(cursor);
    cursor = parentMap.get(cursor) || null;
  }
  return false;
}

export function linkFamilyMember(
  family,
  { docId, docType, parentDocId = null, effectiveDate = null, precedenceNote = "" },
) {
  if (!docId) fail("docId is required.");
  const normalizedType = DOC_TYPES.includes(docType) ? docType : "msa";
  if (parentDocId && !(family.members || []).some((m) => m.docId === parentDocId) && parentDocId !== docId) {
    fail("Parent document must already belong to this family.");
  }
  if (createsCycle(family.members || [], docId, parentDocId)) {
    fail("Circular parent linkage is not allowed in a contract family.");
  }
  const existing = (family.members || []).filter((m) => m.docId !== docId);
  const nextMember = {
    docId,
    docType: normalizedType,
    parentDocId: parentDocId || null,
    effectiveDate: effectiveDate || null,
    precedenceNote: String(precedenceNote || "").slice(0, 240),
  };
  return {
    ...family,
    members: [...existing, nextMember],
    updatedAt: new Date().toISOString(),
  };
}

export function unlinkFamilyMember(family, docId) {
  if (!docId) fail("docId is required.");
  const members = family.members || [];
  const target = members.find((m) => m.docId === docId);
  if (!target) fail("Document is not in this contract family.", 404);
  const nextParent = target.parentDocId || null;
  return {
    ...family,
    members: members
      .filter((m) => m.docId !== docId)
      .map((m) => (m.parentDocId === docId ? { ...m, parentDocId: nextParent } : m)),
    updatedAt: new Date().toISOString(),
  };
}

export function buildFamilyTree(family, docsById = new Map()) {
  const byDoc = new Map((family.members || []).map((m) => [m.docId, m]));
  const childrenMap = new Map();
  const roots = [];

  for (const m of family.members || []) {
    if (m.parentDocId && byDoc.has(m.parentDocId)) {
      const list = childrenMap.get(m.parentDocId) || [];
      list.push(m);
      childrenMap.set(m.parentDocId, list);
    } else {
      roots.push(m);
    }
  }

  function hydrate(member, depth = 0) {
    const doc = lookupDoc(docsById, member.docId);
    return {
      ...member,
      depth,
      typeLabel: docTypeLabel(member.docType),
      title: doc?.title || doc?.matter || member.docId,
      lifecycleState: doc?.lifecycle?.state || "draft",
      children: (childrenMap.get(member.docId) || []).map((child) => hydrate(child, depth + 1)),
    };
  }

  const tree = roots.map((r) => hydrate(r, 0));
  return {
    id: family.id,
    name: family.name,
    counterparty: family.counterparty,
    vendorId: family.vendorId,
    buId: family.buId,
    memberCount: (family.members || []).length,
    roots: tree,
  };
}

export function familyPath(family, docId, docsById = new Map()) {
  const byDoc = new Map((family.members || []).map((m) => [m.docId, m]));
  const path = [];
  const seen = new Set();
  let cursor = docId;
  while (cursor && byDoc.has(cursor) && !seen.has(cursor)) {
    seen.add(cursor);
    const member = byDoc.get(cursor);
    const doc = lookupDoc(docsById, cursor);
    path.unshift({
      docId: cursor,
      docType: member.docType,
      typeLabel: docTypeLabel(member.docType),
      title: doc?.title || doc?.matter || cursor,
    });
    cursor = member.parentDocId || null;
  }
  return path;
}

function collectAncestors(doc, family, docsById) {
  const byDoc = new Map((family.members || []).map((m) => [m.docId, m]));
  const selfMember = byDoc.get(doc.id);
  const ancestors = [];
  let cursor = selfMember?.parentDocId || null;
  const seen = new Set([doc.id]);
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parentMember = byDoc.get(cursor);
    const parentDoc = lookupDoc(docsById, cursor);
    if (parentMember && parentDoc) ancestors.push({ member: parentMember, doc: parentDoc });
    cursor = parentMember?.parentDocId || null;
  }
  for (const m of family.members || []) {
    if (m.docType === "msa" && !seen.has(m.docId)) {
      const msaDoc = lookupDoc(docsById, m.docId);
      if (msaDoc) {
        ancestors.push({ member: m, doc: msaDoc });
        seen.add(m.docId);
      }
    }
  }
  return { selfMember, ancestors };
}

export function loadGoverningClauses(doc, family, docsById = new Map()) {
  if (!doc || !family) return [];
  const { ancestors } = collectAncestors(doc, family, docsById);
  const governing = [];
  const seen = new Set();
  const ordered = [...ancestors].sort((a, b) => Number(b.member.docType === "msa") - Number(a.member.docType === "msa"));
  for (const { member, doc: parentDoc } of ordered) {
    for (const topic of GOVERNING_TOPICS) {
      const citation = findTopicClause(parentDoc, topic.id);
      if (!citation) continue;
      const key = `${parentDoc.id}:${topic.id}`;
      if (seen.has(key)) continue;
      seen.add(key);
      governing.push({
        topic: topic.id,
        label: topic.label,
        parentDocId: parentDoc.id,
        parentDocType: member.docType,
        parentTypeLabel: docTypeLabel(member.docType),
        parentTitle: parentDoc.title || parentDoc.matter || parentDoc.id,
        citation,
      });
    }
  }
  return governing;
}

export function resolveFamilyPrecedence(doc, family, docsById = new Map(), topic = null) {
  if (!doc || !family) {
    return {
      familyId: null,
      ancestors: [],
      path: [],
      governingClauses: [],
      precedenceClauses: [],
      conflicts: [],
    };
  }
  const { selfMember, ancestors } = collectAncestors(doc, family, docsById);

  const topicsToCheck = topic && TOPIC_PATTERNS[topic]
    ? [topic, "precedence"]
    : ["precedence", "liability", "governing_law", "payment", "data_protection", "renewal"];

  const precedenceClauses = [];
  const childPrecedence = findTopicClause(doc, "precedence");
  const childExplicitlyControls = Boolean(childPrecedence && EXPLICIT_CONTROL.test(childPrecedence.text));

  for (const t of topicsToCheck) {
    const childCit = findTopicClause(doc, t);
    for (const { member, doc: parentDoc } of ancestors) {
      const parentCit = findTopicClause(parentDoc, t);
      if (parentCit) {
        precedenceClauses.push({
          topic: t,
          parentDocId: parentDoc.id,
          parentDocType: member.docType,
          parentTitle: parentDoc.title || parentDoc.matter || parentDoc.id,
          parentCitation: parentCit,
          childCitation: childCit,
          controllingDoc:
            member.docType === "amendment" || selfMember?.docType === "amendment"
              ? doc.id
              : childExplicitlyControls
                ? doc.id
                : parentDoc.id,
        });
      }
    }
  }

  const conflicts = [];
  const childMetrics = extractDealMetrics(doc);
  for (const { member, doc: parentDoc } of ancestors) {
    const parentMetrics = extractDealMetrics(parentDoc);

    if (
      (childMetrics.uncapped !== parentMetrics.uncapped ||
        (childMetrics.liabilityCapMonths &&
          parentMetrics.liabilityCapMonths &&
          childMetrics.liabilityCapMonths !== parentMetrics.liabilityCapMonths)) &&
      !childExplicitlyControls
    ) {
      const childCit = findTopicClause(doc, "liability");
      const parentCit = findTopicClause(parentDoc, "liability");
      if (childCit || parentCit) {
        conflicts.push({
          severity: "high",
          topic: "liability",
          summary: `Child ${docTypeLabel(selfMember?.docType)} liability cap (${
            childMetrics.uncapped ? "uncapped" : `${childMetrics.liabilityCapMonths} months`
          }) conflicts with parent ${docTypeLabel(member.docType)} (${
            parentMetrics.uncapped ? "uncapped" : `${parentMetrics.liabilityCapMonths} months`
          }) without an explicit order-of-precedence override.`,
          childCitation: childCit,
          parentCitation: parentCit,
        });
      }
    }

    const childLaw = findTopicClause(doc, "governing_law");
    const parentLaw = findTopicClause(parentDoc, "governing_law");
    if (
      childLaw &&
      parentLaw &&
      childLaw.quote.toLowerCase() !== parentLaw.quote.toLowerCase() &&
      !childExplicitlyControls
    ) {
      conflicts.push({
        severity: "medium",
        topic: "governing_law",
        summary: `Governing law in child ${docTypeLabel(selfMember?.docType)} diverges from parent ${docTypeLabel(member.docType)} without an explicit precedence override.`,
        childCitation: childLaw,
        parentCitation: parentLaw,
      });
    }
  }

  return {
    familyId: family.id,
    familyName: family.name,
    docId: doc.id,
    docType: selfMember?.docType || inferDocType(doc.title),
    typeLabel: docTypeLabel(selfMember?.docType || inferDocType(doc.title)),
    childExplicitlyControls,
    path: familyPath(family, doc.id, docsById),
    ancestors: ancestors.map(({ member, doc: parentDoc }) => ({
      docId: parentDoc.id,
      docType: member.docType,
      typeLabel: docTypeLabel(member.docType),
      title: parentDoc.title || parentDoc.matter || parentDoc.id,
    })),
    governingClauses: loadGoverningClauses(doc, family, docsById),
    precedenceClauses,
    conflicts,
  };
}

export function reviewFamilyContext(doc, family, docsById = new Map()) {
  if (!doc || !family) return null;
  const tree = buildFamilyTree(family, docsById);
  const precedence = resolveFamilyPrecedence(doc, family, docsById);
  return {
    ...precedence,
    tree,
    memberCount: tree.memberCount,
    counterparty: family.counterparty,
  };
}
