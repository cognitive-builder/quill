// Share space between the two value ranges instead of compressing every
// small contract into a few pixels when a multi-million-dollar deal appears.
export function riskLayout(contracts, compact) {
  // Keep marker and keyboard indices aligned. Missing coordinates belong in
  // the table only; they must not affect the scale or occupy a quadrant.
  const points = contracts.filter((p) => Number.isFinite(p.contractValueUsd) && Number.isFinite(p.overallRiskScore));
  const W = compact ? 320 : 680;
  const H = compact ? 276 : 182;
  const pad = { l: 32, r: 14, t: 10, b: 26 };
  const innerW = W - pad.l - pad.r;
  const innerH = H - pad.t - pad.b;
  const threshold = 100_000;
  const maxVal = points.reduce((max, p) => Math.max(max, p.contractValueUsd), 250_000);
  const splitX = pad.l + innerW * 0.4;
  const splitY = pad.t + innerH * 0.35;
  const radius = compact ? 11 : 5.5;
  const gap = radius * 2 + 3;

  // Pick the nearest unused marker slot within the actual quadrant. Keep
  // the exact coordinates as an anchor for displaced points. The table and
  // keyboard sequence retain every contract even if a quadrant is full.
  const slots = new Map();
  const markers = points.map(({ contractValueUsd, overallRiskScore }) => {
    const value = Math.max(0, contractValueUsd);
    const risk = Math.max(0, Math.min(100, overallRiskScore));
    const highValue = value >= threshold;
    const highRisk = risk >= 65;
    const x = highValue
      ? splitX + (innerW * 0.6 * (value - threshold)) / (maxVal - threshold)
      : pad.l + (innerW * 0.4 * value) / threshold;
    const y = pad.t + (1 - risk / 100) * innerH;
    const key = `${highValue}:${highRisk}`;
    if (!slots.has(key)) {
      const left = highValue ? splitX : pad.l;
      const right = highValue ? W - pad.r : splitX;
      const top = highRisk ? pad.t : splitY;
      const bottom = highRisk ? splitY : H - pad.b;
      const cells = [];
      for (let cy = top + gap / 2; cy <= bottom - gap / 2; cy += gap) {
        for (let cx = left + gap / 2; cx <= right - gap / 2; cx += gap) cells.push({ cx, cy });
      }
      slots.set(key, cells);
    }
    const cells = slots.get(key);
    const distance = ({ cx, cy }) => (cx - x) ** 2 + (cy - y) ** 2;
    const nearest = cells.reduce((best, cell, i) => (distance(cell) < distance(cells[best]) ? i : best), 0);
    const [cell] = cells.splice(nearest, 1);
    return { x, y, cx: cell?.cx ?? x, cy: cell?.cy ?? y };
  });
  return { W, H, pad, innerW, innerH, maxVal, splitX, splitY, radius, points, markers };
}
