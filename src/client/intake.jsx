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
import { writeDocx } from "../domain/docx.js";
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
  if (route.workflow === undefined && route.session === undefined) return "";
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
  lineItems: [{ description: "Annual Platform Subscription", amount: 35000 }],
  paymentDays: 30,
  signatories: [
    { fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridianglobal.example" },
    { fullName: "Dana Lindqvist", title: "General Counsel", email: "dana@halvorsen.example" },
  ],
};

export default function IntakePage() {
  const { role, toast, route, navigate } = useDesk();
  const [workflows, workflowState] = useList("/api/workflows");
  const [sessions, sessionState, refreshSessions, setSessions] = useList("/api/workflows/sessions");
  const [units, unitState] = useList("/api/business-units");
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const canEdit = role === "owner" || role === "reviewer";
  const session = sessions?.find((s) => s.id === route.session);
  const linkError = continuationError(route, session);
  const tab = route.session
    ? "run"
    : route.tab === "data"
      ? "sessions"
      : route.tab === "linter"
        ? "lint"
        : ["run", "sessions", "lint"].includes(route.tab)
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
        toast(action === "/push" ? "New draft created" : body.draft ? "Draft saved" : sessionStatus(saved));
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
          ["sessions", "Sessions", History],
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
                Browse sessions
              </button>
            </div>
          ) : (
            <IntakeForm
              key={session ? `${session.id}:${session.revision}` : "new"}
              workflows={workflows}
              units={units}
              session={session}
              canEdit={canEdit}
              busy={busy || stale}
              save={save}
              copy={copy}
            />
          )))}
      {tab === "sessions" &&
        (sessionState || (
          <Sessions
            sessions={sessions}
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
        <IntakeResult session={session} />
        {canEdit && (
          <button type="button" className="outline" disabled={busy} onClick={() => copy(session)}>
            Reuse details in new intake
          </button>
        )}
      </section>
    </div>
  );
}

function IntakeForm(props) {
  const { workflows, units, session, canEdit, busy, save, copy } = props;
  const [workflowId, setWorkflowId] = useState(session?.workflowId || workflows[0]?.id);
  const [changes, setChanges] = useState({});
  const current = workflows.find((wf) => wf.id === workflowId);
  const fields = {
    ...session?.variables,
    businessUnitId: session
      ? (session.businessUnitId ?? session.variables?.businessUnitId ?? session.variables?.buId ?? "")
      : (current?.businessUnitId ?? ""),
    ...changes,
  };
  const isNda = workflowId === "wf-mutual-nda";
  const isOrder = workflowId === "wf-vendor-order";
  const counterpartyTerms = isOrder && fields.paperOrigin === "counterparty";
  const invalidList = [fields.lineItems, fields.signatories].some(
    (list) =>
      list != null &&
      (!Array.isArray(list) || list.some((item) => !item || typeof item !== "object" || Array.isArray(item))),
  );
  const unsupported = !current || !Object.hasOwn(starters, workflowId) || invalidList;
  const people = fields.signatories?.length ? fields.signatories : isNda ? [{}] : [];
  const lines = fields.lineItems?.length ? fields.lineItems : [{}];
  const unknownUnit = Boolean(fields.businessUnitId) && !units.some((b) => b.id === fields.businessUnitId);
  const unknownChoice = current?.questions.find(
    (q) => q.type === "single_select" && fields[q.variable] && !q.choices?.includes(fields[q.variable]),
  );
  const blocked = busy || unknownUnit || Boolean(unknownChoice);
  if (completed(session) && !unsupported) {
    return <IntakeSnapshot {...{ session, workflow: current, fields, units, canEdit, busy, copy }} />;
  }
  const pristine = Object.keys(changes).length === 0;
  const missing = session?.missingVariables?.map(
    (key) => current?.questions.find((q) => q.variable === key)?.label || key,
  );
  const change = (patch) => setChanges((old) => ({ ...old, ...patch }));
  function field(key, rows, index, attr) {
    return {
      value: (rows ? rows[index][attr] : fields[key]) ?? "",
      onChange: ({ target }) => {
        const value = target.type === "number" && target.value !== "" ? target.valueAsNumber : target.value;
        change({
          [key]: rows ? rows.map((row, i) => (i === index ? { ...row, [attr]: value } : row)) : value,
        });
      },
    };
  }

  function runWorkflow(event) {
    event.preventDefault();
    if (blocked || !canEdit || unsupported) return;
    const action = event.nativeEvent.submitter?.value;
    // Send a patch: never round-trip derived values or replace unanswered lists
    // with the empty rows rendered by the form.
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
                onClick={() => setWorkflowId(wf.id)}
              >
                <span className="clmCardHead">
                  <strong>
                    <Icon />
                    {starter?.name || wf.name}
                  </strong>
                  {wf.id === workflowId && <CheckCircle2 />}
                </span>
                <span className="clmSub">{starter?.summary || "Custom workflow"}</span>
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
              <h2>{session ? "Saved intake" : "Contract details"}</h2>
              {session && (
                <span className="clmSub">
                  Revision {session.revision} · {shortTime(session.updatedAt)}
                </span>
              )}
              {!session && pristine && canEdit && (
                <button type="button" className="outline" onClick={() => setChanges(example)}>
                  Use sample details
                </button>
              )}
            </div>
            <div className="govGrid">
              <label>
                Counterparty legal name
                <input required pattern=".*\S.*" {...field("counterpartyName")} />
              </label>
              <label>
                Business unit
                <select {...field("businessUnitId")}>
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
              <label>
                Effective date
                <input required type="date" {...field("effectiveDate")} />
              </label>
              {isNda ? (
                <>
                  <label>
                    Governing law
                    <select required {...field("governingLaw")}>
                      <option value="">Choose governing law</option>
                      {unknownChoice && <option disabled>{fields.governingLaw}</option>}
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
                      checked={fields.includeAiBan === true}
                      onChange={(e) => change({ includeAiBan: e.target.checked })}
                    />
                    Prohibit AI model training
                  </label>
                </>
              ) : isOrder ? (
                <>
                  <label>
                    Order form
                    <select required {...field("paperOrigin")}>
                      <option value="">Choose a form</option>
                      {unknownChoice && <option disabled>{fields.paperOrigin}</option>}
                      <option value="our_paper">Our standard form</option>
                      <option value="counterparty">Vendor’s form</option>
                    </select>
                  </label>
                  <label>
                    Payment terms (days)
                    <input required type="number" min="0" {...field("paymentDays")} />
                  </label>
                  {lines.map((_, i) => (
                    <div className="govGrid wpFull" key={i}>
                      <label>
                        {lines.length === 1 ? "Order description" : `Line ${i + 1} description`}
                        <input required pattern=".*\S.*" {...field("lineItems", lines, i, "description")} />
                      </label>
                      <label>
                        {lines.length === 1 ? "Contract value (USD)" : `Line ${i + 1} amount (USD)`}
                        <input
                          required
                          type="number"
                          min="0"
                          step="0.01"
                          {...field("lineItems", lines, i, "amount")}
                        />
                      </label>
                    </div>
                  ))}
                </>
              ) : (
                <>
                  <label>
                    Contract value (USD)
                    <input required type="number" min="0" step="0.01" {...field("contractValueUsd")} />
                  </label>
                  <label className="wpFull">
                    Includes personal or regulated assessment data
                    <select
                      required
                      value={String(fields.includesRegulatedData ?? "")}
                      onChange={(e) => change({ includesRegulatedData: e.target.value === "true" })}
                    >
                      <option disabled value="">
                        Choose an answer
                      </option>
                      <option value="true">Yes</option>
                      <option value="false">No</option>
                    </select>
                  </label>
                </>
              )}
            </div>
            {(isNda || (isOrder && fields.paperOrigin === "our_paper")) && (
              <details
                className="wpDetails"
                open={session?.missingVariables?.includes("signatories") || (isNda && !session)}
                onInvalid={(e) => {
                  e.currentTarget.open = true;
                }}
              >
                <summary>
                  Signatories ·{" "}
                  {people
                    .map((s) => s.fullName)
                    .filter(Boolean)
                    .join(", ") || (isNda ? "Required" : "Optional")}
                </summary>
                {people.map((_, i) => (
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
                          {...field("signatories", people, i, key)}
                        />
                      </label>
                    ))}
                    {canEdit && (!isNda || i > 0) && (
                      <button
                        type="button"
                        onClick={() => change({ signatories: people.filter((_, j) => j !== i) })}
                      >
                        Remove signatory
                      </button>
                    )}
                  </div>
                ))}
                {canEdit && (
                  <button
                    type="button"
                    className="outline"
                    onClick={() => change({ signatories: [...people, {}] })}
                  >
                    Add signatory
                  </button>
                )}
              </details>
            )}
            {counterpartyTerms && people.length > 0 && (
              <p className="clmSub">
                Signatories retained for the standard form:{" "}
                {people.map((s) => s.fullName || "Unnamed").join(", ")}.
              </p>
            )}
          </fieldset>
          <div className="clmCard wpSubmit">
            <h3>{starters[current.id]?.name || current.name}</h3>
            <p className="clmSub">
              {isNda
                ? "Generate a Word agreement with the selected confidentiality terms and signatories."
                : isOrder
                  ? "Orders of $250,000 or more go to legal review. Only our standard form generates documents."
                  : "Contracts of $250,000 or more, or those involving regulated data, go to legal review."}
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
                onUseStandard={canEdit && !busy ? () => change({ paperOrigin: "our_paper" }) : null}
              />
            )}
            {canEdit ? (
              <>
                <button className="primary" type="submit" disabled={blocked}>
                  <FilePlus2 /> {isNda ? "Generate NDA" : "Submit intake"}
                </button>
                {!counterpartyTerms && (
                  <button className="outline" type="submit" value="review" disabled={blocked}>
                    Submit and create review <ArrowRight />
                  </button>
                )}
                <button type="submit" value="draft" formNoValidate disabled={blocked}>
                  Save draft
                </button>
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

function IntakeResult({ session, onUseStandard = null }) {
  const { openDoc, toast } = useDesk();
  const artifacts = session.generatedArtifacts || [];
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
        completed(session) && <p className="clmSub">No documents were generated for this intake.</p>
      )}
      {artifacts
        .filter((art) => !art.hideFromRequester)
        .map((art, i) => (
          <div className="clmFeedRow" key={i}>
            <span>{art.name || art.fileName}</span>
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

function Sessions({ sessions, canEdit, busy, open, copy, start }) {
  const { openDoc } = useDesk();
  const [query, setQuery] = useState("");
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
          <button type="button" className="primary" disabled={busy} onClick={start}>
            <FilePlus2 /> New intake
          </button>
        )}
      </div>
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
              <button type="button" className="outline" disabled={busy} onClick={() => open(s)}>
                {canEdit && !completed(s) ? "Resume intake" : "View intake"}
              </button>
              {s.linkedReviewId && (
                <button type="button" className="outline" onClick={() => openDoc(s.linkedReviewId)}>
                  Open linked review <ArrowRight />
                </button>
              )}
              {canEdit && Object.hasOwn(starters, s.workflowId) && (
                <>
                  <button type="button" className="outline" disabled={busy} onClick={() => copy(s)}>
                    Reuse details in new intake
                  </button>
                  {target !== s.workflowId && (
                    <button type="button" disabled={busy} onClick={() => copy(s, target)}>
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
