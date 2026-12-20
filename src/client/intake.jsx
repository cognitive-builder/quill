import { useEffect, useState } from "react";
import { FilePlus2, Download, ArrowRight, CheckCircle2, AlertTriangle, Database, Code2 } from "lucide-react";
import { Modal, useDesk } from "./ui.jsx";

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Request failed");
  return data;
}

function downloadBase64Docx(base64, fileName) {
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
  );
  a.download = fileName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 15000);
}

export default function IntakeModal() {
  const { openDoc, role, toast } = useDesk();
  const [tab, setTab] = useState("run");
  const [workflows, setWorkflows] = useState([]);
  const [sessions, setSessions] = useState([]);
  const [bus, setBus] = useState([]);
  const [selectedWfId, setSelectedWfId] = useState("wf-mutual-nda");
  const [buId, setBuId] = useState("bu-assessment-platforms");
  const [counterpartyName, setCounterpartyName] = useState("Halvorsen Analytics, Inc.");
  const [purpose, setPurpose] = useState("Evaluation of AI-assisted assessment analytics platform");
  const [effectiveDate, setEffectiveDate] = useState("2026-07-01");
  const [governingLaw, setGoverningLaw] = useState("New York");
  const [confidentialityYears, setConfidentialityYears] = useState("3");
  const [includeAiBan, setIncludeAiBan] = useState(true);
  const [paperOrigin, setPaperOrigin] = useState("our_paper");
  const [contractValueUsd, setContractValueUsd] = useState("35000");
  const [includesRegulatedData, setIncludesRegulatedData] = useState(false);
  const [result, setResult] = useState(null);
  const [lintInput, setLintInput] = useState(
    "{{ number_iterator() }}. Clause\n{%p if includeAiBan %}AI training prohibited.{%p endif %}",
  );
  const [lintResult, setLintResult] = useState(null);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [wfs, sess, buList] = await Promise.all([
        api("/api/workflows"),
        api("/api/workflows/sessions"),
        api("/api/business-units"),
      ]);
      setWorkflows(wfs);
      setSessions(sess);
      setBus(buList);
    } catch (e) {
      toast(e.message);
    }
  }

  useEffect(() => {
    refresh();
  }, []);

  async function runWorkflow(openAsReview = false) {
    setBusy(true);
    try {
      let variables = { counterpartyName, effectiveDate, businessUnitId: buId };
      if (selectedWfId === "wf-mutual-nda") {
        variables = {
          ...variables,
          purpose,
          governingLaw,
          confidentialityYears: Number(confidentialityYears) || 3,
          includeAiBan,
          signatories: [
            { fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridianglobal.example" },
            { fullName: "Dana Lindqvist", title: "General Counsel", email: "dana@halvorsen.example" },
          ],
        };
      } else if (selectedWfId === "wf-vendor-order") {
        variables = {
          ...variables,
          paperOrigin,
          paymentDays: 30,
          lineItems: [{ description: "Annual Platform Subscription", amount: Number(contractValueUsd) || 35000 }],
          signatories: [{ fullName: "Alex Morgan", title: "VP Legal" }],
        };
      } else {
        variables = {
          ...variables,
          contractValueUsd: Number(contractValueUsd) || 300000,
          includesRegulatedData,
        };
      }
      const res = await api("/api/workflows/sessions", {
        workflowId: selectedWfId,
        businessUnitId: buId,
        variables,
        openAsReview,
      });
      setResult(res);
      toast(
        res.session.status === "kicked_out"
          ? "Routed to Legal Review Desk via Kickout"
          : `Generated ${res.artifacts.length} deterministic DOCX packet(s)`,
      );
      await refresh();
    } catch (e) {
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  const canEdit = role !== "viewer";
  const currentWf = workflows.find((w) => w.id === selectedWfId);

  return (
    <Modal title="Guided Intake, Paper Deflection & Deterministic Assembly" wide>
      <div className="govWrap clmWrap">
        <div className="clmTabs" role="tablist">
          {[
            ["run", "Run Guided Intake", FilePlus2, null],
            ["data", "Data Manager", Database, sessions.length],
            ["lint", "Template Linter", Code2, null],
          ].map(([k, label, TabIcon, badge]) => (
            <button key={k} type="button" role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>
              <TabIcon size={14} />
              {label}
              {badge !== null && <span className="clmTabBadge">{badge}</span>}
            </button>
          ))}
        </div>

        {tab === "run" && (
          <div className="govSection">
            <div className="clmCard tinted">
              <div className="govGrid">
                <label>
                  Starter Workflow
                  <select
                    value={selectedWfId}
                    onChange={(e) => {
                      setSelectedWfId(e.target.value);
                      setResult(null);
                    }}
                  >
                    {workflows.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Business Unit (Policy Overrides)
                  <select value={buId} onChange={(e) => setBuId(e.target.value)}>
                    {bus.map((b) => (
                      <option key={b.id} value={b.id}>
                        {b.name} ({b.code})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              {currentWf && <p className="clmSub" style={{ margin: 0 }}>{currentWf.description}</p>}
            </div>

            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Deal Variables &amp; Conditional Clauses</strong>
                <span className="clmPill info">Zero-eval deterministic assembly</span>
              </div>
              <div className="govGrid">
                <label>
                  Counterparty Legal Name
                  <input value={counterpartyName} onChange={(e) => setCounterpartyName(e.target.value)} />
                </label>
                <label>
                  Effective Date
                  <input type="date" value={effectiveDate} onChange={(e) => setEffectiveDate(e.target.value)} />
                </label>

                {selectedWfId === "wf-mutual-nda" && (
                  <>
                    <label>
                      Business Purpose
                      <input value={purpose} onChange={(e) => setPurpose(e.target.value)} />
                    </label>
                    <label>
                      Governing Law (CSV Venue Lookup)
                      <select value={governingLaw} onChange={(e) => setGoverningLaw(e.target.value)}>
                        <option value="New York">New York</option>
                        <option value="Delaware">Delaware</option>
                        <option value="California">California</option>
                      </select>
                    </label>
                    <label>
                      Survival Term (Years)
                      <input
                        type="number"
                        value={confidentialityYears}
                        onChange={(e) => setConfidentialityYears(e.target.value)}
                      />
                    </label>
                    <label className="clmCheck">
                      <input
                        type="checkbox"
                        checked={includeAiBan}
                        onChange={(e) => setIncludeAiBan(e.target.checked)}
                      />
                      <span>Include AI Training Prohibition ({`{%p if %}`})</span>
                    </label>
                  </>
                )}

                {selectedWfId !== "wf-mutual-nda" && (
                  <>
                    <label>
                      Contract Value (USD)
                      <input
                        type="number"
                        value={contractValueUsd}
                        onChange={(e) => setContractValueUsd(e.target.value)}
                      />
                    </label>
                    {selectedWfId === "wf-vendor-order" ? (
                      <label>
                        Paper Origin
                        <select value={paperOrigin} onChange={(e) => setPaperOrigin(e.target.value)}>
                          <option value="our_paper">Our Paper (Standard Order Form)</option>
                          <option value="counterparty">Counterparty Paper (Test Deflection)</option>
                        </select>
                      </label>
                    ) : (
                      <label className="clmCheck">
                        <input
                          type="checkbox"
                          checked={includesRegulatedData}
                          onChange={(e) => setIncludesRegulatedData(e.target.checked)}
                        />
                        <span>Processes PII / Regulated Assessment Data</span>
                      </label>
                    )}
                  </>
                )}
              </div>

              {canEdit && (
                <div className="row" style={{ gap: 8, flexWrap: "wrap", paddingTop: 4 }}>
                  <button type="button" className="primary" disabled={busy} onClick={() => runWorkflow(false)}>
                    <FilePlus2 size={15} /> Run Deterministic Intake
                  </button>
                  <button type="button" className="outline" disabled={busy} onClick={() => runWorkflow(true)}>
                    Generate &amp; Open in Review Desk
                  </button>
                </div>
              )}
            </div>

            {result && (
              <div className="clmCard tinted">
                <div className="clmCardHead">
                  <strong>
                    {result.session.deflection?.action === "kickout_to_review_desk" ? (
                      <>
                        <AlertTriangle size={15} /> Kickout to Legal Review Desk
                      </>
                    ) : (
                      <>
                        <CheckCircle2 size={15} /> Assembly Complete
                      </>
                    )}
                  </strong>
                  <span
                    className={`clmPill ${
                      result.session.deflection?.action === "kickout_to_review_desk" ? "warning" : "ok"
                    }`}
                  >
                    {result.session.status} · {result.session.id}
                  </span>
                </div>
                <p style={{ margin: 0 }}>{result.session.deflection?.message}</p>
                {result.session.linkedReviewId && (
                  <div>
                    <button
                      type="button"
                      className="primary"
                      onClick={() => openDoc(result.session.linkedReviewId)}
                    >
                      Open Linked Review <ArrowRight size={14} />
                    </button>
                  </div>
                )}
                {result.artifacts?.map((art, i) => (
                  <div className="clmFeedRow" key={i}>
                    <code className="hashChip">{art.fileName}</code>
                    <button
                      type="button"
                      className="outline"
                      onClick={() => downloadBase64Docx(art.docxBase64, art.fileName)}
                    >
                      <Download size={14} /> Download DOCX
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {tab === "data" && (
          <div className="govSection">
            <div className="clmCardHead">
              <strong>Data Manager · Edit &amp; Regenerate / Cross-Workflow Push</strong>
              <span className="clmSub">Carry variables across NDA → Order Form → Enterprise SaaS</span>
            </div>
            {sessions.length === 0 ? (
              <div className="clmCard">
                <p className="clmSub" style={{ margin: 0 }}>
                  No intake sessions recorded yet. Run a starter workflow to populate Data Manager.
                </p>
              </div>
            ) : (
              sessions.map((s) => (
                <article className="checkCard" key={s.id}>
                  <div className="line">
                    <strong>
                      {s.workflowName} · {s.variables?.counterpartyName || s.id}
                    </strong>
                    <span className={`clmPill ${s.status === "kicked_out" ? "warning" : "ok"}`}>{s.status}</span>
                  </div>
                  <p>
                    Session <code className="hashChip">{s.id}</code> · Rev {s.revision} · Artifacts:{" "}
                    {s.generatedArtifacts?.length || 0}
                  </p>
                  {canEdit && (
                    <div className="row" style={{ gap: 6, flexWrap: "wrap" }}>
                      {s.linkedReviewId && (
                        <button type="button" className="outline" onClick={() => openDoc(s.linkedReviewId)}>
                          Open Review
                        </button>
                      )}
                      <button
                        type="button"
                        className="outline"
                        onClick={async () => {
                          const targetId = s.workflowId === "wf-mutual-nda" ? "wf-vendor-order" : "wf-enterprise-saas";
                          await api("/api/workflows/sessions/push", { sessionId: s.id, targetWorkflowId: targetId });
                          toast(`Pushed session variables into ${targetId}`);
                          await refresh();
                        }}
                      >
                        Push to Next Workflow <ArrowRight size={13} />
                      </button>
                    </div>
                  )}
                </article>
              ))
            )}
          </div>
        )}

        {tab === "lint" && (
          <div className="govSection">
            <div className="clmCard">
              <div className="clmCardHead">
                <strong>Pre-Flight Template Syntax Linter</strong>
                <span className="clmSub">Validates balanced tags, loops, conditionals &amp; clause includes</span>
              </div>
              <textarea
                rows={7}
                value={lintInput}
                onChange={(e) => setLintInput(e.target.value)}
                style={{ fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", fontSize: 12.5 }}
              />
              <div>
                <button
                  type="button"
                  className="primary"
                  onClick={async () => {
                    const res = await api("/api/workflows/lint", { template: lintInput });
                    setLintResult(res);
                  }}
                >
                  Check for Errors
                </button>
              </div>
              {lintResult && (
                <div className={lintResult.valid ? "checkOk" : "checkCard high"}>
                  {lintResult.valid
                    ? "Template syntax valid — balanced tags, loops, conditionals, and clause includes."
                    : lintResult.errors.map((e, i) => <p key={i}>{e.message}</p>)}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </Modal>
  );
}
