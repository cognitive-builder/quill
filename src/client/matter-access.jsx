import { useEffect, useState } from "react";
import { Check, FileText, LockKeyhole, RefreshCw, Users } from "lucide-react";
import { Avatar, response, useDesk } from "./ui.jsx";
import "./matter-access.css";

const endpoint = "/api/matter-access";

export default function MatterAccess() {
  const { doc, protectedMode, role } = useDesk();
  if (!protectedMode || role !== "owner") return null;
  return <Permissions initialId={doc?.id} />;
}

function Permissions({ initialId }) {
  const [data, setData] = useState(null);
  const [id, select] = useState(initialId);
  const [query, search] = useState("");
  const [draft, edit] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [attempt, reload] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setSaved(false);
    edit(null);
    setData(null);
    response(endpoint, { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || "Could not load matter access.");
      });
    return () => controller.abort();
  }, [attempt]);

  const matters = data?.matters || [];
  const current = matters.find((item) => item.id === id) || matters[0];
  const { restricted, grants } = draft || current || {};
  const changed =
    current &&
    (restricted !== current.restricted ||
      (restricted && (grants.length !== current.grants.length || grants.some((u) => !current.grants.includes(u)))));
  const matches = matters.filter((item) =>
    `${item.matter} ${item.title} ${item.id}`.toLowerCase().includes(query.trim().toLowerCase()),
  );
  function change(next) {
    setError("");
    setSaved(false);
    edit(next);
  }
  async function save(event) {
    event.preventDefault();
    if (!changed || saving) return;
    setSaving(true);
    setError("");
    try {
      const result = await response(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ docId: current.id, restricted, grants: restricted ? grants : [] }),
      });
      select(current.id);
      setData(result);
      edit(null);
      setSaved(true);
    } catch (err) {
      setError(err.message || "Could not save matter access.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="matterAccess wsCard" aria-label="Matter access">
      <div className="wsCardHead">
        <h2>Matter access</h2>
        <button disabled={saving || changed} onClick={() => reload(attempt + 1)}>
          <RefreshCw /> Refresh
        </button>
      </div>
      <p className="wsEmpty">
        Owners can open every matter. Grants keep each person’s workspace role. The starter sample always stays
        shared.
      </p>
      {!data && !error && <p role="status">Loading matters…</p>}
      {data && !current && (
        <p className="wsEmpty">
          Master Services Agreement is the starter sample and always stays shared, so it is not listed here.
          Import a contract or start a review to manage access for other matters.
          {!data.users.length
            ? " Add a reviewer or viewer in Workspace access before granting restricted access."
            : ""}
        </p>
      )}
      {current && (
        <div className="maLayout">
          <div>
            <input
              type="search"
              aria-label="Search matters"
              placeholder="Search matters"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
            <div className="maList">
              {matches.map((item) => (
                <button
                  key={item.id}
                  className="wsRow"
                  aria-pressed={item.id === current.id}
                  disabled={saving || changed}
                  onClick={() => {
                    select(item.id);
                    change(null);
                  }}
                >
                  <FileText />
                  <span className="wsText">
                    <b>{item.matter || item.title}</b>
                    <small>
                      {item.id.slice(0, 8)} · {item.restricted ? "Restricted" : "Workspace"}
                    </small>
                  </span>
                  {item.restricted && <LockKeyhole />}
                </button>
              ))}
              {!matches.length && <p className="wsEmpty">No matching matters.</p>}
            </div>
          </div>
          <form onSubmit={save} aria-label="Edit matter access">
            <div>
              <h3>{current.matter || current.title}</h3>
              <small>
                {current.title} · {current.id.slice(0, 8)}
              </small>
            </div>
            <div role="group" aria-label="Who can open this matter?" className="row">
              {[
                [false, "Workspace", Users],
                [true, "Restricted", LockKeyhole],
              ].map(([value, label, Icon]) => (
                <button
                  key={label}
                  type="button"
                  className="outline"
                  disabled={saving}
                  aria-pressed={restricted === value}
                  onClick={() => change({ restricted: value, grants })}
                >
                  <Icon /> {label}
                </button>
              ))}
            </div>
            {restricted ? (
              <>
                <p>
                  {grants.length
                    ? `Owners and ${grants.length} selected account${grants.length === 1 ? "" : "s"}`
                    : "Owners only"}
                  . Anyone excluded also loses access to linked projects and attachments.
                  {" "}Excluded accounts lose their assignments. Existing approval links expire; decisions
                  must be made here.
                </p>
                <div className="maList" role="group" aria-label="Grant access to accounts">
                  {data.users.map(({ username, name, role }) => (
                    <label key={username} className="row">
                      <input
                        type="checkbox"
                        disabled={saving}
                        checked={grants.includes(username)}
                        onChange={(e) =>
                          change({
                            restricted,
                            grants: e.target.checked ? [...grants, username] : grants.filter((u) => u !== username),
                          })
                        }
                      />
                      <Avatar name={name} />
                      <span className="wsText">
                        <b>{name}</b>
                        <small>@{username}</small>
                      </span>
                      <span className="wsTag">{role}</span>
                    </label>
                  ))}
                  {!data.users.length && <small>Add reviewers or viewers in Workspace access, then refresh.</small>}
                </div>
              </>
            ) : (
              <p>All current and future workspace members can read this matter and its internal comments.</p>
            )}
            <div className="row maActions">
              <button className="primary" disabled={saving || !changed}>
                {saving ? "Saving…" : "Save access"}
              </button>
              {changed && (
                <button type="button" disabled={saving} onClick={() => change(null)}>
                  Discard changes
                </button>
              )}
              {saved && (
                <span className="row" role="status">
                  <Check size={15} /> Access saved
                </span>
              )}
            </div>
          </form>
        </div>
      )}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
