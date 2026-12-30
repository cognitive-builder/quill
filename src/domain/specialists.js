// Specialist domain agents and exception briefs (Wave 3 / 5.5).
// Presets store Instructions plus Knowledge / Memories / Connectors pointers
// already in the workspace. In-playbook reviews run the deterministic first
// pass. Playbook breaches become an exception brief. Approve and send stays a
// draft. Works with QUILL_AI_KEY unset. Citations come from recorded clauses
// or stored counterparty memory.

import { randomUUID } from "node:crypto";
import { previewReview, starterById, starterDpa, starterMsa, starterNda } from "./playbook.js";
import { getCounterpartyProfile } from "./memory.js";
import { matchVendorForDoc } from "./vendors.js";

export const SPECIALIST_IDS = Object.freeze([
  "sales_contract",
  "mutual_nda",
  "procurement",
  "privacy_dpa",
  "vendor_screening",
]);

export const SPECIALIST_CONNECTORS = Object.freeze([
  { id: "playbooks", label: "Workspace playbooks", dispatch: false },
  { id: "memory", label: "Counterparty memory", dispatch: false },
  { id: "vendors", label: "Vendor directory", dispatch: false },
  { id: "repository", label: "Workspace repository", dispatch: false },
]);

const PASSED = new Set(["Passed", "Fallback acceptable"]);
const BREACH = new Set(["Flagged", "Missing", "Needs review"]);

const DEFAULTS = Object.freeze({
  sales_contract: {
    id: "sales_contract",
    name: "Sales Contract Agent",
    summary: "Reviews customer paper against the sales MSA playbook.",
    instructions:
      "Check payment, renewal, liability, indemnity, and governing law against the sales playbook. Escalate walk-away and flagged clauses.",
    knowledge: { playbookId: "starter:msa", handbook: "Playbooks" },
    memories: { source: "workspace-memory", scope: "counterparty" },
    connectors: ["playbooks", "memory", "repository"],
  },
  mutual_nda: {
    id: "mutual_nda",
    name: "Mutual NDA Agent",
    summary: "Reviews confidentiality paper against the mutual NDA playbook.",
    instructions:
      "Confirm mutual confidentiality, a usable definition of confidential information, and a stated term. Escalate one-way or missing duties.",
    knowledge: { playbookId: "starter:nda", handbook: "Playbooks" },
    memories: { source: "workspace-memory", scope: "counterparty" },
    connectors: ["playbooks", "memory", "repository"],
  },
  procurement: {
    id: "procurement",
    name: "Procurement Agent",
    summary: "Reviews vendor commercial paper against the procurement MSA playbook.",
    instructions:
      "Check fees, renewal notice, liability cap, and vendor operating terms against the procurement playbook. Escalate flagged commercial clauses.",
    knowledge: { playbookId: "starter:msa", handbook: "Playbooks" },
    memories: { source: "workspace-memory", scope: "counterparty" },
    connectors: ["playbooks", "memory", "vendors", "repository"],
  },
  privacy_dpa: {
    id: "privacy_dpa",
    name: "Privacy / DPA Agent",
    summary: "Reviews data-processing paper against the DPA playbook.",
    instructions:
      "Check documented instructions, subprocessors, security measures, and deletion or return. Escalate missing or flagged privacy duties.",
    knowledge: { playbookId: "starter:dpa", handbook: "Playbooks" },
    memories: { source: "workspace-memory", scope: "counterparty" },
    connectors: ["playbooks", "memory", "vendors", "repository"],
  },
  vendor_screening: {
    id: "vendor_screening",
    name: "Vendor Screening Agent",
    summary: "Screens the recorded vendor directory and DPA requirement for the matter.",
    instructions:
      "Use the recorded vendor profile. Escalate a missing directory vendor, incomplete security review, expired SOC 2 or ISO date, or a required DPA that the contract does not record.",
    knowledge: { playbookId: "starter:dpa", handbook: "Vendors" },
    memories: { source: "workspace-memory", scope: "counterparty" },
    connectors: ["vendors", "playbooks", "memory", "repository"],
  },
});

function fail(message, status = 400) {
  throw Object.assign(new Error(message), { status });
}

function clip(value, max) {
  return String(value || "").trim().slice(0, max);
}

function todayIso(now = new Date()) {
  return now.toISOString().slice(0, 10);
}

function counterpartyOf(doc) {
  return clip(doc?.settings?.counterparty || doc?.matter || doc?.title || "", 160);
}

function playbookFor(preset, savedPlaybooks = []) {
  const id = preset.knowledge?.playbookId;
  const released = savedPlaybooks.find((item) => item.id === id && item.playbook);
  if (released?.playbook) return released.playbook;
  return starterById(id) || (preset.id === "mutual_nda" ? starterNda() : preset.id === "privacy_dpa" || preset.id === "vendor_screening" ? starterDpa() : starterMsa());
}

function verifyCitation(doc, citation) {
  if (!citation?.clauseId || !doc) return null;
  const clause = (doc.clauses || []).find((item) => item.id === citation.clauseId);
  if (!clause || typeof clause.text !== "string") return null;
  const start = Number(citation.start);
  const end = Number(citation.end);
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end <= start || end > clause.text.length) {
    return null;
  }
  const quote = clause.text.slice(start, end);
  if (citation.quote && citation.quote !== quote) return null;
  return {
    docId: doc.id,
    title: doc.title || doc.matter || doc.id,
    clauseId: clause.id,
    start,
    end,
    quote,
  };
}

function citationFromFinding(doc, finding) {
  const evidence = finding?.evidence;
  if (!finding?.clauseId || !evidence) return null;
  return verifyCitation(doc, {
    clauseId: finding.clauseId,
    start: evidence.start,
    end: evidence.end,
    quote: evidence.quote,
  });
}

function memoryCitation(profile) {
  if (!profile) {
    return {
      recorded: false,
      name: "",
      quote: "No prior institutional memory recorded for this counterparty.",
      positions: [],
    };
  }
  const positions = (profile.knownPositions || []).slice(0, 4).map((item) => ({
    topic: item.topic || "",
    stance: item.stance || "",
    matterIds: item.matterIds || [],
  }));
  const quote = positions.length
    ? positions.map((item) => `${item.topic}: ${item.stance}`).filter((line) => line.trim() !== ":").join(" · ")
    : `${profile.name}: ${profile.decisionCount || 0} recorded decision(s).`;
  return {
    recorded: true,
    name: profile.name,
    quote,
    positions,
    typicalCycleDays: profile.typicalCycleDays ?? null,
  };
}

function clauseDiff(finding) {
  const before = String(finding.before || finding.evidence?.quote || "");
  const after = String(finding.after || finding.preferred || before);
  return {
    before,
    after,
    changed: before !== after,
  };
}

export function defaultSpecialist(id) {
  const preset = DEFAULTS[id];
  if (!preset) fail("Choose a specialist agent.");
  return structuredClone(preset);
}

export function defaultSpecialistCatalog() {
  return SPECIALIST_IDS.map((id) => defaultSpecialist(id));
}

export function readSpecialistCatalog(saved) {
  const byId = new Map((Array.isArray(saved) ? saved : []).map((item) => [item.id, item]));
  return SPECIALIST_IDS.map((id) => validateSpecialist({ ...defaultSpecialist(id), ...(byId.get(id) || {}), id }));
}

export function validateSpecialist(raw) {
  const id = clip(raw?.id, 40);
  if (!SPECIALIST_IDS.includes(id)) fail("Choose a specialist agent.");
  const base = defaultSpecialist(id);
  const connectors = Array.isArray(raw.connectors)
    ? raw.connectors.filter((item) => SPECIALIST_CONNECTORS.some((connector) => connector.id === item))
    : base.connectors;
  const playbookId = clip(raw.knowledge?.playbookId || base.knowledge.playbookId, 80) || base.knowledge.playbookId;
  return {
    id,
    name: clip(raw.name, 80) || base.name,
    summary: clip(raw.summary, 200) || base.summary,
    instructions: clip(raw.instructions, 2000) || base.instructions,
    knowledge: {
      playbookId,
      handbook: clip(raw.knowledge?.handbook || base.knowledge.handbook, 80) || base.knowledge.handbook,
    },
    memories: {
      source: "workspace-memory",
      scope: clip(raw.memories?.scope || "counterparty", 40) || "counterparty",
    },
    connectors: connectors.length ? [...new Set(connectors)] : [...base.connectors],
  };
}

function vendorBreaches(doc, vendor, now) {
  const breaches = [];
  if (!vendor) {
    breaches.push({
      ruleId: "vendor:directory",
      title: "Directory vendor",
      outcome: "Needs review",
      reason: "Confirm a directory vendor before this matter can clear screening.",
      citation: null,
      clauseDiff: { before: "", after: "", changed: false },
    });
    return breaches;
  }
  if (vendor.infoSec?.status !== "approved") {
    breaches.push({
      ruleId: "vendor:infosec",
      title: "Security review",
      outcome: "Flagged",
      reason: `Recorded security review is ${vendor.infoSec?.status || "not started"}.`,
      citation: null,
      clauseDiff: { before: "", after: "", changed: false },
    });
  }
  const today = todayIso(now);
  for (const [key, label] of [["soc2Expiry", "SOC 2 expiry"], ["isoExpiry", "ISO expiry"]]) {
    const expiry = vendor.infoSec?.[key];
    if (expiry && expiry < today) {
      breaches.push({
        ruleId: `vendor:${key}`,
        title: label,
        outcome: "Flagged",
        reason: `Recorded ${label} is ${expiry}.`,
        citation: null,
        clauseDiff: { before: expiry, after: "", changed: false },
      });
    }
  }
  if (vendor.infoSec?.dpaRequired) {
    const dpaText = (doc.clauses || []).map((clause) => clause.text).join("\n");
    const hasDpa = /\b(?:data processing|dpa|personal data)\b/i.test(dpaText);
    if (!hasDpa) {
      breaches.push({
        ruleId: "vendor:dpa",
        title: "DPA required",
        outcome: "Missing",
        reason: "The vendor record requires a DPA, and this contract does not record data-processing terms.",
        citation: null,
        clauseDiff: { before: "", after: "", changed: false },
      });
    }
  }
  return breaches;
}

function findingsFor(doc, preset, playbook) {
  const settings = {
    ...(doc.settings || {}),
    playbook,
    playbookId: playbook.id,
    instructions: [doc.settings?.instructions, preset.instructions].filter(Boolean).join("\n"),
  };
  return previewReview(doc, settings);
}

export function runSpecialistReview({
  preset,
  doc,
  vendors = [],
  memoryStore = null,
  savedPlaybooks = [],
  now = new Date(),
} = {}) {
  if (!doc?.id) fail("Open a matter before running a specialist agent.");
  const agent = validateSpecialist(preset);
  const playbook = playbookFor(agent, savedPlaybooks);
  const findings = findingsFor(doc, agent, playbook);
  const playbookBreaches = findings
    .filter((finding) => BREACH.has(finding.outcome))
    .map((finding) => ({
      ruleId: finding.ruleId,
      title: finding.title,
      outcome: finding.outcome,
      reason: finding.reason,
      citation: citationFromFinding(doc, finding),
      clauseDiff: clauseDiff(finding),
    }));
  const vendor = matchVendorForDoc(doc, vendors);
  const extra = agent.id === "vendor_screening" ? vendorBreaches(doc, vendor, now) : [];
  const breaches = [...playbookBreaches, ...extra];
  const profile = getCounterpartyProfile(memoryStore, counterpartyOf(doc));
  const memory = memoryCitation(profile);
  const citations = breaches.map((item) => item.citation).filter(Boolean);
  const inPlaybook = breaches.length === 0;
  const passed = findings.filter((finding) => PASSED.has(finding.outcome)).length;
  return {
    id: `run-${randomUUID().slice(0, 8)}`,
    presetId: agent.id,
    presetName: agent.name,
    docId: doc.id,
    title: doc.title || doc.matter || doc.id,
    mode: "deterministic",
    firstPass: {
      rulesChecked: findings.length,
      passed,
      breaches: playbookBreaches.length,
    },
    inPlaybook,
    status: inPlaybook ? "cleared" : "exception",
    summary: inPlaybook
      ? `${agent.name} cleared ${doc.title || doc.id} against the recorded playbook.`
      : `${agent.name} found ${breaches.length} playbook exception${breaches.length === 1 ? "" : "s"} on ${doc.title || doc.id}.`,
    findings: findings.map((finding) => ({
      ruleId: finding.ruleId,
      title: finding.title,
      outcome: finding.outcome,
      reason: finding.reason,
    })),
    brief: inPlaybook
      ? null
      : {
          id: `brief-${randomUUID().slice(0, 8)}`,
          status: "open",
          headline: `${agent.name} needs a decision`,
          summary: `${breaches.length} recorded exception${breaches.length === 1 ? "" : "s"} sit outside the ${playbook.name} playbook.`,
          breaches,
          memory,
          citations,
          draft: null,
          dispatch: false,
        },
    vendor: vendor
      ? { id: vendor.id, legalName: vendor.legalName, criticality: vendor.criticality, infoSec: vendor.infoSec?.status }
      : null,
    instructions: agent.instructions,
    knowledge: agent.knowledge,
    memories: agent.memories,
    connectors: agent.connectors,
    ranAt: now.toISOString(),
  };
}

export function draftApproveAndSend(run, { senderName = "Legal Team" } = {}) {
  if (!run?.brief) fail("This review cleared the playbook. There is no exception brief to draft.");
  const lines = run.brief.breaches.map((item, index) => {
    const quote = item.citation?.quote || item.clauseDiff?.before || item.reason;
    return `${index + 1}. ${item.title}: ${item.reason}${quote ? ` Source: “${quote}”` : ""}`;
  });
  const memoryLine = run.brief.memory?.recorded
    ? `Recorded counterparty memory for ${run.brief.memory.name}: ${run.brief.memory.quote}`
    : run.brief.memory?.quote;
  const draft = {
    subject: `Review notes on ${run.title}`,
    body: [
      `Hello,`,
      ``,
      `Please review the following points on ${run.title}.`,
      ``,
      ...lines,
      ``,
      memoryLine,
      ``,
      `Prepared by ${senderName}.`,
      `This is a draft. Quill does not send email.`,
    ].join("\n"),
    sent: false,
    dispatch: false,
  };
  return {
    ...run,
    brief: {
      ...run.brief,
      status: "drafted",
      draft,
      dispatch: false,
    },
  };
}

export function takeOverBrief(run, { actor = "Reviewer", now = new Date() } = {}) {
  if (!run?.brief) fail("This review cleared the playbook. There is no exception brief to take over.");
  return {
    ...run,
    brief: {
      ...run.brief,
      status: "taken_over",
      takenOverBy: clip(actor, 80) || "Reviewer",
      takenOverAt: now.toISOString(),
    },
  };
}

export function rememberRun(list, run, limit = 40) {
  return [run, ...(Array.isArray(list) ? list.filter((item) => item.id !== run.id) : [])].slice(0, limit);
}
