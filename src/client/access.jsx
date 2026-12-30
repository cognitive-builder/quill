import { Fragment, useEffect, useRef, useState } from "react";
import { Feather, LockKeyhole, LogOut, Trash2, X } from "lucide-react";
import { GuestPortal } from "./collaboration.jsx";
import "./access.css";

async function api(path, data) {
  const response = await fetch(
    "/api/" + path,
    data && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Could not complete this request.");
  return result;
}

const roles = ["viewer", "reviewer", "owner"];
function Credentials({ create }) {
  return (
    <>
      <label>
        Username
        <input
          name="username"
          autoComplete={create ? "off" : "username"}
          required
          maxLength={40}
          autoCapitalize="none"
          spellCheck={false}
        />
      </label>
      {create && (
        <label>
          Display name
          <input name="name" autoComplete="off" maxLength={80} required />
        </label>
      )}
      <label>
        Passphrase
        <input
          type="password"
          name="password"
          required
          minLength={12}
          maxLength={256}
          autoComplete={create ? "new-password" : "current-password"}
        />
        <small>12–256 characters.{create && " Share privately with the account holder."}</small>
      </label>
    </>
  );
}

function Settings({ session, close, signOut }) {
  const ref = useRef(null);
  const [tab, select] = useState("People");
  const [info, setInfo] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [ai, setAi] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const owner = session.role === "owner";
  async function perform(work) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      await work();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    const dlg = ref.current;
    dlg.showModal();
    return () => dlg.close();
  }, []);
  useEffect(() => {
    if (!session.protectedMode) return;
    perform(async () => {
      setInfo(await api("access"));
      if (tab === "Retention") setDocuments(await api("list"));
      if (tab === "AI") setAi(await api("ai"));
    });
  }, [tab]);
  function change(data, message, done) {
    perform(async () => {
      setInfo(await api("access", data));
      setMessage(message);
      done?.();
      if (tab === "Retention") setDocuments(await api("list"));
    });
  }
  return (
    <dialog ref={ref} className="access-dialog" onCancel={close}>
      <div className="dialogBody form">
        <div className="line">
          <h2>{session.protectedMode ? "Workspace access" : "Local demo"}</h2>
          <button aria-label="Close access settings" onClick={close}>
            <X />
          </button>
        </div>
        {!session.protectedMode ? (
          <>
            <p>
              This demo has no sign-in. Names are labels, and reviews are saved unencrypted on this computer.
              Use fictional material only.
            </p>
            <h3>Start a separate protected workspace</h3>
            <p>Stop this server. In the Quill folder, replace the example name and username below and run:</p>
            <code>node server.js --init alex "Alex Morgan"</code>
            <p>Choose a passphrase, back up the key separately, then start the protected server:</p>
            <code>node server.js --protected</code>
            <small>
              Reload this page at the workspace root to sign in. See docs/ACCESS.md for storage and Word setup.
              Demo data stays separate.
            </small>
          </>
        ) : (
          <>
            <div className="line access-account">
              <div>
                <strong>{session.name}</strong>
                <br />
                <small>
                  @{session.username} · {session.role}
                </small>
              </div>
              <button className="outline" disabled={busy} onClick={() => perform(signOut)}>
                <LogOut /> Sign out
              </button>
            </div>
            <p>
              Workspace members can read shared matters and their internal comments. Owners can restrict
              individual matters in Administration.
            </p>
            {owner && (
              <div className="choice">
                {["People", "Retention", "Activity", "AI"].map((name) => (
                  <button key={name} disabled={busy} aria-pressed={name === tab} onClick={() => select(name)}>
                    {name}
                  </button>
                ))}
              </div>
            )}
            {error && <div role="alert">{error}</div>}
            {message && <div role="status">{message}</div>}
            {info && !owner && (
              <>
                <h3>{session.role === "viewer" ? "Read-only access" : "Reviewer access"}</h3>
                <p>
                  {session.role === "viewer"
                    ? "You can inspect reviews but cannot change them."
                    : "Edit documents, manage rounds and decide approvals assigned to your account. Only owners can approve escalated edits, save policy or rename matters."}
                </p>
                <small>
                  {info.days
                    ? `Reviews expire after ${info.days} days without edits.`
                    : "Reviews stay until an owner removes them."}
                </small>
              </>
            )}
            {info && owner && tab === "People" && (
              <>
                <p>
                  Viewers read. Reviewers and owners can edit and act on assigned work. Owners also manage
                  assignments, policy and access. Removing edit access clears that account’s assignments.
                </p>
                <div className="access-list">
                  {info.users.map(({ username, name, role }) => (
                    <div className="line" key={username}>
                      <div>
                        {name}
                        <br />
                        <small>@{username}</small>
                      </div>
                      <select
                        aria-label={`Role for ${username}`}
                        disabled={busy || username === session.username}
                        value={role}
                        onChange={(e) =>
                          change(
                            { type: "role", username, role: e.target.value },
                            "Role updated. Existing sessions ended.",
                          )
                        }
                      >
                        {[...roles, "disabled"].map((r) => (
                          <option key={r}>{r}</option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const form = e.currentTarget;
                    change(
                      { type: "add", ...Object.fromEntries(new FormData(form)) },
                      "Account created.",
                      () => form.reset(),
                    );
                  }}
                >
                  <h3>Add an account</h3>
                  <Credentials create />
                  <label>
                    Access level
                    <select name="role">
                      {roles.map((r) => (
                        <option key={r}>{r}</option>
                      ))}
                    </select>
                  </label>
                  <button className="primary" disabled={busy}>
                    Create account
                  </button>
                </form>
              </>
            )}
            {info && owner && tab === "Retention" && (
              <>
                <form
                  className="form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const days = Number(e.currentTarget.elements.days.value);
                    if (
                      days &&
                      !window.confirm(
                        `Permanently delete reviews last changed ${days} or more days ago, starting now?`,
                      )
                    )
                      return;
                    change({ type: "retention", days }, "Retention updated.");
                  }}
                >
                  <label>
                    Days since the last edit
                    <input
                      name="days"
                      type="number"
                      min="0"
                      max="3650"
                      step="1"
                      defaultValue={info.days}
                      required
                    />
                    <small>
                      0 keeps reviews until manually deleted. Expiry removes all versions, comments, rounds
                      and saved policies with the review. The default sample resets. Activity and accounts are
                      separate.
                    </small>
                  </label>
                  <button disabled={busy} className="primary">
                    Save retention
                  </button>
                </form>
                <h3>Delete a review</h3>
                <div className="access-list">
                  {documents.map(({ id, title, versionAt, createdAt }) => (
                    <div className="line" key={id}>
                      <div>
                        {title}
                        <br />
                        <small>
                          Edited {new Date(versionAt || createdAt).toLocaleString()} · {id.slice(0, 8)}
                        </small>
                      </div>
                      <button
                        disabled={busy}
                        aria-label={`Delete ${title}`}
                        onClick={() => {
                          if (
                            !window.confirm(
                              `Permanently delete ${title} and its history? This cannot be undone.`,
                            )
                          )
                            return;
                          change({ type: "delete", id }, "Review deleted.", () => {
                            if ((new URLSearchParams(location.search).get("id") || "sample") === id)
                              location.replace(location.pathname);
                          });
                        }}
                      >
                        <Trash2 />
                      </button>
                    </div>
                  ))}
                </div>
              </>
            )}
            {info && owner && tab === "AI" && ai && (
              <>
                <p>
                  Cited Brief answers stay off until an owner turns them on. Provider keys remain on the
                  server. If no model is configured, Brief keeps the local quote path.
                </p>
                <label>
                  <input
                    type="checkbox"
                    checked={!!ai.enabled}
                    disabled={busy}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      perform(async () => {
                        setAi(await api("ai", { enabled }));
                        setMessage(enabled ? "Cited AI answers enabled." : "Cited AI answers disabled.");
                      });
                    }}
                  />{" "}
                  Cited AI answers
                </label>
                <small>
                  Provider: {ai.provider === "fake" ? "local test provider" : ai.provider}
                  {ai.promptVersion ? ` · prompt ${ai.promptVersion}` : ""}
                  {ai.enabled ? "" : " · deterministic desk stays available"}
                </small>
                <small>
                  The usage log contains metadata only. Ask Quill saves questions, answers and quotes
                  separately in the account’s conversation history.
                </small>
                <div className="access-list">
                  {(ai.usage || []).map((entry, i) => (
                    <div key={i}>
                      <strong>{entry.actor}</strong> · {entry.action}
                      <br />
                      <small>
                        {new Date(entry.at).toLocaleString()}
                        {entry.documentId ? ` · ${entry.documentId}` : ""}
                        {entry.promptVersion ? ` · ${entry.promptVersion}` : ""}
                      </small>
                    </div>
                  ))}
                </div>
              </>
            )}
            {info && owner && tab === "Activity" && (
              <>
                <small>Latest 1,000 events · local time · review ID shown where applicable</small>
                <div className="access-list">
                  {info.activity.map(({ actor, at, event, documentId }, i) => (
                    <div key={i}>
                      <strong>{actor}</strong> · {event}
                      <br />
                      <small>
                        {new Date(at).toLocaleString()} {documentId && `· ${documentId}`}
                      </small>
                    </div>
                  ))}
                </div>
              </>
            )}
          </>
        )}
      </div>
    </dialog>
  );
}

export default function Access({ children }) {
  const [session, setSession] = useState(null);
  const [open, show] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const epoch = useRef(0);
  const channel = useRef(null);
  async function refresh() {
    const generation = ++epoch.current;
    try {
      const current = await api("session");
      if (generation !== epoch.current) return;
      setSession((previous) =>
        previous &&
        previous.username === current.username &&
        previous.role === current.role &&
        previous.protectedMode === current.protectedMode &&
        previous.name === current.name
          ? previous
          : current,
      );
      if (!current.role) {
        document.title = "Sign in · Quill";
        show(false);
      }
      return current;
    } catch (e) {
      if (generation === epoch.current) setError(e.message);
    }
  }
  useEffect(() => {
    refresh();
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("quill.access");
      channel.current.onmessage = refresh;
    }
    const timer = setInterval(refresh, 20000);
    window.addEventListener("focus", refresh);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", refresh);
      channel.current?.close();
    };
  }, []);
  async function authenticate(data) {
    ++epoch.current;
    await api(data ? "login" : "logout", data || {});
    show(false);
    setError("");
    const current = await refresh();
    if (data && current && !current.role)
      setError(
        "This browser did not retain the session cookie. Allow cookies for this workspace or open it in a separate browser tab.",
      );
    channel.current?.postMessage("refresh");
  }
  if (new URLSearchParams(location.search).get("view") === "guest") return <GuestPortal />;
  if (session?.role)
    return (
      <Fragment key={`${session.protectedMode}:${session.username}:${session.role}`}>
        {children({ ...session, manageAccess: () => show(true) })}
        {open && <Settings session={session} close={() => show(false)} signOut={() => authenticate()} />}
      </Fragment>
    );
  return (
    <div className="access-screen">
      <form
        className="form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError("");
          try {
            if (session) await authenticate(Object.fromEntries(new FormData(e.currentTarget)));
            else await refresh();
          } catch (e) {
            setError(e.message);
          } finally {
            setBusy(false);
          }
        }}
      >
        <div className="row">
          <Feather size={26} /> Quill
        </div>
        {session ? (
          <>
            <h2>Sign in to your workspace</h2>
            <p>Use the account created by your workspace owner. A review link alone does not grant access.</p>
            <Credentials />
            <button className="primary" disabled={busy}>
              {busy ? "Signing in…" : "Sign in"}
            </button>
            <small className="row">
              <LockKeyhole size={15} /> Protected workspace · encrypted local storage
            </small>
          </>
        ) : error ? (
          <button className="outline">Retry connection</button>
        ) : (
          <small>Opening workspace…</small>
        )}
        {error && <div role="alert">{error}</div>}
      </form>
    </div>
  );
}
