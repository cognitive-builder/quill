import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import http from "node:http";
import JSZip from "jszip";
import {
  addMatrixColumn,
  auditMatrixCell,
  createMatrix,
  DEFAULT_MATRIX_COLUMNS,
  exportMatrixCsv,
  exportMatrixXlsx,
  matrixVisibleTo,
  rerunMatrix,
  rerunMatrixCell,
  shareMatrix,
} from "../src/domain/matrix.js";
import { createWorkflowRuntime } from "../src/server/workflow-runtime.js";
import { createHandler } from "../src/server/server.js";

const docA = {
  id: "doc-a",
  title: "Northstar Cloud MSA",
  matter: "Northstar Cloud Inc.",
  lifecycle: { state: "internal_review" },
  clauses: [
    {
      id: "c1",
      kind: "p",
      text: 'This Master Services Agreement is entered into effective as of January 15, 2026 between Meridian Global ("Client") and Northstar Cloud Inc. ("Provider").',
    },
    {
      id: "c2",
      kind: "p",
      text: "Fees total $450,000 annually. This Agreement shall automatically renew for successive 12-month periods unless either party provides 60 days prior written notice of non-renewal.",
    },
    {
      id: "c3",
      kind: "p",
      text: "Provider's aggregate liability shall not exceed 12 months of fees paid. This Agreement is governed by the laws of the State of Delaware.",
    },
  ],
};

const docB = {
  id: "doc-b",
  title: "Apex Risky Vendor Order",
  matter: "=HYPERLINK(\"http://evil\")",
  lifecycle: { state: "draft" },
  clauses: [
    {
      id: "b1",
      kind: "p",
      text: "This Order Form is effective 2026-03-01 for $1,200,000. Provider accepts unlimited liability and may modify this agreement at any time in its sole discretion. Processing includes personal data.",
    },
    {
      id: "b2",
      kind: "p",
      text: "This Agreement shall not automatically renew and is governed by the laws of the State of New York.",
    },
  ],
};

test("Layer 5 Matrix: typed extraction + verified citations across multiple documents", () => {
  const matrix = createMatrix({ name: "Q4 Audit", docs: [docA, docB] });
  assert.equal(matrix.columns.length, DEFAULT_MATRIX_COLUMNS.length);
  assert.equal(matrix.rows.length, 2);

  const rowA = matrix.rows.find((r) => r.docId === "doc-a");
  assert.equal(rowA.cells.effective_date.value, "2026-01-15");
  assert.equal(rowA.cells.auto_renewal.value, true);
  assert.equal(rowA.cells.renewal_notice_days.value, "60 days");
  assert.equal(rowA.cells.governing_law.value, "Delaware");
  assert.equal(rowA.cells.contract_value.value, "$450,000");

  // Verify every citation matches exact substring in docA
  for (const cell of Object.values(rowA.cells)) {
    if (!cell.citation) continue;
    const clause = docA.clauses.find((c) => c.id === cell.citation.clauseId);
    assert.ok(clause);
    assert.equal(clause.text.slice(cell.citation.start, cell.citation.end), cell.citation.quote);
  }

  const rowB = matrix.rows.find((r) => r.docId === "doc-b");
  assert.equal(rowB.cells.auto_renewal.value, false);
  assert.equal(rowB.cells.governing_law.value, "New York");
  assert.ok(rowB.cells.risk_tags.value.includes("uncapped_liability"));
  assert.ok(rowB.cells.risk_tags.value.includes("unilateral_amendment"));
  assert.ok(rowB.cells.risk_tags.value.includes("no_dpa"));
});

test("matrix cites the chosen fee and affirmative liability wording, never the first unrelated amount", () => {
  const draft = {
    id: "agreement",
    clauses: [
      { id: "insurance", kind: "p", text: "Maintain insurance of $5,000,000. Neither party assumes unlimited liability." },
      { id: "fees", kind: "p", text: "Fees total USD 50K. The late fee is $300." },
      { id: "liability", kind: "p", text: "Provider’s liability is uncapped for fraud." },
    ],
  };
  const { rows } = createMatrix({ docs: [
    draft,
    { ...draft, id: "override", dealVariables: { contractValueUsd: 85_000 } },
    { ...draft, id: "insurance-only", clauses: draft.clauses.slice(0, 1) },
  ] });
  const [inferred, recorded, unknown] = rows.map((row) => row.cells);
  assert.equal(inferred.contract_value.value, "$50,000");
  assert.equal(inferred.contract_value.contractValueSource, "inferred");
  assert.equal(inferred.contract_value.citation.clauseId, "fees");
  assert.equal(inferred.contract_value.citation.quote, "USD 50K");
  assert.equal(inferred.liability_cap.citation.clauseId, "liability");
  assert.deepEqual(inferred.risk_tags.value, ["uncapped_liability"]);
  assert.deepEqual(inferred.risk_tags.citation, inferred.liability_cap.citation);
  assert.equal(recorded.contract_value.value, "$85,000");
  assert.equal(recorded.contract_value.contractValueSource, "metadata");
  assert.equal(recorded.contract_value.citation, null);
  assert.equal(unknown.contract_value.value, null);
  assert.equal(unknown.contract_value.citation, null);
  assert.equal(unknown.liability_cap.value, null);
  assert.deepEqual(unknown.risk_tags.value, []);
});

test("Layer 5 Matrix: human audit states (locked/approved) survive durable batch Re-run All", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-matrix-"));
  const runtime = createWorkflowRuntime({ kind: "local", folder });
  try {
    let matrix = createMatrix({ name: "Audit Survival", docs: [docA] });
    matrix = auditMatrixCell(matrix, {
      docId: "doc-a",
      columnId: "liability_cap",
      status: "locked",
      value: "12m + $2M super-cap (GC verified)",
      notes: "Confirmed against Exhibit C",
      actor: "GC",
    });
    matrix = auditMatrixCell(matrix, {
      docId: "doc-a",
      columnId: "governing_law",
      status: "approved",
      actor: "Counsel",
    });
    matrix = auditMatrixCell(matrix, {
      docId: "doc-a",
      columnId: "renewal_notice_days",
      status: "flagged",
      value: "Stale value",
      actor: "Counsel",
    });

    const { matrix: after, summary } = await rerunMatrix(matrix, [docA], { workflowRuntime: runtime });
    assert.equal(summary.preservedCount, 2);
    assert.equal(summary.refreshedCount, DEFAULT_MATRIX_COLUMNS.length - 2);
    assert.ok(summary.workflowId);

    const row = after.rows[0];
    assert.equal(row.cells.liability_cap.status, "locked");
    assert.equal(row.cells.liability_cap.value, "12m + $2M super-cap (GC verified)");
    assert.equal(row.cells.governing_law.status, "approved");
    // Flagged cell must be refreshed
    assert.equal(row.cells.renewal_notice_days.status, "extracted");
    assert.equal(row.cells.renewal_notice_days.value, "60 days");

    // CSV formula-injection neutralization check
    const csv = exportMatrixCsv(createMatrix({ name: "Export", docs: [docB] }));
    assert.ok(csv.includes("'=HYPERLINK("), "Formula-like cell values must be prefixed with apostrophe");
  } finally {
    runtime.close?.();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("Layer 5 Matrix HTTP API: create, audit, rerun, and CSV export", async () => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-matrix-http-"));
  const serve = createHandler({ folder });
  const server = http.createServer(serve);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  try {
    const createRes = await fetch(`${base}/api/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "create", name: "HTTP Matrix" }),
    }).then((r) => r.json());
    assert.ok(createRes.matrix.id);
    assert.ok(createRes.matrix.rows.length >= 1);

    const docId = createRes.matrix.rows[0].docId;
    const auditRes = await fetch(`${base}/api/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "audit",
        matrixId: createRes.matrix.id,
        docId,
        columnId: "counterparty",
        status: "locked",
        value: "Verified Party",
      }),
    }).then((r) => r.json());
    assert.equal(auditRes.matrix.rows[0].cells.counterparty.status, "locked");

    const rerunRes = await fetch(`${base}/api/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type: "rerun", matrixId: createRes.matrix.id }),
    }).then((r) => r.json());
    assert.equal(rerunRes.summary.preservedCount, 1);

    const csvText = await fetch(
      `${base}/api/matrix?matrixId=${encodeURIComponent(createRes.matrix.id)}&format=csv`,
    ).then((r) => r.text());
    assert.ok(csvText.includes("Verified Party"));

    const approveRes = await fetch(`${base}/api/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "audit",
        matrixId: createRes.matrix.id,
        docId,
        columnId: "governing_law",
        status: "approved",
      }),
    }).then((r) => r.json());
    assert.equal(approveRes.matrix.rows[0].cells.governing_law.status, "approved");

    const flagRes = await fetch(`${base}/api/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "audit",
        matrixId: createRes.matrix.id,
        docId,
        columnId: "auto_renewal",
        status: "flagged",
      }),
    }).then((r) => r.json());
    assert.equal(flagRes.matrix.rows[0].cells.auto_renewal.status, "flagged");

    const cellRerun = await fetch(`${base}/api/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "rerun",
        matrixId: createRes.matrix.id,
        docId,
        columnId: "auto_renewal",
      }),
    }).then((r) => r.json());
    assert.equal(cellRerun.matrix.rows[0].cells.auto_renewal.status, "extracted");
    assert.equal(cellRerun.matrix.rows[0].cells.counterparty.status, "locked");

    const lockedRerun = await fetch(`${base}/api/matrix`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        type: "rerun",
        matrixId: createRes.matrix.id,
        docId,
        columnId: "counterparty",
      }),
    });
    assert.equal(lockedRerun.status, 409);

    const xlsxRes = await fetch(
      `${base}/api/matrix?matrixId=${encodeURIComponent(createRes.matrix.id)}&format=xlsx`,
    );
    assert.equal(xlsxRes.ok, true);
    const xlsxBytes = new Uint8Array(await xlsxRes.arrayBuffer());
    const zip = await JSZip.loadAsync(xlsxBytes);
    const sheet = await zip.file("xl/worksheets/sheet1.xml").async("string");
    assert.match(sheet, /Verified Party/);
  } finally {
    serve.dispose();
    server.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
});

test("matrix cells carry verified citations and contract-only reasoning with AI off", () => {
  const matrix = createMatrix({ name: "Cited audit", docs: [docA] });
  const cell = matrix.rows[0].cells.liability_cap;
  assert.ok(cell.citation?.quote);
  assert.match(cell.explanation, /Liability wording/);
  assert.match(cell.explanation, /\$450,000|fees/i);
  assert.doesNotMatch(cell.explanation, /market standard|off standard in \d+%/i);
  assert.ok(cell.citations.length >= 1);
  for (const citation of cell.citations) {
    const clause = docA.clauses.find((item) => item.id === citation.clauseId);
    assert.equal(clause.text.slice(citation.start, citation.end), citation.quote);
  }
});

test("per-cell Re-run refreshes unlocked cells and refuses locked cells", () => {
  let matrix = createMatrix({ name: "Cell rerun", docs: [docA] });
  matrix = auditMatrixCell(matrix, {
    docId: "doc-a",
    columnId: "governing_law",
    status: "flagged",
    value: "Needs counsel",
  });
  matrix = rerunMatrixCell(matrix, docA, { docId: "doc-a", columnId: "governing_law" });
  assert.equal(matrix.rows[0].cells.governing_law.status, "extracted");
  assert.equal(matrix.rows[0].cells.governing_law.value, "Delaware");

  matrix = auditMatrixCell(matrix, { docId: "doc-a", columnId: "governing_law", status: "locked" });
  assert.throws(
    () => rerunMatrixCell(matrix, docA, { docId: "doc-a", columnId: "governing_law" }),
    /Locked cells stay unchanged/,
  );
});

test("typed columns, XLSX export, and private or individual sharing", async () => {
  let matrix = createMatrix({ name: "Typed", docs: [docA], createdBy: "alex" });
  matrix = addMatrixColumn(matrix, [docA], {
    label: "AI training prohibition",
    type: "single_tag",
    prompt: "training",
    options: ["Explicitly Prohibited", "Silent / Missing", "Permitted"],
  });
  assert.equal(matrix.columns.at(-1).type, "single_tag");
  assert.equal(matrix.rows[0].cells.ai_training_prohibition.status, "extracted");

  const bytes = await exportMatrixXlsx(matrix);
  const zip = await JSZip.loadAsync(bytes);
  const sheet = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(sheet, /Northstar Cloud Inc/);
  assert.match(sheet, /Delaware/);

  const privateMatrix = shareMatrix(matrix, { visibility: "private" }, "alex");
  assert.equal(matrixVisibleTo(privateMatrix, { protectedMode: true, role: "reviewer", username: "maya" }), false);
  assert.equal(matrixVisibleTo(privateMatrix, { protectedMode: true, role: "reviewer", username: "alex" }), true);
  assert.equal(matrixVisibleTo(privateMatrix, { protectedMode: true, role: "owner", username: "owner" }), true);

  const shared = shareMatrix(matrix, { visibility: "shared", sharedWith: ["maya"] }, "alex");
  assert.equal(matrixVisibleTo(shared, { protectedMode: true, role: "reviewer", username: "maya" }), true);
  assert.equal(matrixVisibleTo(shared, { protectedMode: true, role: "reviewer", username: "sam" }), false);
  assert.equal(matrixVisibleTo(shared, { protectedMode: false, role: "owner" }), true);
});
