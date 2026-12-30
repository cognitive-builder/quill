import { useState } from "react";
import { BarChart3, Download } from "lucide-react";
import { response } from "./ui.jsx";
import "./nl-reports.css";

const EXAMPLES = [
  "How many contracts are in each business unit?",
  "What is the recorded contract value by business unit?",
  "What is the recorded contract value by vendor?",
  "How many contracts are in each lifecycle stage?",
  "How many open obligations are in each category?",
  "What is the upcoming renewal spend by month?",
  "What is the recorded annualized vendor spend by criticality?",
  "How many playbook deviations are in each clause family?",
];

function money(value) {
  return value == null || value === "" ? "—" : `$${Number(value).toLocaleString("en-US")}`;
}

function displayValue(value, unit) {
  if (value == null || value === "") return "—";
  return unit === "usd" ? money(value) : String(value);
}

function monthLabel(value) {
  if (!/^\d{4}-\d{2}$/.test(value)) return value;
  return new Date(`${value}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

export default function NaturalLanguageReports() {
  const [question, setQuestion] = useState(EXAMPLES[0]);
  const [report, setReport] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function ask(nextQuestion = question) {
    const asked = String(nextQuestion || "").trim();
    if (!asked) {
      setError("Ask a specific question about recorded workspace contracts.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const data = await response("/api/v1/analytics/reports", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ question: asked }),
      });
      setReport(data.report);
    } catch (err) {
      setReport(null);
      setError(err.message || "Unable to run this report.");
    } finally {
      setBusy(false);
    }
  }

  const series = report?.chart?.series || [];
  const peak = Math.max(0, ...series.map((row) => row.value || 0));
  const csvHref = report && !report.abstained
    ? `/api/v1/analytics/reports?question=${encodeURIComponent(report.question)}&format=csv`
    : null;

  return (
    <div className="clmCard nlReportsCard">
      <div className="clmCardHead">
        <strong>
          <BarChart3 size={16} aria-hidden="true" /> Ask a question
        </strong>
        <span className="clmSub">Charts and CSV files use recorded workspace contracts only</span>
      </div>
      <p className="clmSub nlReportsLead">
        Ask about business units, vendors, lifecycle, obligations, renewal spend, or playbook deviations.
        Missing amounts stay unresolved. Market figures are not available.
      </p>
      <form
        className="nlReportsForm"
        onSubmit={(event) => {
          event.preventDefault();
          ask();
        }}
      >
        <label className="nlReportsLabel" htmlFor="nl-report-question">
          Portfolio question
        </label>
        <div className="clmInlineRow">
          <input
            id="nl-report-question"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
            placeholder="How many contracts are in each business unit?"
            maxLength={500}
          />
          <button type="submit" className="primary" disabled={busy}>
            {busy ? "Running…" : "Run report"}
          </button>
        </div>
      </form>
      {error && (
        <p className="clmSub" role="alert">
          {error}
        </p>
      )}
      {report?.abstained && (
        <p className="nlReportsAbstain" role="status">
          {report.reason}
        </p>
      )}
      {report && !report.abstained && (
        <div className="nlReportsResult">
          <div className="clmCardHead">
            <strong>{report.title}</strong>
            {csvHref && (
              <a className="btn outline" href={csvHref} download="quill-report.csv">
                <Download size={14} /> Download CSV
              </a>
            )}
          </div>
          <p className="clmSub">{report.summary}</p>
          <div
            className="nlReportsChart"
            role="img"
            aria-label={`${report.title}. ${series
              .map((row) => `${monthLabel(row.label)} ${displayValue(row.value, report.chart.unit)}`)
              .join(", ")}`}
          >
            {series.map((row) => {
              const width = row.value && peak ? Math.max(8, Math.round((row.value / peak) * 100)) : 2;
              return (
                <div className="nlReportsBar" key={row.label}>
                  <span className="nlReportsBarLabel">{monthLabel(row.label)}</span>
                  <span className="nlReportsBarTrack">
                    <span
                      className={`nlReportsBarFill${row.unresolved ? " unresolved" : ""}`}
                      style={{ width: `${width}%` }}
                    />
                  </span>
                  <span className="nlReportsBarValue">{displayValue(row.value, report.chart.unit)}</span>
                </div>
              );
            })}
          </div>
          <div className="nlReportsTableWrap">
            <table className="nlReportsTable">
              <caption>{report.title}</caption>
              <thead>
                <tr>
                  {report.columns.map((column) => (
                    <th key={column} scope="col">
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {report.rows.map((row, index) => (
                  <tr key={`${report.planId}-${index}`}>
                    {report.columns.map((column, columnIndex) => {
                      const Cell = columnIndex === 0 ? "th" : "td";
                      const raw = row[column];
                      const numeric = /USD|Contracts|Unresolved|Deviations|obligations|clauses|value/i.test(column);
                      return (
                        <Cell key={column} scope={columnIndex === 0 ? "row" : undefined}>
                          {numeric && /USD/.test(column) ? money(raw) : raw === "" || raw == null ? "—" : raw}
                        </Cell>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="clmSub">
            Same question, same workspace records, same figures. Report fingerprint {report.fingerprint.slice(0, 12)}.
          </p>
        </div>
      )}
      <div className="nlReportsExamples" role="group" aria-label="Example questions">
        {EXAMPLES.map((example) => (
          <button
            key={example}
            type="button"
            className="outline"
            onClick={() => {
              setQuestion(example);
              ask(example);
            }}
          >
            {example}
          </button>
        ))}
      </div>
    </div>
  );
}
