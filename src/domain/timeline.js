// Negotiation timeline assembled only from facts already stored on a matter.
// Never invents counterparty telemetry, predicted response times, or dispute history.

import { normalizeLifecycle, STATE_LABELS } from "./lifecycle.js";

const KIND_ORDER = {
  version: 0,
  lifecycle: 1,
  round: 2,
  return: 3,
  decision: 4,
  comment: 5,
  reply: 6,
  approval: 7,
};

function parseTime(value) {
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function isoDay(value) {
  const ms = parseTime(value);
  if (ms == null) return null;
  return new Date(ms).toISOString().slice(0, 10);
}

export function formatRecordedDuration(ms) {
  if (!Number.isFinite(ms) || ms < 0) return null;
  const minutes = Math.round(ms / 60_000);
  if (minutes < 1) return "under 1 min";
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.round(ms / 3_600_000);
  if (hours < 24) return `${hours} h`;
  const days = Math.round((ms / 86_400_000) * 10) / 10;
  return `${days} d`;
}

function pushEvent(events, event) {
  if (!event?.title) return;
  events.push({
    id: event.id,
    kind: event.kind,
    at: parseTime(event.at) == null ? null : event.at,
    title: event.title,
    detail: event.detail || "",
    actor: event.actor || "",
    version: event.version ?? null,
    roundId: event.roundId || null,
    returnId: event.returnId || null,
  });
}

function collectVersions(doc, events) {
  for (const version of doc.versions || []) {
    if (!version || version.revision == null) continue;
    pushEvent(events, {
      id: `version-${version.revision}`,
      kind: "version",
      at: version.createdAt,
      title: `Saved v${version.revision}`,
      detail: version.label || "Saved version",
      actor: version.author || "",
      version: version.revision,
    });
  }
}

function collectRounds(doc, events) {
  for (const round of doc.rounds || []) {
    pushEvent(events, {
      id: `round-${round.id}`,
      kind: "round",
      at: round.createdAt,
      title: `Sent · ${round.name || "Round"}`,
      detail: [
        round.mode ? `${round.mode} copy` : null,
        round.revision != null ? `v${round.revision}` : null,
      ]
        .filter(Boolean)
        .join(" · "),
      actor: round.author || "",
      version: round.revision ?? null,
      roundId: round.id,
    });
    for (const result of round.returns || []) {
      const sentAt = parseTime(round.createdAt);
      const returnedAt = parseTime(result.createdAt);
      const elapsed =
        sentAt != null && returnedAt != null && returnedAt >= sentAt
          ? formatRecordedDuration(returnedAt - sentAt)
          : null;
      const issueCount = Array.isArray(result.issues) ? result.issues.length : 0;
      pushEvent(events, {
        id: `return-${result.id}`,
        kind: "return",
        at: result.createdAt,
        title: `Returned · ${result.name || "Reply"}`,
        detail: [
          `${issueCount} compared difference${issueCount === 1 ? "" : "s"}`,
          elapsed ? `${elapsed} after the recorded send` : null,
          result.demo ? "Demo return" : null,
        ]
          .filter(Boolean)
          .join(" · "),
        actor: result.author || "",
        roundId: round.id,
        returnId: result.id,
      });
      for (const issue of result.issues || []) {
        for (const decision of issue.decisions || []) {
          const label =
            decision.decision === "accept"
              ? "Accepted"
              : decision.decision === "counter"
                ? "Countered"
                : decision.decision === "escalate"
                  ? "Escalated"
                  : decision.decision;
          pushEvent(events, {
            id: `decision-${result.id}-${issue.id}-${decision.createdAt || label}`,
            kind: "decision",
            at: decision.createdAt,
            title: `${label} · ${(issue.tags || [])[0] || "Returned change"}`,
            detail: [round.name, decision.reason].filter(Boolean).join(" · "),
            actor: decision.author || "",
            roundId: round.id,
            returnId: result.id,
          });
        }
      }
    }
  }
}

function collectComments(doc, events) {
  for (const thread of doc.comments || []) {
    pushEvent(events, {
      id: `comment-${thread.id}`,
      kind: "comment",
      at: thread.createdAt,
      title: thread.audience === "internal" ? "Internal comment" : thread.audience ? `${thread.audience} comment` : "Comment",
      detail: thread.text || "",
      actor: thread.author || "",
    });
    for (const reply of thread.replies || []) {
      pushEvent(events, {
        id: `reply-${reply.id || `${thread.id}-${reply.createdAt}`}`,
        kind: "reply",
        at: reply.createdAt,
        title: "Comment reply",
        detail: reply.text || "",
        actor: reply.author || "",
      });
    }
  }
}

function collectApprovals(doc, events) {
  for (const step of doc.approvals || []) {
    if (step.requestedAt) {
      pushEvent(events, {
        id: `approval-requested-${step.id}`,
        kind: "approval",
        at: step.requestedAt,
        title: `Approval requested · ${step.approverLabel || step.assignee || "Approver"}`,
        detail: [step.logicCondition, step.status === "superseded" ? "Later superseded" : null]
          .filter(Boolean)
          .join(" · "),
        actor: step.assignee || "",
        version: step.revision ?? null,
      });
    }
    if (step.decidedAt && step.decidedBy) {
      const outcome =
        step.status === "approved"
          ? "Approved"
          : step.status === "revision_requested"
            ? "Revision requested"
            : step.previousStatus === "approved"
              ? "Approved"
              : step.previousStatus === "revision_requested"
                ? "Revision requested"
                : "Decided";
      pushEvent(events, {
        id: `approval-decided-${step.id}`,
        kind: "approval",
        at: step.decidedAt,
        title: `${outcome} · ${step.approverLabel || step.assignee || "Approver"}`,
        detail: [step.decisionChannel, step.decisionNote].filter(Boolean).join(" · "),
        actor: step.decidedBy,
        version: step.revision ?? null,
      });
    }
  }
}

function collectLifecycle(doc, events) {
  const lifecycle = normalizeLifecycle(doc);
  for (const [index, entry] of (lifecycle.history || []).entries()) {
    const from = STATE_LABELS[entry.from] || entry.from;
    const to = STATE_LABELS[entry.to] || entry.to;
    pushEvent(events, {
      id: `lifecycle-${index}-${entry.at || index}`,
      kind: "lifecycle",
      at: entry.at,
      title: `Lifecycle · ${from} → ${to}`,
      detail: [entry.reversibleAction, entry.reason].filter(Boolean).join(" · "),
      actor: entry.actor || "",
    });
  }
  return lifecycle;
}

function cycleTimeFromHistory(doc, lifecycle, nowIso) {
  const history = Array.isArray(lifecycle.history) ? lifecycle.history : [];
  const startAt = doc.createdAt || doc.versions?.[0]?.createdAt || lifecycle.enteredStateAt;
  const startMs = parseTime(startAt);
  const nowMs = parseTime(nowIso) ?? Date.now();
  const stages = [];

  if (!history.length) {
    const entered = lifecycle.enteredStateAt || startAt;
    const enteredMs = parseTime(entered);
    if (enteredMs == null) return { stages: [], recorded: false };
    const open = !["active", "cancelled", "terminated", "expired"].includes(lifecycle.state);
    stages.push({
      state: lifecycle.state,
      label: STATE_LABELS[lifecycle.state] || lifecycle.state,
      enteredAt: entered,
      leftAt: open ? null : lifecycle.enteredStateAt,
      durationMs: Math.max(0, (open ? nowMs : enteredMs) - enteredMs),
      open,
    });
    return { stages, recorded: true };
  }

  let cursorState = history[0].from || "draft";
  let cursorAt = startAt;
  let cursorMs = startMs;
  for (const entry of history) {
    const atMs = parseTime(entry.at);
    if (cursorMs != null && atMs != null && atMs >= cursorMs) {
      stages.push({
        state: cursorState,
        label: STATE_LABELS[cursorState] || cursorState,
        enteredAt: cursorAt,
        leftAt: entry.at,
        durationMs: atMs - cursorMs,
        open: false,
      });
    }
    cursorState = entry.to;
    cursorAt = entry.at;
    cursorMs = atMs;
  }

  const closed = ["active", "cancelled", "terminated", "expired"].includes(lifecycle.state);
  if (cursorMs != null) {
    stages.push({
      state: lifecycle.state,
      label: STATE_LABELS[lifecycle.state] || lifecycle.state,
      enteredAt: lifecycle.enteredStateAt || cursorAt,
      leftAt: closed ? lifecycle.enteredStateAt || cursorAt : null,
      durationMs: Math.max(0, (closed ? parseTime(lifecycle.enteredStateAt) ?? cursorMs : nowMs) - cursorMs),
      open: !closed,
    });
  }

  return { stages, recorded: stages.length > 0 };
}

function groupDays(events) {
  const days = [];
  const byDay = new Map();
  for (const event of events) {
    const day = isoDay(event.at) || "undated";
    if (!byDay.has(day)) {
      const bucket = { day, events: [], versions: [] };
      byDay.set(day, bucket);
      days.push(bucket);
    }
    const bucket = byDay.get(day);
    bucket.events.push(event);
    if (event.kind === "version" && event.version != null && !bucket.versions.includes(event.version)) {
      bucket.versions.push(event.version);
    }
  }
  return days;
}

export function negotiationTimeline(doc = {}, { now = new Date().toISOString() } = {}) {
  const events = [];
  collectVersions(doc, events);
  collectRounds(doc, events);
  collectComments(doc, events);
  collectApprovals(doc, events);
  const lifecycle = collectLifecycle(doc, events);

  events.sort((a, b) => {
    const aMs = parseTime(a.at);
    const bMs = parseTime(b.at);
    if (aMs == null && bMs == null) return (KIND_ORDER[a.kind] || 9) - (KIND_ORDER[b.kind] || 9);
    if (aMs == null) return 1;
    if (bMs == null) return -1;
    return aMs - bMs || (KIND_ORDER[a.kind] || 9) - (KIND_ORDER[b.kind] || 9) || a.title.localeCompare(b.title);
  });

  const versions = (doc.versions || [])
    .filter((version) => version?.revision != null)
    .map((version) => ({
      revision: version.revision,
      label: version.label || "Saved version",
      author: version.author || "",
      at: parseTime(version.createdAt) == null ? null : version.createdAt,
    }));

  const turns = (doc.rounds || []).map((round, index) => ({
    index: index + 1,
    id: round.id,
    name: round.name || `Round ${index + 1}`,
    sentAt: parseTime(round.createdAt) == null ? null : round.createdAt,
    version: round.revision ?? null,
    returns: (round.returns || []).map((result) => ({
      id: result.id,
      name: result.name || "Reply",
      at: parseTime(result.createdAt) == null ? null : result.createdAt,
      issueCount: Array.isArray(result.issues) ? result.issues.length : 0,
    })),
  }));

  return {
    events,
    days: groupDays(events),
    versions,
    turns,
    cycleTime: cycleTimeFromHistory(doc, lifecycle, now),
    counts: {
      events: events.length,
      versions: versions.length,
      turns: turns.length,
      returns: turns.reduce((sum, turn) => sum + turn.returns.length, 0),
      comments: events.filter((event) => event.kind === "comment" || event.kind === "reply").length,
      approvals: events.filter((event) => event.kind === "approval").length,
      lifecycle: events.filter((event) => event.kind === "lifecycle").length,
    },
    note: "Times and cycle lengths come only from records already stored on this matter.",
  };
}
