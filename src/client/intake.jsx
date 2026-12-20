import { useEffect, useState } from "react";
import {
  FilePlus2,
  Download,
  ArrowRight,
  CheckCircle2,
  History,
  ShieldCheck,
  FileText,
  Building2,
} from "lucide-react";
import { shortTime, useDesk } from "./ui.jsx";
import "./workflow-pages.css";

const starters = {
  "wf-mutual-nda": {
    name: "Mutual NDA",
    icon: ShieldCheck,
    summary: "Protect confidential information shared by both parties.",
  },
  "wf-vendor-order": {
    name: "Vendor order form",
    icon: FileText,
    summary: "Choose an order form based on the value and business unit.",
  },
  "wf-enterprise-saas": {
    name: "Enterprise SaaS",
    icon: Building2,
    summary: "Review subscription value and data protection needs.",
  },
};

function sessionStatus(session) {
  if (session.status === "kicked_out")
    return session.linkedReviewId ? "Routed to legal review" : "Legal review required";
  if (session.status === "in_progress") return "In progress";
  if (session.generatedArtifacts?.length) return "Documents ready";
  if (session.deflection?.action === "offer_our_paper") return "Standard form suggested";
  return "Intake saved";
}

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

function useList(path) {
  const [items, setItems] = useState(null);
  const [error, setError] = useState("");
  const [version, setVersion] = useState(0);
  useEffect(() => {
    let current = true;
    setError("");
    api(path).then(
      (data) => current && setItems(data),
      (e) => current && setError(e.message),
    );
    return () => {
      current = false;
    };
  }, [path, version]);
  const refresh = () => setVersion((v) => v + 1);
  const waiting = error ? (
    <div className="clmCardHead wpError" role="alert">
      {error}
      <button type="button" onClick={refresh}>
        Retry
      </button>
    </div>
  ) : !items ? (
    <p className="clmSub" role="status">
      Loading…
    </p>
  ) : null;
  return [items, waiting, refresh];
}

const defaults = {
  workflowId: "wf-mutual-nda",
  businessUnitId: "bu-assessment-platforms",
  counterpartyName: "Halvorsen Analytics, Inc.",
  purpose: "Evaluation of AI-assisted assessment analytics platform",
  effectiveDate: "2026-07-01",
  governingLaw: "New York",
  confidentialityYears: "3",
  includeAiBan: true,
  paperOrigin: "our_paper",
  contractValueUsd: "35000",
  includesRegulatedData: false,
  description: "Annual Platform Subscription",
  paymentDays: "30",
  signatories: [
    { fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridianglobal.example" },
    { fullName: "Dana Lindqvist", title: "General Counsel", email: "dana@halvorsen.example" },
  ],
};

export default function IntakePage() {
  const { role, toast, route, navigate } = useDesk();
  const [workflows, workflowState] = useList("/api/workflows");
  const [sessions, sessionState, refreshSessions] = useList("/api/workflows/sessions");
  const [units, unitState] = useList("/api/business-units");
  const [fields, setFields] = useState(defaults);
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const canEdit = role === "owner" || role === "reviewer";
  const current = workflows?.find((wf) => wf.id === fields.workflowId) || workflows?.[0];
  const unit = units?.find((b) => b.id === fields.businessUnitId) || units?.[0];
  const isNda = current?.id === "wf-mutual-nda";
  const isOrder = current?.id === "wf-vendor-order";
  const counterpartyTerms = isOrder && fields.paperOrigin === "counterparty";
  const people = isOrder ? fields.signatories.slice(0, 1) : fields.signatories;
  const tab =
    route.tab === "data"
      ? "sessions"
      : route.tab === "linter"
        ? "lint"
        : ["run", "sessions", "lint"].includes(route.tab)
          ? route.tab
          : route.view === "workflows"
            ? "sessions"
            : "run";
  const go = (key) => navigate(route.view, { tab: key });

  function change(values) {
    setFields((old) => ({ ...old, ...values }));
    setError("");
    setResult(null);
  }
  function field(key) {
    return { value: fields[key], onChange: (e) => change({ [key]: e.target.value }) };
  }

  async function runWorkflow(e) {
    e.preventDefault();
    if (busy || !canEdit || !current) return;
    const openAsReview = e.nativeEvent.submitter?.value === "review";
    const {
      counterpartyName,
      purpose,
      effectiveDate,
      governingLaw,
      confidentialityYears,
      includeAiBan,
      contractValueUsd,
      paperOrigin,
      includesRegulatedData,
      signatories,
      description,
      paymentDays,
    } = fields;
    setBusy(true);
    setResult(null);
    setError("");
    try {
      const variables = {
        counterpartyName: counterpartyName.trim(),
        effectiveDate,
        businessUnitId: unit?.id,
      };
      if (isNda) {
        Object.assign(variables, {
          purpose: purpose.trim(),
          governingLaw,
          confidentialityYears: Number(confidentialityYears),
          includeAiBan,
          signatories,
        });
      } else if (isOrder) {
        Object.assign(variables, {
          paperOrigin,
          paymentDays: Number(paymentDays),
          lineItems: [{ description, amount: Number(contractValueUsd) }],
          signatories: counterpartyTerms ? [] : [signatories[0]],
        });
      } else {
        Object.assign(variables, { contractValueUsd: Number(contractValueUsd), includesRegulatedData });
      }
      const res = await api("/api/workflows/sessions", {
        workflowId: current.id,
        businessUnitId: unit?.id,
        variables,
        openAsReview,
      });
      setResult(res);
      toast(sessionStatus(res.session));
      refreshSessions();
    } catch (e) {
      setError(e.message);
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }

  function reuse(session) {
    const vars = session.variables || {};
    const values = { ...defaults };
    for (const key of Object.keys(defaults)) {
      if (vars[key] != null && key !== "signatories") values[key] = vars[key];
    }
    if (vars.lineItems?.length === 1) values.description = vars.lineItems[0].description;
    if (Array.isArray(vars.signatories) && vars.signatories.length) values.signatories = vars.signatories;
    change({ ...values, workflowId: session.workflowId, businessUnitId: session.businessUnitId });
    go("run");
  }

  return (
    <div className="clmWrap workflowPage">
      <nav className="clmTabs" aria-label="Intake">
        {[
          ["run", "Starter workflows", FilePlus2],
          ["sessions", "Sessions", History],
          ["lint", "Template check", CheckCircle2],
        ].map(([key, label, TabIcon]) => (
          <button
            type="button"
            key={key}
            aria-current={tab === key ? "page" : undefined}
            onClick={() => go(key)}
          >
            <TabIcon /> {label}
            {key === "sessions" && sessions && <span className="clmTabBadge">{sessions.length}</span>}
          </button>
        ))}
      </nav>
      {tab === "run" &&
        (workflowState ||
          unitState ||
          (!current ? (
            <p className="clmCard">No starter workflows are available.</p>
          ) : (
            <>
              <div className="wpStarters" role="group" aria-label="Choose a workflow">
                {workflows.map((wf) => {
                  const starter = starters[wf.id];
                  const Icon = starter?.icon || FileText;
                  return (
                    <button
                      key={wf.id}
                      type="button"
                      className="clmCard"
                      disabled={busy}
                      aria-pressed={wf.id === current.id}
                      onClick={() => {
                        if (wf.id !== current.id) change({ workflowId: wf.id });
                      }}
                    >
                      <span className="clmCardHead">
                        <strong>
                          <Icon />
                          {starter?.name || wf.name}
                        </strong>
                        {wf.id === current.id && <CheckCircle2 />}
                      </span>
                      <span className="clmSub">{starter?.summary || "Prepare a new intake."}</span>
                    </button>
                  );
                })}
              </div>
              <form className="wpIntake" onSubmit={runWorkflow}>
                <fieldset className="clmCard" disabled={busy || !canEdit}>
                  <h2>Contract details</h2>
                  <div className="govGrid">
                    <label>
                      Counterparty legal name
                      <input required pattern=".*\S.*" {...field("counterpartyName")} />
                    </label>
                    <label>
                      Business unit
                      <select
                        value={unit?.id || ""}
                        onChange={(e) => change({ businessUnitId: e.target.value })}
                      >
                        {!units.length && <option value="">Global policy</option>}
                        {units.map((b) => (
                          <option key={b.id} value={b.id}>
                            {b.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      Effective date
                      <input required type="date" {...field("effectiveDate")} />
                    </label>
                    {isNda ? (
                      <>
                        <label>
                          Governing law
                          <select {...field("governingLaw")}>
                            <option>New York</option>
                            <option>Delaware</option>
                            <option>California</option>
                          </select>
                        </label>
                        <label className="wpFull">
                          Business purpose
                          <input required pattern=".*\S.*" {...field("purpose")} />
                        </label>
                        <label>
                          Confidentiality term (years)
                          <input required type="number" min="1" {...field("confidentialityYears")} />
                        </label>
                        <label className="clmCheck">
                          <input
                            type="checkbox"
                            checked={fields.includeAiBan}
                            onChange={(e) => change({ includeAiBan: e.target.checked })}
                          />
                          Prohibit AI model training
                        </label>
                      </>
                    ) : (
                      <>
                        <label>
                          Contract value (USD)
                          <input required type="number" min="0" step="0.01" {...field("contractValueUsd")} />
                        </label>
                        {isOrder ? (
                          <>
                            <label>
                              Order form
                              <select {...field("paperOrigin")}>
                                <option value="our_paper">Our standard form</option>
                                <option value="counterparty">Vendor’s form</option>
                              </select>
                            </label>
                            <label>
                              Payment terms (days)
                              <input required type="number" min="0" {...field("paymentDays")} />
                            </label>
                            <label className="wpFull">
                              Order description
                              <input required {...field("description")} />
                            </label>
                          </>
                        ) : (
                          <label className="clmCheck wpFull">
                            <input
                              type="checkbox"
                              checked={fields.includesRegulatedData}
                              onChange={(e) => change({ includesRegulatedData: e.target.checked })}
                            />
                            Includes personal or regulated assessment data
                          </label>
                        )}
                      </>
                    )}
                  </div>
                  {(isNda || (isOrder && !counterpartyTerms)) && (
                    <details
                      className="wpDetails"
                      onInvalid={(e) => {
                        e.currentTarget.open = true;
                      }}
                    >
                      <summary>Signatories · {people.map((s) => s.fullName).join(", ")}</summary>
                      {people.map((person, i) => (
                        <div className="govGrid" key={i}>
                          {[
                            ["fullName", "Full name"],
                            ["title", "Title"],
                            ...(isNda ? [["email", "Email"]] : []),
                          ].map(([key, label]) => (
                            <label key={key}>
                              {label}
                              <input
                                required
                                type={key === "email" ? "email" : "text"}
                                value={person[key] || ""}
                                onChange={(e) =>
                                  change({
                                    signatories: fields.signatories.map((s, j) =>
                                      i === j ? { ...s, [key]: e.target.value } : s,
                                    ),
                                  })
                                }
                              />
                            </label>
                          ))}
                        </div>
                      ))}
                    </details>
                  )}
                </fieldset>
                <div className="clmCard wpSubmit">
                  <h3>{starters[current.id]?.name || current.name}</h3>
                  <p className="clmSub">
                    {isNda
                      ? "Generate a Word agreement with the selected confidentiality terms and signatories."
                      : isOrder
                        ? "Orders of $250,000 or more go to legal review. Only our standard form generates documents."
                        : current.id === "wf-enterprise-saas"
                          ? "Contracts of $250,000 or more, or those involving regulated data, go to legal review."
                          : "Submit the details to check whether legal review is needed."}
                  </p>
                  {canEdit ? (
                    <>
                      <button className="primary" type="submit" disabled={busy}>
                        <FilePlus2 /> {busy ? "Submitting…" : isNda ? "Generate NDA" : "Submit intake"}
                      </button>
                      {!counterpartyTerms && (
                        <button className="outline" type="submit" value="review" disabled={busy}>
                          Submit and create review <ArrowRight />
                        </button>
                      )}
                    </>
                  ) : (
                    <p className="clmSub">View only · Reviewers and owners can submit intakes.</p>
                  )}
                  {error && (
                    <p className="wpError" role="alert">
                      {error}
                    </p>
                  )}
                  {result && (
                    <IntakeResult {...result} onUseStandard={() => change({ paperOrigin: "our_paper" })} />
                  )}
                </div>
              </form>
            </>
          )))}
      {tab === "sessions" &&
        (sessionState || (
          <Sessions
            sessions={sessions}
            canEdit={canEdit && !busy}
            refresh={refreshSessions}
            reuse={reuse}
            start={() => {
              change(defaults);
              go("run");
            }}
          />
        ))}
      <div hidden={tab !== "lint"}>
        {workflowState}
        <TemplateCheck workflows={workflows || []} />
      </div>
    </div>
  );
}

function IntakeResult({ session, artifacts = [], onUseStandard }) {
  const { openDoc } = useDesk();
  return (
    <div className="wpResult" role="status">
      <strong>
        <CheckCircle2 size={16} /> {sessionStatus(session)}
      </strong>
      {session.deflection?.action === "offer_our_paper" && (
        <>
          <p>The order is below this unit’s threshold. Switch to the standard form to generate documents.</p>
          <button type="button" className="outline" onClick={onUseStandard}>
            Use standard form
          </button>
        </>
      )}
      {session.linkedReviewId ? (
        <button type="button" className="outline" onClick={() => openDoc(session.linkedReviewId)}>
          Open linked review <ArrowRight />
        </button>
      ) : (
        !artifacts.length &&
        session.deflection?.action !== "offer_our_paper" && (
          <p className="clmSub">No documents were generated for this intake.</p>
        )
      )}
      {artifacts
        .filter((art) => !art.hideFromRequester)
        .map((art, i) => (
          <div className="clmFeedRow" key={i}>
            <span>{art.name || art.fileName}</span>
            <button
              type="button"
              className="outline"
              onClick={() => downloadBase64Docx(art.docxBase64, art.fileName)}
            >
              <Download /> Download DOCX
            </button>
          </div>
        ))}
    </div>
  );
}

function Sessions({ sessions, canEdit, refresh, reuse, start }) {
  const { openDoc, toast } = useDesk();
  const [busy, setBusy] = useState(false);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  async function copy(sessionId, targetWorkflowId) {
    if (busy || !canEdit) return;
    setBusy(true);
    setError("");
    try {
      await api("/api/workflows/sessions/push", { sessionId, targetWorkflowId });
      toast(`Created a ${starters[targetWorkflowId].name} session`);
      setQuery("");
      refresh();
    } catch (e) {
      setError(e.message);
      toast(e.message);
    } finally {
      setBusy(false);
    }
  }
  const title = (s) => starters[s.workflowId]?.name || s.workflowName;
  const visible = sessions.filter((s) =>
    [s.variables?.counterpartyName, title(s), s.createdBy]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  return (
    <>
      <div className="clmCard wpToolbar">
        <label>
          Search sessions
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Counterparty, workflow or requester"
          />
        </label>
        {canEdit && (
          <button type="button" className="primary" onClick={start}>
            <FilePlus2 /> New intake
          </button>
        )}
      </div>
      {error && (
        <p className="wpError" role="alert">
          {error}
        </p>
      )}
      {!visible.length && (
        <div className="clmCard wpEmpty">
          {sessions.length ? "No sessions match your search." : "No intake sessions yet."}
        </div>
      )}
      {visible.map((s) => {
        const target = s.workflowId === "wf-mutual-nda" ? "wf-vendor-order" : "wf-enterprise-saas";
        return (
          <article className="clmCard" key={s.id}>
            <div className="clmCardHead">
              <h3>
                {s.variables?.counterpartyName || "Unnamed counterparty"} · {title(s)}
              </h3>
              <span
                className={`clmPill ${s.status === "kicked_out" ? "warning" : s.status === "in_progress" ? "info" : "ok"}`}
              >
                {sessionStatus(s)}
              </span>
            </div>
            <p className="clmSub">
              {s.createdBy} · {shortTime(s.updatedAt)} · Revision {s.revision} · Documents:{" "}
              {s.generatedArtifacts?.length || 0}
            </p>
            <div className="wpActions">
              {canEdit && s.linkedReviewId && (
                <button type="button" className="outline" onClick={() => openDoc(s.linkedReviewId)}>
                  Open linked review <ArrowRight />
                </button>
              )}
              {canEdit && (
                <>
                  <button type="button" className="outline" onClick={() => reuse(s)}>
                    Reuse details in new intake
                  </button>
                  {target !== s.workflowId && (
                    <button type="button" disabled={busy} onClick={() => copy(s.id, target)}>
                      Copy to {starters[target].name} <ArrowRight />
                    </button>
                  )}
                </>
              )}
            </div>
          </article>
        );
      })}
    </>
  );
}

const lintMessages = {
  unbalanced_var: "A field is missing an opening or closing marker.",
  unbalanced_block: "A section is missing an opening or closing marker.",
  empty_var: "A field has no name.",
  empty_condition: "A conditional section has no condition.",
  orphan_else: "An alternative section is missing its condition.",
  mismatched_endif: "A conditional section ends without a matching start.",
  invalid_for: "Check the list and item names in the repeating section.",
  mismatched_endfor: "A repeating section ends without a matching start.",
  invalid_include: "Check the name of the referenced clause.",
  unclosed_block: "A section has not been closed.",
};

function TemplateCheck({ workflows }) {
  const templates = workflows.flatMap((wf) => wf.templates || []).filter((t) => !t.hideFromRequester);
  const [selected, setSelected] = useState("");
  const [text, setText] = useState("");
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const template = selected ? templates[Number(selected)]?.body : text;
  async function check() {
    setBusy(true);
    setResult(null);
    try {
      setResult(await api("/api/workflows/lint", { template }));
    } catch (e) {
      setResult({ valid: false, errors: [{ message: e.message }] });
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="clmCard">
      <h2>Check a template</h2>
      <p className="clmSub">
        Check fields, conditional sections, repeated items and clause references. This does not review legal
        terms.
      </p>
      <label>
        Template
        <select
          disabled={busy}
          value={selected}
          onChange={(e) => {
            setSelected(e.target.value);
            setResult(null);
          }}
        >
          <option value="">Paste my own template</option>
          {templates.map((t, i) => (
            <option key={i} value={i}>
              {t.name}
            </option>
          ))}
        </select>
      </label>
      {!selected && (
        <label>
          Template text
          <textarea
            rows={8}
            placeholder="Paste the template text here"
            disabled={busy}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setResult(null);
            }}
          />
        </label>
      )}
      <div>
        <button type="button" className="primary" onClick={check} disabled={busy || !template?.trim()}>
          <CheckCircle2 /> {busy ? "Checking…" : "Check for errors"}
        </button>
      </div>
      {result && (
        <div role="status" className={result.valid ? "wpResult" : "wpError"}>
          {result.valid
            ? "No template structure errors found."
            : result.errors.map((e, i) => <p key={i}>{lintMessages[e.code] || e.message}</p>)}
        </div>
      )}
    </div>
  );
}
