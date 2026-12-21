import { randomUUID as uuid } from "node:crypto";
import { analyze, defaults, mergeFirstPass, sample } from "../domain/review.js";
import {
  evaluatePlaybook,
  extraPlaybookRules,
  findingId,
  LADDER_RUNGS,
  mergePlaybookAi,
  overridesFromPlaybook,
  positionForRung,
  selectedRung,
  usesRegexEngine,
  validatePlaybook,
} from "../domain/playbook.js";
import { applyRound, scopedClauseIds } from "../domain/rounds.js";
import { buildConsistencyFixProposal, translateFindingTerms } from "../domain/consistency.js";
import {
  applyRedlineReview,
  applyRevise,
  applyRewrite,
  insertMissingClause,
  leaksInternal,
  summarizeRedlines,
} from "../domain/redlines.js";
import { counterpartyRationale } from "../domain/word-review.js";
import { stripProjectRuntime } from "../domain/projects.js";
import { normalizeStyle, postureLabel } from "../domain/posture.js";

const now = () => new Date().toISOString();
function requireValue(value, message = "Invalid request") {
  if (!value) throw Object.assign(new Error(message), { status: 400 });
}
const text = (s, max = 100000) => typeof s === "string" && s.length <= max;
function event(c, event, author, revision, detail = "") {
  c.timeline = [...(c.timeline || []), { event, author, revision, detail, at: now() }];
}
function validSpan(p, e) {
  if (!p || !e) return false;
  const { start, end, quote } = e;
  return (
    Number.isInteger(start) &&
    Number.isInteger(end) &&
    start >= 0 &&
    start <= end &&
    end <= p.text.length &&
    p.text.slice(start, end) === quote
  );
}
function changedSpan(before, after) {
  let start = 0,
    end = before.length,
    right = after.length;
  while (start < end && start < right && before[start] === after[start]) start++;
  while (end > start && right > start && before[end - 1] === after[right - 1]) {
    end--;
    right--;
  }
  return { start, end, quote: before.slice(start, end), replacement: after.slice(start, right) };
}
function currentSpan(c, p) {
  return (
    c.before === p?.text && (!c.evidence || validSpan(p, c.evidence)) && (!c.span || validSpan(p, c.span))
  );
}
function validate(doc) {
  requireValue(text(doc.title, 500) && doc.title.trim(), "Missing document name");
  requireValue(
    Array.isArray(doc.clauses) && doc.clauses.length && doc.clauses.length <= 3000,
    "Use a document with 1–3000 paragraphs.",
  );
  const keys = new Set();
  const distinct = (id) => {
    requireValue(text(id, 200) && id && !keys.has(id), "Duplicate or missing identifier");
    keys.add(id);
  };
  for (const c of doc.clauses) {
    distinct(c.id);
    requireValue(text(c.text) && ["title", "heading", "p"].includes(c.kind), "Invalid paragraph");
  }
  const pending = new Set();
  const byId = new Map(doc.clauses.map((c) => [c.id, c]));
  keys.clear();
  for (const c of doc.changes) {
    distinct(c.id);
    requireValue(
      ["proposed", "tracked", "accepted", "rejected", "dismissed", "stale", "superseded"].includes(
        c.status,
      ) &&
        text(c.before) &&
        text(c.after) &&
        text(c.title) &&
        text(c.reason) &&
        text(c.author) &&
        text(c.priority),
      "Invalid change",
    );
    if (["tracked", "proposed"].includes(c.status)) {
      requireValue(
        byId.get(c.clauseId)?.text === c.before && !pending.has(c.clauseId) && c.after !== c.before,
        "Resolve the existing revision in this paragraph first.",
      );
      pending.add(c.clauseId);
    }
  }
  keys.clear();
  for (const c of doc.comments) {
    distinct(c.id);
    requireValue(
      byId.has(c.clauseId) && [c, ...c.replies].every((v) => text(v.text) && text(v.author)),
      "Invalid comment",
    );
  }
  requireValue(JSON.stringify(view(doc)).length < 4_000_000, "This review exceeds the demo size limit.");
}

function run(doc, settings, ruleId, revision = doc.revision + 1, aiFindings = [], playbookFindings = []) {
  const s = { ...defaults, ...settings, style: normalizeStyle(settings.style || defaults.style) };
  requireValue(
    ["Light", "Market", "Firm"].includes(s.style) &&
      ["Client", "Provider"].includes(s.party) &&
      ["New York", "California", "Texas", "Washington", "Delaware"].includes(s.jurisdiction) &&
      text(s.instructions, 5000) &&
      text(s.context, 50000) &&
      text(s.contextName, 500) &&
      (s.projectId == null || text(s.projectId, 80)) &&
      (s.projectInstructions == null || text(s.projectInstructions, 5000)) &&
      (s.projectContext == null || text(s.projectContext, 100000)) &&
      (!s.scope || doc.clauses.some((c) => c.id === s.scope)) &&
      (s.changedOnly == null || s.changedOnly === true || s.changedOnly === false) &&
      (s.reviewScopeMode == null || ["entire", "tracked_changes", "since_version"].includes(s.reviewScopeMode)) &&
      (s.baselineRoundId == null || text(s.baselineRoundId, 80)) &&
      (s.playbookId == null || text(s.playbookId, 80)),
    "Check your review settings.",
  );
  if (s.playbook) s.playbook = validatePlaybook(s.playbook);
  if (s.playbook?.kind === "msa") s.overrides = { ...overridesFromPlaybook(s.playbook), ...s.overrides };
  s.reviewScopeMode = s.reviewScopeMode || (s.changedOnly ? "since_version" : "entire");
  s.changedOnly = s.reviewScopeMode === "since_version";
  if (s.reviewScopeMode === "since_version") {
    requireValue(doc.rounds?.length, "Save a sent round before reviewing changes since a version.");
    if (!s.baselineRoundId) s.baselineRoundId = doc.rounds.at(-1).id;
    requireValue(
      doc.rounds.some((round) => round.id === s.baselineRoundId),
      "Choose a saved round to compare.",
    );
  } else {
    s.baselineRoundId = null;
  }
  if (s.selection) {
    const p = doc.clauses.find((v) => v.id === s.scope);
    requireValue(
      s.selection.clauseId === s.scope &&
        s.selection.revision === doc.revision &&
        validSpan(p, s.selection) &&
        s.selection.quote.length,
      "Selection out of date. Select the words again.",
    );
  }
  for (const v of Object.values(s.overrides || {})) {
    requireValue(
      v && ["preferred", "fallback", "escalation"].every((k) => v[k] == null || text(v[k], 2000)),
      "Invalid policy position.",
    );
  }
  const changed = scopedClauseIds(doc, s);
  const matches = (r) =>
    (!ruleId || r.ruleId === ruleId) &&
    (!s.scope || r.clauseId === s.scope) &&
    (!changed || (r.clauseId && changed.has(r.clauseId))) &&
    (!s.selection || (r.evidence?.start < s.selection.end && r.evidence?.end > s.selection.start));
  doc.settings = s;
  doc.changes = doc.changes.filter(
    (c) =>
      !(
        c.status === "proposed" &&
        ["playbook", "ai"].includes(c.source) &&
        !c.escalated &&
        !c.conflict &&
        (matches(c) || (changed && (!c.clauseId || !changed.has(c.clauseId))))
      ),
  );
  const occupied = new Set(
    doc.changes.filter((c) => ["tracked", "proposed"].includes(c.status)).map((c) => c.clauseId),
  );
  const customBook = s.playbook && !usesRegexEngine(s.playbook);
  const extraRules = extraPlaybookRules(s.playbook);
  const playbookRule = Boolean(ruleId) && String(ruleId).startsWith("pb:");
  const regexOnly = Boolean(ruleId) && !String(ruleId).startsWith("ai:") && !playbookRule;
  const regex =
    customBook
      ? analyze(doc, s).filter((r) => String(r.ruleId).startsWith("custom:") && (!ruleId || r.ruleId === ruleId))
      : regexOnly || !ruleId
        ? analyze(doc, s).filter((r) => !ruleId || r.ruleId === ruleId)
        : [];
  const scoped = regex.filter((r) => matches(r) || (!r.clauseId && !changed && !s.scope && !s.selection));
  const authoredBook = customBook
    ? s.playbook
    : extraRules.length
      ? { ...s.playbook, kind: "custom", engine: "text", rules: extraRules }
      : null;
  const authored = authoredBook
    ? mergePlaybookAi(doc, evaluatePlaybook(doc, authoredBook, s, ruleId), playbookFindings).filter(
        (r) => matches(r) || (!r.clauseId && !changed && !s.scope && !s.selection),
      )
    : [];
  const rules = [
    ...mergeFirstPass(doc, scoped, regexOnly || customBook ? [] : aiFindings, {
      ...s,
      changedIds: changed ? [...changed] : undefined,
    }).filter((r) => matches(r) || (!r.clauseId && !changed && !s.scope && !s.selection)),
    ...authored,
  ].map((row) => (String(row.ruleId || "").startsWith("custom:") ? row : translateFindingTerms(doc, row)));
  if (s.selection && !rules.length) {
    const passed = analyze(doc, { ...s, selection: null }).filter(
      (row) => row.clauseId === s.scope && row.outcome === "Passed",
    );
    if (passed.length) rules.push(...passed);
    else
      requireValue(
        false,
        "No supported match in these words. Select the complete phrase or write a suggestion.",
      );
  }
  for (const r of rules) {
    r.revision = revision;
    r.id = r.id || findingId(r.ruleId, r.clauseId);
    r.policy = s.playbookId
      ? `${s.playbook?.name || "Playbook"} v${s.playbookVersion || s.playbook?.version || 1}`
      : s.policyId
        ? `Policy v${s.policyVersion}`
        : `${s.party} · ${postureLabel(s.style)}`;
    r.policyId = s.policyId || s.playbookId;
    if (r.clauseId) {
      const p = doc.clauses.find((cl) => cl.id === r.clauseId);
      r.before = p?.text;
      if (
        ["Passed", "Flagged", "Fallback acceptable"].includes(r.outcome) &&
        (!validSpan(p, r.evidence) || !r.evidence.quote || p.nativeOnly)
      ) {
        r.outcome = "Needs review";
        r.reason = p?.nativeOnly
          ? "This paragraph can only be rewritten in Word."
          : "Cannot safely verify this source. Check the original language.";
      }
    }
  }
  const keepPriorRules = Boolean(ruleId || s.scope || s.selection);
  doc.rules = [
    ...(keepPriorRules ? doc.rules.filter((r) => !matches(r)) : changed ? [] : doc.rules.filter((r) => !matches(r))),
    ...rules,
  ];
  for (const r of rules) {
    if (r.nativeComment && r.clauseId) {
      const exists = doc.comments.some(
        (note) => note.clauseId === r.clauseId && note.author === "Quill" && note.text === r.reason,
      );
      if (!exists)
        doc.comments.push({
          id: uuid(),
          clauseId: r.clauseId,
          text: r.reason,
          author: "Quill",
          createdAt: now(),
          audience: "internal",
          resolved: false,
          replies: [],
        });
    }
    if (r.comments?.internal && r.clauseId) {
      const exists = doc.comments.some(
        (note) => note.clauseId === r.clauseId && note.author === "Quill" && note.text === r.comments.internal,
      );
      if (!exists)
        doc.comments.push({
          id: uuid(),
          clauseId: r.clauseId,
          text: r.comments.internal,
          author: "Quill",
          createdAt: now(),
          audience: "internal",
          resolved: false,
          replies: [],
        });
    }
    if (r.outcome !== "Flagged" || r.after === r.before) continue;
    if (occupied.has(r.clauseId)) {
      r.outcome = "Pending";
      continue;
    }
    r.changeId = uuid();
    occupied.add(r.clauseId);
    const change = {
      ...r,
      id: r.changeId,
      status: "proposed",
      author: "Quill",
      source: r.source === "ai" ? "ai" : "playbook",
      origin: r.source === "ai" ? "ai" : "playbook",
      position: "Preferred",
      keptFallback: false,
      preferredAfter: r.preferred || r.after,
      proposedBy: "Quill",
      autoComment: !!s.autoComment,
      span: changedSpan(r.before, r.after),
      createdAt: now(),
    };
    event(change, "Proposed", "Quill", revision, r.policy);
    if (s.approvalRouting === "all" || (s.approvalRouting === "high" && r.priority === "High")) {
      change.escalated = true;
      change.requestedBy = r.policy;
      change.escalationNote = r.escalation;
      event(change, "Requested owner approval", "Quill", revision, r.escalation);
    }
    doc.changes.push(change);
  }
  doc.settings = stripProjectRuntime(doc.settings);
}
function normalize({ clauses, changes = [], comments = [] }) {
  return {
    clauses,
    changes: changes.map((c) => ({
      title: "Document revision",
      author: "Word",
      reason: "Imported revision",
      priority: "Medium",
      createdAt: now(),
      ...c,
    })),
    comments: comments.map((c) => ({
      author: "Word",
      createdAt: now(),
      resolved: false,
      replies: [],
      audience: "internal",
      ...c,
    })),
  };
}
export function create(id, data, author = "Alex Morgan") {
  const source = data || sample();
  const doc = {
    id,
    title: source.title,
    matter: data ? source.title : `Northstar · ${id === "sample" ? "MSA" : id.slice(0, 6)}`,
    owner: author,
    rounds: [],
    policies: [],
    warnings: Array.isArray(source.warnings) ? source.warnings.filter((w) => text(w, 500)) : [],
    revision: 1,
    ...normalize(source),
    settings: defaults,
    rules: [],
    versions: [],
  };
  validate(doc);
  if (!data)
    run(
      doc,
      { ...defaults, clientName: "Northstar Labs, Inc.", providerName: "Meridian Studio LLC" },
      null,
      1,
    );
  return record(doc, data ? "Opened document" : "Original draft", author, true);
}
function record(doc, label, author, original = false) {
  const paragraphs = new Map(doc.clauses.map((c) => [c.id, c]));
  for (const c of doc.changes) {
    if (c.status === "proposed" && !currentSpan(c, paragraphs.get(c.clauseId))) {
      c.status = "stale";
      event(c, "Source changed", author, doc.revision);
    }
  }
  for (const r of doc.rules) {
    if (!r.clauseId) continue;
    const c = doc.changes.find((c) => c.id === r.changeId);
    if (paragraphs.get(r.clauseId)?.text !== r.before || ["stale", "superseded"].includes(c?.status))
      r.outcome = "Stale";
    else if (c?.conflict) r.outcome = "Needs review";
    else if (c?.status === "tracked") r.outcome = "Pending";
    else if (c?.status === "proposed")
      r.outcome =
        c.rung === "fallback_1" || c.position === "Fallback" || (c.keptFallback && paragraphs.get(r.clauseId)?.text === r.before)
          ? "Fallback acceptable"
          : "Flagged";
    else if (c?.status === "dismissed" || c?.status === "rejected") r.outcome = "Needs review";
  }
  validate(doc);
  const tracked = new Map(
    doc.changes.filter((c) => c.status === "tracked").map((c) => [c.clauseId, c.after]),
  );
  const snapshot = doc.clauses.map((c) => (original ? c : { ...c, text: tracked.get(c.id) ?? c.text }));
  const { versions } = doc;
  versions.push({ revision: doc.revision, author, label, createdAt: now(), snapshot });
  doc.createdAt ??= versions[0].createdAt;
  doc.updatedAt = versions.at(-1).createdAt;
  const max = Math.max(2, Math.min(50, Math.floor(12_000_000 / JSON.stringify(snapshot).length)));
  if (versions.length > max) versions.splice(1, versions.length - max);
  return doc;
}
export function update(current, a, author, role = "owner", workspacePolicies = current.policies) {
  if (a.expectedRevision !== current.revision)
    throw Object.assign(new Error("Another reviewer updated this document. Check the changes and retry."), {
      status: 409,
    });
  const doc = structuredClone(current);
  const version = doc.revision + 1;
  if (role === "viewer" || (["approve", "rename", "policy"].includes(a.type) && role !== "owner")) {
    throw Object.assign(new Error("This action requires a different workspace role."), { status: 403 });
  }
  const selected = doc.changes.find((c) => c.id === a.id);
  const paragraph = doc.clauses.find((c) => c.id === a.clauseId);
  const thread = doc.comments.find((c) => c.id === a.id);
  const note = (body) => {
    requireValue(text(body, 5000) && body.trim(), "Write a comment first.");
    return { id: uuid(), text: body.trim(), author, createdAt: now(), audience: "internal" };
  };
  let label;
  switch (a.type) {
    case "run":
      run(
        doc,
        a.settings,
        a.ruleId,
        version,
        Array.isArray(a.aiFindings) ? a.aiFindings : [],
        Array.isArray(a.playbookFindings) ? a.playbookFindings : [],
      );
      label = `${doc.settings.playbook?.name || `${doc.settings.party} playbook`} · ${postureLabel(doc.settings.style)}`;
      break;
    case "round":
    case "return":
    case "returnDecision":
      label = applyRound(doc, a, author, role);
      break;
    case "redlines": {
      const review = summarizeRedlines(doc, {
        source: ["tracked", "return", "auto"].includes(a.source) ? a.source : "auto",
        playbook: a.playbook,
        settings: doc.settings,
        ai: a.redlineAi,
      });
      label = applyRedlineReview(doc, review);
      break;
    }
    case "reviseRedline":
      label = applyRevise(doc, a, author, version);
      break;
    case "insertMissing":
      label = insertMissingClause(doc, a, author, version);
      break;
    case "rewrite":
      label = applyRewrite(doc, a, author, version, a.rewriteAfter);
      break;
    case "policy": {
      requireValue(
        text(a.name, 100) && a.name.trim() && a.settings && JSON.stringify(a.settings).length < 200000,
        "Provide a valid policy name and settings.",
      );
      const {
        scope,
        selection,
        context,
        contextName,
        clientName,
        providerName,
        policyId,
        policyVersion: parentVersion,
        playbook: incomingPlaybook,
        ...settings
      } = a.settings;
      const playbook = incomingPlaybook ? validatePlaybook({ ...incomingPlaybook, name: a.name.trim() }) : undefined;
      const name = a.name.trim();
      const policyVersion =
        1 +
        Math.max(
          0,
          ...workspacePolicies
            .filter((p) => p.name.toLowerCase() === name.toLowerCase())
            .map((p) => p.version),
        );
      const id = uuid();
      doc.policies.push({
        id,
        name,
        version: policyVersion,
        settings: playbook ? { ...settings, playbookId: id, playbookVersion: policyVersion, playbook } : settings,
        ...(playbook && { playbook: { ...playbook, id, name, version: policyVersion } }),
        author,
        createdAt: now(),
      });
      label = `Saved ${name} · v${policyVersion}`;
      break;
    }
    case "rename":
      requireValue(text(a.name, 100) && a.name.trim(), "Enter a matter name.");
      doc.matter = a.name.trim();
      label = `Named matter ${doc.matter}`;
      break;
    case "linkProject":
      requireValue(a.projectId == null || (text(a.projectId, 80) && a.projectId), "Choose a project.");
      if (a.projectId) doc.settings = { ...doc.settings, projectId: a.projectId };
      else {
        const { projectId, ...rest } = doc.settings || {};
        doc.settings = rest;
      }
      label = a.projectId ? "Linked matter project" : "Unlinked matter project";
      break;
    case "propose": {
      requireValue(
        paragraph && text(a.after) && a.after !== paragraph.text,
        "Change some text before proposing.",
      );
      requireValue(!paragraph.nativeOnly, "Review this paragraph in Word.");
      const old = doc.changes.find(
        (c) => c.id === a.id && c.clauseId === a.clauseId && c.status === "proposed",
      );
      if (a.alternative) {
        const live = doc.changes.find((c) => c.clauseId === paragraph.id && c.status === "proposed");
        requireValue(
          live &&
            !live.escalated &&
            !live.conflict &&
            a.after !== live.after &&
            a.base === paragraph.text &&
            Number.isInteger(a.baseRevision) &&
            a.baseRevision < version,
          "This draft has changed. Check the current wording.",
        );
        live.conflict = { after: a.after, author, at: now(), baseRevision: a.baseRevision };
        event(live, "Saved competing wording", author, version, a.after);
        label = "Saved both proposals";
        break;
      }
      if (a.resolveConflict) {
        requireValue(old?.conflict && role === "owner", "Only an owner can resolve competing proposals.");
        requireValue([old.after, old.conflict.after].includes(a.after), "Choose a saved proposal.");
        if (a.after === old.conflict.after) {
          event(old, "Preserved previous wording", old.author, version, old.after);
          old.author = old.conflict.author;
          old.after = a.after;
          old.evidence = old.span = changedSpan(paragraph.text, old.after);
          old.position = "Alternative";
          old.source = "manual";
        }
        delete old.conflict;
        old.approvedBy = author;
        old.revision = version;
        event(old, "Resolved competing proposals", author, version, old.after);
        label = "Resolved competing proposals";
        break;
      }
      requireValue(!a.id || old, "This suggestion is no longer available.");
      requireValue(!old?.conflict, "An owner must resolve competing proposals first.");
      requireValue(!old?.escalated, "Resolve this escalation before editing.");
      const rung = LADDER_RUNGS.includes(a.rung)
        ? a.rung
        : a.position === "Fallback" ? "fallback_1"
        : a.position === "Preferred" ? "standard"
        : a.position === "Fallback 2" ? "fallback_2"
        : a.position === "Walk-away" ? "walk_away"
        : selectedRung(old);
      const after = typeof a.after === "string" && a.after ? a.after : old?.after;
      requireValue(typeof after === "string" && after, "Choose wording for this proposal.");
      const span = changedSpan(paragraph.text, after);
      const evidence = old?.evidence && validSpan(paragraph, old.evidence) ? old.evidence : span;
      const change = {
        id: uuid(),
        title: "Suggested wording",
        priority: "Medium",
        ...old,
        source: "manual",
        origin: old?.origin || old?.source || "manual",
        before: paragraph.text,
        after,
        author,
        clauseId: a.clauseId,
        status: "proposed",
        position: rung
          ? positionForRung(rung)
          : a.position === "Fallback" ? "Fallback" : a.position === "Preferred" ? "Preferred" : "Custom",
        ...(rung ? { rung } : {}),
        span,
        evidence,
        revision: version,
        proposedBy: author,
        approvedBy: null,
        createdAt: now(),
        reason: a.reason || "Proposed by " + author,
      };
      event(change, old ? "Edited" : "Proposed", author, version, change.rung || change.position);
      if (
        old?.approvedBy ||
        doc.settings.approvalRouting === "all" ||
        (doc.settings.approvalRouting === "high" && change.priority === "High")
      ) {
        change.escalated = true;
        change.requestedBy = author;
        change.escalationNote = change.escalation || "Check the new wording before tracking.";
        event(change, "Requested owner approval", author, version, change.escalationNote);
      }
      if (old) Object.assign(old, change);
      else doc.changes.unshift(change);
      label = old ? "Edited suggestion" : "Proposed wording";
      break;
    }
    case "decide": {
      const actions = {
        tracked: "Tracked",
        accepted: "Accepted",
        rejected: "Rejected",
        dismissed: "Dismissed",
      };
      requireValue(Array.isArray(a.ids) && a.ids.length && Object.hasOwn(actions, a.status));
      for (const id of a.ids) {
        const c = doc.changes.find((c) => c.id === id);
        requireValue(
          c &&
            ((c.status === "proposed" && ["tracked", "dismissed"].includes(a.status)) ||
              (c.status === "tracked" && ["accepted", "rejected"].includes(a.status))),
          "This change has already been reviewed.",
        );
        const p = doc.clauses.find((p) => p.id === c.clauseId);
        requireValue(currentSpan(c, p), "The evidence has changed. Rerun this rule before proceeding.");
        requireValue(!p.nativeOnly && !c.nativeOnly, "This revision needs a decision in Word.");
        requireValue(!c.escalated && !c.conflict, "Resolve the owner's approval request or conflict first.");
        c.undo = { status: c.status, revision: version };
        if (a.status === "accepted") p.text = c.after;
        if (a.status === "tracked") {
          c.appliedBy = author;
          if (a.comment) {
            const rationale = counterpartyRationale(doc, c);
            requireValue(rationale, "Write a counterparty-safe comment first.");
            requireValue(
              !leaksInternal(rationale, doc),
              "Internal notes cannot be posted to Counterparty or Word.",
            );
            const audience = ["word", "external"].includes(a.audience) ? a.audience : "word";
            const n = { ...note(rationale), audience };
            doc.comments.unshift({ ...n, clauseId: c.clauseId, resolved: false, replies: [] });
            c.undo.note = n.id;
          } else if ((c.autoComment ?? doc.settings.autoComment) && c.reason) {
            const n = note(c.reason);
            doc.comments.push({ ...n, clauseId: c.clauseId, resolved: false, replies: [] });
            c.undo.note = n.id;
          }
        }
        c.status = a.status;
        c.reviewedBy = author;
        c.updatedAt = now();
        event(c, actions[a.status], author, version, c.position || "");
        if (p?.pendingInsert && a.status === "accepted") delete p.pendingInsert;
        if (p?.pendingInsert && ["dismissed", "rejected"].includes(a.status)) {
          doc.clauses = doc.clauses.filter((clause) => clause.id !== p.id);
          doc.comments = doc.comments.filter((note) => note.clauseId !== p.id);
        }
      }
      const occupied = new Set(
        doc.changes.filter((change) => ["tracked", "proposed"].includes(change.status)).map((change) => change.clauseId),
      );
      for (const rule of doc.rules) {
        if (rule.outcome !== "Pending" || !rule.clauseId || occupied.has(rule.clauseId)) continue;
        if (!rule.after || rule.after === rule.before) continue;
        const paragraph = doc.clauses.find((clause) => clause.id === rule.clauseId);
        if (!paragraph || paragraph.text !== rule.before || paragraph.nativeOnly) continue;
        rule.changeId = uuid();
        rule.outcome = "Flagged";
        occupied.add(rule.clauseId);
        doc.changes.unshift({
          ...rule,
          id: rule.changeId,
          status: "proposed",
          author: "Quill",
          source: rule.source === "ai" ? "ai" : "playbook",
          origin: rule.source === "ai" ? "ai" : "playbook",
          position: "Preferred",
          preferredAfter: rule.preferred || rule.after,
          proposedBy: "Quill",
          span: changedSpan(rule.before, rule.after),
          createdAt: now(),
          timeline: [{ event: "Proposed", author: "Quill", revision: version, detail: rule.policy || "", at: now() }],
        });
      }
      label = `${actions[a.status]} ${a.ids.length} change${a.ids.length > 1 ? "s" : ""}`;
      break;
    }
    case "undo": {
      requireValue(
        selected?.undo?.revision === doc.revision,
        "A newer version exists. Compare it before making another change.",
      );
      const restore = a.all ? doc.changes.filter((c) => c.undo?.revision === doc.revision) : [selected];
      for (const c of restore) {
        const p = doc.clauses.find((p) => p.id === c.clauseId);
        requireValue(
          p && p.text === (c.status === "accepted" ? c.after : c.before),
          "The paragraph has changed.",
        );
        p.text = c.before;
        if (c.undo.note) doc.comments = doc.comments.filter((n) => n.id !== c.undo.note);
        if (c.undo.status === "proposed") delete c.appliedBy;
        c.status = c.undo.status;
        delete c.undo;
        event(c, "Undone", author, version);
      }
      label = restore.length > 1 ? `Restored ${restore.length} issues` : `Restored ${selected.title}`;
      break;
    }
    case "escalate":
    case "approve": {
      const c = selected;
      requireValue(
        c && ["tracked", "proposed"].includes(c.status) && !c.nativeOnly && !c.conflict,
        "This item cannot be escalated.",
      );
      if (a.type === "escalate") {
        requireValue(!c.escalated && text(a.reason || "", 1000));
        c.escalated = true;
        c.escalationNote = a.reason || c.escalation || "Owner review requested";
        c.requestedBy = author;
        label = "Requested owner approval";
      } else {
        requireValue(c.escalated, "This request has already been resolved.");
        c.escalated = false;
        c.approvedBy = author;
        label = "Approved position";
      }
      event(c, label, author, version, c.escalationNote);
      break;
    }
    case "applyConsistencyFix": {
      requireValue(text(a.issueId, 200) && a.issueId, "Choose a consistency issue to fix.");
      const plan = buildConsistencyFixProposal(doc, a.issueId);
      requireValue(plan, "This consistency fix is no longer applicable.");
      const target = doc.clauses.find((c) => c.id === plan.clauseId);
      requireValue(target && !target.nativeOnly, "This paragraph requires Microsoft Word.");
      const existing = doc.changes.find(
        (c) => c.clauseId === target.id && ["tracked", "proposed"].includes(c.status),
      );
      requireValue(
        !existing || existing.status !== "tracked",
        "Accept or reject the tracked change on this paragraph first.",
      );
      requireValue(!existing?.conflict, "An owner must resolve competing proposals first.");
      requireValue(!existing?.escalated, "Resolve this escalation before editing.");
      const working = existing?.after ?? target.text;
      requireValue(plan.after !== working, "No wording change needed.");
      if (plan.after === target.text && existing?.status === "proposed") {
        existing.status = "dismissed";
        existing.revision = version;
        event(existing, "Consistency fix restored accepted wording", author, version, plan.issue.found);
        label = `Consistency fix · ${plan.issue.found}`;
        break;
      }
      const span = changedSpan(target.text, plan.after);
      const nextChange = {
        id: uuid(),
        priority: plan.issue.severity === "high" ? "High" : "Medium",
        ...existing,
        title: plan.title,
        source: "consistency",
        origin: existing?.origin || "consistency",
        before: target.text,
        after: plan.after,
        author,
        clauseId: target.id,
        status: "proposed",
        position: "Consistency QA",
        span,
        evidence: span,
        revision: version,
        proposedBy: author,
        approvedBy: null,
        createdAt: now(),
        reason: plan.reason,
      };
      event(nextChange, existing ? "Consistency fix updated" : "Consistency fix proposed", author, version);
      if (existing) Object.assign(existing, nextChange);
      else doc.changes.unshift(nextChange);
      label = `Consistency fix · ${plan.issue.found}`;
      break;
    }
    case "comment": {
      requireValue(paragraph);
      const audience = ["word", "external"].includes(a.audience) ? a.audience : "internal";
      if (audience !== "internal" && leaksInternal(a.text, doc))
        requireValue(false, "Internal notes cannot be posted to Counterparty or Word.");
      doc.comments.unshift({
        ...note(a.text),
        audience,
        clauseId: paragraph.id,
        replies: [],
        resolved: false,
      });
      label = "Added comment";
      break;
    }
    case "reply":
      requireValue(thread);
      thread.replies.push({ ...note(a.text), audience: thread.audience || "internal" });
      thread.resolved = false;
      label = "Replied to comment";
      break;
    case "resolve":
      requireValue(thread);
      thread.resolved = !thread.resolved;
      label = thread.resolved ? "Resolved thread" : "Reopened thread";
      break;
    case "native": {
      const incoming = normalize(a);
      for (const prior of doc.changes) {
        const next = incoming.changes.find((c) => c.id === prior.id);
        if (prior.escalated || prior.conflict)
          requireValue(
            next &&
              prior.escalated === next.escalated &&
              JSON.stringify(prior.conflict) === JSON.stringify(next.conflict) &&
              prior.status === next.status &&
              prior.after === next.after,
            "Resolve the approval request before syncing this change.",
          );
        if (next && (prior.status !== next.status || prior.after !== next.after)) {
          next.undo = null;
          next.span = changedSpan(next.before, next.after);
          next.evidence = next.span;
          event(next, `Word · ${next.status}`, author, version);
        }
      }
      Object.assign(doc, incoming);
      label = "Synced Word edits";
      break;
    }
    default:
      requireValue(false, "Unknown operation");
  }
  doc.revision++;
  return record(doc, label, author);
}
export function view(doc) {
  return { ...doc, versions: doc.versions.map(({ snapshot, ...v }) => v) };
}
