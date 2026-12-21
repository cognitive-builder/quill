export const PRECEDENT_LABEL = "Workspace precedent";

const words = (value) => String(value || "").toLowerCase().match(/[\p{L}\d]+/gu) || [];
const stop = new Set(
  words(
    "a an and any are as at be by for from in is it of on or that the this to with shall will may each party parties agreement",
  ),
);

function tokens(value) {
  return [...new Set(words(value).filter((word) => word.length > 2 && !stop.has(word)))];
}

function snapStart(text, start) {
  if (start <= 0) return 0;
  if (start >= text.length) return text.length;
  if (/\s/.test(text[start])) {
    while (start < text.length && /\s/.test(text[start])) start += 1;
    return start;
  }
  if (start > 0 && /\s/.test(text[start - 1])) return start;
  const space = text.lastIndexOf(" ", start);
  return space >= 0 ? space + 1 : 0;
}

function snapEnd(text, end) {
  if (end >= text.length) return text.length;
  if (end <= 0) return 0;
  if (/\s/.test(text[end - 1]) || /\s/.test(text[end])) {
    while (end > 0 && /\s/.test(text[end - 1])) end -= 1;
    return end;
  }
  const space = text.indexOf(" ", end);
  return space >= 0 ? space : text.length;
}

function spanFor(text, queryTokens) {
  const lower = text.toLowerCase();
  let best = { start: 0, end: Math.min(text.length, 220), score: 0 };
  for (const token of queryTokens) {
    const at = lower.indexOf(token);
    if (at < 0) continue;
    const start = snapStart(text, Math.max(0, at - 40));
    const end = snapEnd(text, Math.min(text.length, at + token.length + 140));
    const slice = text.slice(start, end);
    const score = queryTokens.filter((word) => slice.toLowerCase().includes(word)).length;
    if (score > best.score) best = { start, end, score };
  }
  if (!best.score) best = { start: 0, end: Math.min(text.length, 220), score: 0 };
  return {
    start: best.start,
    end: best.end,
    quote: text.slice(best.start, best.end),
  };
}

export function lookupPrecedent(query, documents, { excludeId, limit = 5 } = {}) {
  const needle = tokens(query);
  const results = [];
  if (!needle.length) return { label: PRECEDENT_LABEL, results };
  for (const doc of documents || []) {
    if (!doc?.id || doc.id === excludeId) continue;
    for (const clause of doc.clauses || []) {
      if (clause.kind !== "p" || !clause.text?.trim()) continue;
      const hay = new Set(tokens(clause.text));
      const overlap = needle.filter((word) => hay.has(word)).length;
      if (overlap < 2 && overlap !== needle.length) continue;
      const span = spanFor(clause.text, needle);
      results.push({
        label: PRECEDENT_LABEL,
        matterId: doc.id,
        matter: doc.matter || doc.title,
        title: doc.title,
        clauseId: clause.id,
        start: span.start,
        end: span.end,
        quote: span.quote,
        text: clause.text,
        verified: true,
        accepted: true,
        sourceLabel: "Verified accepted language",
        score: overlap,
      });
    }
  }
  results.sort((a, b) => b.score - a.score || a.matterId.localeCompare(b.matterId));
  return {
    label: PRECEDENT_LABEL,
    results: results.slice(0, limit).map(({ score, ...row }) => row),
  };
}

export function precedentLabelSafe(value) {
  return !/\b(?:market|industry standard|on-market|off-market)\b/i.test(String(value || ""));
}
