import test from "node:test";
import assert from "node:assert/strict";
import { formatRecordedDuration, negotiationTimeline } from "../src/domain/timeline.js";
import { defaultLifecycle, transitionLifecycle } from "../src/domain/lifecycle.js";

function matter(extra = {}) {
  return {
    id: "tl-1",
    title: "Recorded matter",
    createdAt: "2026-03-01T12:00:00.000Z",
    versions: [
      { revision: 1, author: "Alex", label: "Opened document", createdAt: "2026-03-01T12:00:00.000Z" },
      { revision: 2, author: "Alex", label: "Marked sent · Round 1", createdAt: "2026-03-02T12:00:00.000Z" },
    ],
    comments: [
      {
        id: "c1",
        author: "Maya Chen",
        audience: "internal",
        text: "Need a longer liability cap.",
        createdAt: "2026-03-02T15:00:00.000Z",
        replies: [
          {
            id: "r1",
            author: "Alex",
            text: "Escalating to Finance.",
            createdAt: "2026-03-02T16:00:00.000Z",
          },
        ],
      },
    ],
    rounds: [
      {
        id: "round-1",
        name: "Round 1",
        mode: "redline",
        author: "Alex",
        createdAt: "2026-03-02T12:00:00.000Z",
        revision: 2,
        returns: [
          {
            id: "ret-1",
            name: "Vendor revisions.docx",
            author: "Alex",
            createdAt: "2026-03-04T12:00:00.000Z",
            issues: [
              {
                id: "i1",
                tags: ["Deadline"],
                decisions: [
                  {
                    decision: "counter",
                    author: "Alex",
                    reason: "Keep 30 days.",
                    createdAt: "2026-03-04T14:00:00.000Z",
                  },
                ],
              },
            ],
          },
        ],
      },
    ],
    approvals: [
      {
        id: "apr-1",
        approverLabel: "Legal Manager",
        assignee: "Alex Morgan",
        requestedAt: "2026-03-05T12:00:00.000Z",
        decidedAt: "2026-03-05T18:00:00.000Z",
        decidedBy: "Alex Morgan",
        decisionChannel: "web",
        status: "approved",
        revision: 2,
        logicCondition: "Playbook fallback",
      },
    ],
    lifecycle: defaultLifecycle("2026-03-01T12:00:00.000Z"),
    ...extra,
  };
}

test("timeline uses only stored versions, turns, comments, approvals, and lifecycle events", () => {
  let doc = matter();
  doc.lifecycle = transitionLifecycle(doc, {
    to: "internal_review",
    actor: "Alex",
    now: "2026-03-01T13:00:00.000Z",
  });
  doc.lifecycle = transitionLifecycle(doc, {
    to: "counterparty_review",
    actor: "Alex",
    now: "2026-03-02T12:00:00.000Z",
  });

  const timeline = negotiationTimeline(doc, { now: "2026-03-06T12:00:00.000Z" });
  const titles = timeline.events.map((event) => event.title);

  assert.ok(titles.includes("Saved v1"));
  assert.ok(titles.includes("Saved v2"));
  assert.ok(titles.includes("Sent · Round 1"));
  assert.ok(titles.includes("Returned · Vendor revisions.docx"));
  assert.ok(titles.includes("Countered · Deadline"));
  assert.ok(titles.includes("Internal comment"));
  assert.ok(titles.includes("Comment reply"));
  assert.ok(titles.includes("Approval requested · Legal Manager"));
  assert.ok(titles.includes("Approved · Legal Manager"));
  assert.ok(titles.some((title) => title.includes("Internal Review")));
  assert.equal(timeline.counts.turns, 1);
  assert.equal(timeline.counts.returns, 1);
  assert.match(timeline.events.find((event) => event.kind === "return").detail, /2 d after the recorded send/);
  assert.equal(timeline.note.includes("already stored"), true);
});

test("timeline does not invent last-seen telemetry, predicted response times, or dispute history", () => {
  const timeline = negotiationTimeline(matter(), { now: "2026-03-06T12:00:00.000Z" });
  const blob = JSON.stringify(timeline).toLowerCase();
  assert.equal(blob.includes("last seen"), false);
  assert.equal(blob.includes("typical response"), false);
  assert.equal(blob.includes("dispute"), false);
  assert.equal(blob.includes("market"), false);
  assert.equal(
    timeline.events.some((event) => /last seen|opened the shared draft|counterparty viewed/i.test(event.title + event.detail)),
    false,
  );
});

test("elapsed send-to-return appears only when both timestamps are stored", () => {
  const doc = matter();
  doc.rounds[0].returns[0].createdAt = null;
  const timeline = negotiationTimeline(doc);
  const returned = timeline.events.find((event) => event.kind === "return");
  assert.equal(returned.at, null);
  assert.equal(/after the recorded send/.test(returned.detail), false);
});

test("cycle time is computed from recorded lifecycle timestamps", () => {
  let doc = matter();
  doc.lifecycle = transitionLifecycle(doc, {
    to: "internal_review",
    actor: "Alex",
    now: "2026-03-02T12:00:00.000Z",
  });
  const timeline = negotiationTimeline(doc, { now: "2026-03-04T12:00:00.000Z" });
  assert.equal(timeline.cycleTime.recorded, true);
  const draft = timeline.cycleTime.stages.find((stage) => stage.state === "draft");
  const review = timeline.cycleTime.stages.find((stage) => stage.state === "internal_review");
  assert.equal(draft.durationMs, 86_400_000);
  assert.equal(review.open, true);
  assert.equal(review.durationMs, 2 * 86_400_000);
  assert.equal(formatRecordedDuration(draft.durationMs), "1 d");
});

test("empty matters stay empty and undated records are not given invented times", () => {
  const empty = negotiationTimeline({ versions: [], rounds: [], comments: [], approvals: [] });
  assert.equal(empty.events.filter((event) => event.kind !== "lifecycle").length, 0);

  const undated = negotiationTimeline({
    versions: [{ revision: 1, label: "Opened document" }],
    comments: [{ id: "c1", text: "Hold this clause.", author: "Alex" }],
  });
  assert.ok(undated.events.every((event) => event.kind === "lifecycle" || event.at == null));
  assert.ok(undated.days.some((day) => day.day === "undated"));
});
