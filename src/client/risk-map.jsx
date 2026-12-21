import { useEffect, useMemo, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { accountLabel, riskBand, valueSourceLabel } from "./insights-data.js";
import { filterRiskPoints, riskLayout } from "./risk-layout.js";

const QUEUE_TABS = [
  ["all", "All matters"],
  ["needs_me", "Needs me"],
  ["waiting_on_others", "Waiting on others"],
  ["sent_signed", "Sent & signed"],
];

const usd = (n) => (Number.isFinite(n) ? `$${n.toLocaleString("en-US")}` : "—");
const compactUsd = (n) =>
  Number.isFinite(n)
    ? n.toLocaleString("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 })
    : "—";

function contractDetail({ title, matter, owner, ownerUsername, docId }) {
  return [matter !== title && matter, owner && accountLabel(owner, ownerUsername), docId !== title && docId]
    .filter(Boolean)
    .join(" · ");
}

function bubbleColor(point) {
  if (point.escalateEarly) return "#c2414b";
  const band = riskBand(point.overallRiskScore);
  return { high: "#d98218", medium: "#315bdb", low: "#1f9d6c", unscored: "#abb8cf" }[band];
}

function RiskPill({ score }) {
  const band = riskBand(score);
  const tone = { high: "high", medium: "warning", low: "ok", unscored: "neutral" }[band];
  return <span className={`clmPill ${tone}`}>{band === "unscored" ? "Unscored" : `${score}/100`}</span>;
}

function SelectedBubbleCard({ point, openDoc }) {
  if (!point) {
    return (
      <aside className="rmSummary" aria-live="polite">
        <strong>Selected matter</strong>
        <p className="clmSub">Select a bubble to inspect value, risk, queue, and SLA. Values come only from the matter record.</p>
      </aside>
    );
  }
  return (
    <aside className="rmSummary" aria-live="polite" aria-label={`Selected ${point.title}`}>
      <div className="clmCardHead">
        <strong>{point.title}</strong>
        {point.escalateEarly && <span className="clmPill high">Escalate early</span>}
      </div>
      <div className="clmSub">{contractDetail(point)}</div>
      <dl className="rmFacts">
        <div>
          <dt>Contract value</dt>
          <dd>
            {usd(point.contractValueUsd)}
            <span className="clmSub">{valueSourceLabel(point.contractValueSource) || "Unknown"}</span>
          </dd>
        </div>
        <div>
          <dt>Risk score</dt>
          <dd>
            <RiskPill score={point.overallRiskScore} />
          </dd>
        </div>
        <div>
          <dt>Department</dt>
          <dd>{point.department}</dd>
        </div>
        <div>
          <dt>Function</dt>
          <dd>{point.functionName}</dd>
        </div>
        <div>
          <dt>Queue</dt>
          <dd>{point.waitingOnLabel || "—"}</dd>
        </div>
        <div>
          <dt>SLA</dt>
          <dd className={point.slaOverdue ? "rmOverdue" : undefined}>{point.slaCountdown || "No SLA"}</dd>
        </div>
      </dl>
      {point.uncapped && <p className="clmSub">Unlimited liability wording is on this matter. Dollar exposure is not bounded.</p>}
      <button type="button" className="outline" onClick={() => openDoc(point.docId)}>
        Open matter <ArrowUpRight size={13} />
      </button>
    </aside>
  );
}

function BubbleChart({ points, selectedId, onSelect, openDoc, zone }) {
  const [compact, setCompact] = useState(() => globalThis.innerWidth <= 720);
  const [active, setActive] = useState(0);
  useEffect(() => {
    const phone = matchMedia("(max-width: 720px)");
    const resize = () => setCompact(phone.matches);
    phone.addEventListener("change", resize);
    return () => phone.removeEventListener("change", resize);
  }, []);
  const layout = riskLayout(points, compact, zone);
  const { W, H, pad, innerW, innerH, ticks, riskTicks, escalateX, escalateY, markers, points: plotted, escalateRisk, escalateValue } = layout;
  if (!plotted.length) {
    return <div className="clmSub">No contracts in this filter have both a risk score and a contract value to plot.</div>;
  }

  function move(event, idx) {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat) onSelect(plotted[idx].docId);
      return;
    }
    const step = { ArrowLeft: -1, ArrowUp: -1, ArrowRight: 1, ArrowDown: 1 }[event.key];
    if (!step) return;
    event.preventDefault();
    const next = (idx + step + plotted.length) % plotted.length;
    event.currentTarget.parentElement.children[next].focus();
  }

  const zoneX = Math.max(escalateX, pad.l);
  const zoneW = Math.max(0, pad.l + innerW - zoneX);
  const zoneH = Math.max(0, escalateY - pad.t);

  return (
    <div className="clmScatterWrap rmChart">
      <svg
        viewBox={`0 0 ${W} ${H}`}
        role="group"
        aria-label="Portfolio risk map. Log-scale contract value by risk score. Use arrow keys to move between matters, Enter or Space to select."
        style={{ width: "100%", height: "auto", display: "block" }}
      >
        <rect x={pad.l} y={pad.t} width={innerW} height={innerH} fill="#f8fafc" />
        {zoneW > 0 && zoneH > 0 && (
          <g>
            <rect x={zoneX} y={pad.t} width={zoneW} height={zoneH} fill="#fde8ea" />
            <text x={pad.l + innerW} y={14} fontSize="10" fill="#9f2d38" textAnchor="end">
              {zone?.label || `Escalate early (risk ${escalateRisk}+ & > $${Number(escalateValue).toLocaleString("en-US")})`}
            </text>
          </g>
        )}
        <line x1={pad.l} y1={pad.t} x2={pad.l} y2={pad.t + innerH} stroke="#cbd5e6" />
        <line x1={pad.l} y1={pad.t + innerH} x2={pad.l + innerW} y2={pad.t + innerH} stroke="#cbd5e6" />
        <line x1={escalateX} y1={pad.t} x2={escalateX} y2={pad.t + innerH} stroke="#e3b4b8" strokeDasharray="4 3" />
        <line x1={pad.l} y1={escalateY} x2={pad.l + innerW} y2={escalateY} stroke="#e3b4b8" strokeDasharray="4 3" />
        {riskTicks.map(({ score, y }) => (
          <text key={score} x={pad.l - 8} y={y + 3} fontSize="10" fill="#647188" textAnchor="end">
            {score}
          </text>
        ))}
        {ticks.map(({ value, x }) => (
          <text key={value} x={x} y={H - 10} fontSize="10" fill="#647188" textAnchor="middle">
            {compactUsd(value)}
          </text>
        ))}
        <text x={pad.l + innerW / 2} y={H - 2} fontSize="10" fill="#647188" textAnchor="middle">
          Contract value (log scale)
        </text>
        <text
          x={12}
          y={pad.t + innerH / 2}
          fontSize="10"
          fill="#647188"
          textAnchor="middle"
          transform={`rotate(-90 12 ${pad.t + innerH / 2})`}
        >
          Risk score
        </text>
        {plotted.map((point, idx) => {
            const marker = markers[idx];
            const selected = point.docId === selectedId;
            const value = `${valueSourceLabel(point.contractValueSource)} ${usd(point.contractValueUsd)}`;
            const label = `${point.title} · ${point.docId} · ${value} · Risk ${point.overallRiskScore}/100`;
            return (
              <circle
                key={point.docId}
                role="button"
                tabIndex={idx === Math.min(active, plotted.length - 1) ? 0 : -1}
                aria-label={`Select ${label}`}
                aria-pressed={selected}
                cx={marker.cx}
                cy={marker.cy}
                r={marker.r}
                fill={bubbleColor(point)}
                fillOpacity={selected ? 0.95 : 0.72}
                stroke={selected ? "#142955" : "#fff"}
                strokeWidth={selected ? 2.4 : 1.4}
                style={{ cursor: "pointer" }}
                onFocus={() => {
                  setActive(idx);
                  onSelect(point.docId);
                }}
                onKeyDown={(event) => move(event, idx)}
                onClick={() => onSelect(point.docId)}
                onDoubleClick={() => openDoc(point.docId)}
              >
                <title>{label}</title>
              </circle>
            );
        })}
      </svg>
      <div className="clmSub">
        {plotted.length} of {points.length} filtered contracts have both a score and value. Bubble size follows recorded
        contract value. The X axis is logarithmic. No market-standard statistics are shown.
      </div>
      <div className="clmScatterLegend">
        <span>
          <i style={{ background: "#c2414b" }} />
          Escalate early
        </span>
        <span>
          <i style={{ background: "#d98218" }} />
          High risk
        </span>
        <span>
          <i style={{ background: "#315bdb" }} />
          Medium risk
        </span>
        <span>
          <i style={{ background: "#1f9d6c" }} />
          Lower risk
        </span>
        <span>Larger bubble = higher contract value</span>
      </div>
    </div>
  );
}

export default function PortfolioRiskMap({ map, openDoc }) {
  const [queue, setQueue] = useState("all");
  const [department, setDepartment] = useState("");
  const [functionName, setFunctionName] = useState("");
  const [selectedId, setSelectedId] = useState(null);
  const filtered = useMemo(
    () => filterRiskPoints(map.points, { queue, department, functionName }),
    [map.points, queue, department, functionName],
  );
  const selected = filtered.find((point) => point.docId === selectedId) || null;
  const queueCounts = {
    all: map.points.filter((point) => point.queue).length,
    needs_me: filterRiskPoints(map.points, { queue: "needs_me" }).length,
    waiting_on_others: map.queues?.waiting_on_others ?? 0,
    sent_signed: map.queues?.sent_signed ?? 0,
  };

  useEffect(() => {
    if (selectedId && !filtered.some((point) => point.docId === selectedId)) setSelectedId(null);
  }, [filtered, selectedId]);

  return (
    <div className="rmWrap">
      <div className="rmToolbar">
        <div className="rmQueues" role="tablist" aria-label="Risk map queues">
          {QUEUE_TABS.map(([key, label]) => (
            <button
              key={key}
              type="button"
              role="tab"
              aria-selected={queue === key}
              onClick={() => setQueue(key)}
            >
              {label}
              <span className="clmTabBadge">{queueCounts[key]}</span>
            </button>
          ))}
        </div>
        <label>
          Department
          <select aria-label="Department filter" value={department} onChange={(event) => setDepartment(event.target.value)}>
            <option value="">All departments</option>
            {(map.departments || []).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Function
          <select aria-label="Function filter" value={functionName} onChange={(event) => setFunctionName(event.target.value)}>
            <option value="">All functions</option>
            {(map.functions || []).map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      </div>

      <div className="rmStage">
        <BubbleChart points={filtered} selectedId={selected?.docId} onSelect={setSelectedId} openDoc={openDoc} zone={map.escalateEarly} />
        <SelectedBubbleCard point={selected} openDoc={openDoc} />
      </div>

      <div className="rmQueueList" aria-label="Filtered queue">
        {filtered.length === 0 && <div className="clmSub">No matters match these filters.</div>}
        {filtered.map((point) => (
          <button
            type="button"
            key={point.docId}
            className={`rmQueueRow${selected?.docId === point.docId ? " selected" : ""}`}
            onClick={() => setSelectedId(point.docId)}
          >
            <span>
              <strong>{point.title}</strong>
              <span className="clmSub">{contractDetail(point)}</span>
            </span>
            <span className="clmPill neutral">{point.waitingOnLabel || "—"}</span>
            <span className={point.slaOverdue ? "rmOverdue" : "clmSub"}>{point.slaCountdown || "No SLA"}</span>
            <RiskPill score={point.overallRiskScore} />
          </button>
        ))}
      </div>
    </div>
  );
}
