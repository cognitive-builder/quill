import { diffWordsWithSpace } from "diff";
import { DOMParser } from "@xmldom/xmldom";

const id = () => crypto.randomUUID();
const ensure = (ok, message) => {
  if (!ok) throw new Error(message);
};
const style = { title: "Title", heading: "Heading1", p: "Normal" };
const kind = (name) => (name === "Title" ? "title" : /^Heading\d$/.test(name) ? "heading" : "p");
const byId = (items) => new Map(items.map((item) => [item.id, item]));
const tracked = (doc) =>
  new Map(doc.changes.filter((c) => c.status === "tracked").map((c) => [c.clauseId, c]));
const shared = (item) => item.audience === "word";
const publicThreads = (doc) =>
  doc.comments.filter(shared).map((c) => ({ ...c, replies: c.replies.filter(shared) }));
const threadValue = (c) => [c.clauseId, c.text, c.resolved, c.replies.map((r) => [r.id, r.text])];

// Only compare what Word can represent. Proposals, attribution and decision history
// belong to Quill; Word assigns its own author and timestamp on every insert.
function projection(doc) {
  const pending = tracked(doc);
  return JSON.stringify({
    rows: doc.clauses.map((c) => [c.id, c.kind, c.text, pending.get(c.id)?.after ?? c.text]),
    comments: publicThreads(doc)
      .map((c) => [c.id, ...threadValue(c)])
      .sort(([a], [b]) => a.localeCompare(b)),
  });
}

function validate(doc) {
  ensure(doc.clauses.length, "Quill needs at least one paragraph.");
  const pending = tracked(doc);
  ensure(
    pending.size === doc.changes.filter((c) => c.status === "tracked").length,
    "Resolve overlapping changes in Word.",
  );
  for (const clause of doc.clauses) {
    const change = pending.get(clause.id);
    ensure(
      !change || (change.before === clause.text && change.after !== clause.text),
      "Stale or empty redline.",
    );
    ensure(!/[\r\n\v\f\u0007]/.test(clause.text + (change?.after ?? "")), "Use one paragraph per clause.");
  }
}

// Local IDs survive insertions, reordering, and duplicate paragraph text within a
// Word session. Never persist Office proxy objects across Word.run calls.
function link(map, key, preferred) {
  ensure(key != null && key !== "", "Missing native Word identifier.");
  if (!map.has(key)) map.set(key, preferred ?? id());
  return map.get(key);
}

/** @param {Word.RequestContext} ctx */
async function read(ctx, ids, seed = undefined, sent = new Map()) {
  const { document } = ctx;
  document.load("changeTrackingMode");
  const paragraphs = document.body.paragraphs.load("uniqueLocalId,styleBuiltIn,tableNestingLevel,isListItem");
  const threads = document.body.getComments().load("id,authorName,creationDate,content,resolved");
  await ctx.sync();
  const rows = paragraphs.items.map((p, i) => {
    const range = p.getRange("Content");
    return {
      id: link(ids.paragraphs, p.uniqueLocalId, seed?.[i]?.id),
      kind: kind(p.styleBuiltIn),
      p,
      range,
      original: range.getReviewedText("Original"),
      current: range.getReviewedText("Current"),
      revisions: range.getTrackedChanges().load("author,type,text,date"),
    };
  });
  const anchors = threads.items.map((thread) => {
    thread.replies.load("id,authorName,creationDate,content");
    return thread.getRange().paragraphs.getFirst().load("uniqueLocalId");
  });
  await ctx.sync();
  const rowIndex = byId(rows);
  ensure(rows.length && rowIndex.size === rows.length, "Could not identify the document paragraphs.");
  const marks = new Map(
    rows.map((r) => [
      r.id,
      JSON.stringify([
        r.p.tableNestingLevel,
        r.p.isListItem,
        r.revisions.items.map((m) => [m.type, m.author, m.text, m.date]),
      ]),
    ]),
  );
  const clauses = rows.map((r) => {
    const revisions = r.revisions.items;
    const edit = sent.get(r.id);
    const pair =
      revisions.length === 2 &&
      revisions[0].author &&
      revisions[0].author === revisions[1].author &&
      revisions.some((m) => m.type === "Added") &&
      revisions.some((m) => m.type === "Deleted");
    if (edit && pair && revisions.every((m) => m.text === edit[m.type]))
      ids.generated.set(r.id, marks.get(r.id));
    const nativeOnly =
      r.p.tableNestingLevel > 0 ||
      r.p.isListItem ||
      revisions.some((m) => !["Added", "Deleted"].includes(m.type) || /[\r\n]/.test(m.text)) ||
      (revisions.length > 1 && (!pair || ids.generated.get(r.id) !== marks.get(r.id))) ||
      (r.original.value !== r.current.value) !== !!revisions.length;
    return { id: r.id, kind: r.kind, text: r.original.value, ...(nativeOnly && { nativeOnly: true }) };
  });
  const clauseIndex = byId(clauses);
  const changes = rows
    .filter((r) => r.original.value !== r.current.value)
    .map((r) => ({
      clauseId: r.id,
      before: r.original.value,
      after: r.current.value,
      status: "tracked",
      ...(clauseIndex.get(r.id).nativeOnly && { nativeOnly: true }),
      author: [...new Set(r.revisions.items.map((m) => m.author || "Word"))].join(", ") || "Word",
    }));
  const refs = new Map();
  function message(m, parent = "") {
    const key = link(ids.messages, `${parent}:${m.id}`);
    refs.set(key, m);
    return {
      id: key,
      audience: "word",
      text: m.content,
      author: m.authorName || "Word",
      createdAt: m.creationDate.toISOString(),
    };
  }
  const comments = threads.items.map((t, i) => {
    const clauseId = ids.paragraphs.get(anchors[i].uniqueLocalId);
    ensure(rowIndex.has(clauseId), "Could not locate a comment in the main document.");
    return {
      ...message(t),
      clauseId,
      resolved: t.resolved,
      replies: t.replies.items.map((r) => message(r, t.id)),
    };
  });
  const doc = { clauses, changes, comments };
  return { doc, rows, refs, marks, signature: JSON.stringify([doc, [...marks]]) };
}

function fromWord(native, previous = { changes: [], comments: [] }) {
  const clauses = byId(native.clauses);
  const remaining = tracked(native);
  const changes = [];
  for (const change of previous.changes) {
    const clause = clauses.get(change.clauseId);
    if (!clause) {
      changes.push(["proposed", "tracked"].includes(change.status) ? { ...change, status: "stale" } : change);
      continue;
    }
    const current = remaining.get(clause.id);
    const matchesProposal =
      change.status === "proposed" && current?.before === change.before && current?.after === change.after;
    if (matchesProposal || (change.status === "tracked" && current && current.before === change.before)) {
      changes.push({
        ...change,
        status: "tracked",
        before: current.before,
        after: current.after,
        ...((change.nativeOnly || current.nativeOnly) && { nativeOnly: !!current.nativeOnly }),
        ...(change.source === "word" && { author: current.author }),
      });
      remaining.delete(clause.id);
    } else if (
      change.status === "tracked" ||
      (change.status === "proposed" && (current || clause.text !== change.before))
    ) {
      // A native edit can supersede an unsent proposal. Retain the old wording
      // as history, never as a live suggestion against the wrong accepted text.
      const accepted = clause.text === change.after;
      const superseded = !accepted && (change.status === "proposed" || clause.text !== change.before);
      changes.push({
        ...change,
        status: accepted ? "accepted" : superseded ? "superseded" : "rejected",
        ...(superseded && { reason: `Superseded by a Word edit. ${change.reason ?? ""}`.trim() }),
      });
    } else {
      changes.push(change);
    }
  }
  for (const change of remaining.values()) {
    changes.push({
      ...change,
      source: "word",
      id: id(),
      title: "Word revision",
      reason: "Edited in Microsoft Word",
      priority: "Medium",
    });
  }
  const old = byId(previous.comments);
  const preserve = (item, prior) =>
    prior ? { ...prior, ...item, author: prior.author, createdAt: prior.createdAt } : item;
  const comments = native.comments.map((c) => {
    const prior = old.get(c.id);
    const replies = byId(prior?.replies ?? []);
    const incoming = c.replies.map((r) => preserve(r, replies.get(r.id)));
    // Keep Quill-only replies in place, even when a native reply disappears.
    prior?.replies.forEach((reply, i) => {
      if (!shared(reply)) incoming.splice(i, 0, reply);
    });
    return { ...preserve(c, prior), replies: incoming };
  });
  const active = byId(comments);
  for (const prior of previous.comments) {
    if (!shared(prior)) comments.push(prior);
    else if (!active.has(prior.id) && prior.replies.some((r) => !shared(r))) {
      // Word deleted the parent. Keep the conversation exclusively in Quill.
      comments.push({
        ...prior,
        audience: "internal",
        replies: prior.replies.map((r) => (shared(r) ? { ...r, audience: "internal" } : r)),
      });
    }
  }
  ensure(
    comments.every((c) => clauses.has(c.clauseId)),
    "Word removed a paragraph with Quill notes. Restore it in Word or start a separate review.",
  );
  return { clauses: native.clauses, changes, comments };
}

// Inspect only the main content of a range's Flat OPC package, never its styles
// or the text of unrelated parts. Unknown structures fail closed.
const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
function plainXml(xml, blank = false) {
  if (!xml || xml.length > 8_000_000 || /<!DOCTYPE|<!ENTITY/i.test(xml)) return false;
  const parsed = new DOMParser().parseFromString(xml, "application/xml");
  const body = parsed.getElementsByTagNameNS(W, "body")[0];
  if (!body || body.getElementsByTagNameNS(W, "p").length !== 1) return false;
  const allowed = new Set(["p", "pPr", "pStyle", "r", "t", "sectPr", "proofErr"]);
  if (!blank) {
    for (const name of ["ins", "del", "delText", "commentRangeStart", "commentRangeEnd", "commentReference"])
      allowed.add(name);
  }
  for (const child of Array.from(body.getElementsByTagName("*"))) {
    if (child.parentNode?.nodeName === body.nodeName && child.localName === "sectPr") {
      if (
        blank &&
        ["headerReference", "footerReference"].some((name) => child.getElementsByTagNameNS(W, name).length)
      )
        return false;
      continue;
    }
    if (child.parentNode?.nodeName.endsWith(":sectPr")) continue;
    if (child.namespaceURI !== W || !allowed.has(child.localName)) return false;
    if (blank && child.localName === "t" && child.textContent) return false;
  }
  return true;
}

function guardParagraph(row) {
  const p = row.p;
  const control = p.parentContentControlOrNullObject.load("id");
  const xml = p.getOoxml();
  return () =>
    ensure(
      p.tableNestingLevel === 0 && !p.isListItem && control.isNullObject && plainXml(xml.value),
      "Edit tables, lists, controls and rich paragraphs in Word.",
    );
}

// Word 1.6 has no portable character-offset API. Require a single literal
// match in both the accepted string and Word's own search results.
function locate(range, text, quote) {
  ensure(
    quote?.trim() && quote.length <= 250 && !/[\^\\\x00-\x1f]/.test(quote),
    "Select plain text within one paragraph (up to 250 characters).",
  );
  ensure(
    text.includes(quote) && text.indexOf(quote) === text.lastIndexOf(quote),
    "Missing or ambiguous wording. Select more context or edit in Word.",
  );
  const hits = range.search(quote, { matchCase: true, matchWildcards: false }).load("text");
  return () => {
    ensure(hits.items.length === 1 && hits.items[0].text === quote, "No unique exact match. Edit in Word.");
    return hits.items[0];
  };
}

function prepareText(row, before, after) {
  const original = row.range.getReviewedText("Original");
  const current = row.range.getReviewedText("Current");
  const parts = diffWordsWithSpace(before, after, { maxEditLength: 2000 });
  if (!parts) throw new Error("This edit is too large for a Word redline.");
  const unchanged = (part) => !part.added && !part.removed;
  const start = unchanged(parts[0]) ? parts[0].value.length : 0;
  const end = unchanged(parts.at(-1)) ? parts.at(-1).value.length : 0;
  const remove = before.slice(start, before.length - end);
  const insert = after.slice(start, after.length - end);
  const edgeInsert = !remove && (!start || !end);
  const needle = remove || parts[0].value.slice(-80);
  const match = !edgeInsert && locate(row.range, before, needle);
  return () => {
    ensure(original.value === before && current.value === before, "Word changed during sync.");
    const target = edgeInsert ? row.range : match();
    return {
      Added: insert,
      Deleted: remove,
      write: () =>
        target.insertText(insert, edgeInsert ? (start ? "End" : "Start") : remove ? "Replace" : "End"),
    };
  };
}

/** @param {Word.RequestContext} ctx */
async function withTracking(ctx, mode, run) {
  const previous = ctx.document.changeTrackingMode;
  if (previous === mode) {
    await run();
    return ctx.sync();
  }
  try {
    ctx.document.changeTrackingMode = mode;
    await ctx.sync();
    await run();
    await ctx.sync();
  } finally {
    ctx.document.changeTrackingMode = previous;
    await ctx.sync();
  }
}

async function writeComments(ctx, ids, frame, threads) {
  const rows = byId(frame.rows);
  const created = [];
  for (const c of threads) {
    let thread = frame.refs.get(c.id);
    if (!thread) {
      thread = rows.get(c.clauseId).range.insertComment(c.text);
      created.push([thread.load("id"), c.id]);
    }
    if (!c.resolved && frame.refs.get(c.id)?.resolved) thread.resolved = false;
    for (const reply of c.replies) {
      const ref = frame.refs.get(reply.id);
      if (!ref) created.push([thread.reply(reply.text).load("id"), reply.id, thread]);
    }
    if (c.resolved && !frame.refs.get(c.id)?.resolved) thread.resolved = true;
  }
  await ctx.sync();
  for (const [ref, key, parent] of created) ids.messages.set(`${parent?.id ?? ""}:${ref.id}`, key);
}

async function apply(ctx, ids, frame, doc, check) {
  validate(doc);
  const threads = publicThreads(doc);
  const next = byId(threads);
  for (const native of frame.doc.comments) {
    const c = next.get(native.id);
    ensure(
      c &&
        c.text === native.text &&
        c.clauseId === native.clauseId &&
        native.replies.every((r, i) => c.replies[i]?.id === r.id && c.replies[i].text === r.text),
      "Edit or remove existing Word comments in Word.",
    );
  }
  const anchors = new Set(threads.filter((c) => !frame.refs.has(c.id)).map((c) => c.clauseId));
  const pending = tracked(doc);
  const guards = [],
    decisions = [],
    writes = [];
  doc.clauses.forEach((c, i) => {
    const row = frame.rows[i];
    ensure(
      row?.id === c.id && frame.rows.length === doc.clauses.length && c.kind === row.kind,
      "Edit document structure and styles in Word.",
    );
    const before = row.original.value;
    const after = row.current.value;
    const target = pending.get(c.id)?.after ?? c.text;
    const edit = before !== c.text || after !== target;
    if (edit || anchors.has(c.id)) guards.push(guardParagraph(row));
    if (!edit) return;
    const marks = row.revisions.items;
    ensure(
      !marks.some((m) => !["Added", "Deleted"].includes(m.type) || /[\r\n]/.test(m.text)),
      "Review formatting or paragraph-break revisions in Word first.",
    );
    ensure((before !== after) === !!marks.length, "Ambiguous native revisions. Review in Word first.");
    if (marks.length) {
      ensure(
        marks.length === 1 ||
          (marks.length === 2 &&
            new Set(marks.map((m) => m.type)).size === 2 &&
            marks[0].author === marks[1].author &&
            ids.generated.get(c.id) === frame.marks.get(c.id)),
        "Multiple revisions or authors. Decide each change in Word.",
      );
      ensure(
        target === c.text && (c.text === after || c.text === before),
        "Decide existing revisions in Word first.",
      );
      decisions.push(() => {
        for (const mark of marks) {
          if (c.text === after) mark.accept();
          else mark.reject();
        }
      });
    } else {
      ensure(before === c.text || c.text === target, "Apply one edit at a time in Word.");
      writes.push({ id: c.id, tracked: target !== c.text, prepare: prepareText(row, before, target) });
    }
  });
  // Validate the entire plan before submitting even one decision or write.
  await ctx.sync();
  guards.forEach((verify) => verify());
  const plan = writes.map((entry) => ({ ...entry, ...entry.prepare() }));
  check();
  if (decisions.length) {
    decisions.forEach((decide) => decide());
    await ctx.sync();
  }
  for (const tracked of [false, true]) {
    const batch = plan.filter((p) => p.tracked === tracked);
    if (!batch.length) continue;
    check();
    await withTracking(ctx, tracked ? "TrackAll" : "Off", () => {
      check();
      batch.forEach((p) => p.write());
    });
  }
  check();
  if (threads.length) await writeComments(ctx, ids, frame, threads);
  const sent = new Map(plan.filter((p) => p.tracked).map((p) => [p.id, p]));
  const actual = await read(ctx, ids, undefined, sent);
  ensure(
    projection(actual.doc) === projection(doc),
    "Word did not match the requested changes. Check both copies.",
  );
  return actual;
}

/** @param {Word.RequestContext} ctx */
async function createCopy(ctx, ids, doc, check) {
  const { document } = ctx;
  ensure(
    !doc.clauses.some((c) => c.nativeOnly) &&
      !doc.changes.some((c) => c.status === "tracked" && c.nativeOnly),
    "This review has native-only content. Use the original Word file.",
  );
  const blank = "Create a copy only in a new, completely blank Word document.";
  const inspect = () => {
    const xml = document.body.getOoxml();
    const sections = document.sections.load("items");
    const section = document.sections.getFirst();
    const types = /** @type {const} */ (["Primary", "EvenPages", "FirstPage"]);
    const margins = types.flatMap((type) =>
      [section.getHeader(type), section.getFooter(type)].map((body) => ({
        body: body.load("text"),
        contents: [body.tables, body.inlinePictures, body.fields].map((collection) =>
          collection.load("items"),
        ),
      })),
    );
    const changes = document.body.getTrackedChanges().load("items");
    const controls = document.contentControls.load("items");
    const comments = document.body.getComments().load("items");
    const paragraphs = document.body.paragraphs.load("text,styleBuiltIn,tableNestingLevel,isListItem");
    return () => {
      const p = paragraphs.items[0];
      ensure(
        sections.items.length === 1 &&
          margins.every(
            ({ body, contents }) =>
              (body.text === "" || body.text === "\r") && contents.every((c) => !c.items.length),
          ) &&
          !changes.items.length &&
          !controls.items.length &&
          !comments.items.length &&
          paragraphs.items.length === 1 &&
          p.text === "" &&
          p.styleBuiltIn === "Normal" &&
          p.tableNestingLevel === 0 &&
          !p.isListItem &&
          plainXml(xml.value, true),
        blank,
      );
      return p;
    };
  };
  document.load("changeTrackingMode");
  const verify = inspect();
  await ctx.sync();
  verify();
  check();
  await withTracking(ctx, "Off", async () => {
    const recheck = inspect();
    await ctx.sync();
    const paragraph = recheck();
    check();
    const [first, ...rest] = doc.clauses;
    paragraph.getRange("Content").insertText(first.text, "Start");
    paragraph.styleBuiltIn = style[first.kind];
    for (const c of rest) document.body.insertParagraph(c.text, "End").styleBuiltIn = style[c.kind];
  });
  const frame = await read(ctx, ids, doc.clauses);
  ensure(
    !frame.doc.changes.length &&
      !frame.doc.comments.length &&
      projection(frame.doc) === projection({ ...doc, comments: [], changes: [] }),
    "Could not initialize a clean Word copy. Try a new blank document.",
  );
  return apply(ctx, ids, frame, doc, check);
}

// Resume only an explicit, exact match. Never infer identity from a partial
// text match: local paragraph IDs can change when the pane is reopened.
async function resume(ctx, ids, doc) {
  const frame = await read(ctx, ids, doc.clauses);
  const key = (c) => JSON.stringify([c.clauseId, c.text, c.resolved, c.replies.map((r) => r.text)]);
  const threads = publicThreads(doc);
  for (const c of frame.doc.comments) {
    const matches = threads.filter((t) => key(t) === key(c));
    ensure(matches.length === 1, "Word threads do not uniquely match this review.");
    const target = matches[0];
    const parent = frame.refs.get(c.id).id;
    ids.messages.set(`:${parent}`, target.id);
    c.replies.forEach((r, i) =>
      ids.messages.set(`${parent}:${frame.refs.get(r.id).id}`, target.replies[i].id),
    );
  }
  const verified = await read(ctx, ids);
  ensure(
    projection(verified.doc) === projection(doc),
    "The copies differ. Reconcile manually or review Word separately.",
  );
  return verified;
}

// The comparison contains only values that can appear in Word. Same-paragraph
// edits, structural changes and competing changes to a thread require a human.
function compare(base, frame, doc) {
  const items = [];
  const sources = [base.doc, frame.doc, doc];
  const [original, word, quill] = sources.map((d) => {
    const pending = tracked(d);
    return new Map(
      d.clauses.map((c, i) => [
        c.id,
        {
          index: i,
          clause: c,
          change: pending.get(c.id),
          value: JSON.stringify([i, c.kind, c.text, pending.get(c.id)?.after]),
        },
      ]),
    );
  });
  const merged = { clauses: [], changes: [], comments: [] };
  let canMerge = true;
  function choose(label, a, b, c, display, changed = false) {
    if (b?.value === c?.value) return b;
    const wordChanged = changed || a?.value !== b?.value;
    const quillChanged = a?.value !== c?.value;
    if (wordChanged && quillChanged) canMerge = false;
    items.push({
      label,
      word: b && display(b),
      quill: c && display(c),
      conflict: wordChanged && quillChanged,
    });
    return quillChanged ? c : b;
  }
  for (const key of new Set([...original.keys(), ...word.keys(), ...quill.keys()])) {
    const a = original.get(key),
      b = word.get(key),
      c = quill.get(key);
    if (!a || a.index !== b?.index || a.index !== c?.index) canMerge = false;
    const row = choose(
      `Paragraph ${(b ?? c ?? a).index + 1}`,
      a,
      b,
      c,
      (r) => r.clause.text + (r.change ? `\n→ ${r.change.after}` : ""),
      base.marks.get(key) !== frame.marks.get(key),
    );
    if (row) {
      merged.clauses.push(row.clause);
      if (row.change) merged.changes.push(row.change);
    }
  }
  const threads = sources.map((d) =>
    byId(publicThreads(d).map((c) => ({ id: c.id, thread: c, value: JSON.stringify(threadValue(c)) }))),
  );
  for (const key of new Set(threads.flatMap((map) => [...map.keys()]))) {
    const [a, b, c] = threads.map((map) => map.get(key));
    const row = choose("Word thread", a, b, c, ({ thread }) =>
      [thread.resolved ? "Resolved" : "Open", thread.text, ...thread.replies.map((r) => r.text)].join("\n"),
    );
    if (row) merged.comments.push(row.thread);
  }
  return { items, canMerge, merged };
}

export async function connectWord({ getDoc, dispatch, onStatus, mode = "pull", canEdit = () => true }) {
  ensure(["pull", "push", "resume"].includes(mode), "Choose a Word connection mode.");
  ensure(canEdit(), "Word sync requires a reviewer or owner.");
  const { Office } = globalThis;
  ensure(Office?.onReady, "Open Quill inside Microsoft Word.");
  const { host } = await Office.onReady();
  ensure(host === Office.HostType.Word && globalThis.Word?.run, "Open Quill inside Microsoft Word.");
  ensure(
    Office.context.requirements.isSetSupported("WordApi", "1.6"),
    "Word API 1.6 and Microsoft 365 are required.",
  );
  const ids = { paragraphs: new Map(), messages: new Map(), generated: new Map() };
  let timer,
    stopped = false,
    paused = false,
    busy = false,
    comparison,
    baseline,
    bound,
    revision;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  const check = (doc) => {
    const latest = getDoc();
    ensure(
      !stopped && canEdit() && latest?.id === doc.id && latest.revision === doc.revision,
      "Quill changed during sync.",
    );
  };
  const remember = (doc, frame) => {
    ensure(
      Number.isInteger(doc?.revision) && projection(doc) === projection(frame.doc),
      "Quill and Word differ. Check both copies before reconnecting.",
    );
    baseline = {
      signature: frame.signature,
      projection: projection(frame.doc),
      doc: structuredClone(frame.doc),
      marks: frame.marks,
    };
    revision = doc.revision;
    bound = doc.id;
  };
  onStatus("Connecting to Word…");
  if (mode === "pull") {
    const initial = getDoc();
    const frame = await Word.run((ctx) => read(ctx, ids));
    if (initial) check(initial);
    ensure(canEdit(), "Word sync requires a reviewer or owner.");
    const data = fromWord(frame.doc);
    const title =
      data.clauses.find((c) => c.kind === "title" && c.text.trim())?.text ||
      data.clauses.find((c) => c.text.trim())?.text ||
      "Word document";
    const doc = await dispatch({ type: "import", doc: { title: title.trim().slice(0, 100), ...data } });
    remember(doc, frame);
  } else {
    const doc = getDoc();
    validate(doc);
    const frame = await Word.run((ctx) =>
      mode === "resume" ? resume(ctx, ids, doc) : createCopy(ctx, ids, doc, () => check(doc)),
    );
    check(doc);
    remember(doc, frame);
  }

  function synced() {
    if (stopped) return;
    paused = false;
    comparison = undefined;
    onStatus("Synced with Word", { state: "synced", revision });
    timer = setTimeout(poll, 1500);
  }

  async function poll(merge = false) {
    if (stopped || busy) return;
    busy = true;
    let snapshot;
    try {
      const result = await Word.run(async (ctx) => {
        const frame = await read(ctx, ids);
        if (stopped) return;
        const doc = getDoc();
        check(doc);
        ensure(
          doc?.id === bound && doc.revision >= revision,
          "The active Quill document changed or is stale.",
        );
        const local = projection(doc);
        if (local === projection(frame.doc)) return { doc, frame };
        snapshot = { frame, doc };
        const inbound = frame.signature !== baseline.signature;
        const outbound = local !== baseline.projection;
        if (merge)
          ensure(
            comparison?.signature === frame.signature &&
              comparison.revision === doc.revision &&
              comparison.local === local,
            "The comparison changed. Check both copies again.",
          );
        if (!outbound) return { doc, frame };
        ensure(doc.revision > revision, "Quill text changed without a saved revision.");
        let target = doc;
        if (inbound) {
          ensure(merge, "Both copies changed. Compare before resuming.");
          const diff = compare(baseline, frame, doc);
          ensure(diff.canMerge, "Resolve overlapping edits manually in Word and Quill.");
          target = diff.merged;
          fromWord(target, doc); // Check for stranded private notes before any write.
        }
        onStatus("Writing to Word…", { state: "writing" });
        return { doc, frame: await apply(ctx, ids, frame, target, () => check(doc)) };
      });
      if (stopped) return;
      if (result) {
        let { doc, frame } = result;
        const protectionChanged =
          frame.signature !== baseline.signature &&
          frame.doc.clauses.some((c, i) => !!doc.clauses[i]?.nativeOnly !== !!c.nativeOnly);
        if (projection(doc) !== projection(frame.doc) || protectionChanged) {
          check(doc);
          const expectedRevision = doc.revision;
          const data = fromWord(frame.doc, doc);
          onStatus("Saving Word edits…", { state: "saving" });
          doc = await dispatch({ type: "native", ...data, expectedRevision });
          ensure(doc?.id === bound && doc.revision > expectedRevision, "Quill returned a stale sync result.");
        }
        remember(doc, frame);
      }
      synced();
    } catch (error) {
      if (stopped) return;
      paused = true;
      comparison = undefined;
      if (snapshot) {
        const { frame, doc } = snapshot;
        const { items, canMerge } = compare(baseline, frame, doc);
        comparison = {
          items,
          signature: frame.signature,
          revision: doc.revision,
          local: projection(doc),
          canMerge:
            canMerge && frame.signature !== baseline.signature && projection(doc) !== baseline.projection,
        };
      }
      onStatus(`Sync paused: ${error.message || error}`, {
        state: "paused",
        items: comparison?.items,
        canMerge: comparison?.canMerge,
      });
    } finally {
      busy = false;
    }
  }

  async function point(capture, clauseId = undefined, evidence = undefined) {
    const doc = getDoc();
    ensure(!paused && !stopped && doc?.id === bound, "Reconnect Word before selecting text.");
    const savedRevision = doc.revision;
    return Word.run(async (ctx) => {
      const selection = capture ? ctx.document.getSelection().load("text") : null;
      const paragraphs = selection?.paragraphs.load("uniqueLocalId");
      const frame = await read(ctx, ids);
      const stale = "The document changed. Wait for sync and select again.";
      if (capture) {
        ensure(
          paragraphs.items.length === 1 && selection.text.trim(),
          "Select text in a single Word paragraph.",
        );
        clauseId = ids.paragraphs.get(paragraphs.items[0].uniqueLocalId);
      }
      const row = frame.rows.find((r) => r.id === clauseId);
      const clause = doc.clauses.find((c) => c.id === clauseId);
      ensure(
        row &&
          clause &&
          clause.text === row.original.value &&
          row.current.value === (tracked(doc).get(clauseId)?.after ?? clause.text),
        stale,
      );
      check(doc);
      if (!capture && evidence == null) {
        row.range.select();
        await ctx.sync();
        return;
      }
      ensure(
        frame.signature === baseline.signature &&
          !row.revisions.items.length &&
          row.current.value === clause.text,
        "Sync and resolve paragraph revisions in Word before selecting text.",
      );
      const quote = capture ? selection.text : evidence.quote;
      const verify = guardParagraph(row);
      const match = locate(row.range, clause.text, quote);
      const start = clause.text.indexOf(quote),
        end = start + quote.length;
      ensure(capture || (evidence.start === start && evidence.end === end), stale);
      await ctx.sync();
      verify();
      const hit = match();
      const same = capture && hit.compareLocationWith(ctx.document.getSelection());
      const current = row.range.getReviewedText("Current");
      const original = row.range.getReviewedText("Original");
      await ctx.sync();
      check(doc);
      ensure(
        !paused &&
          getDoc().revision === savedRevision &&
          current.value === clause.text &&
          original.value === clause.text,
        stale,
      );
      if (capture) {
        ensure(same.value === "Equal", "The Word selection moved. Select the wording again.");
        return { clauseId, start, end, quote, revision: savedRevision };
      }
      hit.select();
      await ctx.sync();
    });
  }

  synced();
  return {
    stop,
    captureSelection: () => point(true),
    pending: () => !stopped && getDoc()?.id === bound && projection(getDoc()) !== baseline.projection,
    retry: () => paused && poll(),
    merge: () => paused && comparison?.canMerge && poll(true),
    async focus(clauseId, evidence = undefined) {
      if (stopped || paused) return;
      try {
        await point(false, clauseId, evidence);
      } catch (error) {
        if (!stopped) onStatus(error.message || "Cannot locate this clause in Word.", { state: "notice" });
      }
    },
  };
}
