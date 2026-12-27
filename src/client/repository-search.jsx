import { useEffect, useMemo, useRef, useState } from "react";
import { Bookmark, Search, X } from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import EvidenceGroups from "./review-exceptions.jsx";
import "./repository-search.css";

const FACETS = [
  ["all", "All"],
  ["matters", "Matters"],
  ["templates", "Templates"],
  ["counterparties", "Counterparties"],
  ["owners", "Owners"],
];

const EXPIRY = [
  ["", "Any expiry"],
  ["overdue", "Expired"],
  ["30", "Within 30 days"],
  ["90", "Within 90 days"],
  ["later", "Later than 90 days"],
  ["unrecorded", "Expiry not recorded"],
];

function searchUrl({ query, facet, tags, expiry, owner, counterparty }) {
  const params = new URLSearchParams({ view: "1", facet: facet || "all", q: query || "" });
  if (tags?.length) params.set("tags", tags.join(","));
  if (expiry) params.set("expiry", expiry);
  if (owner) params.set("owner", owner);
  if (counterparty) params.set("counterparty", counterparty);
  return `/api/search?${params}`;
}

function resultKey(row, index) {
  return row.docId || row.id || `${row.kind}-${row.title}-${index}`;
}

export function RepositorySearchPanel({ compact = false, autoFocus = false, onOpen } = {}) {
  const { openDoc, navigate, toast, role } = useDesk();
  const input = useRef(null);
  const [query, setQuery] = useState("");
  const [facet, setFacet] = useState("all");
  const [tags, setTags] = useState([]);
  const [expiry, setExpiry] = useState("");
  const [owner, setOwner] = useState("");
  const [counterparty, setCounterparty] = useState("");
  const [data, setData] = useState(null);
  const [views, setViews] = useState([]);
  const [viewName, setViewName] = useState("");
  const [error, setError] = useState("");
  const [qa, setQa] = useState("");
  const [qaRes, setQaRes] = useState(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState(true);
  const [active, setActive] = useState(0);

  useEffect(() => {
    if (autoFocus) input.current?.focus();
  }, [autoFocus]);

  useEffect(() => {
    const controller = new AbortController();
    setPending(true);
    const timer = setTimeout(() => {
      response(searchUrl({ query, facet, tags, expiry, owner, counterparty }), { signal: controller.signal })
        .then((next) => {
          setData(next);
          setViews(next.views || []);
          setError("");
          setActive(0);
          setPending(false);
        })
        .catch((err) => {
          if (!controller.signal.aborted) {
            setError(err.message || "Search failed.");
            setPending(false);
          }
        });
    }, 80);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [query, facet, tags, expiry, owner, counterparty]);

  const rows = data?.results || [];
  const availableTags = data?.tags || [];

  function toggleTag(tag) {
    setTags((current) => current.includes(tag) ? current.filter((item) => item !== tag) : [...current, tag]);
  }

  function applyView(view) {
    setQuery(view.query || "");
    setFacet(view.facet || "all");
    setTags(view.tags || []);
    setExpiry(view.expiry || "");
    setOwner(view.owner || "");
    setCounterparty(view.counterparty || "");
  }

  async function saveView(e) {
    e.preventDefault();
    if (!viewName.trim() || role === "viewer") return;
    try {
      const next = await response("/api/search/views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: viewName.trim(), query, facet, tags, expiry, owner, counterparty }),
      });
      setViews(next.views || []);
      setViewName("");
      toast(`Saved view “${viewName.trim()}”`);
    } catch (err) {
      toast(err.message);
    }
  }

  async function deleteView(id) {
    try {
      const next = await response("/api/search/views", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "delete", id }),
      });
      setViews(next.views || []);
    } catch (err) {
      toast(err.message);
    }
  }

  function openRow(row) {
    if (!row) return;
    if (row.kind === "template") {
      navigate(row.hrefView === "workflows" ? "workflows" : "playbooks");
      onOpen?.();
      return;
    }
    if (row.kind === "counterparty") {
      setFacet("matters");
      setCounterparty(row.title);
      setQuery("");
      return;
    }
    if (row.kind === "owner") {
      setFacet("matters");
      setOwner(row.title);
      setQuery("");
      return;
    }
    openDoc(row.docId, row.citation?.clauseId ? { ...row.citation, docId: row.docId } : undefined);
    onOpen?.();
  }

  async function ask(e) {
    e.preventDefault();
    if (!qa.trim()) return;
    setBusy(true);
    setQaRes(null);
    try {
      setQaRes(await response("/api/portfolio/qa", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: qa }),
      }));
    } catch (err) {
      toast(err.message);
    } finally {
      setBusy(false);
    }
  }

  const grouped = useMemo(() => {
    if (!data) return [];
    if (facet !== "all") return [{ key: facet, label: FACETS.find(([key]) => key === facet)?.[1], rows }];
    return [
      ["matters", "Matters", data.groups?.matters],
      ["templates", "Templates", data.groups?.templates],
      ["counterparties", "Counterparties", data.groups?.counterparties],
      ["owners", "Owners", data.groups?.owners],
    ].filter(([, , list]) => list?.length).map(([key, label, list]) => ({ key, label, rows: list }));
  }, [data, facet, rows]);

  return (
    <div className={"repoSearch" + (compact ? " compact" : "")}>
      <div className="repoSearchBar">
        <Search size={16} />
        <input
          ref={input}
          type="search"
          aria-label="Search repository"
          placeholder="Search matters, templates, counterparties, owners…"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") {
              e.preventDefault();
              setActive((n) => Math.min(rows.length - 1, n + 1));
            } else if (e.key === "ArrowUp") {
              e.preventDefault();
              setActive((n) => Math.max(0, n - 1));
            } else if (e.key === "Enter" && rows[active]) {
              e.preventDefault();
              openRow(rows[active]);
            }
          }}
        />
      </div>
      <div className="repoFacets" role="tablist" aria-label="Search facets">
        {FACETS.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={facet === key}
            onClick={() => setFacet(key)}
          >
            {label}
            {data?.counts?.[key === "all" ? "matters" : key] != null && key !== "all" && (
              <span>{data.counts[key]}</span>
            )}
          </button>
        ))}
      </div>
      <div className="repoFilters">
        <label>
          Expiry urgency
          <select aria-label="Expiry urgency" value={expiry} onChange={(e) => setExpiry(e.target.value)}>
            {EXPIRY.map(([value, label]) => <option key={value || "any"} value={value}>{label}</option>)}
          </select>
        </label>
        {(owner || counterparty) && (
          <button type="button" className="outline" onClick={() => { setOwner(""); setCounterparty(""); }}>
            Clear {owner || counterparty}
          </button>
        )}
      </div>
      {availableTags.length > 0 && (
        <div className="repoTags" aria-label="Custom tags">
          {availableTags.map(({ tag, count }) => (
            <button
              key={tag}
              type="button"
              aria-pressed={tags.includes(tag)}
              onClick={() => toggleTag(tag)}
            >
              {tag} · {count}
            </button>
          ))}
        </div>
      )}
      <div className="repoViews">
        <div className="repoViewList" aria-label="Saved views">
          {views.map((view) => (
            <span key={view.id} className="repoViewChip">
              <button type="button" onClick={() => applyView(view)}>{view.name}</button>
              {role !== "viewer" && (
                <button type="button" aria-label={`Delete ${view.name}`} onClick={() => deleteView(view.id)}>
                  <X size={12} />
                </button>
              )}
            </span>
          ))}
        </div>
        {role !== "viewer" && (
          <form className="repoSaveView" onSubmit={saveView}>
            <Bookmark size={14} />
            <input
              aria-label="Saved view name"
              placeholder="Save this view"
              value={viewName}
              onChange={(e) => setViewName(e.target.value)}
            />
            <button className="outline" disabled={!viewName.trim()}>Save view</button>
          </form>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      {!data && !error && <p role="status">Searching recorded workspace data…</p>}
      {data && pending && <p role="status">Updating recorded matches…</p>}
      {data && (
        <div className="repoResults" role="listbox" aria-label="Search results" aria-busy={pending}>
          <div className="clmSub">
            {data.total} result{data.total === 1 ? "" : "s"}
            {data.searchDate ? ` · ${data.searchDate}` : ""}
            {" · recorded workspace data only"}
          </div>
          {grouped.map((group) => (
            <section key={group.key}>
              {facet === "all" && <h3>{group.label}</h3>}
              {group.rows.map((row, index) => (
                <button
                  type="button"
                  role="option"
                  key={resultKey(row, index)}
                  className={"repoHit" + (rows[active] === row ? " active" : "")}
                  onClick={() => openRow(row)}
                >
                  <strong>{row.title}</strong>
                  <span>
                    {row.kind === "matter" && [row.counterparty, row.owner, row.expiryLabel, (row.tags || []).join(", ")].filter(Boolean).join(" · ")}
                    {row.kind === "template" && row.subtitle}
                    {row.kind === "counterparty" && `${row.matterCount} matter${row.matterCount === 1 ? "" : "s"}`}
                    {row.kind === "owner" && `${row.matterCount} matter${row.matterCount === 1 ? "" : "s"}`}
                  </span>
                  {row.kind !== "matter" && row.citation?.quote && <em>{row.citation.quote}</em>}
                </button>
              ))}
            </section>
          ))}
          {!rows.length && <p>No recorded matches.</p>}
        </div>
      )}
      {!compact && (
        <form className="repoQa" onSubmit={ask}>
          <div className="clmCardHead">
            <strong>Cross-contract cited Q&amp;A</strong>
            <span className="clmPill info">{data?.aiAvailable ? "Cited AI on" : "AI off · recorded text only"}</span>
          </div>
          <p className="clmSub">
            Answers quote recorded contract passages. When AI is off, unsupported questions abstain and no citation is invented.
          </p>
          <div className="clmInlineRow">
            <input
              aria-label="Ask a portfolio question"
              value={qa}
              onChange={(e) => setQa(e.target.value)}
              placeholder="Which active vendor contracts permit unilateral price increases above 5%?"
            />
            <button className="outline" disabled={busy || !qa.trim()}>Ask Portfolio</button>
          </div>
          {qaRes && (
            <div className="repoQaAnswer">
              <div>{qaRes.answer}</div>
              {qaRes.abstained && <span className="clmPill warning">Abstained</span>}
              <EvidenceGroups coverage={qaRes} matches={qaRes.citations}>
                {(cited) => cited.map((citation) => (
                  <button
                    type="button"
                    className="clmFeedRow"
                    key={`${citation.docId}-${citation.clauseId}-${citation.start}`}
                    onClick={() => openDoc(citation.docId, citation)}
                  >
                    <strong>{citation.title}</strong>
                    <span className="clmSub">{citation.quote}</span>
                  </button>
                ))}
              </EvidenceGroups>
            </div>
          )}
        </form>
      )}
    </div>
  );
}

export default function RepositorySearchDialog({ open, onClose }) {
  useEffect(() => {
    if (!open) return;
    const close = (e) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="repoScrim" onClick={onClose}>
      <div
        className="repoDialog"
        role="dialog"
        aria-modal="true"
        aria-label="Search repository"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="repoDialogHead">
          <strong>Search repository</strong>
          <kbd>⌘ K</kbd>
          <button type="button" className="outline" aria-label="Close search" onClick={onClose}>
            <X size={14} />
          </button>
        </div>
        <RepositorySearchPanel compact autoFocus onOpen={onClose} />
      </div>
    </div>
  );
}
