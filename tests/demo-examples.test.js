import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readDocx } from "../src/domain/docx.js";
import { extractIntake } from "../src/domain/intake.js";
import { ocrCapabilities } from "../src/domain/ocr.js";
import { hiddenRedlines } from "../src/domain/rounds.js";
import { Workspace } from "../src/server/access.js";
import { seedDemoWorkspace } from "../src/server/demo.js";
import { update } from "../src/server/state.js";
import { asterGroveReturnClauses } from "../scripts/write-demo-examples.js";

const examples = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "examples",
);

test("Aster Grove revisions.docx matches the seeded hidden 99.9% to 99.5% return", async (t) => {
  const file = path.join(examples, "Aster Grove revisions.docx");
  assert.equal(fs.existsSync(file), true);
  const parsed = await readDocx(
    fs.readFileSync(file),
    "Aster Grove revisions.docx",
  );
  assert.ok(parsed.clauses.some((clause) => clause.text.includes("99.5%")));
  assert.equal(
    parsed.clauses.some((clause) => clause.text.includes("99.9%")),
    false,
  );
  assert.equal(parsed.changes.length, 0);

  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-aster-upload-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  // The example DOCX uses the 21 Dec 2026 demo effective date for this matter.
  seedDemoWorkspace(new Workspace({ folder }), new Date("2026-12-21T17:00:00Z"));
  const store = new Workspace({ folder });
  const doc = store.load("demo-voice");
  // The committed sample freezes the seed clock from the day it was written.
  // Align every clause except the hidden 99.5% availability change so the
  // return still matches a fresh seed on a later calendar day.
  const returned = {
    ...parsed,
    clauses: asterGroveReturnClauses(doc).map((clause) => {
      const fromFile = parsed.clauses.find((item) => item.id === clause.id);
      return clause.id === "availability" && fromFile
        ? { ...clause, text: fromFile.text }
        : clause;
    }),
  };
  const next = update(
    doc,
    {
      type: "return",
      roundId: doc.rounds[0].id,
      name: "Aster Grove revisions.docx",
      doc: returned,
      expectedRevision: doc.revision,
    },
    "Alex Morgan",
  );
  const hidden = hiddenRedlines(next);
  assert.equal(hidden.count, 1);
  assert.match(hidden.items[0].before, /99\.9%/);
  assert.match(hidden.items[0].after, /99\.5%/);
});

test("intake samples open as PDF text and OCR images", async (t) => {
  const pdf = await extractIntake(
    fs.readFileSync(path.join(examples, "intake-order-form.pdf")),
    "intake-order-form.pdf",
  );
  assert.equal(pdf.method, "pdf-text");
  assert.equal(pdf.usedOcr, false);
  assert.ok(pdf.clauses.some((clause) => /USD 75,000/.test(clause.text)));

  const caps = await ocrCapabilities();
  if (!caps.imageOcr) {
    t.skip(`OCR tools missing: ${caps.missing.join(", ")}`);
    return;
  }
  const png = await extractIntake(
    fs.readFileSync(path.join(examples, "intake-order-form.png")),
    "intake-order-form.png",
  );
  const jpeg = await extractIntake(
    fs.readFileSync(path.join(examples, "intake-order-form.jpg")),
    "intake-order-form.jpg",
  );
  assert.equal(png.usedOcr, true);
  assert.equal(jpeg.usedOcr, true);
  assert.ok(png.clauses.some((clause) => /75,?000/.test(clause.text)));
  assert.ok(jpeg.clauses.some((clause) => /75,?000/.test(clause.text)));
});
