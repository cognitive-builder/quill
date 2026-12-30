// Synthetic Meridian Global matters. Only the caller selects a demo workspace.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { applyApprovalDecision, evaluateApprovals } from "../domain/approvals.js";
import { renderTemplateText, textToClauses } from "../domain/assembly.js";
import { defaultLifecycle, transitionLifecycle } from "../domain/lifecycle.js";
import { extractObligations, updateObligationStatus } from "../domain/obligations.js";
import { createFamily } from "../domain/families.js";
import { createMatrix } from "../domain/matrix.js";
import { starterMsa } from "../domain/playbook.js";
import { resolveEffectivePolicy, seedBusinessUnits, seedVendors, validateVendorProfile } from "../domain/vendors.js";
import { createWorkflowSession, seedWorkflows } from "../domain/workflows.js";
import { seedFrontDoorPackets } from "../domain/front-door.js";
import { seedDemoSurfaces } from "../domain/surfaces.js";
import { briefCalendarDay } from "../domain/portfolio.js";
import { demoMatterTags } from "../domain/repository.js";
import { createMemoryStore, syncMemoryFromWorkspace } from "../domain/memory.js";
import { emptyCrmState, seedCrmRecords } from "../domain/crm.js";
import { create, update } from "./state.js";

const client = "Meridian Global, Inc.";
const day = 86_400_000;

// Age is days in the current stage. Cycle measures from the start of legal
// review to entry into that stage; start is the target effective date offset.
const matters = [
  {
    id: "exam-hosting", vendor: "northstar-cloud", bu: "AP", owner: "Maya Chen",
    title: "Exam Hosting MSA", value: 2_160_000, state: "active", age: 331, cycle: 9,
    saas: true, notice: 30, cap: 6,
    scope: "Provider shall host the assessment platform in two US regions and reserve capacity for 80,000 simultaneous candidates. Recovery must take less than four hours.",
  },
  {
    id: "exam-hosting-dpa", vendor: "northstar-cloud", bu: "AP", owner: "Maya Chen",
    title: "Exam Hosting DPA", value: 48_000, state: "active", age: 320, cycle: 4,
    months: 12, cap: 6, familyRole: "dpa",
    scope: "Provider shall process candidate personal data only to host and score examinations for Client.",
  },
  {
    id: "exam-hosting-sow", vendor: "northstar-cloud", bu: "AP", owner: "Maya Chen",
    title: "Exam Hosting SOW #1", value: 480_000, state: "internal_review", age: 3, cycle: 4,
    months: 6, cap: 3, familyRole: "sow", governingLaw: "California", close: 9,
    scope: "Provider shall onboard 18 additional assessment programs and deliver a cutover plan before the autumn exam window.",
  },
  {
    id: "exam-hosting-amd", vendor: "northstar-cloud", bu: "AP", owner: "Maya Chen",
    title: "Amendment #1 to Exam Hosting SOW", value: 480_000, state: "internal_review", age: 1, cycle: 2,
    months: 6, cap: 12, familyRole: "amendment", close: 7,
    scope: "The parties amend Exam Hosting SOW #1 to extend onboarding support through the autumn exam window.",
  },
  {
    id: "recruiting", vendor: "clearbridge-talent", bu: "OPS", owner: "Samira Patel",
    title: "Recruiting Portal Subscription", value: 318_000, state: "active", age: 319, cycle: 7,
    saas: true, notice: 30, survival: 2,
    scope: "Provider shall supply 240 recruiter seats, migrate applicant histories and maintain an export of consent records for each hiring region.",
  },
  {
    id: "archive", vendor: "cobalt", bu: "RAI", owner: "Jordan Ellis",
    title: "Research Archive License", value: 138_000, state: "active", age: 310, cycle: 4,
    saas: true, notice: 30,
    scope: "Provider shall maintain a searchable archive of published research for 600 named users. Client may retain citations and excerpts in internal research reports after expiry.",
  },
  {
    id: "item-bank", vendor: "vanguard-learning", bu: "AP", owner: "Alex Morgan",
    title: "Mathematics Content License", value: 86_000, state: "active", age: 185, cycle: 3,
    notice: 30, license: true,
    scope: "Provider licenses 3,200 mathematics items for use in practice exams in North America. Client may translate the items and adapt graphics for accessibility.",
  },
  {
    id: "kit-delivery", vendor: "rowan", bu: "OPS", owner: "Luis Ortega",
    title: "Test Kit Fulfillment Agreement", value: 670_000, state: "active", age: 161, cycle: 6,
    months: 6, notice: 15, cap: 9,
    scope: "Provider shall pack, seal and deliver 90,000 numbered kits to the designated testing centers. Provider shall document custody at each transfer and replace damaged kits at its expense.",
  },
  {
    id: "speech-corpus", vendor: "aster", bu: "RAI", owner: "Nina Park",
    title: "Speech Corpus License", value: 182_000, state: "active", age: 105, cycle: 2,
    months: 6, notice: 21, license: true,
    scope: "Provider licenses 4,000 hours of synthetic speech for internal benchmark testing. Client may publish aggregate accuracy results but shall not redistribute source recordings.",
  },
  {
    id: "captions", vendor: "pineglass", bu: "AP", owner: "Maya Chen",
    title: "Captioning Order Form", value: 28_500, state: "active", age: 76, cycle: 1.5,
    ourPaper: true, months: 3,
    scope: "English captions and descriptive transcripts for 190 training videos, with two rounds of corrections and 99% word accuracy",
  },
  {
    id: "storage", vendor: "linden", bu: "OPS", owner: "Luis Ortega",
    title: "Records Storage Agreement", value: 92_400, state: "active", age: 50, cycle: 3,
    months: 6, notice: 30,
    scope: "Provider shall store 8,500 cartons of corporate records in climate-controlled facilities. Retrieval requests received before noon must be fulfilled the next business day.",
  },
  {
    id: "annotation", vendor: "beacon", bu: "RAI", owner: "Jordan Ellis",
    title: "Annotation Services SOW", value: 284_000, state: "active", age: 23, cycle: 5,
    months: 4, retainRights: true,
    scope: "Provider shall label 120,000 synthetic responses using Client’s rubric. Two independent raters must agree on at least 95% of the quality sample before each batch is accepted.",
  },
  {
    id: "illustrations", vendor: "vanguard-learning", bu: "AP", owner: "Alex Morgan",
    title: "Science Illustration Order Form", value: 39_800, state: "active", age: 5, cycle: 1,
    ourPaper: true, months: 2,
    scope: "Production of 80 original vector diagrams for the science item bank, including editable source files and alt text",
  },
  {
    id: "controls", vendor: "kestrel-security", bu: "RAI", owner: "Nina Park",
    title: "Controls Assurance SOW", value: 536_000, state: "signed", age: 2, cycle: 4,
    start: 5, close: 3, cap: 6,
    scope: "Provider shall evaluate the lab’s access governance and retention controls and deliver a quarterly assurance report. Findings must identify the control owner and remediation date.",
  },
  {
    id: "print-run", vendor: "quarry", bu: "OPS", owner: "Samira Patel",
    title: "Handbook Print Order Form", value: 47_800, state: "out_for_signature", age: 1, cycle: 2,
    ourPaper: true, start: 8, close: 6, months: 3,
    scope: "Printing and regional delivery of 12,000 onboarding handbooks on recycled stock, subject to Client approval of the first proof",
  },
  {
    id: "insights", vendor: "halvorsen-analytics", bu: "AP", owner: "Alex Morgan",
    title: "Candidate Analytics MSA", value: 2_400_000, state: "approval", age: 7, cycle: 5,
    saas: true, start: 14, close: 11, cap: 3, pay: 15, notice: 90, oneSided: true,
    scope: "Provider shall reconcile assessment records across 42 districts and deliver encrypted cohort reports each night. Client may export all historical reports in an open format.",
    note: ["liability", "Three months of fees would not cover even one district-wide retest. Can we secure a full year of coverage before launch?"],
  },
  {
    id: "compute", vendor: "northstar-cloud", bu: "RAI", owner: "Jordan Ellis",
    title: "Research Compute Subscription", value: 1_440_000, state: "approval", age: 1, cycle: 3,
    saas: true, start: 18, close: 16, pay: 20, notice: 60,
    scope: "Provider shall reserve a dedicated compute pool for the evaluation of speech models. Consumption above the reserved capacity requires Client’s written authorization.",
    note: ["fees", "Finance needs a full monthly cycle to reconcile usage against the reserved capacity."],
  },
  {
    id: "benefits", vendor: "clearbridge-talent", bu: "OPS", owner: "Samira Patel",
    title: "Benefits Enrollment Agreement", value: 96_000, state: "approval", age: 2, cycle: 2,
    saas: true, start: 10, close: 8, survival: 2,
    scope: "Provider shall operate the annual enrollment service for eligible employees. Dependent details may be shared only with the plan administrator selected by Client.",
    note: ["confidentiality", "Please align survival with the three-year retention period for enrollment records."],
  },
  {
    id: "continuity", vendor: "kestrel-security", bu: "OPS", owner: "Luis Ortega",
    title: "Business Continuity Agreement", value: 144_000, state: "approval", age: 0.5, cycle: 3,
    start: 21, close: 18, cure: 45, notice: 45,
    scope: "Provider shall facilitate two annual continuity exercises for the distribution network. After each exercise Provider must issue a written recovery plan to operations leadership.",
  },
  {
    id: "accessibility", vendor: "pineglass", bu: "AP", owner: "Maya Chen",
    title: "Exam Accessibility SOW", value: 64_000, state: "internal_review", age: 4, cycle: 6,
    start: 24, close: 20, months: 6, retainRights: true, oneSided: true,
    reply: { name: "Payment and IP rights", clauseId: "fees", from: "30 days", to: "15 days" },
    scope: "Provider shall create signed-language editions of 25 practice exams. Client will test each video for synchronization and accuracy before publication.",
    note: ["rights", "We need to edit and distribute the signed editions across all district portals without paying a new fee."],
  },
  {
    id: "voice", vendor: "aster", bu: "RAI", owner: "Nina Park",
    title: "Voice Recognition API License", value: 315_000, state: "internal_review", age: 1.5, cycle: 4,
    saas: true, start: 28, close: 25, cap: 6, notice: 60, survival: 1,
    reply: { name: "Availability credits", clauseId: "availability", from: "99.9%", to: "99.5%" },
    scope: "Provider shall process synthetic audio through its speech recognition API for up to eight million minutes per year. Provider shall not use Client data to train any AI model.",
    note: ["term", "The benchmark resets each quarter. A sixty-day opt-out leaves too little time to compare accuracy."],
  },
  {
    id: "overflow", vendor: "rowan", bu: "OPS", owner: "Luis Ortega",
    title: "Overflow Warehousing Agreement", value: 98_500, state: "counterparty_review", age: 6, cycle: 2,
    start: 12, close: 10, months: 3, notice: 60, cure: 45,
    scope: "Provider shall reserve 400 pallet positions during peak exam season. Access is restricted to authorized personnel and inventory counts are due every Friday.",
  },
  {
    id: "workbooks", vendor: "quarry", bu: "AP", owner: "Alex Morgan",
    title: "Practice Workbook Order Form", value: 17_600, state: "draft", age: 0.25,
    ourPaper: true, start: 30, close: 27, months: 2,
    scope: "Binding and delivery of 8,000 large-print practice workbooks with individually packaged answer sheets",
  },
  {
    id: "pilot", vendor: "beacon", bu: "RAI", owner: "Nina Park",
    title: "Rubric Pilot Order Form", value: 32_400, state: "draft", age: 0.8,
    ourPaper: true, start: 35, close: 32, months: 3,
    scope: "Calibration of 40 scoring rubrics using synthetic answers and delivery of a written inter-rater reliability analysis",
  },
];

function vendorDirectory(units, at) {
  const additional = [
    ["cobalt", "Cobalt Index", "Research databases", 46, "New York"],
    ["rowan", "Rowan Freight", "Distribution & logistics", 58, "Texas"],
    ["aster", "Aster Grove", "Speech technology", 61, "California"],
    ["pineglass", "Pineglass Studio", "Accessible media", 34, "California"],
    ["linden", "Linden Records", "Document storage", 48, "Delaware"],
    ["beacon", "Beacon Hall", "Research services", 43, "New York"],
    ["quarry", "Quarry Press", "Printing & fulfillment", 22, "Delaware"],
  ].map(([key, name, category, riskScore, jurisdiction]) => {
    const deals = matters.filter((m) => m.vendor === key);
    const bus = units.filter((bu) => deals.some((m) => m.bu === bu.code));
    return validateVendorProfile({
      id: `vnd-${key}`, legalName: `${name}, LLC`, aliases: [name], category, jurisdiction, riskScore,
      primaryBusinessUnitIds: bus.map((bu) => bu.id), vendorOwner: bus[0].vendorManager,
      annualizedSpendUsd: deals.filter((m) => m.state === "active").reduce((sum, m) => sum + m.value, 0),
      criticality: riskScore < 40 ? "low" : "medium", infoSec: { status: "approved" },
    });
  });
  return [...seedVendors(), ...additional].map((vendor, index) => ({
    ...vendor,
    updatedAt: at(-14 - index * 3),
    infoSec: {
      ...vendor.infoSec,
      soc2Expiry: vendor.infoSec.soc2Expiry ? at(38 + index * 41).slice(0, 10) : null,
    },
  }));
}

function intake(deal, doc, businessUnit, vendor, workflows, at) {
  const workflow = workflows.find((w) => w.id === (deal.saas ? "wf-enterprise-saas" : "wf-vendor-order"));
  const session = createWorkflowSession(workflow, {
    ...doc.dealVariables,
    counterpartyName: vendor.legalName,
    businessUnitId: businessUnit.id,
    ...(!deal.saas && {
      paymentDays: deal.pay || 30,
      lineItems: [{ description: deal.scope, amount: deal.value }],
    }),
  }, { id: `wfs-${doc.id}`, createdBy: businessUnit.vendorManager, businessUnit });
  session.createdAt = at(-deal.age - (deal.cycle || 0) - 0.5);
  session.updatedAt = doc.createdAt;
  session.linkedReviewId = doc.id;
  // Assemble the actual order text synchronously; no DOCX binary or runtime job.
  if (deal.ourPaper && session.status === "ready") {
    const [template] = workflow.templates;
    const renderedText = renderTemplateText(template.body, session.variables);
    session.generatedArtifacts.push({
      templateId: template.id, name: template.name, renderedText, doc: textToClauses(renderedText),
    });
    session.deflection.route = "self_service";
  }
  return session;
}

function contract(deal, vendor, variables, session) {
  const { effectiveDate, termMonths, governingLaw, includesRegulatedData } = variables;
  const familyIntro = {
    dpa: `This Data Processing Addendum (the “DPA”) is effective as of ${effectiveDate} (the “Effective Date”) between ${client} (“Client”) and ${vendor.legalName} (“Provider”) and supplements the Exam Hosting MSA.`,
    sow: `This Statement of Work (the “SOW”) is effective as of ${effectiveDate} (the “Effective Date”) between ${client} (“Client”) and ${vendor.legalName} (“Provider”) and is issued under the Exam Hosting MSA.`,
    amendment: `This Amendment (the “Amendment”) is effective as of ${effectiveDate} (the “Effective Date”) between ${client} (“Client”) and ${vendor.legalName} (“Provider”) and amends Exam Hosting SOW #1.`,
  };
  const clauses = [
    { id: "title", kind: "title", text: deal.title },
    {
      id: "intro", kind: "p",
      text: familyIntro[deal.familyRole] ||
        `This agreement (the “Agreement”) is effective as of ${effectiveDate} (the “Effective Date”) between ${client} (“Client”) and ${vendor.legalName} (“Provider”).`,
    },
  ];
  let number = 0;
  function section(id, heading, text) {
    clauses.push({ id: `h-${id}`, kind: "heading", text: `${++number}. ${heading}` }, { id, kind: "p", text });
  }
  const order = session.generatedArtifacts[0]?.doc;
  if (order) {
    // Retain the generated order's scope, pricing and cap under the named parties.
    clauses.push(...order.clauses.slice(2));
    number = clauses.filter((c) => c.kind === "heading").length;
  } else {
    const fee = deal.value.toLocaleString("en-US");
    const paymentDays = deal.pay === 15 ? "fifteen (15)" : deal.pay || 30;
    const capMonths = deal.cap === 3 ? "three (3)" : deal.cap || 12;
    section("scope", "Scope of services", deal.scope);
    section("fees", "Fees and payment",
      `Fees for the initial term total USD ${fee}. Provider shall invoice Client on the Effective Date. ` +
      `Client shall pay undisputed amounts within ${paymentDays} days of invoice receipt.`);
    section("liability", "Limitation of liability",
      `Each party’s aggregate liability shall not exceed the fees paid or payable in the preceding ${capMonths} months. ` +
      "This limit does not apply to fraud or willful misconduct.");
  }
  const extension = deal.notice
    ? `This Agreement automatically renews for successive terms of equal length unless either party provides ${deal.notice === 90 ? "ninety (90)" : deal.notice} days’ written notice of non-renewal.`
    : "This Agreement shall not automatically renew. An extension requires both parties’ written consent.";
  section("term", "Term and renewal", `The initial term is ${termMonths} months from the Effective Date. ${extension}`);
  const survival = deal.survival === 1 ? "one (1) year" : `${deal.survival || 3} years`;
  section("confidentiality", "Confidentiality",
    "Each party shall use the other’s confidential information only to perform this Agreement. " +
    `Confidentiality obligations survive termination for ${survival}. Trade secrets remain protected for as long as they qualify as such.`);
  if (deal.saas) {
    section("availability", "Service levels", "Monthly uptime must reach 99.9%. Client earns a service credit of 10% of the monthly fee for any month below that threshold.");
    section("audit", "Assurance", "Provider shall deliver a current SOC 2 Type II report eleven months after the Effective Date and annually thereafter.");
    section("insurance", "Insurance", "Provider shall maintain a current certificate of insurance and deliver a renewed certificate annually.");
    section("qbr", "Business reviews", "The parties shall hold a quarterly business review to confirm service performance and open commitments.");
  }
  if (includesRegulatedData) {
    section("privacy", "Data processing",
      "Provider shall process personal data only on Client’s documented instructions. " +
      "Provider shall notify Client of any security incident within 24 hours of discovery. " +
      "At expiry, Provider shall return or destroy all personal data and certify destruction in writing.");
  }
  section("rights", "Ownership and permitted use", deal.license || deal.saas
    ? "Provider retains its technology and grants Client a nonexclusive license for the agreed use during the term. Client retains all rights in its data and reports."
    : `Ownership in the deliverables shall ${deal.retainRights ? "remain with Provider" : "transfer to Client upon full payment"}. Each party retains its pre-existing materials.`);
  section("indemnity", "Indemnification", deal.oneSided
    ? "Client shall defend and indemnify Provider against third-party claims resulting from Client’s breach of this Agreement. Indemnity obligations survive termination for 3 years."
    : "Each party shall defend and indemnify the other party against third-party claims resulting from its own breach of this Agreement. Indemnity obligations survive termination for 3 years.");
  section("cure", "Remedies", `A party in material breach must cure the breach within ${deal.cure || 30} days after written notice. The other party may terminate this Agreement if the breach remains uncured.`);
  section("law", "Governing law", `This Agreement is governed by the laws of the State of ${governingLaw}. Any amendment must be in writing and signed by both parties.`);
  if (deal.familyRole === "amendment") {
    section("precedence", "Order of precedence",
      "In the event of a conflict, this Amendment shall control over the MSA and the Statement of Work.");
  }
  if (deal.familyRole === "dpa") {
    section("dpa-notice", "Security incident notice",
      "Provider shall notify Client within 48 hours of any personal data security incident or GDPR breach.");
  }
  section("signatures", "Signatures", `${client}    |    ${vendor.legalName}`);
  const comments = deal.note ? [{
    id: "intake-note", clauseId: deal.note[0], text: deal.note[1], author: session.createdBy, createdAt: session.createdAt,
  }] : [];
  return { title: `${vendor.aliases[0]} · ${deal.title}`, clauses, comments };
}

function buildMatter(deal, businessUnit, vendor, workflows, at) {
  const { state, owner, age, cycle = 0, reply } = deal;
  const entered = -age;
  const review = entered - cycle;
  const metadata = {
    id: `demo-${deal.id}`, businessUnitId: businessUnit.id, vendorId: vendor.id,
    createdAt: at(state === "draft" ? entered : review - 0.25),
    dealVariables: {
      contractValueUsd: deal.value,
      termMonths: deal.months || 12,
      effectiveDate: briefCalendarDay(at(deal.start ?? entered)),
      // Synthetic billing events. The invoice target in an order form is
      // not proof that a customer actually received the invoice.
      ...(state === "active" && {
        invoiceDate: briefCalendarDay(at(entered)),
        invoiceReceivedDate: briefCalendarDay(at(entered + 1)),
      }),
      governingLaw: deal.governingLaw || (vendor.jurisdiction === "Virginia" ? "New York" : vendor.jurisdiction),
      ...(deal.close != null && { estimatedCloseDate: briefCalendarDay(at(deal.close)) }),
      includesRegulatedData: vendor.infoSec.dpaRequired,
      paperOrigin: deal.ourPaper ? "our_paper" : "counterparty",
      businessRequester: businessUnit.vendorManager,
    },
  };
  const session = intake(deal, metadata, businessUnit, vendor, workflows, at);
  const source = contract(deal, vendor, metadata.dealVariables, session);
  const policy = resolveEffectivePolicy(undefined, businessUnit);
  let doc = Object.assign(create(metadata.id, source, owner), metadata);
  doc.tags = demoMatterTags(deal, vendor);
  doc.versions[0].createdAt = doc.createdAt;
  doc.settings = { ...doc.settings, clientName: client, providerName: vendor.legalName, jurisdiction: doc.dealVariables.governingLaw };
  doc.lifecycle = defaultLifecycle(doc.createdAt, policy.turnaroundTargetBusinessDays);
  doc.approvals = [];
  const move = (to, when, extra = {}) => {
    doc.lifecycle = transitionLifecycle(doc, {
      to, now: at(when), actor: owner, policy, approvals: doc.approvals, ...extra,
    });
  };
  const act = (action, when) => {
    doc = update(doc, { ...action, expectedRevision: doc.revision }, owner);
    doc.versions.at(-1).createdAt = at(when);
  };
  if (state !== "draft") {
    move("internal_review", review);
    const playbook = starterMsa();
    const run = {
      type: "run",
      settings: { ...doc.settings, playbook, playbookId: playbook.id, playbookVersion: playbook.version },
    };
    act(run, review + 0.1);
    const signing = ["ready_for_signature", "out_for_signature", "signed", "signature", "active"].includes(state);
    const sent = state === "counterparty_review" || reply;
    const ids = doc.changes.map((change) => change.id);
    if (ids.length && (signing || sent)) {
      act({ type: "decide", ids, status: "tracked" }, review + cycle * 0.2);
      if (signing) {
        act({ type: "decide", ids, status: "accepted" }, review + cycle * 0.35);
        act(run, review + cycle * 0.4);
      }
    }
    if (sent) {
      const sentAt = reply ? review + cycle * 0.4 : entered;
      act({ type: "round", mode: "redline", name: `Round 1 · ${reply?.name || "Meridian redlines"}` }, sentAt);
      const round = doc.rounds[0];
      round.createdAt = at(sentAt);
      move("counterparty_review", sentAt);
      if (reply) {
        // Compare the returned wording against the sent copy, leaving the
        // counterparty's untracked edit for the reviewer to resolve.
        const clauses = round.sent.map(({ id, kind, text }) => ({
          id, kind, text: id === reply.clauseId ? text.replace(reply.from, reply.to) : text,
        }));
        act({
          type: "return", roundId: round.id, name: `${vendor.aliases[0]} revisions.docx`, demo: true, doc: { clauses },
        }, entered);
        doc.rounds[0].returns[0].createdAt = at(entered);
        move("internal_review", entered);
      }
    }
    if (signing || state === "approval") {
      const requested = signing ? review + cycle * 0.5 : entered;
      doc.approvals = evaluateApprovals(doc, { playbook, businessUnit, vendor, now: at(requested) });
      move("approval", requested);
      if (signing) {
        for (const step of doc.approvals) {
          doc.approvals = applyApprovalDecision(doc.approvals, {
            stepId: step.id, actor: step.assignee, decision: "approved", now: at(review + cycle * 0.7),
          });
        }
        const readyAt = state === "active" ? review + cycle * 0.8 : entered - 0.2;
        move("ready_for_signature", readyAt);
        if (state !== "ready_for_signature") {
          const outAt = state === "active" ? review + cycle * 0.85 : state === "out_for_signature" ? entered : entered - 0.1;
          move("out_for_signature", outAt);
        }
        if (["signed", "signature", "active"].includes(state)) {
          move("signed", state === "active" ? review + cycle * 0.9 : entered);
        }
        if (state === "active") move("active", entered, { confirmActivate: true });
      }
    }
  }
  // The editor stamps wall-clock times. Align each event to its actual revision.
  for (const change of doc.changes) {
    change.createdAt = doc.versions[change.revision - 1].createdAt;
    for (const event of change.timeline) event.at = doc.versions[event.revision - 1].createdAt;
    if (change.updatedAt) change.updatedAt = change.timeline.at(-1).at;
  }
  doc.updatedAt = [doc.versions.at(-1).createdAt, doc.lifecycle.enteredStateAt].sort().at(-1);
  return { doc, session };
}

function commitments(doc, at) {
  if (doc.lifecycle.state !== "active") return [];
  return extractObligations(doc, { now: new Date(doc.lifecycle.enteredStateAt) }).map((item) => {
    if (item.category === "payment" && item.dueDate && item.dueDate < briefCalendarDay(at(0))) {
      const [paid] = updateObligationStatus([item], item.id, { status: "completed", actor: item.owner });
      return { ...paid, updatedAt: `${item.dueDate}T12:00:00.000Z` };
    }
    return item;
  });
}

// Workspace.write atomically replaces its destination. Publish a fully written
// file with an exclusive link instead, so even a concurrent writer cannot lose data.
function writeNew(store, name, data) {
  if (store.storage) return store.write(name, data);
  const temp = `.seed-${randomUUID()}.tmp`;
  const file = path.join(store.folder, temp);
  store.write(temp, data);
  try {
    fs.linkSync(file, path.join(store.folder, name));
  } finally {
    fs.unlinkSync(file);
  }
}

export function seedDemoWorkspace(store, now = new Date()) {
  if (store.protectedMode || store.files().length) return false;
  const at = (days) => new Date(now.getTime() + days * day).toISOString();
  const units = seedBusinessUnits().map((bu) => ({ ...bu, createdAt: at(-720) }));
  const vendors = vendorDirectory(units, at);
  const workflows = seedWorkflows();
  const records = matters.map((deal) => buildMatter(
    deal, units.find((bu) => bu.code === deal.bu), vendors.find((v) => v.id === `vnd-${deal.vendor}`), workflows, at,
  ));
  // First-pass agents remain a first-class queue assignee on the portfolio map.
  const agentMatter = records.find(({ doc }) => doc.id === "demo-exam-hosting-amd");
  if (agentMatter?.doc?.lifecycle) agentMatter.doc.lifecycle.ballInCourt = "agents";
  const sessions = records.map(({ session }) => session).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const obligations = records.flatMap(({ doc }) => commitments(doc, at));
  if (store.files().length) return false;
  for (const { doc } of records) writeNew(store, store.docFile(doc.id), doc);
  const hostingBu = units.find((bu) => bu.code === "AP");
  const families = [
    createFamily({
      id: "fam-exam-hosting",
      name: "Northstar Cloud · Exam Hosting",
      counterparty: "Northstar Cloud Services, LLC",
      vendorId: "vnd-northstar-cloud",
      buId: hostingBu?.id || null,
      members: [
        { docId: "demo-exam-hosting", docType: "msa" },
        { docId: "demo-exam-hosting-dpa", docType: "dpa", parentDocId: "demo-exam-hosting" },
        { docId: "demo-exam-hosting-sow", docType: "sow", parentDocId: "demo-exam-hosting-dpa" },
        { docId: "demo-exam-hosting-amd", docType: "amendment", parentDocId: "demo-exam-hosting-sow" },
      ],
    }),
  ];
  const collections = {
    "business-units": units, vendors, workflows, "workflow-sessions": sessions, obligations, families,
    "front-door-packets": seedFrontDoorPackets(now),
    surfaces: seedDemoSurfaces(now),
    matrices: [demoMatrix(records.map(({ doc }) => doc), at(0))],
    memory: syncMemoryFromWorkspace(createMemoryStore(), records.map(({ doc }) => doc), { now }),
    "crm-sync": {
      ...emptyCrmState(),
      records: seedCrmRecords(records.map(({ doc }) => doc), vendors),
    },
    "demo-seed": { version: 1, completedAt: at(0), documentCount: records.length },
  };
  for (const [name, data] of Object.entries(collections)) writeNew(store, store.collectionFile(name), data);
  return true;
}

export const DEMO_MATRIX_ID = "mtx-q4-enterprise";
export const DEMO_MATRIX_NAME = "Q4 Enterprise Review Matrix";

function demoMatrix(docs, createdAt) {
  const matrix = createMatrix({
    id: DEMO_MATRIX_ID,
    name: DEMO_MATRIX_NAME,
    docs,
    createdBy: "Alex Morgan",
    visibility: "workspace",
  });
  return { ...matrix, createdAt, updatedAt: createdAt };
}

// Sample is created after the portfolio seed. Append that row without rewriting
// cells the presenter already audited.
export function includeSampleInDemoMatrix(store) {
  if (store.protectedMode || !store.has("sample")) return false;
  const matrices = store.readCollection("matrices", []);
  const index = matrices.findIndex((matrix) => matrix.id === DEMO_MATRIX_ID);
  if (index < 0) return false;
  if (matrices[index].rows.some((row) => row.docId === "sample")) return false;
  const sample = store.load("sample");
  const extra = createMatrix({
    id: matrices[index].id,
    name: matrices[index].name,
    columns: matrices[index].columns,
    docs: [sample],
    existing: matrices[index],
    createdBy: matrices[index].createdBy,
    visibility: matrices[index].visibility,
  });
  matrices[index] = {
    ...matrices[index],
    rows: [...matrices[index].rows, extra.rows[0]],
  };
  store.writeCollection("matrices", matrices);
  return true;
}
