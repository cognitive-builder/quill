const open = (change) => change && ["proposed", "tracked"].includes(change.status);

export function replaceSpan(text, start, end, replacement) {
  if (typeof text !== "string") throw new Error("Paragraph text is required.");
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end < start || end > text.length)
    throw new Error("Select wording in this paragraph.");
  return text.slice(0, start) + String(replacement ?? "") + text.slice(end);
}

export function workingText(clause, change) {
  if (open(change) && change.status === "proposed") return change.after;
  return clause?.text || "";
}

export function selectionAfter({ text, start, end, quote, replacement }) {
  if (typeof text !== "string") return null;
  if (quote && text.slice(start, end) !== quote) return null;
  try {
    const after = replaceSpan(text, start, end, replacement);
    return after === text ? null : after;
  } catch {
    return null;
  }
}

export function canEditParagraph({ role, clause, change }) {
  if (role === "viewer") return false;
  if (!clause || clause.nativeOnly) return false;
  if (change?.nativeOnly || change?.conflict || change?.escalated) return false;
  if (change?.status === "tracked") return false;
  return true;
}

export function canDecideChange(change) {
  return Boolean(change && !change.nativeOnly && !change.escalated && !change.conflict);
}

export function draftFromEdit({ clause, change, start, end, quote, replacement, draft }) {
  const base = workingText(clause, change);
  if (Number.isInteger(start) && Number.isInteger(end)) {
    const source = change?.status === "proposed" ? change.after : clause?.text || "";
    return selectionAfter({ text: source, start, end, quote, replacement }) ?? base;
  }
  return typeof draft === "string" ? draft.replace(/[\r\n]/g, " ") : base;
}
