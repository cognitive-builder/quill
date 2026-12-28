import { Fragment, useState, useRef, useEffect } from "react";
import { createRoot } from "react-dom/client";
import {
  Feather,
  FileText,
  FolderOpen,
  History,
  CircleHelp,
  CloudCheck,
  CloudOff,
  ArrowLeftRight,
  PanelLeft,
  Download,
  UserPlus,
  Minus,
  Plus,
  MessageSquarePlus,
  PenLine,
  ScanText,
  Search,
  Sparkles,
  X,
  Eye,
  Check,
  ChevronDown,
  MessageSquare,
  FileUp,
  PanelRight,
  GitCompareArrows,
  Clock3,
  ShieldCheck,
  MousePointer2,
  NotebookText,
} from "lucide-react";
import { Context, useDesk, Avatar, Menu, Icon, Diff, PendingEdit, headingFor, word, openChange, response, SkipLink } from "./ui.jsx";
import { InlineEditor, ReviewBalloon, SelectionBar, TrackChangesToggle } from "./document-edit.jsx";
import { canEditParagraph, draftFromEdit, workingText } from "../domain/document-edit.js";
import { useNavigation } from "./navigation.js";
import { Workspace, Sidebar } from "./workspace.jsx";
import Assistant from "./assistant.jsx";
import Review from "./panel.jsx";
import { FirstPassTrace } from "./first-pass.jsx";
import Dialogs from "./dialogs.jsx";
import { STATE_LABELS, currentlyWithLabel, normalizeLifecycle } from "../domain/lifecycle.js";
import RepositorySearchDialog from "./repository-search.jsx";
import { readDocx } from "../domain/docx.js";
import { starterMsa } from "../domain/playbook.js";
import { riskTone, scoreDocumentRisk, scoresByClause } from "../domain/risk.js";
import Access from "./access.jsx";
import { DEFAULT_WORKSPACE_POLICY } from "../domain/workspace-policy.js";
import WordHeader from "../word/word-pane.jsx";
import { ReviewVendorRecord } from "./vendor-record.jsx";
import "@fontsource/source-serif-4/latin-400.css";
import "@fontsource/source-serif-4/latin-600.css";
import "@fontsource/source-serif-4/latin-700.css";
import "./style.css";
import "./upgrade.css";
import "./workspace.css";

const params = new URLSearchParams(location.search);
const key = "quill.user" + (word ? ".word" : "");
const initialName =
  params.get("as") || sessionStorage.getItem(key) || (word ? "Word Reviewer" : "Alex Morgan");
const url = (id) => "?id=" + encodeURIComponent(id);

function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function App({ role = "owner", protectedMode = false, name: login, username, manageAccess }) {
  const current = useRef(null),
    citationRef = useRef(null),
    assistantLauncher = useRef(null),
    bridge = useRef(null),
    timer = useRef(null),
    uploader = useRef(null);
  const [doc, setDoc] = useState(null),
    [name, setName] = useState(login || initialName);
  const [id, setId] = useState(params.get("id") || "sample");
  const [lastReviewId, setLastReviewId] = useState(params.get("id") || "");
  const [online, setOnline] = useState(false),
    [people, setPeople] = useState([]);
  const [modal, show] = useState(null),
    [notice, setNotice] = useState(""),
    [error, setError] = useState("");
  const [tab, setTabState] = useState("Suggestions"),
    [inspector, setInspector] = useState("TASKS"),
    [filter, filterBy] = useState("All priorities");
  const setTab = (next) => {
    setTabState(next);
    setInspector("TASKS");
  };
  const [selected, select] = useState(null),
    [visible, toggle] = useState(innerWidth > 1130);
  const [markup, setMarkup] = useState("All markup"),
    [zoom, setZoom] = useState(100),
    [drawer, setDrawerOpen] = useState(false);
  const [connected, setConnected] = useState(false);
  const [remoteRisk, setRemoteRisk] = useState(null);
  const [workspacePolicy, setWorkspacePolicy] = useState(DEFAULT_WORKSPACE_POLICY);
  const [firstPass, setFirstPass] = useState(null);
  const [playbookDraft, setPlaybookDraft] = useState(null);
  const [wordSelection, setWordSelection] = useState(null);
  const [range, setRange] = useState(null);
  const [source, setSource] = useState(null);
  const [highlightId, setHighlightId] = useState("");
  const [editing, setEditing] = useState(null);
  const [trackChanges, setTrackChangesState] = useState(() => sessionStorage.getItem("quill.trackChanges") !== "off");
  const setTrackChanges = (on) => {
    sessionStorage.setItem("quill.trackChanges", on ? "on" : "off");
    setTrackChangesState(on);
  };
  const author = useRef(name);
  const [search, find] = useState(null);
  const [repoSearchOpen, setRepoSearchOpen] = useState(false);
  const { route, navigate } = useNavigation(() => show(null), current);
  const [navOpen, setNavOpen] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const [assistantThread, setAssistantThread] = useState("");
  const [assistantAnchor, setAssistantAnchor] = useState(null);
  const [assistantTransfer, setAssistantTransfer] = useState(null);
  const reviewing = !word && route.view === "review";
  const drafting = !word && route.view === "draft";
  const boundId = word ? id : route.id;
  const requestedId = boundId || id;
  function close() {
    // Dismissing a linked return should not reopen it on reload or insert
    // another history entry between the review and its originating queue.
    if (reviewing && (route.panel === "rounds" || route.panel === "timeline")) {
      navigate("review", { id: requestedId, clause: selected }, { replace: true });
      const restore = () =>
        (document.querySelector(".sections button.selected") ||
          document.querySelector(".paper .focus") ||
          document.querySelector("header .menu > button"))?.focus({ preventScroll: true });
      restore();
      requestAnimationFrame(restore);
      setTimeout(restore, 0);
    } else show(null);
  }
  function closeAssistant() {
    setAssistantOpen(false);
    const opener = assistantLauncher.current;
    if (opener?.isConnected && document.activeElement?.closest(".aqPanel")) opener.focus({ preventScroll: true });
    assistantLauncher.current = null;
  }
  function setDrawer(open) {
    if (open) setAssistantOpen(false);
    setDrawerOpen(open);
  }
  function toast(message) {
    clearTimeout(timer.current);
    setNotice(message);
    timer.current = setTimeout(() => setNotice(""), 3800);
  }
  function receive(next) {
    const first = next.id !== current.current?.id;
    if (!first && next.revision <= current.current.revision) return;
    current.current = next;
    setSource(null);
    setEditing(null);
    setDoc(next);
    if (first) {
      setPlaybookDraft(null);
      setRange(null);
      setWordSelection(null);
      setSource(null);
      setHighlightId("");
      setId(next.id);
      const c = next.changes.find((c) => c.status === "proposed") || next.changes.find(openChange);
      select(c?.clauseId || next.clauses[0].id);
      setTab(c?.status === "tracked" ? "Changes" : "Suggestions");
      setInspector("TASKS");
      filterBy("All priorities");
      find(null);
      setMarkup("All markup");
      document.querySelector(".stage")?.scrollTo(0, 0);
    }
  }
  const refresh = async (requested) => {
    const next = await response("/api/doc" + url(requested));
    if (!current.current || current.current.id === requested) receive(next);
  };
  useEffect(() => {
    const listener = (e) => {
      if (reviewing && (e.metaKey || e.ctrlKey) && e.key === "f" && !document.querySelector("dialog")) {
        e.preventDefault();
        toggle(true);
        find("");
      }
      if (
        !word &&
        (e.metaKey || e.ctrlKey) &&
        e.key.toLowerCase() === "k" &&
        !document.querySelector("dialog")
      ) {
        e.preventDefault();
        setRepoSearchOpen(true);
      }
      if (e.key === "Escape" && !document.querySelector("dialog")) {
        setEditing(null);
        find(null);
        setDrawer(false);
        setNavOpen(false);
        closeAssistant();
        setRepoSearchOpen(false);
      }
    };
    window.addEventListener("keydown", listener);
    const desktop = matchMedia("(min-width: 1131px)");
    const resize = () => {
      toggle(desktop.matches);
      setDrawer(false);
    };
    desktop.addEventListener("change", resize);
    return () => {
      window.removeEventListener("keydown", listener);
      desktop.removeEventListener("change", resize);
    };
  }, [reviewing]);
  useEffect(() => {
    if (!reviewing) return;
    const readRange = () => {
      const selection = window.getSelection();
      if (!selection?.rangeCount || selection.isCollapsed) return;
      const active = selection.getRangeAt(0);
      const el = active.startContainer.parentElement?.closest("[id^='clause-']");
      if (!el || !el.contains(active.endContainer)) return;
      const clauseId = el.id.slice(7),
        d = current.current;
      const p = d.clauses.find((c) => c.id === clauseId);
      if (!p) return;
      const before = document.createRange();
      before.selectNodeContents(el);
      before.setEnd(active.startContainer, active.startOffset);
      const plain = (r) => {
        const fragment = r.cloneContents();
        fragment.querySelectorAll("ins,button,.srOnly").forEach((e) => e.remove());
        return fragment.textContent;
      };
      const start = plain(before).length,
        quote = plain(active);
      if (
        !quote.trim() ||
        p.text.slice(start, start + quote.length) !== quote ||
        active.startContainer.parentElement?.closest("ins")
      ) {
        setRange(null);
        return;
      }
      setRange({
        clauseId,
        start,
        end: start + quote.length,
        quote,
        revision: d.revision,
      });
      select(clauseId);
    };
    document.addEventListener("selectionchange", readRange);
    return () => document.removeEventListener("selectionchange", readRange);
  }, [reviewing]);
  useEffect(() => {
    setNavOpen(false);
    if (reviewing && doc) document.title = doc.title + " · Quill";
  }, [route, doc?.title, reviewing]);
  useEffect(() => {
    if (!reviewing) setAssistantOpen(false);
  }, [route.view]);
  useEffect(() => {
    if ((reviewing || drafting) && route.id) setLastReviewId(route.id);
  }, [reviewing, drafting, route.id]);
  useEffect(() => {
    if (word || !route.id || current.current?.id === requestedId) return;
    const controller = new AbortController();
    setError("");
    response("/api/doc" + url(requestedId), { signal: controller.signal })
      .then((next) => {
        if (!controller.signal.aborted) receive(next);
      })
      .catch((e) => {
        if (!controller.signal.aborted) setError(e.message);
      });
    return () => controller.abort();
  }, [requestedId]);
  useEffect(() => {
    if (reviewing && route.panel === "rounds" && doc?.id === requestedId) show({ type: "rounds" });
    if (reviewing && route.panel === "timeline" && doc?.id === requestedId) show({ type: "timeline" });
  }, [route, doc?.id]);
  useEffect(() => {
    let live = true;
    response("/api/workspace-policy")
      .then((data) => live && setWorkspacePolicy(data.policy || DEFAULT_WORKSPACE_POLICY))
      .catch(() => live && setWorkspacePolicy(DEFAULT_WORKSPACE_POLICY));
    return () => {
      live = false;
    };
  }, [doc?.revision, route.view]);
  useEffect(() => {
    if (!doc?.id) {
      setRemoteRisk(null);
      return;
    }
    let live = true;
    setRemoteRisk(null);
    response(`/api/risk?id=${encodeURIComponent(doc.id)}`)
      .then((data) => live && setRemoteRisk(data.risk || null))
      .catch(() => live && setRemoteRisk(null));
    return () => {
      live = false;
    };
  }, [doc?.id, doc?.revision, workspacePolicy]);
  useEffect(() => {
    if (!reviewing || !route.clause || doc?.id !== requestedId) return;
    const clause = doc.clauses.find((c) => c.id === route.clause);
    if (!clause) return toast("This clause is no longer available.");
    jump(clause.id);
    const evidence = citationRef.current;
    citationRef.current = null;
    if (evidence?.clauseId === clause.id && evidence.docId === doc.id) reveal(evidence);
  }, [route, doc?.id]);
  useEffect(() => {
    author.current = name;
    sessionStorage.setItem(key, name);
    if (id !== requestedId) return;
    if (word || !route.id || current.current?.id === id) refresh(id).catch((e) => setError(e.message));
    if (!word && !reviewing && !drafting) return;
    const stream = new EventSource("/api/events" + url(id) + "&name=" + encodeURIComponent(name));
    stream.onopen = () => setOnline(true);
    stream.onerror = () => setOnline(false);
    stream.addEventListener("presence", (e) => setPeople(JSON.parse(e.data)));
    stream.addEventListener("update", (e) => {
      if (Number(e.data) > current.current?.revision) refresh(id).catch((e) => toast(e.message));
    });
    stream.addEventListener("progress", (e) => {
      const stage = JSON.parse(e.data);
      if (stage.status === "complete") {
        setFirstPass({
          running: false,
          status: "complete",
          stages: stage.stages || [],
          disclosure: stage.disclosure || null,
        });
        return;
      }
      setFirstPass((prev) => {
        const stages = [...(prev?.stages || []).filter((item) => item.id !== stage.id), stage];
        return { running: true, status: "running", stages };
      });
    });
    return () => stream.close();
  }, [id, name, requestedId, reviewing, drafting]);
  async function send(action) {
    const doc = current.current;
    try {
      if (action.type === "run") {
        show(null);
        if (!word) setDrawer(true);
        setFirstPass({ running: true, status: "running", stages: [] });
      }
      const next = await response("/api/action" + url(doc.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: { expectedRevision: doc.revision, ...action },
          author: author.current,
        }),
      });
      if (doc.id === current.current.id) {
        receive(next);
        if (!word && next.id !== doc.id) navigate("review", { id: next.id });
      }
      if (action.type === "run") {
        setFirstPass({
          running: false,
          status: "complete",
          stages: next.firstPassTrace?.stages || [],
          disclosure: next.scopeDisclosure || null,
        });
      }
      if (next.aiError) toast(next.aiError);
      return next;
    } catch (e) {
      if (action.type === "run") setFirstPass(null);
      toast(e.message);
      refresh(doc.id).catch(() => {});
      throw e;
    }
  }
  async function act(action, msg) {
    try {
      const d = await send(action);
      close();
      if (msg) toast(msg);
      return d;
    } catch {
      return null;
    }
  }
  function focus(clauseId, { scroll = true, panel = true, evidence = null, issueId = "" } = {}) {
    setSource(evidence ? { clauseId, ...evidence } : null);
    setHighlightId(issueId);
    if (clauseId !== selected) setRange(null);
    select(clauseId);
    if (word) bridge.current?.focus(clauseId, evidence)?.catch?.((e) => toast(e.message));
    if (scroll) {
      const el = document.getElementById("clause-" + clauseId);
      el?.scrollIntoView({ behavior: "smooth", block: "center" });
    }
    if (panel)
      requestAnimationFrame(() =>
        document.getElementById("card-" + clauseId)?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
      );
  }
  function reveal(item) {
    const c = doc.clauses.find((c) => c.id === item.clauseId);
    const e = item.evidence || item;
    if (!c) return toast("Source no longer available. Rerun review.");
    if (e.quote && c.text.slice(e.start, e.end) !== e.quote)
      return toast("Source has changed. Rerun review.");
    close();
    if (inspector === "TASKS") jump(c.id);
    focus(c.id, {
      evidence: e.quote ? e : null,
      issueId: item.changeId || item.id || "",
    });
    if (innerWidth <= 835) setDrawer(false);
  }
  const selection = word ? wordSelection : range;
  async function captureSelection() {
    if (word && bridge.current?.captureSelection) return bridge.current.captureSelection();
    return selection?.revision === doc.revision ? selection : null;
  }
  function jump(clauseId, scroll = true) {
    const c = doc.changes.find((c) => openChange(c) && c.clauseId === clauseId);
    if (c) {
      setTab(c.status === "tracked" ? "Changes" : "Suggestions");
      filterBy("All priorities");
    } else if (doc.comments.some((c) => c.clauseId === clauseId)) setTab("Comments");
    focus(clauseId, { scroll });
    if (innerWidth <= 1130) toggle(false);
  }
  function thread(clauseId) {
    setTab("Comments");
    setDrawer(true);
    focus(clauseId, { scroll: false });
  }
  function propose(clauseId) {
    startDocumentEdit(clauseId);
  }
  function startDocumentEdit(clauseId, range = null) {
    if (role === "viewer") return toast("Viewers can read the draft. Ask a reviewer to edit.");
    const clause = doc.clauses.find((item) => item.id === clauseId);
    const change = doc.changes.find((item) => item.clauseId === clauseId && openChange(item));
    if (change?.conflict || change?.escalated) return show({ type: "issue", id: change.id });
    if (clause?.nativeOnly) return toast("This paragraph requires Microsoft Word.");
    if (change?.status === "tracked") {
      jump(clauseId);
      toast("Accept or reject this change before editing.");
      requestAnimationFrame(() => document.getElementById("balloon-" + clauseId)?.scrollIntoView({ block: "center" }));
      return;
    }
    if (!canEditParagraph({ role, clause, change })) return;
    const source = workingText(clause, change);
    const span =
      range &&
      range.clauseId === clauseId &&
      range.revision === doc.revision &&
      source.slice(range.start, range.end) === range.quote
        ? range
        : null;
    setEditing({
      clauseId,
      draft: source,
      replacement: span?.quote || "",
      ...(span && { start: span.start, end: span.end, quote: span.quote }),
    });
    select(clauseId);
    requestAnimationFrame(() => document.getElementById("clause-" + clauseId)?.scrollIntoView({ block: "center" }));
  }
  async function commitDocumentEdit({ clauseId, after, reason, track, start, end, quote, replacement }) {
    const clause = doc.clauses.find((item) => item.id === clauseId);
    const change = doc.changes.find((item) => item.clauseId === clauseId && openChange(item));
    if (!clause) return toast("Paragraph removed");
    if (!canEditParagraph({ role, clause, change })) {
      if (change?.status === "tracked") toast("Accept or reject this change before editing.");
      return null;
    }
    const nextAfter = (
      after ??
      draftFromEdit({ clause, change, start, end, quote, replacement, draft: workingText(clause, change) })
    ).replace(/[\r\n]/g, " ");
    if (nextAfter === workingText(clause, change)) return toast("Change some text before proposing.");
    if (nextAfter === clause.text && change?.status === "proposed") {
      const dismissed = await act(
        { type: "decide", ids: [change.id], status: "dismissed", expectedRevision: doc.revision },
        "Suggestion dismissed",
      );
      setEditing(null);
      return dismissed;
    }
    try {
      const next = await send({
        type: "propose",
        id: change?.status === "proposed" ? change.id : undefined,
        clauseId,
        after: nextAfter,
        reason: reason || "Edited in the document",
      });
      const suggestion = next.changes.find((item) => item.clauseId === clauseId && item.status === "proposed");
      if (track && suggestion && !suggestion.escalated && !suggestion.conflict) {
        await send({
          type: "decide",
          ids: [suggestion.id],
          status: "tracked",
          expectedRevision: next.revision,
        });
        toast("Tracked change applied");
      } else if (suggestion?.escalated || suggestion?.conflict) {
        show({ type: "issue", id: suggestion.id });
        toast(suggestion.conflict ? "An owner must resolve competing proposals." : "Owner approval is required before tracking.");
      } else {
        toast("Suggestion proposed");
      }
      setEditing(null);
      setMarkup("All markup");
      focus(clauseId, { panel: false, scroll: true });
      return next;
    } catch {
      return null;
    }
  }
  async function openDoc(docId, citation, { keepConversation = false, turn } = {}) {
    if (bridge.current) return toast("Disconnect Word before switching documents.");
    if (!word) {
      // On desktop the conversation stays next to the highlighted source.
      // On a phone, dismiss the sheet to make the source readable.
      setAssistantOpen(keepConversation && innerWidth > 835);
      if (keepConversation) {
        setAssistantAnchor(citation ? { turn, docId, clauseId: citation.clauseId, start: citation.start } : null);
      }
      citationRef.current = citation?.quote ? { ...citation, docId } : null;
      navigate("review", { id: docId, clause: citation?.clauseId });
      return;
    }
    try {
      receive(await response("/api/doc" + url(docId)));
      close();
    } catch (e) {
      toast(e.message);
    }
  }
  if (!doc || (boundId && doc.id !== requestedId))
    return (
      <main className="loading" id="main" tabIndex={-1}>
        <Feather /> {error || "Opening Quill…"}
        {error && <a href="/">Back to Home</a>}
      </main>
    );
  const selectedClause = doc.clauses.find((c) => c.id === selected) || doc.clauses[0];
  const ctx = {
    doc,
    route,
    navigate,
    repoSearchOpen,
    openRepoSearch: () => setRepoSearchOpen(true),
    closeRepoSearch: () => setRepoSearchOpen(false),
    navOpen,
    setNavOpen,
    assistantOpen,
    setAssistantOpen,
    closeAssistant,
    assistantTransfer,
    setAssistantTransfer,
    lastReviewId,
    chooseMatter: (next) => {
      if (next && next !== current.current?.id) setId(next);
    },
    assistantThread,
    assistantAnchor,
    setAssistantThread: (threadId) => {
      setAssistantAnchor(null);
      setAssistantThread(threadId);
    },
    ask: (event) => {
      if (assistantOpen) return closeAssistant();
      assistantLauncher.current = event.currentTarget;
      setDrawer(false);
      setAssistantOpen(true);
    },
    act,
    name,
    setName,
    receive,
    people,
    online,
    modal,
    show,
    close,
    toast,
    selected: selectedClause.id,
    selectedClause,
    tab,
    setTab,
    inspector,
    setInspector,
    filter,
    filterBy,
    focus,
    jump,
    thread,
    propose,
    startDocumentEdit,
    commitDocumentEdit,
    editing,
    setEditing,
    trackChanges,
    setTrackChanges,
    openDoc,
    role,
    protectedMode,
    username: protectedMode ? username || null : undefined,
    manageAccess,
    send,
    wordSelection,
    setWordSelection,
    playbookDraft,
    setPlaybookDraft,
    setConnected,
    selection,
    captureSelection,
    reveal,
    source,
    highlightId,
    markup,
    setMarkup,
    zoom,
    setZoom,
    visible,
    toggle,
    drawer,
    setDrawer,
    search,
    find,
    upload: () => uploader.current.click(),
    connected,
    firstPass,
    workspacePolicy,
    risk:
      remoteRisk ||
      (doc
        ? scoreDocumentRisk(doc, {
            playbook: doc.settings?.playbook || starterMsa(),
            dealContext: [doc.settings?.context, doc.settings?.instructions, doc.settings?.projectInstructions]
              .filter(Boolean)
              .join("\n"),
            policy: workspacePolicy,
          })
        : null),
  };
  return (
    <Context.Provider value={ctx}>
      <input
        type="file"
        hidden
        ref={uploader}
        accept=".docx,.pdf,.png,.jpg,.jpeg"
        onChange={async (e) => {
          const f = e.target.files[0];
          e.target.value = "";
          if (!f) return;
          try {
            if (/\.(pdf|png|jpe?g)$/i.test(f.name)) {
              const dataBase64 = arrayBufferToBase64(await f.arrayBuffer());
              const preview = await response("/api/extract-intake", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  name: f.name,
                  dataBase64,
                  author: author.current,
                }),
              });
              show({ type: "extract-preview", preview });
            } else {
              const data = await readDocx(await f.arrayBuffer(), f.name);
              const next = await act({ type: "import", doc: data }, "Document opened");
              if (next) show({ type: "settings" });
            }
          } catch (e) {
            toast(e.message);
          }
        }}
      />
      {word ? (
        <div className="pane">
          <WordHeader bridge={bridge} />
          <Review />
        </div>
      ) : reviewing ? (
        <div className="desk">
          <SkipLink />
          <Sidebar compact />
          <Header />
          <main id="main" tabIndex={-1}>
            {visible && (
              <>
                <Outline />
                <Split side="outline" />
              </>
            )}
            <Manuscript />
            {(drawer || assistantOpen) && (
              <button
                className="scrim"
                aria-label="Close side panel"
                onClick={() => {
                  setDrawer(false);
                  closeAssistant();
                }}
              />
            )}
            <Split side="panel" />
            <div className={"reviewWrap " + (drawer || assistantOpen ? "open" : "")}>
              {assistantOpen ? <Assistant panel /> : <Review />}
            </div>
          </main>
        </div>
      ) : (
        <Workspace />
      )}
      {modal && <Dialogs key={modal.type} />}
      <RepositorySearchDialog open={repoSearchOpen} onClose={() => setRepoSearchOpen(false)} />
      {notice && !modal && (
        <div className="toast" role="status">
          {notice}
        </div>
      )}
      {modal && notice && <Notice message={notice} />}
    </Context.Provider>
  );
}
import { createPortal } from "react-dom";
function Notice({ message }) {
  const [el, set] = useState(null);
  useEffect(() => set(document.querySelector("dialog")), []);
  return (
    el &&
    createPortal(
      <div className="toast" role="status">
        {message}
      </div>,
      el,
    )
  );
}
function Split({ side }) {
  const outline = side === "outline";
  const [value, set] = useState(null);
  const lo = outline ? 170 : 340,
    hi = outline ? 320 : 505;
  const move = (el, n) => {
    const width = Math.max(lo, Math.min(hi, n));
    el.closest(".desk").style.setProperty("--" + side, width + "px");
    set(width);
  };
  const drag = useRef(null);
  return (
    <div
      className={"split " + side + "Grip"}
      tabIndex={0}
      role="separator"
      aria-orientation="vertical"
      aria-label={"Resize " + side}
      aria-valuemin={lo}
      aria-valuemax={hi}
      aria-valuenow={value ?? (outline ? 222 : 374)}
      onPointerDown={(e) => {
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        drag.current = {
          x: e.clientX,
          width: (outline ? el.previousElementSibling : el.nextElementSibling).offsetWidth,
        };
      }}
      onPointerMove={(e) => {
        if (drag.current)
          move(e.currentTarget, drag.current.width + (e.clientX - drag.current.x) * (outline ? 1 : -1));
      }}
      onLostPointerCapture={() => (drag.current = null)}
      onDoubleClick={(e) => {
        e.currentTarget.closest(".desk").style.removeProperty("--" + side);
        set(null);
      }}
      onKeyDown={(e) => {
        if (["ArrowRight", "ArrowLeft"].includes(e.key)) {
          e.preventDefault();
          const el = e.currentTarget;
          move(
            el,
            (outline ? el.previousElementSibling : el.nextElementSibling).offsetWidth +
              (e.key === "ArrowRight" ? 12 : -12) * (outline ? 1 : -1),
          );
        }
      }}
    />
  );
}
function Header() {
  const {
    show,
    doc,
    people,
    name,
    online,
    role,
    protectedMode,
    manageAccess,
    setDrawer,
    toggle,
    upload,
    navigate,
    setNavOpen,
    assistantOpen,
    ask,
    workspacePolicy,
  } = useDesk();
  return (
    <header>
      <Menu
        align="left"
        title="Switch document"
        label={
          <>
            <FileText className="fileMark" size={21} />
            <strong>{doc.title}</strong>
          </>
        }
      >
        <button onClick={() => navigate("contracts")}>
          <FolderOpen /> All documents
        </button>
        <button className="phoneAction" onClick={() => show({ type: "share" })}>
          <UserPlus /> Share review
        </button>
        <button className="phoneAction" onClick={() => show({ type: "compare" })}>
          <ArrowLeftRight /> Compare versions
        </button>
        <button disabled={role === "viewer"} onClick={upload}>
          <FileUp /> Open DOCX
        </button>
        <button disabled={role === "viewer"} onClick={upload}>
          <FileUp /> Open PDF or image
        </button>
        <button onClick={() => show({ type: "word" })}>
          <span className="wordLogo">W</span> Word add-in
        </button>
        <button onClick={() => show({ type: "history" })}>
          <History /> Version history
        </button>
        <button onClick={() => show({ type: "rounds" })}>
          <GitCompareArrows />
          Review returned changes
        </button>
        <button onClick={() => show({ type: "timeline" })}>
          <Clock3 />
          Negotiation timeline
        </button>
        <button onClick={() => show({ type: "brief" })}>
          <NotebookText />
          Brief & clause Q&A
        </button>
        <button onClick={() => show({ type: "project" })}>
          <FolderOpen />
          Matter project
        </button>
        <button onClick={() => navigate("approvals", { tab: "lifecycle" })}>
          <ShieldCheck />
          Governance &amp; Approvals
        </button>
        <button onClick={() => navigate("draft", { id: doc.id })}>
          <PenLine />
          Drafting canvas
        </button>
        <button onClick={() => navigate("intake")}>
          <FileUp />
          Guided Intake &amp; Assembly
        </button>
        <button onClick={() => navigate("portfolio")}>
          <Search />
          Portfolio &amp; matrix
        </button>
        <button onClick={() => navigate("obligations")}>
          <History />
          Obligations &amp; renewals
        </button>
        {role === "owner" && (
          <button onClick={() => show({ type: "rename" })}>
            <PenLine />
            Name this matter
          </button>
        )}
        <button onClick={() => manageAccess?.()}>
          <ShieldCheck />
          Workspace access
        </button>
        <button onClick={() => show({ type: "help" })}>
          <CircleHelp /> Quick guide
        </button>
      </Menu>
      {(() => {
        const lifecycle = normalizeLifecycle(doc, workspacePolicy);
        const withWhom = currentlyWithLabel(lifecycle.ballInCourt, lifecycle.state);
        return (
          <div className="matterLifecycle" aria-label="Contract lifecycle">
            <button
              type="button"
              className="clmPill info lifecyclePill"
              onClick={() => navigate("approvals", { id: doc.id, tab: "lifecycle" })}
            >
              {STATE_LABELS[lifecycle.state] || "Draft"}
            </button>
            {withWhom && (
              <span className={`clmPill ${lifecycle.ballInCourt === "external" ? "warning" : lifecycle.ballInCourt === "agents" ? "ok" : "neutral"}`}>
                Currently with {withWhom}
              </span>
            )}
          </div>
        );
      })()}
      <ReviewVendorRecord />
      <Icon
        icon={PanelLeft}
        className="wsMenuBtn"
        label="Workspace navigation"
        onClick={() => setNavOpen(true)}
      />
      <Icon
        icon={Sparkles}
        className="wsMenuBtn"
        label="Ask Quill panel"
        aria-expanded={assistantOpen}
        aria-controls={assistantOpen ? "ask-quill-panel" : undefined}
        onClick={ask}
      />
      <button className="version" onClick={() => show({ type: "history" })}>
        v{doc.revision}
        <ChevronDown size={12} />
      </button>
      <span className={"saved row " + (online ? "" : "offline")}>
        {online ? <CloudCheck size={17} /> : <CloudOff size={17} />}
        {online ? "Saved" : "Offline"}
      </span>
      <div className="push" />
      <button className="account" onClick={() => manageAccess?.()} title="Workspace access">
        <ShieldCheck />
        {protectedMode ? role : "Local demo"}
      </button>
      <button className="avatars" title="Reviewers" onClick={() => show({ type: "share" })}>
        {[...new Set([name, ...people])].slice(0, 3).map((n) => (
          <Avatar name={n} key={n} />
        ))}
      </button>
      <button className="outline share" title="Share review" onClick={() => show({ type: "share" })}>
        <UserPlus />
        <span>Share</span>
      </button>
      <span className="divide" />
      <button className="outline compare" title="Compare versions" onClick={() => show({ type: "compare" })}>
        <ArrowLeftRight />
        <span>Compare</span>
      </button>
      <button
        className="primary"
        aria-label="Export"
        title="Preview recipient copy"
        disabled={role === "viewer"}
        onClick={() => show({ type: "export" })}
      >
        <Download />
        <span>Export</span>
      </button>
      <Icon
        icon={PanelRight}
        className="mobile"
        label="Open review"
        onClick={() => {
          toggle(false);
          setDrawer(true);
        }}
      />
    </header>
  );
}
function Outline() {
  const { doc, selected, jump, toggle, search, find, show, upload, role, risk } = useDesk();
  const active = headingFor(doc, selected).id;
  const headings = doc.clauses.filter((c) => c.kind === "heading");
  const list = search
    ? doc.clauses.filter((c) => c.text.toLowerCase().includes(search.toLowerCase()))
    : headings.length
      ? headings
      : doc.clauses;
  const byClause = scoresByClause(risk);
  const ranked = (risk?.rankedIssues || risk?.clauseScores || []).filter((item) => Number.isFinite(item.score));
  return (
    <>
      <button className="outlineScrim" aria-label="Close outline" onClick={() => toggle(false)} />
      <aside className="outlinePanel">
        <div className="line">
          <h3>Outline</h3>
          <Icon icon={PanelLeft} label="Hide outline" onClick={() => toggle(false)} />
        </div>
        {ranked.length > 0 && (
          <div className="rankedIssues" aria-label="Issues ranked 0 to 100">
            <h4>Ranked issues</h4>
            {ranked.map((item) => (
              <button key={`${item.clauseId}-${item.ruleId}-${item.changeId || item.findingId || item.rank}`} onClick={() => jump(item.clauseId)}>
                <span className={"riskScorePill " + riskTone(item.score)} title={`Risk ${item.score} of 100`}>
                  {item.score}
                </span>
                <div className="rankedTitle">{item.title}</div>
              </button>
            ))}
          </div>
        )}
        <label className="searchBar">
          <Search size={16} />
          <input
            autoFocus={search !== null}
            key={search === null ? "idle" : "active"}
            placeholder="Find in document"
            value={search || ""}
            onChange={(e) => find(e.target.value)}
          />
          {search ? (
            <Icon icon={X} label="Clear search" onClick={() => find(null)} />
          ) : (
            <kbd>{/Mac/.test(navigator.platform) ? "⌘" : "Ctrl"} F</kbd>
          )}
        </label>
        <div className="sections">
          {!list.length && <p>No matches</p>}
          {list.map((h, i) => {
            const pos = doc.clauses.indexOf(h);
            const dest =
              h.kind === "heading" && !search && doc.clauses[pos + 1]?.kind === "p"
                ? doc.clauses[pos + 1].id
                : h.id;
            const c = doc.changes.find((c) => openChange(c) && c.clauseId === dest);
            const scored = byClause.get(dest) || byClause.get(h.id);
            const parts = h.text.match(/^(\d+(?:\.\d+)*)\.\s+(.*)$/);
            const current = search ? h.id === selected : active === h.id;
            return (
              <button
                key={h.id}
                className={current ? "selected" : ""}
                aria-current={current ? "location" : undefined}
                onClick={() => jump(dest)}
              >
                <span>{parts?.[1] || pos + 1}</span>
                <div>{parts?.[2] || h.text || "Deleted text"}</div>
                {scored && (
                  <span className={"riskScorePill " + riskTone(scored.score)} title={`Risk ${scored.score} of 100`}>
                    {scored.score}
                  </span>
                )}
                {c && (
                  <i
                    className={"dot " + (c.status === "tracked" ? "blue" : c.priority)}
                    title={c.status === "tracked" ? "Tracked" : c.priority + " priority"}
                  />
                )}
              </button>
            );
          })}
        </div>
        <div className="outlineBottom">
          <button onClick={() => show({ type: "brief" })}>
            <NotebookText />
            Brief & clause Q&A
          </button>
          <button onClick={() => show({ type: "rounds" })}>
            <GitCompareArrows />
            Returned drafts
          </button>
          <button onClick={() => show({ type: "timeline" })}>
            <Clock3 />
            Negotiation timeline
          </button>
          <button disabled={role === "viewer"} onClick={upload}>
            <FileUp />
            Open DOCX
          </button>
          <button onClick={() => show({ type: "word" })}>
            <span className="wordLogo">W</span>Word add-in
          </button>
        </div>
      </aside>
    </>
  );
}
function Manuscript() {
  const {
    doc,
    zoom,
    setZoom,
    markup,
    setMarkup,
    toggle,
    visible,
    show,
    selected,
    propose,
    jump,
    thread,
    search,
    selection,
    source,
    role,
    setDrawer,
    risk,
    firstPass,
    editing,
  } = useDesk();

  const changes = new Map(doc.changes.filter(openChange).map((c) => [c.clauseId, c]));
  const comments = new Set(doc.comments.filter((c) => !c.resolved).map((c) => c.clauseId));
  const byClause = scoresByClause(risk);
  const ticks = doc.clauses.filter((c) => c.kind === "p" && !c.pendingInsert);
  const ranked = (risk?.rankedIssues || risk?.clauseScores || []).filter((item) => Number.isFinite(item.score));
  return (
    <section className="workspace">
      <div className="tools">
        <Icon
          icon={PanelLeft}
          className={"icon outlineToggle " + (visible ? "hide" : "")}
          label="Show outline"
          onClick={() => toggle(true)}
        />
        <div className="row zoom">
          <Icon icon={Minus} label="Zoom out" disabled={zoom <= 70} onClick={() => setZoom(zoom - 10)} />
          <button onClick={() => setZoom(100)} title="Reset zoom">
            {zoom}%
          </button>
          <Icon icon={Plus} label="Zoom in" disabled={zoom >= 160} onClick={() => setZoom(zoom + 10)} />
        </div>
        <span className="divide" />
        <Menu
          align="left"
          title="Display markup"
          label={
            <>
              <Eye />
              {markup}
            </>
          }
        >
          {["All markup", "Tracked only", "Clean draft", "Accepted text"].map((m) => (
            <button key={m} onClick={() => setMarkup(m)}>
              {m}
              {m === markup && <Check />}
            </button>
          ))}
        </Menu>
        <div className="push" />
        {selection?.revision === doc.revision && (
          <button
            className="checkSelected"
            disabled={role === "viewer"}
            title="Check selection"
            onClick={() => show({ type: "settings", selection })}
          >
            <MousePointer2 />
            Check selection
          </button>
        )}
        <TrackChangesToggle />
        <button
          disabled={role === "viewer"}
          title="Edit selected paragraph in the document"
          onClick={() => propose(selected)}
        >
          <PenLine />
          <span>Suggest edit</span>
        </button>
        <button
          disabled={role === "viewer"}
          title="Rewrite selected paragraph"
          onClick={() => {
            if (doc.clauses.find((clause) => clause.id === selected)?.nativeOnly)
              return toast("This paragraph requires Microsoft Word.");
            show({ type: "rewrite", clauseId: selected });
          }}
        >
          <ScanText />
          <span>Rewrite</span>
        </button>
        <span className="divide" />
        <Icon
          icon={MessageSquarePlus}
          label="Add comment"
          disabled={role === "viewer"}
          size={18}
          onClick={() => show({ type: "comment", clauseId: selected })}
        />
      </div>
      <SelectionBar />
      {(firstPass || doc.firstPassTrace) && (
        <FirstPassTrace
          trace={firstPass || { ...doc.firstPassTrace, status: "complete" }}
          compact
        />
      )}
      {!visible && !editing && ranked.length > 0 && (
        <div className="phoneRanked" aria-label="Ranked review issues">
          <div className="phoneRankedHead">
            <strong>Ranked issues</strong>
            <button type="button" className="outline" onClick={() => toggle(true)}>
              Outline
            </button>
            <button type="button" className="outline" onClick={() => setDrawer(true)}>
              Inspector
            </button>
          </div>
          <div className="phoneRankedList">
            {ranked.slice(0, 7).map((item) => (
              <button
                key={`${item.clauseId}-${item.ruleId}-${item.changeId || item.findingId || item.rank}`}
                type="button"
                onClick={() => {
                  jump(item.clauseId);
                  setDrawer(true);
                }}
              >
                <span className={"riskScorePill " + riskTone(item.score)} title={`Risk ${item.score} of 100`}>
                  {item.score}
                </span>
                <span className="rankedTitle">{item.title}</span>
              </button>
            ))}
          </div>
        </div>
      )}
      <div className="stage">
        <aside className="riskMinimap" aria-label="Risk minimap">
          {ticks.map((clause) => {
            const scored = byClause.get(clause.id);
            const tone = riskTone(scored?.score);
            return (
              <button
                key={clause.id}
                className={"riskTick " + tone}
                title={
                  scored
                    ? `${headingFor(doc, clause.id).text.replace(/^\d+\.\s*/, "")} · risk ${scored.score} of 100`
                    : headingFor(doc, clause.id).text.replace(/^\d+\.\s*/, "")
                }
                onClick={() => jump(clause.id)}
              />
            );
          })}
        </aside>
        <article className="paper" style={{ "--zoom": zoom / 100 }}>
          {doc.clauses.map((c) => {
            if (c.pendingInsert && !changes.get(c.id)) return null;
            const change = changes.get(c.id),
              active = selected === c.id;
            const highlight = search && c.text.toLowerCase().includes(search.toLowerCase());
            const render =
              change &&
              (markup === "All markup" || (markup === "Tracked only" && change.status === "tracked"));
            const plain = change?.status === "tracked" && markup === "Clean draft" ? change.after : c.text;
            const cited = source?.clauseId === c.id && c.text.slice(source.start, source.end) === source.quote;
            const Tag = c.kind === "title" ? "h1" : c.kind === "heading" ? "h2" : "p";
            const editingHere = editing?.clauseId === c.id;
            const paragraph = editingHere ? (
              <InlineEditor clause={c} change={change} />
            ) : (
              <Tag
                id={"clause-" + c.id}
                aria-describedby={cited && change ? `pending-${c.id}` : undefined}
                tabIndex={0}
                className={
                  (active ? "focus " : "") + (highlight ? "match " : "") + (render ? change.status : "")
                }
                onClick={() => jump(c.id, false)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") jump(c.id, false);
                }}
                title={role !== "viewer" && c.kind === "p" ? "Double-click to edit this paragraph" : undefined}
                onDoubleClick={() => role !== "viewer" && propose(c.id)}
              >
                {cited ? (
                  <>
                    {c.text.slice(0, source.start)}
                    <mark>{source.quote}</mark>
                    {c.text.slice(source.end)}
                  </>
                ) : render ? (
                  <Diff {...change} />
                ) : c.id === "intro" && doc.id && plain.includes("Northstar Labs, Inc.") ? (
                  plain
                    .split(/(Northstar Labs, Inc\.|Meridian Studio LLC)/)
                    .map((s, i) => (i % 2 ? <b key={i}>{s}</b> : s))
                ) : (
                  plain || <em>Empty paragraph</em>
                )}
                {comments.has(c.id) ? (
                  <button
                    className="marginNote"
                    title="Read comments"
                    onClick={(e) => {
                      e.stopPropagation();
                      thread(c.id);
                    }}
                  >
                    <MessageSquare size={16} />
                  </button>
                ) : (
                  render && (
                    <button
                      className="marginNote edit"
                      title="Review wording"
                      onClick={(e) => {
                        e.stopPropagation();
                        jump(c.id, false);
                        document.getElementById("balloon-" + c.id)?.scrollIntoView({ block: "center" });
                      }}
                    >
                      <PenLine size={14} />
                    </button>
                  )
                )}
              </Tag>
            );
            // Keep the pending comparison outside the accepted paragraph so
            // selections and the citation's offsets still address its text.
            return (
              <Fragment key={c.id}>
                {paragraph}
                {cited && change && (
                  <PendingEdit
                    id={`pending-${c.id}`}
                    status={change.status}
                    change={change.before === c.text && change.after !== c.text ? change : null}
                  />
                )}
                {render && !editingHere && <ReviewBalloon change={change} />}
              </Fragment>
            );
          })}
          <div className="endMark">◆</div>
        </article>
      </div>
    </section>
  );
}
createRoot(document.getElementById("root")).render(<Access>{(props) => <App {...props} />}</Access>);
