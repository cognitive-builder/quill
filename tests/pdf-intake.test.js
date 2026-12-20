import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { deflateSync } from "node:zlib";
import { once } from "node:events";
import { readPdf } from "../src/domain/pdf.js";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";

function buildPdf(streams, { compress = false, encrypt = false } = {}) {
  const parts = ["%PDF-1.4\n"];
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${streams.map((_, i) => `${3 + i * 2} 0 R`).join(" ")}] /Count ${streams.length} >>`,
  ];
  streams.forEach((content, i) => {
    const pageObjNum = 3 + i * 2;
    const contentObjNum = pageObjNum + 1;
    objects.push(`<< /Type /Page /Parent 2 0 R /Contents ${contentObjNum} 0 R >>`);
    const raw = Buffer.from(content, "latin1");
    if (compress) {
      const zipped = deflateSync(raw);
      objects.push(
        Buffer.concat([
          Buffer.from(`<< /Length ${zipped.length} /Filter /FlateDecode >>\nstream\n`, "latin1"),
          zipped,
          Buffer.from("\nendstream", "latin1"),
        ]),
      );
    } else {
      objects.push(`<< /Length ${raw.length} >>\nstream\n${content}\nendstream`);
    }
  });
  const bufs = [Buffer.from(parts[0], "latin1")];
  objects.forEach((obj, idx) => {
    bufs.push(Buffer.from(`${idx + 1} 0 obj\n`, "latin1"));
    bufs.push(Buffer.isBuffer(obj) ? obj : Buffer.from(obj, "latin1"));
    bufs.push(Buffer.from("\nendobj\n", "latin1"));
  });
  bufs.push(
    Buffer.from(
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${encrypt ? "/Encrypt 99 0 R " : ""}>>\n%%EOF\n`,
      "latin1",
    ),
  );
  return Buffer.concat(bufs);
}

function options(t, protectedMode = false) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quill-pdf-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return {
    folder: path.join(root, "workspace"),
    keyFile: path.join(root, "keys", "workspace.key"),
    protectedMode,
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
  const request = (route, cookie, body) =>
    fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        ...(cookie && { cookie }),
      },
      body: body && JSON.stringify(body),
    });
  const call = async (route, body, status = 200, cookie) => {
    const res = await request(route, cookie, body);
    const data = await res.json();
    assert.equal(res.status, status, data.error || route);
    return data;
  };
  const login = async (user) => {
    const res = await request("login", null, user);
    assert.equal(res.status, 200);
    return res.headers.get("set-cookie")?.split(";")[0];
  };
  return { call, login };
}

test("readPdf extracts headings and paragraphs from uncompressed and FlateDecode-compressed PDFs", async () => {
  const page1 = [
    "BT",
    "/F1 14 Tf",
    "72 720 Td",
    "(MASTER SERVICES AGREEMENT) Tj",
    "0 -24 Td",
    "(1. Payment Terms) Tj",
    "0 -18 Td",
    "[(Client shall pay all ) -10 (undisputed invoices within thirty \\(30\\) days.)] TJ",
    "0 -24 Td",
    "(2. Limitation of Liability) Tj",
    "0 -18 Td",
    "(Each party's aggregate liability shall not exceed twelve months of fees.) Tj",
    "ET",
  ].join("\n");

  for (const compress of [false, true]) {
    const pdf = buildPdf([page1], { compress });
    const parsed = await readPdf(pdf, "Vendor_MSA.pdf");
    assert.equal(parsed.sourceFormat, "pdf");
    assert.equal(parsed.pageCount, 1);
    assert.equal(parsed.title, "MASTER SERVICES AGREEMENT");
    assert.equal(parsed.clauses[0].kind, "title");
    assert.ok(parsed.clauses.some((c) => c.kind === "heading" && /1\. Payment Terms/.test(c.text)));
    assert.ok(parsed.clauses.some((c) => /thirty \(30\) days/.test(c.text)));
    assert.ok(parsed.clauses.some((c) => /twelve months of fees/.test(c.text)));
  }
});

test("readPdf detects scanned PDFs, supports custom OCR provider, and rejects encrypted or invalid files", async () => {
  const blankPdf = buildPdf(["q 100 0 0 100 0 0 cm /Im0 Do Q"]);
  await assert.rejects(
    () => readPdf(blankPdf, "Scanned.pdf"),
    (err) => err.ocrRequired === true && /scanned/i.test(err.message),
  );

  const ocrDoc = await readPdf(blankPdf, "Scanned.pdf", {
    ocr: async () => "MUTUAL NDA\n\n1. Confidentiality\nEach party shall keep Confidential Information secret for three years.",
  });
  assert.equal(ocrDoc.usedOcr, true);
  assert.equal(ocrDoc.title, "MUTUAL NDA");
  assert.ok(ocrDoc.clauses.some((c) => /three years/.test(c.text)));

  const encrypted = buildPdf(["BT (Secret) Tj ET"], { encrypt: true });
  await assert.rejects(() => readPdf(encrypted, "Encrypted.pdf"), /Encrypted or password-protected PDFs/);

  await assert.rejects(() => readPdf(Buffer.from("not a pdf"), "bad.pdf"), /valid PDF/);
});

test("HTTP POST /api/import-pdf imports a PDF review and enforces reviewer/owner access", async (t) => {
  const cfg = options(t, true);
  const ownerUser = { name: "Alex Owner", username: "alex", password: "long test passphrase" };
  await Workspace.init(cfg, ownerUser);
  const { call, login } = await serve(t, cfg);
  const owner = await login(ownerUser);
  await call(
    "access",
    {
      type: "add",
      name: "Morgan Viewer",
      username: "morgan",
      role: "viewer",
      password: "viewer test passphrase",
    },
    200,
    owner,
  );
  const viewer = await login({ username: "morgan", password: "viewer test passphrase" });
  const pdf = buildPdf(
    [
      "BT /F1 12 Tf 72 720 Td (SERVICES ORDER FORM) Tj 0 -20 Td (1. Fees) Tj 0 -16 Td (Annual fee is USD 75,000 payable Net 30.) Tj ET",
    ],
    { compress: true },
  );
  const payload = { name: "Order_Form.pdf", dataBase64: pdf.toString("base64") };

  await call("import-pdf", payload, 403, viewer);

  const imported = await call("import-pdf", payload, 200, owner);
  assert.equal(imported.title, "SERVICES ORDER FORM");
  assert.ok(imported.clauses.some((c) => /USD 75,000/.test(c.text)));

  // Imported review persists and loads cleanly via /api/doc
  const reloaded = await call(`doc?id=${encodeURIComponent(imported.id)}`, undefined, 200, owner);
  assert.equal(reloaded.title, "SERVICES ORDER FORM");
});
