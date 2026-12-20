import { buildScopeDisclosure } from "../domain/hygiene.js";

const FIRST_PASS_STAGES = [
  { id: "intake", step: 1, total: 6, label: "Paper intake" },
  { id: "matcher", step: 2, total: 6, label: "Clause matcher" },
  { id: "scorer", step: 3, total: 6, label: "Deviation scorer" },
  { id: "drafter", step: 4, total: 6, label: "Redline drafter" },
  { id: "consistency", step: 5, total: 6, label: "Consistency checker" },
  { id: "router", step: 6, total: 6, label: "Approval router" },
];

function formatMs(ms) {
  if (!Number.isFinite(ms) || ms < 0) return "";
  if (ms < 1000) return `${Math.round(ms)} ms`;
  return `${(ms / 1000).toFixed(1)} s`;
}

export function FirstPassTrace({ trace, compact = false }) {
  if (!trace?.stages?.length && !trace?.running) return null;
  const byId = new Map((trace.stages || []).map((stage) => [stage.id, stage]));
  const current = FIRST_PASS_STAGES.find((stage) => byId.get(stage.id)?.status === "running")
    || FIRST_PASS_STAGES.find((stage) => !byId.get(stage.id) || byId.get(stage.id).status !== "done");
  const complete = trace.status === "complete" || FIRST_PASS_STAGES.every((stage) => byId.get(stage.id)?.status === "done");
  return (
    <section
      className={"firstPassTrace" + (compact ? " compact" : "")}
      data-status={complete ? "complete" : "running"}
      aria-live="polite"
      aria-label="First-pass review progress"
    >
      <div className="line">
        <h4>First-pass trace</h4>
        <small>
          {complete
            ? "Six stages complete"
            : current
              ? `${current.label} · stage ${current.step} of 6`
              : "Starting review"}
        </small>
      </div>
      <ol>
        {FIRST_PASS_STAGES.map((stage) => {
          const seen = byId.get(stage.id);
          const state = seen?.status === "done" ? "done" : seen?.status === "running" ? "running" : "pending";
          return (
            <li key={stage.id} className={state} data-stage={stage.id}>
              <span className="firstPassStep">{stage.step}</span>
              <div>
                <strong>{stage.label}</strong>
                {!compact && seen?.detail && <small>{seen.detail}</small>}
              </div>
              <time>{state === "done" ? formatMs(seen.elapsedMs) : state === "running" ? "Running" : ""}</time>
            </li>
          );
        })}
      </ol>
      {!compact && (
        <p className="firstPassHint">The original document stays readable while these stages run.</p>
      )}
    </section>
  );
}

export function ScopeDisclosure({ doc, disclosure, reveal }) {
  const scope = disclosure || doc.scopeDisclosure || buildScopeDisclosure(doc);
  const clauses = scope.clausesRead || [];
  const exhibits = scope.exhibitsRead || [];
  const missing = scope.missingSchedules || [];
  const spans = scope.evidenceSpans || [];
  return (
    <section className="scopeDisclosure">
      <h4>Scope disclosure</h4>
      <p>
        Inspected {scope.clausesInspected} of {scope.clausesTotal} paragraphs · Mode:{" "}
        {String(scope.reviewScopeMode || "entire").replace("_", " ")}
        {scope.nativeOnlyClauses > 0 ? ` · ${scope.nativeOnlyClauses} Word-only` : ""}
        {scope.aiEnabled ? " · Cited AI on" : " · Deterministic review"}
      </p>
      <div className="scopeBlock">
        <b>Clauses read</b>
        {clauses.length ? (
          <ul>
            {clauses.map((clause) => (
              <li key={clause.id}>
                ¶ {clause.paragraph} · {clause.label}
              </li>
            ))}
          </ul>
        ) : (
          <p>No clauses were in scope for this review.</p>
        )}
      </div>
      <div className="scopeBlock">
        <b>Exhibits read</b>
        <p>{exhibits.length ? exhibits.join("; ") : "No exhibits or schedules were present in the packet."}</p>
      </div>
      <div className="scopeBlock">
        <b>Missing referenced schedules</b>
        {missing.length ? (
          <p className="scopeMissing">{missing.join(", ")}</p>
        ) : (
          <p>None. Every referenced exhibit or schedule was present or attached.</p>
        )}
      </div>
      <div className="scopeBlock">
        <b>Evidence spans</b>
        {spans.length ? (
          <ul>
            {spans.map((span) => (
              <li key={`${span.clauseId}-${span.start}-${span.end}-${span.quote}`}>
                {reveal ? (
                  <button
                    type="button"
                    className="issueSource"
                    onClick={() =>
                      reveal({
                        clauseId: span.clauseId,
                        start: span.start,
                        end: span.end,
                        quote: span.quote,
                      })
                    }
                  >
                    ¶ {span.paragraph} · chars {span.start}–{span.end}
                  </button>
                ) : (
                  <span>
                    ¶ {span.paragraph} · chars {span.start}–{span.end}
                  </span>
                )}
                <q>{span.quote}</q>
              </li>
            ))}
          </ul>
        ) : (
          <p>No evidence spans yet. Run a review to record exact quotes.</p>
        )}
      </div>
    </section>
  );
}
