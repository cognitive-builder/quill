import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { extractIntake, confirmedIntakeDoc } from "../src/domain/intake.js";
import { ocrCapabilities } from "../src/domain/ocr.js";
import { createHandler } from "../src/server/server.js";

function buildPdf(content) {
  const raw = Buffer.from(content, "latin1");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${raw.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const bufs = [Buffer.from("%PDF-1.4\n", "latin1")];
  objects.forEach((obj, idx) => {
    bufs.push(Buffer.from(`${idx + 1} 0 obj\n${obj}\nendobj\n`, "latin1"));
  });
  bufs.push(Buffer.from(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n%%EOF\n`, "latin1"));
  return Buffer.concat(bufs);
}

function jpegSize(buf) {
  let i = 2;
  while (i < buf.length) {
    if (buf[i] !== 0xff) break;
    const marker = buf[i + 1];
    const len = buf.readUInt16BE(i + 2);
    if (marker >= 0xc0 && marker <= 0xc3) {
      return { height: buf.readUInt16BE(i + 5), width: buf.readUInt16BE(i + 7) };
    }
    i += 2 + len;
  }
  throw new Error("JPEG size not found");
}

function jpegPdf(jpeg) {
  const { width, height } = jpegSize(jpeg);
  const draw = Buffer.from(`q ${width} 0 0 ${height} 0 0 cm /Im0 Do Q`, "latin1");
  const objects = [
    Buffer.from("<< /Type /Catalog /Pages 2 0 R >>", "latin1"),
    Buffer.from("<< /Type /Pages /Kids [3 0 R] /Count 1 >>", "latin1"),
    Buffer.from(
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${width} ${height}] /Contents 4 0 R /Resources << /XObject << /Im0 5 0 R >> >> >>`,
      "latin1",
    ),
    Buffer.concat([
      Buffer.from(`<< /Length ${draw.length} >>\nstream\n`, "latin1"),
      draw,
      Buffer.from("\nendstream", "latin1"),
    ]),
    Buffer.concat([
      Buffer.from(
        `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
        "latin1",
      ),
      jpeg,
      Buffer.from("\nendstream", "latin1"),
    ]),
  ];
  const bufs = [Buffer.from("%PDF-1.4\n", "latin1")];
  objects.forEach((obj, idx) => {
    bufs.push(Buffer.from(`${idx + 1} 0 obj\n`, "latin1"));
    bufs.push(obj);
    bufs.push(Buffer.from("\nendobj\n", "latin1"));
  });
  bufs.push(Buffer.from(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n%%EOF\n`, "latin1"));
  return Buffer.concat(bufs);
}

function rasterize(pdf, format) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quill-raster-"));
  const pdfPath = path.join(dir, "in.pdf");
  fs.writeFileSync(pdfPath, pdf);
  const prefix = path.join(dir, "page");
  execFileSync("pdftoppm", [format === "png" ? "-png" : "-jpeg", "-r", "200", pdfPath, prefix]);
  const file = fs.readdirSync(dir).find((name) => name.startsWith("page"));
  const bytes = fs.readFileSync(path.join(dir, file));
  fs.rmSync(dir, { recursive: true, force: true });
  return bytes;
}

const TEXT_PDF = buildPdf(
  [
    "BT",
    "/F1 18 Tf",
    "72 720 Td",
    "(SERVICES ORDER FORM) Tj",
    "0 -28 Td",
    "(1. Fees) Tj",
    "0 -22 Td",
    "(Annual fee is USD 75,000 payable Net 30.) Tj",
    "ET",
  ].join("\n"),
);

function options(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-intake-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode: false,
  };
}

async function serve(t, config) {
  const handler = createHandler(config);
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const call = async (route, body, status = 200) => {
    const res = await fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json" },
      body: body && JSON.stringify(body),
    });
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  return { call };
}

test("extractIntake reads embedded PDF text without creating a matter payload side effect", async () => {
  const preview = await extractIntake(TEXT_PDF, "Order_Form.pdf");
  assert.equal(preview.method, "pdf-text");
  assert.equal(preview.usedOcr, false);
  assert.equal(preview.title, "SERVICES ORDER FORM");
  assert.ok(preview.clauses.some((clause) => /USD 75,000/.test(clause.text)));
  assert.equal(preview.steps.length, 5);
});

test("confirmedIntakeDoc keeps reviewer edits and rejects empty paragraphs", () => {
  const doc = confirmedIntakeDoc({
    title: "Reviewed order",
    clauses: [
      { id: "title", kind: "title", text: "Reviewed order" },
      { id: "p1", kind: "p", text: "Annual fee is USD 75,000 payable Net 30." },
    ],
  });
  assert.equal(doc.title, "Reviewed order");
  assert.throws(() => confirmedIntakeDoc({ title: "Bad", clauses: [{ id: "p1", kind: "p", text: "  " }] }), /empty/);
});

test("OCR extracts PNG, JPEG, and scanned PDF text when local tools are installed", async (t) => {
  const caps = await ocrCapabilities();
  if (!caps.scannedPdfOcr) {
    t.skip(`OCR tools missing: ${caps.missing.join(", ")}`);
    return;
  }
  const png = rasterize(TEXT_PDF, "png");
  const jpeg = rasterize(TEXT_PDF, "jpeg");
  const scanned = jpegPdf(jpeg);

  const pngPreview = await extractIntake(png, "Order_Form.png");
  assert.equal(pngPreview.usedOcr, true);
  assert.match(pngPreview.clauses.map((clause) => clause.text).join(" "), /SERVICES ORDER FORM|USD 75,000|Net 30/i);

  const jpegPreview = await extractIntake(jpeg, "Order_Form.jpg");
  assert.equal(jpegPreview.usedOcr, true);
  assert.match(jpegPreview.clauses.map((clause) => clause.text).join(" "), /SERVICES ORDER FORM|USD 75,000|Net 30/i);

  const scannedPreview = await extractIntake(scanned, "Scanned_Order.pdf");
  assert.equal(scannedPreview.usedOcr, true);
  assert.match(scannedPreview.clauses.map((clause) => clause.text).join(" "), /SERVICES ORDER FORM|USD 75,000|Net 30/i);
});

test("HTTP extract-intake returns a preview and confirm-intake opens the matter", async (t) => {
  const { call } = await serve(t, options(t));
  const before = await call("list");
  const preview = await call("extract-intake", {
    name: "Order_Form.pdf",
    dataBase64: TEXT_PDF.toString("base64"),
  });
  assert.equal(preview.title, "SERVICES ORDER FORM");
  const mid = await call("list");
  assert.equal(mid.length, before.length, "preview must not create a matter");

  const confirmed = await call("confirm-intake", {
    name: preview.fileName,
    title: preview.title,
    clauses: preview.clauses,
    warnings: preview.warnings,
    sourceFormat: preview.sourceFormat,
    author: "Alex Morgan",
  });
  assert.equal(confirmed.title, "SERVICES ORDER FORM");
  const after = await call("list");
  assert.equal(after.length, before.length + 1);
  const hygiene = await call(`hygiene?id=${encodeURIComponent(confirmed.id)}`);
  assert.equal(typeof hygiene.passed, "boolean");
});
