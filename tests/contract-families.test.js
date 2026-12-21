import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFamilyTree,
  createFamily,
  familyPath,
  inferDocType,
  linkFamilyMember,
  loadGoverningClauses,
  resolveFamilyPrecedence,
  reviewFamilyContext,
  unlinkFamilyMember,
} from "../src/domain/families.js";

const msa = {
  id: "msa-1",
  title: "Northstar Master Services Agreement",
  lifecycle: { state: "active" },
  clauses: [
    {
      id: "m1",
      kind: "p",
      text: "Aggregate liability of either party shall not exceed 12 months of fees paid under this Agreement.",
    },
    {
      id: "m2",
      kind: "p",
      text: "This Agreement is governed by the laws of the State of Delaware.",
    },
    {
      id: "m3",
      kind: "p",
      text: "In the event of a conflict between this MSA and any SOW, this MSA controls unless the SOW expressly overrides it.",
    },
  ],
};

const dpa = {
  id: "dpa-1",
  title: "Northstar Data Processing Addendum",
  lifecycle: { state: "active" },
  clauses: [
    {
      id: "d1",
      kind: "p",
      text: "Provider shall notify Client within 48 hours of any personal data security incident or GDPR breach.",
    },
  ],
};

const conflictingSow = {
  id: "sow-1",
  title: "SOW #1 — Analytics Rollout",
  lifecycle: { state: "internal_review" },
  clauses: [
    {
      id: "s1",
      kind: "p",
      text: "Provider's total liability under this SOW shall not exceed 3 months of fees paid.",
    },
    {
      id: "s2",
      kind: "p",
      text: "This SOW is governed by the laws of the State of California.",
    },
  ],
};

const overridingAmendment = {
  id: "amd-1",
  title: "Amendment #1 to SOW #1",
  lifecycle: { state: "internal_review" },
  clauses: [
    {
      id: "a1",
      kind: "p",
      text: "In the event of a conflict, this Amendment shall control over the MSA. Aggregate liability shall not exceed 24 months of fees paid.",
    },
  ],
};

test("Layer 5 Contract Families: builds hierarchy tree and rejects cyclic parent linkage", () => {
  let fam = createFamily({
    name: "Northstar Global Family",
    counterparty: "Northstar Cloud Inc.",
    members: [
      { docId: "msa-1", docType: "msa" },
      { docId: "dpa-1", docType: "dpa", parentDocId: "msa-1" },
      { docId: "sow-1", docType: "sow", parentDocId: "msa-1" },
      { docId: "amd-1", docType: "amendment", parentDocId: "sow-1" },
    ],
  });

  const docsById = new Map([
    ["msa-1", msa],
    ["dpa-1", dpa],
    ["sow-1", conflictingSow],
    ["amd-1", overridingAmendment],
  ]);

  const tree = buildFamilyTree(fam, docsById);
  assert.equal(tree.memberCount, 4);
  assert.equal(tree.roots.length, 1);
  assert.equal(tree.roots[0].docId, "msa-1");
  assert.equal(tree.roots[0].children.length, 2);
  const sowNode = tree.roots[0].children.find((c) => c.docId === "sow-1");
  assert.equal(sowNode.children[0].docId, "amd-1");

  // Cycle attempt (making msa-1 a child of amd-1) must throw 400
  assert.throws(() => linkFamilyMember(fam, { docId: "msa-1", docType: "msa", parentDocId: "amd-1" }), /Circular/);
});

test("Layer 5 Contract Families: detects SOW vs MSA conflicts and honors explicit Amendment override", () => {
  const fam = createFamily({
    name: "Northstar Global Family",
    members: [
      { docId: "msa-1", docType: "msa" },
      { docId: "sow-1", docType: "sow", parentDocId: "msa-1" },
      { docId: "amd-1", docType: "amendment", parentDocId: "sow-1" },
    ],
  });
  const docsById = new Map([
    ["msa-1", msa],
    ["sow-1", conflictingSow],
    ["amd-1", overridingAmendment],
  ]);

  const sowPrecedence = resolveFamilyPrecedence(conflictingSow, fam, docsById);
  assert.equal(sowPrecedence.childExplicitlyControls, false);
  assert.equal(sowPrecedence.conflicts.length, 2);
  assert.ok(sowPrecedence.conflicts.some((c) => c.topic === "liability" && c.severity === "high"));
  assert.ok(sowPrecedence.conflicts.some((c) => c.topic === "governing_law" && c.severity === "medium"));
  // Exact citation check
  const liab = sowPrecedence.conflicts.find((c) => c.topic === "liability");
  assert.equal(
    msa.clauses[0].text.slice(liab.parentCitation.start, liab.parentCitation.end),
    liab.parentCitation.quote,
  );

  // Explicit override amendment clears unannounced conflict warnings
  const amdPrecedence = resolveFamilyPrecedence(overridingAmendment, fam, docsById);
  assert.equal(amdPrecedence.childExplicitlyControls, true);
  assert.equal(amdPrecedence.conflicts.length, 0);
});

test("hierarchy path, governing parent clauses, and unlink stay deterministic", () => {
  assert.equal(inferDocType("Northstar Data Processing Addendum"), "dpa");
  assert.equal(inferDocType("SOW #1 — Analytics Rollout"), "sow");
  assert.equal(inferDocType("Amendment #1 to SOW #1"), "amendment");
  assert.equal(inferDocType("Northstar Master Services Agreement"), "msa");

  let fam = createFamily({
    name: "Northstar Global Family",
    members: [
      { docId: "msa-1", docType: "msa" },
      { docId: "dpa-1", docType: "dpa", parentDocId: "msa-1" },
      { docId: "sow-1", docType: "sow", parentDocId: "dpa-1" },
      { docId: "amd-1", docType: "amendment", parentDocId: "sow-1" },
    ],
  });
  const docsById = new Map([
    ["msa-1", msa],
    ["dpa-1", dpa],
    ["sow-1", conflictingSow],
    ["amd-1", overridingAmendment],
  ]);

  const tree = buildFamilyTree(fam, docsById);
  assert.equal(tree.roots[0].children[0].docId, "dpa-1");
  assert.equal(tree.roots[0].children[0].children[0].docId, "sow-1");
  assert.equal(tree.roots[0].children[0].children[0].children[0].docId, "amd-1");

  const path = familyPath(fam, "amd-1", docsById);
  assert.deepEqual(
    path.map((step) => step.docType),
    ["msa", "dpa", "sow", "amendment"],
  );

  const governing = loadGoverningClauses(conflictingSow, fam, docsById);
  assert.ok(governing.some((item) => item.topic === "liability" && item.parentDocId === "msa-1"));
  assert.ok(governing.some((item) => item.topic === "governing_law" && item.citation.quote.includes("Delaware")));
  assert.equal(governing[0].parentDocType, "msa");
  const liability = governing.find((item) => item.topic === "liability" && item.parentDocId === "msa-1");
  assert.equal(msa.clauses[0].text.slice(liability.citation.start, liability.citation.end), liability.citation.quote);
  assert.match(liability.citation.quote, /12 months/);

  const review = reviewFamilyContext(conflictingSow, fam, docsById);
  assert.equal(review.conflicts.length, 2);
  assert.equal(review.path.at(-1).docId, "sow-1");
  assert.doesNotMatch(JSON.stringify(review), /market standard|off standard in \d+%/i);

  fam = unlinkFamilyMember(fam, "dpa-1");
  assert.equal(fam.members.some((member) => member.docId === "dpa-1"), false);
  assert.equal(fam.members.find((member) => member.docId === "sow-1").parentDocId, "msa-1");
});

test("heading clauses are skipped and a demo-style amendment override is explicit", () => {
  const headingMsa = {
    id: "msa-h",
    title: "Exam Hosting MSA",
    clauses: [
      { id: "h-liability", kind: "heading", text: "3. Limitation of liability" },
      {
        id: "liability",
        kind: "p",
        text: "Each party’s aggregate liability shall not exceed the fees paid or payable in the preceding 6 months. This limit does not apply to fraud or willful misconduct.",
      },
      { id: "h-law", kind: "heading", text: "10. Governing law" },
      {
        id: "law",
        kind: "p",
        text: "This Agreement is governed by the laws of the State of New York. Any amendment must be in writing and signed by both parties.",
      },
      { id: "h-fees", kind: "heading", text: "2. Fees and payment" },
      {
        id: "fees",
        kind: "p",
        text: "Fees for the initial term total USD 2,160,000. Provider shall invoice Client on the Effective Date. Client shall pay undisputed amounts within 30 days of invoice receipt.",
      },
      { id: "h-privacy", kind: "heading", text: "6. Data processing" },
      {
        id: "privacy",
        kind: "p",
        text: "Provider shall process personal data only on Client’s documented instructions. Provider shall notify Client of any security incident within 24 hours of discovery.",
      },
    ],
  };
  const headingSow = {
    id: "sow-h",
    title: "Exam Hosting SOW #1",
    clauses: [
      { id: "h-liability", kind: "heading", text: "3. Limitation of liability" },
      {
        id: "liability",
        kind: "p",
        text: "Each party’s aggregate liability shall not exceed the fees paid or payable in the preceding three (3) months. This limit does not apply to fraud or willful misconduct.",
      },
      { id: "h-law", kind: "heading", text: "10. Governing law" },
      {
        id: "law",
        kind: "p",
        text: "This Agreement is governed by the laws of the State of California. Any amendment must be in writing and signed by both parties.",
      },
    ],
  };
  const headingAmd = {
    id: "amd-h",
    title: "Amendment #1 to Exam Hosting SOW",
    clauses: [
      { id: "h-liability", kind: "heading", text: "3. Limitation of liability" },
      {
        id: "liability",
        kind: "p",
        text: "Each party’s aggregate liability shall not exceed the fees paid or payable in the preceding 12 months. This limit does not apply to fraud or willful misconduct.",
      },
      { id: "h-prec", kind: "heading", text: "11. Order of precedence" },
      {
        id: "precedence",
        kind: "p",
        text: "In the event of a conflict, this Amendment shall control over the MSA and the Statement of Work.",
      },
    ],
  };
  const fam = createFamily({
    name: "Exam Hosting",
    members: [
      { docId: "msa-h", docType: "msa" },
      { docId: "sow-h", docType: "sow", parentDocId: "msa-h" },
      { docId: "amd-h", docType: "amendment", parentDocId: "sow-h" },
    ],
  });
  const docsById = new Map([
    ["msa-h", headingMsa],
    ["sow-h", headingSow],
    ["amd-h", headingAmd],
  ]);
  const governing = loadGoverningClauses(headingSow, fam, docsById);
  const liability = governing.find((item) => item.topic === "liability");
  const payment = governing.find((item) => item.topic === "payment");
  const privacy = governing.find((item) => item.topic === "data_protection");
  assert.match(liability.citation.quote, /preceding 6 months/);
  assert.match(payment.citation.quote, /pay undisputed amounts within 30 days/);
  assert.match(privacy.citation.quote, /personal data/);
  assert.doesNotMatch(liability.citation.quote, /^Limitation of liability/);
  const sow = resolveFamilyPrecedence(headingSow, fam, docsById);
  assert.equal(sow.childExplicitlyControls, false);
  assert.ok(sow.conflicts.length >= 2);
  const amd = resolveFamilyPrecedence(headingAmd, fam, docsById);
  assert.equal(amd.childExplicitlyControls, true);
  assert.equal(amd.conflicts.length, 0);
});
