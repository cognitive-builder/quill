import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { EMBED_SOURCE, verifiedCitations, verifiedFindings } from "../domain/embeds.js";
import "./embed.css";

const params = new URLSearchParams(location.search);
const kind = ["contract", "ask", "intake"].includes(params.get("kind")) ? params.get("kind") : "contract";
const docId = params.get("id") || "sample";
const workflowId = params.get("workflow") || "wf-mutual-nda";

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || "Could not load this widget.");
  return data;
}

function notify(type, detail = {}) {
  if (window.parent === window) return;
  window.parent.postMessage({ source: EMBED_SOURCE, type, kind, ...detail }, location.origin);
}

function ContractWidget() {
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let current = true;
    Promise.all([
      api(`/api/v1/contracts/${encodeURIComponent(docId)}`),
      api(`/api/v1/contracts/${encodeURIComponent(docId)}/review`),
      api(`/api/v1/contracts/${encodeURIComponent(docId)}/lifecycle`),
    ]).then(
      ([contract, review, lifecycle]) => {
        if (!current) return;
        setData({ contract: contract.contract, review, lifecycle });
        notify("ready", { docId, findingCount: verifiedFindings(review).length });
      },
      (err) => current && setError(err.message),
    );
    return () => {
      current = false;
    };
  }, []);
  if (error) return <p className="embedError" role="alert">{error}</p>;
  if (!data) return <p role="status">Loading contract summary…</p>;
  const findings = verifiedFindings(data.review);
  return (
    <>
      <h1>{data.contract.title}</h1>
      <p className="embedMeta">
        {data.lifecycle.lifecycle.label} · Currently with {data.lifecycle.lifecycle.currentlyWith}
      </p>
      <p className="embedNote">This widget is read-only. Findings quote verified contract text only.</p>
      {findings.length ? (
        <ul className="embedList">
          {findings.map((row) => (
            <li key={`${row.ruleId || row.title}-${row.evidence.clauseId}`}>
              <strong>{row.title || "Verified finding"}</strong>
              <blockquote cite={`#${row.evidence.clauseId}`}>{row.evidence.quote}</blockquote>
            </li>
          ))}
        </ul>
      ) : (
        <p>No verified findings are recorded for this matter.</p>
      )}
    </>
  );
}

function AskWidget() {
  const [question, setQuestion] = useState("What is the liability cap?");
  const [result, setResult] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function ask(event) {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      const answer = await api("/api/v1/qa", { scope: "document", docId, question });
      setResult(answer);
      notify("answer", { docId, abstained: Boolean(answer.abstained) || verifiedCitations(answer).length === 0 });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  const citations = verifiedCitations(result);
  return (
    <>
      <h1>Cited question</h1>
      <p className="embedNote">Answers quote recorded contract text. If no verified source remains, Quill abstains.</p>
      <form className="embedForm" onSubmit={ask}>
        <label>
          Question
          <input value={question} onChange={(event) => setQuestion(event.target.value)} required maxLength={2000} />
        </label>
        <button type="submit" className="embedPrimary" disabled={busy || !question.trim()}>
          Ask with citations
        </button>
      </form>
      {error && <p className="embedError" role="alert">{error}</p>}
      {result && (
        <div className="embedAnswer">
          {citations.length ? (
            <>
              <p>{result.answer || result.message}</p>
              <ul className="embedList">
                {citations.map((row, index) => (
                  <li key={`${row.clauseId || "cite"}-${index}`}>
                    <blockquote>{row.quote}</blockquote>
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p>Quill could not verify a source for this question, so it abstains.</p>
          )}
        </div>
      )}
    </>
  );
}

function IntakeWidget() {
  const [catalog, setCatalog] = useState(null);
  const [answers, setAnswers] = useState({
    counterpartyName: "",
    purpose: "",
    effectiveDate: "",
    governingLaw: "Delaware",
    confidentialityYears: "2",
    signatories: [{ fullName: "", title: "", email: "" }],
  });
  const [preview, setPreview] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api("/api/v1/intake").then(setCatalog, (err) => setError(err.message));
  }, []);
  const workflow = catalog?.workflows?.find((row) => row.id === workflowId) || catalog?.workflows?.[0];
  function setField(name, value) {
    setAnswers((current) => ({ ...current, [name]: value }));
  }
  async function submit(confirmed) {
    setBusy(true);
    setError("");
    try {
      const result = await api("/api/v1/intake", {
        workflowId: workflow?.id || workflowId,
        answers: {
          ...answers,
          confidentialityYears: Number(answers.confidentialityYears),
        },
        confirmed,
      });
      setPreview(result);
      notify(confirmed ? "intake-confirmed" : "intake-preview", {
        workflowId: result.workflowId,
        sessionId: result.session?.id || null,
        created: Boolean(result.created),
      });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  if (error && !catalog) return <p className="embedError" role="alert">{error}</p>;
  if (!catalog) return <p role="status">Loading intake…</p>;
  return (
    <>
      <h1>{workflow?.name || "Intake"}</h1>
      <p className="embedNote">Preview checks the answers. Confirm intake saves a draft. Quill does not send email.</p>
      <form
        className="embedForm"
        onSubmit={(event) => {
          event.preventDefault();
          submit(false);
        }}
      >
        <label>
          Counterparty legal name
          <input value={answers.counterpartyName} onChange={(event) => setField("counterpartyName", event.target.value)} required />
        </label>
        <label>
          Business purpose
          <input value={answers.purpose} onChange={(event) => setField("purpose", event.target.value)} required />
        </label>
        <label>
          Effective date
          <input type="date" value={answers.effectiveDate} onChange={(event) => setField("effectiveDate", event.target.value)} required />
        </label>
        <label>
          Governing law
          <select value={answers.governingLaw} onChange={(event) => setField("governingLaw", event.target.value)}>
            <option>New York</option>
            <option>Delaware</option>
            <option>California</option>
          </select>
        </label>
        <label>
          Survival term (years)
          <input
            type="number"
            min="1"
            value={answers.confidentialityYears}
            onChange={(event) => setField("confidentialityYears", event.target.value)}
            required
          />
        </label>
        <label>
          Signatory full name
          <input
            value={answers.signatories[0].fullName}
            onChange={(event) => setField("signatories", [{ ...answers.signatories[0], fullName: event.target.value }])}
            required
          />
        </label>
        <label>
          Signatory title
          <input
            value={answers.signatories[0].title}
            onChange={(event) => setField("signatories", [{ ...answers.signatories[0], title: event.target.value }])}
            required
          />
        </label>
        <label>
          Signatory email
          <input
            type="email"
            value={answers.signatories[0].email}
            onChange={(event) => setField("signatories", [{ ...answers.signatories[0], email: event.target.value }])}
            required
          />
        </label>
        <div className="embedActions">
          <button type="submit" className="embedPrimary" disabled={busy}>Preview intake</button>
          <button
            type="button"
            className="embedSecondary"
            disabled={busy || !preview || Boolean(preview.missingVariables?.length)}
            onClick={() => submit(true)}
          >
            Confirm intake
          </button>
        </div>
      </form>
      {error && <p className="embedError" role="alert">{error}</p>}
      {preview && (
        <p role="status">
          {preview.created
            ? `Draft intake saved. Continue it in Quill at ${preview.session.continuationUrl}.`
            : preview.missingVariables?.length
              ? `Add ${preview.missingVariables.join(", ")} before confirming.`
              : preview.deflection?.message || "Intake answers are ready to confirm."}
        </p>
      )}
    </>
  );
}

export default function EmbedApp() {
  useEffect(() => {
    document.title = "Quill embed";
    notify("ready", { docId, workflowId });
  }, []);
  return (
    <main className="embedShell">
      <p className="embedBrand">Quill</p>
      {kind === "ask" ? <AskWidget /> : kind === "intake" ? <IntakeWidget /> : <ContractWidget />}
    </main>
  );
}

createRoot(document.getElementById("root")).render(<EmbedApp />);
