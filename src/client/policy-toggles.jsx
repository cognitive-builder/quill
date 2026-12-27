import { useEffect, useState } from "react";
import { response, useDesk } from "./ui.jsx";
import { DEFAULT_WORKSPACE_POLICY, policyStatements } from "../domain/workspace-policy.js";
import "./policy-toggles.css";

const money = (value) => `$${Number(value || 0).toLocaleString("en-US")}`;
const parseMoney = (value) => {
  const digits = String(value || "").replace(/[^\d]/g, "");
  return digits ? Number(digits) : 0;
};

function MoneyField({ label, value, disabled, onChange }) {
  return (
    <label>
      {label}
      <input
        type="text"
        inputMode="numeric"
        autoComplete="off"
        value={money(value)}
        disabled={disabled}
        onChange={(event) => onChange(parseMoney(event.target.value))}
      />
    </label>
  );
}

function Toggle({ id, label, hint, checked, disabled, onChange }) {
  return (
    <label className="ptToggle">
      <span>
        <b>{label}</b>
        {hint && <small>{hint}</small>}
      </span>
      <input
        id={id}
        type="checkbox"
        role="switch"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  );
}

export default function PolicyToggles() {
  const { role } = useDesk();
  const canEdit = role === "owner";
  const [policy, setPolicy] = useState(DEFAULT_WORKSPACE_POLICY);
  const [saved, setSaved] = useState(DEFAULT_WORKSPACE_POLICY);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    response("/api/workspace-policy", { signal: controller.signal })
      .then((data) => {
        if (controller.signal.aborted) return;
        setPolicy(data.policy);
        setSaved(data.policy);
        setReady(true);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || "Could not load workspace policy.");
      });
    return () => controller.abort();
  }, []);

  function patch(next) {
    setPolicy((current) => ({ ...current, ...next }));
    setMessage("");
  }

  async function save(event) {
    event.preventDefault();
    if (!canEdit || busy) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const data = await response("/api/workspace-policy", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ policy }),
      });
      setPolicy(data.policy);
      setSaved(data.policy);
      setMessage("Workspace policy saved. Review and escalation use these settings with AI off.");
    } catch (err) {
      setError(err.message || "Could not save workspace policy.");
    } finally {
      setBusy(false);
    }
  }

  const statements = policyStatements(policy);
  const dirty = JSON.stringify(policy) !== JSON.stringify(saved);

  return (
    <section className="wsCard ptCard" aria-labelledby="policy-toggles-heading">
      <div className="wsCardHead">
        <h2 id="policy-toggles-heading">Workspace policy</h2>
      </div>
      <p className="ptLead">
        Readable automation boundaries for this workspace. Review, paper deflection, and approval routing
        follow the saved settings even when cited AI is off. Figures below are workspace rules, not market
        statistics.
      </p>
      {error && <div role="alert">{error}</div>}
      {message && <div role="status">{message}</div>}
      {!ready && !error ? (
        <p role="status">Loading workspace policy…</p>
      ) : (
        <form className="ptForm" onSubmit={save}>
          <label>
            Turnaround SLA target
            <input
              type="number"
              min="1"
              max="60"
              step="1"
              value={policy.turnaroundTargetBusinessDays}
              disabled={!canEdit || busy}
              onChange={(event) => patch({ turnaroundTargetBusinessDays: Number(event.target.value) })}
            />
            <small>Business days for first-pass review and approval due dates.</small>
          </label>
          <div className="ptPair">
            <label>
              Early-escalation risk score
              <input
                type="number"
                min="0"
                max="100"
                step="1"
                value={policy.earlyEscalationRiskScore}
                disabled={!canEdit || busy}
                onChange={(event) => patch({ earlyEscalationRiskScore: Number(event.target.value) })}
              />
            </label>
            <MoneyField
              label="Early-escalation contract value"
              value={policy.earlyEscalationValueUsd}
              disabled={!canEdit || busy}
              onChange={(value) => patch({ earlyEscalationValueUsd: value })}
            />
          </div>
          <MoneyField
            label="Third-party-paper deflection"
            value={policy.paperDeflectionThresholdUsd}
            disabled={!canEdit || busy}
            onChange={(value) => patch({ paperDeflectionThresholdUsd: value })}
          />
          <small>Offer our paper instead under {money(policy.paperDeflectionThresholdUsd)}.</small>
          <Toggle
            id="auto-accept-law"
            label="Auto-accept vetted Fallback 1 governing-law jurisdictions"
            hint={`Currently ${(policy.vettedFallback1Jurisdictions || []).join(" or ")}.`}
            checked={Boolean(policy.autoAcceptFallback1GoverningLaw)}
            disabled={!canEdit || busy}
            onChange={(value) => patch({ autoAcceptFallback1GoverningLaw: value })}
          />
          <Toggle
            id="privacy-dpo"
            label="Route Privacy / DPO when a vendor processes regulated data"
            checked={Boolean(policy.requireDpaForRegulatedData)}
            disabled={!canEdit || busy}
            onChange={(value) => patch({ requireDpaForRegulatedData: value })}
          />
          <Toggle
            id="finance-sox"
            label="Route Finance / SOX when contract value meets the escalation value"
            hint={`Uses the early-escalation value of ${money(policy.earlyEscalationValueUsd)}.`}
            checked={Boolean(policy.requireSoxForHighValue)}
            disabled={!canEdit || busy}
            onChange={(value) => patch({ requireSoxForHighValue: value })}
          />
          <Toggle
            id="privilege-headers"
            label="Add attorney-client privilege headers to internal notes"
            hint="Headers stay on internal notes and are not copied into counterparty drafts."
            checked={Boolean(policy.privilegeHeadersOnInternalNotes)}
            disabled={!canEdit || busy}
            onChange={(value) => patch({ privilegeHeadersOnInternalNotes: value })}
          />
          <ul className="ptStatements" aria-label="Saved policy in plain English">
            {statements.map((item) => (
              <li key={item.id}>{item.label}</li>
            ))}
          </ul>
          {canEdit ? (
            <button className="primary" disabled={busy || !dirty}>
              Save workspace policy
            </button>
          ) : (
            <p className="ptLead">Only owners can change workspace policy.</p>
          )}
        </form>
      )}
    </section>
  );
}
