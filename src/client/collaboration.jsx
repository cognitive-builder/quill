import { useEffect, useState } from "react";
import { Check, Link2, Upload } from "lucide-react";
import { response } from "./ui.jsx";
import {
  COLLABORATION_ROLES,
  ROLE_LABELS,
  SCOPE_LABELS,
  scopesForRole,
} from "../domain/collaboration-roles.js";
import "./collaboration.css";
import "./workflow-pages.css";

const money = (value) => `$${Number(value).toLocaleString("en-US")}`;

export function CollaborationCard({ id, canManage, revision }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [role, setRole] = useState("recipient");
  const [name, setName] = useState("");
  const [personId, setPersonId] = useState("");
  const [scope, setScope] = useState("summary");
  const [hours, setHours] = useState("72");
  const [guestLink, setGuestLink] = useState("");

  async function load() {
    try {
      const next = await response(`/api/collaboration?id=${encodeURIComponent(id)}`);
      setData(next);
      setError("");
      if (!personId && next.people[0]) setPersonId(next.people[0].id);
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, [id, revision]);

  async function post(body, message) {
    if (!canManage || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await response(`/api/collaboration?id=${encodeURIComponent(id)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setData(result);
      if (result.guestLink?.token) {
        const href = `${location.origin}/?view=guest&token=${encodeURIComponent(result.guestLink.token)}`;
        setGuestLink(href);
        try {
          await navigator.clipboard.writeText(href);
        } catch {
          /* The link remains visible for copying. */
        }
      }
      if (message) setError("");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const selected = data?.people.find((person) => person.id === personId) || data?.people[0];
  const scopes = selected ? scopesForRole(selected.role) : ["summary"];

  return (
    <section className="clmCard collaborationCard" aria-labelledby="collaboration-heading">
      <div className="clmCardHead">
        <div>
          <h3 id="collaboration-heading">Collaboration</h3>
          <p className="clmSub">
            Reviewer, Approver, Signatory, and Recipient sit on this matter. Guest links expire and never open a workspace seat.
          </p>
        </div>
      </div>
      {error && <p className="wpError" role="alert">{error}</p>}
      {!data && !error && <p className="clmSub" role="status">Loading collaboration…</p>}
      {data && (
        <>
          <div className="collaborationRoles">
            {COLLABORATION_ROLES.map((key) => (
              <section key={key} aria-label={ROLE_LABELS[key]}>
                <h4>{ROLE_LABELS[key]}</h4>
                <ul className="collaborationList">
                  {data.people.filter((person) => person.role === key).map((person) => (
                    <li key={person.id}>
                      <span>{person.name}{person.username ? ` · @${person.username}` : ""}</span>
                      {canManage && (
                        <button type="button" className="outline" disabled={busy}
                          onClick={() => post({ type: "removeRole", personId: person.id })}>
                          Remove
                        </button>
                      )}
                    </li>
                  ))}
                  {!data.people.some((person) => person.role === key) && (
                    <li className="clmSub">None assigned</li>
                  )}
                </ul>
              </section>
            ))}
          </div>
          {canManage && (
            <form className="collaborationForm" onSubmit={(event) => {
              event.preventDefault();
              post({ type: "assignRole", role, name }, "Collaborator added").then(() => setName(""));
            }}>
              <label>
                Collaboration role
                <select value={role} onChange={(event) => setRole(event.target.value)}>
                  {COLLABORATION_ROLES.map((key) => (
                    <option key={key} value={key}>{ROLE_LABELS[key]}</option>
                  ))}
                </select>
              </label>
              <label>
                Name
                <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} />
              </label>
              <button type="submit" className="primary" disabled={busy || !name.trim()}>Add collaborator</button>
            </form>
          )}
          {canManage && data.people.length > 0 && (
            <form className="collaborationForm" onSubmit={(event) => {
              event.preventDefault();
              post({
                type: "mintLink",
                personId: selected?.id,
                scope: scopes.includes(scope) ? scope : scopes[0],
                ttlHours: Number(hours),
              });
            }}>
              <label>
                Guest
                <select value={selected?.id || ""} onChange={(event) => {
                  setPersonId(event.target.value);
                  const person = data.people.find((row) => row.id === event.target.value);
                  const nextScopes = person ? scopesForRole(person.role) : ["summary"];
                  if (!nextScopes.includes(scope)) setScope(nextScopes[0]);
                }}>
                  {data.people.map((person) => (
                    <option key={person.id} value={person.id}>
                      {person.name} · {ROLE_LABELS[person.role]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Link scope
                <select value={scopes.includes(scope) ? scope : scopes[0]} onChange={(event) => setScope(event.target.value)}>
                  {scopes.map((key) => (
                    <option key={key} value={key}>{SCOPE_LABELS[key]}</option>
                  ))}
                </select>
              </label>
              <label>
                Expires in hours
                <input type="number" min="1" max="168" value={hours} onChange={(event) => setHours(event.target.value)} />
              </label>
              <button type="submit" className="outline" disabled={busy}>
                <Link2 /> Prepare guest link
              </button>
            </form>
          )}
          {guestLink && (
            <p className="clmSub boardLink">
              Copy this expiring guest link. Quill does not send email. It opens a scoped guest view, not a workspace seat.{" "}
              <a href={guestLink}>{guestLink}</a>
            </p>
          )}
          {data.links.length > 0 && (
            <ul className="collaborationList" aria-label="Guest links">
              {data.links.map((link) => (
                <li key={link.id}>
                  <span>
                    {link.guestName} · {ROLE_LABELS[link.role]} · {SCOPE_LABELS[link.scope]}
                    {link.revoked ? " · Revoked" : link.expired ? " · Expired" : ` · Expires ${new Date(link.expiresAt).toLocaleString()}`}
                  </span>
                  {canManage && !link.revoked && (
                    <button type="button" className="outline" disabled={busy}
                      onClick={() => post({ type: "revokeLink", linkId: link.id })}>
                      Revoke
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {data.uploads.length > 0 && (
            <div>
              <h4>Guest uploads</h4>
              <ul className="collaborationList">
                {data.uploads.map((file) => (
                  <li key={file.id}>{file.name} · {file.guestName} · {file.size} bytes</li>
                ))}
              </ul>
            </div>
          )}
          {data.signoffs.length > 0 && (
            <div>
              <h4>Guest sign-offs</h4>
              <ul className="collaborationList">
                {data.signoffs.map((row) => (
                  <li key={row.id}>{row.guestName} · {ROLE_LABELS[row.role]} · {new Date(row.signedAt).toLocaleString()}</li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}
    </section>
  );
}

export function GuestPortal() {
  const token = new URLSearchParams(location.search).get("token") || "";
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [file, setFile] = useState(null);

  useEffect(() => {
    let current = true;
    setError("");
    setPreview(null);
    if (!token) {
      setError("This guest link is missing its signed token.");
      return undefined;
    }
    response(`/api/guest?token=${encodeURIComponent(token)}`).then(
      (data) => current && setPreview(data),
      (err) => current && setError(err.message),
    );
    return () => {
      current = false;
    };
  }, [token]);

  async function send(body) {
    if (!preview || busy) return;
    setBusy(true);
    setError("");
    try {
      const result = await response("/api/guest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...body }),
      });
      setPreview(result);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const summary = preview?.summary;
  return (
    <div className="guestPortal">
      <main className="guestPortalMain">
        <p className="guestMeta">Quill guest view</p>
        <h1>{preview ? preview.title : "Guest link"}</h1>
        <p className="guestMeta">
          This expiring link opens a scoped guest view. It does not grant a workspace seat, and it never shows internal comments or playbook rationale.
        </p>
        {error && <p className="wpError" role="alert">{error}</p>}
        {!preview && !error && <p className="guestMeta" role="status">Checking the guest link…</p>}
        {preview && summary && (
          <>
            <section className="clmCard">
              <h2>Approved summary</h2>
              <p className="guestMeta">
                {preview.guestName} · {preview.roleLabel} · {preview.scopeLabel}
              </p>
              <p className="guestMeta">
                {summary.lifecycleLabel}
                {summary.currentlyWith ? ` · Currently with ${summary.currentlyWith}` : ""}
                {summary.vendorName ? ` · ${summary.vendorName}` : ""}
                {summary.contractValueUsd != null ? ` · ${money(summary.contractValueUsd)}` : ""}
              </p>
              <p className="guestMeta">Expires {new Date(preview.expiresAt).toLocaleString()}</p>
              {summary.approvals.length > 0 && (
                <ul className="collaborationList">
                  {summary.approvals.map((step, index) => (
                    <li key={`${step.approverLabel}-${index}`}>
                      {step.approverLabel} approved{step.decidedAt ? ` · ${new Date(step.decidedAt).toLocaleString()}` : ""}
                    </li>
                  ))}
                </ul>
              )}
              {summary.clauses.map((clause) => (
                <p className="guestClause" key={clause.id}>{clause.text}</p>
              ))}
            </section>
            {preview.scope === "upload" && (
              <section className="clmCard">
                <h2>Upload a file</h2>
                <label>
                  File
                  <input type="file" onChange={(event) => setFile(event.target.files?.[0] || null)} />
                </label>
                <button type="button" className="primary" disabled={busy || !file} onClick={async () => {
                  const buffer = await file.arrayBuffer();
                  const bytes = new Uint8Array(buffer);
                  let binary = "";
                  for (const value of bytes) binary += String.fromCharCode(value);
                  await send({ type: "upload", name: file.name, mime: file.type, data: btoa(binary) });
                  setFile(null);
                }}>
                  <Upload /> Upload file
                </button>
                {preview.uploads.length > 0 && (
                  <ul className="collaborationList">
                    {preview.uploads.map((row) => (
                      <li key={row.id}>{row.name} · {row.size} bytes</li>
                    ))}
                  </ul>
                )}
              </section>
            )}
            {preview.scope === "signoff" && (
              <section className="clmCard">
                <h2>Sign off</h2>
                {preview.signoff ? (
                  <p className="wpNotice" role="status">
                    Sign-off recorded {new Date(preview.signoff.signedAt).toLocaleString()}
                  </p>
                ) : (
                  <>
                    <label>
                      Note
                      <textarea value={note} onChange={(event) => setNote(event.target.value)} maxLength={500} />
                    </label>
                    <button type="button" className="primary" disabled={busy}
                      onClick={() => send({ type: "signoff", note })}>
                      <Check /> Record sign-off
                    </button>
                  </>
                )}
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
