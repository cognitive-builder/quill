import { useEffect, useMemo, useRef, useState } from "react";
import {
  AlarmClock, ArrowDown, ArrowRight, ArrowUp, ArrowUpDown, ArrowUpRight,
  BookOpenCheck, Building2, CalendarClock, CheckCheck, ChevronDown, ChevronLeft,
  ChevronRight, CircleAlert, CircleDollarSign, Clock3, Download, FileCheck2,
  FilePenLine, Files, FileText, ListChecks, Plus, RefreshCw, Search,
  ShieldAlert, SlidersHorizontal, Upload, X,
} from "lucide-react";
import { useDesk } from "./ui.jsx";
import { csvWithPrivilege } from "../domain/privilege.js";
import { taskRoute } from "./navigation.js";
import {
  assignedTo, bands, focusLabels, label, matches, matchesApproval, matchesRenewal,
  playbookStats, records, sortDocs, sortKeys, stages, valueSourceLabel, workItems,
} from "./insights-data.js";
import "./insights.css";

const count = (n) => n.toLocaleString("en-US");
const qty = (n, noun) => `${count(n)} ${noun}${n === 1 ? "" : "s"}`;
const percent = (n, total) => total ? `${Math.round(100 * n / total)}%` : "—";
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: 0 });
const compact = new Intl.NumberFormat("en-US", {
  style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 2,
});
const money = (amount) => amount > 0 ? usd.format(amount) : "—";
const sum = (rows, key) => rows.reduce((total, row) => total + (row[key] || 0), 0);
const selectRows = (docs, filters) => docs.filter((d) => matches(d, filters));
const params = (obj) => Object.fromEntries(Object.entries(obj).filter(([, v]) => v));
const options = (docs, key, name) => [...new Map(docs.map((d) => [d[key], d[name] || d[key]]))]
  .sort((a, b) => a[1].localeCompare(b[1]));
const unavailable = "Data unavailable";

function dateLabel(iso, options = { month: "short", day: "numeric", year: "numeric" }) {
  return Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleDateString("en-US", { timeZone: "UTC", ...options })
    : "—";
}

function useInsights(withAnalytics = false) {
  const { doc, name } = useDesk();
  const [data, setData] = useState(null);
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load(path) {
      try {
        const res = await fetch(path, { signal: controller.signal });
        if (res.ok) return await res.json();
      } catch {
        // Each source fails independently. Never present missing data as zero.
      }
      return null;
    }
    async function refresh() {
      setData(null);
      const [portfolio, ob, analytics] = await Promise.all([
        load("/api/portfolio"),
        load("/api/v1/obligations"),
        withAnalytics && load("/api/v1/analytics/roi"),
      ]);
      const map = portfolio?.riskMap;
      if (controller.signal.aborted) return;
      if (!Array.isArray(map?.points)) return setData({ errors: ["contracts"] });
      const board = portfolio.horizon?.bottlenecks ?? (await load("/api/approvals/board"))?.columns;
      if (controller.signal.aborted) return;
      const columns = Array.isArray(board) ? board : null;
      const obligations = Array.isArray(ob?.obligations) ? ob.obligations : null;
      const heatmap = Array.isArray(analytics?.roi?.heatmap) ? analytics.roi.heatmap : null;
      const errors = [];
      if (!columns) errors.push("approvals");
      if (!obligations) errors.push("obligations");
      if (withAnalytics && !heatmap) errors.push("playbook statistics");
      setData({
        docs: records(map.points, columns, obligations), errors, heatmap, generatedAt: map.generatedAt,
      });
    }
    refresh();
    return () => controller.abort();
  }, [withAnalytics, attempt, name, doc?.id, doc?.revision]);
  return { data, refresh: () => retry((n) => n + 1) };
}

function Page({ title, caption, controls, data, refresh, children }) {
  return (
    <div className="insPage">
      <div className="insHeading">
        <div>
          <h1>{title}</h1>
          {caption && <p>{caption}</p>}
        </div>
        <div className="insTools">{controls}</div>
      </div>
      {!data && <div className="insPanel insMessage" role="status"><RefreshCw /> Loading {title.toLowerCase()}…</div>}
      {data?.errors.length > 0 && (
        <div className="insWarning" role="alert">
          <CircleAlert size={17} /> Couldn’t load {data.errors.join(", ")}.
          <button onClick={refresh}>Try again</button>
        </div>
      )}
      {data?.docs && children}
    </div>
  );
}

function Empty({ icon: Icon = Files, title, children }) {
  return (
    <div className="insEmpty">
      <Icon size={25} />
      <strong>{title}</strong>
      {children}
    </div>
  );
}

function Select({ title, value, choices, change, icon: Icon }) {
  const current = choices.find(([id]) => id === value);
  return (
    <label className={"insSelect" + (value ? " insSelected" : "")}>
      {Icon && <Icon size={16} />}
      <span aria-hidden="true">{current?.[1] || value || title}</span>
      <ChevronDown size={14} />
      <select aria-label={title} value={value || ""} onChange={(e) => change(e.target.value)}>
        <option value="">{title}</option>
        {value && !current && <option value={value}>{value}</option>}
        {choices.map(([id, text]) => <option key={id} value={id}>{text}</option>)}
      </select>
    </label>
  );
}

function Segments({ title, choices, value, change }) {
  return (
    <div className="insSegments" role="group" aria-label={title}>
      {choices.map(([id, text]) => (
        <button key={id} aria-pressed={id === value} onClick={() => change(id)}>{text}</button>
      ))}
    </div>
  );
}

function Metric({ icon: Icon, tone, title, number, note, onClick, pressed, exact }) {
  return (
    <button className="insPanel insMetric" aria-pressed={pressed} onClick={onClick} disabled={!onClick} title={exact}>
      <span className="insMetricLabel">
        <span className={`insIcon ins-${tone}`}><Icon /></span>
        {title}
        {pressed == null && <ArrowUpRight aria-hidden="true" />}
      </span>
      <strong>{number}</strong>
      <span className="insMeta">{note}</span>
    </button>
  );
}

function Overview({ docs, drill, errors }) {
  const n = docs.length;
  const active = selectRows(docs, { stage: "active" }).length;
  const valued = selectRows(docs, { value: "known" });
  const inferred = selectRows(valued, { value: "inferred" }).length;
  const total = sum(valued, "value");
  const scored = docs.filter((d) => d.risk !== "unscored").length;
  const high = selectRows(docs, { risk: "high" }).length;
  const pending = selectRows(docs, { focus: "pending" });
  const missing = errors.includes("approvals");
  return (
    <div className="insMetrics">
      <Metric icon={Files} tone="blue" title="Total contracts" number={count(n)}
        note={`${count(active)} of ${count(n)} active`} onClick={() => drill()} />
      <Metric icon={CircleDollarSign} tone="teal" title="Portfolio value" exact={money(total)}
        number={total ? compact.format(total) : "—"}
        note={valued.length ? `${valued.length} of ${n} valued · ${inferred} inferred` : "No values available"}
        onClick={() => drill({ value: "known" })} />
      <Metric icon={ShieldAlert} tone="red" title="High risk" number={scored ? count(high) : "—"}
        note={scored ? `${percent(high, scored)} of ${count(scored)} scored · 65+` : "No risk scores"}
        onClick={() => drill({ risk: "high" })} />
      <Metric icon={Clock3} tone="amber" title="Contracts pending approval" number={missing ? "—" : count(pending.length)}
        note={missing ? unavailable : `${pending.length} of ${qty(n, "contract")}`}
        onClick={missing ? undefined : () => drill({ focus: "pending" })} />
    </div>
  );
}

function Volume({ docs, drill }) {
  const [by, setBy] = useState("stage");
  const groups = by === "stage"
    ? stages.filter((s, i) => i < 6 || docs.some((d) => d.stage === s)).map((s) => [s, label(s)])
    : options(docs, "unit", "buName");
  const rows = groups.map(([key, title]) => ({
    key, title, n: selectRows(docs, { [by]: key }).length,
  }));
  if (by === "bu") rows.sort((a, b) => b.n - a.n);
  const max = Math.max(1, ...rows.map((r) => r.n));
  return (
    <section className="insPanel insChart">
      <div className="insPanelHead">
        <h2>Contract volume</h2>
        <Segments title="Group volume by" value={by} change={setBy}
          choices={[["stage", "Stage"], ["bu", "Business unit"]]} />
      </div>
      <div className="insBars">
        {rows.map(({ key, title, n }) => (
          <button key={key} onClick={() => drill({ [by]: key })} title={`${title} · ${qty(n, "contract")}`}>
            <span>{title}</span>
            <svg className="insTrack" viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true">
              <rect width="100" height="12" fill="#f0f3f9" />
              <rect width={100 * n / max} height="12" rx="0.9" fill="#4972e3" />
            </svg>
            <strong>{count(n)}</strong>
            <span className="insMeta">{percent(n, docs.length)}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

function Risk({ docs, drill }) {
  const rows = bands.map((band) => ({ ...band, n: selectRows(docs, { risk: band.id }).length }))
    .filter((r) => r.id !== "unscored" || r.n);
  const [highlight, setHighlight] = useState("");
  const segmented = rows.filter((r) => r.n).length > 1;
  let start = 0;
  return (
    <section className="insPanel insChart">
      <div className="insPanelHead"><h2>Risk distribution</h2><span className="insMeta">Score / 100</span></div>
      <div className="insRiskBody">
        <button className="insDonut" onClick={() => drill()} aria-label={`View all ${qty(docs.length, "contract")}`}>
          <svg viewBox="0 0 160 160" aria-hidden="true">
            {rows.map(({ id, n, color }) => {
              const share = 100 * n / docs.length, offset = start;
              start += share;
              const gap = segmented ? Math.min(0.75, share / 3) : 0;
              return n > 0 && (
                <circle key={id} cx="80" cy="80" r="66" pathLength="100" transform="rotate(-90 80 80)"
                  fill="none" stroke={color} strokeWidth="19" strokeDasharray={`${share - gap} 100`}
                  strokeDashoffset={-offset} opacity={highlight && highlight !== id ? 0.35 : 1} />
              );
            })}
          </svg>
          <span><strong>{count(docs.length)}</strong>Contracts</span>
        </button>
        <div className="insLegend">
          {rows.map(({ id, n, color, label, range }) => (
            <button key={id} onClick={() => drill({ risk: id })}
              onMouseEnter={() => setHighlight(id)} onMouseLeave={() => setHighlight("")}
              onFocus={() => setHighlight(id)} onBlur={() => setHighlight("")}>
              <i style={{ background: color }} />
              <span>{label}<small>{range}</small></span>
              <strong>{count(n)}</strong>
              <span className="insMeta">{percent(n, docs.length)}</span>
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

function DetailCard({ icon: Icon, tone, title, children, missing }) {
  return (
    <section className="insPanel insDetail">
      <div className="insPanelHead">
        <h2><Icon className={"ins-" + tone} size={18} />{title}</h2>
      </div>
      {missing ? <p className="insMeta">{unavailable}</p> : children}
    </section>
  );
}

function Bottlenecks({ docs, drill, errors }) {
  const all = docs.flatMap((d) => d.approvals);
  const groups = options(all, "role", "label").map(([id, title]) => {
    const steps = all.filter((a) => a.role === id);
    const filters = { focus: "approvals", approver: id };
    return {
      id, title, filters, n: selectRows(docs, filters).length,
      late: steps.filter((a) => a.overdue).length,
      wait: Math.max(...steps.map((a) => a.waitingDays || 0)),
    };
  }).sort((a, b) => b.late - a.late || b.wait - a.wait || b.n - a.n);
  const late = selectRows(docs, { focus: "overdue" }).length;
  return (
    <DetailCard title="Approval bottlenecks" icon={FileCheck2} tone="blue" missing={errors.includes("approvals")}>
      {!all.length ? <p className="insMeta">No open approval steps.</p> : (
        <>
          <button className="insLead" onClick={() => drill({ focus: "approvals" })}>
            <strong>{selectRows(docs, { focus: "approvals" }).length}</strong>
            of {qty(docs.length, "contract")} with open steps <ArrowUpRight />
          </button>
          <div className="insList">
            {groups.map((g) => (
              <button key={g.id} onClick={() => drill(g.filters)}>
                <span>{g.title}<small>Oldest request · {g.wait < 1 ? "Under a day" : `${g.wait}d`}</small></span>
                <b>{g.n}</b><ChevronRight />
              </button>
            ))}
          </div>
          <button className="insLink" onClick={() => drill({ focus: "overdue" })}>
            {qty(late, "contract")} past SLA <ArrowRight />
          </button>
        </>
      )}
    </DetailCard>
  );
}

function Renewals({ docs, drill, errors }) {
  const open = selectRows(docs, { focus: "renewals" });
  const renewals = open.flatMap((d) => d.renewals);
  const months = [...new Set(renewals.map((r) => r.renewalDate?.slice(0, 7)).filter(Boolean))].sort();
  const valued = renewals.filter((r) => r.contractValueUsd > 0);
  const total = sum(valued, "contractValueUsd");
  const auto = selectRows(open, { focus: "auto" }).length;
  return (
    <DetailCard title="Renewal commitments" icon={CalendarClock} tone="teal" missing={errors.includes("obligations")}>
      {!open.length ? <p className="insMeta">No open renewals recorded.</p> : (
        <>
          <button className="insLead" title={money(total)} onClick={() => drill({ focus: "renewals" })}>
            <strong>{total ? compact.format(total) : "—"}</strong>
            {valued.length} of {qty(renewals.length, "renewal")} valued <ArrowUpRight />
          </button>
          <div className="insList">
            {months.map((month) => {
              const filters = { month, focus: "renewals" };
              const slice = renewals.filter((r) => matchesRenewal(r, filters));
              const amount = sum(slice, "contractValueUsd");
              return (
                <button key={month} onClick={() => drill(filters)}>
                  <span>{dateLabel(month + "-01", { month: "long", year: "numeric" })}
                    <small>{qty(selectRows(open, filters).length, "contract")}</small>
                  </span>
                  <b title={money(amount)}>{amount ? compact.format(amount) : "—"}</b><ChevronRight />
                </button>
              );
            })}
          </div>
          <button className="insLink" onClick={() => drill({ focus: "auto" })}>
            Auto-renewal · {auto} of {qty(open.length, "contract")} <ArrowRight />
          </button>
        </>
      )}
    </DetailCard>
  );
}

function Playbook({ docs, drill, heatmap }) {
  const { route, navigate } = useDesk();
  const { total, within, families } = playbookStats(heatmap, route.bu);
  const expanded = route.detail === "playbook";
  const n = selectRows(docs, { focus: "walkaway" }).length;
  return (
    <DetailCard title="Playbook alignment" icon={BookOpenCheck} tone="violet" missing={!heatmap}>
      {!total ? <p className="insMeta">No scored clauses in tracked families.</p> : (
        <>
          <button className="insLead" aria-expanded={expanded}
            onClick={() => navigate("dashboard", params({ bu: route.bu, detail: expanded ? "" : "playbook" }))}>
            <strong>{percent(within, total)}</strong>
            {within} of {qty(total, "clause")} within policy <ChevronDown />
          </button>
          <div className="insProgress"><span style={{ width: `${within / total * 100}%` }} /></div>
          <p className="insMeta">Standard or first fallback across {families.length} scored clause {families.length === 1 ? "family" : "families"}.</p>
          {expanded && (
            <div className="insFamilies">
              <b>Clause family</b><b>Within policy</b>
              {families.map((f) => (
                <div key={f.id}><span>{label(f.id)}</span><span>{f.total - f.deviations} / {f.total}</span></div>
              ))}
            </div>
          )}
        </>
      )}
      <button className="insLink" onClick={() => drill({ focus: "walkaway" })}>
        Walk-away terms · {n} of {qty(docs.length, "contract")} <ArrowRight />
      </button>
    </DetailCard>
  );
}

export function Dashboard() {
  const { route, navigate } = useDesk();
  const { data, refresh } = useInsights(true);
  const bu = route.bu;
  const all = data?.docs || [];
  const docs = selectRows(all, { bu });
  const drill = (filters) => navigate("contracts", params({ bu, ...filters }));
  const props = { docs, drill, errors: data?.errors };
  return (
    <Page title="Dashboard" data={data} refresh={refresh}
      caption={`Portfolio overview${data?.generatedAt ? ` · ${dateLabel(data.generatedAt)}` : ""}`}
      controls={
        <>
          <Select title="All business units" icon={Building2} value={bu}
            choices={options(all, "unit", "buName")} change={(bu) => navigate("dashboard", params({ bu }))} />
          <button className="insBtn" aria-label="Refresh dashboard" title="Refresh dashboard" onClick={refresh}><RefreshCw /></button>
        </>
      }>
      {!docs.length ? (
        <div className="insPanel">
          <Empty title={bu ? "No contracts in this business unit" : "No contracts yet"}>
            <button className="insLink" onClick={() => navigate(bu ? "dashboard" : "contracts")}>
              {bu ? "Show all business units" : "Go to contracts"} <ArrowRight />
            </button>
          </Empty>
        </div>
      ) : (
        <>
          <Overview {...props} />
          <div className="insCharts"><Volume {...props} /><Risk {...props} /></div>
          <div className="insDetails">
            <Bottlenecks {...props} /><Renewals {...props} /><Playbook {...props} heatmap={data?.heatmap} />
          </div>
        </>
      )}
    </Page>
  );
}

const pageSize = 15;
const quickFilters = ["", "changes", "pending", "renewals"];
const moreKeys = ["owner", "vendor", "value", "approver", "month"];
const filterKeys = ["q", "stage", "bu", "risk", "focus", ...moreKeys];
const missingSource = ({ focus, approver, month }, errors) =>
  (errors.includes("approvals") && (approver || ["pending", "overdue", "approvals"].includes(focus))) ||
  (errors.includes("obligations") && (month || ["auto", "renewals", "obligations"].includes(focus)));

function exportCsv(docs) {
  const cells = [
    ["Contract", "Matter", "Vendor", "Business unit", "Owner", "Stage", "Risk / 100", "Value (USD)", "Value source", "Updated"],
    ...docs.map((d) => [
      d.title, d.matter, d.vendorName, d.buName, d.owner, label(d.stage),
      d.overallRiskScore, d.value, valueSourceLabel(d.contractValueSource), d.updatedAt,
    ]),
  ];
  function quote(value) {
    const text = String(value ?? "").replaceAll('"', '""');
    return `"${/^\s*[=+\-@]/.test(text) ? "'" : ""}${text}"`;
  }
  const csv = csvWithPrivilege(cells.map((row) => row.map(quote).join(",")).join("\r\n"));
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob(["\uFEFF", csv], { type: "text/csv;charset=utf-8" }));
  link.download = "quill-contracts.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function Tabs({ choices, value, change, title }) {
  return (
    <div className="insTabs" role="group" aria-label={title}>
      {choices.map(([id, text, number]) => (
        <button key={id} aria-pressed={value === id} disabled={number == null} onClick={() => change(id)}>
          {text}<span>{number ?? "—"}</span>
        </button>
      ))}
    </div>
  );
}

function Filters({ docs, filters, update, clear }) {
  const { route } = useDesk();
  const search = useRef(null);
  const [more, setMore] = useState(false);
  const extra = moreKeys.some((key) => filters[key]) || !quickFilters.includes(filters.focus || "");
  const choices = {
    stage: ["All stages", stages.map((s) => [s, label(s)])],
    bu: ["All business units", options(docs, "unit", "buName")],
    risk: ["All risk levels", bands.map((b) => [b.id, b.label])],
    owner: ["All owners", [...new Set(docs.map((d) => d.owner || "Unassigned"))].sort().map((o) => [o, o])],
    vendor: ["All vendors", options(docs, "vendor", "vendorName").map(([id, name]) => [id, id === "unassigned" ? "No vendor" : name])],
    value: ["Any value", [
      ["known", "Value available"], ["metadata", "Recorded value"], ["inferred", "Inferred value"], ["unknown", "Value missing"],
    ]],
    focus: ["All activity", Object.entries(focusLabels)],
    approver: ["All approvers", options(docs.flatMap((d) => d.approvals), "role", "label")],
    month: ["All renewal months", [...new Set(docs.flatMap((d) => d.renewals.map((r) => r.renewalDate?.slice(0, 7))))]
      .filter(Boolean).sort().map((m) => [m, dateLabel(m + "-01", { month: "long", year: "numeric" })])],
  };
  function select(key) {
    const [title, list] = choices[key];
    return (
      <Select key={key} title={title} choices={list} value={filters[key]}
        change={(v) => update(key === "focus" ? { focus: v, month: "", approver: "" } : { [key]: v })} />
    );
  }
  useEffect(() => {
    if (route.search === "1") search.current?.focus();
  }, [route]);
  return (
    <>
      <div className="insFilters">
        <div className="insSearch">
          <Search size={17} />
          <input type="search" ref={search} aria-label="Search contracts, vendors, business units or owners"
            placeholder="Search contracts, vendors, owners…" value={filters.q || ""}
            onChange={(e) => update({ q: e.target.value }, true)} />
        </div>
        {["stage", "bu", "risk"].map(select)}
        <button className={"insBtn" + (extra ? " insSelected" : "")}
          onClick={() => setMore(!more)} aria-expanded={more}><SlidersHorizontal />Filters</button>
        {Object.keys(filters).length > 0 && <button className="insLink" onClick={clear}>Clear all</button>}
      </div>
      {more && <div className="insFilters insMore">{[...moreKeys, "focus"].map(select)}</div>}
      {!more && extra && (
        <div className="insChips">
          {[...moreKeys, "focus"].map((key) => {
            if (!filters[key] || (key === "focus" && quickFilters.includes(filters.focus))) return null;
            const name = choices[key][1].find(([id]) => id === filters[key])?.[1] || filters[key];
            return (
              <button key={key} aria-label={`Remove ${name} filter`} onClick={() => update({ [key]: "" })}>
                {key === "month" && "Renewals · "}{name}<X />
              </button>
            );
          })}
        </div>
      )}
    </>
  );
}

function Owner({ name }) {
  const initials = name?.trim().split(/\s+/).slice(0, 2).map((part) => part[0]).join("").toUpperCase();
  return (
    <span className="insOwner">
      {initials && <span aria-hidden="true">{initials}</span>}
      <span>{name || "Unassigned"}</span>
    </span>
  );
}

function Score({ doc }) {
  return (
    <span className={"insScore ins-" + doc.risk}>
      {doc.risk === "unscored" ? "Unscored" : `${label(doc.risk)} ${doc.overallRiskScore}`}
    </span>
  );
}

function MatchDetail({ doc, route }) {
  const { focus, approver, month } = route;
  if (focus === "walkaway") return <small>{qty(doc.walkAwayCount, "walk-away clause")}</small>;
  if (focus === "hidden") return <small>{qty(doc.hiddenRedlineCount, "hidden redline")}</small>;
  if (focus === "changes") return <small>{qty(doc.openChangeCount, "open change")}</small>;
  if (focus === "obligations") return <small>{qty(doc.obligations.length, "open obligation")}</small>;
  if (month || ["renewals", "auto"].includes(focus)) {
    const renewal = doc.renewals.find((r) => matchesRenewal(r, route));
    return renewal && <small>Notice by {dateLabel(renewal.dueDate)} · Renewal {dateLabel(renewal.renewalDate)}</small>;
  }
  if (approver || ["approvals", "overdue", "pending"].includes(focus)) {
    const steps = doc.approvals.filter((s) => matchesApproval(s, route));
    return <small>{steps.map((s) => s.label + (s.overdue ? " (overdue)" : "")).join(" · ")}</small>;
  }
  return null;
}

function ContractsTable({ rows, sort, direction, update }) {
  const { openDoc, route, navigate } = useDesk();
  function open(doc) {
    const id = doc.docId;
    if (route.focus === "hidden") return navigate(...taskRoute("hidden_redline", id, doc.hiddenIssueId));
    if (route.approver || ["approvals", "overdue", "pending"].includes(route.focus)) {
      const matches = doc.approvals.filter((s) => matchesApproval(s, route));
      return navigate(...taskRoute("approval", id, matches.length === 1 ? matches[0].stepId : undefined));
    }
    if (route.month || ["renewals", "auto"].includes(route.focus)) {
      const renewal = doc.renewals.find((o) => matchesRenewal(o, route));
      return navigate(...taskRoute("obligation", id, renewal?.id));
    }
    if (route.focus === "obligations") return navigate("obligations", { id, filter: "matter" });
    openDoc(id);
  }
  const sortBy = (next) => {
    const desc = next === sort ? direction === "asc" : ["value", "updatedAt", "overallRiskScore"].includes(next);
    update({ sort: next, dir: desc ? "desc" : "asc" });
  };
  const lastPage = Math.max(1, Math.ceil(rows.length / pageSize));
  const page = Math.min(Math.max(1, parseInt(route.page, 10) || 1), lastPage);
  const start = (page - 1) * pageSize;
  const Direction = direction === "asc" ? ArrowUp : ArrowDown;
  const table = useRef(null);
  function go(page) {
    update({ page: String(page) });
    table.current.scrollIntoView({ block: "start" });
  }
  return (
    <>
      <div className="insSmallSort">
        <span>Sort by</span>
        <Select title="Sort contracts" choices={Object.entries(sortKeys)} value={sort} change={sortBy} />
        <button className="insBtn" aria-label="Reverse sort order" onClick={() => sortBy(sort)}><Direction /></button>
      </div>
      <table className="insTable" aria-label="Contract repository" ref={table}>
        <thead>
          <tr>
            {Object.entries(sortKeys).map(([key, title]) => {
              const active = key === sort;
              return (
                <th key={key} scope="col" aria-sort={active ? direction === "asc" ? "ascending" : "descending" : undefined}>
                  <button onClick={() => sortBy(key)}>{title}{active ? <Direction /> : <ArrowUpDown />}</button>
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.slice(start, start + pageSize).map((d) => (
            <tr key={d.docId} onClick={() => open(d)}>
              <td>
                <button className="insDoc" title={d.title} aria-label={`Open ${d.title}`}>
                  <span className="insIcon ins-blue"><FileText /></span>
                  <span>
                    <strong>{d.title}</strong>
                    <small>{d.vendorName || d.vendorId || "No vendor"}{d.vendorSource === "inferred" && " · Inferred"}</small>
                    {d.uncapped && <small>Review unlimited liability wording</small>}
                    <MatchDetail doc={d} route={route} />
                  </span>
                </button>
              </td>
              <td>{d.buName}</td>
              <td><Owner name={d.owner} /></td>
              <td><span className={"insBadge ins-" + d.stage}>{label(d.stage)}</span></td>
              <td><Score doc={d} /></td>
              <td title={d.value == null ? "Value unknown" : money(d.value)}>
                {money(d.value)}
                {d.contractValueSource && <small>{valueSourceLabel(d.contractValueSource)}</small>}
              </td>
              <td>{dateLabel(d.updatedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="insPager">
        <span role="status">{start + 1}–{Math.min(start + pageSize, rows.length)} of {qty(rows.length, "contract")}</span>
        {lastPage > 1 && (
          <div className="insTools">
            <button className="insBtn" aria-label="Previous page" disabled={page === 1} onClick={() => go(page - 1)}><ChevronLeft /></button>
            {page} / {lastPage}
            <button className="insBtn" aria-label="Next page" disabled={page === lastPage} onClick={() => go(page + 1)}><ChevronRight /></button>
          </div>
        )}
      </div>
    </>
  );
}

export function Contracts() {
  const { route, navigate, role, upload, act } = useDesk();
  const { data, refresh } = useInsights();
  const [busy, setBusy] = useState(false);
  const docs = data?.docs || [];
  const filters = params(Object.fromEntries(filterKeys.map((k) => [k, route[k]])));
  const sort = Object.hasOwn(sortKeys, route.sort) ? route.sort : "updatedAt";
  const direction = route.dir === "asc" ? "asc" : "desc";
  const update = (patch, replace = false) =>
    navigate("contracts", params({ ...filters, sort: route.sort, dir: route.dir, ...patch }), { replace });
  const clear = () => navigate("contracts");
  const scope = selectRows(docs, { ...filters, focus: "", month: "", approver: "" });
  const limited = scope.length !== docs.length;
  const rows = sortDocs(selectRows(scope, filters), sort, direction);
  const tabs = quickFilters.map((focus) => [
    focus, focusLabels[focus] || (limited ? "All matching" : "All contracts"),
    missingSource({ focus }, data?.errors || []) ? null : selectRows(scope, { focus }).length,
  ]);
  async function sample() {
    setBusy(true);
    try {
      await act({ type: "sample" });
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page title="Contracts" data={data} refresh={refresh}
      caption={data?.docs && (limited
        ? `Activity counts reflect the filtered contracts · ${scope.length} of ${docs.length}`
        : `${qty(docs.length, "contract")} in your repository`)}
      controls={role !== "viewer" && (
        <>
          <button className="insBtn" disabled={busy} onClick={sample}><Plus />Fresh sample</button>
          <button className="insBtn insPrimary" onClick={upload}><Upload />Upload contract</button>
        </>
      )}>
      <section className="insPanel insRepository">
        <div className="insNav">
          <Tabs title="Contract activity" value={filters.focus || ""} choices={tabs}
            change={(focus) => update({ focus, month: "", approver: "" })} />
          {role !== "viewer" && (
            <button className="insLink" disabled={!rows.length} onClick={() => exportCsv(rows)}>
              <Download />Export CSV
            </button>
          )}
        </div>
        <Filters docs={docs} filters={filters} update={update} clear={clear} />
        {missingSource(filters, data?.errors || []) ? (
          <Empty title="Filtered results unavailable"><button className="insLink" onClick={clear}>Clear filters</button></Empty>
        ) : !rows.length ? (
          <Empty title={docs.length ? "No contracts match these filters" : "No contracts in this repository"}>
            {docs.length ? <button className="insLink" onClick={clear}>Clear filters</button>
              : role !== "viewer" && <button className="insLink" onClick={() => navigate("intake")}>Start a contract <ArrowRight /></button>}
          </Empty>
        ) : (
          <ContractsTable rows={rows} sort={sort} direction={direction} update={update} />
        )}
      </section>
    </Page>
  );
}

const workTypes = {
  assignment: { title: "Assignments", icon: FilePenLine, tone: "blue", link: "Review" },
  approval: { title: "Approvals", icon: CheckCheck, tone: "violet", link: "Decision" },
  obligation: { title: "Obligations", icon: CalendarClock, tone: "teal", link: "Obligation" },
};
const workFilters = [
  ["", "Open items", ListChecks, "blue", () => true],
  ["overdue", "Overdue", AlarmClock, "red", (item) => item.overdue],
  ["soon", "Due soon", CalendarClock, "amber", (item) => item.soon],
  ["risk", "High risk", ShieldAlert, "violet", (item) => item.doc.risk === "high"],
];

function WorkRow({ item }) {
  const { navigate } = useDesk();
  const { type, doc, title, owner, due, overdue, soon, days } = item;
  const { icon: Icon, tone, link } = workTypes[type];
  const dueLabel = overdue ? (due ? "Overdue" : "Past SLA") : days === 0 ? "Due today" :
    days === 1 ? "Due tomorrow" : soon ? `Due in ${days} days` : due ? "Due" : item.undatedLabel || label(doc.stage);
  function open() {
    navigate(...item.target);
  }
  return (
    <li className="insTask">
      <button className="insDoc" onClick={open} title={doc.title}>
        <span className={`insIcon ins-${tone}`}><Icon /></span>
        <span><strong>{doc.title}</strong><small>{title}</small></span>
      </button>
      <Owner name={owner} />
      <Score doc={doc} />
      <span className={"insDeadline" + (overdue ? " ins-red" : soon ? " ins-amber" : "")}>
        {dueLabel}{due && <small>{dateLabel(due)}</small>}
      </span>
      <button className="insLink" onClick={open} aria-label={type === "obligation" ? `${link}: ${doc.title} · ${title}` : `${link}: ${doc.title}`}>{link} <ArrowRight /></button>
    </li>
  );
}

export function MyWork() {
  const { name, username, route, navigate } = useDesk();
  const { data, refresh } = useInsights();
  const all = useMemo(() => workItems(data?.docs || []), [data]);
  const mine = assignedTo(all, name, username);
  const scope = route.scope === "all" ? "all" : "me";
  const type = Object.hasOwn(workTypes, route.type) ? route.type : "";
  const [when, , , , predicate] = workFilters.find(([id]) => id === route.when) || workFilters[0];
  const group = (scope === "me" ? mine : all).filter((i) => !route.stage || i.doc.stage === route.stage);
  const filtered = group.filter(predicate);
  const rows = filtered.filter((item) => !type || item.type === type);
  const update = (patch) => navigate("work", params({ scope, when, type, stage: route.stage, ...patch }));
  const tabs = [
    ["", "All items", filtered.length],
    ...Object.entries(workTypes).map(([id, { title }]) => [
      id, title, data?.errors.includes(id + "s") ? null : filtered.filter((item) => item.type === id).length,
    ]),
  ];
  const notes = [
    `Across ${qty(new Set(group.map((item) => item.doc.docId)).size, "contract")}`,
    "Past due or outside SLA", "Today through 7 days", "Contract score of 65+",
  ];
  return (
    <Page title="My Work" data={data} refresh={refresh}
      caption="Prioritized by deadlines, review flags and contract risk"
      controls={
        <Segments title="Work scope" value={scope}
          choices={[["me", `Assigned to me${data?.docs ? ` · ${mine.length}` : ""}`],
            ["all", `All work${data?.docs ? ` · ${all.length}` : ""}`]]}
          change={(scope) => navigate("work", { scope })} />
      }>
      {route.stage && (
        <div className="insChips">
          <button onClick={() => update({ stage: "" })}>{label(route.stage)} <X /></button>
        </div>
      )}
      <div className="insMetrics">
        {workFilters.map(([id, title, Icon, tone, test], i) => (
          <Metric key={id} icon={Icon} tone={tone} title={title} number={count(group.filter(test).length)}
            note={notes[i]} pressed={id === when} onClick={() => update({ when: id, type: "" })} />
        ))}
      </div>
      <section className="insPanel">
        <div className="insNav">
          <Tabs title="Item type" value={type} choices={tabs} change={(type) => update({ type })} />
          <button className="insLink" onClick={refresh}><RefreshCw />Refresh</button>
        </div>
        {rows.length ? (
          <ol className="insQueue" aria-label="Priority queue">
            {rows.map((item) => <WorkRow key={`${item.doc.docId}:${item.type}:${item.id}`} item={item} />)}
          </ol>
        ) : (
          <Empty icon={CheckCheck} title={data?.errors.length ? "No matches in available data" :
            when || type || route.stage ? "No items match these filters" :
            scope === "me" ? "No open items assigned to you" : "No open work"}>
            {when || type || route.stage ? (
              <button className="insLink" onClick={() => navigate("work", { scope })}>Clear filters</button>
            ) : scope === "me" ? (
              <button className="insLink" onClick={() => navigate("work", { scope: "all" })}>See all work <ArrowRight /></button>
            ) : (
              <button className="insLink" onClick={() => navigate("contracts")}>Go to contracts <ArrowRight /></button>
            )}
          </Empty>
        )}
      </section>
    </Page>
  );
}
