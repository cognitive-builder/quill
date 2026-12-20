import test from "node:test";
import assert from "node:assert/strict";
import {
  buildFamilyTree,
  createFamily,
  linkFamilyMember,
  resolveFamilyPrecedence,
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
