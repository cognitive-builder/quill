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
  Workflow,
  Layers,
} from "lucide-react";
import { writeDocx } from "../domain/docx.js";
import { computeSessionVariables, evaluateCondition } from "../domain/workflows.js";
import { shortTime, useDesk } from "./ui.jsx";
import WorkflowBuilder from "./workflow-builder.jsx";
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
  "wf-commercial-packet": {
    name: "Commercial packet",
    icon: Layers,
    summary: "Assemble an NDA, optional DPA and order form, and a counsel cover memo.",
  },
};

function linkedReview(session) {
  return Boolean(session?.linkedReviewId);
}

function canReviseSession(session) {
  return Boolean(session) && !linkedReview(session);
}

function completed(session) {
  // Older pushes could evaluate to kicked_out without ever creating a review.
  return Boolean(
    session?.linkedReviewId ||
    session?.completedAt ||
    session?.generatedArtifacts?.length ||
    ["generated", "completed", "escalated"].includes(session?.status),
  );
}

function continuationError(route, session) {
  if (route.session === undefined) return "";
  if (!route.session) return "This intake link is missing a workflow or session ID.";
  if (!session) return "Saved intake not found or no longer available.";
  if (route.workflow && session.workflowId !== route.workflow)
    return "The saved intake belongs to a different workflow.";
  return "";
}

function sessionStatus(session) {
  if (session.status === "kicked_out")
    return session.linkedReviewId ? "Routed to legal review" : "Legal review required";
  if (session.linkedReviewId) return "Review linked";
  if (session.generatedArtifacts?.length) return "Documents ready";
  if (completed(session)) return "Intake completed";
  if (session.status === "in_progress") return "In progress";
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
  if (!res.ok) throw Object.assign(new Error(data.error || "Request failed"), { status: res.status });
  return data;
}

async function downloadDocx(artifact) {
  // Saved sessions retain the assembled document, not its binary. Export the
  // original clauses without submitting answers or re-running a newer template.
  const bytes = artifact.docxBase64
    ? Uint8Array.from(atob(artifact.docxBase64), (c) => c.charCodeAt(0))
    : new Uint8Array(await writeDocx(artifact.doc, "original"));
  const a = document.createElement("a");
  a.href = URL.createObjectURL(
    new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
  );
  a.download = artifact.fileName || `${artifact.name || "Intake"}.docx`;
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
  const refresh = () => {
    setItems(null);
    setVersion((v) => v + 1);
  };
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
  return [items, waiting, refresh, setItems];
}

function humanize(name) {
  return String(name || "")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .replace(/^./, (c) => c.toUpperCase());
}

function fieldLabel(field) {
  return field.label || humanize(field.variable);
}

function listRows(value) {
  return Array.isArray(value) ? value : [];
}

function itemTitle(item) {
  if (!item || typeof item !== "object") return String(item ?? "");
  return item.fullName || item.name || item.title || item.id || "Item";
}

const example = {
  businessUnitId: "bu-assessment-platforms",
  counterpartyName: "Halvorsen Analytics, Inc.",
  purpose: "Evaluation of AI-assisted assessment analytics platform",
  effectiveDate: "2026-07-01",
  governingLaw: "New York",
  confidentialityYears: 3,
  includeAiBan: true,
  paperOrigin: "our_paper",
  contractValueUsd: 35000,
  includesRegulatedData: false,
  includeDpa: true,
  includeOrderForm: true,
  lineItems: [{ description: "Annual Platform Subscription", amount: 35000 }],
  paymentDays: 30,
  signatories: [
    { fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridianglobal.example" },
    { fullName: "Dana Lindqvist", title: "General Counsel", email: "dana@halvorsen.example" },
  ],
};

export default function IntakePage() {
  const { role, toast, route, navigate } = useDesk();
  const [workflows, workflowState, , setWorkflows] = useList("/api/workflows");
  const [sessions, sessionState, refreshSessions, setSessions] = useList("/api/workflows/sessions");
  const [units, unitState] = useList("/api/business-units");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const canEdit = role === "owner" || role === "reviewer";
  const canBuild = role === "owner";
  const session = sessions?.find((s) => s.id === route.session);
  const linkError = continuationError(route, session);
  const tab = route.session
    ? "run"
    : route.tab === "data"
      ? "sessions"
      : route.tab === "linter"
        ? "lint"
        : ["run", "sessions", "lint", "builder"].includes(route.tab)
          ? route.tab
          : route.view === "workflows"
            ? "sessions"
            : "run";
  const stale = error?.status === 409 || error?.status === 404;
  useEffect(() => setError(null), [route]);
  useEffect(() => {
    if (!session || !route.session) return;
    const canonical = `/?view=intake&workflow=${encodeURIComponent(session.workflowId)}&session=${encodeURIComponent(session.id)}`;
    if (location.pathname + location.search !== canonical)
      navigate("intake", { workflow: session.workflowId, session: session.id }, { replace: true });
  }, [session, route.session, route.workflow, route.view]);
  function go(tab) {
    if (tab === "sessions") refreshSessions();
    navigate(route.view, { tab });
  }
  function open(saved, replace = false) {
    navigate("intake", { workflow: saved.workflowId, session: saved.id }, { replace });
  }

  async function save(action, body) {
    if (busy || stale || !canEdit) return;
    const origin = location.search;
    setBusy(true);
    setError(null);
    try {
      const { session: saved, artifacts } = await api(`/api/workflows/sessions${action}`, body);
      const item = artifacts?.length ? { ...saved, generatedArtifacts: artifacts } : saved;
      setSessions((list) => [item, ...(list || []).filter((s) => s.id !== saved.id)]);
      if (location.search === origin) {
        toast(
          action === "/push"
            ? "Shared variables pushed"
            : body.draft
              ? "Draft saved"
              : session?.generatedArtifacts?.length && saved.generatedArtifacts?.length
                ? "Documents regenerated"
                : sessionStatus(saved),
        );
        open(saved, action !== "/push");
      }
    } catch (e) {
      if (location.search === origin) setError(e);
    } finally {
      setBusy(false);
    }
  }

  function copy(source, targetWorkflowId = source.workflowId) {
    save("/push", { sessionId: source.id, expectedRevision: source.revision, targetWorkflowId });
  }

  return (
    <div className="clmWrap workflowPage">
      <nav className="clmTabs" aria-label="Intake">
        {[
          ["run", "Starter workflows", FilePlus2],
          ["sessions", "Data Manager", History],
          ["builder", "Builder", Workflow],
          ["lint", "Template check", CheckCircle2],
        ].map(([key, label, TabIcon]) => (
          <button
            type="button"
            key={key}
            disabled={busy}
            aria-current={tab === key ? "page" : undefined}
            onClick={() => go(key)}
          >
            <TabIcon /> {label}
            {key === "sessions" && sessions && <span className="clmTabBadge">{sessions.length}</span>}
          </button>
        ))}
      </nav>
      {error && (
        <div className="clmCardHead wpError" role="alert">
          {error.message}
          {stale && (
            <button
              type="button"
              onClick={() => {
                setError(null);
                refreshSessions();
              }}
            >
              Reload saved intake
            </button>
          )}
        </div>
      )}
      {tab === "run" &&
        (workflowState ||
          unitState ||
          sessionState ||
          (linkError ? (
            <div className="clmCardHead wpError" role="alert">
              {linkError}
              <button type="button" onClick={() => go("sessions")}>
                Open Data Manager
              </button>
            </div>
          ) : (
            <IntakeForm
              key={session ? `${session.id}:${session.revision}` : route.workflow || "new"}
              workflows={workflows}
              units={units}
              session={session}
              preferredWorkflow={route.workflow}
              canEdit={canEdit}
              busy={busy || stale}
              save={save}
              copy={copy}
            />
          )))}
      {tab === "builder" &&
        (workflowState || (
          <WorkflowBuilder
            workflows={workflows}
            canBuild={canBuild}
            busy={busy}
            onSaved={(saved) => {
              setWorkflows((list) => {
                const next = [...(list || [])];
                const idx = next.findIndex((wf) => wf.id === saved.id);
                if (idx >= 0) next[idx] = saved;
                else next.push(saved);
                return next;
              });
              toast("Workflow saved");
            }}
            onPreview={(workflowId) => navigate("intake", { workflow: workflowId })}
          />
        ))}
      {tab === "sessions" &&
        (sessionState || (
          <Sessions
            sessions={sessions}
            workflows={workflows || []}
            canEdit={canEdit}
            busy={busy || stale}
            open={open}
            copy={copy}
            start={() => navigate("intake")}
          />
        ))}
      <div hidden={tab !== "lint"}>
        {workflowState}
        <TemplateCheck workflows={workflows || []} />
      </div>
    </div>
  );
}

function IntakeSnapshot({ session, workflow, fields, units, canEdit, busy, copy }) {
  const unit = units.find((item) => item.id === fields.businessUnitId);
  const showValue = (value) => {
    if (value == null || value === "") return "Not provided";
    if (typeof value === "boolean") return value ? "Yes" : "No";
    if (value === "our_paper") return "Our standard form";
    if (value === "counterparty") return "Vendor’s form";
    return String(value);
  };
  const answers = (workflow.questions || []).filter(
    (q) => q.variable !== "businessUnitId" && Object.hasOwn(fields, q.variable),
  );
  return (
    <div className="wpIntake">
      <section className="clmCard">
        <div className="clmCardHead">
          <h2>Completed intake</h2>
          <span className="clmPill neutral">Read only · Revision {session.revision}</span>
        </div>
        <dl className="govGrid wpAnswers">
          <div>
            <dt>Business unit</dt>
            <dd>{unit?.name || fields.businessUnitId || "Global policy"}</dd>
          </div>
          {answers.map((q) => {
            const value = fields[q.variable];
            return (
              <div key={q.variable} className={Array.isArray(value) ? "wpFull" : ""}>
                <dt>{q.label}</dt>
                <dd>
                  {Array.isArray(value)
                    ? value.map((row, i) => (
                        <div key={i}>
                          {q.attributes?.map((field) => showValue(row[field.variable])).join(" · ") ||
                            showValue(row)}
                        </div>
                      ))
                    : showValue(value)}
                </dd>
              </div>
            );
          })}
        </dl>
        <small>
          {session.createdBy} · {shortTime(session.updatedAt)} · {session.id}
        </small>
      </section>
      <section className="clmCard wpSubmit">
        <h3>{starters[workflow.id]?.name || workflow.name}</h3>
        <IntakeResult session={session} counsel={canEdit} />
        {canEdit && (
          <button type="button" className="outline" disabled={busy} onClick={() => copy(session)}>
            Reuse details in new intake
          </button>
        )}
      </section>
    </div>
  );
}

function FieldLabel({ label, required }) {
  return (
    <span className="wpFieldLabel">
      {label}
      {required ? (
        <span className="wpRequired" aria-hidden="true">
          Required
        </span>
      ) : null}
    </span>
  );
}

function ScalarField({ question, value, disabled, unknownChoice, onChange }) {
  const label = fieldLabel(question);
  const required = Boolean(question.required);
  if (question.type === "boolean") {
    if (!required) {
      return (
        <label className="clmCheck">
          <input
            type="checkbox"
            checked={value === true}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked)}
          />
          {label}
        </label>
      );
    }
    return (
      <label className="wpFull">
        <FieldLabel label={label} required={required} />
        <select
          required
          aria-required="true"
          aria-label={label}
          disabled={disabled}
          value={value === true ? "true" : value === false ? "false" : ""}
          onChange={(e) => onChange(e.target.value === "true")}
        >
          <option disabled value="">
            Choose an answer
          </option>
          <option value="true">Yes</option>
          <option value="false">No</option>
        </select>
      </label>
    );
  }
  if (question.type === "single_select") {
    return (
      <label>
        <FieldLabel label={label} required={required} />
        <select required={required} aria-required={required || undefined} aria-label={label} disabled={disabled} value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
          <option value="">{required ? `Choose ${label.toLowerCase()}` : "Optional"}</option>
          {unknownChoice && <option disabled>{String(value)}</option>}
          {(question.choices || []).map((choice) => (
            <option key={choice} value={choice}>
              {choice === "our_paper" ? "Our standard form" : choice === "counterparty" ? "Vendor’s form" : choice}
            </option>
          ))}
        </select>
      </label>
    );
  }
  const inputType =
    question.type === "number" ? "number" : question.type === "date" ? "date" : question.type === "email" ? "email" : "text";
  return (
    <label className={question.type === "text" && /purpose|description|notes/i.test(question.variable) ? "wpFull" : ""}>
      <FieldLabel label={label} required={required} />
      <input
        required={required}
        aria-required={required || undefined}
        aria-label={label}
        disabled={disabled}
        type={inputType}
        pattern={question.type === "text" && required ? ".*\\S.*" : undefined}
        min={question.type === "number" ? "0" : undefined}
        step={question.type === "number" ? "any" : undefined}
        value={value ?? ""}
        onChange={(e) => {
          const next =
            e.target.type === "number" && e.target.value !== "" ? e.target.valueAsNumber : e.target.value;
          onChange(next);
        }}
      />
    </label>
  );
}

function IntakeForm(props) {
  const { workflows, units, session, preferredWorkflow, canEdit, busy, save, copy } = props;
  const [workflowId, setWorkflowId] = useState(session?.workflowId || preferredWorkflow || workflows[0]?.id);
  const [changes, setChanges] = useState({});
  const current = workflows.find((wf) => wf.id === workflowId);
  const fields = {
    ...session?.variables,
    businessUnitId: session
      ? (session.businessUnitId ?? session.variables?.businessUnitId ?? session.variables?.buId ?? "")
      : (current?.businessUnitId ?? ""),
    ...changes,
  };
  const unit = units.find((item) => item.id === fields.businessUnitId) || null;
  const vars = current ? computeSessionVariables(current, fields, { businessUnit: unit }) : fields;
  const visibleQuestions = (current?.questions || []).filter(
    (question) => question.variable !== "businessUnitId" && evaluateCondition(question.showIf, vars),
  );
  const invalidList = (current?.questions || [])
    .filter((question) => question.type === "repeating_item")
    .some((question) => {
      const list = fields[question.variable];
      return (
        list != null &&
        (!Array.isArray(list) || list.some((item) => !item || typeof item !== "object" || Array.isArray(item)))
      );
    });
  const unsupported = !current || invalidList;
  const unknownUnit = Boolean(fields.businessUnitId) && !units.some((b) => b.id === fields.businessUnitId);
  const unknownChoice = visibleQuestions.find(
    (q) => q.type === "single_select" && fields[q.variable] && !q.choices?.includes(fields[q.variable]),
  );
  const blocked = busy || unknownUnit || Boolean(unknownChoice);
  const isNda = workflowId === "wf-mutual-nda";
  const isOrder = workflowId === "wf-vendor-order";
  const isPacket = workflowId === "wf-commercial-packet";
  const counterpartyTerms = isOrder && fields.paperOrigin === "counterparty";
  const revising = Boolean(session && completed(session) && canReviseSession(session) && canEdit);
  if (completed(session) && linkedReview(session) && current && !invalidList) {
    return <IntakeSnapshot {...{ session, workflow: current, fields, units, canEdit, busy, copy }} />;
  }
  if (completed(session) && !canEdit && current && !invalidList) {
    return <IntakeSnapshot {...{ session, workflow: current, fields, units, canEdit, busy, copy }} />;
  }
  const pristine = Object.keys(changes).length === 0;
  const missing = session?.missingVariables?.map(
    (key) => current?.questions.find((q) => q.variable === key)?.label || key,
  );
  const change = (patch) => setChanges((old) => ({ ...old, ...patch }));

  function runWorkflow(event) {
    event.preventDefault();
    if (blocked || !canEdit || unsupported) return;
    const action = event.nativeEvent.submitter?.value;
    const variables = {};
    for (const { variable } of current.questions) {
      if (Object.hasOwn(changes, variable)) variables[variable] = changes[variable];
    }
    save(session ? "/update" : "", {
      ...(session && { sessionId: session.id, expectedRevision: session.revision }),
      workflowId,
      businessUnitId: fields.businessUnitId || null,
      variables,
      draft: action === "draft",
      openAsReview: action === "review",
    });
  }

  return (
    <>
      {!session && (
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
                aria-pressed={wf.id === workflowId}
                onClick={() => {
                  setWorkflowId(wf.id);
                  setChanges({});
                }}
              >
                <span className="clmCardHead">
                  <strong>
                    <Icon />
                    {starter?.name || wf.name}
                  </strong>
                  {wf.id === workflowId && <CheckCircle2 />}
                </span>
                <span className="clmSub">{starter?.summary || wf.description || "Custom workflow"}</span>
              </button>
            );
          })}
        </div>
      )}
      {unsupported ? (
        <div className="clmCard">
          <h2>{session?.workflowName || current?.name || "Workflow unavailable"}</h2>
          <p className="wpNotice" role="alert">
            This form cannot edit {invalidList ? "the saved list format" : "this workflow"}. No answers have
            been changed.
          </p>
          {session && <IntakeResult session={session} />}
        </div>
      ) : (
        <form className="wpIntake" onSubmit={runWorkflow}>
          <fieldset className="clmCard" disabled={busy || !canEdit}>
            <div className="clmCardHead">
              <h2>{revising ? "Edit session" : session ? "Saved intake" : "Contract details"}</h2>
              {session && (
                <span className="clmSub">
                  Revision {session.revision} · {shortTime(session.updatedAt)}
                </span>
              )}
              {!session && pristine && canEdit && Object.hasOwn(starters, workflowId) && (
                <button type="button" className="outline" onClick={() => setChanges(example)}>
                  Use sample details
                </button>
              )}
            </div>
            <div className="govGrid">
              <label>
                Business unit
                <select
                  value={fields.businessUnitId ?? ""}
                  onChange={(e) => change({ businessUnitId: e.target.value })}
                >
                  <option value="">Global policy</option>
                  {unknownUnit && (
                    <option disabled value={fields.businessUnitId}>
                      {fields.businessUnitId} (unavailable)
                    </option>
                  )}
                  {units.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </label>
              {visibleQuestions
                .filter((question) => question.type !== "repeating_item")
                .map((question) => {
                  if (question.type === "entity_ref") {
                    const source = listRows(fields[question.sourceVariable]);
                    return (
                      <label key={question.id || question.variable}>
                        <FieldLabel label={fieldLabel(question)} required={Boolean(question.required)} />
                        <select
                          required={question.required}
                          aria-required={question.required || undefined}
                          aria-label={fieldLabel(question)}
                          value={fields[question.variable] ?? ""}
                          onChange={(e) => change({ [question.variable]: e.target.value })}
                        >
                          <option value="">Choose from {humanize(question.sourceVariable)}</option>
                          {source.map((item, index) => {
                            const id = item.id || item.fullName || String(index);
                            return (
                              <option key={id} value={item.id || item.fullName || id}>
                                {itemTitle(item)}
                              </option>
                            );
                          })}
                        </select>
                      </label>
                    );
                  }
                  return (
                    <ScalarField
                      key={question.id || question.variable}
                      question={question}
                      value={fields[question.variable]}
                      unknownChoice={unknownChoice?.variable === question.variable}
                      onChange={(value) => change({ [question.variable]: value })}
                    />
                  );
                })}
            </div>
            {visibleQuestions
              .filter((question) => question.type === "repeating_item")
              .map((question) => {
                const stored = listRows(fields[question.variable]);
                const rows = stored.length ? stored : question.required ? [{}] : [];
                return (
                  <details
                    className="wpDetails"
                    key={question.id || question.variable}
                    open={question.required || session?.missingVariables?.includes(question.variable) || !session}
                    onInvalid={(e) => {
                      e.currentTarget.open = true;
                    }}
                  >
                    <summary>
                      {fieldLabel(question)} ·{" "}
                      {rows.map(itemTitle).filter((title) => title && title !== "Item").join(", ") ||
                        (question.required ? "Required" : "Optional")}
                    </summary>
                    {rows.map((row, index) => (
                      <div className="govGrid" key={index}>
                        {(question.attributes || []).map((attr) => (
                          <ScalarField
                            key={attr.variable}
                            question={{ ...attr, label: fieldLabel(attr), required: attr.required }}
                            value={row?.[attr.variable]}
                            onChange={(value) =>
                              change({
                                [question.variable]: rows.map((item, i) =>
                                  i === index ? { ...item, [attr.variable]: value } : item,
                                ),
                              })
                            }
                          />
                        ))}
                        {canEdit && rows.length > (question.required ? 1 : 0) && (
                          <button
                            type="button"
                            onClick={() =>
                              change({ [question.variable]: rows.filter((_, i) => i !== index) })
                            }
                          >
                            Remove item
                          </button>
                        )}
                      </div>
                    ))}
                    {canEdit && (
                      <button
                        type="button"
                        className="outline"
                        onClick={() => change({ [question.variable]: [...rows, {}] })}
                      >
                        Add item
                      </button>
                    )}
                  </details>
                );
              })}
            {counterpartyTerms && listRows(fields.signatories).length > 0 && (
              <p className="clmSub">
                Signatories retained for the standard form:{" "}
                {listRows(fields.signatories)
                  .map((s) => s.fullName || "Unnamed")
                  .join(", ")}
                .
              </p>
            )}
          </fieldset>
          <div className="clmCard wpSubmit">
            <h3>{starters[current.id]?.name || current.name}</h3>
            <p className="clmSub">
              {current.description ||
                (isNda
                  ? "Generate a Word agreement with the selected confidentiality terms and signatories."
                  : isOrder
                    ? "Orders of $250,000 or more go to legal review. Only our standard form generates documents."
                    : "Complete the fields from this workflow definition.")}
            </p>
            {unknownUnit && (
              <p className="wpError" role="alert">
                The saved business unit is unavailable. Choose another unit to continue.
              </p>
            )}
            {unknownChoice && (
              <p className="wpError" role="alert">
                The saved value for {unknownChoice.label} is unavailable. Choose another option to continue.
              </p>
            )}
            {pristine && missing?.length > 0 && (
              <p className="wpNotice">Still needed: {missing.join(", ")}.</p>
            )}
            {pristine && session?.status === "kicked_out" && (
              <p className="wpNotice">Legal review required. No review has been created yet.</p>
            )}
            {pristine && session?.status === "ready" && session.deflection?.action === "offer_our_paper" && (
              <IntakeResult
                session={session}
                counsel={canEdit}
                onUseStandard={canEdit && !busy ? () => change({ paperOrigin: "our_paper" }) : null}
              />
            )}
            {pristine && session?.generatedArtifacts?.length > 0 && session.deflection?.action !== "offer_our_paper" && (
              <IntakeResult session={session} counsel={canEdit} />
            )}
            {canEdit ? (
              <>
                <button className="primary" type="submit" disabled={blocked}>
                  <FilePlus2 />{" "}
                  {revising ? "Regenerate documents" : isNda ? "Generate NDA" : isPacket ? "Assemble packet" : "Submit intake"}
                </button>
                {!counterpartyTerms && (
                  <button className="outline" type="submit" value="review" disabled={blocked}>
                    Submit and create review <ArrowRight />
                  </button>
                )}
                <button type="submit" value="draft" formNoValidate disabled={blocked}>
                  Save draft
                </button>
                {session && (
                  <button type="button" className="outline" disabled={busy} onClick={() => copy(session)}>
                    Reuse details in new intake
                  </button>
                )}
              </>
            ) : (
              <p className="clmSub">View only · Reviewers and owners can submit intakes.</p>
            )}
          </div>
        </form>
      )}
    </>
  );
}

function IntakeResult({ session, onUseStandard = null, counsel = false }) {
  const { openDoc, toast } = useDesk();
  const artifacts = session.generatedArtifacts || [];
  const visible = artifacts.filter((art) => counsel || !art.hideFromRequester);
  return (
    <div className="wpResult" role="status">
      <strong>
        <CheckCircle2 size={16} /> {sessionStatus(session)}
      </strong>
      {onUseStandard && (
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
        completed(session) && <p className="clmSub">Documents appear here after assembly.</p>
      )}
      {visible.length > 1 && <p className="clmSub">Packet documents</p>}
      {visible.map((art, i) => (
        <div className="clmFeedRow" key={i}>
          <span>
            {art.name || art.fileName}
            {art.hideFromRequester ? " · Held for counsel" : ""}
          </span>
          {(art.doc || art.docxBase64) && (
            <button
              type="button"
              className="outline"
              onClick={() => downloadDocx(art).catch((e) => toast(e.message))}
            >
              <Download /> Download DOCX
            </button>
          )}
        </div>
      ))}
    </div>
  );
}

function Sessions({ sessions, workflows, canEdit, busy, open, copy, start }) {
  const { openDoc } = useDesk();
  const [query, setQuery] = useState("");
  const [workflowFilter, setWorkflowFilter] = useState("");
  const [targets, setTargets] = useState({});
  const title = (s) => starters[s.workflowId]?.name || s.workflowName;
  const visible = sessions.filter((s) => {
    if (workflowFilter && s.workflowId !== workflowFilter) return false;
    const haystack = [
      s.variables?.counterpartyName,
      s.variables?.purpose,
      s.variables?.governingLaw,
      title(s),
      s.createdBy,
    ]
      .join(" ")
      .toLowerCase();
    return haystack.includes(query.trim().toLowerCase());
  });
  return (
    <>
      <div className="clmCard wpToolbar">
        <label>
          Search sessions
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Counterparty, purpose, workflow or requester"
          />
        </label>
        <label>
          Workflow
          <select value={workflowFilter} onChange={(e) => setWorkflowFilter(e.target.value)}>
            <option value="">All workflows</option>
            {workflows.map((wf) => (
              <option key={wf.id} value={wf.id}>
                {starters[wf.id]?.name || wf.name}
              </option>
            ))}
          </select>
        </label>
        {canEdit && (
          <button type="button" className="primary" disabled={busy} onClick={start}>
            <FilePlus2 /> New intake
          </button>
        )}
      </div>
      {!visible.length && (
        <div className="clmCard wpEmpty">
          {sessions.length
            ? "Try another counterparty, purpose, workflow, or requester."
            : "Start an intake to record the first session."}
        </div>
      )}
      {visible.map((s) => {
        const others = workflows.filter((wf) => wf.id !== s.workflowId);
        const targetId = targets[s.id] || others[0]?.id || "";
        const revise = canEdit && canReviseSession(s);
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
              {s.variables?.purpose ? ` · ${s.variables.purpose}` : ""}
            </p>
            <div className="wpActions">
              <button type="button" className="outline" disabled={busy} onClick={() => open(s)}>
                {revise ? (completed(s) ? "Edit session" : "Resume intake") : "View intake"}
              </button>
              {s.linkedReviewId && (
                <button type="button" className="outline" onClick={() => openDoc(s.linkedReviewId)}>
                  Open linked review <ArrowRight />
                </button>
              )}
              {canEdit && (
                <>
                  <button type="button" className="outline" disabled={busy} onClick={() => copy(s)}>
                    Reuse details in new intake
                  </button>
                  {others.length > 0 && (
                    <>
                      <label className="wpPushTarget">
                        Push into
                        <select
                          aria-label={`Push ${s.variables?.counterpartyName || "session"} into another workflow`}
                          disabled={busy}
                          value={targetId}
                          onChange={(e) => setTargets((old) => ({ ...old, [s.id]: e.target.value }))}
                        >
                          {others.map((wf) => (
                            <option key={wf.id} value={wf.id}>
                              {starters[wf.id]?.name || wf.name}
                            </option>
                          ))}
                        </select>
                      </label>
                      <button type="button" disabled={busy || !targetId} onClick={() => copy(s, targetId)}>
                        Push shared variables <ArrowRight />
                      </button>
                    </>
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
