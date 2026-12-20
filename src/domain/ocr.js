// Optional local OCR for scanned PDFs and PNG/JPEG images.
// Uses system Tesseract and Poppler when they are installed. No network calls.

import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const OCR_TIMEOUT_MS = 45_000;
const MAX_OCR_PAGES = 30;

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

async function commandWorks(command, args) {
  try {
    await execFileAsync(command, args, { timeout: 5_000 });
    return true;
  } catch (error) {
    return error?.code !== "ENOENT";
  }
}

export async function ocrCapabilities() {
  const [tesseract, pdftoppm] = await Promise.all([
    commandWorks("tesseract", ["--version"]),
    commandWorks("pdftoppm", ["-v"]),
  ]);
  const missing = [];
  if (!tesseract) missing.push("tesseract (package tesseract-ocr)");
  if (!pdftoppm) missing.push("pdftoppm (package poppler-utils)");
  return {
    tesseract,
    pdftoppm,
    imageOcr: tesseract,
    scannedPdfOcr: tesseract && pdftoppm,
    missing,
  };
}

function missingMessage(caps, { needPdfRaster = false } = {}) {
  const missing = [];
  if (!caps.tesseract) missing.push("tesseract (install tesseract-ocr)");
  if (needPdfRaster && !caps.pdftoppm) missing.push("pdftoppm (install poppler-utils)");
  return `OCR cannot run in this environment. Missing: ${missing.join("; ")}.`;
}

async function withTempDir(work) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "quill-ocr-"));
  try {
    return await work(dir);
  } finally {
    await fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

async function tesseractFile(file) {
  const { stdout } = await execFileAsync("tesseract", [file, "stdout", "--psm", "6"], {
    timeout: OCR_TIMEOUT_MS,
    maxBuffer: 8 * 1024 * 1024,
  });
  return String(stdout || "");
}

export async function ocrImage(input, fileName = "scan.png") {
  const caps = await ocrCapabilities();
  if (!caps.imageOcr) {
    throw Object.assign(new Error(missingMessage(caps)), { status: 400, ocrRequired: true, ocrUnavailable: true });
  }
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  check(buf.length > 0, "Choose a PNG or JPEG image.");
  const ext = /\.png$/i.test(fileName) ? ".png" : ".jpg";
  return withTempDir(async (dir) => {
    const file = path.join(dir, `scan${ext}`);
    await fs.writeFile(file, buf);
    const text = await tesseractFile(file);
    check(text.trim().length >= 10, "OCR found no readable text in this image.");
    return text;
  });
}

export async function ocrPdf(input) {
  const caps = await ocrCapabilities();
  if (!caps.scannedPdfOcr) {
    throw Object.assign(new Error(missingMessage(caps, { needPdfRaster: true })), {
      status: 400,
      ocrRequired: true,
      ocrUnavailable: true,
    });
  }
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return withTempDir(async (dir) => {
    const pdfPath = path.join(dir, "scan.pdf");
    await fs.writeFile(pdfPath, buf);
    const prefix = path.join(dir, "page");
    await execFileAsync("pdftoppm", ["-png", "-r", "200", pdfPath, prefix], {
      timeout: OCR_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
    });
    const pages = (await fs.readdir(dir))
      .filter((name) => /^page-\d+\.png$/i.test(name))
      .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }));
    check(pages.length > 0, "Could not rasterize this scanned PDF for OCR.");
    check(pages.length <= MAX_OCR_PAGES, `OCR supports up to ${MAX_OCR_PAGES} scanned pages.`);
    const parts = [];
    for (const page of pages) {
      parts.push(await tesseractFile(path.join(dir, page)));
    }
    const text = parts.join("\n\n");
    check(text.trim().length >= 10, "OCR found no readable text in this scanned PDF.");
    return text;
  });
}

export async function defaultPdfOcr(buf, fileName) {
  void fileName;
  return ocrPdf(buf);
}
