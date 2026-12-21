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
import { Icon, Menu, link, response, useDesk } from "../client/ui.jsx";
import { readDocx } from "../domain/docx.js";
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
  const { doc, role, connected, setConnected, wordSelection, setWordSelection, show, toast, online, receive } =
    desk;
  const current = useRef(desk);
  current.current = desk;
  const active = useRef(false);
  const [host, setHost] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState({});
  const [compare, setCompare] = useState(false);
  const [dropping, setDropping] = useState(false);
  const [dropNote, setDropNote] = useState("");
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
  async function attachFiles(fileList) {
    if (viewer || busy) return;
    const files = [...fileList].filter((file) => /\.(txt|docx)$/i.test(file.name));
    if (!files.length) return toast("Drop a TXT or DOCX file for extra context.");
    setBusy(true);
    try {
      let project = await response("/api/projects?reviewId=" + encodeURIComponent(doc.id));
      if (!project) {
        const created = await response("/api/projects?id=" + encodeURIComponent(doc.id), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            type: "create",
            name: `${doc.title} context`,
            instructions: "",
            reviewId: doc.id,
          }),
        });
        project = created.project;
        if (created.doc) receive(created.doc);
      }
      for (const file of files) {
        const txt = /\.txt$/i.test(file.name);
        if (file.size > (txt ? 200000 : 20 * 1024 * 1024)) throw Error("Choose a smaller file.");
        const text = txt
          ? await file.text()
          : (await readDocx(await file.arrayBuffer(), file.name)).clauses.map((c) => c.text).join("\n");
        if (!text.trim()) throw Error("No text found in this file.");
        if (text.length > 50000) throw Error("Attachment must be 50,000 characters or less.");
        project = await response("/api/projects?id=" + encodeURIComponent(doc.id), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "attach", projectId: project.id, name: file.name, text }),
        });
      }
      setDropNote(`${project.attachments.length} context file${project.attachments.length === 1 ? "" : "s"} attached`);
      toast("Context files attached to this matter");
    } catch (error) {
      toast(error.message || "Could not attach that file.");
    } finally {
      setBusy(false);
      setDropping(false);
    }
  }
  return (
    <div
      className={`wordBar${quote ? " withQuote" : ""}${dropping ? " dropping" : ""}`}
      aria-label="Quill for Word"
      role="region"
      onDragEnter={(event) => {
        if (viewer) return;
        event.preventDefault();
        setDropping(true);
      }}
      onDragOver={(event) => {
        if (viewer) return;
        event.preventDefault();
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setDropping(false);
      }}
      onDrop={(event) => {
        event.preventDefault();
        attachFiles(event.dataTransfer.files);
      }}
    >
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
            <span className={`wordSync ${online ? "live" : ""}`} role="status" title="Web Desk sync">
              Sync • {online ? "Web Desk" : "offline"}
            </span>
            <button className="wordAction" onClick={() => show({ type: "word" })}>
              30-second setup
            </button>
          </>
        ) : !connected ? (
          <>
            <button
              className="wordAction primary"
              disabled={busy}
              onClick={() => connect("pull")}
              title="Import Word text, revisions and comments into a new Quill review"
            >
              <CheckCheck />
              {busy ? "Connecting…" : "Review open document"}
            </button>
            <span className={`wordSync ${online ? "live" : ""}`} role="status" title="Web Desk sync">
              Sync • {online ? "Web Desk" : "offline"}
            </span>
          </>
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
            <span className={`wordSync ${online ? "live" : ""}`} role="status" title="Web Desk sync">
              Sync • {online ? "Web Desk" : "offline"}
            </span>
            <button className="wordAction outline" disabled={pending || locked} onClick={capture}>
              <MousePointer2 />
              Check selection
            </button>
          </>
        )}
      </div>
      {!viewer && (
        <div className="wordDrop" aria-label="Drop extra context files">
          {dropping ? "Drop TXT or DOCX files to attach" : dropNote || "Drop extra context files here"}
        </div>
      )}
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
