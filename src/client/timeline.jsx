import { useEffect, useMemo, useRef, useState } from "react";
import { Clock3 } from "lucide-react";
import { formatRecordedDuration, negotiationTimeline } from "../domain/timeline.js";
import { Modal, shortTime, useDesk } from "./ui.jsx";
import "./timeline.css";

const KIND_LABEL = {
  version: "Version",
  lifecycle: "Lifecycle",
  round: "Turn",
  return: "Return",
  decision: "Decision",
  comment: "Comment",
  reply: "Reply",
  approval: "Approval",
};

function dayLabel(day) {
  if (day === "undated") return "Undated records";
  const date = new Date(`${day}T12:00:00.000Z`);
  if (Number.isNaN(date.getTime())) return day;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function eventTime(at) {
  return at ? shortTime(at) : "Time not recorded";
}

export function NegotiationTimeline({ doc, compact = false, hideTitle = false }) {
  const timeline = useMemo(() => negotiationTimeline(doc), [doc, doc?.revision, doc?.updatedAt, doc?.lifecycle?.enteredStateAt]);
  const [cycleOpen, setCycleOpen] = useState(!compact);
  const rail = useRef(null);
  const recorded = timeline.counts.events > 0;
  useEffect(() => {
    const node = rail.current;
    if (!node) return;
    const frame = requestAnimationFrame(() => {
      node.scrollLeft = node.scrollWidth;
    });
    return () => cancelAnimationFrame(frame);
  }, [timeline.days.length, doc?.id]);

  return (
    <section className={`negTimeline ${compact ? "compact" : ""}`} aria-label="Negotiation timeline">
      <div className="negTimelineHead">
        <div>
          {!hideTitle && <h3>Negotiation timeline</h3>}
          <p>{timeline.note}</p>
        </div>
        <small>
          {timeline.counts.versions} version{timeline.counts.versions === 1 ? "" : "s"} · {timeline.counts.turns} turn
          {timeline.counts.turns === 1 ? "" : "s"} · {timeline.counts.lifecycle} lifecycle event
          {timeline.counts.lifecycle === 1 ? "" : "s"}
        </small>
      </div>
      {!recorded ? (
        <p className="negTimelineEmpty">
          No recorded negotiation history yet. Saved versions, sent rounds, comments, approvals, and lifecycle moves
          appear here.
        </p>
      ) : (
        <>
          <div className="negTimelineRail" role="list" aria-label="Versions and activities by day" ref={rail}>
            {timeline.days.map((day) => (
              <article className="negTimelineDay" role="listitem" key={day.day}>
                <b>{dayLabel(day.day)}</b>
                <div className="negTimelineVersions">
                  {day.versions.length
                    ? day.versions.map((revision) => (
                        <span className="negTimelineVersion" key={revision}>
                          v{revision}
                        </span>
                      ))
                    : <span className="negTimelineMuted">No saved version</span>}
                </div>
                <ol>
                  {day.events.map((event) => (
                      <li key={event.id} data-kind={event.kind}>
                        <span className="negTimelineKind">{KIND_LABEL[event.kind] || event.kind}</span>
                        <strong>{event.title}</strong>
                        <small>
                          {eventTime(event.at)}
                          {event.actor ? ` · ${event.actor}` : ""}
                        </small>
                        {event.detail && <p>{event.detail}</p>}
                      </li>
                    ))}
                </ol>
              </article>
            ))}
          </div>
          <div className="negTimelineCycle">
            <button
              type="button"
              className="outline"
              aria-expanded={cycleOpen}
              onClick={() => setCycleOpen((open) => !open)}
            >
              <Clock3 size={16} />
              View cycle time tracker
            </button>
            {cycleOpen && (
              <div className="negTimelineStages" aria-label="Recorded cycle time by stage">
                {timeline.cycleTime.recorded ? (
                  timeline.cycleTime.stages.map((stage, index) => (
                    <div className="negTimelineStage" key={`${stage.state}-${index}`}>
                      <b>{stage.label}</b>
                      <span>{formatRecordedDuration(stage.durationMs) || "Duration not recorded"}</span>
                      <small>
                        {stage.enteredAt ? `Entered ${shortTime(stage.enteredAt)}` : "Start time not recorded"}
                        {stage.open ? " · still in this stage" : stage.leftAt ? ` · left ${shortTime(stage.leftAt)}` : ""}
                      </small>
                    </div>
                  ))
                ) : (
                  <p>No lifecycle timestamps are stored for this matter.</p>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}

export default function TimelineDialog() {
  const { doc } = useDesk();
  return (
    <Modal title="Negotiation timeline" wide>
      <NegotiationTimeline doc={doc} hideTitle />
    </Modal>
  );
}
