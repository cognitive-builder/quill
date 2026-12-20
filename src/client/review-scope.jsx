import {
  REVIEW_SCOPE_LABELS,
  REVIEW_SCOPE_MODES,
  reviewScopeMode,
  scopeSettings,
  trackedClauseIds,
} from "../domain/rounds.js";

export function ReviewScope({
  doc,
  settings,
  update,
  disabled = false,
  compact = false,
  apply = false,
  onApply,
}) {
  const mode = reviewScopeMode(settings);
  const trackedCount = trackedClauseIds(doc).length;
  const rounds = doc.rounds || [];
  const choose = (nextMode) => {
    if (disabled) return;
    if (nextMode === "tracked_changes" && !trackedCount) return;
    if (nextMode === "since_version" && !rounds.length) return;
    if (nextMode === mode && nextMode !== "since_version") return;
    const patch = scopeSettings(nextMode, doc, settings);
    update?.(patch);
    if (apply) onApply?.(patch);
  };
  return (
    <div className={`reviewScope${compact ? " compact" : ""}`}>
      {compact ? (
        <select
          className="reviewScopeSelect"
          aria-label="Review scope"
          disabled={disabled}
          value={mode}
          onChange={(event) => choose(event.target.value)}
        >
          {REVIEW_SCOPE_MODES.map((id) => (
            <option
              key={id}
              value={id}
              disabled={
                (id === "tracked_changes" && !trackedCount) || (id === "since_version" && !rounds.length)
              }
            >
              {REVIEW_SCOPE_LABELS[id]}
            </option>
          ))}
        </select>
      ) : (
        <div className="reviewScopeModes" role="group" aria-label="Review scope">
          {REVIEW_SCOPE_MODES.map((id) => {
            const unavailable =
              (id === "tracked_changes" && !trackedCount) || (id === "since_version" && !rounds.length);
            return (
              <button
                key={id}
                type="button"
                aria-pressed={mode === id}
                disabled={disabled || unavailable}
                title={
                  id === "tracked_changes" && !trackedCount
                    ? "No tracked changes in this draft"
                    : id === "since_version" && !rounds.length
                      ? "Save a sent round first"
                      : REVIEW_SCOPE_LABELS[id]
                }
                onClick={() => choose(id)}
              >
                {REVIEW_SCOPE_LABELS[id]}
              </button>
            );
          })}
        </div>
      )}
      {mode === "since_version" && rounds.length > 0 && (
        <label className="reviewScopeBaseline">
          Prior saved round
          <select
            aria-label="Prior saved round"
            disabled={disabled}
            value={settings.baselineRoundId || rounds.at(-1).id}
            onChange={(event) => {
              const patch = scopeSettings("since_version", doc, {
                ...settings,
                baselineRoundId: event.target.value,
              });
              update?.(patch);
              if (apply) onApply?.(patch);
            }}
          >
            {rounds.map((round) => (
              <option key={round.id} value={round.id}>
                {round.name} (v{round.revision})
              </option>
            ))}
          </select>
        </label>
      )}
      {!compact && (
        <small>
          {mode === "tracked_changes"
            ? `Playbook review stays on ${trackedCount} tracked ${trackedCount === 1 ? "clause" : "clauses"}.`
            : mode === "since_version"
              ? "Playbook review stays on clauses that changed since the selected saved round."
              : "Playbook review reads the entire document."}{" "}
          Deterministic checks still run with AI off.
        </small>
      )}
    </div>
  );
}
