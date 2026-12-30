import { useEffect, useMemo, useState } from "react";
import { HardDrive, Inbox, MessageSquare } from "lucide-react";
import { response, shortTime, useDesk } from "./ui.jsx";
import "./surfaces.css";

const TABS = [
  ["mail", "Mail"],
  ["drive", "Drive"],
  ["cards", "Approval cards"],
];

export default function SurfacesPage() {
  const { role, toast, navigate, openDoc, route, show, receive } = useDesk();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [draftBody, setDraftBody] = useState("");
  const tab = TABS.some(([key]) => key === route.tab) ? route.tab : "mail";
  const canEdit = role === "owner" || role === "reviewer";
  const selectedId = route.item || "";

  async function load() {
    setError("");
    try {
      setData(await response("/api/surfaces"));
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  const items = tab === "drive" ? data?.drive : data?.mail;
  const selected = useMemo(
    () => (data?.mail || []).concat(data?.drive || []).find((item) => item.id === selectedId) || items?.[0] || null,
    [data, items, selectedId],
  );
  const draft = (data?.replies || []).find((reply) => reply.itemId === selected?.id && reply.status === "draft")
    || (data?.replies || []).find((reply) => reply.itemId === selected?.id);

  useEffect(() => {
    setDraftBody(draft?.body || "");
  }, [draft?.id, draft?.body, selected?.id]);

  async function act(body, success) {
    if (!canEdit || busy) return null;
    setBusy(true);
    setError("");
    try {
      const next = await response("/api/surfaces", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setData(next.view || next);
      if (success) toast(success);
      return next;
    } catch (err) {
      setError(err.message);
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function ingest(item) {
    const next = await act({ type: "ingest", itemId: item.id });
    if (!next) return;
    if (next.kind === "pdf" && next.preview) {
      show({ type: "extract-preview", preview: next.preview });
      return;
    }
    if (next.kind === "docx" && next.doc) {
      receive(next.doc);
      navigate("review", { id: next.doc.id });
      toast("Document opened");
    }
  }

  if (!data && !error) return <p className="clmSub">Loading mail and drive…</p>;

  return (
    <div className="clmWrap surfacesPage">
      <p className="clmSub surfacesLead">
        Open a PDF or DOCX from a connected mailbox or drive into Quill intake.
        Draft a reply, then confirm it. Slack and Teams cards wrap a signed approval record.
        Files stay in the mailbox or drive. Quill does not archive them.
      </p>
      {error && (
        <div className="clmCardHead wpError" role="alert">
          {error}
          <button type="button" onClick={load}>Retry</button>
        </div>
      )}
      {data && (
        <>
          <section className="clmCard" aria-labelledby="surfaces-connections">
            <div className="clmCardHead">
              <strong id="surfaces-connections">Connected mailbox and drive</strong>
              <span className="clmPill info">{data.aiEnabled ? "Cited AI available" : "Deterministic"}</span>
            </div>
            <ul className="surfacesConnections">
              {data.connections.map((connection) => (
                <li key={connection.id}>
                  <div>
                    <strong>{connection.label}</strong>
                    <span className="surfacesMeta">{connection.mailbox} · {connection.drive}</span>
                  </div>
                  <span className={`clmPill ${connection.connected ? "ok" : "neutral"}`}>
                    {connection.connected ? "Connected" : "Not connected"}
                  </span>
                  {canEdit && (
                    <button
                      type="button"
                      className="outline"
                      disabled={busy}
                      onClick={() => act(
                        { type: connection.connected ? "disconnect" : "connect", provider: connection.id },
                        connection.connected ? `${connection.label} disconnected` : `${connection.label} connected`,
                      )}
                    >
                      {connection.connected ? "Disconnect" : "Connect"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <p className="surfacesMeta">{data.dispatchPolicy}</p>
          </section>

          <nav className="clmTabs" aria-label="Mail and drive">
            {TABS.map(([key, label]) => (
              <button
                type="button"
                key={key}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => navigate("surfaces", { tab: key })}
              >
                {label}
              </button>
            ))}
          </nav>

          {tab !== "cards" && (
            <div className="surfacesSplit">
              <section className="clmCard" aria-label={tab === "drive" ? "Drive files" : "Mailbox messages"}>
                <div className="clmCardHead">
                  <strong>
                    {tab === "drive" ? <HardDrive size={16} aria-hidden="true" /> : <Inbox size={16} aria-hidden="true" />}
                    {tab === "drive" ? " Drive files" : " Mailbox messages"}
                  </strong>
                </div>
                {!items?.length && (
                  <p className="surfacesMeta">
                    {tab === "drive" ? "Connect a drive to list files for intake." : "Connect a mailbox to list messages for intake."}
                  </p>
                )}
                <ul className="surfacesList">
                  {(items || []).map((item) => (
                    <li key={item.id}>
                      <button
                        type="button"
                        className={selected?.id === item.id ? "surfacesItem current" : "surfacesItem"}
                        aria-current={selected?.id === item.id ? "true" : undefined}
                        onClick={() => navigate("surfaces", { tab, item: item.id })}
                      >
                        <strong>{item.subject}</strong>
                        <span className="surfacesMeta">{item.place} · {item.from}</span>
                        <span className="surfacesMeta">{item.fileName}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </section>

              {selected && (
                <section className="clmCard" aria-labelledby="surfaces-selected">
                  <div className="clmCardHead">
                    <h2 id="surfaces-selected">{selected.subject}</h2>
                    <span className="clmPill info">{selected.kind.toUpperCase()}</span>
                  </div>
                  <p className="surfacesMeta">
                    {selected.place} · {selected.from}
                    {selected.receivedAt ? ` · ${shortTime(selected.receivedAt)}` : ""}
                  </p>
                  <p>{selected.body}</p>
                  <p className="surfacesMeta">File: {selected.fileName}. The original stays in {selected.place}.</p>
                  {selected.ingestedMatterId && (
                    <button type="button" className="outline" onClick={() => openDoc(selected.ingestedMatterId)}>
                      Open imported review
                    </button>
                  )}
                  {canEdit && (
                    <div className="wpActions">
                      <button type="button" className="primary" disabled={busy} onClick={() => ingest(selected)}>
                        Open in intake
                      </button>
                    </div>
                  )}
                  {tab === "mail" && canEdit && (
                    <form
                      className="surfacesReply"
                      onSubmit={(event) => {
                        event.preventDefault();
                        if (draft?.status === "draft") {
                          act({ type: "save_reply", replyId: draft.id, body: draftBody }, "Draft reply saved");
                        } else {
                          act({ type: "draft_reply", itemId: selected.id, body: draftBody }, "Draft reply saved");
                        }
                      }}
                    >
                      <label htmlFor="surfaces-reply">Draft reply</label>
                      <textarea
                        id="surfaces-reply"
                        rows={5}
                        value={draftBody}
                        onChange={(event) => setDraftBody(event.target.value)}
                        disabled={busy || draft?.status === "confirmed"}
                      />
                      <p className="surfacesMeta">Quill does not send this reply until you confirm it.</p>
                      {draft?.dispatchNote && <p className="surfacesMeta">{draft.dispatchNote}</p>}
                      <div className="wpActions">
                        {!draft && (
                          <button
                            type="button"
                            className="primary"
                            disabled={busy}
                            onClick={() => act({ type: "draft_reply", itemId: selected.id }, "Draft reply ready")}
                          >
                            Prepare draft reply
                          </button>
                        )}
                        {draft?.status === "draft" && (
                          <>
                            <button type="submit" className="outline" disabled={busy}>
                              Save draft reply
                            </button>
                            <button
                              type="button"
                              className="primary"
                              disabled={busy}
                              onClick={() => act({ type: "confirm_reply", replyId: draft.id }, "Reply confirmed")}
                            >
                              Confirm reply
                            </button>
                          </>
                        )}
                      </div>
                    </form>
                  )}
                </section>
              )}
            </div>
          )}

          {tab === "cards" && (
            <section aria-label="Slack and Teams approval cards">
              <p className="clmSub">
                Each card wraps a pending approval and its signed approval link.
                Confirm a card to record it. Quill does not post to Slack or Teams from this workspace.
              </p>
              {!data.approvals.length && (
                <div className="clmCard wpEmpty">No pending approvals are ready for a card.</div>
              )}
              {data.approvals.map((approval) => {
                const cards = (data.cards || []).filter((card) => card.stepId === approval.stepId);
                return (
                  <article className="clmCard" key={approval.stepId}>
                    <div className="clmCardHead">
                      <h2>{approval.title}</h2>
                      <span className="clmPill info">{approval.approverLabel}</span>
                    </div>
                    <p className="surfacesMeta">
                      Assigned to {approval.assignee || "an approver"} · Pending
                    </p>
                    {canEdit && (
                      <div className="wpActions">
                        <button
                          type="button"
                          className="outline"
                          disabled={busy}
                          onClick={() => act({ type: "prepare_card", docId: approval.docId, stepId: approval.stepId, channel: "slack" }, "Slack card drafted")}
                        >
                          <MessageSquare size={15} aria-hidden="true" /> Prepare Slack card
                        </button>
                        <button
                          type="button"
                          className="outline"
                          disabled={busy}
                          onClick={() => act({ type: "prepare_card", docId: approval.docId, stepId: approval.stepId, channel: "teams" }, "Teams card drafted")}
                        >
                          Prepare Teams card
                        </button>
                      </div>
                    )}
                    {cards.map((card) => (
                      <div className="surfacesCard" key={card.id}>
                        <strong>{card.channelLabel} card</strong>
                        <p>{card.title} · {card.approverLabel}</p>
                        <p className="surfacesMeta">
                          <a href={card.signedPath}>Open signed approval</a>
                        </p>
                        <p className="surfacesMeta">
                          {card.status === "confirmed" ? card.dispatchNote : "Draft card. Quill does not post it until you confirm."}
                        </p>
                        {canEdit && card.status === "draft" && (
                          <button
                            type="button"
                            className="primary"
                            disabled={busy}
                            onClick={() => act({ type: "confirm_card", cardId: card.id }, `${card.channelLabel} card confirmed`)}
                          >
                            Confirm {card.channelLabel} card
                          </button>
                        )}
                      </div>
                    ))}
                  </article>
                );
              })}
            </section>
          )}
        </>
      )}
    </div>
  );
}
