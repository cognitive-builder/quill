// Log-scale Contract Value × Risk Score bubble layout for the portfolio map.
// Bubble radius follows contract value. The escalate-early zone is risk 75+
// and contract value greater than $1M.

export const ESCALATE_EARLY_RISK = 75;
export const ESCALATE_EARLY_VALUE_USD = 1_000_000;

const VALUE_FLOOR = 10_000;

function finitePositive(value) {
  return Number.isFinite(value) && value > 0;
}

export function logTicks(minVal, maxVal, escalateValue = ESCALATE_EARLY_VALUE_USD) {
  const ticks = [];
  const start = Math.floor(Math.log10(Math.max(minVal, 1)));
  const end = Math.ceil(Math.log10(Math.max(maxVal, minVal * 10)));
  for (let exp = start; exp <= end; exp++) {
    const value = 10 ** exp;
    if (value >= minVal * 0.999 && value <= maxVal * 1.001) ticks.push(value);
  }
  if (!ticks.includes(escalateValue) && escalateValue >= minVal && escalateValue <= maxVal) {
    ticks.push(escalateValue);
    ticks.sort((a, b) => a - b);
  }
  return ticks;
}

export function bubbleRadius(value, minVal, maxVal, compact) {
  const lo = Math.log10(Math.max(minVal, 1));
  const hi = Math.log10(Math.max(maxVal, minVal * 10, 10));
  const t = hi === lo ? 0.5 : (Math.log10(Math.max(value, 1)) - lo) / (hi - lo);
  const minR = compact ? 7 : 6;
  const maxR = compact ? 16 : 18;
  return minR + Math.max(0, Math.min(1, t)) * (maxR - minR);
}

export function filterRiskPoints(points, { queue, department, functionName } = {}) {
  return (points || []).filter((point) => {
    if (queue && queue !== "all" && point.queue !== queue) return false;
    if (department && point.department !== department) return false;
    if (functionName && point.functionName !== functionName) return false;
    return point.queue != null;
  });
}

export function riskLayout(contracts, compact, zone = {}) {
  const escalateRisk = Number.isFinite(zone.riskScore) ? zone.riskScore : ESCALATE_EARLY_RISK;
  const escalateValue = Number.isFinite(zone.valueUsd) ? zone.valueUsd : ESCALATE_EARLY_VALUE_USD;
  const points = contracts.filter((p) => finitePositive(p.contractValueUsd) && Number.isFinite(p.overallRiskScore));
  const W = compact ? 340 : 720;
  const H = compact ? 340 : 380;
  const pad = { l: compact ? 36 : 44, r: 18, t: 28, b: 40 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const dataMin = points.reduce((min, p) => Math.min(min, p.contractValueUsd), Infinity);
  const dataMax = points.reduce((max, p) => Math.max(max, p.contractValueUsd), 0);
  const minVal = Math.min(Number.isFinite(dataMin) ? dataMin : VALUE_FLOOR, VALUE_FLOOR);
  const maxVal = Math.max(dataMax, escalateValue * 1.2, minVal * 10);
  const logMin = Math.log10(minVal);
  const logMax = Math.log10(maxVal);
  const logSpan = logMax - logMin || 1;

  const xOf = (value) => pad.l + ((Math.log10(Math.max(value, minVal)) - logMin) / logSpan) * innerW;
  const yOf = (risk) => pad.t + (1 - Math.max(0, Math.min(100, risk)) / 100) * innerH;

  const markers = points.map((point) => {
    const x = xOf(point.contractValueUsd);
    const y = yOf(point.overallRiskScore);
    const r = bubbleRadius(point.contractValueUsd, minVal, maxVal, compact);
    return {
      x,
      y,
      cx: Math.max(pad.l + r, Math.min(W - pad.r - r, x)),
      cy: Math.max(pad.t + r, Math.min(H - pad.b - r, y)),
      r,
    };
  });

  return {
    W,
    H,
    pad,
    innerW,
    innerH,
    minVal,
    maxVal,
    logMin,
    logMax,
    points,
    markers,
    ticks: logTicks(minVal, maxVal, escalateValue).map((value) => ({ value, x: xOf(value) })),
    riskTicks: [0, 50, escalateRisk, 100].map((score) => ({ score, y: yOf(score) })),
    escalateX: xOf(escalateValue),
    escalateY: yOf(escalateRisk),
    escalateRisk,
    escalateValue,
    xOf,
    yOf,
  };
}
