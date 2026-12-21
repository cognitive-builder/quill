// Build the demo upload pack: Aster Grove return DOCX, text PDF, PNG, and JPEG.
// Dates in the Aster Grove file follow the seed clock, so regenerate against the
// live demo folder before a live upload on a later calendar day.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { writeDocx, readDocx } from "../src/domain/docx.js";
import { extractIntake } from "../src/domain/intake.js";
import { Workspace } from "../src/server/access.js";
import { seedDemoWorkspace } from "../src/server/demo.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const examples = path.join(root, "examples");
const asterName = "Aster Grove revisions.docx";

const INTAKE_LINES = [
  "SERVICES ORDER FORM",
  "1. Parties",
  "This order is between Meridian Global, Inc. and Northstar Labs, Inc.",
  "2. Fees",
  "Annual fee is USD 75,000 payable within 30 days of invoice receipt.",
  "3. Term",
  "The initial term is 12 months from the Effective Date.",
  "4. Governing law",
  "This Agreement is governed by the laws of the State of New York.",
];

function pdfEscape(text) {
  return String(text)
    .replaceAll("\\", "\\\\")
    .replaceAll("(", "\\(")
    .replaceAll(")", "\\)");
}

function buildTextPdf(lines) {
  const commands = ["BT", "/F1 16 Tf", "72 740 Td"];
  lines.forEach((line, index) => {
    if (index) commands.push("0 -24 Td");
    commands.push(`(${pdfEscape(line)}) Tj`);
  });
  commands.push("ET");
  const content = commands.join("\n");
  const raw = Buffer.from(content, "latin1");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${raw.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const parts = [Buffer.from("%PDF-1.4\n", "latin1")];
  objects.forEach((obj, idx) => {
    parts.push(Buffer.from(`${idx + 1} 0 obj\n${obj}\nendobj\n`, "latin1"));
  });
  parts.push(
    Buffer.from(
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n%%EOF\n`,
      "latin1",
    ),
  );
  return Buffer.concat(parts);
}

function rasterize(pdfBytes, format) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quill-demo-raster-"));
  const pdfPath = path.join(dir, "in.pdf");
  fs.writeFileSync(pdfPath, pdfBytes);
  const prefix = path.join(dir, "page");
  execFileSync("pdftoppm", [
    format === "png" ? "-png" : "-jpeg",
    "-r",
    "200",
    pdfPath,
    prefix,
  ]);
  const file = fs.readdirSync(dir).find((name) => name.startsWith("page"));
  const bytes = fs.readFileSync(path.join(dir, file));
  fs.rmSync(dir, { recursive: true, force: true });
  return bytes;
}

export function asterGroveReturnClauses(doc) {
  const round = doc.rounds?.[0];
  if (!round?.sent?.length)
    throw new Error("Aster Grove has no sent round to match.");
  return round.sent.map(({ id, kind, text }) => ({
    id,
    kind,
    text: id === "availability" ? text.replace("99.9%", "99.5%") : text,
  }));
}

export async function writeAsterGroveReturn(doc, outPath) {
  const clauses = asterGroveReturnClauses(doc);
  const availability = clauses.find((clause) => clause.id === "availability");
  if (
    !availability?.text.includes("99.5%") ||
    availability.text.includes("99.9%")
  ) {
    throw new Error("Returned Aster Grove draft must change 99.9% to 99.5%.");
  }
  const bytes = await writeDocx(
    { title: "Aster Grove revisions", clauses, comments: [], changes: [] },
    "original",
  );
  fs.writeFileSync(outPath, bytes);
  const parsed = await readDocx(bytes, asterName);
  if (!parsed.clauses.some((clause) => clause.text.includes("99.5%"))) {
    throw new Error(
      "Wrote a DOCX that Quill cannot read back with the 99.5% change.",
    );
  }
  return parsed;
}

function loadAsterGrove(dataFolder) {
  if (dataFolder) {
    const store = new Workspace({ folder: dataFolder });
    return store.load("demo-voice");
  }
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-aster-seed-"));
  try {
    seedDemoWorkspace(new Workspace({ folder }));
    return new Workspace({ folder }).load("demo-voice");
  } finally {
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

async function main() {
  fs.mkdirSync(examples, { recursive: true });
  const dataFolder = process.env.QUILL_DATA;
  const voice = loadAsterGrove(dataFolder);
  const asterPath = path.join(examples, asterName);
  await writeAsterGroveReturn(voice, asterPath);

  const pdf = buildTextPdf(INTAKE_LINES);
  const pdfPath = path.join(examples, "intake-order-form.pdf");
  fs.writeFileSync(pdfPath, pdf);
  const pdfPreview = await extractIntake(pdf, "intake-order-form.pdf");
  if (
    pdfPreview.method !== "pdf-text" ||
    !pdfPreview.clauses.some((clause) => /USD 75,000/.test(clause.text))
  ) {
    throw new Error("Text PDF sample did not extract.");
  }

  const png = rasterize(pdf, "png");
  const jpeg = rasterize(pdf, "jpeg");
  const pngPath = path.join(examples, "intake-order-form.png");
  const jpegPath = path.join(examples, "intake-order-form.jpg");
  fs.writeFileSync(pngPath, png);
  fs.writeFileSync(jpegPath, jpeg);
  const pngPreview = await extractIntake(png, "intake-order-form.png");
  const jpegPreview = await extractIntake(jpeg, "intake-order-form.jpg");
  if (!pngPreview.usedOcr || !jpegPreview.usedOcr) {
    throw new Error("PNG and JPEG samples must extract through OCR.");
  }

  console.log(`Wrote ${asterPath}`);
  console.log(`Wrote ${pdfPath}`);
  console.log(`Wrote ${pngPath}`);
  console.log(`Wrote ${jpegPath}`);
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  main().catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
