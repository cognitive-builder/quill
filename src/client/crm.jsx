import { useEffect, useRef, useState } from "react";
import { response } from "./ui.jsx";
import { CRM_PROVIDER_LABELS, CRM_PROVIDERS } from "../domain/crm-labels.js";
import "./crm.css";
import "./workflow-pages.css";

const DISCONNECTED_COPY =
  "While the CRM is disconnected, risk math uses recorded Quill fields. Connect Salesforce, HubSpot, or Jira to pull recorded deal value, account tier, and close date before first pass.";
const CONNECTED_COPY =
  "First pass pulls recorded deal value, account tier, and close date into this matter. Write-back of review status and the executed package waits for confirmation.";

function money(value) {
  return value == null ? "Not recorded" : `$${Number(value).toLocaleString("en-US")}`;
}

function CrmDialog({ title, titleId, copy, confirmLabel, keepLabel, busy, onClose, onConfirm }) {
  const ref = useRef(null);
  const opener = useRef(null);
  useEffect(() => {
    opener.current = document.activeElement;
    const dlg = ref.current;
    dlg.showModal();
    dlg.querySelector("button.primary")?.focus();
    return () => {
      dlg.close();
      if (opener.current && typeof opener.current.focus === "function") opener.current.focus();
    };
  }, []);
  return (
    <dialog
      ref={ref}
      className="activateDialog"
      aria-labelledby={titleId}
      onCancel={onClose}
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
    >
      <div className="dialogBody">
        <div className="line modalTitle">
          <h2 id={titleId}>{title}</h2>
        </div>
        <p>{copy}</p>
        <div className="wpActions">
          <button type="button" className="primary" disabled={busy} onClick={onConfirm}>
            {confirmLabel}
          </button>
          <button type="button" className="outline" disabled={busy} onClick={onClose}>
            {keepLabel}
          </button>
        </div>
      </div>
    </dialog>
  );
}

export function CrmConnectionCard({ role }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState("local");
  const canManage = role === "owner";

  async function load() {
    try {
      const next = await response("/api/crm");
      setData(next);
      setError("");
      if (next.provider) setProvider(next.provider);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function post(body) {
    if (!canManage || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await response("/api/crm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setData(next);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const selected = data?.providers?.find((row) => row.id === provider);

  return (
    <section className="clmCard crmCard" aria-labelledby="crm-connection-heading">
      <div className="clmCardHead">
        <div>
          <h3 id="crm-connection-heading">CRM and ticketing sync</h3>
          <p className="clmSub">{data?.connected ? CONNECTED_COPY : DISCONNECTED_COPY}</p>
        </div>
        {data && (
          <span className={`clmPill ${data.connected ? "ok" : "neutral"}`}>
            {data.connected ? `${data.providerLabel} connected` : "Disconnected"}
          </span>
        )}
      </div>
      {error && <p className="wpError" role="alert">{error}</p>}
      {!data && !error && <p className="clmSub" role="status">Loading CRM connection…</p>}
      {data && (
        <form
          className="crmForm"
          onSubmit={(event) => {
            event.preventDefault();
            post({ type: "connect", provider });
          }}
        >
          <label>
            CRM or ticketing provider
            <select value={provider} disabled={!canManage || busy} onChange={(event) => setProvider(event.target.value)}>
              {CRM_PROVIDERS.map((key) => (
                <option key={key} value={key}>{CRM_PROVIDER_LABELS[key]}</option>
              ))}
            </select>
          </label>
          <p className="clmSub">
            {selected?.credentialsPresent
              ? `${selected.label} credentials are configured. Confirmed write-back can send review status.`
              : "The local demo records CRM fields and write-back. Salesforce, HubSpot, and Jira send after credentials are configured."}
          </p>
          {canManage ? (
            <div className="wpActions">
              <button type="submit" className="primary" disabled={busy}>
                {data.connected ? "Update CRM connection" : "Connect CRM"}
              </button>
              {data.connected && (
                <button type="button" className="outline" disabled={busy} onClick={() => post({ type: "disconnect" })}>
                  Disconnect CRM
                </button>
              )}
            </div>
          ) : (
            <p className="clmSub">Workspace owners connect and disconnect the CRM.</p>
          )}
        </form>
      )}
    </section>
  );
}

export function CrmMatterCard({ id, canEdit, revision, onPulled }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  async function load() {
    try {
      const next = await response(`/api/crm?id=${encodeURIComponent(id)}`);
      setData(next);
      setError("");
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, [id, revision]);

  async function post(body) {
    if (!canEdit || busy) return false;
    setBusy(true);
    setError("");
    try {
      const next = await response(`/api/crm?id=${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setData(next);
      if (body.type === "pull" && typeof onPulled === "function") onPulled(next);
      return next;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const recorded = data?.recorded || {};
  const pull = data?.lastPull;

  return (
    <section className="clmCard crmCard" aria-labelledby="crm-matter-heading">
      <div className="clmCardHead">
        <div>
          <h3 id="crm-matter-heading">CRM deal fields</h3>
          <p className="clmSub">{data?.connected ? CONNECTED_COPY : DISCONNECTED_COPY}</p>
        </div>
        {data && (
          <span className={`clmPill ${data.connected ? "ok" : "neutral"}`}>
            {data.connected ? `${data.providerLabel} connected` : "Using recorded Quill fields"}
          </span>
        )}
      </div>
      {error && <p className="wpError" role="alert">{error}</p>}
      {!data && !error && <p className="clmSub" role="status">Loading CRM deal fields…</p>}
      {data && (
        <>
          <dl className="crmFacts">
            <div>
              <dt>Recorded deal value</dt>
              <dd>{money(recorded.dealValueUsd)}</dd>
            </div>
            <div>
              <dt>Account tier</dt>
              <dd>{recorded.accountTier || "Not recorded"}</dd>
            </div>
            <div>
              <dt>Close date</dt>
              <dd>{recorded.closeDate || "Not recorded"}</dd>
            </div>
          </dl>
          {pull && (
            <p className="clmSub">
              Last pull recorded {money(pull.dealValueUsd)}, {pull.accountTier || "no account tier"}, and close date {pull.closeDate || "not recorded"}.
            </p>
          )}
          {data.lastWriteback && (
            <p className="clmSub">
              Last write-back recorded review status {data.lastWriteback.reviewStatus}
              {data.lastWriteback.executedPackage ? " and the executed package" : ""}.
              {data.lastWriteback.sent ? " Sent to the connected provider." : " Recorded locally."}
            </p>
          )}
          {canEdit && data.connected && (
            <div className="wpActions">
              <button type="button" className="outline" disabled={busy} onClick={() => post({ type: "pull" })}>
                Pull recorded CRM fields
              </button>
              <button type="button" className="primary" disabled={busy} onClick={() => setConfirming(true)}>
                Write back review status
              </button>
            </div>
          )}
        </>
      )}
      {confirming && (
        <CrmDialog
          title="Write back review status"
          titleId="crm-writeback-title"
          copy="Confirm that Quill should write back this matter’s review status and the executed package. The local demo records the write-back. Salesforce, HubSpot, or Jira receive it when credentials are configured."
          confirmLabel="Confirm write-back"
          keepLabel="Keep review in Quill"
          busy={busy}
          onClose={() => setConfirming(false)}
          onConfirm={async () => {
            const next = await post({ type: "writeback", confirmed: true });
            if (next) setConfirming(false);
          }}
        />
      )}
    </section>
  );
}
