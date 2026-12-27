import { createContext, useContext, useEffect, useRef, useState } from "react";
import { focusedDiff } from "../domain/docx.js";
import { Check, ChevronDown, X } from "lucide-react";

export const Context = createContext(null);
export const useDesk = () => useContext(Context);
export const word = location.pathname === "/word.html";
export const openChange = (c) => ["tracked", "proposed"].includes(c.status);
export const shortTime = (date) =>
  new Date(date).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    timeZone: "America/New_York",
  }) + " ET";
export const headingFor = (doc, id) => {
  const i = doc.clauses.findIndex((c) => c.id === id);
  const h = doc.clauses
    .slice(0, i + 1)
    .reverse()
    .find((c) => c.kind === "heading");
  return h || doc.clauses[Math.max(i, 0)];
};
export const reference = (doc, id) => {
  const h = headingFor(doc, id);
  const n = h.text.match(/^(\d+(?:\.\d+)*)[. ]/);
  return n ? "§ " + n[1] : "¶ " + (doc.clauses.findIndex((c) => c.id === id) + 1);
};
export const link = (doc, name) =>
  `${location.origin}/?id=${encodeURIComponent(doc.id)}${name ? "&as=" + encodeURIComponent(name) : ""}`;
export function Avatar({ name }) {
  return (
    <span className={"avatar " + (name.includes("Maya") ? "peach" : "")} title={name}>
      {name
        .trim()
        .split(/\s+/)
        .slice(0, 2)
        .map((v) => v[0]?.toUpperCase())
        .join("")}
    </span>
  );
}
export function Icon({ icon: I, label, size = 17, ...rest }) {
  return (
    <button type="button" className="icon" title={label} aria-label={label} {...rest}>
      <I size={size} />
    </button>
  );
}
export function Menu({ label, children, align = "right", className = "", title }) {
  const [open, set] = useState(false);
  const ref = useRef(null);
  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (e.key === "Escape" || !ref.current?.contains(e.target)) set(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <div className="menu" ref={ref}>
      <button className={className} title={title} onClick={() => set(!open)} aria-expanded={open}>
        {label}
        <ChevronDown size={14} />
      </button>
      {open && (
        <div className={"dropdown " + align} onClick={() => set(false)}>
          {children}
        </div>
      )}
    </div>
  );
}
export function Modal({ title, children, wide = false }) {
  const { close } = useDesk();
  const ref = useRef(null);
  useEffect(() => {
    const dlg = ref.current;
    const opener = document.activeElement;
    dlg.showModal();
    return () => {
      dlg.close();
      const restore = () => {
        const active = document.activeElement;
        if (active && active !== document.body && active !== document.documentElement && !active.closest("dialog"))
          return;
        const useful = opener?.isConnected && opener !== document.body && opener !== document.documentElement;
        const fallback = document.querySelector(".sections button.selected") ||
          document.querySelector(".paper .focus") ||
          document.querySelector("header .menu > button") ||
          document.querySelector("[aria-label='Ask Quill panel']");
        (useful ? opener : fallback)?.focus?.({ preventScroll: true });
      };
      restore();
      requestAnimationFrame(restore);
      setTimeout(restore, 0);
    };
  }, []);
  return (
    <dialog
      ref={ref}
      aria-label={typeof title === "string" ? title : "Quill dialog"}
      className={wide ? "wide" : ""}
      onCancel={close}
      onClick={(e) => {
        if (e.target === ref.current) close();
      }}
    >
      <div className="dialogBody">
        <div className="line modalTitle">
          <h2>{title}</h2>
          <Icon icon={X} label="Close" onClick={close} />
        </div>
        {children}
      </div>
    </dialog>
  );
}
export function Diff({ before = "", after = "", brief = false }) {
  const parts = focusedDiff(before, after);
  return parts.map(({ removed, added, value: v }, i) => {
    const compact = /^[a-z-]+ \(\d+\)$/i.test(v) ? "quantity" : "";
    if (removed)
      return (
        <del className={compact} key={i}>
          <span className="srOnly">Deletion: </span>
          {v}
        </del>
      );
    if (added)
      return (
        <ins className={compact} key={i}>
          <span className="srOnly">Insertion: </span>
          {v}
        </ins>
      );
    if (brief && v.length > 40) {
      const end = v.slice(-40).replace(/^\S*\s/, ""),
        start = v.slice(0, 42).replace(/\s\S*$/, "");
      if (i === 0) return "…" + end;
      if (i === parts.length - 1) return start + "…";
      if (v.length > 90) return start + " … " + end;
    }
    return v;
  });
}
export function PendingEdit({ status, change, id, className = "" }) {
  const tracked = status === "tracked";
  return (
    <div className={`pendingEdit ${className}`} id={id} role="note">
      <strong>{tracked ? "Tracked edit" : "Proposed edit"} · Not accepted</strong>
      <small>
        {tracked
          ? "This citation is accepted text. The tracked edit stays in the draft until someone accepts it."
          : "This citation is accepted text. The proposed edit is a suggestion and is not in the draft yet."}
      </small>
      {change && <div><Diff before={change.before} after={change.after} brief /></div>}
    </div>
  );
}
export function Choice({ value, onChange, options }) {
  return (
    <div className="choice">
      {options.map((n) => (
        <button type="button" key={n} aria-pressed={value === n} onClick={() => onChange(n)}>
          {value === n && <Check size={14} />}
          {n}
        </button>
      ))}
    </div>
  );
}
export async function response(url, opts) {
  const res = await fetch(url, opts),
    data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}
export function focusMain() {
  const main = document.getElementById("main");
  if (!main) return;
  if (!main.hasAttribute("tabindex")) main.tabIndex = -1;
  main.focus({ preventScroll: true });
}
export function SkipLink() {
  return (
    <a
      className="skipLink"
      href="#main"
      onClick={(event) => {
        event.preventDefault();
        focusMain();
      }}
    >
      Skip to main content
    </a>
  );
}
