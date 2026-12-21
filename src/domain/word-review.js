import { answerQuestion } from "./brief.js";
import { checkHygiene } from "./hygiene.js";
import { draftComment, leaksInternal, scrubInternal } from "./redlines.js";

const FALLBACK_RATIONALE = "Please review the proposed wording of this clause.";

export function placeholderWarnings(doc) {
  return checkHygiene(doc).issues.filter((issue) => issue.kind === "unfilled_placeholder");
}

export function numberedCitations(evidence = []) {
  return evidence.map((item, index) => ({ ...item, n: index + 1 }));
}

export function batchReviewRows(doc) {
  return (doc.changes || [])
    .filter(
      (change) =>
        change.status === "proposed" && !change.nativeOnly && !change.escalated && !change.conflict,
    )
    .map((change) => ({
      id: change.id,
      clauseId: change.clauseId,
      title: change.title || "Proposed change",
      priority: change.priority || "Medium",
      current: change.before || "",
      proposed: change.after || "",
      reason: change.reason || "",
    }));
}

export function counterpartyRationale(doc, change) {
  const clauseId = change?.clauseId;
  if (clauseId) {
    try {
      const drafted = scrubInternal(draftComment(doc, { clauseId, style: "counterparty" }).text, doc);
      if (drafted && !leaksInternal(drafted, doc)) return drafted.slice(0, 5000);
    } catch {
      /* Fall through to the suggestion reason when a draft cannot be built. */
    }
  }
  const reason = scrubInternal(String(change?.reason || "").trim(), doc);
  if (reason && !leaksInternal(reason, doc)) return reason.slice(0, 5000);
  return FALLBACK_RATIONALE;
}

export function localChatAnswer(doc, question) {
  const result = answerQuestion(doc, question);
  return {
    ...result,
    citations: numberedCitations(result.evidence || []),
    warnings: placeholderWarnings(doc),
    source: "local",
    generated: false,
  };
}
