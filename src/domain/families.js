// Contract Family hierarchy & cross-document precedence lookup (Layer 5).
// Models MSA -> DPA -> SOW -> Order Form -> Amendment trees and flags
// parent/child conflicts with verified exact clause citations.

import { randomUUID } from "node:crypto";
import { extractDealMetrics } from "./risk.js";

export const DOC_TYPES = ["msa", "dpa", "sow", "order_form", "amendment", "nda", "sla"];

const TOPIC_PATTERNS = {
  liability: /(?:aggregate|total|maximum|unlimited)?\s*liability[^.\n]{0,160}(?:exceed|limited\s+to|capped|unlimited|fees)/i,
  governing_law: /governed\s+by\s+the\s+laws\s+of\s+[^.\n]{3,80}/i,
  payment: /(?:invoices?|payment\s+terms|net\s*\d+)[^.\n]{0,120}/i,
  renewal: /(?:initial\s+term|automatically\s+renew|auto[- ]?renew|non-renewal)[^.\n]{0,120}/i,
  data_protection: /(?:personal\s+data|data\s+processing|security\s+incident|breach\s+notification|GDPR)[^.\n]{0,140}/i,
  precedence: /(?:in\s+the\s+event\s+of\s+(?:a\s+)?conflict|order\s+of\s+precedence|controls?\s+over|supersedes?)[^.\n]{0,160}/i,
  ip_ownership: /(?:intellectual\s+property|deliverables|work\s+product|ownership)[^.\n]{0,140}/i,
};

function findTopicClause(doc, topic) {
  const re = TOPIC_PATTERNS[topic];
  if (!re || !doc?.clauses) return null;
  for (const clause of doc.clauses) {
    if (!clause?.text) continue;
    const match = clause.text.match(re);
    if (match && typeof match.index === "number") {
      const start = match.index;
      const end = Math.min(clause.text.length, start + match[0].length);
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
  { docId, docType = "msa", parentDocId = null, effectiveDate = null, precedenceNote = "" },
) {
  if (!docId) throw Object.assign(new Error("docId is required."), { status: 400 });
  const normalizedType = DOC_TYPES.includes(docType) ? docType : "sow";
  if (createsCycle(family.members || [], docId, parentDocId)) {
    throw Object.assign(new Error("Circular parent linkage is not allowed in a contract family."), { status: 400 });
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
    const doc = docsById instanceof Map ? docsById.get(member.docId) : docsById?.[member.docId];
    return {
      ...member,
      depth,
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

export function resolveFamilyPrecedence(doc, family, docsById = new Map(), topic = null) {
  if (!doc || !family) return { familyId: null, ancestors: [], precedenceClauses: [], conflicts: [] };
  const byDoc = new Map((family.members || []).map((m) => [m.docId, m]));
  const selfMember = byDoc.get(doc.id);
  const getDoc = (id) => (docsById instanceof Map ? docsById.get(id) : docsById?.[id]);

  // Collect ancestor chain up to the root MSA
  const ancestors = [];
  let cursor = selfMember?.parentDocId || null;
  const seen = new Set([doc.id]);
  while (cursor && !seen.has(cursor)) {
    seen.add(cursor);
    const parentMember = byDoc.get(cursor);
    const parentDoc = getDoc(cursor);
    if (parentMember && parentDoc) {
      ancestors.push({ member: parentMember, doc: parentDoc });
    }
    cursor = parentMember?.parentDocId || null;
  }

  // Also include root MSA if not already in ancestors
  for (const m of family.members || []) {
    if (m.docType === "msa" && !seen.has(m.docId)) {
      const msaDoc = getDoc(m.docId);
      if (msaDoc) {
        ancestors.push({ member: m, doc: msaDoc });
        seen.add(m.docId);
      }
    }
  }

  const topicsToCheck = topic && TOPIC_PATTERNS[topic]
    ? [topic, "precedence"]
    : ["precedence", "liability", "governing_law", "payment", "data_protection", "renewal"];

  const precedenceClauses = [];
  const childPrecedence = findTopicClause(doc, "precedence");
  const childExplicitlyControls = Boolean(
    childPrecedence && /\b(?:this\s+(?:sow|statement\s+of\s+work|amendment|order\s+form|addendum)|supplement)\s+(?:shall\s+)?(?:control|prevail|supersede)/i.test(childPrecedence.text),
  );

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

  // Detect substantive conflicts between child SOW/Amendment and governing MSA
  const conflicts = [];
  const childMetrics = extractDealMetrics(doc);
  for (const { member, doc: parentDoc } of ancestors) {
    const parentMetrics = extractDealMetrics(parentDoc);

    // 1. Liability cap divergence
    if (
      (childMetrics.uncapped !== parentMetrics.uncapped ||
        (childMetrics.liabilityCapMonths &&
          parentMetrics.liabilityCapMonths &&
          childMetrics.liabilityCapMonths !== parentMetrics.liabilityCapMonths)) &&
      !childExplicitlyControls
    ) {
      const childCit = findTopicClause(doc, "liability");
      const parentCit = findTopicClause(parentDoc, "liability");
      conflicts.push({
        severity: "high",
        topic: "liability",
        summary: `Child ${selfMember?.docType?.toUpperCase() || "document"} liability cap (${
          childMetrics.uncapped ? "uncapped" : `${childMetrics.liabilityCapMonths} months`
        }) conflicts with parent ${member.docType.toUpperCase()} (${
          parentMetrics.uncapped ? "uncapped" : `${parentMetrics.liabilityCapMonths} months`
        }) without an explicit order-of-precedence override.`,
        childCitation: childCit,
        parentCitation: parentCit,
      });
    }

    // 2. Governing law divergence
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
        summary: `Governing law in child ${selfMember?.docType?.toUpperCase() || "document"} diverges from parent ${member.docType.toUpperCase()} without an explicit precedence override.`,
        childCitation: childLaw,
        parentCitation: parentLaw,
      });
    }
  }

  return {
    familyId: family.id,
    familyName: family.name,
    docId: doc.id,
    docType: selfMember?.docType || "unknown",
    childExplicitlyControls,
    ancestors: ancestors.map(({ member, doc: parentDoc }) => ({
      docId: parentDoc.id,
      docType: member.docType,
      title: parentDoc.title || parentDoc.matter || parentDoc.id,
    })),
    precedenceClauses,
    conflicts,
  };
}
