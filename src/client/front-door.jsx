import { useEffect, useState } from "react";
import { ArrowRight, Inbox, SkipForward } from "lucide-react";
import { response, shortTime, useDesk } from "./ui.jsx";
import "./front-door.css";

const TABS = [
  ["inbox", "Inbox"],
  ["created", "Tasks Created"],
  ["skipped", "Tasks Skipped"],
  ["board", "Review board"],
];

function citeText(packet) {
  const citation = packet.triage?.citations?.[0] || packet.recommended?.citations?.[0];
  return citation?.quote || "";
}

export default function FrontDoorPage() {
  const { role, toast, navigate, openDoc, route } = useDesk();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const tab = TABS.some(([key]) => key === route.tab) ? route.tab : "inbox";
  const canEdit = role === "owner" || role === "reviewer";

  async function load() {
    setError("");
    try {
      setData(await response("/api/front-door"));
    } catch (err) {
      setError(err.message);
    }
  }

  useEffect(() => {
    load();
  }, []);

  async function act(body) {
    if (!canEdit || busy) return;
    setBusy(true);
    setError("");
    try {
      const next = await response("/api/front-door", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      setData(next.view || next);
      toast(body.action === "skip" ? "Packet skipped" : body.type === "triage_all" ? "Inbox triage applied" : "Front Door updated");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  if (!data && !error) return <p className="clmSub">Loading Legal Front Door…</p>;

  const counts = data?.counts || {};
  const packets = tab === "created" ? data?.created : tab === "skipped" ? data?.skipped : data?.inbox;

  return (
    <div className="clmWrap frontDoorPage">
      <p className="clmSub frontDoorLead">
        Inbound packets land here first. Deterministic rules create a review when a contract is attached
        and skip automated renewal invoices. Cited AI stays off until an owner enables it.
      </p>
      {error && (
        <div className="clmCardHead wpError" role="alert">
          {error}
          <button type="button" onClick={load}>Retry</button>
        </div>
      )}
      {data && (
        <>
          <div className="clmKpiGrid">
            <div className="clmKpi"><small>Inbox</small><div className="kpiVal">{counts.inbox ?? 0}</div></div>
            <div className="clmKpi"><small>Tasks Created</small><div className="kpiVal">{counts.created ?? 0}</div></div>
            <div className="clmKpi"><small>Tasks Skipped</small><div className="kpiVal">{counts.skipped ?? 0}</div></div>
            <div className="clmKpi"><small>Agents working</small><div className="kpiVal">{counts.agentsWorking ?? 0}</div></div>
          </div>
          <section className="clmCard" aria-labelledby="front-door-rules">
            <div className="clmCardHead">
              <strong id="front-door-rules">Triage rules</strong>
              <span className="clmPill info">{data.aiAvailable ? "Cited AI available" : "Deterministic"}</span>
            </div>
            <ul className="frontDoorRules">
              {data.rules.map((rule) => (
                <li key={rule.id}>
                  <strong>{rule.name}</strong>
                  <span className="frontDoorMeta">{rule.description}</span>
                </li>
              ))}
            </ul>
          </section>
          <nav className="clmTabs" aria-label="Legal Front Door">
            {TABS.map(([key, label]) => (
              <button
                type="button"
                key={key}
                aria-current={tab === key ? "page" : undefined}
                onClick={() => navigate("front-door", { tab: key })}
              >
                {label}
              </button>
            ))}
          </nav>
          {canEdit && tab === "inbox" && (
            <div className="wpActions">
              <button type="button" className="primary" disabled={busy || !data.inbox.length} onClick={() => act({ type: "triage_all" })}>
                Apply triage rules
              </button>
            </div>
          )}
          {tab !== "board" && (
            <section aria-label={TABS.find(([key]) => key === tab)?.[1]}>
              {!packets.length && (
                <div className="clmCard wpEmpty">
                  {tab === "inbox" ? "No inbound packets waiting for triage." : `No ${tab === "created" ? "created" : "skipped"} tasks yet.`}
                </div>
              )}
              {packets.map((packet) => {
                const recommended = packet.recommended || packet.triage;
                return (
                  <article className="clmCard" key={packet.id}>
                    <div className="clmCardHead">
                      <h3>{packet.title}</h3>
                      <span className={`clmPill ${packet.status === "skipped" ? "warning" : packet.status === "created" ? "ok" : "info"}`}>
                        {packet.status === "created" ? "Task created" : packet.status === "skipped" ? "Skipped" : recommended?.action === "needs_human_review" ? "Needs Human Review" : "Inbox"}
                      </span>
                    </div>
                    <p className="clmSub">
                      {packet.requester} · {packet.receivedAt ? shortTime(packet.receivedAt) : "Received"} · {packet.counterpartyName || "Counterparty not recorded"}
                    </p>
                    {packet.body && <p>{packet.body}</p>}
                    {packet.attachment?.filename && (
                      <p className="frontDoorMeta">Contract attached: {packet.attachment.filename}</p>
                    )}
                    {recommended?.reason && <p className="frontDoorMeta">{recommended.reason}</p>}
                    {citeText(packet) && (
                      <blockquote className="frontDoorCite">{citeText(packet)}</blockquote>
                    )}
                    <div className="wpActions">
                      {packet.linkedReviewId && (
                        <button type="button" className="outline" onClick={() => openDoc(packet.linkedReviewId)}>
                          Open review <ArrowRight />
                        </button>
                      )}
                      {canEdit && packet.status === "inbox" && (
                        <>
                          <button type="button" className="primary" disabled={busy} onClick={() => act({ type: "triage", packetId: packet.id })}>
                            <Inbox /> Apply rule
                          </button>
                          <button type="button" className="outline" disabled={busy} onClick={() => act({ type: "decide", packetId: packet.id, action: "create_review" })}>
                            Create review
                          </button>
                          <button type="button" disabled={busy} onClick={() => act({ type: "decide", packetId: packet.id, action: "skip" })}>
                            <SkipForward /> Skip
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </section>
          )}
          {tab === "board" && (
            <section aria-label="Active review board">
              <p className="clmSub">
                {counts.agentsWorking || 0} Agents working. Columns use recorded lifecycle state and Currently with.
              </p>
              <div className="frontDoorBoard">
                {data.kanban.columns.map((column) => (
                  <div className="frontDoorColumn" key={column.id}>
                    <h2>{column.label} · {column.items.length}</h2>
                    {!column.items.length && <p className="frontDoorMeta">No matters in this column.</p>}
                    {column.items.map((item) => (
                      <button type="button" className="frontDoorCard" key={item.id} onClick={() => openDoc(item.id)}>
                        <strong>{item.title}</strong>
                        <span className="frontDoorMeta">{item.lifecycleLabel}</span>
                        <span className="frontDoorMeta">Currently with {item.currentlyWith || "None"}</span>
                        <span className="frontDoorMeta">{item.owner}</span>
                      </button>
                    ))}
                  </div>
                ))}
              </div>
            </section>
          )}
        </>
      )}
    </div>
  );
}
