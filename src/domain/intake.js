// Intake extraction for PDF, scanned PDF, and PNG/JPEG images.
// Returns a preview payload; callers decide whether to open a matter.

import { PDF_LIMITS, classifyLinesToClauses, readPdf } from "./pdf.js";
import { defaultPdfOcr, ocrCapabilities, ocrImage } from "./ocr.js";

const IMAGE_LIMITS = {
  maxBytes: 20 * 1024 * 1024,
};

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function asBuffer(input) {
  if (Buffer.isBuffer(input)) return input;
  if (input instanceof ArrayBuffer) return Buffer.from(input);
  if (ArrayBuffer.isView(input)) return Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  return null;
}

export function detectIntakeKind(bytes, fileName = "") {
  const buf = asBuffer(bytes);
  const name = String(fileName || "");
  if (buf?.subarray(0, 1024).toString("latin1").includes("%PDF-") || /\.pdf$/i.test(name)) return "pdf";
  if (buf && buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return "png";
  if (buf && buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpeg";
  if (/\.png$/i.test(name)) return "png";
  if (/\.jpe?g$/i.test(name)) return "jpeg";
  return null;
}

function previewFromParsed(parsed, fileName) {
  return {
    fileName,
    title: parsed.title,
    clauses: parsed.clauses,
    warnings: parsed.warnings || [],
    sourceFormat: parsed.sourceFormat,
    pageCount: parsed.pageCount || 1,
    usedOcr: Boolean(parsed.usedOcr),
    method: parsed.usedOcr ? "ocr" : parsed.sourceFormat === "pdf" ? "pdf-text" : "ocr",
    steps: [
      { id: "upload", label: "Upload", done: true },
      { id: "extract", label: "Extract", done: true },
      { id: "preview", label: "Preview", done: true },
      { id: "review", label: "Review", done: false },
      { id: "confirm", label: "Confirm", done: false },
    ],
  };
}

export async function extractIntake(input, fileName = "document", { ocrPdf = defaultPdfOcr, ocrImageFile = ocrImage } = {}) {
  const buf = asBuffer(input);
  check(buf && buf.length > 0, "Choose a PDF, PNG, or JPEG file.");
  const kind = detectIntakeKind(buf, fileName);
  check(kind, "Choose a PDF, PNG, or JPEG file.");

  if (kind === "pdf") {
    check(buf.length <= PDF_LIMITS.maxBytes, "PDF must be 20 MB or smaller.");
    const parsed = await readPdf(buf, fileName, { ocr: ocrPdf });
    return previewFromParsed(parsed, fileName);
  }

  check(buf.length <= IMAGE_LIMITS.maxBytes, "Image must be 20 MB or smaller.");
  const caps = await ocrCapabilities();
  if (!caps.imageOcr && ocrImageFile === ocrImage) {
    throw Object.assign(
      new Error(`OCR cannot run in this environment. Missing: ${caps.missing.filter((item) => /tesseract/.test(item)).join("; ") || "tesseract (install tesseract-ocr)"}.`),
      { status: 400, ocrRequired: true, ocrUnavailable: true },
    );
  }
  const imageName = kind === "png" ? "scan.png" : "scan.jpg";
  const text = await ocrImageFile(buf, imageName);
  const fallbackTitle = String(fileName || "Imported image").replace(/\.(png|jpe?g)$/i, "").trim() || "Imported image";
  const { title, clauses } = classifyLinesToClauses(String(text).split(/\r?\n+/), fallbackTitle);
  check(clauses.length > 0, "No readable paragraphs found in this image.");
  return previewFromParsed(
    {
      title,
      clauses,
      warnings: [`Extracted ${clauses.length} paragraphs via OCR from image ${fileName}. Verify text before accepting.`],
      sourceFormat: kind === "png" ? "png" : "jpeg",
      pageCount: 1,
      usedOcr: true,
    },
    fileName,
  );
}

export function confirmedIntakeDoc(body) {
  const title = typeof body?.title === "string" ? body.title.trim() : "";
  check(title && title.length <= 500, "Enter a document name.");
  check(Array.isArray(body?.clauses) && body.clauses.length > 0 && body.clauses.length <= 3000, "Use a document with 1–3000 paragraphs.");
  const clauses = body.clauses.map((clause, index) => {
    const text = typeof clause?.text === "string" ? clause.text.trim() : "";
    check(text, `Paragraph ${index + 1} is empty.`);
    check(text.length <= 100000, "A paragraph is too long.");
    const kind = ["title", "heading", "p"].includes(clause?.kind) ? clause.kind : "p";
    const id = typeof clause?.id === "string" && clause.id.trim() ? clause.id.trim().slice(0, 200) : `p${index + 1}`;
    return { id, kind, text };
  });
  const ids = new Set();
  for (const clause of clauses) {
    check(!ids.has(clause.id), "Duplicate or missing identifier");
    ids.add(clause.id);
  }
  return {
    title,
    clauses,
    changes: [],
    comments: [],
    warnings: Array.isArray(body.warnings) ? body.warnings.filter((item) => typeof item === "string").slice(0, 20) : [],
    sourceFormat: typeof body.sourceFormat === "string" ? body.sourceFormat : "pdf",
  };
}
