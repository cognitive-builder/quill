// Viewer-aware bottleneck-board chips. This module stays free of Node crypto so
// the browser bundle can import it. Email-link preview still uses dependencyLabel.

const foldName = (value) => String(value || "").trim().toLowerCase();

// Match My Work: a protected workspace binds by username; the unprotected demo
// matches the signed-in display name. A missing viewer never claims the step.
export function assignedToViewer(step, viewer = {}) {
  if (!step) return false;
  if (viewer.username !== undefined) {
    return Boolean(viewer.username && step.assigneeUsername === viewer.username);
  }
  const name = foldName(viewer.name);
  return Boolean(name && foldName(step.assignee) === name);
}

export function boardChipLabel(item, viewer = {}) {
  if (!item) return null;
  if (item.status === "pending") {
    if (assignedToViewer(item, viewer)) return "Yours to approve";
    const who = item.assignee || item.approverLabel;
    return who ? `Waiting on ${who}` : "Pending decision";
  }
  return item.dependencyLabel || null;
}
