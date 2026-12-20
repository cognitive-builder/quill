// A hidden change must not be buried under routine ownership or SLA work.
export function priorityRank({ critical, overdue, urgent, today, soon, highRisk }) {
  if (critical) return -1;
  if (overdue) return 0;
  if (urgent || today) return 1;
  if (soon) return 2;
  return highRisk ? 3 : 4;
}

export function compareHiddenChanges(a, b) {
  return b.hiddenRedlineCount - a.hiddenRedlineCount ||
    a.title.localeCompare(b.title, "en") || a.docId.localeCompare(b.docId, "en");
}

// Keep every issue, but lead each severity tier with distinct matters. A
// repeated issue for the same matter must not consume the compact brief.
export function rankBrief(issues) {
  const tiers = new Map();
  for (const issue of issues) {
    const rank = priorityRank({
      critical: issue.priority === "critical",
      overdue: issue.affected.some((item) => item.overdue),
      urgent: issue.priority === "high",
    });
    if (!tiers.has(rank)) tiers.set(rank, []);
    tiers.get(rank).push(issue);
  }
  const seen = new Set();
  return [...tiers].sort(([a], [b]) => a - b).flatMap(([, tier]) => {
    if (tier.every((issue) => issue.kind === "hidden_redline"))
      tier.sort((a, b) => compareHiddenChanges(a.affected[0], b.affected[0]));
    const first = [], rest = [];
    for (const issue of tier) {
      const fresh = issue.docIds.some((id) => !seen.has(id));
      issue.docIds.forEach((id) => seen.add(id));
      (fresh ? first : rest).push(issue);
    }
    return first.concat(rest);
  });
}
