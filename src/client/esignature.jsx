import { useEffect, useRef, useState } from "react";
import { response } from "./ui.jsx";
import { PROVIDER_LABELS, SIGNATURE_PROVIDERS } from "../domain/esignature-labels.js";
import "./esignature.css";
import "./workflow-pages.css";

const TRACKING_COPY =
  "Ready for Signature, Out for Signature, and Signed stay tracking stages. Prepare envelope records the packet. Issue signature envelope is a separate confirmed action. The local demo records the envelope and sends a signature request only when DocuSign or Adobe Sign credentials are configured.";

function EnvelopeDialog({ title, titleId, copy, confirmLabel, keepLabel, busy, onClose, onConfirm }) {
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

export function SignatureEnvelopeCard({ id, state, canEdit, revision }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [provider, setProvider] = useState("local");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [confirming, setConfirming] = useState(null);
  const visible = ["ready_for_signature", "out_for_signature", "signed"].includes(state);

  async function load() {
    try {
      const next = await response(`/api/esignature?id=${encodeURIComponent(id)}`);
      setData(next);
      setError("");
      if (next.envelope?.provider) setProvider(next.envelope.provider);
      const first = next.envelope?.recipients?.[0] || next.suggestedRecipients?.[0];
      if (first) {
        setName((current) => current || first.name || "");
        setEmail((current) => current || first.email || "");
      }
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    if (visible) load();
  }, [id, revision, visible, state]);

  if (!visible) return null;

  async function post(body, message) {
    if (!canEdit || busy) return false;
    setBusy(true);
    setError("");
    try {
      const next = await response(`/api/esignature?id=${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setData(next);
      return next;
    } catch (err) {
      setError(err.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  const envelope = data?.envelope;
  const selected = data?.providers?.find((row) => row.id === provider);
  const canPrepare = Boolean(canEdit && data?.canPrepare);
  const canIssue = Boolean(canEdit && data?.canIssue);
  const prepareReady = Boolean(name.trim() && email.trim());

  return (
    <section className="clmCard signatureCard" aria-labelledby="signature-envelope-heading">
      <div className="clmCardHead">
        <div>
          <h3 id="signature-envelope-heading">Signature envelope</h3>
          <p className="clmSub">{TRACKING_COPY}</p>
        </div>
        {envelope && (
          <span className={`clmPill ${envelope.status === "issued" ? "ok" : "info"}`}>
            {envelope.statusLabel}
          </span>
        )}
      </div>
      {error && <p className="wpError" role="alert">{error}</p>}
      {!data && !error && <p className="clmSub" role="status">Loading signature envelope…</p>}
      {data && (
        <>
          {envelope ? (
            <dl className="signatureFacts">
              <div>
                <dt>Provider</dt>
                <dd>{envelope.providerLabel}</dd>
              </div>
              <div>
                <dt>Recipients</dt>
                <dd>{envelope.recipients.map((row) => `${row.name} · ${row.email}`).join("; ")}</dd>
              </div>
              <div>
                <dt>Send status</dt>
                <dd>{envelope.sent ? "Signature request sent" : "Recorded without sending"}</dd>
              </div>
            </dl>
          ) : (
            <p className="clmSub">No envelope is prepared for this matter yet. Add a recipient, then prepare the envelope.</p>
          )}
          {envelope?.note && <p className="clmSub">{envelope.note}</p>}
          {canPrepare && (
            <form
              className="signatureForm"
              onSubmit={(event) => {
                event.preventDefault();
                if (prepareReady) setConfirming("prepare");
              }}
            >
              <label>
                Signature provider
                <select value={provider} onChange={(event) => setProvider(event.target.value)}>
                  {SIGNATURE_PROVIDERS.map((key) => (
                    <option key={key} value={key}>{PROVIDER_LABELS[key]}</option>
                  ))}
                </select>
              </label>
              <label>
                Recipient name
                <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoComplete="name" />
              </label>
              <label>
                Recipient email
                <input
                  type="email"
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  required
                  maxLength={120}
                  autoComplete="email"
                />
              </label>
              <p className="clmSub">
                {selected?.credentialsPresent
                  ? `${selected.label} credentials are configured. Issuing can send a signature request after you confirm.`
                  : "Provider credentials are not configured. Issuing records the envelope and does not send a signature request."}
              </p>
              <div className="wpActions">
                <button type="submit" className="primary" disabled={busy || !prepareReady}>
                  Prepare envelope
                </button>
                {canIssue && (
                  <button type="button" className="outline" disabled={busy} onClick={() => setConfirming("issue")}>
                    Issue signature envelope
                  </button>
                )}
              </div>
            </form>
          )}
          {canEdit && canIssue && !canPrepare && (
            <div className="wpActions">
              <button type="button" className="primary" disabled={busy} onClick={() => setConfirming("issue")}>
                Issue signature envelope
              </button>
            </div>
          )}
        </>
      )}
      {confirming === "prepare" && (
        <EnvelopeDialog
          title="Prepare envelope"
          titleId="prepare-envelope-title"
          copy="Confirm that Quill should record this signature packet. Preparing does not issue the envelope and does not send a signature request."
          confirmLabel="Confirm prepare"
          keepLabel="Keep editing"
          busy={busy}
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            const next = await post({
              type: "prepare",
              confirmed: true,
              provider,
              recipients: [{ name: name.trim(), email: email.trim(), role: "signatory" }],
            });
            if (next) setConfirming(null);
          }}
        />
      )}
      {confirming === "issue" && (
        <EnvelopeDialog
          title="Issue signature envelope"
          titleId="issue-envelope-title"
          copy={
            selected?.credentialsPresent
              ? `Confirm that Quill should issue this envelope through ${selected.label}. Tracking stages stay in place. Activate Contract still requires Signed and the existing gate.`
              : "Confirm that Quill should issue this envelope. The local demo records the envelope and does not send a signature request because provider credentials are not configured. Tracking stages stay in place."
          }
          confirmLabel="Confirm issue"
          keepLabel="Keep prepared"
          busy={busy}
          onClose={() => setConfirming(null)}
          onConfirm={async () => {
            const next = await post({ type: "issue", confirmed: true });
            if (next) setConfirming(null);
          }}
        />
      )}
    </section>
  );
}
