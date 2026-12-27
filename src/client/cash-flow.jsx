import { CalendarClock } from "lucide-react";
import "./cash-flow.css";

function money(value) {
  return value == null ? "—" : `$${value.toLocaleString("en-US")}`;
}

function monthLabel(ym) {
  if (!ym || !/^\d{4}-\d{2}$/.test(ym)) return ym || "";
  return new Date(`${ym}-01T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  });
}

function dateLabel(iso) {
  if (!iso) return "";
  return new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "UTC",
  });
}

function frequencyLabel(value) {
  if (value === "term") return "Initial-term invoice";
  if (value === "monthly") return "Monthly";
  if (value === "quarterly") return "Quarterly";
  if (value === "annual") return "Annual";
  return "Unresolved";
}

export default function CashFlowPanel({ cashFlow, onOpen }) {
  if (!cashFlow) return null;
  const months = cashFlow.monthly || [];
  const peak = Math.max(0, ...months.map((row) => row.knownValueUsd || 0));
  const empty = !cashFlow.contractCount;

  return (
    <div className="clmCard cashFlowCard">
      <div className="clmCardHead">
        <strong>Cash-flow rollup</strong>
        <span className="clmPill info">{cashFlow.horizonMonths}-month projection</span>
      </div>
      <p className="clmSub cashFlowLead">
        Figures come from recorded fee clauses, billing frequency, escalators, and dates on active contracts.
        Missing amounts stay unresolved.
      </p>
      {empty ? (
        <p className="clmSub" role="status">
          Activate a contract to roll up recorded fees, billing frequency, and upcoming renewal spend.
        </p>
      ) : (
        <>
          <div className="clmKpiGrid">
            <div className="clmKpi">
              <small>Upcoming commitment</small>
              <div className="kpiVal">{money(cashFlow.totalUpcomingUsd)}</div>
              <span className="kpiMeta">
                {cashFlow.knownUpcomingUsd
                  ? `${money(cashFlow.knownUpcomingUsd)} known`
                  : "No confirmed upcoming amount"}
                {cashFlow.unresolvedCount ? ` · ${cashFlow.unresolvedCount} unresolved` : ""}
              </span>
            </div>
            <div className="clmKpi">
              <small>Upcoming renewal spend</small>
              <div className="kpiVal">{money(cashFlow.totalRenewalUsd)}</div>
              <span className="kpiMeta">
                {cashFlow.renewalSpend?.length || 0} renewal{(cashFlow.renewalSpend?.length || 0) === 1 ? "" : "s"} in
                this window
                {cashFlow.renewalUnknownCount ? ` · ${cashFlow.renewalUnknownCount} without a confirmed amount` : ""}
              </span>
            </div>
            <div className="clmKpi">
              <small>Active contracts</small>
              <div className="kpiVal">{cashFlow.contractCount}</div>
              <span className="kpiMeta">
                {cashFlow.unresolvedCount
                  ? `${cashFlow.unresolvedCount} missing a recorded figure`
                  : "Every active contract has recorded cash-flow figures"}
              </span>
            </div>
          </div>

          <div className="cashFlowChart" role="img" aria-label="Monthly upcoming commitment from recorded contract figures">
            {months.map((row) => {
              const height = row.knownValueUsd && peak ? Math.max(8, Math.round((row.knownValueUsd / peak) * 88)) : 2;
              return (
                <div className="cashFlowBar" key={row.month}>
                  <span className="cashFlowBarValue">{row.totalCommitmentUsd == null ? "—" : money(row.knownValueUsd)}</span>
                  <span
                    className={`cashFlowBarFill${row.unknownValueCount ? " unresolved" : ""}`}
                    style={{ height: `${height}px` }}
                  />
                  <small>{monthLabel(row.month)}</small>
                </div>
              );
            })}
          </div>

          <div className="cashFlowTableWrap">
            <table className="cashFlowTable">
              <caption>Monthly cash-flow from recorded figures</caption>
              <thead>
                <tr>
                  <th scope="col">Month</th>
                  <th scope="col">Known amount</th>
                  <th scope="col">Invoices</th>
                  <th scope="col">Renewals</th>
                  <th scope="col">Unresolved</th>
                </tr>
              </thead>
              <tbody>
                {months.map((row) => (
                  <tr key={row.month}>
                    <th scope="row">{monthLabel(row.month)}</th>
                    <td>{row.totalCommitmentUsd == null ? "—" : money(row.knownValueUsd)}</td>
                    <td>{row.invoiceCount}</td>
                    <td>{row.renewalCount}</td>
                    <td>{row.unknownValueCount ? `${row.unknownValueCount} without a confirmed amount` : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {cashFlow.renewalSpend?.length > 0 && (
            <div className="cashFlowBlock">
              <strong>Upcoming renewal spend</strong>
              <div className="cashFlowList">
                {cashFlow.renewalSpend.map((row) => (
                  <div className="clmFeedRow" key={`${row.docId}-${row.date}`}>
                    <CalendarClock size={16} aria-hidden="true" />
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong>{row.title}</strong>
                      <div className="clmSub">
                        {dateLabel(row.date)} · {money(row.amountUsd)}
                        {row.escalatorPercent != null ? ` · ${row.escalatorPercent}% recorded escalator` : ""}
                        {row.amountUsd == null ? " · amount unresolved" : ""}
                      </div>
                    </div>
                    <button type="button" className="outline" onClick={() => onOpen?.(row.docId, row.citation)}>
                      Open
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}

          {cashFlow.unresolved?.length > 0 && (
            <div className="cashFlowBlock">
              <strong>Unresolved figures</strong>
              <p className="clmSub">These contracts stay out of a completed total until the missing figure is recorded.</p>
              <div className="cashFlowList">
                {cashFlow.unresolved.map((row) => (
                  <div className="clmFeedRow" key={row.docId}>
                    <div style={{ flex: 1, minWidth: 0 }}>
                      <strong>{row.title}</strong>
                      <div className="clmSub">
                        {row.reasons.join(" · ")}
                        {row.billingFrequency ? ` · ${frequencyLabel(row.billingFrequency)}` : ""}
                      </div>
                    </div>
                    <button type="button" className="outline" onClick={() => onOpen?.(row.docId, row.citation)}>
                      Open
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
