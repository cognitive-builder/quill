import test from "node:test";
import assert from "node:assert/strict";
import JSZip from "jszip";
import { DOMParser } from "@xmldom/xmldom";
import { readDocx, writeDocx } from "../src/domain/docx.js";
import { inspectDocx, prepareHandoff } from "../src/domain/handoff.js";

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const W14 = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15 = "http://schemas.microsoft.com/office/word/2012/wordml";
const createdAt = "2026-02-12T14:32:01.000Z";
const internal = { recipient: "internal", includeProposals: true, includeComments: true };
const clauses = [
  { id: "a", kind: "title", text: "Service Agreement" },
  { id: "b", kind: "heading", text: "1. Terms & conditions" },
  { id: "c", kind: "p", text: "Payment is due within 30 days after receipt." },
  { id: "d", kind: "p", text: "  Limit:\t£500 < £600.\nSchedule “B”  " },
];
const doc = {
  id: "test",
  revision: 7,
  title: "Acme & Co. <2026>",
  clauses,
  changes: [
    {
      id: "x",
      status: "proposed",
      clauseId: "c",
      before: clauses[2].text,
      after: "Payment is due within 45 business days after receipt.",
      author: 'O’Neil & "Co"',
    },
    {
      id: "y",
      status: "tracked",
      clauseId: "d",
      before: clauses[3].text,
      after: "  Limit:\t£550 < £600.\nSchedule “C”  ",
      author: "李 明",
    },
    { id: "z", status: "accepted", clauseId: "a", before: "Old title", after: clauses[0].text },
    { id: "q", status: "rejected", clauseId: "b", before: clauses[1].text, after: "Private draft" },
  ],
  comments: [
    {
      id: "t",
      clauseId: "c",
      author: "Jane Doe",
      text: "Confirm <terms> &\ntiming?",
      resolved: true,
      createdAt,
      replies: [{ id: "r", author: "Kim Yu", text: "Yes ✅", createdAt }],
    },
    {
      id: "u",
      clauseId: "c",
      author: "Lee",
      text: "One more note.",
      resolved: false,
      createdAt,
      replies: [],
    },
  ],
};

async function fixture(body, parts = {}) {
  const zip = new JSZip();
  zip.file("word/document.xml", `<x:document xmlns:x="${W}"><x:body>${body}</x:body></x:document>`);
  for (const [name, xml] of Object.entries(parts)) zip.file(`word/${name}.xml`, xml);
  return zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

async function xmlParts(bytes) {
  const zip = await JSZip.loadAsync(bytes, { checkCRC32: true });
  const parser = new DOMParser({
    onError(_, message) {
      assert.fail(message);
    },
  });
  const xml = {};
  for (const path of Object.keys(zip.files)) {
    if (!zip.file(path)) continue;
    xml[path] = parser.parseFromString(await zip.file(path).async("string"), "application/xml");
  }
  return xml;
}

test("redline uses focused native Word revisions, author attribution, comments and OPC relationships", async () => {
  const parts = await xmlParts(await writeDocx(doc, "redline", internal));
  const main = parts["word/document.xml"];
  const nodes = (tag) => [...main.getElementsByTagNameNS(W, tag)];
  assert.deepEqual(
    nodes("delText").map((n) => n.textContent),
    ["30", "500", "B"],
  );
  assert.deepEqual(
    nodes("ins").map((n) => n.textContent),
    ["45 business", "550", "C"],
  );
  const revisions = [...nodes("ins"), ...nodes("del")];
  assert.equal(new Set(revisions.map((n) => n.getAttributeNS(W, "id"))).size, revisions.length);
  for (const rev of revisions) {
    assert.ok(Date.parse(rev.getAttributeNS(W, "date")));
    assert.equal(
      rev.getAttributeNS(W, "author"),
      /30|45/.test(rev.textContent) ? doc.changes[0].author : "李 明",
    );
  }
  for (const tag of ["commentRangeStart", "commentRangeEnd", "commentReference"]) {
    assert.deepEqual(
      nodes(tag)
        .map((n) => n.getAttributeNS(W, "id"))
        .sort(),
      ["0", "2"],
    );
  }
  assert.equal(parts["word/comments.xml"].getElementsByTagNameNS(W, "comment").length, 3);
  const ext = parts["word/commentsExtended.xml"].getElementsByTagNameNS(W15, "commentEx");
  assert.equal(ext[0].getAttributeNS(W15, "done"), "1");
  assert.equal(ext[1].getAttributeNS(W15, "paraIdParent"), ext[0].getAttributeNS(W15, "paraId"));
  assert.match(String(parts["word/styles.xml"]), /Georgia/);
  assert.match(String(parts["word/footer1.xml"]), /Quill/);
  assert.match(String(parts["word/header1.xml"]), /PRIVILEGED AND CONFIDENTIAL/);
  const counterparty = await xmlParts(await writeDocx(doc, "redline", { recipient: "counterparty" }));
  assert.equal(counterparty["word/header1.xml"], undefined);
  assert.match(String(parts["word/settings.xml"]), /trackRevisions/);
  const targets = [...parts["word/_rels/document.xml.rels"].getElementsByTagName("Relationship")];
  for (const rel of targets) {
    const path = "word/" + rel.getAttribute("Target");
    assert.ok(parts[path]);
    assert.ok(String(parts["[Content_Types].xml"]).includes("/" + path));
  }
});

test("review roundtrip keeps base clauses, both active changes and multiple threaded comments", async () => {
  const { bytes } = await prepareHandoff(doc, "redline", internal);
  const result = await readDocx(bytes.buffer, "filename.docx");
  assert.equal(result.title, doc.title);
  assert.deepEqual(
    result.clauses.map(({ kind, text }) => ({ kind, text })),
    clauses.map(({ kind, text }) => ({ kind, text })),
  );
  assert.equal(result.changes.length, 2);
  for (const [i, change] of result.changes.entries()) {
    assert.equal(change.status, "tracked");
    assert.equal(change.clauseId, result.clauses[i + 2].id);
    for (const key of ["author", "before", "after"]) assert.equal(change[key], doc.changes[i][key]);
  }
  assert.equal(result.comments.length, 2);
  for (const [i, comment] of result.comments.entries()) {
    assert.equal(comment.clauseId, result.clauses[2].id);
    for (const key of ["author", "text", "resolved", "createdAt"])
      assert.equal(comment[key], doc.comments[i][key]);
    assert.deepEqual(
      comment.replies.map(({ id, audience, ...rest }) => rest),
      doc.comments[i].replies.map(({ id, ...rest }) => rest),
    );
  }
  assert.equal(result.comments[0].audience, "word");
  assert.equal(result.comments[0].replies[0].audience, "word");
  assert.equal(result.changes[1].nativeOnly, true);
  await assert.rejects(writeDocx(result), /Word/);
});

for (const mode of ["clean", "original"]) {
  test(`${mode} is free of review data; proposals never enter the manuscript`, async () => {
    const bytes = await writeDocx(doc, mode);
    const xml = Object.values(await xmlParts(bytes)).join("");
    assert.doesNotMatch(
      xml,
      /<w:(?:ins|del|comment|trackRevisions)|comments\.xml|Jane Doe|Private draft|Old title|45 business|李 明/,
    );
    const result = await readDocx(bytes);
    assert.deepEqual(result.changes, []);
    assert.deepEqual(result.comments, []);
    const expected = clauses.map((c) => c.text);
    if (mode === "clean") expected[3] = doc.changes[1].after;
    assert.deepEqual(
      result.clauses.map((c) => c.text),
      expected,
    );
  });
}

test("preserves exact whitespace, Unicode, insertion-only and deletion-only revisions", async () => {
  const pairs = [
    ["a  b ", " a b"],
    ["a\tb\nc", "a\nb\tc"],
    ["📝 A", "⚖️ B"],
    ["αβ", "αδ"],
    ["Original.", ""],
    ["", "Inserted."],
    ["10,000.00", "12,500.00"],
    ["a b c", "a  b c!"],
  ];
  const result = await readDocx(
    await writeDocx({
      clauses: pairs.map(([text], id) => ({ id, text })),
      changes: pairs.map(([before, after], clauseId) => ({ clauseId, before, after, status: "tracked" })),
    }),
  );
  assert.deepEqual(
    result.changes.map((c) => [c.before, c.after]),
    pairs,
  );
});

test("whole-clause edits track paragraph marks and produce no blank lines after resolution", async () => {
  const replacement = {
    clauses: [
      { id: "old", text: "Previous." },
      { id: "new", text: "" },
    ],
    changes: [
      { clauseId: "old", status: "tracked", after: "" },
      { clauseId: "new", status: "tracked", after: "Next." },
    ],
  };
  const main = async (mode) => (await xmlParts(await writeDocx(replacement, mode)))["word/document.xml"];
  const redline = await main("redline");
  const props = redline.getElementsByTagNameNS(W, "pPr");
  assert.equal(props[0].getElementsByTagNameNS(W, "del").length, 1);
  assert.equal(props[1].getElementsByTagNameNS(W, "ins").length, 1);
  for (const [mode, expected] of [
    ["clean", "Next."],
    ["original", "Previous."],
  ]) {
    const ps = (await main(mode)).getElementsByTagNameNS(W, "p");
    assert.equal(ps.length, 1);
    assert.equal(ps[0].textContent, expected);
  }
});

test("a comment spanning paragraphs attaches to the first clause, including body-level anchors", async () => {
  const bytes = await fixture(
    `
    <x:commentRangeStart x:id="1"/>
    <x:p><x:r><x:t>First</x:t></x:r></x:p>
    <x:p><x:r><x:t>Second</x:t></x:r><x:commentRangeEnd x:id="1"/><x:r><x:commentReference x:id="1"/></x:r></x:p>`,
    {
      comments: `<x:comments xmlns:x="${W}"><x:comment x:id="1" x:author="Pat">
      <x:p><x:r><x:t>Read together.</x:t></x:r></x:p></x:comment></x:comments>`,
    },
  );
  const result = await readDocx(bytes);
  assert.equal(result.comments[0].clauseId, result.clauses[0].id);
});

test("external Word XML: tables, style names, links, moves, fields and point comments", async () => {
  const bytes = await fixture(
    `
    <x:p/>
    <x:sdt><x:sdtContent><x:p><x:pPr><x:pStyle x:val="Abschnitt"/></x:pPr>
      <x:r><x:t>Terms</x:t></x:r></x:p></x:sdtContent></x:sdt>
    <x:tbl><x:tr><x:tc><x:p>
      <x:hyperlink><x:r><x:t>Party </x:t></x:r></x:hyperlink>
      <x:moveFrom x:author="Alice"><x:r><x:delText>A</x:delText></x:r></x:moveFrom>
      <x:moveTo x:author="Bob"><x:r><x:t>B</x:t></x:r></x:moveTo>
      <x:r><x:tab/><x:instrText>DO NOT COPY</x:instrText><x:t>amount</x:t><x:br/><x:t>net</x:t></x:r>
      <x:r><x:commentReference x:id="17"/></x:r>
    </x:p></x:tc></x:tr></x:tbl>`,
    {
      styles: `<x:styles xmlns:x="${W}"><x:style x:styleId="Abschnitt"><x:name x:val="Heading 2"/></x:style></x:styles>`,
      comments: `<x:comments xmlns:x="${W}" xmlns:y="${W14}"><x:comment x:id="17" x:author="Dan">
      <x:p><x:r><x:t>First</x:t></x:r></x:p><x:p y:paraId="abc"><x:r><x:t>Second</x:t></x:r></x:p>
      </x:comment></x:comments>`,
    },
  );
  const result = await readDocx(bytes, "Supplier.DOCX");
  assert.equal(result.title, "Supplier");
  assert.equal(result.clauses[0].kind, "heading");
  assert.equal(result.clauses[1].text, "Party A\tamount\nnet");
  assert.equal(result.changes[0].after, "Party B\tamount\nnet");
  assert.equal(result.changes[0].author, "Alice, Bob");
  assert.equal(result.comments[0].text, "First\nSecond");
  assert.equal(result.comments[0].clauseId, result.clauses[1].id);
  assert.equal(result.changes[0].nativeOnly, true);
  assert.equal(result.clauses[1].nativeOnly, true);
  assert.match(result.warnings.join(" "), /Tables.*Word/);
  for (const mode of ["redline", "clean", "original"]) await assert.rejects(writeDocx(result, mode), /Word/);
});

test("independent edits cannot be collapsed into one decision even for the same author", async () => {
  const edit = (author) => `<x:del x:author="${author}"><x:r><x:delText>one</x:delText></x:r></x:del>
    <x:ins x:author="${author}"><x:r><x:t>two</x:t></x:r></x:ins>`;
  const single = await readDocx(await fixture(`<x:p>${edit("Alice")}</x:p>`));
  assert.deepEqual(single.warnings, []);
  assert.deepEqual(await readDocx(await writeDocx(single)), single);
  for (const author of ["Alice", "Bob"]) {
    const d = await readDocx(
      await fixture(`<x:p>${edit("Alice")}<x:r><x:t> and </x:t></x:r>${edit(author)}</x:p>`),
    );
    assert.equal(d.changes[0].nativeOnly, true);
    assert.match(d.warnings.join(" "), /Multiple revisions.*Word/);
    await assert.rejects(writeDocx({ ...d, warnings: [] }), /Word/);
  }
});

test("guarded content stays readable but cannot be flattened into a release", async () => {
  const hidden = {
    styles: `<x:styles xmlns:x="${W}"><x:style x:styleId="Private">
    <x:rPr><x:vanish/></x:rPr></x:style></x:styles>`,
  };
  for (const [markup, parts, pattern] of [
    ['<x:pPr><x:pStyle x:val="Private"/></x:pPr>', hidden, /Hidden text/],
    ['<x:pPr><x:numPr><x:numId x:val="97"/></x:numPr></x:pPr>', {}, /numbering/],
    ["<x:r><x:drawing/></x:r>", {}, /Graphics/],
    ["<x:r><x:footnoteReference/></x:r>", {}, /Footnotes/],
    ["", { header1: `<x:hdr xmlns:x="${W}"/>` }, /Headers/],
  ]) {
    const d = await readDocx(await fixture(`<x:p>${markup}<x:r><x:t>Clause</x:t></x:r></x:p>`, parts));
    assert.equal(d.clauses[0].text, "Clause");
    assert.match(d.warnings.join(" "), pattern);
    await assert.rejects(prepareHandoff(d, "clean"), /Word/);
  }
});

const mixed = {
  ...doc,
  comments: [
    ...doc.comments,
    {
      id: "share",
      audience: "external",
      clauseId: "d",
      author: "Pat",
      text: "Confirm?",
      resolved: true,
      replies: [
        { audience: "external", author: "Clara", text: "Confirmed." },
        { audience: "word", author: "Native", text: "Stay in Word." },
        { audience: "internal", author: "Private", text: "Internal reply." },
        { author: "Legacy", text: "Unknown reply." },
      ],
    },
    { id: "skip", audience: "external", clauseId: "c", text: "Unselected." },
    { id: "word", audience: "word", clauseId: "a", text: "Native only." },
    {
      id: "internal",
      audience: "internal",
      clauseId: "b",
      text: "Do not send.",
      replies: [{ audience: "external", text: "Child of private note." }],
    },
  ],
};
const selected = {
  recipient: "counterparty",
  includeProposals: true,
  includeComments: true,
  commentIds: ["share", "t", "u", "word", "internal"],
};

test("default API and preview release only tracked changes, never proposals or notes", async () => {
  const bytes = await writeDocx(mixed);
  const xml = Object.values(await xmlParts(bytes)).join("");
  assert.doesNotMatch(
    xml,
    /commentReference|comments\.xml|Confirm|Jane|45 business|O’Neil|Native|Private|Do not send/,
  );
  const { rows, threads } = await inspectDocx(bytes, mixed);
  assert.deepEqual(threads, []);
  assert.deepEqual(
    rows[3].spans.filter((s) => s.author).map((s) => [s.value, s.author]),
    ["500", "550", "B", "C"].map((value) => [value, "李 明"]),
  );
  assert.equal(rows[2].spans[0].value, clauses[2].text);
});

test("only the explicitly selected external thread and public replies survive", async () => {
  const { bytes, threads } = await prepareHandoff(mixed, "redline", selected);
  const xml = Object.values(await xmlParts(bytes)).join("");
  assert.doesNotMatch(
    xml,
    /45 business|O’Neil|Jane|Lee|Private|Native|Legacy|Do not send|Child of private|Unselected/,
  );
  assert.equal(threads.length, 1);
  assert.equal(threads[0].author, "Pat");
  assert.equal(threads[0].resolved, true);
  assert.equal(threads[0].replies.length, 1);
  assert.equal(threads[0].replies[0].text, "Confirmed.");
  const parsed = await readDocx(bytes);
  assert.equal(parsed.comments[0].replies[0].author, "Clara");
  const privateCopy = await prepareHandoff(mixed, "redline", internal);
  const all = Object.values(await xmlParts(privateCopy.bytes)).join("");
  assert.match(all, /Do not send/);
  assert.match(all, /Internal reply/);
  assert.doesNotMatch(all, /Native|Stay in Word/);
});

test("clean and accepted files ignore all comment and proposal toggles", async () => {
  for (const mode of ["clean", "original"]) {
    for (const options of [internal, selected]) {
      const { rows, threads } = await prepareHandoff(mixed, mode, options);
      assert.deepEqual(threads, []);
      assert.equal(rows[2].spans[0].value, clauses[2].text);
      assert.equal(rows[3].spans[0].value, mode === "clean" ? doc.changes[1].after : clauses[3].text);
    }
  }
});

test("inspection rejects overbroad copies, extra parts, changed authors, text and metadata", async () => {
  const bytes = await writeDocx(mixed, "redline", selected);
  await assert.rejects(inspectDocx(bytes, mixed), /inspection/);
  const tooBroad = await writeDocx({
    ...mixed,
    changes: mixed.changes.map((c) => (c.status === "proposed" ? { ...c, status: "tracked" } : c)),
  });
  await assert.rejects(inspectDocx(tooBroad, mixed), /inspection/);
  for (const [path, old, altered] of [
    ["customXml/item1.xml", "", "<risk>hidden</risk>"],
    ["word/document.xml", "李 明", "Secret"],
    ["word/document.xml", "550", "1000"],
    ["word/document.xml", "<w:p>", '<w:p data="hidden">'],
    ["word/comments.xml", "Confirmed.", "Private reply."],
    ["word/commentsExtended.xml", 'w15:done="1"', 'w15:done="0"'],
    ["docProps/core.xml", "Quill", "Do not share"],
    ["word/_rels/document.xml.rels", "styles.xml", "external.xml"],
  ]) {
    const zip = await JSZip.loadAsync(bytes);
    const original = (await zip.file(path)?.async("string")) || "";
    assert.ok(original.includes(old));
    zip.file(path, original.replace(old, altered), { createFolders: false });
    const changed = await zip.generateAsync({ type: "uint8array" });
    await assert.rejects(inspectDocx(changed, mixed, "redline", selected), /inspection/);
  }
});

test("materializes common multilevel legal numbering, including start overrides", async () => {
  const para = (i) =>
    `<x:p><x:pPr><x:numPr><x:ilvl x:val="${i}"/><x:numId x:val="2"/></x:numPr></x:pPr><x:r><x:t>Clause</x:t></x:r></x:p>`;
  const bytes = await fixture([0, 1, 1, 0, 1].map(para).join(""), {
    numbering: `<x:numbering xmlns:x="${W}"><x:abstractNum x:abstractNumId="1">
      <x:lvl x:ilvl="0"><x:numFmt x:val="decimal"/><x:lvlText x:val="%1."/></x:lvl>
      <x:lvl x:ilvl="1"><x:numFmt x:val="lowerRoman"/><x:lvlText x:val="%1(%2)"/></x:lvl>
      </x:abstractNum><x:num x:numId="2"><x:abstractNumId x:val="1"/>
      <x:lvlOverride x:ilvl="0"><x:startOverride x:val="4"/></x:lvlOverride></x:num></x:numbering>`,
  });
  assert.deepEqual(
    (await readDocx(bytes)).clauses.map((c) => c.text),
    ["4. Clause", "4(i) Clause", "4(ii) Clause", "5. Clause", "5(i) Clause"],
  );
});

test("rejects invalid, empty, unsafe and oversized documents", async () => {
  await assert.rejects(readDocx(new Uint8Array([1, 2, 3])), /DOCX/);
  await assert.rejects(readDocx(await fixture("<x:p/>")), /No readable text/);
  await assert.rejects(readDocx(await fixture("<x:p><x:r></x:p>")), /DOCX/);
  await assert.rejects(readDocx(await fixture("<!DOCTYPE document>")), /DOCX/);
  await assert.rejects(readDocx(await fixture(" ".repeat(12 * 1024 * 1024))), /too large/);
  await assert.rejects(readDocx(new ArrayBuffer(21 * 1024 * 1024)), /too large/);
  await assert.rejects(writeDocx(doc, "other"), /mode/);
});
