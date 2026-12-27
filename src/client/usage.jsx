import { useEffect, useState } from "react";
import {
  Activity, ArrowRight, Building2, CheckCheck, CircleAlert, CircleDollarSign,
  ClipboardList, FileCheck2, Files, RefreshCw, Sparkles,
} from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import "./usage.css";

const count = (n) => Number(n || 0).toLocaleString("en-US");
const qty = (n, noun) => `${count(n)} ${noun}${n === 1 ? "" : "s"}`;
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });

function dateLabel(iso) {
  return Number.isFinite(Date.parse(iso))
    ? new Date(iso).toLocaleString("en-US", {
      timeZone: "America/New_York", month: "short", day: "numeric",
      hour: "numeric", minute: "2-digit",
    }) + " ET"
    : "—";
}

function monthLabel(month) {
  return Number.isFinite(Date.parse(`${month}-01`))
    ? new Date(`${month}-01T00:00:00Z`).toLocaleDateString("en-US", {
      timeZone: "UTC", month: "long", year: "numeric",
    })
    : month;
}

function Empty({ title, children }) {
  return (
    <div className="useEmpty" role="status">
      <strong>{title}</strong>
      {children}
    </div>
  );
}

function Metric({ icon: Icon, title, number, note, onClick }) {
  return (
    <button type="button" className="useMetric" onClick={onClick} disabled={!onClick}>
      <span className="useMetricLabel"><Icon size={16} />{title}</span>
      <strong>{number}</strong>
      <span className="useMeta">{note}</span>
    </button>
  );
}

function Bars({ rows, total }) {
  const max = Math.max(1, ...rows.map((row) => row.n));
  return (
    <div className="useBars">
      {rows.map((row) => (
        <div key={row.id} className="useBar">
          <span>{row.label}</span>
          <svg viewBox="0 0 100 12" preserveAspectRatio="none" aria-hidden="true">
            <rect width="100" height="12" fill="#f0f3f9" />
            <rect width={100 * row.n / max} height="12" rx="0.9" fill="#4972e3" />
          </svg>
          <strong>{count(row.n)}</strong>
          <span className="useMeta">{total ? `${Math.round(100 * row.n / total)}%` : "—"}</span>
        </div>
      ))}
    </div>
  );
}

export default function UsagePage() {
  const { navigate, openDoc } = useDesk();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    setData(null);
    response("/api/v1/analytics/usage", { signal: controller.signal })
      .then((result) => {
        if (!controller.signal.aborted) setData(result.usage);
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || "Unable to load usage.");
      });
    return () => controller.abort();
  }, [attempt]);

  const refresh = () => setAttempt((n) => n + 1);
  const jump = (id) => document.getElementById(id)?.scrollIntoView({ block: "start" });

  if (error) {
    return (
      <div className="usePage">
        <div className="useWarning" role="alert">
          <CircleAlert size={17} /> {error}
          <button type="button" onClick={refresh}>Try again</button>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="usePage">
        <div className="usePanel useMessage" role="status"><RefreshCw size={18} /> Loading usage…</div>
      </div>
    );
  }

  const { totals, value, reviewOutcomes, approvalOutcomes, turnaround, playbookAdherence, intake } = data;
  const reviewRows = [
    ["proposed", "Proposed"], ["tracked", "Tracked"], ["accepted", "Accepted"],
    ["rejected", "Rejected"], ["dismissed", "Dismissed"],
  ].map(([id, label]) => ({ id, label, n: reviewOutcomes[id] || 0 }));
  const approvalRows = [
    ["pending", "Pending"], ["waiting_dependency", "Waiting on approval"],
    ["approved", "Approved"], ["revision_requested", "Revision requested"],
    ["superseded", "Superseded"],
  ].map(([id, label]) => ({ id, label, n: approvalOutcomes[id] || 0 }));

  return (
    <div className="usePage">
      <div className="useHeading">
        <div>
          <h1>Usage</h1>
          <p>
            Usage and review outcomes from recorded workspace activity
            {data.generatedAt ? (
              <>
                {" · "}
                <time className="useWhen" dateTime={data.generatedAt}>{dateLabel(data.generatedAt)}</time>
              </>
            ) : null}.
            Counts come from stored records. This is not a business ROI result.
          </p>
        </div>
        <button type="button" className="useBtn" aria-label="Refresh usage" onClick={refresh}>
          <RefreshCw size={16} />
        </button>
      </div>

      {!data.recordedActivity ? (
        <section className="usePanel">
          <Empty title="No recorded activity exists in this workspace.">
            <p>Open a contract, run a review, or save an intake to record activity.</p>
            <button type="button" className="useLink" onClick={() => navigate("contracts")}>
              Go to contracts <ArrowRight size={15} />
            </button>
          </Empty>
        </section>
      ) : (
        <>
          <div className="useMetrics">
            <Metric icon={Files} title="Contracts" number={count(totals.contracts)}
              note={`${count(totals.recordedReviews)} with a stored playbook or first-pass review`}
              onClick={() => jump("use-activity")} />
            <Metric icon={ClipboardList} title="Review decisions" number={count(reviewOutcomes.total)}
              note={reviewOutcomes.total ? `${count(reviewOutcomes.accepted)} accepted · ${count(reviewOutcomes.rejected)} rejected` : "No recorded review decisions exist."}
              onClick={() => jump("use-reviews")} />
            <Metric icon={CheckCheck} title="Approval steps" number={count(approvalOutcomes.total)}
              note={approvalOutcomes.total ? `${count(approvalOutcomes.approved)} approved · ${count(approvalOutcomes.pending)} pending` : "No recorded approval steps exist."}
              onClick={() => jump("use-approvals")} />
            <Metric icon={CircleDollarSign} title="Recorded value"
              number={value.recordedValueUsd ? usd.format(value.recordedValueUsd) : "—"}
              note={value.recordedValueCount
                ? `${count(value.recordedValueCount)} of ${qty(totals.contracts, "contract")} have a recorded value`
                : "No recorded contract values exist."}
              onClick={() => jump("use-value")} />
          </div>

          <section className="usePanel" id="use-activity">
            <div className="usePanelHead">
              <h2><Activity size={18} /> Recorded activity</h2>
            </div>
            <div className="useFacts">
              <div><strong>{count(totals.savedVersions)}</strong><span>Saved versions</span></div>
              <div><strong>{count(totals.comments)}</strong><span>Comments</span></div>
              <div><strong>{count(totals.sentRounds)}</strong><span>Sent rounds</span></div>
              <div><strong>{count(totals.returnedRounds)}</strong><span>Returned drafts</span></div>
              <div><strong>{count(totals.intakeSessions)}</strong><span>Intake sessions</span></div>
              <div>
                <strong>{data.usageLogAvailable ? count(totals.aiUsageEvents) : "—"}</strong>
                <span>{data.usageLogAvailable ? "AI usage events" : "AI usage log limited to owners"}</span>
              </div>
            </div>
            {!totals.savedVersions && !totals.comments && !totals.sentRounds && !totals.returnedRounds
              && !totals.intakeSessions && !(data.usageLogAvailable && totals.aiUsageEvents) ? (
              <Empty title="No recorded versions, comments, rounds, intake sessions, or AI usage exist." />
            ) : data.months.length ? (
              <>
                <p className="useMeta">
                  Each bar counts one saved version, comment, sent round, returned draft, intake session, or AI usage event
                  with a stored timestamp in that month. The chart includes every month from the first to the last recorded activity, with zero for months that have no stored timestamps.
                  {data.activity?.dated != null && (
                    <> {count(data.activity.dated)} of {count(data.activity.counted)} recorded activity items have a stored month.</>
                  )}
                  {data.activity?.undated ? ` ${count(data.activity.undated)} have no stored timestamp.` : ""}
                </p>
                <Bars
                  total={data.activity?.dated || data.months.reduce((sum, row) => sum + row.count, 0)}
                  rows={data.months.map((row) => ({ id: row.month, label: monthLabel(row.month), n: row.count }))}
                />
              </>
            ) : (
              <Empty title="No recorded activity timestamps exist." />
            )}
          </section>

          <div className="useSplit">
            <section className="usePanel" id="use-reviews">
              <div className="usePanelHead"><h2><FileCheck2 size={18} /> Review outcomes</h2></div>
              {reviewOutcomes.total ? (
                <>
                  <Bars rows={reviewRows} total={reviewOutcomes.total} />
                  <p className="useMeta">Each count is a stored change status on a workspace contract.</p>
                </>
              ) : (
                <Empty title="No recorded review decisions exist." />
              )}
            </section>
            <section className="usePanel" id="use-approvals">
              <div className="usePanelHead"><h2><CheckCheck size={18} /> Approval outcomes</h2></div>
              {approvalOutcomes.total ? (
                <>
                  <Bars rows={approvalRows} total={approvalOutcomes.total} />
                  <p className="useMeta">Each count is a stored approval step on a workspace contract.</p>
                </>
              ) : (
                <Empty title="No recorded approval steps exist." />
              )}
            </section>
          </div>

          <div className="useSplit">
            <section className="usePanel" id="use-value">
              <div className="usePanelHead"><h2><CircleDollarSign size={18} /> Recorded contract value</h2></div>
              {value.recordedValueCount || value.inferredValueCount ? (
                <div className="useFacts">
                  <div>
                    <strong>{value.recordedValueUsd ? usd.format(value.recordedValueUsd) : "—"}</strong>
                    <span>{count(value.recordedValueCount)} with a recorded value</span>
                  </div>
                  <div>
                    <strong>{count(value.inferredValueCount)}</strong>
                    <span>Value inferred from stored clause text</span>
                  </div>
                  <div>
                    <strong>{count(value.unknownValueCount)}</strong>
                    <span>No recorded or inferred value</span>
                  </div>
                </div>
              ) : (
                <Empty title="No recorded contract values exist." />
              )}
            </section>
            <section className="usePanel">
              <div className="usePanelHead"><h2>Completed cycles and playbook</h2></div>
              <div className="useFacts">
                <div>
                  <strong>{turnaround.avgCycleDays == null ? "—" : `${turnaround.avgCycleDays}d`}</strong>
                  <span>
                    {turnaround.slaTracked
                      ? `Average of ${qty(turnaround.slaTracked, "completed cycle")} with recorded dates`
                      : "No completed cycles with recorded dates exist."}
                  </span>
                </div>
                <div>
                  <strong>{turnaround.slaCompliancePct == null ? "—" : `${turnaround.slaCompliancePct}%`}</strong>
                  <span>
                    {turnaround.slaTracked
                      ? `${count(turnaround.slaMet)} of ${count(turnaround.slaTracked)} tracked cycles met the business-unit target`
                      : "No tracked cycles exist."}
                  </span>
                </div>
                <div>
                  <strong>{playbookAdherence.withinPlaybookPct == null ? "—" : `${playbookAdherence.withinPlaybookPct}%`}</strong>
                  <span>
                    {playbookAdherence.totalClausesEvaluated
                      ? `${count(playbookAdherence.withinPlaybookClauses)} of ${qty(playbookAdherence.totalClausesEvaluated, "scored clause")} within policy`
                      : "No scored clauses exist."}
                  </span>
                </div>
                <div>
                  <strong>{intake.deflectionRatePct == null ? "—" : `${intake.deflectionRatePct}%`}</strong>
                  <span>
                    {intake.tracked
                      ? `${count(intake.selfService)} of ${qty(intake.tracked, "recorded intake decision")} routed to self-service`
                      : "No recorded intake decisions exist."}
                  </span>
                </div>
              </div>
            </section>
          </div>

          {data.units.length > 0 && (
            <section className="usePanel">
              <div className="usePanelHead"><h2><Building2 size={18} /> Business units</h2></div>
              <div className="useTableWrap">
                <table className="useTable">
                  <thead>
                    <tr>
                      <th>Business unit</th>
                      <th>Contracts</th>
                      <th>Recorded reviews</th>
                      <th>Review decisions</th>
                      <th>Approval steps</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.units.map((unit) => (
                      <tr key={unit.buId}>
                        <td>{unit.buName}</td>
                        <td>{count(unit.contracts)}</td>
                        <td>{count(unit.recordedReviews)}</td>
                        <td>{count(unit.recordedChanges)}</td>
                        <td>{count(unit.recordedApprovals)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          <section className="usePanel">
            <div className="usePanelHead"><h2><Sparkles size={18} /> Recent recorded events</h2></div>
            {data.recent.length ? (
              <ol className="useEvents">
                {data.recent.map((event, index) => (
                  <li key={`${event.kind}:${event.at}:${index}`}>
                    <div>
                      <strong>{event.title}</strong>
                      <span className="useMeta">{dateLabel(event.at)}</span>
                    </div>
                    {event.docId && (
                      <button type="button" className="useLink" onClick={() => openDoc(event.docId)}>
                        Open <ArrowRight size={15} />
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <Empty title="No recorded events with stored timestamps exist." />
            )}
          </section>

          <section className="usePanel">
            <div className="usePanelHead"><h2>AI usage log</h2></div>
            {!data.usageLogAvailable ? (
              <Empty title="The AI usage log is available to workspace owners." />
            ) : data.usageLog.length ? (
              <ol className="useEvents">
                {data.usageLog.map((row, index) => (
                  <li key={`${row.at}:${index}`}>
                    <div>
                      <strong>{row.action || "Recorded AI action"}</strong>
                      <span className="useMeta">
                        {[row.actor, row.provider, dateLabel(row.at)].filter(Boolean).join(" · ")}
                      </span>
                    </div>
                    {row.documentId && (
                      <button type="button" className="useLink" onClick={() => openDoc(row.documentId)}>
                        Open <ArrowRight size={15} />
                      </button>
                    )}
                  </li>
                ))}
              </ol>
            ) : (
              <Empty title="No recorded AI usage exists." />
            )}
          </section>
        </>
      )}
    </div>
  );
}
