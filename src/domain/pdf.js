// Native, zero-dependency PDF text extraction for Quill intake.
// Supports uncompressed and FlateDecode content streams, literal/hex PDF strings,
// basic ToUnicode CMaps, heading/paragraph segmentation, and scanned-PDF detection
// with a pluggable OCR hook.

import { inflateRawSync, inflateSync } from "node:zlib";

export const PDF_LIMITS = {
  maxBytes: 20 * 1024 * 1024,
  maxParagraphs: 3000,
  maxCharsPerParagraph: 100000,
};

function check(ok, message) {
  if (!ok) throw Object.assign(new Error(message), { status: 400 });
}

function decodePdfLiteral(raw) {
  let out = "";
  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (ch !== "\\") {
      out += ch;
      continue;
    }
    i++;
    if (i >= raw.length) break;
    const next = raw[i];
    if (next === "n") out += "\n";
    else if (next === "r") out += "\r";
    else if (next === "t") out += "\t";
    else if (next === "b") out += "\b";
    else if (next === "f") out += "\f";
    else if (next === "(" || next === ")" || next === "\\") out += next;
    else if (next === "\r" || next === "\n") {
      if (next === "\r" && raw[i + 1] === "\n") i++;
    } else if (/[0-7]/.test(next)) {
      let oct = next;
      if (/[0-7]/.test(raw[i + 1] || "")) oct += raw[++i];
      if (/[0-7]/.test(raw[i + 1] || "")) oct += raw[++i];
      out += String.fromCharCode(parseInt(oct, 8));
    } else {
      out += next;
    }
  }
  return out;
}

function decodeHexString(hex, cmap) {
  const clean = hex.replace(/\s+/g, "");
  const padded = clean.length % 2 === 1 ? clean + "0" : clean;
  if (cmap && cmap.size > 0) {
    // Try 4-hex-digit (2-byte CID) then 2-hex-digit lookups
    let mapped = "";
    let matched = false;
    for (let i = 0; i < padded.length; ) {
      const k4 = padded.slice(i, i + 4).toUpperCase();
      const k2 = padded.slice(i, i + 2).toUpperCase();
      if (k4.length === 4 && cmap.has(k4)) {
        mapped += cmap.get(k4);
        matched = true;
        i += 4;
      } else if (cmap.has(k2)) {
        mapped += cmap.get(k2);
        matched = true;
        i += 2;
      } else {
        mapped += String.fromCharCode(parseInt(k2, 16));
        i += 2;
      }
    }
    if (matched) return mapped;
  }
  // Handle UTF-16BE BOM (FEFF)
  if (/^FEFF/i.test(padded)) {
    let out = "";
    for (let i = 4; i + 3 < padded.length; i += 4) {
      out += String.fromCharCode(parseInt(padded.slice(i, i + 4), 16));
    }
    return out;
  }
  let out = "";
  for (let i = 0; i < padded.length; i += 2) {
    const code = parseInt(padded.slice(i, i + 2), 16);
    if (code >= 32 || code === 9 || code === 10 || code === 13) out += String.fromCharCode(code);
  }
  return out;
}

function decodeUnicodeHex(hex) {
  let out = "";
  for (let i = 0; i + 3 < hex.length; i += 4) {
    out += String.fromCharCode(parseInt(hex.slice(i, i + 4), 16));
  }
  return out || (hex.length === 2 ? String.fromCharCode(parseInt(hex, 16)) : "");
}

function parseToUnicodeCMap(text, cmap) {
  const bfchar = /beginbfchar([\s\S]*?)endbfchar/g;
  for (const m of text.matchAll(bfchar)) {
    const pairs = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    for (const p of m[1].matchAll(pairs)) {
      cmap.set(p[1].toUpperCase(), decodeUnicodeHex(p[2]));
    }
  }
  const bfrange = /beginbfrange([\s\S]*?)endbfrange/g;
  for (const m of text.matchAll(bfrange)) {
    const lines = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g;
    for (const l of m[1].matchAll(lines)) {
      const start = parseInt(l[1], 16);
      const end = parseInt(l[2], 16);
      const dst = parseInt(l[3], 16);
      const width = l[1].length;
      for (let code = start; code <= end && code - start < 512; code++) {
        cmap.set(code.toString(16).toUpperCase().padStart(width, "0"), String.fromCharCode(dst + (code - start)));
      }
    }
  }
}

function extractStreams(buf) {
  const raw = buf.toString("latin1");
  const streams = [];
  const objRe = /<<([\s\S]*?)>>\s*stream\r?\n/g;
  for (const match of raw.matchAll(objRe)) {
    const dict = match[1];
    const start = match.index + match[0].length;
    const end = raw.indexOf("endstream", start);
    if (end === -1) continue;
    let slice = buf.subarray(start, end);
    // Trim trailing CR/LF before endstream
    while (slice.length > 0 && (slice[slice.length - 1] === 10 || slice[slice.length - 1] === 13)) {
      slice = slice.subarray(0, slice.length - 1);
    }
    let decoded = null;
    if (/\/FlateDecode\b/.test(dict)) {
      try {
        decoded = inflateSync(slice).toString("latin1");
      } catch {
        try {
          decoded = inflateRawSync(slice).toString("latin1");
        } catch {
          decoded = null;
        }
      }
    } else if (!/\/Filter\b/.test(dict)) {
      decoded = slice.toString("latin1");
    }
    if (decoded) streams.push({ dict, text: decoded });
  }
  return streams;
}

function readBalancedLiteral(src, openIdx) {
  let depth = 0;
  let content = "";
  for (let i = openIdx; i < src.length; i++) {
    const ch = src[i];
    if (ch === "\\" && i + 1 < src.length) {
      content += ch + src[i + 1];
      i++;
      continue;
    }
    if (ch === "(") {
      if (depth > 0) content += ch;
      depth++;
    } else if (ch === ")") {
      depth--;
      if (depth === 0) return { text: decodePdfLiteral(content), end: i + 1 };
      content += ch;
    } else {
      content += ch;
    }
  }
  return { text: decodePdfLiteral(content), end: src.length };
}

function extractTextFromContentStream(streamText, cmap) {
  const lines = [];
  const btRe = /\bBT\b([\s\S]*?)\bET\b/g;
  for (const block of streamText.matchAll(btRe)) {
    const body = block[1];
    let current = "";
    const flush = () => {
      const clean = current.replace(/\s+/g, " ").trim();
      if (clean) lines.push(clean);
      current = "";
    };
    let i = 0;
    while (i < body.length) {
      const ch = body[i];
      if (ch === "(") {
        const lit = readBalancedLiteral(body, i);
        i = lit.end;
        const after = body.slice(i, i + 8).trimStart();
        if (/^(Tj|'|\")/.test(after)) {
          if (after.startsWith("'") || after.startsWith('"')) flush();
          current += lit.text;
        }
        continue;
      }
      if (ch === "<" && body[i + 1] !== "<") {
        const close = body.indexOf(">", i + 1);
        if (close !== -1) {
          const hex = body.slice(i + 1, close);
          i = close + 1;
          const after = body.slice(i, i + 8).trimStart();
          if (/^(Tj|'|\")/.test(after)) {
            if (after.startsWith("'") || after.startsWith('"')) flush();
            current += decodeHexString(hex, cmap);
          }
          continue;
        }
      }
      if (ch === "[") {
        let j = i + 1;
        let segment = "";
        while (j < body.length && body[j] !== "]") {
          if (body[j] === "(") {
            const lit = readBalancedLiteral(body, j);
            segment += lit.text;
            j = lit.end;
          } else if (body[j] === "<" && body[j + 1] !== "<") {
            const close = body.indexOf(">", j + 1);
            if (close === -1) break;
            segment += decodeHexString(body.slice(j + 1, close), cmap);
            j = close + 1;
          } else if (/[-0-9.]/.test(body[j])) {
            const numMatch = body.slice(j).match(/^-?\d+(?:\.\d+)?/);
            if (numMatch) {
              const kern = Number(numMatch[0]);
              if (kern <= -120 && !segment.endsWith(" ")) segment += " ";
              j += numMatch[0].length;
            } else {
              j++;
            }
          } else {
            j++;
          }
        }
        i = j + 1;
        const after = body.slice(i, i + 8).trimStart();
        if (/^TJ\b/.test(after)) current += segment;
        continue;
      }
      // Line-break operators inside BT..ET
      const opMatch = body.slice(i).match(/^(?:(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(?:Td|TD)\b|T\*)/);
      if (opMatch) {
        const dy = opMatch[2] != null ? Number(opMatch[2]) : -12;
        if (Math.abs(dy) >= 6 || opMatch[0] === "T*") flush();
        i += opMatch[0].length;
        continue;
      }
      i++;
    }
    flush();
  }
  return lines;
}

export function classifyLinesToClauses(lines, fallbackTitle) {
  const cleaned = lines
    .map((l) => l.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  if (!cleaned.length) return { title: fallbackTitle, clauses: [] };

  const headingRe =
    /^(?:(?:Section|Article|Clause|Exhibit|Schedule|Appendix|Annex)\s+[A-Z0-9]+|\d+(?:\.\d+)*[.)]\s+[A-Z][^\n]{1,75}$)/i;
  const clauses = [];
  let title = fallbackTitle;
  let startIndex = 0;

  if (cleaned[0].length <= 100 && !/[.;]$/.test(cleaned[0])) {
    title = cleaned[0];
    clauses.push({ id: "title", kind: "title", text: title });
    startIndex = 1;
  } else {
    clauses.push({ id: "title", kind: "title", text: title });
  }

  let paragraphBuffer = "";
  let pCount = 0;
  let hCount = 0;
  const flushParagraph = () => {
    const text = paragraphBuffer.trim();
    if (!text) return;
    pCount++;
    clauses.push({
      id: `p${pCount}`,
      kind: "p",
      text: text.slice(0, PDF_LIMITS.maxCharsPerParagraph),
    });
    paragraphBuffer = "";
  };

  for (let idx = startIndex; idx < cleaned.length; idx++) {
    const line = cleaned[idx];
    const isShortHeading =
      line.length <= 85 &&
      (headingRe.test(line) || (/^[A-Z0-9\s.&,-]{3,60}$/.test(line) && !/[.;:]$/.test(line)));
    if (isShortHeading) {
      flushParagraph();
      hCount++;
      clauses.push({ id: `h${hCount}`, kind: "heading", text: line });
      continue;
    }
    if (!paragraphBuffer) {
      paragraphBuffer = line;
    } else if (/[.!?:”"]$/.test(paragraphBuffer) && /^[A-Z0-9(“"]/.test(line) && paragraphBuffer.length > 90) {
      flushParagraph();
      paragraphBuffer = line;
    } else {
      paragraphBuffer += " " + line;
    }
  }
  flushParagraph();

  return { title, clauses: clauses.slice(0, PDF_LIMITS.maxParagraphs) };
}

export async function readPdf(input, fileName = "document.pdf", { ocr } = {}) {
  const buf = Buffer.isBuffer(input)
    ? input
    : input instanceof ArrayBuffer
      ? Buffer.from(input)
      : ArrayBuffer.isView(input)
        ? Buffer.from(input.buffer, input.byteOffset, input.byteLength)
        : null;
  check(buf && buf.length > 0, "Choose a PDF file.");
  check(buf.length <= PDF_LIMITS.maxBytes, "PDF must be 20 MB or smaller.");
  const header = buf.subarray(0, 1024).toString("latin1");
  check(header.includes("%PDF-"), "Choose a valid PDF file.");
  check(!/\/Encrypt\b/.test(buf.toString("latin1")), "Encrypted or password-protected PDFs are not supported.");

  const rawLatin = buf.toString("latin1");
  const pageCount = Math.max(1, (rawLatin.match(/\/Type\s*\/Page\b(?!s)/g) || []).length);
  const streams = extractStreams(buf);

  const cmap = new Map();
  for (const s of streams) {
    if (s.text.includes("beginbfchar") || s.text.includes("beginbfrange")) {
      parseToUnicodeCMap(s.text, cmap);
    }
  }

  const lines = [];
  for (const s of streams) {
    if (s.text.includes("BT") && s.text.includes("ET")) {
      lines.push(...extractTextFromContentStream(s.text, cmap));
    }
  }

  const fallbackTitle = String(fileName || "Imported PDF")
    .replace(/\.pdf$/i, "")
    .trim() || "Imported PDF";

  let usedOcr = false;
  let finalLines = lines;
  if (finalLines.join(" ").trim().length < 20) {
    if (typeof ocr === "function") {
      const ocrText = await ocr(buf, fileName);
      if (typeof ocrText === "string" && ocrText.trim()) {
        finalLines = ocrText.split(/\r?\n+/);
        usedOcr = true;
      }
    }
  }

  if (finalLines.join(" ").trim().length < 10) {
    const err = Object.assign(
      new Error(
        "No embedded text found in this PDF. It appears to be scanned images—run OCR or upload a text-based PDF or DOCX.",
      ),
      { status: 400, ocrRequired: true, pageCount },
    );
    throw err;
  }

  const { title, clauses } = classifyLinesToClauses(finalLines, fallbackTitle);
  check(clauses.length > 0, "No readable paragraphs found in this PDF.");

  return {
    title,
    clauses,
    changes: [],
    comments: [],
    warnings: usedOcr
      ? [`Extracted ${clauses.length} paragraphs via OCR from ${pageCount} PDF page(s). Verify text before accepting.`]
      : [`Imported ${clauses.length} paragraphs from ${pageCount} PDF page(s). Export uses clean DOCX format.`],
    sourceFormat: "pdf",
    pageCount,
    usedOcr,
  };
}
