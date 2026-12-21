import { useEffect, useId, useRef, useState } from "react";
import {
  ArrowUp,
  ArrowUpRight,
  BookMarked,
  BookOpen,
  CalendarClock,
  CheckCheck,
  ChevronDown,
  FileText,
  Files,
  FolderOpen,
  History,
  ListChecks,
  Maximize2,
  MessageSquare,
  Paperclip,
  Plus,
  RefreshCw,
  Scale,
  Sparkles,
  TextSelect,
  Trash2,
  X,
} from "lucide-react";
import { Icon, PendingEdit, openChange, response, useDesk } from "./ui.jsx";
import { assistantMatter } from "./navigation.js";
import { matterReference } from "./insights-data.js";
import EvidenceGroups from "./review-exceptions.jsx";
import "./assistant.css";

const scopes = {
  document: [
    "Document",
    FileText,
    "Summarize the key terms.",
    "What is the liability cap?",
    "When do we need to give notice to terminate?",
  ],
  clause: [
    "Clause",
    TextSelect,
    "Show the accepted wording of this clause.",
    "Who is responsible for what?",
    "What deadlines apply here?",
  ],
  portfolio: [
    "Portfolio",
    Files,
    "Find contracts with payment terms.",
    "Which contracts limit liability?",
    "Which contracts renew automatically?",
  ],
  attachment: [
    "Attachment",
    Paperclip,
    "Summarize the key terms in this file.",
    "What does it say about fees?",
    "Which deadlines are mentioned?",
  ],
  handbook: [
    "Handbook",
    BookMarked,
    "What is a playbook?",
    "How do I send the redline?",
    "What is Local mode?",
  ],
};
const promptIcons = [ListChecks, Scale, CalendarClock];
const sources = { ai: "Provider-ranked evidence", local: "Local", fallback: "Local fallback", fake: "Test provider" };
const usableClause = (c) => c?.kind === "p" && !c.pendingInsert && c.text.trim();

function useResource(url) {
  const [result, setResult] = useState({});
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    const { signal } = controller;
    setResult({});
    response(url, { signal })
      .then((data) => !signal.aborted && setResult({ url, data }))
      .catch((error) => !signal.aborted && setResult({ url, error }));
    return () => controller.abort();
  }, [url, attempt]);
  return {
    ...(result.url === url && result),
    retry: () => setAttempt(attempt + 1),
    update: (data) => setResult({ url, data }),
  };
}

const post = (url, body) =>
  response(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

function validSelection(doc, range) {
  if (!range || range.revision !== doc.revision) return false;
  const clause = doc.clauses.find((c) => c.id === range.clauseId);
  return (
    usableClause(clause) &&
    range.quote?.trim() &&
    Number.isInteger(range.start) &&
    Number.isInteger(range.end) &&
    range.start >= 0 &&
    range.start < range.end &&
    range.end <= clause.text.length &&
    clause.text.slice(range.start, range.end) === range.quote
  );
}

function ThreadList({ threads, choose, remove, busy, error }) {
  const { assistantThread } = useDesk();
  const [confirm, setConfirm] = useState("");
  return (
    <div className="aqFlyout aqHistory">
      <h3>Chat history</h3>
      {error && <p role="alert">{error}</p>}
      {!threads.length && <small>Your questions will appear here after you send them.</small>}
      {threads.map((thread) => (
        <div key={thread.id} className="row">
          {confirm === thread.id ? (
            <>
              <span>Delete this chat?</span>
              <button disabled={busy} onClick={() => setConfirm("")}>
                Cancel
              </button>
              <button className="aqDelete" disabled={busy} onClick={() => remove(thread.id)}>
                Delete
              </button>
            </>
          ) : (
            <>
              <button
                className="aqThread"
                aria-current={assistantThread === thread.id}
                disabled={busy}
                title={thread.title}
                onClick={() => choose(thread.id)}
              >
                <MessageSquare />
                <span>{thread.title}</span>
                <small>
                  {new Date(thread.updatedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}
                </small>
              </button>
              <Icon
                label={`Delete chat: ${thread.title}`}
                icon={Trash2}
                disabled={busy}
                onClick={() => setConfirm(thread.id)}
              />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

function AnswerMode({ ai, busy, configure, open, toggle }) {
  const { role } = useDesk();
  const { provider, service, model, enabled, canConfigure } = ai.data || {};
  const available = provider === "configured" || provider === "fake";
  const active = enabled && available;
  const label = active
    ? provider === "fake"
      ? "Local test provider"
      : `${service || "Provider"} enabled`
    : "Local mode";
  if (ai.error) return <button onClick={ai.retry}>Mode unavailable · Retry</button>;
  if (!ai.data) return <small>Checking mode…</small>;
  return (
    <div className="aqMenu">
      <button className="aqMode" aria-expanded={open} onClick={toggle}>
        <span className={active ? "aqEnabled" : ""} />
        {label}
        <ChevronDown />
      </button>
      {open && (
        <div className="aqFlyout aqSettings">
          <h3>Workspace AI</h3>
          <p>
            {provider === "none"
              ? `${enabled ? "AI is on, but no" : "No"} provider configured. Quill searches locally.`
              : provider === "fake"
                ? "Local test provider"
                : service || "Configured provider"}
            {model && ` · ${model}`}
          </p>
          {available && (
            <p>
              {enabled ? "Provider on." : "Provider off. Quill searches locally."} Enabling AI lets Quill send
              questions and matching text to the provider for the entire workspace.
            </p>
          )}
          {role === "owner" && canConfigure && (available || enabled) && (
            <button className="outline" disabled={busy} onClick={() => configure(!enabled)}>
              {enabled ? "Disable workspace AI" : "Enable workspace AI"}
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function Evidence({ item, number, distinguish, turn, active, doc }) {
  const { openDoc, navigate, setAssistantOpen } = useDesk();
  const notice = useId();
  const title = item.title || item.docId;
  if (item.handbook)
    return (
      <div className="aqEvidence">
        <button
          className="aqSource"
          aria-current={active || undefined}
          onClick={() => {
            setAssistantOpen(false);
            navigate("handbook", { section: item.sectionId });
          }}
          title="Show this handbook section"
        >
          <span>
            <b>{number}</b> {[item.title, item.heading, item.term].filter(Boolean).join(" · ")} <ArrowUpRight />
          </span>
          <small>Handbook citation</small>
        <span className="aqQuote">{item.quote.replace(/\*\*/g, "").replace(/\|/g, " ").replace(/\s+/g, " ").trim()}</span>
      </button>
    </div>
  );
  if (item.attachmentId)
    return (
      <details className="aqSource">
        <summary>
          <Paperclip size={15} /> {item.fileName || item.attachmentId} <ChevronDown size={15} />
        </summary>
        <small>
          {[title, item.heading !== item.fileName && item.heading, `Characters ${item.start + 1}–${item.end}`]
            .filter(Boolean)
            .join(" · ")}
        </small>
        <blockquote>{item.quote}</blockquote>
      </details>
    );
  // The open review can be newer than the server's history snapshot. Only
  // show draft wording for a complete, current paragraph, never a selection.
  const current = item.docId === doc.id && doc.revision >= item.revision;
  const revision = current ? Math.max(doc.revision, item.currentRevision || 0) : item.currentRevision ?? item.revision;
  const stale = item.revision !== revision;
  const pending = current && doc.changes.find((change) => change.clauseId === item.clauseId && openChange(change));
  const status = stale ? null : current ? pending?.status : item.pendingStatus;
  const showDiff =
    pending &&
    pending.before === item.quote &&
    pending.after !== item.quote &&
    pending.after?.length <= 4000 &&
    doc.clauses.some((c) => c.id === item.clauseId && c.text === item.quote);
  return (
    <div className="aqEvidence">
      <button
        className="aqSource"
        aria-current={active || undefined}
        aria-describedby={status ? notice : undefined}
        onClick={() => openDoc(item.docId, item, { keepConversation: true, turn })}
        title="Show exact quote in Review Desk"
      >
        <span>
          <b>{number}</b>{" "}
          {[title, item.heading, item.paragraph && `¶ ${item.paragraph}`].filter(Boolean).join(" · ")}{" "}
          <ArrowUpRight />
        </span>
        <small>
          {distinguish && <span title={item.docId}>{matterReference(item)} · </span>}
          Accepted text{item.excerpt && " · Excerpt"}{item.revision && ` · v${item.revision}`}
          {stale && ` · Now v${revision}. Ask again to refresh.`}
        </small>
        <span className="aqQuote">{item.quote}</span>
      </button>
      {status && <PendingEdit id={notice} className="aqPending" status={status} change={showDiff && pending} />}
    </div>
  );
}

function Turn({ turn, latest, go, doc }) {
  const { role, show, assistantAnchor } = useDesk();
  const { scope, docId, question, message, evidence = [], source } = turn;
  const anchor = assistantAnchor?.turn === turn.createdAt ? assistantAnchor : null;
  const title = evidence.find((e) => e.docId === docId)?.title || (docId === doc.id ? doc.title : docId);
  const [first] = evidence;
  const titleIds = new Map();
  for (const item of [...evidence, ...(turn.coverage?.oppositeCitations || [])]) {
    if (!titleIds.has(item.title)) titleIds.set(item.title, new Set());
    titleIds.get(item.title).add(item.docId);
  }
  const canDraft = latest && (role === "owner" || role === "reviewer") &&
    (scope === "document" || scope === "clause") && evidence.length === 1 &&
    first.docId === doc.id && first.revision === doc.revision && !first.excerpt &&
    doc.clauses.some((c) => usableClause(c) && c.id === first.clauseId && c.text === first.quote);
  return (
    <div className="aqTurn">
      <small>
        {scopes[scope][0]}
        {scope !== "portfolio" && scope !== "handbook" && ` · ${title}`}
      </small>
      <p className="aqQuestion">{question}</p>
      <div className="row aqByline">
        <Sparkles size={16} /> <b>Quill</b> <small>{sources[source] || source}</small>
      </div>
      <p>{message}</p>
      <EvidenceGroups coverage={turn.coverage} matches={evidence} keepConversation anchor={anchor}>
        {(rows) => rows.map((item, i) => (
          <Evidence
            key={`${item.docId}:${item.clauseId}:${item.start}`}
            item={item}
            turn={turn.createdAt}
            active={!!anchor && anchor.docId === item.docId && anchor.clauseId === item.clauseId && anchor.start === item.start}
            number={i + 1}
            distinguish={titleIds.get(item.title).size > 1}
            doc={doc}
          />
        ))}
      </EvidenceGroups>
      {latest && (
        <div className="aqActions">
          {canDraft && (
            <button onClick={() => show({ type: "comment", clauseId: first.clauseId, assistantSource: first })}>
              <MessageSquare /> Draft internal comment
            </button>
          )}
          {scope !== "portfolio" && scope !== "handbook" && (
            <button onClick={() => go("approvals", { id: docId, tab: "approvals" })}>
              <CheckCheck /> View approvals
            </button>
          )}
          <button onClick={() => go("handbook")}>
            <BookMarked /> Open handbook
          </button>
          <button onClick={() => go("playbooks")}>
            <BookOpen /> Browse playbooks
          </button>
        </div>
      )}
    </div>
  );
}

function ContextPicker({
  target, pick, changeScope, project, busy, range, doc, catalog, chosenId, chooseMatter, needContract,
}) {
  const { show } = useDesk();
  const { scope, clauseId, selection, attachmentId } = target;
  const files = project.data?.attachments || [];
  const contracts = catalog.data || [];
  return (
    <>
      <div className="aqScopes" role="group" aria-label="Question scope">
        {Object.entries(scopes).map(([key, [label, Icon]]) => (
          <button
            type="button"
            key={key}
            aria-pressed={scope === key}
            disabled={busy}
            onClick={() => changeScope(key)}
          >
            <Icon /> {label}
          </button>
        ))}
      </div>
      {needContract && target.scope !== "handbook" && (
        <select
          aria-label="Contract"
          value={contracts.some((item) => item.id === chosenId) ? chosenId : ""}
          disabled={busy || !catalog.data}
          onChange={(e) => chooseMatter(e.target.value)}
        >
          <option value="" disabled>
            {catalog.error ? "Contracts unavailable" : catalog.data ? "Choose a contract" : "Loading contracts…"}
          </option>
          {contracts.map((item) => (
            <option key={item.id} value={item.id}>
              {item.title} · v{item.revision}
            </option>
          ))}
        </select>
      )}
      <div className="aqContext">
        {scope === "portfolio" ? (
          <>
            <Files size={15} /> Workspace portfolio
          </>
        ) : scope === "handbook" ? (
          <>
            <BookMarked size={15} /> Quill platform handbook
          </>
        ) : doc ? (
          <>
            <FileText size={15} />
            <span title={doc.title}>{doc.title}</span> · v{doc.revision}
          </>
        ) : (
          <>
            <FileText size={15} /> Choose a contract to ask about this source
          </>
        )}
        {scope === "document" && range && (
          <button type="button" disabled={busy} onClick={() => changeScope("clause")}>
            <TextSelect /> Use selection
          </button>
        )}
        {scope === "attachment" && doc && (
          <button type="button" onClick={() => show({ type: "project" })}>
            <FolderOpen /> Open Project
          </button>
        )}
      </div>
      {scope === "clause" && doc &&
        (selection ? (
          <div className="aqContext">
            <TextSelect size={15} />
            <span title={selection.quote}>
              {!validSelection(doc, selection)
                ? "Selection has changed"
                : selection.quote.length > 4000
                  ? "Select up to 4,000 characters"
                  : `“${selection.quote}”`}
            </span>
            <button type="button" disabled={busy} onClick={() => pick({ scope, clauseId })}>
              Use full clause
            </button>
          </div>
        ) : (
          <select
            aria-label="Clause"
            value={doc.clauses.some((c) => c.id === clauseId && usableClause(c)) ? clauseId : ""}
            disabled={busy}
            onChange={(e) => pick({ scope, clauseId: e.target.value })}
          >
            <option value="" disabled>
              Choose a clause
            </option>
            {doc.clauses.map(
              (c, i) =>
                usableClause(c) && (
                  <option key={c.id} value={c.id}>
                    ¶ {i + 1} · {c.text.slice(0, 120)}
                  </option>
                ),
            )}
          </select>
        ))}
      {scope === "attachment" && doc && (
        <div className="row">
          <select
            aria-label="Project attachment"
            value={files.some((f) => f.id === attachmentId) ? attachmentId : ""}
            disabled={busy || !files.length}
            onChange={(e) => pick({ scope, attachmentId: e.target.value })}
          >
            <option disabled value="">
              {project.error
                ? "Files unavailable"
                : project.data === undefined
                  ? "Loading files…"
                  : files.length
                    ? "Choose an attachment"
                    : "No project attachments"}
            </option>
            {files.map((file) => (
              <option key={file.id} value={file.id}>
                {file.name}
              </option>
            ))}
          </select>
          <Icon label="Refresh attachments" icon={RefreshCw} disabled={busy} onClick={project.retry} />
        </div>
      )}
    </>
  );
}

export default function Assistant({ panel = false }) {
  const { route } = useDesk();
  // Never carry an unsent draft or a selected range to another contract.
  return <Conversation key={assistantMatter(route) || "workspace"} panel={panel} />;
}

function Conversation({ panel }) {
  const {
    route,
    doc,
    selection,
    selectedClause,
    modal,
    navigate,
    setAssistantOpen,
    closeAssistant,
    assistantTransfer,
    setAssistantTransfer,
    chooseMatter,
    assistantThread,
    setAssistantThread,
  } = useDesk();
  const matterId = assistantMatter(route);
  const history = useResource("/api/assistant");
  const ai = useResource(modal ? null : "/api/ai");
  const catalog = useResource(matterId ? null : "/api/list");
  const [question, setQuestion] = useState(assistantTransfer?.question || "");
  const [picked, pick] = useState(assistantTransfer?.target || null);
  const [chosenId, setChosenId] = useState(assistantTransfer?.chosenId || "");
  const [menu, setMenu] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const input = useRef(null);
  const stream = useRef(null);
  const threads = history.data?.threads || [];
  const thread = threads.find((t) => t.id === assistantThread);
  const turns = thread?.turns || [];
  const last = turns.at(-1);
  const asked = matterId ? doc : chosenId && doc.id === chosenId ? doc : null;
  const sameDoc = !!asked && last?.docId === asked.id;
  const range = matterId && validSelection(doc, selection) ? selection : null;
  const needContract = !matterId;

  function context(scope, previous) {
    const first = previous?.evidence?.[0];
    if (scope === "attachment")
      return { scope, attachmentId: previous?.attachmentId || first?.attachmentId || "" };
    if (scope !== "clause") return { scope };
    const clauseId = previous?.clauseId || first?.clauseId || range?.clauseId || (matterId && selectedClause?.id);
    return { scope, clauseId, ...(range?.clauseId === clauseId && { selection: range }) };
  }

  const initial = assistantTransfer?.target?.scope
    ? assistantTransfer.target.scope
    : last?.scope === "portfolio" || last?.scope === "handbook" || (matterId && sameDoc)
      ? last.scope
      : range
        ? "clause"
        : matterId
          ? "document"
          : "portfolio";
  const target = picked || context(initial, sameDoc || last?.scope === "handbook" ? last : null);
  const project = useResource(
    asked && target.scope === "attachment" && modal?.type !== "project"
      ? `/api/project?id=${encodeURIComponent(asked.id)}`
      : null,
  );
  const clause = asked && target.scope === "clause" && asked.clauses.find((c) => c.id === target.clauseId);
  const catalogIds = catalog.data?.map((item) => item.id) || [];
  const askId = matterId || chosenId || catalogIds.find((id) => id !== "sample") || catalogIds[0];
  const ready =
    history.data &&
    ai.data &&
    !busy &&
    question.trim() &&
    (target.scope === "handbook" || askId) &&
    (target.scope === "portfolio" || target.scope === "handbook" || asked) &&
    (target.scope !== "attachment" ||
      project.data?.attachments?.some((file) => file.id === target.attachmentId)) &&
    (target.scope !== "clause" ||
      (usableClause(clause) &&
        (!target.selection ||
          (validSelection(asked, target.selection) && target.selection.quote.length <= 4000))));

  useEffect(() => {
    if (!menu) return;
    const outside = (e) => {
      if (!e.target.closest(".aqMenu")) setMenu("");
    };
    const escape = (e) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        setMenu("");
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [menu]);
  useEffect(() => {
    const el = stream.current;
    const active = el.querySelector('.aqSource[aria-current="true"]')?.closest(".aqEvidence");
    el.scrollTop = active
      ? active.offsetTop - Math.max(16, (el.clientHeight - active.offsetHeight) / 2)
      : (el.querySelector(".aqTurn:last-child")?.offsetTop || 0) - 16;
  }, [thread]);
  useEffect(() => {
    if (assistantTransfer?.threadId) setAssistantThread(assistantTransfer.threadId);
    if (assistantTransfer?.chosenId) chooseMatter?.(assistantTransfer.chosenId);
    if (assistantTransfer) setAssistantTransfer(null);
  }, []);
  useEffect(() => {
    input.current?.focus();
  }, [panel]);

  function go(view, params) {
    setAssistantOpen(false);
    navigate(view, params);
  }
  function expand() {
    setAssistantTransfer({
      question,
      target,
      threadId: assistantThread,
      chosenId,
    });
    go("assistant", matterId ? { id: matterId } : {});
  }
  function selectContract(id) {
    setChosenId(id);
    chooseMatter?.(id);
    pick(null);
  }
  function choose(id) {
    setAssistantThread(id);
    setMenu("");
    setError("");
    setQuestion("");
    pick(null);
    input.current?.focus();
  }
  function draft(text) {
    // Freeze the displayed context when drafting, even if the review selection changes.
    pick(target);
    setQuestion(text);
    setError("");
  }
  async function run(action, work) {
    if (busy) return;
    setBusy(action);
    setError("");
    try {
      await work();
    } catch (err) {
      if (action === "configure") setMenu("");
      setError(err.message || "Unable to complete this request.");
    } finally {
      setBusy("");
    }
  }
  function submit(event) {
    event.preventDefault();
    if (!ready) return;
    setMenu("");
    run("ask", async () => {
      // A workspace owner can change the provider while another reviewer is drafting.
      const mode = await response("/api/ai");
      if (!input.current) return;
      if (["enabled", "provider", "service", "model"].some((key) => mode[key] !== ai.data[key])) {
        ai.update(mode);
        setError("Workspace AI changed. Check the answer mode before sending again.");
        return;
      }
      const next = await post("/api/assistant", {
        type: "ask",
        threadId: thread?.id,
        ...(target.scope !== "handbook" && {
          docId: target.scope === "portfolio" ? askId : asked.id,
        }),
        ...target,
        question: question.trim(),
      });
      if (!input.current) return;
      history.update(next);
      setAssistantThread(thread?.id || next.threads[0].id);
      pick(target);
      setQuestion("");
      input.current?.focus();
    });
  }
  const remove = (threadId) =>
    run("delete", async () => {
      history.update(await post("/api/assistant", { type: "delete", threadId }));
      if (input.current && threadId === assistantThread) choose("");
    });
  const configure = (enabled) =>
    run("configure", async () => {
      ai.update(await post("/api/ai", { enabled }));
      setMenu("");
    });

  return (
    <section
      className={`aq ${panel ? "aqPanel" : "aqPage"}`}
      id={panel ? "ask-quill-panel" : undefined}
      aria-label="Ask Quill"
    >
      <div className="aqBar">
        {panel && (
          <h2>
            <Sparkles size={18} /> Ask Quill
          </h2>
        )}
        <div className="aqMenu">
          <button
            aria-label="Chat history"
            title="Chat history"
            disabled={!history.data}
            aria-expanded={menu === "history"}
            onClick={() => setMenu(menu === "history" ? "" : "history")}
          >
            <History />{" "}
            {!panel && (
              <>
                History <ChevronDown />
              </>
            )}
          </button>
          {menu === "history" && (
            <ThreadList threads={threads} choose={choose} busy={!!busy} remove={remove} error={error} />
          )}
        </div>
        {!panel && <span title={thread?.title}>{thread?.title || "New conversation"}</span>}
        <button
          aria-label="New chat"
          title="New chat"
          className="aqNew"
          disabled={!!busy}
          onClick={() => choose("")}
        >
          <Plus /> <span>New chat</span>
        </button>
        {panel && (
          <>
            <Icon
              label="Expand Ask Quill"
              icon={Maximize2}
              disabled={!!busy}
              onClick={expand}
            />
            <Icon label="Close Ask Quill" icon={X} onClick={closeAssistant} />
          </>
        )}
      </div>

      <div className="aqStream" ref={stream}>
        {history.error ? (
          <div role="alert">
            {history.error.message}{" "}
            <button className="outline" onClick={history.retry}>
              Try again
            </button>
          </div>
        ) : !history.data ? (
          <small role="status">Loading chats…</small>
        ) : turns.length ? (
          <div className="aqInner" role="log" aria-label="Conversation">
            {turns.map((turn, i) => (
              <Turn
                key={`${thread.id}-${turn.createdAt ?? i}`}
                turn={turn}
                latest={i === turns.length - 1}
                go={go}
                doc={asked || doc}
              />
            ))}
          </div>
        ) : (
          <div className="aqInner aqStart">
            <div className="aqMark">
              <Sparkles size={26} />
            </div>
            <h2>What would you like to know?</h2>
            <p>Choose a source below or start with a suggested question.</p>
            <div className="aqPrompts">
              {scopes[target.scope].slice(2).map((prompt, i) => {
                const Glyph = promptIcons[i];
                return (
                  <button
                    key={prompt}
                    disabled={!!busy}
                    onClick={() => {
                      draft(prompt);
                      input.current.focus();
                    }}
                  >
                    <Glyph /> {prompt} <ArrowUpRight />
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      <div className="aqInner aqBottom">
        {error && menu !== "history" && <p role="alert">{error}</p>}
        {busy === "ask" && <small role="status">Searching for supporting text…</small>}
        {asked && last && !sameDoc && last.scope !== "portfolio" && target.scope !== "portfolio" && (
          <small>The last question used a different contract. Check the source below.</small>
        )}
        <form onSubmit={submit}>
          <ContextPicker
            target={target}
            range={range}
            pick={pick}
            changeScope={(scope) => {
              pick(context(scope));
              input.current?.focus();
            }}
            project={project}
            busy={!!busy}
            doc={asked}
            catalog={catalog}
            chosenId={chosenId}
            chooseMatter={selectContract}
            needContract={needContract && target.scope !== "portfolio"}
          />
          <div className="aqInput">
            <textarea
              ref={input}
              rows={2}
              maxLength={2000}
              value={question}
              readOnly={!history.data || !!busy}
              aria-label="Question for Quill"
              placeholder={thread ? "Ask a follow-up…" : "Ask Quill a question…"}
              onChange={(e) => draft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.currentTarget.form.requestSubmit();
                }
              }}
            />
            <button
              className="primary"
              aria-label="Send question"
              title="Send question (Enter)"
              disabled={!ready}
            >
              <ArrowUp />
            </button>
          </div>
        </form>
        <div className="aqFoot">
          <AnswerMode
            ai={ai}
            configure={configure}
            busy={!!busy}
            open={menu === "mode"}
            toggle={() => setMenu(menu === "mode" ? "" : "mode")}
          />
          <small>Verify answers against the source text.</small>
          <button onClick={() => go("handbook")}>
            Handbook <ArrowUpRight />
          </button>
          <button onClick={() => go("portfolio", { tab: "copilot" })}>
            Deal Desk Copilot <ArrowUpRight />
          </button>
        </div>
      </div>
    </section>
  );
}
