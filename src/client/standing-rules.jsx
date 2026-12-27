import { useMemo, useState } from "react";
import { Plus, Save, Trash2 } from "lucide-react";
import {
  describeStandingRule,
  parseStandingRuleEnglish,
  STANDING_NOTIFY_ROLES,
  STANDING_RULE_CATEGORIES,
} from "../domain/obligations.js";

const CATEGORY_LABELS = {
  renewal: "Renewal opt-out",
  payment: "Payment",
  security_notice: "Security notice",
  compliance: "Compliance",
  termination_exit: "Termination exit",
  sla_credit: "SLA credit",
  insurance: "Insurance certificate",
  business_review: "Business review",
  survival: "Surviving duty",
};

const emptyDraft = () => ({
  id: "",
  name: "",
  description: "Alert legal owner and vendor owner 60 days before auto-renewal opt-out deadline",
  category: "renewal",
  leadDays: 60,
  minValueUsd: 0,
  notifyRoles: ["legal_owner", "vendor_owner"],
  assignedOwner: "Legal Operations",
  enabled: true,
});

function draftFromRule(rule) {
  return {
    id: rule.id || "",
    name: rule.name || "",
    description: rule.description || describeStandingRule(rule),
    category: rule.category || "renewal",
    leadDays: rule.leadDays ?? 30,
    minValueUsd: rule.minValueUsd ?? 0,
    notifyRoles: rule.notifyRoles?.length ? [...rule.notifyRoles] : ["legal_owner"],
    assignedOwner: rule.assignedOwner || "",
    enabled: rule.enabled !== false,
  };
}

export default function StandingRulesPanel({ rules = [], notifyRoles = STANDING_NOTIFY_ROLES, canEdit, busy, onSave, onDelete }) {
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState(null);
  const [parseError, setParseError] = useState("");
  const preview = useMemo(() => {
    if (!draft) return "";
    try {
      return describeStandingRule(draft);
    } catch {
      return draft.description;
    }
  }, [draft]);

  function startCreate() {
    setParseError("");
    setEditingId("new");
    setDraft(emptyDraft());
  }

  function startEdit(rule) {
    setParseError("");
    setEditingId(rule.id);
    setDraft(draftFromRule(rule));
  }

  function patch(fields) {
    setDraft((current) => ({ ...current, ...fields }));
  }

  function applySentence() {
    try {
      const parsed = parseStandingRuleEnglish(draft.description, draft);
      setDraft(draftFromRule({ ...draft, ...parsed, id: draft.id, name: draft.name || parsed.name }));
      setParseError("");
    } catch (err) {
      setParseError(err.message);
    }
  }

  function toggleRole(id) {
    const next = draft.notifyRoles.includes(id)
      ? draft.notifyRoles.filter((role) => role !== id)
      : [...draft.notifyRoles, id];
    patch({ notifyRoles: next });
  }

  async function save(e) {
    e.preventDefault();
    if (!canEdit || busy || !draft) return;
    await onSave({
      ...draft,
      leadDays: Number(draft.leadDays),
      minValueUsd: Number(draft.minValueUsd) || 0,
      description: draft.description.trim() || preview,
    });
    setEditingId(null);
    setDraft(null);
  }

  return (
    <div className="clmCard">
      <div className="clmCardHead">
        <strong>Standing Alert Rules</strong>
        <span className="clmPill neutral">{rules.length} saved</span>
        {canEdit && (
          <button type="button" className="outline" disabled={busy} onClick={startCreate}>
            <Plus size={14} /> New rule
          </button>
        )}
      </div>
      <p className="clmSub" style={{ margin: 0 }}>
        Owners write plain-English monitoring rules. Active rules evaluate recorded obligation dates with AI off.
        Horizon uses the saved renewal lead days.
      </p>
      {!rules.length ? (
        <p className="clmSub" role="status">No standing alert rules are saved. Add a rule to watch recorded deadlines.</p>
      ) : (
        <div style={{ display: "grid", gap: 8 }}>
          {rules.map((rule) => (
            <div className="clmFeedRow" key={rule.id} data-standing-rule={rule.id}>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                  <strong>{rule.name}</strong>
                  <span className={`clmPill ${rule.enabled ? "ok" : "neutral"}`}>{rule.enabled ? "Active" : "Paused"}</span>
                  <span className="clmPill info">{CATEGORY_LABELS[rule.category] || rule.category}</span>
                </div>
                <div className="clmSub" style={{ marginTop: 3 }}>{rule.description}</div>
                <div className="clmSub">
                  {rule.leadDays} day lead · {rule.minValueUsd ? `min $${Number(rule.minValueUsd).toLocaleString("en-US")}` : "any recorded value"}
                  {" · "}notify {(rule.notifyRoles || []).map((id) => notifyRoles.find((role) => role.id === id)?.label || id).join(", ")}
                  {rule.assignedOwner ? ` · owner ${rule.assignedOwner}` : ""}
                </div>
              </div>
              {canEdit && (
                <>
                  <button type="button" className="outline" disabled={busy} onClick={() => startEdit(rule)}>
                    Edit
                  </button>
                  <button
                    type="button"
                    className="outline"
                    disabled={busy}
                    aria-label={`Remove ${rule.name}`}
                    onClick={() => onDelete(rule.id)}
                  >
                    <Trash2 size={13} /> Remove
                  </button>
                </>
              )}
            </div>
          ))}
        </div>
      )}

      {canEdit && draft && (
        <form className="standingRuleEditor" onSubmit={save}>
          <div className="clmCardHead">
            <strong>{editingId === "new" ? "New standing rule" : "Edit standing rule"}</strong>
            <label className="clmCheck">
              <input
                type="checkbox"
                checked={draft.enabled}
                onChange={(e) => patch({ enabled: e.target.checked })}
              />
              Active
            </label>
          </div>
          <label>
            Plain-English rule
            <textarea
              rows={3}
              value={draft.description}
              onChange={(e) => patch({ description: e.target.value })}
              placeholder="Alert legal owner and vendor owner 60 days before auto-renewal opt-out deadline"
            />
          </label>
          <div className="standingRuleActions">
            <button type="button" className="outline" disabled={busy} onClick={applySentence}>
              Apply sentence
            </button>
            {parseError && <span className="clmSub" role="alert">{parseError}</span>}
          </div>
          <p className="clmSub" style={{ margin: 0 }}>{preview}</p>
          <div className="govGrid">
            <label>
              Rule name
              <input value={draft.name} onChange={(e) => patch({ name: e.target.value })} required />
            </label>
            <label>
              Category
              <select value={draft.category} onChange={(e) => patch({ category: e.target.value })}>
                {STANDING_RULE_CATEGORIES.map((category) => (
                  <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>
                ))}
              </select>
            </label>
            <label>
              Lead days
              <input
                type="number"
                min="0"
                max="365"
                step="1"
                value={draft.leadDays}
                onChange={(e) => patch({ leadDays: e.target.value })}
              />
            </label>
            <label>
              Minimum value (USD)
              <input
                type="number"
                min="0"
                step="1"
                value={draft.minValueUsd}
                onChange={(e) => patch({ minValueUsd: e.target.value })}
              />
            </label>
            <label>
              Assigned owner
              <input value={draft.assignedOwner} onChange={(e) => patch({ assignedOwner: e.target.value })} />
            </label>
          </div>
          <fieldset className="standingRuleRoles">
            <legend>Notify roles</legend>
            {notifyRoles.map((role) => (
              <label key={role.id} className="clmCheck">
                <input
                  type="checkbox"
                  checked={draft.notifyRoles.includes(role.id)}
                  onChange={() => toggleRole(role.id)}
                />
                {role.label}
              </label>
            ))}
          </fieldset>
          <div className="standingRuleActions">
            <button type="submit" className="primary" disabled={busy}>
              <Save size={14} /> Save rule
            </button>
            <button
              type="button"
              className="outline"
              disabled={busy}
              onClick={() => {
                setEditingId(null);
                setDraft(null);
                setParseError("");
              }}
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
