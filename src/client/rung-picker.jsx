import { LADDER_RUNGS, positionForRung, rungLabel, selectedRung } from "../domain/playbook.js";

export function wordingForRung(change, rung) {
  if (rung === "standard") return change.preferredAfter || change.after;
  if (rung === "fallback_1") return change.fallback || change.after;
  return change.after;
}

export function playbookRule(doc, ruleId) {
  return (doc?.settings?.playbook?.rules || []).find((rule) => rule.id === ruleId) || null;
}

export function PlaybookRungPicker({ doc, change, disabled = false, onSelect }) {
  if (!change?.ruleId) return null;
  const rule = playbookRule(doc, change.ruleId);
  const current = selectedRung(change) || "standard";
  return (
    <div className="rungPicker" role="group" aria-label="Playbook rung">
      <b>Playbook rung</b>
      <p className="clmSub">Selecting a rung recalculates the required approval chain from recorded workspace facts.</p>
      <div className="rungPickerButtons">
        {LADDER_RUNGS.map((rung) => {
          const label = rungLabel(rung, rule?.ladder);
          const active = current === rung;
          return (
            <button
              key={rung}
              type="button"
              className={(active ? "primary" : "outline") + (rung === "walk_away" ? " walkAwayRung" : "")}
              aria-pressed={active}
              disabled={disabled || active}
              onClick={() => onSelect(rung, wordingForRung(change, rung), positionForRung(rung))}
            >
              {label}
            </button>
          );
        })}
      </div>
    </div>
  );
}
