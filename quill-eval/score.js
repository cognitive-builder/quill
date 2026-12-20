const ACTIVE = new Set(["proposed", "tracked"]);

export function sliceMatches(text, citation) {
  if (typeof text !== "string" || !citation) return { ok: false, reason: "missing source or citation" };
  const { start, end, quote } = citation;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > text.length || start >= end)
    return { ok: false, reason: "span is outside the source text" };
  if (typeof quote !== "string" || !quote) return { ok: false, reason: "citation quote is empty" };
  if (text.slice(start, end) !== quote) return { ok: false, reason: "quote does not equal the source slice" };
  return { ok: true, reason: "" };
}

export function scoreCitation(text, citation, id = "") {
  const result = sliceMatches(text, citation);
  return {
    id,
    ok: result.ok,
    reason: result.reason,
    quote: citation?.quote || "",
    start: citation?.start,
    end: citation?.end,
  };
}

export function scoreCitations(rows = []) {
  const scored = rows.map((row) => scoreCitation(row.text, row.citation, row.id));
  return {
    checked: scored.length,
    valid: scored.filter((row) => row.ok).length,
    invalid: scored.filter((row) => !row.ok).length,
    rows: scored,
  };
}

export function scoreOccupancy(changes = [], id = "") {
  const counts = new Map();
  for (const change of changes) {
    if (!ACTIVE.has(change?.status) || !change.clauseId) continue;
    counts.set(change.clauseId, (counts.get(change.clauseId) || 0) + 1);
  }
  const rows = [...counts.entries()]
    .filter(([, count]) => count > 1)
    .map(([clauseId, count]) => ({ clauseId, count }));
  return {
    id,
    active: [...counts.values()].reduce((sum, count) => sum + count, 0),
    occupied: counts.size,
    violations: rows.length,
    rows,
  };
}

export function scoreAbstention(cases = []) {
  const rows = cases.map((row) => ({
    id: row.id,
    held: Boolean(row.held),
    detail: row.detail || "",
  }));
  return {
    expected: rows.length,
    held: rows.filter((row) => row.held).length,
    missed: rows.filter((row) => !row.held).length,
    rows,
  };
}

export function combineScores({ citations, occupancy, abstention }) {
  const runs = Array.isArray(occupancy) ? occupancy : [occupancy];
  return {
    citations,
    occupancy: {
      runs: runs.length,
      violations: runs.reduce((sum, row) => sum + row.violations, 0),
      rows: runs.flatMap((row) => row.rows.map((item) => ({ ...item, run: row.id }))),
    },
    abstention,
  };
}

export function formatReport(score) {
  return [
    "Quill eval · frozen fixtures · fake provider",
    "Not a quality score. Counsel review is required before any public quality statement.",
    "",
    "Citation validity",
    `  checked ${score.citations.checked}`,
    `  valid ${score.citations.valid}`,
    `  invalid ${score.citations.invalid}`,
    "",
    "Occupancy",
    `  checked runs ${score.occupancy.runs}`,
    `  paragraphs with more than one active revision ${score.occupancy.violations}`,
    "",
    "Abstention",
    `  expected ${score.abstention.expected}`,
    `  held ${score.abstention.held}`,
    `  missed ${score.abstention.missed}`,
    ...(score.meaning ? [
      "", "Meaning and coverage",
      `  checked ${score.meaning.checked}`,
      `  failed ${score.meaning.failed.length}`,
    ] : []),
  ].join("\n");
}

export function scoreHeld(score) {
  return (
    score.citations.checked > 0 &&
    score.citations.invalid === 0 &&
    score.occupancy.runs > 0 &&
    score.occupancy.violations === 0 &&
    score.abstention.expected > 0 &&
    score.abstention.missed === 0 &&
    (!score.meaning || (score.meaning.checked > 0 && score.meaning.failed.length === 0))
  );
}
