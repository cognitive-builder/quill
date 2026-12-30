import { useEffect, useMemo, useState } from "react";
import { Scale } from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import "./specialists.css";

const CONNECTOR_LABELS = {
  playbooks: "Workspace playbooks",
  memory: "Counterparty memory",
  vendors: "Vendor directory",
  repository: "Workspace repository",
};

function draftFromPreset(preset) {
  return {
    id: preset.id,
    name: preset.name,
    summary: preset.summary,
    instructions: preset.instructions,
    knowledge: { ...preset.knowledge },
    memories: { ...preset.memories },
    connectors: [...(preset.connectors || [])],
  };
}

export default function Specialists() {
  const { route, navigate, role, toast, openDoc } = useDesk();
  const canRun = role !== "viewer";
  const canEdit = role === "owner" || role === "reviewer" || !role;
  const [catalog, setCatalog] = useState([]);
  const [matters, setMatters] = useState([]);
  const [runs, setRuns] = useState([]);
  const [selectedId, setSelectedId] = useState(route.agent || "sales_contract");
  const [docId, setDocId] = useState(route.id || "");
  const [draft, setDraft] = useState(null);
  const [activeRun, setActiveRun] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const selected = catalog.find((item) => item.id === selectedId) || catalog[0];

  async function load() {
    const [specialists, list] = await Promise.all([response("/api/specialists"), response("/api/list")]);
    setCatalog(specialists.catalog || []);
    setRuns(specialists.runs || []);
    setMatters(list || []);
    if (!docId && list?.[0]?.id) setDocId(route.id || list[0].id);
  }

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, []);

  useEffect(() => {
    if (selected) setDraft(draftFromPreset(selected));
  }, [selected?.id, catalog]);

  const latestForMatter = useMemo(
    () => runs.find((item) => item.docId === docId && item.presetId === selectedId) || null,
    [runs, docId, selectedId],
  );

  async function saveConfig(event) {
    event.preventDefault();
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const saved = await response("/api/specialists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "save", preset: draft }),
      });
      setCatalog(saved.catalog);
      toast("Specialist configuration saved");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function runAgent() {
    if (!docId || !selectedId) return;
    setBusy(true);
    setError("");
    try {
      const result = await response("/api/specialists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "run", presetId: selectedId, docId }),
      });
      setActiveRun(result.run);
      setRuns(result.runs || []);
      requestAnimationFrame(() => document.getElementById("specialist-brief")?.scrollIntoView({ block: "start" }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function act(type) {
    const run = activeRun || latestForMatter;
    if (!run) return;
    setBusy(true);
    setError("");
    try {
      const result = await response("/api/specialists", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type, runId: run.id }),
      });
      setActiveRun(result.run);
      setRuns(result.runs || []);
      if (type === "take_over") {
        toast("You took over this exception brief");
        openDoc(run.docId);
      }
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const run = activeRun || latestForMatter;
  const brief = run?.brief;

  return (
    <div className="spPage">
      <p className="spIntro">
        Specialist agents review a matter against a named playbook, workspace memory, and recorded vendor facts.
        In-playbook reviews clear on the deterministic first pass. Playbook breaches open an exception brief.
        Approve and send prepares a draft. Quill does not send email.
      </p>
      {error && <p className="clmSub" role="alert">{error}</p>}
      <div className="spToolbar">
        <label>
          Matter
          <select aria-label="Matter" value={docId} onChange={(event) => setDocId(event.target.value)}>
            {matters.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title || item.matter || item.id}
              </option>
            ))}
          </select>
        </label>
        <button className="primary" type="button" disabled={!canRun || busy || !docId} onClick={runAgent}>
          Run specialist
        </button>
      </div>
      <div className="spGrid" role="list">
        {catalog.map((preset) => (
          <button
            key={preset.id}
            type="button"
            role="listitem"
            className="spCard"
            aria-pressed={preset.id === selectedId}
            onClick={() => {
              setSelectedId(preset.id);
              setActiveRun(null);
              navigate("specialists", { id: docId, agent: preset.id });
            }}
          >
            <strong>
              <Scale size={14} /> {preset.name}
            </strong>
            <p>{preset.summary}</p>
            <div className="spMeta">
              <span className="clmPill info">{preset.knowledge.playbookId}</span>
              <span className="clmPill neutral">Memory</span>
            </div>
          </button>
        ))}
      </div>
      {run && (
        <section className="clmCard spBrief" id="specialist-brief" aria-live="polite">
          <div className="clmCardHead">
            <strong>{run.presetName}</strong>
            <span className={`clmPill ${run.inPlaybook ? "ok" : "warning"}`}>
              {run.inPlaybook ? "In playbook" : "Exception brief"}
            </span>
          </div>
          <p>{run.summary}</p>
          <div className="spMeta">
            <span className="clmPill info">Mode: {run.mode}</span>
            <span className="clmPill neutral">Rules checked: {run.firstPass.rulesChecked}</span>
            <span className="clmPill ok">Passed: {run.firstPass.passed}</span>
          </div>
          {brief && (
            <>
              <p>{brief.summary}</p>
              {brief.breaches.map((item) => (
                <article className="spDiff" key={`${item.ruleId}-${item.title}`}>
                  <strong>
                    {item.title} · {item.outcome}
                  </strong>
                  <p className="clmSub">{item.reason}</p>
                  {item.clauseDiff?.before && (
                    <>
                      <small>Current clause</small>
                      <pre>{item.clauseDiff.before}</pre>
                    </>
                  )}
                  {item.clauseDiff?.changed && (
                    <>
                      <small>Playbook proposal</small>
                      <pre>{item.clauseDiff.after}</pre>
                    </>
                  )}
                  {item.citation && (
                    <button
                      type="button"
                      className="outline"
                      onClick={() => openDoc(item.citation.docId, item.citation)}
                    >
                      Open cited clause
                    </button>
                  )}
                </article>
              ))}
              <article className="spDiff">
                <strong>Counterparty memory</strong>
                <p>{brief.memory.quote}</p>
              </article>
              <div className="spActions">
                <button className="primary" type="button" disabled={!canRun || busy} onClick={() => act("approve_draft")}>
                  Approve and send
                </button>
                <button className="outline" type="button" disabled={!canRun || busy} onClick={() => act("take_over")}>
                  Take over
                </button>
              </div>
              {brief.draft && (
                <div>
                  <p className="clmSub">Draft ready. Quill does not send this message.</p>
                  <div className="spDraft">{brief.draft.body}</div>
                </div>
              )}
            </>
          )}
        </section>
      )}
      {draft && (
        <form className="clmCard spConfig" onSubmit={saveConfig}>
          <div className="clmCardHead">
            <strong>{draft.name} configuration</strong>
            <span className="clmPill info">Instructions · Knowledge · Memories · Connectors</span>
          </div>
          <label>
            Instructions
            <textarea
              aria-label="Specialist instructions"
              value={draft.instructions}
              onChange={(event) => setDraft({ ...draft, instructions: event.target.value })}
            />
          </label>
          <label>
            Knowledge playbook
            <select
              aria-label="Knowledge playbook"
              value={draft.knowledge.playbookId}
              onChange={(event) => setDraft({ ...draft, knowledge: { ...draft.knowledge, playbookId: event.target.value } })}
            >
              <option value="starter:msa">MSA starter</option>
              <option value="starter:nda">NDA starter</option>
              <option value="starter:dpa">DPA starter</option>
            </select>
          </label>
          <label>
            Memories
            <input aria-label="Memories pointer" value="Workspace counterparty memory" readOnly />
          </label>
          <fieldset className="spChecks">
            <legend>Connectors</legend>
            {Object.entries(CONNECTOR_LABELS).map(([id, label]) => (
              <label key={id}>
                <input
                  type="checkbox"
                  checked={draft.connectors.includes(id)}
                  onChange={(event) => {
                    const connectors = event.target.checked
                      ? [...draft.connectors, id]
                      : draft.connectors.filter((item) => item !== id);
                    setDraft({ ...draft, connectors });
                  }}
                />
                {label}
              </label>
            ))}
          </fieldset>
          <p className="clmSub">Connectors read workspace records. They do not send messages.</p>
          <button className="outline" disabled={!canEdit || busy}>
            Save configuration
          </button>
        </form>
      )}
    </div>
  );
}
