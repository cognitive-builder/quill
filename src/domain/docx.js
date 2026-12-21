import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { diffWords, diffWordsWithSpace } from "diff";
import { PRIVILEGE_HEADER } from "./privilege.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const STRICT = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const W14 = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const PKG = "http://schemas.openxmlformats.org/package/2006/relationships";
const DC = "http://purl.org/dc/elements/1.1/";
const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const MB = 1024 * 1024;
const tooLarge = () => new Error("This DOCX is too large or complex. Please import a shorter document.");
const invalid = () =>
  new Error("Cannot read this DOCX. Please save it as an unencrypted Word document (.docx).");

// Only inflate known text parts. Bound actual output, not just sizes declared
// by the archive; never resolve links, load embedded content or evaluate fields.
export async function openParts(bytes) {
  if (!bytes?.byteLength) throw invalid();
  if (bytes.byteLength > 20 * MB) throw tooLarge();
  // Bound the number of ZIP central-directory records before JSZip allocates
  // entries. The end-of-directory count alone need not match the archive.
  const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let records = 0;
  for (let i = data.indexOf(0x50); i !== -1; i = data.indexOf(0x50, i + 1)) {
    if (data[i + 1] === 0x4b && data[i + 2] === 1 && data[i + 3] === 2 && ++records > 2000) {
      throw tooLarge();
    }
  }
  let zip;
  try {
    zip = await JSZip.loadAsync(data);
  } catch {
    throw invalid();
  }
  let remaining = 12 * MB;
  const part = async (path, asText = false) => {
    const entry = zip.file(path);
    if (!entry) return null;
    const raw = await new Promise((resolve, reject) => {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      const chunks = [];
      const stream = entry.internalStream("uint8array");
      stream
        .on("data", (chunk) => {
          remaining -= chunk.length;
          if (remaining < 0) {
            stream.pause();
            reject(tooLarge());
            return;
          }
          try {
            chunks.push(decoder.decode(chunk, { stream: true }));
          } catch {
            stream.pause();
            reject(invalid());
          }
        })
        .on("error", () => reject(invalid()))
        .on("end", () => {
          try {
            resolve(chunks.join("") + decoder.decode());
          } catch {
            reject(invalid());
          }
        })
        .resume();
    });
    if (/<!\s*(?:DOCTYPE|ENTITY)\b/i.test(raw)) throw invalid();
    let tags = 0;
    for (let i = raw.indexOf("<"); i !== -1; i = raw.indexOf("<", i + 1)) {
      if (++tags > 180000) throw tooLarge();
    }
    if (asText) return raw;
    try {
      return new DOMParser({
        locator: false,
        onError: () => {
          throw invalid();
        },
      }).parseFromString(raw, "application/xml").documentElement;
    } catch {
      throw invalid();
    }
  };
  part.names = Object.keys(zip.files);
  part.hasExtras =
    records !== part.names.length ||
    !!zip.comment ||
    part.names.some((name) => {
      const entry = zip.files[name];
      return entry.comment || entry.unsafeOriginalName !== name;
    });
  return part;
}

function word(node) {
  return node?.namespaceURI === W || node?.namespaceURI === STRICT;
}

function attr(node, name, ns = node?.namespaceURI) {
  return node?.getAttributeNS(ns, name) ?? "";
}

function* children(node, name) {
  for (let el = node?.firstChild; el; el = el.nextSibling) {
    if (el.nodeType === 1 && (!name || (word(el) && el.localName === name))) yield el;
  }
}

const child = (node, name) => children(node, name).next().value;
const val = (node, name) => attr(child(node, name), "val");

// Flatten tables and content controls in reading order. A paragraph is a
// single clause, including runs nested inside links, fields and smart tags.
function* paragraphs(node, pending, depth = 0) {
  if (depth > 80) throw tooLarge();
  for (const el of children(node)) {
    if (!word(el)) continue;
    if (el.localName === "p") yield el;
    else if (el.localName === "commentRangeStart") pending?.push(attr(el, "id"));
    else yield* paragraphs(el, pending, depth + 1);
  }
}

function paragraphText(p) {
  const before = [],
    after = [],
    anchors = [],
    authors = new Set();
  const revisions = [];
  function visit(node, original, revised, depth) {
    if (depth > 80) throw tooLarge();
    for (const el of children(node)) {
      if (!word(el)) continue;
      const name = el.localName;
      if (["pPr", "rPr", "drawing", "pict", "object", "p"].includes(name)) continue;
      if (name === "commentRangeStart" || name === "commentReference" || name === "commentRangeEnd") {
        anchors.push(attr(el, "id"));
        continue;
      }
      const added = name === "ins" || name === "moveTo";
      const removed = name === "del" || name === "moveFrom";
      if (added || removed) {
        revisions.push(el);
        const author = attr(el, "author").trim().slice(0, 255);
        if (author) authors.add(author);
        visit(el, original && !added, revised && !removed, depth + 1);
        continue;
      }
      let text;
      switch (name) {
        case "t":
        case "delText":
          text = el.textContent;
          break;
        case "tab":
        case "ptab":
          text = "\t";
          break;
        case "br":
        case "cr":
          text = "\n";
          break;
        case "noBreakHyphen":
          text = "\u2011";
          break;
        case "softHyphen":
          text = "\u00ad";
          break;
        default:
          visit(el, original, revised, depth + 1);
          continue;
      }
      if (original) before.push(text);
      if (revised && name !== "delText") after.push(text);
    }
  }
  visit(p, true, true, 0);
  return {
    before: before.join(""),
    after: after.join(""),
    anchors,
    revisions,
    author: [...authors].join(", ").slice(0, 255),
  };
}

function styleKind(props, styles) {
  const id = val(props, "pStyle");
  const style = styles.get(id);
  const name = val(style, "name");
  if (/^title$/i.test(id) || /^title$/i.test(name)) return "title";
  const outline = val(props, "outlineLvl") || val(child(style, "pPr"), "outlineLvl");
  return /\bheading\s*\d*\b/i.test(`${id} ${name}`) || /^[0-8]$/.test(outline) ? "heading" : "p";
}

// Word stores list labels outside the text. Materialize common legal list
// formats so numbering survives the transition to editable plain clauses.
function listLabels(numbering, styles) {
  const abstracts = new Map(),
    lists = new Map();
  for (const def of children(numbering, "abstractNum")) {
    const levels = new Map();
    for (const level of children(def, "lvl")) levels.set(+attr(level, "ilvl"), level);
    abstracts.set(attr(def, "abstractNumId"), levels);
  }
  for (const num of children(numbering, "num")) {
    const levels = abstracts.get(val(num, "abstractNumId"));
    const overrides = new Map();
    for (const o of children(num, "lvlOverride")) overrides.set(+attr(o, "ilvl"), o);
    lists.set(attr(num, "numId"), { levels, overrides, counts: [] });
  }
  function format(n, fmt) {
    if (n > 0 && n <= 3999 && /^(upper|lower)Roman$/.test(fmt)) {
      let s = "";
      for (const [v, r] of [
        [1000, "M"],
        [900, "CM"],
        [500, "D"],
        [400, "CD"],
        [100, "C"],
        [90, "XC"],
        [50, "L"],
        [40, "XL"],
        [10, "X"],
        [9, "IX"],
        [5, "V"],
        [4, "IV"],
        [1, "I"],
      ]) {
        while (n >= v) {
          s += r;
          n -= v;
        }
      }
      return fmt === "upperRoman" ? s : s.toLowerCase();
    }
    if (n > 0 && n <= 676 && /^(upper|lower)Letter$/.test(fmt)) {
      return String.fromCharCode((fmt === "upperLetter" ? 65 : 97) + ((n - 1) % 26)).repeat(
        Math.ceil(n / 26),
      );
    }
    return String(n);
  }
  return (props) => {
    const inherited = child(child(styles.get(val(props, "pStyle")), "pPr"), "numPr");
    const direct = child(props, "numPr");
    const list = lists.get(val(direct, "numId") || val(inherited, "numId"));
    const i = Number(val(direct, "ilvl") || val(inherited, "ilvl"));
    if (!list || !Number.isInteger(i) || i < 0 || i > 8) return "";
    const { levels, overrides, counts } = list;
    const level = (j) => child(overrides.get(j), "lvl") || levels?.get(j);
    const start = (j) => Number(val(overrides.get(j), "startOverride") || val(level(j), "start") || 1);
    const current = level(i);
    if (!current) return "";
    counts.length = i + 1;
    counts[i] = counts[i] == null ? start(i) : counts[i] + 1;
    const fmt = val(current, "numFmt");
    if (fmt === "none") return "";
    if (fmt === "bullet") return "• ";
    const template = val(current, "lvlText").slice(0, 128);
    if (!template) return "";
    return (
      template.replace(/%([1-9])/g, (_, digit) => {
        const j = Number(digit) - 1;
        return format(counts[j] ?? start(j), val(level(j), "numFmt"));
      }) + (val(current, "suff") === "nothing" ? "" : " ")
    );
  };
}

function iso(value, fallback) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : fallback;
}

function readComments(root, extended, anchors) {
  const meta = new Map(),
    byPara = new Map(),
    entries = [];
  for (const ex of children(extended)) {
    if (ex.namespaceURI === W15 && ex.localName === "commentEx") meta.set(attr(ex, "paraId"), ex);
  }
  const now = new Date().toISOString();
  for (const el of children(root, "comment")) {
    if (entries.length >= 3000) throw tooLarge();
    const ps = [...paragraphs(el)];
    const paraId = attr(ps.at(-1), "paraId", W14);
    const ex = meta.get(paraId);
    const item = {
      id: `comment-${entries.length + 1}`,
      audience: "word",
      text: ps.map((p) => paragraphText(p).after).join("\n"),
      author: attr(el, "author").trim().slice(0, 255) || "Unknown author",
      createdAt: iso(attr(el, "date"), now),
    };
    const entry = {
      item,
      clauseId: anchors.get(attr(el, "id")),
      replies: [],
      parent: attr(ex, "paraIdParent"),
      resolved: /^(1|true|on)$/i.test(attr(ex, "done")),
    };
    if (paraId) byPara.set(paraId, entry);
    entries.push(entry);
  }
  const comments = [];
  for (const entry of entries) {
    let root = entry;
    for (let i = 0; i < 32 && byPara.has(root.parent); i++) root = byPara.get(root.parent);
    if (root !== entry && root.clauseId) root.replies.push(entry.item);
    else if (entry.clauseId) {
      const { item, clauseId, resolved, replies } = entry;
      comments.push({ ...item, clauseId, resolved, replies });
    }
  }
  return comments;
}

// This importer produces a reading view, not a lossless Word layout. Refuse
// to rebuild a document if that would silently discard substantive structure.
function layoutWarnings(body, styles) {
  const warnings = new Set();
  const risks = [
    [/^tbl$/, "Tables and cell layout"],
    [/^(sdt|customXml|altChunk|subDoc)$/, "Content controls or embedded documents"],
    [
      /^(drawing|pict|object|txbxContent|AlternateContent|oMath|sym)$/,
      "Graphics, symbols or embedded objects",
    ],
    [/^(footnoteReference|endnoteReference)$/, "Footnotes or endnotes"],
    [/^(fldSimple|fldChar|instrText|hyperlink)$/, "Fields or hyperlinks"],
    [/^(vanish|webHidden|specVanish)$/, "Hidden text"],
    [/^(moveFrom|moveTo)|PrChange$|^cell(Ins|Del|Merge)$/, "Moved text or formatting revisions"],
  ];
  const restricted = new WeakSet();
  const hiddenStyles = new Set();
  for (const [id, style] of styles) {
    const props = child(style, "rPr");
    if (child(props, "vanish") || child(props, "webHidden") || child(props, "specVanish"))
      hiddenStyles.add(id);
  }
  function hidden(id) {
    for (let n = 0; id && n < 32; n++) {
      if (hiddenStyles.has(id)) return true;
      id = val(styles.get(id), "basedOn");
    }
    return false;
  }
  function scan(node, depth, paragraph, protectedBlock) {
    if (depth > 80) throw tooLarge();
    for (const el of children(node)) {
      const name = el.localName;
      const risk = risks.find(([pattern]) => pattern.test(name));
      if (risk) warnings.add(`${risk[1]} require the original file in Word.`);
      const p = name === "p" ? el : paragraph;
      if (p && (risk || protectedBlock)) restricted.add(p);
      if (["pStyle", "rStyle"].includes(name) && hidden(attr(el, "val"))) {
        if (p) restricted.add(p);
        warnings.add("Hidden text styles require the original file in Word.");
      }
      if (
        (name === "sectPr" && node !== body) ||
        (name === "cols" && +attr(el, "num") > 1) ||
        (name === "br" && ["page", "column"].includes(attr(el, "type")))
      ) {
        if (p) restricted.add(p);
        warnings.add("Sections, columns or page breaks require the original layout in Word.");
      }
      if (["ins", "del"].includes(name) && node.localName !== "p" && node.localName !== "rPr") {
        warnings.add("Nested or structural revisions must be reviewed in Word.");
      }
      scan(el, depth + 1, p, protectedBlock || !!risk);
    }
  }
  scan(body, 0);
  return { warnings, restricted };
}

function simpleRevision(p, text) {
  const [first, second] = text.revisions;
  if (!first) return true;
  if (first.parentNode !== p || text.revisions.length > 2 || text.before === text.after) return false;
  if (!second) return ["ins", "del"].includes(first.localName);
  // One adjacent delete/insert by one author is a replacement. Never turn
  // independent revisions into one accept/reject decision.
  let next = first.nextSibling;
  while (next && next.nodeType !== 1) next = next.nextSibling;
  return (
    first.localName === "del" &&
    second.localName === "ins" &&
    next === second &&
    attr(first, "author") === attr(second, "author") &&
    attr(first, "date") === attr(second, "date")
  );
}

export async function readDocx(arrayBuffer, filename = "") {
  const part = await openParts(arrayBuffer);
  const main = await part("word/document.xml");
  const body = child(main, "body");
  if (!word(main) || main.localName !== "document" || !body) throw invalid();
  const styles = new Map();
  for (const style of children(await part("word/styles.xml"), "style")) {
    styles.set(attr(style, "styleId"), style);
  }
  const { warnings, restricted } = layoutWarnings(body, styles);
  const stories = part.names.filter((n) => /^word\/(header|footer).*\.xml$/i.test(n));
  const section = child(body, "sectPr");
  const quillFooter =
    stories.includes("word/footer1.xml") && (await part("word/footer1.xml", true)) === XML + footerXml;
  const quillHeader =
    stories.includes("word/header1.xml") && (await part("word/header1.xml", true)) === XML + privilegeHeaderXml;
  const quillStories =
    (stories.length === 1 && stories[0] === "word/footer1.xml" && quillFooter) ||
    (stories.length === 2 &&
      stories.includes("word/footer1.xml") &&
      stories.includes("word/header1.xml") &&
      quillFooter &&
      quillHeader);
  if (
    (child(section, "headerReference") && !quillHeader) ||
    ((stories.length || child(section, "footerReference")) && !quillStories)
  ) {
    warnings.add("Headers or footers require the original file in Word.");
  }
  const labelFor = listLabels(await part("word/numbering.xml"), styles);
  const clauses = [],
    changes = [],
    anchors = new Map(),
    pending = [];
  let count = 0,
    length = 0;
  for (const p of paragraphs(body, pending)) {
    if (++count > 10000) throw tooLarge();
    const props = child(p, "pPr");
    const label = labelFor(props);
    const listId =
      val(child(props, "numPr"), "numId") ||
      val(child(child(styles.get(val(props, "pStyle")), "pPr"), "numPr"), "numId");
    if (listId && listId !== "0" && !label) {
      restricted.add(p);
      warnings.add("Unresolved list numbering requires the original file in Word.");
    }
    const text = paragraphText(p);
    const marks = [...children(child(props, "rPr"))].filter((el) => ["ins", "del"].includes(el.localName));
    const whole =
      marks.length === 1 &&
      text.revisions.length === 1 &&
      marks[0].localName === text.revisions[0].localName &&
      attr(marks[0], "author") === attr(text.revisions[0], "author") &&
      !(text.before && text.after);
    const complex = !simpleRevision(p, text) || (marks.length && !whole);
    if (complex)
      warnings.add("Multiple revisions, authors or paragraph edits must be reviewed individually in Word.");
    if (text.before === text.after && !text.before.trim() && !text.anchors.length && !label) continue;
    const before = label + text.before,
      after = label + text.after;
    length += before.length + after.length;
    if (length > 2000000 || Math.max(before.length, after.length) > 100000) throw tooLarge();
    const id = `clause-${clauses.length + 1}`;
    const guard = restricted.has(p) || complex ? { nativeOnly: true } : {};
    clauses.push({ id, kind: styleKind(props, styles), text: before, ...guard });
    for (const key of pending) if (!anchors.has(key)) anchors.set(key, id);
    pending.length = 0;
    for (const key of text.anchors) if (!anchors.has(key)) anchors.set(key, id);
    if (before !== after) {
      changes.push({
        id: `change-${changes.length + 1}`,
        clauseId: id,
        before,
        after,
        status: "tracked",
        ...guard,
        author: text.author || "Unknown author",
        priority: "Medium",
        title: !before ? "Inserted text" : !after ? "Deleted text" : "Revised wording",
        reason: "Imported from Word track changes.",
      });
    }
  }
  if (!clauses.length) throw new Error("No readable text was found in this Word document.");
  const core = await part("docProps/core.xml");
  const title =
    core?.getElementsByTagNameNS(DC, "title").item(0)?.textContent.trim() ||
    clauses.find((c) => c.kind === "title")?.text.trim() ||
    filename
      .split(/[\\/]/)
      .pop()
      .replace(/\.docx$/i, "")
      .trim() ||
    "Untitled agreement";
  const comments = readComments(
    await part("word/comments.xml"),
    await part("word/commentsExtended.xml"),
    anchors,
  );
  return { title, clauses, changes, comments, warnings: [...warnings] };
}

// Export a new package: clean/original must contain no residual review data,
// deleted text, hidden parts or relationships from the uploaded file.
function esc(value) {
  return String(value ?? "")
    .replace(/[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function run(value, deleted = false) {
  const tag = deleted ? "delText" : "t";
  const content = value
    .split(/(\r\n|[\t\r\n])/)
    .map((s) => {
      if (!s) return "";
      if (s === "\t") return "<w:tab/>";
      if (s === "\n" || s === "\r" || s === "\r\n") return "<w:br/>";
      return `<w:${tag} xml:space="preserve">${esc(s)}</w:${tag}>`;
    })
    .join("");
  return `<w:r>${content}</w:r>`;
}

export function focusedDiff(before, after) {
  const options = { maxEditLength: 400, timeout: 50 };
  // Legal quantities are one unit, not two alternating redlines ("thirty
  // (30)" rather than "fifteen thirty (15 30)"). Keep the rest untouched.
  const quantity = /\b[a-z]+(?:-[a-z]+)? \(\d+\)/gi;
  const a = [...before.matchAll(quantity)],
    b = [...after.matchAll(quantity)];
  if (a.length === b.length) {
    const i = a.findIndex((m, j) => m[0] !== b[j][0]);
    if (i >= 0) {
      const prefix = before.slice(0, a[i].index);
      const suffix = before.slice(a[i].index + a[i][0].length);
      if (prefix + b[i][0] + suffix === after) {
        return [
          { value: prefix },
          { removed: true, value: a[i][0] },
          { added: true, value: b[i][0] },
          { value: suffix },
        ].filter((p) => p.value);
      }
    }
  }
  // Prefer natural phrase boundaries, but never lose whitespace-only edits.
  const parts = diffWords(before, after, options);
  if (
    parts &&
    parts
      .filter((p) => !p.added)
      .map((p) => p.value)
      .join("") === before &&
    parts
      .filter((p) => !p.removed)
      .map((p) => p.value)
      .join("") === after
  )
    return parts;
  return (
    diffWordsWithSpace(before, after, options) ?? [
      { removed: true, value: before },
      { added: true, value: after },
    ]
  );
}

function exportComments(threads, now) {
  const comments = [],
    extended = [],
    ranges = new Map();
  function add(item, parent) {
    const id = comments.length;
    const para = (0x10000000 + id).toString(16).toUpperCase();
    const author = item.author?.trim() || "Quill";
    const initials = author
      .split(/\s+/)
      .slice(0, 3)
      .map((s) => [...s][0])
      .join("")
      .toUpperCase();
    comments.push(`<w:comment w:id="${id}" w:author="${esc(author)}" w:initials="${esc(initials)}" w:date="${iso(item.createdAt, now)}">
      <w:p w14:paraId="${para}"><w:pPr><w:pStyle w:val="CommentText"/></w:pPr>
      <w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:annotationRef/></w:r>${run(item.text)}</w:p></w:comment>`);
    extended.push(
      `<w15:commentEx w15:paraId="${para}"${parent ? ` w15:paraIdParent="${parent}"` : ""} w15:done="${item.resolved ? 1 : 0}"/>`,
    );
    return para;
  }
  for (const thread of threads) {
    if (!ranges.has(thread.clauseId)) ranges.set(thread.clauseId, []);
    ranges.get(thread.clauseId).push(comments.length);
    const parent = add(thread);
    for (const reply of thread.replies ?? []) add(reply, parent);
  }
  return { comments, extended, ranges };
}

const stylesXml = `<w:styles xmlns:w="${W}">
  <w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Georgia" w:hAnsi="Georgia" w:cs="Georgia"/>
    <w:color w:val="232929"/><w:sz w:val="23"/><w:szCs w:val="23"/></w:rPr></w:rPrDefault></w:docDefaults>
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>
    <w:pPr><w:widowControl/><w:spacing w:after="160" w:line="324" w:lineRule="auto"/></w:pPr></w:style>
  <w:style w:type="paragraph" w:styleId="Title"><w:name w:val="Title"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="120" w:after="420"/><w:jc w:val="center"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="193E38"/><w:sz w:val="40"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="Heading1"><w:name w:val="heading 1"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/>
    <w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="240" w:after="100"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:color w:val="193E38"/><w:sz w:val="26"/></w:rPr></w:style>
  <w:style w:type="paragraph" w:styleId="CommentText"><w:name w:val="annotation text"/><w:basedOn w:val="Normal"/>
    <w:rPr><w:sz w:val="20"/></w:rPr></w:style>
  <w:style w:type="character" w:styleId="CommentReference"><w:name w:val="annotation reference"/>
    <w:rPr><w:sz w:val="16"/><w:vertAlign w:val="superscript"/></w:rPr></w:style>
</w:styles>`;

const footerXml = `<w:ftr xmlns:w="${W}"><w:p><w:pPr>
  <w:pBdr><w:top w:val="single" w:sz="4" w:space="8" w:color="CED8D4"/></w:pBdr>
  <w:tabs><w:tab w:val="right" w:pos="9000"/></w:tabs><w:spacing w:after="0"/></w:pPr>
  <w:r><w:rPr><w:i/><w:color w:val="42625A"/><w:sz w:val="19"/></w:rPr><w:t>Quill</w:t><w:tab/></w:r>
  <w:fldSimple w:instr="PAGE"><w:r><w:rPr><w:sz w:val="18"/></w:rPr><w:t>1</w:t></w:r></w:fldSimple>
</w:p></w:ftr>`;

const privilegeHeaderXml = `<w:hdr xmlns:w="${W}"><w:p><w:pPr>
  <w:pBdr><w:bottom w:val="single" w:sz="4" w:space="8" w:color="CED8D4"/></w:pBdr>
  <w:spacing w:after="0"/></w:pPr>
  <w:r><w:rPr><w:b/><w:color w:val="193E38"/><w:sz w:val="16"/></w:rPr><w:t>${esc(PRIVILEGE_HEADER)}</w:t></w:r>
</w:p></w:hdr>`;

export function exportWarnings(doc) {
  if (doc.warnings?.length) return doc.warnings;
  if (doc.changes?.some((change) => change.nativeOnly) || doc.clauses?.some((clause) => clause.nativeOnly))
    return ["This review contains edits that can only be handled in Word."];
  return [];
}

// The sole recipient policy for file creation. Unknown audiences are private.
// Native Word threads stay in the native file even for an internal handoff.
export function exportPlan(doc, mode = "redline", options = {}) {
  if (!["redline", "clean", "original"].includes(mode)) throw new Error("Unknown DOCX export mode.");
  const warnings = exportWarnings(doc);
  if (warnings.length) throw new Error(`Use the original document in Word. ${warnings.join(" ")}`);
  const internal = options.recipient === "internal";
  const withProposals = internal && mode === "redline" && options.includeProposals === true;
  const clauses = new Map(doc.clauses.map((c) => [c.id, c]));
  const active = new Map();
  for (const c of doc.changes ?? []) {
    if (c.status !== "tracked" && !(withProposals && c.status === "proposed")) continue;
    if (
      active.has(c.clauseId) ||
      !clauses.has(c.clauseId) ||
      (c.before !== undefined && c.before !== clauses.get(c.clauseId).text)
    )
      throw new Error("Conflicting revisions. Resolve these edits in Word before exporting.");
    active.set(c.clauseId, c);
  }
  const selected = new Set(options.commentIds ?? []);
  const threads = [];
  if (mode === "redline") {
    for (const c of doc.comments ?? []) {
      if (!clauses.has(c.clauseId) || c.audience === "word") continue;
      if (
        internal
          ? options.includeComments !== true
          : c.audience !== "external" || !c.id || !selected.has(c.id)
      )
        continue;
      const replies = (c.replies ?? []).filter((r) =>
        internal ? r.audience !== "word" : r.audience === "external",
      );
      threads.push({ ...c, replies });
    }
  }
  return { active, threads };
}

export async function writeDocx(doc, mode = "redline", options = {}) {
  const { active, threads } = exportPlan(doc, mode, options);
  const redline = mode === "redline";
  const now = new Date().toISOString();
  const { ranges, comments, extended } = exportComments(threads, now);
  let revision = 0;
  const body = doc.clauses
    .filter((clause) => !clause.pendingInsert || (redline && active.has(clause.id)))
    .map((clause) => {
      const style = clause.kind === "title" ? "Title" : clause.kind === "heading" ? "Heading1" : "Normal";
      const change = active.get(clause.id);
      let content,
        mark = "";
      if (redline && change) {
        const attrs = () =>
          `w:id="${++revision}" w:author="${esc(change.author || "Quill")}" w:date="${now}"`;
        // Include the paragraph mark for whole-clause edits; accepting a
        // deletion or rejecting an insertion should not leave a blank line.
        if (clause.text !== change.after && (!clause.text || !change.after)) {
          mark = `<w:rPr><w:${change.after ? "ins" : "del"} ${attrs()}/></w:rPr>`;
        }
        content = focusedDiff(clause.text, change.after)
          .map((part) => {
            if (!part.added && !part.removed) return run(part.value);
            const tag = part.added ? "ins" : "del";
            return `<w:${tag} ${attrs()}>${run(part.value, part.removed)}</w:${tag}>`;
          })
          .join("");
      } else {
        const text = mode === "clean" && change ? change.after : clause.text;
        if (!text && change && !redline) return "";
        content = run(text);
      }
      const ids = ranges.get(clause.id) ?? [];
      const starts = ids.map((id) => `<w:commentRangeStart w:id="${id}"/>`).join("");
      const ends = [...ids]
        .reverse()
        .map((id) => `<w:commentRangeEnd w:id="${id}"/>`)
        .join("");
      const refs = ids
        .map(
          (id) =>
            `<w:r><w:rPr><w:rStyle w:val="CommentReference"/></w:rPr><w:commentReference w:id="${id}"/></w:r>`,
        )
        .join("");
      return `<w:p><w:pPr><w:pStyle w:val="${style}"/>${mark}</w:pPr>${starts}${content}${ends}${refs}</w:p>`;
    })
    .join("");
  const zip = new JSZip();
  const parts = packageParts(
    doc.title,
    redline,
    body,
    comments.join(""),
    extended.join(""),
    options.recipient === "internal",
  );
  for (const [path, xml] of Object.entries(parts)) zip.file(path, xml, { createFolders: false });
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

// Fixed package envelope. The inspector permits only these parts and checks
// all four variable regions separately (title, body, comments, thread links).
export function packageParts(title, redline, body, comments, extended, internal) {
  const parts = {};
  const file = (path, xml) => {
    parts[path] = XML + xml;
  };
  const types = [],
    relations = [];
  function part(path, type, xml) {
    file(path, xml);
    types.push(`<Override PartName="/${path}" ContentType="application/vnd.${type}+xml"/>`);
  }
  function wordPart(id, type, xml, rel = `${REL}/${id}`) {
    part(`word/${id}.xml`, type, xml);
    relations.push(`<Relationship Id="${id}" Type="${rel}" Target="${id}.xml"/>`);
  }
  const mime = "openxmlformats-officedocument.wordprocessingml.";
  part(
    "word/document.xml",
    mime + "document.main",
    `<w:document xmlns:w="${W}" xmlns:r="${REL}"><w:body>${body}
    <w:sectPr>${internal ? '<w:headerReference w:type="default" r:id="header1"/><w:footerReference w:type="default" r:id="footer1"/>' : ""}<w:pgSz w:w="12240" w:h="15840"/>
    <w:pgMar w:top="1440" w:right="1620" w:bottom="1440" w:left="1620" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr>
    </w:body></w:document>`,
  );
  wordPart("styles", mime + "styles", stylesXml);
  if (internal) {
    wordPart("header1", mime + "header", privilegeHeaderXml, `${REL}/header`);
    wordPart("footer1", mime + "footer", footerXml, `${REL}/footer`);
  }
  // Use modern Word layout/feature mode (including replies and resolved threads).
  wordPart(
    "settings",
    mime + "settings",
    `<w:settings xmlns:w="${W}">
    ${redline ? "<w:trackRevisions/>" : ""}
    <w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat>
    </w:settings>`,
  );
  if (comments.length) {
    wordPart(
      "comments",
      mime + "comments",
      `<w:comments xmlns:w="${W}" xmlns:w14="${W14}" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" mc:Ignorable="w14">${comments}</w:comments>`,
    );
    wordPart(
      "commentsExtended",
      "openxmlformats-officedocument.wordprocessingml.commentsExtended",
      `<w15:commentsEx xmlns:w15="${W15}">${extended}</w15:commentsEx>`,
      "http://schemas.microsoft.com/office/2011/relationships/commentsExtended",
    );
  }
  part(
    "docProps/core.xml",
    "openxmlformats-package.core-properties",
    `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="${DC}">
    <dc:title>${esc(title)}</dc:title><dc:creator>Quill</dc:creator><cp:lastModifiedBy>Quill</cp:lastModifiedBy></cp:coreProperties>`,
  );
  file(
    "_rels/.rels",
    `<Relationships xmlns="${PKG}">
    <Relationship Id="document" Type="${REL}/officeDocument" Target="word/document.xml"/>
    <Relationship Id="core" Type="${PKG}/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`,
  );
  file("word/_rels/document.xml.rels", `<Relationships xmlns="${PKG}">${relations.join("")}</Relationships>`);
  file(
    "[Content_Types].xml",
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
    <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
    <Default Extension="xml" ContentType="application/xml"/>${types.join("")}</Types>`,
  );
  return parts;
}
