import { useEffect, useRef, useState } from "react";
import {
  ArrowUpRight,
  CheckCheck,
  CloudCheck,
  CopyPlus,
  Files,
  Feather,
  Link2,
  MousePointer2,
  RefreshCw,
  ShieldCheck,
  Unplug,
  UserPlus,
  X,
} from "lucide-react";
import { Icon, Menu, link, useDesk } from "../client/ui.jsx";
import { connectWord } from "./word.js";
import "./word-pane.css";

function Recovery({ status, close, recover, busy, disconnect }) {
  const ref = useRef(null);
  useEffect(() => {
    const dialog = ref.current;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} className="wordRecovery" onCancel={close} aria-labelledby="wordCompare">
      <div className="line">
        <h2 id="wordCompare">Compare copies</h2>
        <Icon icon={X} label="Close comparison" onClick={close} />
      </div>
      <p role="alert">{status.message}</p>
      <div className="wordDifferences">
        {status.items?.map((item, index) => (
          <section key={index}>
            <strong>
              {item.label}
              {item.conflict && " · Both edited"}
            </strong>
            <small>Word</small>
            <p>{item.word ?? "Absent"}</p>
            <small>Quill</small>
            <p>{item.quill ?? "Absent"}</p>
          </section>
        ))}
      </div>
      <p>
        {status.canMerge
          ? "Merge keeps independent changes from both copies. It checks both again before writing."
          : "Save both copies. Reconcile wording or decisions in Word and the web review, then retry. Check for partial writes and verify Track Changes first."}
      </p>
      <p>To keep them separate, disconnect and review the open document as a new review.</p>
      <div className="wordActions">
        {status.canMerge && (
          <button className="primary" disabled={busy} onClick={() => recover("merge")}>
            Merge independent edits
          </button>
        )}
        <button className="outline" disabled={busy} onClick={() => recover("retry")}>
          <RefreshCw />
          Retry sync
        </button>
        <button disabled={busy} onClick={disconnect}>
          Disconnect
        </button>
      </div>
    </dialog>
  );
}

export default function WordHeader({ bridge }) {
  const desk = useDesk();
  const { doc, role, connected, setConnected, wordSelection, setWordSelection, show, toast } = desk;
  const current = useRef(desk);
  current.current = desk;
  const active = useRef(false);
  const [host, setHost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({});
  const [compare, setCompare] = useState(false);
  const canEdit = () => active.current && ["owner", "reviewer"].includes(current.current.role);
  const viewer = !["owner", "reviewer"].includes(role);
  const paused = status.state === "paused";
  const pending = connected && status.state === "synced" && bridge.current?.pending();
  const quote = wordSelection && wordSelection.revision === doc.revision && wordSelection.quote;

  useEffect(() => {
    active.current = true;
    const office = globalThis.Office;
    office
      ?.onReady?.()
      .then((info) => {
        if (active.current) setHost(info.host === office.HostType.Word);
      })
      .catch(() => setHost(false));
    return () => {
      active.current = false;
      bridge.current?.stop();
      bridge.current = null;
    };
  }, [bridge]);

  function disconnect() {
    bridge.current?.stop();
    bridge.current = null;
    setConnected(false);
    setWordSelection(null);
    setCompare(false);
    setStatus({});
  }
  useEffect(() => {
    if (viewer && connected) disconnect();
    if (wordSelection && !quote) setWordSelection(null);
  }, [viewer, connected, wordSelection, quote]);

  async function run(work) {
    if (!canEdit() || busy) return;
    setBusy(true);
    try {
      await work();
    } catch (error) {
      if (active.current) toast(error.message || "Could not connect to Word.");
    } finally {
      if (active.current) setBusy(false);
    }
  }

  function connect(mode) {
    run(async () => {
      const connection = await connectWord({
        mode,
        canEdit,
        getDoc: () => current.current.doc,
        dispatch: (action) => current.current.send(action),
        onStatus(message, info = {}) {
          if (!active.current) return;
          if (info.state === "notice") return current.current.toast(message);
          if (info.state === "synced") setCompare(false);
          if (info.state === "paused") setWordSelection(null);
          setStatus({ message, ...info });
        },
      });
      if (!canEdit()) return connection.stop();
      bridge.current = connection;
      setConnected(true);
    });
  }
  function capture() {
    run(async () => {
      setWordSelection(null);
      const selection = await bridge.current.captureSelection();
      if (!canEdit() || !selection || selection.revision !== current.current.doc.revision) return;
      setWordSelection(selection);
      show({ type: "settings", selection });
    });
  }
  const locked = busy || ["writing", "saving"].includes(status.state);
  return (
    <div className={`wordBar${quote ? " withQuote" : ""}`} aria-label="Quill for Word" role="region">
      <div className="wordRow">
        <a
          className="wordReview"
          title={`Open ${doc.title} in Quill`}
          href={link(doc)}
          target="_blank"
          rel="noreferrer"
        >
          <Feather size={16} />
          <span>{doc.title}</span>
          <ArrowUpRight size={14} />
        </a>
        <Icon icon={UserPlus} label="Reviewers" size={16} onClick={() => show({ type: "share" })} />
        <Menu title="Word options" label="More">
          {host && !viewer && !connected && (
            <>
              <button disabled={busy} onClick={() => connect("resume")}>
                <Link2 />
                Resume matching review
              </button>
              <button disabled={busy} onClick={() => connect("push")}>
                <CopyPlus />
                Create copy in blank document
              </button>
            </>
          )}
          {connected && (
            <button disabled={locked} onClick={disconnect}>
              <Unplug />
              Disconnect Word
            </button>
          )}
          <button disabled={connected || busy} onClick={() => show({ type: "files" })}>
            <Files />
            Documents
          </button>
          <button onClick={() => show({ type: "project" })}>
            <Files />
            Matter project
          </button>
          <button onClick={() => show({ type: "brief" })}>
            <Files />
            Brief
          </button>
          {desk.manageAccess && (
            <button onClick={() => desk.manageAccess()}>
              <ShieldCheck />
              Workspace access
            </button>
          )}
        </Menu>
      </div>
      <div className="wordRow">
        {viewer ? (
          <small>View only · Sync requires reviewer access</small>
        ) : !host ? (
          <>
            <small>Word is not connected.</small>
            <button className="wordAction" onClick={() => show({ type: "word" })}>
              Setup guide
            </button>
          </>
        ) : !connected ? (
          <button
            className="wordAction primary"
            disabled={busy}
            onClick={() => connect("pull")}
            title="Import Word text, revisions and comments into a new Quill review"
          >
            <CheckCheck />
            {busy ? "Connecting…" : "Review open document"}
          </button>
        ) : paused ? (
          <>
            <span className="wordState attention" role="status" title={status.message}>
              Sync paused
            </span>
            <button className="wordAction outline" onClick={() => setCompare(true)}>
              Compare & recover
            </button>
          </>
        ) : (
          <>
            <span
              role="status"
              className={`wordState ${pending || locked ? "pending" : ""}`}
              title={status.message}
            >
              {pending || locked ? <RefreshCw /> : <CloudCheck />}
              <span>{pending ? "Pending writes" : status.message}</span>
            </span>
            <button className="wordAction outline" disabled={pending || locked} onClick={capture}>
              <MousePointer2 />
              Check selection
            </button>
          </>
        )}
      </div>
      {quote && connected && (
        <div className="wordQuote" title={quote}>
          “{quote}”
        </div>
      )}
      {paused && compare && (
        <Recovery
          status={status}
          close={() => setCompare(false)}
          busy={busy}
          disconnect={disconnect}
          recover={(method) => run(() => bridge.current[method]())}
        />
      )}
    </div>
  );
}
