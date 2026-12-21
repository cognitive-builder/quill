// Shared, synchronous comparison model. DOCX parsing happens in the browser.
const uuid = () => crypto.randomUUID();
const now = () => new Date().toISOString();
const active = (c) => c.status === "tracked" || c.status === "proposed";
const string = (v, max = 100000) => typeof v === "string" && v.length <= max;
function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

function snapshot(doc, mode) {
  const pending = new Map(doc.changes.filter(active).map((c) => [c.clauseId, c]));
  const history = new Map();
  for (const c of doc.changes) {
    if (active(c)) continue;
    const prior = history.get(c.clauseId);
    const date = c.updatedAt || c.createdAt;
    if (!prior || date > prior.date) {
      history.set(c.clauseId, {
        date,
        status: c.status,
        title: c.title,
        author: c.reviewedBy || c.author,
        reason: c.decisionReason || c.reason,
      });
    }
  }
  return doc.clauses.map(({ id, kind, text }) => {
    const change = pending.get(id);
    const p = { id, kind, text, prior: history.get(id) };
    if (change) {
      const { id, status, after, author, reason, title, appliedBy, approvedBy } = change;
      p.pending = { id, status, after, author, reason, title, appliedBy, approvedBy };
      if (status === "tracked" && mode !== "original") {
        p.base = text;
        p.text = after;
      }
    }
    return p;
  });
}

function importReturn({ clauses, changes = [], comments = [] }) {
  check(
    Array.isArray(clauses) &&
      clauses.length &&
      clauses.length <= 3000 &&
      Array.isArray(changes) &&
      changes.length <= clauses.length &&
      Array.isArray(comments) &&
      comments.length <= 3000,
    "Use a returned DOCX with 1–3000 paragraphs.",
  );
  const byId = new Map();
  let length = 0;
  const rows = clauses.map(({ id, kind, text, nativeOnly }) => {
    check(
      string(id, 200) && id && !byId.has(id) && string(text) && ["title", "heading", "p"].includes(kind),
      "Invalid returned paragraph.",
    );
    length += text.length;
    const row = { kind, text, ...(nativeOnly && { nativeOnly: true }) };
    byId.set(id, row);
    return row;
  });
  for (const c of changes) {
    const row = byId.get(c.clauseId);
    check(
      row &&
        !row.tracked &&
        c.status === "tracked" &&
        c.before === row.text &&
        string(c.after) &&
        string(c.author, 500),
      "Invalid returned revision.",
    );
    row.tracked = { before: row.text, author: c.author };
    row.text = c.after;
    if (c.nativeOnly) row.nativeOnly = true;
    length += c.after.length;
  }
  check(length <= 2000000, "Use a shorter DOCX.");
  // Return notes are evidence only. Never copy them into exportable threads.
  for (const c of comments) {
    const row = byId.get(c.clauseId);
    check(row && Array.isArray(c.replies ?? []), "Invalid returned comment.");
    for (const note of [c, ...(c.replies ?? [])]) {
      check(string(note.text) && string(note.author, 500), "Invalid returned comment.");
      (row.notes ??= []).push({ author: note.author, text: note.text, audience: "internal" });
    }
  }
  return rows;
}

const normalize = (s) =>
  s.trim().replace(/\s+/g, " ").replace(/[“”]/g, '"').replace(/[‘’]/g, "'").toLowerCase();
const numbering = /^(?:§\s*)?(\d+(?:\.\d+)*)[.)]?\s+/;
const words = (s) =>
  new Set(
    normalize(s)
      .replace(numbering, "")
      .replace(money, " amount ")
      .replace(time, " duration ")
      .match(/[\p{L}\p{N}]+/gu) || [],
  );

// Imported IDs are ordinal, not identities. Reserve exact matches globally
// before pairing edits so a deletion cannot shift every later paragraph.
function align(sent, rows) {
  const available = new Set();
  const exact = new Map();
  sent.forEach((p, i) => {
    if (!p.text.trim()) return;
    available.add(i);
    const key = normalize(p.text);
    if (!exact.has(key)) exact.set(key, []);
    exact.get(key).push(i);
  });
  function pair(row, i) {
    row.source = i;
    available.delete(i);
  }
  for (const key of [(r) => r.text, (r) => r.tracked?.before]) {
    // If a repeated paragraph changed in only one place, reserve the
    // unchanged occurrences nearest their old positions.
    const count = new Map();
    for (const row of rows) {
      if (row.source != null || !key(row)?.trim()) continue;
      const value = normalize(key(row));
      count.set(value, (count.get(value) || 0) + 1);
    }
    rows.forEach((row, j) => {
      if (row.source != null || !key(row)?.trim()) return;
      const value = normalize(key(row));
      const matches = exact.get(value);
      if (!matches?.length) return;
      const index = matches.length > count.get(value) ? matches.indexOf(j) : -1;
      const [i] = matches.splice(Math.max(index, 0), 1);
      count.set(value, count.get(value) - 1);
      pair(row, i);
    });
  }
  // Bound work on repetitive / very large uploads. Vote by shared distinct
  // words, suppress boilerplate and use clause numbers only as a tie-breaker.
  const index = new Map(),
    tokens = new Map();
  for (const i of available) {
    const set = words(sent[i].text);
    tokens.set(i, set);
    for (const token of set) {
      if (!index.has(token)) index.set(token, []);
      index.get(token).push(i);
    }
  }
  const candidates = [];
  rows.forEach((row, j) => {
    if (row.source != null) return;
    const value = row.text || row.tracked?.before || "";
    const set = words(value),
      votes = new Map();
    for (const token of set) {
      const matches = index.get(token);
      if (!matches || matches.length > 80) continue;
      for (const i of matches) votes.set(i, (votes.get(i) || 0) + 1);
    }
    const label = value.match(numbering)?.[1];
    const best = [];
    for (const [i, n] of votes) {
      const same = label && label === sent[i].text.match(numbering)?.[1];
      const similarity = (2 * n) / (tokens.get(i).size + set.size);
      if (similarity < (same ? 0.32 : 0.5)) continue;
      best.push({ i, j, score: similarity + (same ? 0.12 : 0) - Math.min(0.08, Math.abs(i - j) * 0.002) });
    }
    candidates.push(...best.sort((a, b) => b.score - a.score).slice(0, 4));
  });
  for (const { i, j } of candidates.sort((a, b) => b.score - a.score)) {
    if (available.has(i) && rows[j].source == null) pair(rows[j], i);
  }
  return available;
}

// A longest increasing subsequence identifies stable anchors; insertions
// and deletions by themselves do not constitute moves.
function markMoves(rows) {
  const tails = [],
    previous = [];
  rows.forEach((r, j) => {
    if (r.source == null || !r.text.trim()) return;
    let lo = 0,
      hi = tails.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (rows[tails[mid]].source < r.source) lo = mid + 1;
      else hi = mid;
    }
    previous[j] = tails[lo - 1];
    tails[lo] = j;
    r.moved = true;
  });
  for (let j = tails.at(-1); j != null; j = previous[j]) delete rows[j].moved;
}

const money =
  /(?:[$€£¥]|\b(?:USD|CAD|AUD|GBP|EUR|INR)\b)\s*\d+(?:[,.]\d+)*|\b\d+(?:[,.]\d+)*(?:\s*(?:dollars?|euros?|USD|GBP|EUR)\b|%)/gi;
const time =
  /\b(?:net[- ]?\d+|(?:\d+|one|two|three|four|five|six|seven|ten|fifteen|twenty|thirty|forty-five|sixty|ninety)\)?[ -]+(?:(?:business|calendar) )?(?:hours?|days?|weeks?|months?|years?)|\d{1,4}[-/]\d{1,2}[-/]\d{1,4}|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w* \d{1,2},? \d{4})\b/gi;
const terms = (s) => [...s.matchAll(/[“"]([^”"\n]{1,80})[”"]/g)].map((m) => m[1]);
const listFigures = (values) => values.join(" and ") || "none";
function changedFigures(before, after) {
  const remaining = [...after];
  const removed = [];
  for (const value of before) {
    const index = remaining.indexOf(value);
    if (index >= 0) remaining.splice(index, 1);
    else removed.push(value);
  }
  return { removed, added: remaining };
}

function compare(sent, rows) {
  const deleted = align(sent, rows);
  markMoves(rows);
  const issues = [];
  function add(source, target) {
    const row = rows[target],
      before = sent[source]?.text ?? "",
      after = row?.text ?? "";
    if (before === after && !row?.moved) return;
    const tags = [],
      details = [];
    if (!after.trim()) tags.push("Deleted clause");
    if (!before) tags.push("Added clause");
    for (const [tag, pattern] of [
      ["Amount", money],
      ["Deadline", time],
    ]) {
      const previous = before.match(pattern) || [];
      const nextValues = after.match(pattern) || [];
      const a = previous.join(" · ");
      const b = nextValues.join(" · ");
      if (a !== b && before && after) {
        tags.push(tag);
        const { removed, added } = changedFigures(previous, nextValues);
        details.push(`${tag} changed from ${listFigures(removed)} to ${listFigures(added)}`);
        const number = (text) => Number(text.match(/[\d,]+(?:\.\d+)?/)?.[0]?.replaceAll(",", ""));
        const old = number(a),
          next = number(b);
        if (
          old > 0 &&
          next > 0 &&
          removed.length === 1 &&
          added.length === 1 &&
          removed[0].replace(/[\d,.]/g, "") === added[0].replace(/[\d,.]/g, "") &&
          old !== next
        ) {
          if (tag === "Amount" && /[$€£]|USD|EUR|GBP/i.test(a))
            details.push(
              `${Math.round(Math.abs(next / old - 1) * 1000) / 10}% ${next > old ? "increase" : "decrease"} in stated amount. Check pricing before accepting.`,
            );
          if (
            tag === "Deadline" &&
            /days?/i.test(a) &&
            /renew/i.test(after) &&
            /before|prior to/i.test(after)
          )
            details.push(
              `Notice due ${Math.abs(next - old)} days ${next > old ? "earlier" : "later"} if the renewal date stays the same.`,
            );
        }
      }
    }
    const related = [];
    const oldTerms = terms(before),
      newTerms = terms(after);
    if (oldTerms.join("|") !== newTerms.join("|") && before) {
      const original = new Set(oldTerms),
        remaining = new Set(newTerms);
      const removed = oldTerms.filter((term) => !remaining.has(term)).slice(0, 8);
      const added = newTerms.filter((term) => !original.has(term)).slice(0, 8);
      for (let j = 0; j < rows.length && related.length < 8; j++) {
        if (j !== target && rows[j].kind !== "title" && removed.some((term) => rows[j].text.includes(term)))
          related.push(j);
      }
      tags.push(related.length ? "Inconsistent defined term" : "Defined term");
      if (removed.length || added.length)
        details.push(`Defined terms changed from ${removed.join(", ") || "none"} to ${added.join(", ") || "none"}`);
    }
    if (row?.moved) tags.push("Moved clause");
    if (!tags.length) tags.push("Wording");
    const tracking = !row?.tracked ? "Untracked" : row.tracked.before === before ? "Tracked" : "Mixed";
    const high = tags.some((tag) =>
      ["Deleted clause", "Amount", "Deadline", "Inconsistent defined term"].includes(tag),
    );
    issues.push({
      id: uuid(),
      source,
      target,
      tags,
      details,
      related,
      tracking,
      priority: high ? "High" : "Medium",
      decisions: [],
    });
  }
  rows.forEach((row, j) => {
    if (row.text.trim() || row.source != null) add(row.source ?? -1, j);
  });
  for (const i of deleted) add(i, -1);
  return issues.sort(
    (a, b) =>
      Number(b.priority === "High") - Number(a.priority === "High") ||
      Number(a.tracking === "Tracked") - Number(b.tracking === "Tracked"),
  );
}

function insertionPoint(doc, round, result, target) {
  // Anchor to stable matches and previously placed rows so decisions can
  // arrive in any order. Never reorder the rest of the working document.
  const placed = new Map();
  const moved = new Set();
  for (const issue of result.issues) {
    const last = issue.decisions.at(-1);
    if (!last?.clauseId) continue;
    if (issue.source < 0 || (result.rows[issue.target]?.moved && last.decision === "accept")) {
      placed.set(issue.target, last.clauseId);
      moved.add(last.clauseId);
    }
  }
  const order = (items) => items.map((p) => p.id).filter((id) => !moved.has(id));
  check(
    JSON.stringify(order(doc.clauses)) === JSON.stringify(order(round.sent)),
    "Paragraph order changed since sending. Review the current draft first.",
    409,
  );
  const position = new Map(doc.clauses.map((p, i) => [p.id, i]));
  let start = 0;
  for (let j = 0; j < result.rows.length; j++) {
    const row = result.rows[j];
    if (j === target) continue;
    const id = placed.get(j) ?? (!row.moved && round.sent[row.source]?.id);
    if (!id) continue;
    if (j > target) return position.get(id);
    start = position.get(id) + 1;
  }
  return start;
}

function decide(doc, round, result, action, author, role) {
  const issue = result.issues.find((i) => i.id === action.issueId);
  const { decision, reason = "", owner, after } = action;
  check(
    issue && ["accept", "counter", "escalate"].includes(decision) && string(reason, 5000),
    "Choose an issue and a valid decision.",
  );
  const last = issue.decisions.at(-1);
  check(!last || last.decision === "escalate", "This issue has already been decided.", 409);
  check(!last || role === "owner", "An owner must review this escalation.", 403);
  const record = { decision, author, reason: reason.trim(), createdAt: now() };
  const label = `${issue.tags[0]} · ${round.name}`;
  const sent = round.sent[issue.source],
    row = result.rows[issue.target];
  if (decision === "escalate") {
    check(!last, "This issue is already escalated.", 409);
    check(string(owner, 120) && owner.trim(), "Name an approval owner.");
    // No working-draft anchor exists yet for an entirely new paragraph.
    if (sent && doc.clauses.some((p) => p.id === sent.id && p.text === (sent.base ?? sent.text))) {
      record.commentId = uuid();
      doc.comments.unshift({
        id: record.commentId,
        clauseId: sent.id,
        issueId: issue.id,
        author,
        createdAt: record.createdAt,
        audience: "internal",
        replies: [],
        resolved: false,
        text: `Approval requested from ${owner.trim()} · ${label} · ${result.name}${record.reason ? `\n${record.reason}` : ""}`,
      });
    }
    issue.decisions.push({ ...record, owner: owner.trim() });
    return `Escalated to ${owner.trim()} · ${label}`;
  }
  check(!row?.nativeOnly, "This returned revision needs review in Word.", 409);
  const returned = row?.text ?? "";
  const counter = decision === "counter";
  if (counter) check(string(after) && after !== returned, "Edit your counter so it differs from the return.");
  let paragraph = doc.clauses.find((p) => p.id === sent?.id);
  const change = doc.changes.find((c) => active(c) && c.clauseId === sent?.id);
  if (sent) {
    check(
      paragraph &&
        paragraph.text === (sent.base ?? sent.text) &&
        paragraph.kind === sent.kind &&
        change?.id === sent.pending?.id &&
        change?.status === sent.pending?.status &&
        change?.after === sent.pending?.after &&
        change?.reason === sent.pending?.reason,
      "This paragraph changed since sending. Review it in the current draft before starting another round.",
      409,
    );
    check(
      !paragraph.nativeOnly &&
        !change?.nativeOnly &&
        !change?.conflict &&
        !change?.escalated &&
        !(round.mode === "original" && change?.status === "tracked"),
      "Resolve the existing revision in the document first.",
      409,
    );
  }
  if (!sent || (row?.moved && !counter)) {
    let index = insertionPoint(doc, round, result, issue.target);
    if (!sent) paragraph = { id: uuid(), kind: row.kind, text: "" };
    else {
      const old = doc.clauses.indexOf(paragraph);
      if (old < index) index--;
      doc.clauses.splice(old, 1);
    }
    doc.clauses.splice(index, 0, paragraph);
  }
  record.clauseId = paragraph.id;
  // Empty paragraphs retain comment anchors. A counter is a real Word-style
  // track against the return; rejecting it restores the counterparty wording.
  if (counter || !sent || sent.text !== returned) {
    record.changeId = uuid();
    const event = { author, revision: doc.revision + 1, at: record.createdAt, detail: label };
    if (change) {
      Object.assign(change, {
        status: "stale",
        supersededBy: record.changeId,
        updatedAt: record.createdAt,
      });
      (change.timeline ??= []).push({ ...event, event: "Superseded by return" });
    }
    if (counter) record.after = after;
    doc.changes.unshift({
      id: record.changeId,
      clauseId: paragraph.id,
      source: "return",
      roundId: round.id,
      returnId: result.id,
      issueId: issue.id,
      author,
      createdAt: record.createdAt,
      title: `${counter ? "Counter" : "Accepted return"} · ${issue.tags[0]}`,
      before: counter ? returned : (sent?.text ?? ""),
      after: counter ? after : returned,
      status: counter ? "tracked" : "accepted",
      priority: issue.priority,
      revision: doc.revision + 1,
      position: counter ? "Counter" : "Return",
      reviewedBy: author,
      ...(last && { approvedBy: author }),
      timeline: [{ ...event, event: counter ? "Tracked counter" : "Accepted return" }],
      reason: record.reason || `${counter ? "Counter to" : "Accepted"} ${result.name} · ${round.name}`,
    });
    paragraph.text = returned;
  }
  if (last?.commentId) {
    const thread = doc.comments.find(
      (c) => c.id === last.commentId && c.issueId === issue.id && c.audience === "internal",
    );
    if (thread) {
      thread.replies.push({
        id: uuid(),
        author,
        audience: "internal",
        createdAt: record.createdAt,
        text: `${counter ? "Countered" : "Accepted"}${record.reason ? ` · ${record.reason}` : ""}`,
      });
      thread.resolved = true;
    }
  }
  issue.decisions.push(record);
  return `${counter ? "Countered" : "Accepted"} · ${label}`;
}

export function applyRound(doc, action, author, role) {
  check(["owner", "reviewer"].includes(role), "Viewers cannot change rounds.", 403);
  doc.rounds ??= [];
  if (role !== "owner" && ["round", "return"].includes(action.type)) {
    const pending = doc.rounds
      .at(-1)
      ?.returns.at(-1)
      ?.issues.some((i) => i.decisions.at(-1)?.decision === "escalate");
    check(!pending, "An owner must review pending escalations before archiving this return.", 403);
  }
  if (action.type === "round") {
    check(
      ["redline", "clean", "original"].includes(action.mode) &&
        string(action.name, 120) &&
        action.name.trim(),
      "Choose a format and name this round.",
    );
    const name = action.name.trim();
    check(
      !doc.rounds.some((r) => normalize(r.name) === normalize(name)),
      "Give each sent round a unique name.",
    );
    doc.rounds.push({
      id: uuid(),
      name,
      mode: action.mode,
      author,
      createdAt: now(),
      revision: doc.revision,
      sent: snapshot(doc, action.mode),
      returns: [],
    });
    return `Marked sent · ${name}`;
  }
  const round = doc.rounds.at(-1);
  check(round && round.id === action.roundId, "Compare against the latest sent round.", 409);
  if (action.type === "return") {
    check(string(action.name, 500) && action.name.trim() && action.doc, "Choose a returned document.");
    const rows = importReturn(action.doc);
    const result = {
      id: uuid(),
      name: action.name.trim(),
      author,
      createdAt: now(),
      demo: action.demo === true,
      warnings: Array.isArray(action.doc.warnings)
        ? action.doc.warnings.filter((w) => string(w, 500)).slice(0, 10)
        : [],
      rows,
      issues: compare(round.sent, rows),
      wordVersion: wordRoundTripVersions(doc).length + 1,
      revision: (doc.revision || 0) + 1,
    };
    round.returns.push(result);
    if (doc.settings && typeof doc.settings === "object") {
      doc.settings = {
        ...doc.settings,
        ...scopeSettings("since_version", doc, { ...doc.settings, baselineRoundId: round.id }),
      };
    }
    return `Ingested Word return · ${result.name} · Word v${result.wordVersion}`;
  }
  const result = round.returns.at(-1);
  check(
    action.type === "returnDecision" && result && action.returnId === result.id,
    "Review the latest return before deciding.",
    409,
  );
  return decide(doc, round, result, action, author, role);
}

export const REVIEW_SCOPE_MODES = ["entire", "tracked_changes", "since_version"];

export const REVIEW_SCOPE_LABELS = {
  entire: "Review Entire Document",
  tracked_changes: "Review Tracked Changes",
  since_version: "Review Changes Since Version",
};

export function reviewScopeMode(settings = {}) {
  if (REVIEW_SCOPE_MODES.includes(settings.reviewScopeMode)) return settings.reviewScopeMode;
  if (settings.changedOnly) return "since_version";
  return "entire";
}

export function reviewScopeLabel(settings = {}) {
  return REVIEW_SCOPE_LABELS[reviewScopeMode(settings)];
}

export function scopeSettings(mode, doc, settings = {}) {
  const nextMode = REVIEW_SCOPE_MODES.includes(mode) ? mode : "entire";
  const rounds = doc.rounds || [];
  const baseline =
    nextMode === "since_version"
      ? (settings.baselineRoundId && rounds.some((round) => round.id === settings.baselineRoundId)
          ? settings.baselineRoundId
          : rounds.at(-1)?.id) || null
      : null;
  return {
    reviewScopeMode: nextMode,
    changedOnly: nextMode === "since_version",
    baselineRoundId: baseline,
  };
}

function workingText(doc, clause) {
  const tracked = (doc.changes || []).find((change) => change.status === "tracked" && change.clauseId === clause.id);
  return tracked?.after ?? clause.text;
}

export function changedClauseIds(doc, roundId = null) {
  const rounds = doc.rounds || [];
  const target = roundId ? rounds.find((r) => r.id === roundId) : rounds.at(-1);
  const sent = target?.sent;
  if (!Array.isArray(sent) || !sent.length) return [];
  const snapshot = new Map(sent.map((row) => [row.id, row]));
  const ids = new Set();
  for (const clause of doc.clauses || []) {
    const row = snapshot.get(clause.id);
    if (!row) {
      ids.add(clause.id);
      continue;
    }
    const sentText = row.text;
    const sentBase = row.base ?? row.text;
    if (clause.text !== sentBase || workingText(doc, clause) !== sentText) ids.add(clause.id);
  }
  const latestReturn = target?.returns?.at(-1);
  for (const issue of latestReturn?.issues || []) {
    const sentRow = issue.source >= 0 ? sent[issue.source] : null;
    if (sentRow?.id) ids.add(sentRow.id);
    const decidedId = issue.decisions?.at(-1)?.clauseId;
    if (decidedId) ids.add(decidedId);
  }
  return [...ids];
}

export function trackedClauseIds(doc) {
  return [...new Set((doc.changes || []).filter((c) => c.status === "tracked").map((c) => c.clauseId))];
}

export function scopedClauseIds(doc, settings = {}) {
  const mode = reviewScopeMode(settings);
  if (mode === "tracked_changes") return new Set(trackedClauseIds(doc));
  if (mode === "since_version") return new Set(changedClauseIds(doc, settings.baselineRoundId || null));
  return null;
}

export function isHiddenReturnIssue(issue) {
  return issue.tracking === "Untracked" || issue.tracking === "Mixed";
}

export function isResolvedReturnIssue(issue) {
  const decision = issue.decisions?.at(-1)?.decision;
  return decision === "accept" || decision === "counter";
}

export function wordRoundTripVersions(doc) {
  const versions = [];
  for (const round of doc.rounds || []) {
    versions.push({
      n: versions.length + 1,
      kind: "sent",
      id: round.id,
      roundId: round.id,
      returnId: null,
      name: round.name,
      label: `Sent Word · ${round.name}`,
      author: round.author || "",
      createdAt: round.createdAt || null,
      revision: round.revision ?? null,
      demo: false,
      snapshot: (round.sent || []).map(({ id, kind, text }) => ({ id, kind, text })),
    });
    for (const result of round.returns || []) {
      versions.push({
        n: Number.isInteger(result.wordVersion) ? result.wordVersion : versions.length + 1,
        kind: "returned",
        id: result.id,
        roundId: round.id,
        returnId: result.id,
        name: result.name,
        label: `Returned Word · ${result.name}`,
        author: result.author || "",
        createdAt: result.createdAt || null,
        revision: result.revision ?? null,
        demo: result.demo === true,
        snapshot: (result.rows || []).map((row, index) => ({
          id: row.id || `${result.id}:${index}`,
          kind: row.kind,
          text: row.text,
        })),
      });
    }
  }
  return versions;
}

export function latestWordRoundTrip(doc) {
  return wordRoundTripVersions(doc).at(-1) || null;
}

export function analyzeReturnedWord(doc, round = (doc.rounds || []).at(-1), result = round?.returns?.at(-1)) {
  if (!round || !result || !Array.isArray(result.issues)) return null;
  const versions = wordRoundTripVersions(doc);
  const version = versions.find((item) => item.returnId === result.id);
  const changedClauseIds = [];
  const seen = new Set();
  for (const issue of result.issues) {
    const sentRow = issue.source >= 0 ? round.sent?.[issue.source] : null;
    const id = sentRow?.id || issue.decisions?.at(-1)?.clauseId || null;
    if (id && !seen.has(id)) {
      seen.add(id);
      changedClauseIds.push(id);
    }
  }
  const hiddenItems = result.issues.filter(isHiddenReturnIssue);
  const trackedItems = result.issues.filter((issue) => issue.tracking === "Tracked");
  return {
    wordVersion: result.wordVersion || version?.n || null,
    returnId: result.id,
    returnName: result.name,
    roundId: round.id,
    roundName: round.name,
    returnedAt: result.createdAt || null,
    sentAt: round.createdAt || null,
    reviewScopeMode: "since_version",
    reviewScopeLabel: REVIEW_SCOPE_LABELS.since_version,
    baselineRoundId: round.id,
    changedClauseIds,
    changedCount: changedClauseIds.length,
    issueCount: result.issues.length,
    hiddenCount: hiddenItems.filter((issue) => !isResolvedReturnIssue(issue)).length,
    hiddenTotal: hiddenItems.length,
    trackedCount: trackedItems.filter((issue) => !isResolvedReturnIssue(issue)).length,
    trackedTotal: trackedItems.length,
    hiddenTitle: "Hidden/Untracked Redline Alert",
    counterpartyChannel: "word",
  };
}

export function hiddenRedlines(doc) {
  const round = (doc.rounds || []).at(-1);
  const latest = round?.returns?.at(-1);
  if (!round || !latest || !Array.isArray(latest.issues)) {
    return { roundId: null, roundName: null, returnName: null, count: 0, items: [] };
  }
  const items = latest.issues
    .filter(isHiddenReturnIssue)
    .map((issue) => {
      const sentRow = issue.source >= 0 ? round.sent?.[issue.source] : null;
      const returnRow = issue.target >= 0 ? latest.rows?.[issue.target] : null;
      return {
        id: issue.id,
        clauseId: sentRow?.id || issue.decisions?.at(-1)?.clauseId || null,
        tracking: issue.tracking,
        priority: issue.priority,
        tags: issue.tags || [],
        details: issue.details || [],
        before: sentRow?.text || "",
        after: returnRow?.text || "",
        resolved: isResolvedReturnIssue(issue),
      };
    });
  const count = items.filter((item) => !item.resolved).length;
  const analysis = analyzeReturnedWord(doc, round, latest);
  return {
    title: "Hidden/Untracked Redline Alert",
    roundId: round.id,
    roundName: round.name,
    returnId: latest.id,
    returnName: latest.name,
    wordVersion: analysis?.wordVersion || latest.wordVersion || null,
    count,
    totalCount: items.length,
    items,
  };
}
