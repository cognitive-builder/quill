// Unified TASKS | PLAYBOOK | PRECEDENT inspector models.
// Deterministic: grouping, ladder landing, and workspace precedent work with AI off.
// Precedent stays labeled workspace-only and never invents market-standard statistics.

import { approverLabel, computePlaybookScorecard, LADDER_RUNGS, starterMsa } from "./playbook.js";
import { reviewFindings } from "./posture.js";
import { lookupPrecedent, PRECEDENT_LABEL, precedentLabelSafe } from "./precedent.js";

export const INSPECTOR_MODES = ["TASKS", "PLAYBOOK", "PRECEDENT"];
export const OPEN_EDIT_STATUSES = ["proposed", "tracked"];

const FAILED_OUTCOMES = new Set(["Flagged", "Missing", "Needs review", "No supported match", "Stale"]);

export function isOpenEdit(change) {
  return Boolean(change && OPEN_EDIT_STATUSES.includes(change.status));
}

export function groupRuleEdits(changes = []) {
  const groups = [];
  const index = new Map();
  for (const change of Array.isArray(changes) ? changes : []) {
    if (!change) continue;
    const key = change.ruleId || `change:${change.id}`;
    if (!index.has(key)) {
      const group = {
        key,
        ruleId: change.ruleId || null,
        title: change.title || change.rule || "Proposed change",
        changes: [],
      };
      index.set(key, group);
      groups.push(group);
    }
    index.get(key).changes.push(change);
  }
  return groups.map((group) => ({
    ...group,
    count: group.changes.length,
    multi: group.changes.length > 1,
    label: group.changes.length > 1 ? `Proposed change(s) [${group.changes.length}]` : group.title,
  }));
}

function findingsOf(doc) {
  return reviewFindings(doc).filter((row) => row && row.outcome !== "Stale");
}

function openEdits(doc) {
  return (Array.isArray(doc?.changes) ? doc.changes : []).filter(isOpenEdit);
}

function pickFinding(doc, { clauseId, changeId, ruleId } = {}) {
  const findings = findingsOf(doc);
  const change = (doc?.changes || []).find((item) => item.id === changeId) || null;
  return (
    findings.find((row) => ruleId && row.ruleId === ruleId) ||
    findings.find((row) => change?.ruleId && row.ruleId === change.ruleId) ||
    findings.find((row) => clauseId && row.clauseId === clauseId) ||
    findings.find((row) => FAILED_OUTCOMES.has(row.outcome)) ||
    findings[0] ||
    null
  );
}

export function buildPlaybookInspector(doc, playbook = null, selection = {}) {
  const pb = playbook?.rules ? playbook : doc?.settings?.playbook?.rules ? doc.settings.playbook : starterMsa();
  const findings = findingsOf(doc);
  const scorecard = computePlaybookScorecard({ ...doc, findings, rules: findings }, pb);
  const finding = pickFinding(doc, selection);
  const change =
    (doc?.changes || []).find((item) => item.id === selection.changeId) ||
    openEdits(doc).find((item) => finding?.ruleId && item.ruleId === finding.ruleId) ||
    openEdits(doc).find((item) => selection.clauseId && item.clauseId === selection.clauseId) ||
    null;
  const rule =
    (pb.rules || []).find((item) => item.id === (selection.ruleId || finding?.ruleId || change?.ruleId)) ||
    (pb.rules || []).find((item) => item.enabled !== false) ||
    null;
  const scored = scorecard.rules.find((row) => row.ruleId === rule?.id) || null;
  const edits = rule ? openEdits(doc).filter((item) => item.ruleId === rule.id) : [];
  const failed = scored?.pill === "failed" || FAILED_OUTCOMES.has(finding?.outcome);
  const landingRung = scored?.rung || (finding?.outcome === "Passed" ? "standard" : "fallback_2");
  const ladder = rule?.ladder || null;
  const rung = ladder?.[landingRung] || null;
  return {
    playbookId: pb.id || null,
    playbookName: pb.name || "Playbook",
    playbookVersion: pb.version || 1,
    scorecard,
    rule,
    finding,
    change,
    scored,
    edits,
    editCount: edits.length,
    editLabel: edits.length > 1 ? `Proposed change(s) [${edits.length}]` : edits.length === 1 ? "Proposed change(s) [1]" : "No proposed changes",
    failed,
    failureReason: failed
      ? finding?.reason || change?.reason || "This rule needs a change against the active playbook ladder."
      : finding?.reason || "",
    landingRung,
    landingLabel: rung?.label || landingRung,
    approver: rung ? approverLabel(rung.approverRole, rung.approverName) : "",
    ladder,
    rungs: LADDER_RUNGS.map((key) => ({
      key,
      ...(ladder?.[key] || { label: key, guidance: "", modelWording: "", approverRole: "reviewer" }),
      active: key === landingRung,
      approver: approverLabel(ladder?.[key]?.approverRole, ladder?.[key]?.approverName),
    })),
    historyNote: "Off-standard percentages come only from workspace history.",
  };
}

export function acceptedPrecedent(query, documents, options = {}) {
  const found = lookupPrecedent(query, documents, options);
  const results = (found.results || [])
    .filter((row) => precedentLabelSafe(row.label) && precedentLabelSafe(row.matter) && precedentLabelSafe(row.title))
    .map((row) => ({
      ...row,
      label: PRECEDENT_LABEL,
      verified: true,
      accepted: true,
      sourceLabel: "Verified accepted language",
    }));
  return {
    label: PRECEDENT_LABEL,
    results,
    verified: true,
    note: "Verified accepted language from prior workspace deals. Results stay labeled workspace precedent.",
  };
}

export function inspectorCounts(doc) {
  const edits = openEdits(doc);
  const findings = findingsOf(doc);
  const failed = findings.filter((row) => FAILED_OUTCOMES.has(row.outcome)).length;
  return {
    tasks: edits.length + (doc?.comments || []).filter((item) => !item.resolved).length,
    playbook: failed,
    precedent: findings.filter((row) => row.clauseId).length,
  };
}
