import test from "node:test";
import assert from "node:assert/strict";
import { connectWord } from "../src/word/word.js";
import { create, update, view } from "../src/server/state.js";
import { defaults } from "../src/domain/review.js";

// In-memory Word API surface. Distinguish original/current text, paragraph
// identity and native decisions, without pretending to run an Office host.
function fixture(t) {
  let next,
    seq = 0;
  const uid = () => String(++seq);
  const load = function () {
    return this;
  };
  const threads = { items: [], load };
  const paragraphs = {
    items: [],
    load,
    getFirst() {
      return this.items[0];
    },
  };
  const calls = [],
    statuses = [],
    details = [],
    actions = [];
  const xml = (contents) => ({
    value: `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p>${contents}</w:p><w:sectPr><w:pgSz/></w:sectPr></w:body></w:document>`,
  });
  const empty = { load, items: [] };
  const margin = { load, text: "", tables: empty, fields: empty, inlinePictures: empty };
  const section = { getHeader: () => margin, getFooter: () => margin };
  const document = {
    load,
    changeTrackingMode: "Off",
    getSelection: () => document.selection,
    sections: { load, items: [section], getFirst: () => section },
    contentControls: { load, items: [] },
    body: {
      paragraphs,
      getOoxml: () => xml(document.extra ?? ""),
      getTrackedChanges: () => ({
        load,
        items: paragraphs.items.flatMap((p) => p.getRange("Content").getTrackedChanges().items),
      }),
      getComments: () => threads,
      insertText() {
        assert.fail("Do not overwrite the document");
      },
      insertParagraph: (text) => paragraph(text),
    },
    getParagraphByUniqueLocalId: (key) => paragraphs.items.find((p) => p.uniqueLocalId === key),
  };
  function message(collection, content) {
    const m = {
      id: uid(),
      content,
      authorName: "Taylor",
      creationDate: new Date("2026-02-20T00:00Z"),
      load,
      delete() {
        collection.items.splice(collection.items.indexOf(this), 1);
      },
    };
    collection.items.push(m);
    return m;
  }
  function comment(p, text) {
    const replies = { items: [], load };
    return Object.assign(message(threads, text), {
      resolved: false,
      replies,
      reply: (content) => message(replies, content),
      getRange: () => ({ paragraphs: { getFirst: () => p } }),
    });
  }
  function paragraph(before, after = before, styleBuiltIn = "Normal") {
    const p = {
      load,
      uniqueLocalId: uid(),
      before,
      after,
      styleBuiltIn,
      tableNestingLevel: 0,
      isListItem: false,
      get text() {
        return p.after;
      },
      getOoxml: () => xml(p.xml ?? "<w:r><w:t>text</w:t></w:r>"),
      parentContentControlOrNullObject: { load, isNullObject: true },
    };
    function replace(start, length, text, at) {
      calls.push([p.after.slice(start, start + length), text, at, document.changeTrackingMode]);
      if (p.fail) throw new Error("Protected content");
      if (at === "End") start += length;
      p.after = p.after.slice(0, start) + text + p.after.slice(start + (at === "Replace" ? length : 0));
      if (document.changeTrackingMode === "Off") p.before = p.after;
    }
    p.getRange = (location) => {
      assert.equal(location, "Content");
      return {
        select: () => calls.push(["select", p.uniqueLocalId]),
        getReviewedText: (version) => ({ value: version === "Original" ? p.before : p.after }),
        getTrackedChanges: () => ({
          load,
          items:
            p.marks ??
            (p.before === p.after
              ? []
              : [
                  {
                    author: "Sam",
                    type: "Added",
                    text: p.after,
                    accept() {
                      calls.push(["accept", p.uniqueLocalId]);
                      p.before = p.after;
                    },
                    reject() {
                      calls.push(["reject", p.uniqueLocalId]);
                      p.after = p.before;
                    },
                  },
                ]),
        }),
        insertComment: (text) => comment(p, text),
        insertText: (text, at) => replace(0, p.after.length, text, at),
        search(needle) {
          assert(needle);
          const items = [];
          for (let i = p.after.indexOf(needle); i >= 0; i = p.after.indexOf(needle, i + needle.length)) {
            const start = i;
            items.push({
              text: needle,
              insertText: (text, at) => replace(start, needle.length, text, at),
              select: () => calls.push(["hit", p.uniqueLocalId, start, needle]),
              compareLocationWith: (range) => ({
                value:
                  range.start === start && range.paragraphs.items[0] === p && range.text === needle
                    ? "Equal"
                    : "Unrelated",
              }),
            });
          }
          return { load, items };
        },
      };
    };
    paragraphs.items.push(p);
    return p;
  }
  const ctx = { document, sync: async () => {} };
  globalThis.Office = {
    HostType: { Word: "Word" },
    onReady: async () => ({ host: "Word" }),
    context: { requirements: { isSetSupported: (name, version) => name === "WordApi" && version === "1.6" } },
  };
  globalThis.Word = { run: (callback) => callback(ctx) };
  t.after(() => {
    delete globalThis.Office;
    delete globalThis.Word;
  });
  t.mock.method(globalThis, "setTimeout", (fn) => {
    next = fn;
    return fn;
  });
  t.mock.method(globalThis, "clearTimeout", (fn) => {
    if (fn === next) next = null;
  });
  const api = {
    doc: null,
    actions,
    statuses,
    details,
    calls,
    document,
    paragraph,
    paragraphs,
    comment,
    threads,
    select(p, text, start = p.after.indexOf(text)) {
      document.selection = { load, text, start, paragraphs: { load, items: [p] } };
    },
    async dispatch(action) {
      actions.push(action);
      if (action.type === "import") api.doc = { ...action.doc, id: "imported", revision: 1 };
      else {
        const { type, expectedRevision, ...data } = action;
        assert.equal(type, "native");
        assert.equal(expectedRevision, api.doc.revision);
        api.doc = { ...api.doc, ...data, revision: expectedRevision + 1 };
      }
      return api.doc;
    },
    connect: (mode = "pull", canEdit = () => true) =>
      connectWord({
        mode,
        canEdit,
        getDoc: () => api.doc,
        dispatch: api.dispatch,
        onStatus: (value, info) => {
          statuses.push(value);
          details.push(info);
        },
      }),
    async poll() {
      assert(next, `No poll scheduled: ${statuses.at(-1)}`);
      const current = next;
      next = null;
      await current();
    },
    stopped: () => !next,
  };
  return api;
}

test("requires a Word 1.6 host before writing", async (t) => {
  const f = fixture(t);
  Office.context.requirements.isSetSupported = () => false;
  await assert.rejects(f.connect("push"), /1\.6/);
  assert.deepEqual(f.calls, []);
  assert(f.stopped());
});

test("pull imports native revisions and threads, then recognizes partial edits, accept and reject", async (t) => {
  const f = fixture(t);
  f.paragraph("Agreement", "Agreement", "Title");
  const a = f.paragraph("30 days", "20 days");
  const b = f.paragraph("one", "two", "Heading2");
  const thread = f.comment(a, "Why?");
  thread.reply("Timing");
  const connection = await f.connect();
  assert.equal(f.doc.title, "Agreement");
  assert.equal(f.doc.clauses[2].kind, "heading");
  assert.equal(f.doc.clauses[1].text, "30 days");
  assert.equal(f.doc.changes[0].author, "Sam");
  const change = f.doc.changes[0];
  const comment = f.doc.comments[0];
  assert.equal(comment.clauseId, f.doc.clauses[1].id);
  assert.equal(comment.replies[0].createdAt, "2026-02-20T00:00:00.000Z");
  await f.poll();
  assert.equal(f.actions.length, 1);
  a.after = "15 days";
  thread.reply("Agreed");
  thread.resolved = true;
  await f.poll();
  assert.equal(f.actions[1].expectedRevision, 1);
  assert.equal(f.doc.changes[0].id, change.id);
  assert.equal(f.doc.changes[0].after, "15 days");
  assert.equal(f.doc.comments[0].id, comment.id);
  assert.equal(f.doc.comments[0].replies[1].text, "Agreed");
  assert(f.doc.comments[0].resolved);
  a.before = a.after;
  b.after = b.before;
  thread.delete();
  await f.poll();
  assert.deepEqual(
    f.doc.changes.map((c) => c.status),
    ["accepted", "rejected"],
  );
  assert.equal(f.doc.clauses[1].text, "15 days");
  assert.deepEqual(f.doc.comments, []);
  assert.deepEqual(f.calls, []);
  await connection.focus(f.doc.clauses[2].id);
  assert.deepEqual(f.calls, [["select", b.uniqueLocalId]]);
  connection.stop();
  assert(f.stopped());
});

test("push seeds once, mirrors tracked edits only, and makes paragraph-scoped Word decisions", async (t) => {
  const f = fixture(t);
  f.paragraph("");
  f.document.changeTrackingMode = "TrackMineOnly";
  f.doc = {
    id: "sample",
    revision: 4,
    clauses: [
      { id: "a", text: "Due in 30 days", kind: "p" },
      { id: "b", text: "Term", kind: "heading" },
    ],
    changes: [
      { id: "x", clauseId: "a", before: "Due in 30 days", after: "Due in 15 days", status: "tracked" },
      { id: "y", clauseId: "b", before: "Term", after: "Term ends", status: "proposed" },
    ],
    comments: [
      {
        id: "c",
        clauseId: "a",
        author: "Reviewer",
        text: "Check",
        resolved: false,
        replies: [],
        audience: "word",
      },
    ],
  };
  await f.connect("push");
  const [a, b] = f.paragraphs.items;
  assert.equal(a.after, "Due in 15 days");
  assert.equal(b.after, "Term");
  assert.deepEqual(f.calls, [
    ["", "Due in 30 days", "Start", "Off"],
    ["30", "15", "Replace", "TrackAll"],
  ]);
  assert.equal(f.document.changeTrackingMode, "TrackMineOnly");
  f.doc.changes[1].status = "tracked";
  f.doc.comments[0].replies.push({ id: "r", text: "Yes", author: "Reviewer", audience: "word" });
  f.doc.revision++;
  await f.poll();
  assert.equal(b.after, "Term ends");
  assert.equal(f.threads.items[0].replies.items[0].content, "Yes");
  f.doc.changes[0].status = "accepted";
  f.doc.clauses[0].text = a.after;
  f.doc.changes[1].status = "rejected";
  f.doc.comments[0].resolved = true;
  f.doc.revision++;
  await f.poll();
  assert.deepEqual(f.calls.slice(-2), [
    ["accept", a.uniqueLocalId],
    ["reject", b.uniqueLocalId],
  ]);
  assert.equal(b.after, "Term");
  assert(f.threads.items[0].resolved);
  await f.poll();
  assert.deepEqual(f.actions, []);
  b.before = b.after = "Termination";
  await f.poll();
  assert.equal(f.doc.comments[0].author, "Reviewer");
  assert.equal(f.doc.comments[0].replies[0].id, "r");
  assert.equal(f.doc.clauses[1].id, "b");
  assert.equal(f.doc.changes.length, 2);
  assert.equal(f.calls.filter((c) => c[0] === "body").length, 0);
});

test("native insertions and deletions keep identities even for duplicate text and retain independent proposals", async (t) => {
  const f = fixture(t);
  f.paragraph("A");
  const p = f.paragraph("A");
  await f.connect();
  const previous = f.doc.clauses[1].id;
  f.doc.changes.push({ id: "x", status: "proposed", before: "A", after: "B", clauseId: previous });
  f.doc.revision++;
  await f.poll();
  f.paragraphs.items.shift();
  f.paragraph("A");
  await f.poll();
  assert.equal(f.doc.clauses[0].id, previous);
  assert.notEqual(f.doc.clauses[1].id, previous);
  assert.equal(f.doc.changes[0].status, "proposed");
  p.after = "C";
  await f.poll();
  assert.deepEqual(
    f.doc.changes.map((c) => c.status),
    ["superseded", "tracked"],
  );
  assert.equal(f.doc.changes[1].after, "C");
});

test("concurrent changes stop sync without overwriting or dispatching", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("A");
  await f.connect();
  p.after = "Word";
  f.doc.clauses[0].text = "Quill";
  f.doc.revision++;
  await f.poll();
  assert.match(f.statuses.at(-1), /Both copies changed/);
  assert(f.stopped());
  assert.deepEqual(f.calls, []);
  assert.equal(f.actions.length, 1);
});

test("a native dispatch conflict never causes a retry from the old app copy", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("A");
  const dispatch = f.dispatch;
  f.dispatch = (action) => {
    if (action.type === "native") throw new Error("Stale revision");
    return dispatch(action);
  };
  await f.connect();
  p.after = "B";
  await f.poll();
  assert(f.stopped());
  assert.match(f.statuses.at(-1), /Stale revision/);
  assert.deepEqual(f.calls, []);
});

test("a failed Word edit restores the original tracking setting and stops", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("A");
  await f.connect();
  p.fail = true;
  f.doc.changes.push({ status: "tracked", clauseId: f.doc.clauses[0].id, before: "A", after: "B" });
  f.doc.revision++;
  await f.poll();
  assert(f.stopped());
  assert.match(f.statuses.at(-1), /Protected content/);
  assert.equal(f.document.changeTrackingMode, "Off");
});

test("real sample and state reducer round-trip proposals, threads, and native decisions", async (t) => {
  const f = fixture(t);
  f.paragraph("");
  let saved = create("sample");
  saved.comments[0].audience = "word";
  f.doc = view(saved);
  f.dispatch = async (action) => {
    saved = update(saved, action, "Alex");
    f.doc = view(saved);
    return f.doc;
  };
  await f.connect("push");
  assert.equal(f.paragraphs.items.length, saved.clauses.length);
  assert.equal(f.threads.items.length, saved.comments.filter((c) => c.audience === "word").length);
  const proposals = saved.changes.filter((c) => c.status === "proposed");
  assert(proposals.length);
  await f.dispatch({
    type: "decide",
    ids: proposals.map((c) => c.id),
    status: "tracked",
    expectedRevision: saved.revision,
  });
  await f.poll();
  assert.equal(f.stopped(), false, f.statuses.at(-1));
  for (const change of proposals) {
    const native = f.paragraphs.items[saved.clauses.findIndex((c) => c.id === change.clauseId)];
    assert.equal(native.after, change.after);
    native.before = native.after;
  }
  f.threads.items[0].reply("Native response");
  await f.poll();
  assert.equal(f.stopped(), false, f.statuses.at(-1));
  assert.equal(saved.changes.filter((c) => c.status === "accepted").length, proposals.length);
  assert.equal(saved.comments[0].replies.at(-1).text, "Native response");
  const revision = saved.revision;
  await f.poll();
  assert.equal(saved.revision, revision);
});

test("preserves an accepted revision when another edit follows between polls", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("Original", "First");
  await f.connect();
  p.before = "First";
  p.after = "Second";
  await f.poll();
  assert.deepEqual(
    f.doc.changes.map((c) => [c.status, c.after]),
    [
      ["accepted", "First"],
      ["tracked", "Second"],
    ],
  );
});

test("does not accept unrelated formatting changes with a text revision", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("Before", "After");
  p.marks = [{ type: "Formatted" }, { type: "Added", text: p.after }];
  await f.connect();
  f.doc.changes[0].status = "accepted";
  f.doc.clauses[0].text = p.after;
  f.doc.revision++;
  await f.poll();
  assert(f.stopped());
  assert.match(f.statuses.at(-1), /formatting/);
  assert.deepEqual(f.calls, []);
});

test("matching a proposal in Word keeps the suggestion ID and rationale", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("Original");
  await f.connect();
  const suggestion = {
    id: "proposal",
    status: "proposed",
    clauseId: f.doc.clauses[0].id,
    before: "Original",
    after: "Updated",
    reason: "Check the notice period",
  };
  f.doc.changes.push(suggestion);
  f.doc.revision++;
  await f.poll();
  p.after = "Updated";
  await f.poll();
  assert.deepEqual(f.doc.changes, [{ ...suggestion, status: "tracked" }]);
  assert.deepEqual(f.calls, []);
});

test("an unsaved or stale app snapshot cannot rewrite the Word document", async (t) => {
  const f = fixture(t);
  f.paragraph("Original");
  await f.connect();
  f.doc.clauses[0].text = "Unsaved";
  await f.poll();
  assert(f.stopped());
  assert.match(f.statuses.at(-1), /saved revision/);
  assert.deepEqual(f.calls, []);
});

test("a repeated target pauses without replacing the paragraph", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("30 or 30");
  const other = f.paragraph("30 or 30");
  await f.connect();
  f.doc.changes.push({
    status: "tracked",
    clauseId: f.doc.clauses[0].id,
    before: "30 or 30",
    after: "30 or 60",
  });
  f.doc.revision++;
  await f.poll();
  assert.deepEqual(f.calls, []);
  assert.equal(p.after, "30 or 30");
  assert.equal(other.after, "30 or 30");
  assert(f.stopped());
  assert.match(f.statuses.at(-1), /ambiguous/);
  assert.equal(f.actions.length, 1);
});

test("explicit selection binds exact Word paragraph and UTF-16 offsets; evidence focuses only the hit", async (t) => {
  const f = fixture(t);
  f.paragraph("💡 Pay within 30 days.");
  const p = f.paragraph("💡 Pay within 30 days.");
  const bridge = await f.connect();
  f.select(p, "30 days");
  const selection = await bridge.captureSelection();
  assert.deepEqual(selection, {
    clauseId: f.doc.clauses[1].id,
    start: 14,
    end: 21,
    quote: "30 days",
    revision: 1,
  });
  assert.deepEqual(f.calls, []);
  await bridge.focus(selection.clauseId, selection);
  await bridge.focus(selection.clauseId, { ...selection, start: 0 });
  await bridge.focus(selection.clauseId, { ...selection, quote: "30" });
  p.before = p.after = "Changed within 30 days.";
  await bridge.focus(selection.clauseId, selection);
  await assert.rejects(bridge.captureSelection(), /changed/);
  assert.deepEqual(f.calls, [["hit", p.uniqueLocalId, 14, "30 days"]]);
});

test("empty, moved, multi-paragraph, repeated, tracked, foreign and rich selections fail closed", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("X or X");
  const q = f.paragraph("B", "C");
  const bridge = await f.connect();
  f.select(p, "");
  await assert.rejects(bridge.captureSelection(), /single/);
  f.select(p, "X");
  await assert.rejects(bridge.captureSelection(), /ambiguous/);
  f.select(p, "or", 0);
  await assert.rejects(bridge.captureSelection(), /moved/);
  f.document.selection.paragraphs.items.push(q);
  await assert.rejects(bridge.captureSelection(), /single/);
  f.select(q, "C");
  await assert.rejects(bridge.captureSelection(), /resolve/);
  f.select({ uniqueLocalId: "other story" }, "or", 2);
  await assert.rejects(bridge.captureSelection(), /changed/);
  f.select(p, "or");
  p.xml = "<w:hyperlink/>";
  await assert.rejects(bridge.captureSelection(), /rich/);
  assert.deepEqual(f.calls, []);
});

test("blank-copy guard rejects text, whitespace, extra paragraphs, comments, controls, hidden objects and revisions", async (t) => {
  const f = fixture(t);
  f.doc = {
    id: "test",
    revision: 1,
    clauses: [{ id: "p", kind: "p", text: "Copy" }],
    comments: [],
    changes: [],
  };
  const p = f.paragraph("Saved");
  const reject = () => assert.rejects(f.connect("push"), /blank/);
  await reject();
  p.before = p.after = " ";
  await reject();
  p.before = p.after = "";
  f.paragraph("");
  await reject();
  f.paragraphs.items.pop();
  const note = f.comment(p, "Important");
  await reject();
  note.delete();
  f.document.contentControls.items.push({});
  await reject();
  f.document.contentControls.items.pop();
  const header = f.document.sections.getFirst().getHeader("Primary");
  header.text = "Confidential";
  await reject();
  header.text = "";
  for (const extra of ["<w:drawing/>", "<w:tbl/>", "<w:fldSimple/>", "<w:sdt/>", "<w:bookmarkStart/>"]) {
    f.document.extra = extra;
    await reject();
  }
  f.document.extra = "";
  p.marks = [{ type: "Formatted" }];
  await reject();
  assert.deepEqual(f.calls, []);
});

test("only explicitly shared threads and replies reach Word; native updates keep internal discussion", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("Original");
  const native = f.comment(p, "Native");
  native.reply("Already there");
  const bridge = await f.connect();
  const thread = f.doc.comments[0];
  assert.equal(thread.audience, "word");
  assert.equal(thread.replies[0].audience, "word");
  const internal = { id: "private", text: "Secret", audience: "internal" };
  thread.replies.push(internal);
  for (const audience of [undefined, "external", "internal", "private"]) {
    f.doc.comments.push({
      ...thread,
      id: String(audience),
      audience,
      text: "Confidential",
      replies: [{ id: "r", text: "No", audience: "word" }],
    });
  }
  f.doc.revision++;
  assert(!bridge.pending());
  native.reply("Word response");
  await f.poll();
  assert.equal(f.doc.comments.length, 5);
  assert.deepEqual(
    f.doc.comments[0].replies.map((r) => r.text),
    ["Already there", "Secret", "Word response"],
  );
  f.doc.comments[0].replies.push({ id: "r2", text: "Publish", audience: "word" });
  f.doc.revision++;
  assert(bridge.pending());
  await f.poll();
  assert(!bridge.pending());
  assert.equal(f.threads.items.length, 1);
  assert.deepEqual(
    native.replies.items.map((r) => r.content),
    ["Already there", "Word response", "Publish"],
  );
  native.delete();
  await f.poll();
  assert.equal(f.doc.comments.find((c) => c.id === thread.id).audience, "internal");
  assert.equal(f.doc.comments.find((c) => c.id === thread.id).replies[1].text, "Secret");
  await f.poll();
  assert.equal(f.threads.items.length, 0);
});

test("resume relinks matching paragraphs, revisions and thread IDs without dispatch or remote writes", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("A", "B");
  const thread = f.comment(p, "Note");
  thread.reply("Yes");
  (await f.connect()).stop();
  const prior = structuredClone(f.doc);
  p.uniqueLocalId = "new-session";
  thread.id = "new-thread";
  const bridge = await f.connect("resume");
  assert.equal(f.actions.length, 1);
  assert.deepEqual(f.calls, []);
  thread.reply("New");
  await f.poll();
  assert.deepEqual(f.doc.clauses, prior.clauses);
  assert.deepEqual(f.doc.changes, prior.changes);
  assert.equal(f.doc.comments[0].id, prior.comments[0].id);
  assert.deepEqual(f.doc.comments[0].replies[0], prior.comments[0].replies[0]);
  bridge.stop();
  p.after = "Different";
  await assert.rejects(f.connect("resume"), /differ/);
  assert.equal(f.actions.length, 2);
});

test("retry after manual reconciliation keeps document and clause IDs; overlap never merges", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("A");
  const bridge = await f.connect();
  const saved = f.doc.clauses[0].id;
  p.before = p.after = "Word";
  f.doc.clauses[0].text = "Quill";
  f.doc.revision++;
  await f.poll();
  const info = f.details.at(-1);
  assert.equal(info.state, "paused");
  assert.equal(info.canMerge, false);
  assert.deepEqual(info.items, [{ label: "Paragraph 1", word: "Word", quill: "Quill", conflict: true }]);
  await bridge.merge();
  assert(f.stopped());
  p.before = p.after = "Quill";
  await bridge.retry();
  assert(!f.stopped());
  p.before = p.after = "Later";
  await f.poll();
  assert.equal(f.doc.clauses[0].id, saved);
  assert.equal(f.doc.clauses[0].text, "Later");
  assert.equal(f.actions.length, 2);
  assert.deepEqual(f.calls, []);
});

test("independent edits merge only on explicit approval and after rechecking both copies", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("A");
  const q = f.paragraph("B");
  const bridge = await f.connect();
  p.before = p.after = "Word";
  f.doc.changes.push({
    clauseId: f.doc.clauses[1].id,
    id: "tracked",
    status: "tracked",
    before: "B",
    after: "Quill",
  });
  f.doc.revision++;
  await f.poll();
  assert.equal(f.details.at(-1).canMerge, true);
  assert.equal(f.calls.length, 0);
  p.before = p.after = "Changed again";
  await bridge.merge();
  assert(f.stopped());
  assert.equal(f.calls.length, 0);
  assert.equal(f.details.at(-1).items[0].word, "Changed again");
  await bridge.merge();
  assert(!f.stopped(), f.statuses.at(-1));
  assert.equal(q.before, "B");
  assert.equal(q.after, "Quill");
  assert.equal(f.doc.clauses[0].text, "Changed again");
  assert.equal(f.doc.changes[0].id, "tracked");
  assert.equal(f.actions.at(-1).expectedRevision, 2);
  assert.equal(f.calls.length, 1);
  await f.poll();
  assert.equal(f.calls.length, 1);
});

test("multi-author and same-author independent revisions require native decisions", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("Before", "After");
  for (const author of ["Sam", "Taylor"]) {
    p.marks = [
      { author: "Sam", type: "Deleted", text: p.before },
      { author, type: "Added", text: p.after },
    ];
    const bridge = await f.connect();
    assert(f.doc.changes[0].nativeOnly);
    if (author === "Taylor") assert.equal(f.doc.changes[0].author, "Sam, Taylor");
    f.doc.changes[0].status = "accepted";
    f.doc.clauses[0].text = "After";
    f.doc.revision++;
    await f.poll();
    assert.match(f.statuses.at(-1), /Multiple revisions/);
    assert.deepEqual(f.calls, []);
    bridge.stop();
  }
});

test("tables, controls and rich runs block the entire batch before any writes", async (t) => {
  const f = fixture(t);
  f.paragraph("A");
  const p = f.paragraph("B");
  for (const props of [
    { tableNestingLevel: 1 },
    { isListItem: true },
    { xml: "<w:r><w:rPr><w:b/></w:rPr></w:r>" },
    { xml: "<w:fldSimple/>" },
    {
      parentContentControlOrNullObject: {
        isNullObject: false,
        load() {
          return this;
        },
      },
    },
  ]) {
    Object.assign(p, { tableNestingLevel: 0, isListItem: false, xml: null }, props);
    const bridge = await f.connect();
    f.doc.clauses.forEach((c) => (c.text += " modified"));
    f.doc.revision++;
    await f.poll();
    assert.match(f.statuses.at(-1), /rich paragraphs/);
    assert.deepEqual(f.calls, []);
    bridge.stop();
  }
});

test("viewer and revoked role cannot import or write", async (t) => {
  const f = fixture(t);
  f.paragraph("A");
  let allow = false;
  await assert.rejects(
    f.connect("pull", () => allow),
    /reviewer/,
  );
  assert.equal(f.actions.length, 0);
  allow = true;
  await f.connect("pull", () => allow);
  allow = false;
  f.doc.clauses[0].text = "B";
  f.doc.revision++;
  await f.poll();
  assert(f.stopped());
  assert.deepEqual(f.calls, []);
});

test("a failed dispatch can retry against the latest revision without losing private changes", async (t) => {
  const f = fixture(t);
  const p = f.paragraph("A");
  const save = f.dispatch;
  let fail = true;
  f.dispatch = (action) => {
    if (action.type === "native" && fail) {
      fail = false;
      throw new Error("Offline");
    }
    return save(action);
  };
  const bridge = await f.connect();
  p.before = p.after = "B";
  await f.poll();
  assert(f.stopped());
  f.doc.comments.push({
    id: "local",
    clauseId: f.doc.clauses[0].id,
    audience: "internal",
    text: "Private",
    replies: [],
  });
  f.doc.revision++;
  await bridge.retry();
  assert(!f.stopped());
  assert.equal(f.doc.comments[0].text, "Private");
  assert.equal(f.doc.clauses[0].text, "B");
  assert.equal(f.actions.at(-1).expectedRevision, 2);
  assert.equal(f.threads.items.length, 0);
});

test("native deletion cannot strand Quill-only notes or erase their history", async (t) => {
  const f = fixture(t);
  f.paragraph("A");
  f.paragraph("B");
  await f.connect();
  f.doc.comments.push({
    id: "note",
    clauseId: f.doc.clauses[1].id,
    audience: "internal",
    text: "Private",
    replies: [],
  });
  f.doc.revision++;
  f.paragraphs.items.pop();
  await f.poll();
  assert(f.stopped());
  assert.match(f.statuses.at(-1), /Quill notes/);
  assert(!JSON.stringify(f.details.at(-1)).includes("Private"));
  assert.equal(f.actions.length, 1);
  assert.equal(f.doc.comments[0].text, "Private");
});

test("tracking an AI proposal writes a Word tracked change on a supported paragraph", async (t) => {
  const f = fixture(t);
  f.paragraph("");
  const before = "Provider shall perform the services described in one or more statements of work.";
  const after = `${before} Any change in scope must be agreed in writing.`;
  let saved = create("scope", {
    title: "Scope",
    clauses: [{ id: "p1", kind: "p", text: before }],
  });
  saved = update(
    saved,
    {
      type: "run",
      expectedRevision: saved.revision,
      settings: defaults,
      aiFindings: [
        {
          clauseId: "p1",
          start: 0,
          end: before.length,
          quote: before,
          after,
          reason: "Scope changes should be recorded in a signed writing.",
          priority: "Medium",
          title: "Require written scope changes",
        },
      ],
    },
    "Alex",
  );
  const proposal = saved.changes.find((change) => change.source === "ai");
  assert.equal(proposal.status, "proposed");
  f.doc = view(saved);
  f.dispatch = async (action) => {
    saved = update(saved, action, "Alex");
    f.doc = view(saved);
    return f.doc;
  };
  await f.connect("push");
  await f.dispatch({
    type: "decide",
    ids: [proposal.id],
    status: "tracked",
    expectedRevision: saved.revision,
  });
  await f.poll();
  assert.equal(f.stopped(), false, f.statuses.at(-1));
  assert.equal(f.paragraphs.items[0].after, after);
  assert.equal(saved.changes.find((change) => change.id === proposal.id).status, "tracked");
});
