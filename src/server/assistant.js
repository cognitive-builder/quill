import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { ASSISTANT_VERSION, MAX_QUOTE, citedAnswer, localAnswer } from "../domain/assistant.js";
import { locateCitation } from "../domain/brief.js";
import {
  HANDBOOK_DOC_ID,
  answerHandbookQuestion,
  isHandbookQuestion,
} from "../domain/handbook.js";
import { locateAttachmentCitation } from "../domain/projects.js";
import { check, citationState } from "./access.js";
import { loadHandbook } from "./handbook.js";

const MAX_THREADS = 20;
const MAX_TURNS = 20;

function loadDocument(store, id) {
  check(typeof id === "string" && id && store.has(id), "Document not found.", 404);
  const doc = store.load(id);
  check(doc?.id === id && Array.isArray(doc.clauses), "Document not found.", 404);
  return doc;
}

function portfolioDocuments(store) {
  // Don't retain whole reviews, comments or version snapshots while searching.
  const docs = new Map();
  for (const { id, title, matter, revision, clauses } of store.documents()) {
    if (store.has(id)) docs.set(id, { id, title, matter, revision, clauses });
  }
  return docs;
}

function linkedFile(store, docId, attachmentId) {
  const project = store.projectForReview(docId);
  if (!project?.attachments.some((item) => item.id === attachmentId)) return null;
  try {
    const file = store.loadAttachment(project.id, attachmentId);
    return file.id === attachmentId && file.projectId === project.id ? file : null;
  } catch (error) {
    if (error.status === 404) return null;
    throw error;
  }
}

function selectedClause(doc, clauseId, selection) {
  const clause = doc.clauses.find((item) => item.id === clauseId);
  check(clause?.kind === "p" && !clause.pendingInsert && clause.text.trim(), "Choose a paragraph in this document.");
  const span = locateCitation(doc, selection ?? { clauseId, start: 0, end: clause.text.length, quote: clause.text });
  if (selection != null) {
    check(
      selection.clauseId === clauseId && selection.revision === doc.revision && span?.quote.trim(),
      "Selection out of date. Select the words again.",
      409,
    );
    check(span.quote.length <= MAX_QUOTE, `Select up to ${MAX_QUOTE} characters.`);
  }
  return span;
}

export function assistantSourceIds(turn) {
  const ids = new Set();
  const add = (id) => {
    if (id && id !== HANDBOOK_DOC_ID) ids.add(id);
  };
  add(turn.docId);
  for (const id of turn.contextDocIds || []) add(id);
  for (const list of [turn.evidence, turn.coverage?.oppositeCitations, turn.coverage?.reviewNeeded]) {
    for (const item of list || []) add(item.docId);
  }
  return ids;
}

function accessible(store, thread, checked = new Set()) {
  for (const turn of thread.turns) {
    for (const id of assistantSourceIds(turn)) {
      if (!checked.has(id) && !store.has(id)) return false;
      checked.add(id);
    }
    if (turn.scope === "attachment") {
      const key = `${turn.docId}:${turn.attachmentId}`;
      if (!checked.has(key) && !linkedFile(store, turn.docId, turn.attachmentId)) return false;
      checked.add(key);
    }
  }
  return true;
}

function findThread(store, rows, owner, threadId) {
  const thread = rows.find((item) => item.owner === owner && item.id === threadId);
  check(thread && accessible(store, thread), "Conversation not found.", 404);
  return thread;
}

// Add warnings after access checks, never to saved answers, provider input or
// provenance. A later revision must not lend its edits to an old quotation.
export function citationView(store) {
  const states = new Map();
  const display = (span) => {
    if (span.attachmentId || span.handbook || span.docId === HANDBOOK_DOC_ID) return span;
    if (!states.has(span.docId)) states.set(span.docId, citationState(store, span.docId));
    const { revision, pending } = states.get(span.docId);
    if (span.revision != null && span.revision !== revision) return { ...span, currentRevision: revision };
    const pendingStatus = pending.get(span.clauseId);
    return pendingStatus ? { ...span, pendingStatus } : span;
  };
  return {
    citations: (rows) => rows.map(display),
    coverage: (data) => data?.oppositeCitations
      ? { ...data, oppositeCitations: data.oppositeCitations.map(display) } : data,
  };
}

function historyView(store, rows, owner) {
  const checked = new Set();
  const view = citationView(store);
  return {
    threads: rows
      .filter((row) => row.owner === owner && accessible(store, row, checked))
      .map(({ id, title, updatedAt, turns }) => ({
        id, title, updatedAt,
        turns: turns.map(({ contextDocIds, ...turn }) => ({
          ...turn, evidence: view.citations(turn.evidence),
          ...(turn.coverage && { coverage: view.coverage(turn.coverage) }),
        })),
      })),
  };
}

export function forgetAssistantDocument(store, docId) {
  const rows = store.readCollection("assistant", []);
  const keep = rows.filter((thread) => !thread.turns.some((turn) => assistantSourceIds(turn).has(docId)));
  if (keep.length !== rows.length) store.writeCollection("assistant", keep);
}

function checkCurrentSources(store, docId, revision, evidence) {
  const docs = new Map([[docId, loadDocument(store, docId)]]);
  const stale = "The source changed. Ask again using the latest text.";
  check(docs.get(docId).revision === revision, stale, 409);
  for (const span of evidence) {
    if (span.attachmentId) {
      const file = linkedFile(store, docId, span.attachmentId);
      check(file && locateAttachmentCitation([file], { ...span, id: span.attachmentId }), stale, 409);
    } else {
      if (!docs.has(span.docId)) docs.set(span.docId, loadDocument(store, span.docId));
      const doc = docs.get(span.docId);
      check(doc.revision === span.revision && locateCitation(doc, span), stale, 409);
    }
  }
}

export async function assistant({
  store, actor, body, provider, timeoutMs, secrets, rememberUsage, authorize, outside = (work) => work(),
}) {
  const owner = store.protectedMode ? actor?.username : null;
  check(!store.protectedMode || (typeof owner === "string" && owner), "Sign in to this workspace.", 401);
  let rows = store.readCollection("assistant", []);
  if (body === null) return historyView(store, rows, owner);
  check(body?.type === "ask" || body?.type === "delete", "Unknown assistant action.");

  const { threadId, scope, docId, selection } = body;
  if (body.type === "delete") {
    const target = findThread(store, rows, owner, threadId);
    const keep = rows.filter((row) => row !== target);
    store.writeCollection("assistant", keep);
    return historyView(store, keep, owner);
  }

  check(["document", "clause", "portfolio", "attachment", "handbook"].includes(scope), "Choose a question scope.");
  check(scope === "clause" || selection == null, "Selections require clause scope.");
  check(typeof body.question === "string" && body.question.trim(), "Ask a question.");
  check(body.question.length <= 2000, "Question must be 2,000 characters or less.");
  const question = body.question.trim();
  let thread = threadId == null ? null : findThread(store, rows, owner, threadId);
  const handbook = loadHandbook();
  const handbookAsk = scope === "handbook" || isHandbookQuestion(question, handbook);
  const doc = handbookAsk && !docId ? null : loadDocument(store, docId);
  const revision = doc?.revision;
  const clauseId = scope === "clause" ? body.clauseId ?? selection?.clauseId : undefined;
  const clause = !handbookAsk && scope === "clause" ? selectedClause(doc, clauseId, selection) : null;
  const attachmentId = scope === "attachment" ? body.attachmentId : undefined;
  const file = !handbookAsk && scope === "attachment" ? linkedFile(store, docId, attachmentId) : null;
  check(handbookAsk || scope !== "attachment" || file, "Linked attachment not found.", 404);
  const docs = scope === "portfolio" && !handbookAsk ? portfolioDocuments(store) : null;
  const history = (thread?.turns || [])
    .filter((turn) => turn.scope === (handbookAsk ? "handbook" : scope) &&
      (handbookAsk || turn.docId === docId) &&
      turn.clauseId === clauseId && turn.attachmentId === attachmentId && turn.evidence.length)
    .slice(-3)
    .map((turn) => turn.question);

  const local = handbookAsk
    ? answerHandbookQuestion(handbook, question)
    : localAnswer({ doc, docs, clause, file, question, history });
  let result = local;
  if (!local.structured && local.evidence.length && store.aiEnabled() && provider?.complete) {
    result = await outside(() => citedAnswer(local, { provider, timeoutMs, secrets, question, scope, history }));
    // Do not catch authorization or concurrency errors as provider failures.
    const current = await authorize();
    check(
      current !== false && current !== null && (!store.protectedMode || !current?.username || current.username === owner),
      "Sign in to this workspace.",
      401,
    );
    checkCurrentSources(store, docId, revision, local.evidence.filter((span) => !span.handbook));
    if (file) check(isDeepStrictEqual(file, linkedFile(store, docId, attachmentId)),
      "The attachment changed. Ask again using the latest text.", 409);
    if (docs) {
      // Portfolio counts and rankings also depend on contracts that didn't
      // match. Recheck the scanned population, not only the displayed quotes.
      const currentDocs = portfolioDocuments(store);
      check(isDeepStrictEqual(currentDocs, docs),
        "The portfolio changed. Ask again using the latest contracts.", 409);
    }
    rows = store.readCollection("assistant", []);
    if (thread) {
      const currentThread = findThread(store, rows, owner, threadId);
      check(isDeepStrictEqual(currentThread, thread),
        "This conversation changed. Refresh and ask again.", 409);
      thread = currentThread;
    }
    if (!store.aiEnabled()) result = local;
    rememberUsage(actor, "AI Ask Quill", docId, ASSISTANT_VERSION);
  }

  const updatedAt = new Date().toISOString();
  const turn = {
    question, scope: handbookAsk ? "handbook" : scope, createdAt: updatedAt,
    ...(docId && { docId }),
    ...(clause && { clauseId }),
    ...(file && { attachmentId }),
    ...result,
    // Even a non-match contributes to the denominator. Hide the whole
    // conversation if access to one of those contracts is revoked.
    contextDocIds: result.coverage && docs ? [...docs.keys()] : [],
  };
  const turns = [...(thread?.turns || []), turn].slice(-MAX_TURNS);
  const next = {
    owner, id: thread?.id || randomUUID(), title: turns[0].question.slice(0, 80), updatedAt, turns,
  };
  const mine = rows.filter((row) => row.owner === owner && row !== thread).slice(0, MAX_THREADS - 1);
  rows = [next, ...mine, ...rows.filter((row) => row.owner !== owner)];
  store.writeCollection("assistant", rows);
  return historyView(store, rows, owner);
}
