import { useEffect, useId, useRef, useState } from "react";
import { Bell, CalendarClock, CheckCheck, X } from "lucide-react";
import { Icon, response, shortTime, useDesk } from "./ui.jsx";
import { taskRoute } from "./navigation.js";
import "./notifications.css";

const day = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});

export default function NotificationBell() {
  const { navigate, name, protectedMode } = useDesk();
  const id = useId();
  const panel = useRef(null);
  const request = useRef(null);
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function refresh(item = null) {
    // A poll must not overwrite or interrupt a read receipt.
    if (request.current && !item) return;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setSaving(Boolean(item));
    setError("");
    try {
      const viewer = !protectedMode && name ? `?viewer=${encodeURIComponent(name)}` : "";
      const next = await response(`/api/notifications${viewer}`, {
        signal: controller.signal,
        ...(item && {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "read", id: item.id }),
        }),
      });
      if (controller.signal.aborted) return;
      setData(next);
      if (item && panel.current?.matches(":popover-open")) {
        panel.current.hidePopover();
        navigate(...taskRoute(item.kind, item.docId, item.sourceId));
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setData(null);
        setError(err.message || "Could not load notifications.");
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setSaving(false);
      }
    }
  }

  useEffect(() => {
    refresh();
    const timer = setInterval(() => {
      if (!document.hidden) refresh();
    }, 30_000);
    return () => {
      clearInterval(timer);
      request.current?.abort();
      request.current = null;
    };
  }, []);

  return (
    <>
      <button
        type="button"
        className="icon notificationBell"
        aria-label={data?.unread ? `Notifications, ${data.unread} unread` : "Notifications"}
        title="Notifications"
        popoverTarget={id}
      >
        <Bell size={18} />
        {data?.unread > 0 && <span>{data.unread > 99 ? "99+" : data.unread}</span>}
      </button>
      <section
        className="notificationInbox"
        id={id}
        ref={panel}
        aria-label="Notifications"
        popover="auto"
        onToggle={(e) => e.newState === "open" && refresh()}
      >
        <div className="row">
          <h3>Notifications</h3>
          {data && <small>{data.unread} unread</small>}
          <div className="push" />
          <Icon label="Close notifications" icon={X} popoverTarget={id} popoverTargetAction="hide" />
        </div>
        {error ? (
          <p role="alert">
            {error} <button onClick={() => refresh()}>Try again</button>
          </p>
        ) : !data ? (
          <p role="status">Loading notifications…</p>
        ) : !data.notifications.length ? (
          <p>No active reminders.</p>
        ) : (
          <div className="notificationItems" aria-busy={saving}>
            {data.notifications.map((item) => {
              const approval = item.kind === "approval";
              const ItemIcon = approval ? CheckCheck : CalendarClock;
              const kind = approval ? "Approval" : "Obligation";
              return (
                <button key={item.id} disabled={saving} onClick={() => refresh(item)}>
                  <ItemIcon />
                  <span>
                    <small>{item.label === kind ? kind : `${kind} · ${item.label}`}</small>
                    <b>{item.title}</b>
                    <small>
                      {item.dueAt
                        ? `Due ${approval ? shortTime(item.dueAt) : day.format(new Date(item.dueAt))}`
                        : `Reminder ${shortTime(item.fireAt)}`}
                    </small>
                  </span>
                  {!item.read && <span className="notificationDot" role="img" aria-label="Unread" />}
                </button>
              );
            })}
          </div>
        )}
      </section>
    </>
  );
}
