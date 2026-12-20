import { useEffect, useState } from "react";
import {
  ArrowRight,
  BookOpen,
  Building2,
  CalendarClock,
  ChartNoAxesCombined,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  ClipboardList,
  Feather,
  FileInput,
  Files,
  FileText,
  FileUp,
  GitCompareArrows,
  House,
  LayoutDashboard,
  ListChecks,
  Menu,
  Network,
  PanelLeft,
  PanelRightOpen,
  PenLine,
  Plus,
  Search,
  Settings2,
  Sparkles,
  TrendingUp,
  Users,
  X,
} from "lucide-react";
import { Avatar, Icon, response, useDesk } from "./ui.jsx";
import { assistantMatter, locationFor, pageParams, reviewMatter, taskRoute } from "./navigation.js";
import { accountLabel, homePriorities, matterReference, records, workItems } from "./insights-data.js";
import { Contracts, Dashboard, MyWork } from "./insights.jsx";
import Assistant from "./assistant.jsx";
import NotificationBell from "./notifications.jsx";
import MatterAccess from "./matter-access.jsx";
import Portfolio from "./portfolio.jsx";
import Operations from "./operations.jsx";
import Governance from "./governance.jsx";
import Intake from "./intake.jsx";
import { approverLabel, LADDER_RUNGS } from "../domain/playbook.js";

const groups = [
  [
    "Workspace",
    [
      ["home", "Home", House, Home],
      ["dashboard", "Dashboard", LayoutDashboard, Dashboard],
      ["assistant", "Ask Quill", Sparkles, Assistant],
      ["work", "My Work", ListChecks, MyWork],
    ],
  ],
  [
    "Contracts",
    [
      ["contracts", "Contracts", Files, Contracts],
      ["review", "Review Desk", PenLine],
      ["intake", "Intake", FileInput, Intake],
      ["approvals", "Approvals", CheckCheck, Governance],
      ["vendors", "Vendors", Building2, Governance],
    ],
  ],
  [
    "Operations",
    [
      ["playbooks", "Playbooks", BookOpen, Playbooks],
      ["workflows", "Workflows", Network, Intake],
      ["portfolio", "Portfolio", TrendingUp, Portfolio],
      ["obligations", "Obligations", CalendarClock, Operations],
      ["reports", "Reports", ChartNoAxesCombined, Operations],
      ["admin", "Administration", Settings2, Administration],
    ],
  ],
];
const pages = groups.flatMap(([, items]) => items);
const date = (value, options = { month: "short", day: "numeric" }) =>
  new Date(value).toLocaleDateString("en-US", {
    timeZone: "America/New_York",
    ...options,
  });
const words = (value) => value?.replaceAll("_", " ");

export function Sidebar({ compact = false }) {
  const {
    name, username, doc, role, protectedMode, route, navOpen, setNavOpen, navigate, manageAccess, show, ask, assistantOpen,
    lastReviewId,
  } = useDesk();
  function item([key, label, I]) {
    const active = route.view === key;
    const deskId = reviewMatter(route, lastReviewId);
    const params = key === "assistant" ? { id: assistantMatter(route) }
      : key === "review" ? { id: deskId }
      : pageParams(key, route.id);
    return (
      <a
        key={key}
        title={key === "assistant" ? "Ask Quill · Full page" : label}
        aria-label={label}
        aria-current={active ? "page" : undefined}
        href={key === "review" && !deskId ? locationFor("contracts") : locationFor(key, params)}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
          e.preventDefault();
          if (key === "review" && !deskId) navigate("contracts");
          else navigate(key, params);
        }}
      >
        <I size={18} />
        {(!compact || navOpen) && label}
      </a>
    );
  }
  return (
    <>
      {navOpen && (
        <button className="wsScrim" aria-label="Close navigation" onClick={() => setNavOpen(false)} />
      )}
      <nav
        aria-label="Main"
        className={`wsSidebar${compact && !navOpen ? " wsRail" : ""}${navOpen ? " wsOpen" : ""}`}
      >
        <div className="wsLogo">
          <button
            title={compact ? "Expand navigation" : "Quill Home"}
            onClick={() => (compact ? setNavOpen(!navOpen) : navigate("home"))}
          >
            <span>
              <Feather size={24} />
            </span>
            {(!compact || navOpen) && "Quill"}
          </button>
          {navOpen && <Icon label="Collapse" icon={X} onClick={() => setNavOpen(false)} />}
        </div>
        {compact && !navOpen ? (
          <>
            <Icon label="Workspace navigation" icon={PanelLeft} onClick={() => setNavOpen(true)} />
            {pages
              .filter(([key]) =>
                ["home", "contracts", "review", "approvals", "playbooks", "portfolio"].includes(key),
              )
              .map(item)}
            <Icon
              label="Negotiation rounds"
              icon={GitCompareArrows}
              onClick={() => show({ type: "rounds" })}
            />
            <Icon
              label="Ask Quill panel"
              icon={Sparkles}
              aria-expanded={assistantOpen}
              aria-controls={assistantOpen ? "ask-quill-panel" : undefined}
              onClick={ask}
            />
          </>
        ) : (
          groups.map(([title, items]) => (
            <section key={title}>
              <div className="wsGroup">{title}</div>
              {items.map(item)}
            </section>
          ))
        )}
        <button className="wsProfile" title="Workspace access" onClick={manageAccess}>
          <Avatar name={name} />
          {(!compact || navOpen) && (
            <span>
              <b>{name}</b>
              <small>{protectedMode ? `@${username} · ${role}` : "Local demo"}</small>
            </span>
          )}
        </button>
      </nav>
    </>
  );
}

export function Workspace() {
  const { route, navigate, setNavOpen, ask, assistantOpen } = useDesk();
  const [, label, , Page] = pages.find(([key]) => key === route.view) || ["", "Page not found"];
  const ownTitle = ["home", "dashboard", "contracts", "work"].includes(route.view);
  useEffect(() => {
    document.title = `${label} · Quill`;
    document.querySelector(".wsScroll")?.scrollTo(0, 0);
  }, [label]);
  return (
    <div className="ws">
      <Sidebar />
      <div className="wsMain">
        <div className="wsTop">
          <Icon
            className="wsMenuBtn"
            icon={Menu}
            label="Workspace navigation"
            onClick={() => setNavOpen(true)}
          />
          <div className="wsCrumbs">
            <button onClick={() => navigate("home")}>Workspace</button>
            <ChevronRight size={14} />
            <b>{label}</b>
          </div>
          <div className="push" />
          <button
            className="wsSearch"
            aria-label="Search contracts"
            onClick={() => navigate("contracts", { search: "1" })}
          >
            <Search />
            <span>Search contracts</span>
            <kbd>⌘ K</kbd>
          </button>
          {route.view !== "assistant" && (
            <button
              className="wsAsk"
              aria-label="Ask Quill panel"
              title={assistantOpen ? "Close Ask Quill" : "Open Ask Quill in a side panel"}
              aria-expanded={assistantOpen}
              aria-controls={assistantOpen ? "ask-quill-panel" : undefined}
              onClick={ask}
            >
              <PanelRightOpen />
              Ask Quill
            </button>
          )}
          <NotificationBell />
        </div>
        <div className="wsBody">
          <div className="wsScroll">
            <main className="wsContent">
              {!ownTitle && <h1>{label}</h1>}
              {Page ? (
                <Page key={route.view} />
              ) : (
                <button className="outline" onClick={() => navigate("home")}>
                  Return home
                </button>
              )}
            </main>
          </div>
          {route.view !== "assistant" && assistantOpen && <Assistant panel />}
        </div>
      </div>
    </div>
  );
}

function useResources(...urls) {
  const [state, set] = useState({});
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    set({});
    Promise.all(urls.map((url) => response(url, { signal: controller.signal })))
      .then((data) => {
        if (!controller.signal.aborted) set({ data });
      })
      .catch((error) => {
        if (!controller.signal.aborted) set({ error });
      });
    return () => controller.abort();
  }, [retry, urls.join("|")]);
  return [
    state.data,
    state.error ? (
      <div role="alert">
        {state.error.message}{" "}
        <button className="outline" onClick={() => setRetry(retry + 1)}>
          Try again
        </button>
      </div>
    ) : (
      <p role="status">Loading workspace…</p>
    ),
  ];
}

function Section({ title, view, params, children }) {
  const { navigate } = useDesk();
  return (
    <section className="wsCard">
      <div className="wsCardHead">
        <h2>{title}</h2>
        <button onClick={() => navigate(view, params)} aria-label={`View all: ${title}`}>
          View all <ArrowRight />
        </button>
      </div>
      {children}
    </section>
  );
}

function Home() {
  const { name, username, role, protectedMode, navigate, openDoc, upload } = useDesk();
  const [expanded, setExpanded] = useState(false);
  const [data, waiting] = useResources("/api/portfolio", "/api/v1/obligations", "/api/list", "/api/workflows/sessions");
  if (!data) return waiting;
  const [{ riskMap, horizon }, { obligations }, recent, sessions] = data;
  const drafts = (sessions || []).filter((session) =>
    session.status === "in_progress" && !session.linkedReviewId);
  const docs = records(riskMap.points, horizon.bottlenecks, obligations);
  const points = new Map(docs.map((d) => [d.docId, d]));
  const renewals = obligations
    .filter((o) => o.category === "renewal" && ["open", "in_progress"].includes(o.status))
    .sort((a, b) => (a.dueDate || "z").localeCompare(b.dueDate || "z"));
  const items = workItems(docs);
  const pending = items.filter((i) => i.type === "approval");
  const returned = recent.filter((d) => d.hasReturn);
  const priorities = homePriorities(items, name, username).map((item) => {
    const approval = item.type === "approval";
    const obligation = item.type === "obligation";
    const hidden = item.type === "assignment" && item.doc.hiddenRedlineCount > 0;
    const { title, docId } = item.doc;
    const ref = matterReference(item.doc);
    return {
      key: `${docId}:${item.type}:${item.id}`, id: docId, title, detail: `${ref} · ${item.title}`, target: item.target,
      tag: hidden ? "Returned" : item.overdue ? "Overdue" : approval ? "Approval" : obligation ? "Deadline" : "Review",
      icon: hidden ? CircleAlert : approval ? CheckCheck : obligation ? CalendarClock : FileText,
      tone: hidden || item.overdue ? "red" : approval || obligation ? "amber" : "blue",
    };
  });
  const today = new Date();
  const hour = Number(
    today.toLocaleString("en-US", {
      timeZone: "America/New_York",
      hour: "2-digit",
      hourCycle: "h23",
    }),
  );
  const mood = hour < 12 ? "morning" : hour < 18 ? "afternoon" : "evening";
  return (
    <>
      <div className="wsWelcome">
        <div>
          <span>
            {date(today, {
              weekday: "long",
              month: "long",
              day: "numeric",
              year: "numeric",
            })}
            {protectedMode && ` · @${username}`}
          </span>
          <h1>
            Good {mood}, {name.trim().split(/\s+/)[0]}
          </h1>
        </div>
        {role !== "viewer" && (
          <div className="row">
            <button className="outline" onClick={upload}>
              <FileUp />
              Upload
            </button>
            <button className="primary" onClick={() => navigate("intake")}>
              <Plus />
              New contract
            </button>
          </div>
        )}
      </div>
      <div className="wsBrief">
        <div className="wsBriefLabel">
          <Feather size={19} />
          {protectedMode ? "Workspace brief" : "Daily brief"}
        </div>
        {[
          [horizon.urgent.length, "Urgent items", "portfolio", { tab: "risk" }],
          [pending.length, "Pending approvals", "approvals", { filter: "pending" }],
          [horizon.waitingCounterparty.length, "With counterparties", "work", { scope: "all", stage: "counterparty_review" }],
          [renewals.length, "Open renewals", "obligations", { filter: "renewals" }],
        ].map(([value, title, view, params]) => (
          <button key={title} onClick={() => navigate(view, params)}>
            <strong>{value}</strong>
            <span>
              {title}
              <ChevronRight />
            </span>
          </button>
        ))}
      </div>
      <div className="wsGrid">
        <Section title={protectedMode ? "My priorities" : "Today’s priorities"} view="work" params={{ scope: protectedMode ? "me" : "all" }}>
          {(expanded ? priorities : priorities.slice(0, 4)).map(({ key, id, title, tag, tone, icon: I, detail, target }) => (
            <button
              key={key}
              className="wsRow"
              data-matter-id={id}
              onClick={() => navigate(...target)}
            >
              <span className={`wsGlyph ${tone}`}>
                <I />
              </span>
              <span className="wsText">
                <b>{title}</b>
                <small>{detail}</small>
              </span>
              <span className={`wsTag ${tone}`}>{tag}</span>
              <ChevronRight />
            </button>
          ))}
          {priorities.length > 4 && (
            <button className="blueText" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
              {expanded ? "Show fewer" : `Show all ${priorities.length} priorities`}
            </button>
          )}
          {!priorities.length && <p className="wsEmpty">
            {protectedMode ? "No open items assigned to you." : "No pending approvals or urgent reviews."}
          </p>}
        </Section>
        <Section title="Renewal deadlines" view="obligations">
          {renewals.slice(0, 4).map((o) => {
            const day = `${o.dueDate}T12:00:00Z`;
            return (
              <button key={o.id} className="wsRow" onClick={() => navigate(...taskRoute("obligation", o.docId, o.id))}>
                <span className="wsDay">
                  {o.dueDate ? date(day, { month: "short" }) : "Date"}
                  <b>{o.dueDate ? date(day, { day: "numeric" }) : "—"}</b>
                </span>
                <span className="wsText">
                  <b>{o.title}</b>
                  <small>
                    {o.needsReview ? "Review deadline" : o.autoRenew ? "Opt-out deadline" : "Renewal decision"} · {accountLabel(o.owner, o.ownerUsername)}
                  </small>
                </span>
                <ChevronRight />
              </button>
            );
          })}
          {!renewals.length && <p className="wsEmpty">No open renewal deadlines.</p>}
        </Section>
        <Section title="Recent contracts" view="contracts">
          {recent.slice(0, 5).map((d) => (
            <button className="wsRow" key={d.id} onClick={() => openDoc(d.id)}>
              <FileText />
              <span className="wsText">
                <b>{d.title}</b>
                <small>
                  {matterReference({ ...d, docId: d.id })} · {accountLabel(d.owner, d.ownerUsername)} · v{d.revision} · {date(d.updatedAt || d.createdAt)}
                </small>
              </span>
              <span className="wsTag">{words(points.get(d.id)?.lifecycleState)}</span>
              <ChevronRight />
            </button>
          ))}
          {!recent.length && <p className="wsEmpty">Upload a contract or start an intake.</p>}
        </Section>
        <Section title="Saved intakes" view="intake" params={{ tab: "sessions" }}>
          {drafts.slice(0, 4).map((session) => (
            <button
              key={session.id}
              className="wsRow"
              onClick={() => navigate("intake", { workflow: session.workflowId, session: session.id })}
            >
              <span className="wsGlyph blue">
                <FileInput />
              </span>
              <span className="wsText">
                <b>{session.variables?.counterpartyName || "Unnamed counterparty"}</b>
                <small>{session.workflowName} · Continue intake</small>
              </span>
              <ChevronRight />
            </button>
          ))}
          {!drafts.length && <p className="wsEmpty">No saved intakes to continue.</p>}
        </Section>
        <Section title="Returned drafts" view="contracts">
          {returned.slice(0, 5).map((d) => (
            <button key={d.id} className="wsRow"
              onClick={() => navigate("review", { id: d.id, panel: "rounds", issue: points.get(d.id)?.hiddenIssueId })}>
              <span className="wsGlyph blue">
                <GitCompareArrows />
              </span>
              <span className="wsText">
                <b>{d.title}</b>
                <small>{matterReference({ ...d, docId: d.id })} · {d.round}</small>
              </span>
              <ChevronRight />
            </button>
          ))}
          {!returned.length && <p className="wsEmpty">No drafts have come back for review.</p>}
        </Section>
      </div>
    </>
  );
}

function Playbooks() {
  const { route, doc, show, navigate, setPlaybookDraft, lastReviewId } = useDesk();
  const deskId = reviewMatter(route, lastReviewId);
  const [data, waiting] = useResources("/api/playbooks");
  if (!data) return waiting;
  const [books] = data;
  const book = books.find((b) => b.id === (route.book || doc.settings.playbookId)) || books[0];
  return (
    <div className="wsBooks">
      <section className="wsCard">
        {books.map((b) => (
          <button
            key={b.id}
            className="wsRow"
            aria-pressed={b === book}
            onClick={() => navigate("playbooks", { book: b.id })}
          >
            <BookOpen />
            <span className="wsText">
              <b>{b.name}</b>
              <small>
                v{b.version} · {b.playbook.rules.length} rules
              </small>
            </span>
            <ChevronRight />
          </button>
        ))}
      </section>
      <section className="wsCard">
        <div className="wsCardHead">
          <h2>{book.name}</h2>
          <button
            onClick={() => {
              setPlaybookDraft(null);
              if (!deskId) return navigate("contracts");
              navigate("review", { id: deskId });
              show({ type: "settings", book });
            }}
          >
            Use in Review Desk <ArrowRight />
          </button>
        </div>
        <p className="wsEmpty">{deskId && doc.id === deskId ? `Current contract: ${doc.title}` : "Choose a contract in Review Desk to apply this playbook."}</p>
        {book.playbook.rules.map((rule) => {
          const history = book.history?.rules?.[rule.id];
          return (
            <details className="wsRule" key={rule.id}>
              <summary>
                {rule.name}
                <small>{rule.priority}</small>
              </summary>
              <p>{rule.instruction}</p>
              <ol className="wsLadder" aria-label={`${rule.name} fallback ladder`}>
                {LADDER_RUNGS.map((key) => {
                  const rung = rule.ladder?.[key];
                  if (!rung) return null;
                  return (
                    <li key={key} className={`wsRung wsRung-${key}`}>
                      <b>{rung.label}</b>
                      <span>{rung.guidance}</span>
                      {rung.modelWording ? <small>Approved wording: {rung.modelWording}</small> : null}
                      <small>
                        Approver: {approverLabel(rung.approverRole, rung.approverName)}
                      </small>
                      {rung.extraApprover && (
                        <small>
                          Extra approver: {approverLabel(rung.extraApprover.approverRole)} · {rung.extraApprover.reason}
                        </small>
                      )}
                    </li>
                  );
                })}
              </ol>
              {(rule.conditionalApprovers || []).length > 0 && (
                <ul className="wsApprovers">
                  {rule.conditionalApprovers.map((item) => (
                    <li key={`${item.approverRole}:${item.when}`}>
                      Extra approver: {approverLabel(item.approverRole)} · {item.reason}
                    </li>
                  ))}
                </ul>
              )}
              <p className="wsHistory">
                {history?.hasHistory
                  ? `Off standard in ${history.offStandard} of ${history.papersReviewed} papers (${history.offStandardPct}%). Last ${book.history.windowDays} days: Standard ${history.landing90.standard} · Fallback 1 ${history.landing90.fallback_1} · Fallback 2 ${history.landing90.fallback_2} · Walk-away ${history.landing90.walk_away}. Open papers with this issue: ${history.openPapers}.`
                  : "No workspace history yet."}
              </p>
              {rule.escalation && <small>{rule.escalation}</small>}
            </details>
          );
        })}
      </section>
    </div>
  );
}

function Administration() {
  const { manageAccess, protectedMode, role, show, navigate } = useDesk();
  const [data, waiting] = useResources("/api/ai");
  const ai = data?.[0];
  return (
    <div className="clmWrap">
      <div className="wsCard">
        <button className="wsRow" onClick={manageAccess}>
          <Users />
          <span className="wsText">
            <b>Workspace access</b>
            <small>{protectedMode ? `Protected workspace · ${role}` : "Local demo · unprotected"}</small>
          </span>
          <ChevronRight />
        </button>
        {ai ? <button className="wsRow" onClick={() => navigate("assistant")}>
          <Sparkles />
          <span className="wsText">
            <b>Ask Quill</b>
            <small>{ai.provider === "none" ? "Local citations · no provider configured" :
              `${ai.service || "Local test provider"}${ai.model ? ` · ${ai.model}` : ""} · ${ai.enabled ? "enabled" : "off"}`}</small>
          </span>
          <ChevronRight />
        </button> : waiting}
        <button className="wsRow" onClick={() => show({ type: "word" })}>
          <ClipboardList />
          <span className="wsText">
            <b>Microsoft Word</b>
            <small>Connect the review add-in</small>
          </span>
          <ChevronRight />
        </button>
      </div>
      <MatterAccess />
      <Operations />
    </div>
  );
}
