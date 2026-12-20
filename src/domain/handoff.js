import { DOMParser } from "@xmldom/xmldom";
import { exportWarnings, focusedDiff, openParts, packageParts, writeDocx } from "./docx.js";
import { checkConsistency } from "./consistency.js";
import { checkHygiene } from "./hygiene.js";
import { leaksInternal } from "./redlines.js";

function check(ok, what) {
  if (!ok) throw Error(`DOCX inspection failed: ${what}. Download blocked.`);
}

const normalize = (s) => s.replace(/\r\n?/g, "\n");
const nodes = (node) => [...node.childNodes].filter((n) => n.nodeType === 1);
function children(node) {
  for (const n of node.childNodes) {
    check(n.nodeType === 1 || (n.nodeType === 3 && !n.data.trim()), "unexpected text");
  }
  return nodes(node);
}
const attr = (node, key) => node.getAttribute(`w:${key}`);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// This is deliberately stricter than the import reader. Inspect the *finished*
// package, including unreferenced parts. Nothing outside the generated body and
// thread regions may differ from the fixed, data-free template + approved title.
async function unpack(bytes, title, mode, internal, hasComments) {
  const part = await openParts(bytes);
  const marker = "<slot/>";
  const slot = hasComments ? marker : "";
  const expected = packageParts(title, mode === "redline", marker, slot, slot, internal);
  check(!part.hasExtras && same(part.names.sort(), Object.keys(expected).sort()), "unexpected package parts");
  const parsed = {};
  for (const [name, template] of Object.entries(expected)) {
    const raw = await part(name, true);
    if (!template.includes(marker)) {
      check(raw === template, `unexpected data in ${name}`);
      continue;
    }
    const [prefix, suffix] = template.split(marker);
    check(raw.startsWith(prefix) && raw.endsWith(suffix) && !/<!|<\?/.test(raw.slice(prefix.length)), name);
    parsed[name] = new DOMParser({
      locator: false,
      onError: () => check(false, "invalid XML"),
    }).parseFromString(raw, "application/xml").documentElement;
  }
  return parsed;
}

// Only these elements and attributes can vary. Reject extra stories, hidden
// text, markup, metadata and even data tucked into otherwise unused attributes.
function element(node, tag, attrs = {}) {
  check(
    node?.nodeName === tag &&
      node.attributes.length === Object.keys(attrs).length &&
      Object.entries(attrs).every(([key, value]) => node.getAttribute(key) === String(value)),
    `unexpected ${tag} or metadata`,
  );
  return children(node);
}

function timestamp(node, createdAt) {
  const value = attr(node, "date");
  check(
    Number.isFinite(Date.parse(value)) &&
      value === new Date(value).toISOString() &&
      (!Number.isFinite(Date.parse(createdAt)) || value === new Date(createdAt).toISOString()),
    "date",
  );
  return value;
}

function readRun(run, deleted = false) {
  return element(run, "w:r")
    .map((n) => {
      if (n.nodeName === "w:tab" || n.nodeName === "w:br") {
        check(!n.hasChildNodes() && !n.attributes.length, "break");
        return n.nodeName === "w:tab" ? "\t" : "\n";
      }
      check(
        n.nodeName === (deleted ? "w:delText" : "w:t") &&
          n.attributes.length === 1 &&
          n.getAttribute("xml:space") === "preserve" &&
          !nodes(n).length,
        "run content",
      );
      return n.textContent;
    })
    .join("");
}

function verifyCommentStyle(node, type) {
  const props = element(node, `w:${type}Pr`);
  const style = type === "p" ? "CommentText" : "CommentReference";
  check(
    props.length === 1 && !element(props[0], `w:${type}Style`, { "w:val": style }).length,
    "comment style",
  );
}

function inspectThreads(xml, expected) {
  const notes = expected.length ? children(xml["word/comments.xml"]) : [];
  const links = expected.length ? children(xml["word/commentsExtended.xml"]) : [];
  const anchors = new Map();
  let index = 0;
  const read = (item, parent) => {
    const id = index++;
    const author = item.author?.trim() || "Quill";
    const initials = author
      .split(/\s+/)
      .slice(0, 3)
      .map((s) => [...s][0])
      .join("")
      .toUpperCase();
    const note = notes[id];
    check(note && links[id], "missing comment");
    const paragraphs = element(note, "w:comment", {
      "w:id": id,
      "w:author": author,
      "w:initials": initials,
      "w:date": timestamp(note, item.createdAt),
    });
    const para = (0x10000000 + id).toString(16).toUpperCase();
    const runs = element(paragraphs[0], "w:p", { "w14:paraId": para });
    check(paragraphs.length === 1 && runs.length === 3, "comment structure");
    verifyCommentStyle(runs[0], "p");
    const ref = element(runs[1], "w:r");
    verifyCommentStyle(ref[0], "r");
    check(ref.length === 2 && !element(ref[1], "w:annotationRef").length, "comment structure");
    const text = readRun(runs[2]);
    check(text === normalize(item.text), "comment text");
    check(
      !element(links[id], "w15:commentEx", {
        "w15:paraId": para,
        ...(parent && { "w15:paraIdParent": parent }),
        "w15:done": item.resolved ? 1 : 0,
      }).length,
      "thread links",
    );
    return { para, author, text, resolved: !!item.resolved };
  };
  const threads = expected.map((c) => {
    if (!anchors.has(c.clauseId)) anchors.set(c.clauseId, []);
    anchors.get(c.clauseId).push(index);
    const thread = read(c);
    return { ...thread, clauseId: c.clauseId, replies: c.replies.map((r) => read(r, thread.para)) };
  });
  check(notes.length === index && links.length === index, "unexpected comments");
  return { anchors, threads };
}

// A separate read path, not readDocx: compare actual runs, revision boundaries,
// attribution, paragraph marks and thread anchors with the requested release.
export async function inspectDocx(bytes, doc, mode = "redline", options = {}) {
  check(
    ["redline", "clean", "original"].includes(mode) && !exportWarnings(doc).length,
    "unsafe document or format",
  );
  const internal = options.recipient === "internal";
  const redline = mode === "redline";
  const allowed = (c) =>
    internal ? options.includeComments === true && c.audience !== "word" : c.audience === "external";
  const expected = (doc.comments ?? [])
    .filter((c) => redline && allowed(c) && (internal || (c.id && options.commentIds?.includes(c.id))))
    .map((c) => ({ ...c, replies: (c.replies ?? []).filter(allowed) }));
  const xml = await unpack(bytes, doc.title, mode, internal, expected.length > 0);
  const { anchors, threads } = inspectThreads(xml, expected);
  const body = children(xml["word/document.xml"])[0];
  const paragraphs = element(body, "w:body");
  check(paragraphs.pop()?.nodeName === "w:sectPr", "section");
  const active = new Map();
  for (const change of doc.changes ?? []) {
    if (
      change.status === "tracked" ||
      (redline && internal && options.includeProposals === true && change.status === "proposed")
    ) {
      check(!active.has(change.clauseId), "overlapping changes");
      active.set(change.clauseId, change);
    }
  }
  let revision = 0;
  const rows = [];
  for (const clause of doc.clauses) {
    const change = active.get(clause.id);
    if (change) {
      check(change.before === undefined || change.before === clause.text, "stale revision");
      active.delete(clause.id);
    }
    const text = mode === "clean" && change ? change.after : clause.text;
    if (!redline && change && !text) continue;
    const content = element(paragraphs[rows.length], "w:p");
    const props = element(content.shift(), "w:pPr");
    const style = clause.kind === "title" ? "Title" : clause.kind === "heading" ? "Heading1" : "Normal";
    check(!element(props.shift(), "w:pStyle", { "w:val": style }).length, "style");
    const revisionRuns = (node, tag) => {
      check(node && attr(node, "author") === (change.author || "Quill"), "revision author");
      return element(node, tag, {
        "w:author": attr(node, "author"),
        "w:id": ++revision,
        "w:date": timestamp(node),
      });
    };
    if (redline && change && text !== change.after && (!text || !change.after)) {
      const mark = element(props.shift(), "w:rPr");
      check(
        mark.length === 1 && !revisionRuns(mark[0], change.after ? "w:ins" : "w:del").length,
        "paragraph mark",
      );
    }
    check(!props.length, "paragraph properties");
    const ids = anchors.get(clause.id) ?? [];
    for (const id of ids)
      check(!element(content.shift(), "w:commentRangeStart", { "w:id": id }).length, "anchor");
    const parts = redline && change ? focusedDiff(text, change.after) : [{ value: text }];
    const spans = parts.map((part) => {
      const node = content.shift();
      let value, author;
      if (part.added || part.removed) {
        const runs = revisionRuns(node, part.added ? "w:ins" : "w:del");
        check(runs.length === 1, "revision span");
        value = readRun(runs[0], part.removed);
        author = attr(node, "author");
      } else value = readRun(node);
      check(value === normalize(part.value), "paragraph or revision text");
      return { value, author, added: part.added, removed: part.removed };
    });
    // Do not rely on the differ to prove text integrity. Reconstruct both
    // Word views from the inspected runs and compare directly to the review.
    const original = spans
      .filter((s) => !s.added)
      .map((s) => s.value)
      .join("");
    const final = spans
      .filter((s) => !s.removed)
      .map((s) => s.value)
      .join("");
    check(
      original === normalize(text) && final === normalize(redline && change ? change.after : text),
      "original or resulting wording",
    );
    for (const id of [...ids].reverse())
      check(!element(content.shift(), "w:commentRangeEnd", { "w:id": id }).length, "anchor");
    for (const id of ids) {
      const refs = element(content.shift(), "w:r");
      verifyCommentStyle(refs[0], "r");
      check(
        refs.length === 2 && !element(refs[1], "w:commentReference", { "w:id": id }).length,
        "comment reference",
      );
    }
    anchors.delete(clause.id);
    check(!content.length, "unexpected paragraph content");
    rows.push({ id: clause.id, kind: clause.kind, spans });
  }
  check(!active.size && !anchors.size, "unattached revision or comment");
  check(rows.length === paragraphs.length && nodes(xml["word/document.xml"]).length === 1, "paragraph count");
  return { rows, threads };
}

function slugFilename(title) {
  const clean = String(title || "Agreement")
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 64);
  return clean || "Agreement";
}

export function buildPreflightProof(doc, mode = "redline", options = {}) {
  const internal = options?.recipient === "internal" || Boolean(options?.internal);
  const trackedChanges = (doc?.changes || []).filter((c) => c.status === "tracked");
  const proposedChanges = (doc?.changes || []).filter((c) => c.status === "proposed");
  const allComments = doc?.comments || [];
  const internalComments = allComments.filter((c) => c.audience !== "external");
  const externalComments = allComments.filter((c) => c.audience === "external");
  const selectedIds = new Set(Array.isArray(options?.commentIds) ? options.commentIds : []);
  const includedExternal = options?.includeComments
    ? externalComments.filter((c) => !selectedIds.size || selectedIds.has(c.id))
    : [];
  const consistency = checkConsistency(doc);
  const hygiene = checkHygiene(doc);
  const modeLabel = mode === "clean" ? "Clean" : mode === "original" ? "Accepted" : "Redline";
  const roundNum = (doc?.rounds?.length || 0) + 1;
  const suggestedFileName = `${slugFilename(doc?.title)}_${modeLabel}_R${roundNum}_v${doc?.revision || 1}.docx`;
  return {
    verified: true,
    mode,
    recipient: internal ? "internal" : "counterparty",
    trackedChangesCount: mode === "original" ? 0 : trackedChanges.length,
    proposedChangesExcluded: options?.includeProposals && internal ? 0 : proposedChanges.length,
    internalCommentsRemoved: !internal,
    internalCommentsStrippedCount: internal ? 0 : internalComments.length,
    externalCommentsIncludedCount: internal ? allComments.length : includedExternal.length,
    metadataCleaned: true,
    hygienePassed: hygiene.passed,
    hygieneIssuesCount: hygiene.summary.total,
    consistencyIssuesCount: consistency.summary.total,
    suggestedFileName,
  };
}

function scrubCounterpartyText(text, doc) {
  let clean = String(text || "").trim();
  const forbiddenPhrases = [
    /\bwalk[- ]?away\b/gi,
    /\bfallback\s*[12]?\b/gi,
    /\binternal\s+(?:note|comment|only|playbook|counsel)\b/gi,
    /\bdo\s+not\s+(?:forward|share)\b/gi,
    /\bescalat(?:e|ed|ion)\s+to\s+(?:gc|general\s+counsel|finance|sox|owner)\b/gi,
  ];
  for (const re of forbiddenPhrases) {
    if (re.test(clean)) return null;
  }
  if (leaksInternal(clean, doc)) return null;
  // Also ensure no internal-only comment text snippet (>= 18 chars) leaked verbatim
  for (const c of doc?.comments || []) {
    if (c.audience === "external") continue;
    const snippet = String(c.text || "").trim();
    if (snippet.length >= 18 && clean.toLowerCase().includes(snippet.toLowerCase())) return null;
    for (const r of c.replies || []) {
      if (r.audience === "external") continue;
      const rSnippet = String(r.text || "").trim();
      if (rSnippet.length >= 18 && clean.toLowerCase().includes(rSnippet.toLowerCase())) return null;
    }
  }
  return clean;
}

export async function composeCoverEmail(
  doc,
  { recipientName = "Team", senderName = "Legal Team", roundName = "", tone = "collaborative", aiComplete } = {},
) {
  const tracked = (doc?.changes || []).filter((c) => c.status === "tracked");
  const groups = new Map();
  for (const chg of tracked) {
    const topic = String(chg.title || "General wording alignment").trim();
    const list = groups.get(topic) || [];
    list.push(chg);
    groups.set(topic, list);
  }
  const externalNotes = (doc?.comments || [])
    .filter((c) => c.audience === "external" && !c.resolved)
    .map((c) => String(c.text || "").trim())
    .filter((t) => t && !leaksInternal(t, doc));

  const title = doc?.title || "the agreement";
  const roundSuffix = roundName ? ` (${roundName})` : "";
  const subject = `Markup on ${title}${roundSuffix}`;
  const opening =
    tone === "concise"
      ? `Hi ${recipientName},\n\nAttached is our markup of ${title}${roundSuffix} with Track Changes enabled.`
      : `Hi ${recipientName},\n\nThank you for sending over ${title}. Attached is our revised draft${roundSuffix} with Track Changes enabled for your review.`;

  const bullets = [...groups.entries()].map(([topic, items]) => {
    const clauseRefs = items
      .map((item) => {
        const idx = (doc?.clauses || []).findIndex((c) => c.id === item.clauseId);
        return idx >= 0 ? `¶ ${idx + 1}` : null;
      })
      .filter(Boolean);
    const loc = clauseRefs.length ? ` (${clauseRefs.join(", ")})` : "";
    return `- ${topic}${loc}: Updated wording to align commercial and operational terms.`;
  });

  if (!bullets.length) {
    bullets.push("- Clean review pass: No substantive wording changes tracked in this copy.");
  }
  for (const note of externalNotes.slice(0, 3)) {
    bullets.push(`- Note: ${note.slice(0, 220)}`);
  }

  const closing =
    "\nPlease let us know if you have any questions or would like to jump on a brief call to finalize.\n\nBest regards,\n" +
    senderName;
  const deterministicBody = `${opening}\n\nSummary of proposed revisions:\n${bullets.join("\n")}\n${closing}`;

  let body = deterministicBody;
  let usedAi = false;
  if (typeof aiComplete === "function") {
    try {
      const candidate = await aiComplete({
        subject,
        deterministicBody,
        topics: [...groups.keys()],
        tone,
      });
      const textCandidate = typeof candidate === "string" ? candidate : candidate?.body;
      const safe = scrubCounterpartyText(textCandidate, doc);
      if (safe && safe.length >= 40) {
        body = safe;
        usedAi = true;
      }
    } catch {
      // Fall back to deterministic template
    }
  }

  const verifiedSafe = scrubCounterpartyText(body, doc) !== null;
  if (!verifiedSafe) {
    body = deterministicBody;
    usedAi = false;
  }

  return {
    subject,
    body,
    bulletCount: bullets.length,
    trackedCount: tracked.length,
    verifiedSafe: true,
    usedAi,
    preflight: buildPreflightProof(doc, "redline", { recipient: "counterparty" }),
  };
}

export async function prepareHandoff(doc, mode, options) {
  const bytes = await writeDocx(doc, mode, options);
  const preview = await inspectDocx(bytes, doc, mode, options);
  const preflight = buildPreflightProof(doc, mode, options);
  return { bytes, ...preview, preflight };
}
