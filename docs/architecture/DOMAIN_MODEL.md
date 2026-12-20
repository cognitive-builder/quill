# Quill · Unified Dual-Representation Domain Model

This specification defines the canonical data structures for Quill's 6-layer AI-native CLM architecture. Every new entity is designed as an **additive, backward-compatible extension** of Quill's existing persisted objects in `src/server/state.js`, `src/domain/playbook.js`, `src/domain/projects.js`, `src/domain/rounds.js`, and `src/server/access.js`.

> **Design rule:** Any existing Quill JSON review, playbook, project, or workspace store created prior to these extensions must continue to load and pass validation with safe defaults when new fields are absent.

---

## 1. Entity Relationship Map

```mermaid
erDiagram
  WORKSPACE ||--o{ BUSINESS_UNIT : contains
  WORKSPACE ||--o{ VENDOR_PROFILE : tracks
  WORKSPACE ||--o{ PLAYBOOK : governs
  WORKSPACE ||--o{ WORKFLOW_TEMPLATE : publishes
  WORKSPACE ||--o{ TABULAR_MATRIX : runs

  BUSINESS_UNIT ||--o{ CONTRACT_FAMILY : owns
  VENDOR_PROFILE ||--o{ CONTRACT_FAMILY : counterparty_of
  VENDOR_PROFILE ||--o{ INSTITUTIONAL_MEMORY : accumulates

  CONTRACT_FAMILY ||--o{ MATTER_REVIEW : groups
  MATTER_REVIEW ||--o{ CLAUSE : contains
  MATTER_REVIEW ||--o{ CHANGE : tracks
  MATTER_REVIEW ||--o{ COMMENT : discusses
  MATTER_REVIEW ||--o{ ROUND : versions
  MATTER_REVIEW ||--o{ APPROVAL_STEP : requires
  MATTER_REVIEW ||--o{ OBLIGATION : generates
  MATTER_REVIEW ||--o{ PROVENANCE_EVENT : audits

  PLAYBOOK ||--o{ PLAYBOOK_RULE : defines
  WORKFLOW_TEMPLATE ||--o{ WORKFLOW_SESSION : spawns
  WORKFLOW_SESSION ||--o| MATTER_REVIEW : creates_or_routes
```

---

## 2. Core Organizational & Vendor Entities (Multi-BU Layer)

### 2.1 `BusinessUnit`
Provides clean multi-BU scoping, policy overrides, and executive reporting slices.

```json
{
  "id": "bu-assessment-platforms",
  "code": "AP",
  "name": "Assessment Platforms",
  "costCenter": "CC-4100",
  "legalLead": "alex",
  "vendorManager": "priya",
  "policyOverrides": {
    "paperDeflectionThresholdUsd": 50000,
    "earlyEscalationValueUsd": 1000000,
    "earlyEscalationRiskScore": 75,
    "turnaroundTargetBusinessDays": 3
  },
  "createdAt": "2026-06-01T12:00:00.000Z"
}
```

### 2.2 `VendorProfile` (Unified Contract + TPRM Record)
Unifies legal contracting history with Vendor Management and InfoSec/Privacy risk attributes.

```json
{
  "id": "vnd-halvorsen-analytics",
  "legalName": "Halvorsen Analytics, Inc.",
  "aliases": ["Halvorsen Analytics", "Halvorsen"],
  "jurisdiction": "Delaware",
  "category": "SaaS / Data Analytics",
  "criticality": "high",
  "riskScore": 78,
  "infoSec": {
    "status": "approved_with_conditions",
    "soc2Expiry": "2027-03-31",
    "dataCategories": ["pii", "assessment_records"],
    "subProcessors": ["Northstar Cloud Services"],
    "dpaRequired": true
  },
  "primaryBusinessUnitIds": ["bu-assessment-platforms"],
  "vendorOwner": "priya",
  "annualizedSpendUsd": 2400000,
  "updatedAt": "2026-06-01T12:00:00.000Z"
}
```

### 2.3 `ContractFamily` (Evolution of `src/domain/projects.js`)
Extends Quill's existing `Project` (`id`, `name`, `instructions`, `reviewIds`, `attachments`) into a typed parent-child agreement graph so child SOWs and Amendments stay anchored to their governing MSA.

```json
{
  "id": "proj-halvorsen-2026",
  "name": "Halvorsen Analytics · Enterprise Agreement",
  "businessUnitId": "bu-assessment-platforms",
  "vendorId": "vnd-halvorsen-analytics",
  "instructions": "Existing standing project instructions...",
  "reviewIds": ["rev-msa-01", "rev-dpa-01", "rev-sow-01"],
  "attachments": [{ "id": "att-1", "name": "order-summary.txt", "chars": 1420 }],
  "hierarchy": [
    { "reviewId": "rev-msa-01", "docType": "msa", "parentReviewId": null, "precedenceRank": 1 },
    { "reviewId": "rev-dpa-01", "docType": "dpa", "parentReviewId": "rev-msa-01", "precedenceRank": 2 },
    { "reviewId": "rev-sow-01", "docType": "sow", "parentReviewId": "rev-msa-01", "precedenceRank": 3 }
  ],
  "dealVariables": {
    "contractValueUsd": 2400000,
    "termMonths": 36,
    "effectiveDate": "2026-07-01",
    "autoRenewal": true,
    "nonRenewalNoticeDays": 60,
    "governingLaw": "New York",
    "paperOrigin": "counterparty"
  }
}
```

---

## 3. Matter / Review Extensions (`src/server/state.js`)

Quill's existing `doc` (`id`, `title`, `revision`, `clauses`, `changes`, `comments`, `settings`, `versions`, `rounds`, `redlines`, `findings`) is preserved intact. The following additive top-level fields attach lifecycle, hygiene, consistency, risk, and approval state to each matter:

```json
{
  "id": "rev-msa-01",
  "title": "Halvorsen Analytics MSA",
  "revision": 4,
  "businessUnitId": "bu-assessment-platforms",
  "vendorId": "vnd-halvorsen-analytics",
  "projectId": "proj-halvorsen-2026",
  "docType": "msa",
  "paperOrigin": "counterparty",
  "dealVariables": {
    "contractValueUsd": 2400000,
    "liabilityCapMonths": 12,
    "effectiveDate": "2026-07-01"
  },
  "lifecycle": {
    "state": "approval",
    "ballInCourt": "internal",
    "slaDueAt": "2026-06-04T21:00:00.000Z",
    "enteredStateAt": "2026-06-02T14:20:00.000Z",
    "activationGate": {
      "verifiedMetadata": false,
      "hygienePassed": true,
      "obligationsExtracted": false
    },
    "history": [
      { "from": "draft", "to": "internal_review", "actor": "alex", "reason": "Intake complete", "at": "2026-06-01T15:00:00.000Z" },
      { "from": "internal_review", "to": "approval", "actor": "alex", "reason": "Fallback 1 selected on §8.2", "at": "2026-06-02T14:20:00.000Z" }
    ]
  },
  "riskSummary": {
    "overallScore": 84,
    "escalateEarly": true,
    "clauseScores": [
      { "clauseId": "p6", "ruleId": "liability", "score": 92, "rung": "fallback_1", "exposureUsd": 2400000, "triage": "revise" },
      { "clauseId": "p9", "ruleId": "governingLaw", "score": 34, "rung": "fallback_1", "exposureUsd": 0, "triage": "accept_candidate" }
    ]
  },
  "consistencyReport": {
    "revision": 4,
    "definedTerms": [
      { "term": "Client Data", "definedInClauseId": "p2", "canonical": true }
    ],
    "issues": [
      {
        "id": "con-1",
        "kind": "term_mismatch",
        "severity": "warning",
        "clauseId": "p6",
        "found": "Customer Data",
        "expected": "Client Data",
        "autoFixable": true,
        "status": "auto_fixed"
      },
      {
        "id": "con-2",
        "kind": "broken_cross_reference",
        "severity": "high",
        "clauseId": "p11",
        "found": "Section 14.3",
        "expected": "Section 14.4",
        "autoFixable": true,
        "status": "needs_confirmation"
      }
    ]
  },
  "hygieneReport": {
    "revision": 4,
    "passed": false,
    "issues": [
      { "id": "hyg-1", "kind": "unfilled_placeholder", "clauseId": "p3", "quote": "[30/45] days", "severity": "critical" },
      { "id": "hyg-2", "kind": "entity_mismatch", "clauseId": "p14", "quote": "Halvorsen LLC", "expected": "Halvorsen Analytics, Inc.", "severity": "high" }
    ]
  },
  "scopeDisclosure": {
    "clausesInspected": 54,
    "clausesTotal": 54,
    "referencedMissingSchedules": ["Exhibit B (Security Addendum)", "Order Form #1"],
    "aiEnabled": true,
    "promptVersion": "firstpass-v2"
  },
  "approvals": []
}
```

### 3.1 Review Scope & Negotiation Settings (`doc.settings`)
Extends existing `defaults` (`party`, `style`, `jurisdiction`, `scope`, `changedOnly`) with:
- `reviewScopeMode`: `"entire"` | `"tracked_changes"` | `"since_version"` (paired with `baselineRoundId`).
- `posture`: maps cleanly onto existing `style` (`"Light"` | `"Market"` | `"Firm"`, displayed as Light / Balanced / Aggressive).
- `definedTermTranslation`: `boolean` (default `true`).

---

## 4. 4-Rung Executable Playbook Schema (`src/domain/playbook.js`)

Backward-compatible with existing 3-field rules (`preferred`, `fallback`, `unacceptable`). Adding `ladder` turns each rule into an executable approval & negotiation matrix:

```json
{
  "id": "pb-enterprise-msa-v4",
  "name": "Enterprise Vendor MSA Playbook",
  "kind": "msa",
  "paperOrigin": "counterparty",
  "visibility": "shared",
  "businessUnitId": null,
  "version": 4,
  "owner": "alex",
  "approvedAt": "2026-05-15T16:00:00.000Z",
  "changelog": "Added AI training restriction and Fallback 2 SOX routing.",
  "rules": [
    {
      "id": "liability",
      "name": "Limitation of Liability",
      "priority": "High",
      "instruction": "Require mutual aggregate liability cap of at least 12 months fees with super-cap for data breach.",
      "preferred": "24 months fees paid or payable; uncapped for confidentiality and IP indemnity.",
      "fallback": "12 months fees paid or payable; 2x super-cap for data breach.",
      "unacceptable": ["3 months fees", "total exclusion of data breach liability"],
      "ladder": {
        "standard": {
          "label": "Standard",
          "guidance": "24 months fees; mutual indirect damages waiver with data-breach carveout.",
          "modelWording": "...",
          "approverRole": "reviewer"
        },
        "fallback_1": {
          "label": "Fallback 1",
          "guidance": "12 months fees with 2x data-breach super-cap.",
          "modelWording": "...",
          "approverRole": "legal_manager",
          "autoAcceptIfCounterpartyMatches": false
        },
        "fallback_2": {
          "label": "Fallback 2",
          "guidance": "12 months fees flat cap for low-criticality vendors only.",
          "modelWording": "...",
          "approverRole": "general_counsel"
        },
        "walk_away": {
          "label": "Walk-away",
          "guidance": "Cap below 6 months fees or waiver of gross negligence / willful misconduct.",
          "requiresExecutiveException": true
        }
      },
      "conditionalApprovers": [
        { "when": "dealVariables.contractValueUsd >= 1000000", "approverRole": "finance_sox", "reason": "Value >= $1M (SOX control)" },
        { "when": "vendor.infoSec.dpaRequired == true", "approverRole": "privacy_dpo", "reason": "Regulated personal/assessment data" }
      ],
      "enabled": true
    }
  ]
}
```

---

## 5. Dynamic Clause-Scoped Approvals (`src/domain/approvals.js`)

Approvals are recomputed deterministically whenever a clause rung, escalation, or deal variable changes.

```json
{
  "id": "apr-7f3a",
  "reviewId": "rev-msa-01",
  "revision": 4,
  "approverRole": "privacy_dpo",
  "assignee": "ruth",
  "scopeType": "clause",
  "clauseIds": ["p8"],
  "ruleIds": ["data_protection"],
  "logicCondition": "Auto-route triggered: Vendor processes regulated data & Fallback 1 selected on §7.4",
  "dependsOnStepIds": ["apr-2b1c"],
  "status": "pending",
  "requestedAt": "2026-06-02T14:20:00.000Z",
  "slaDueAt": "2026-06-03T14:20:00.000Z",
  "decidedAt": null,
  "decisionChannel": null,
  "decisionNote": "",
  "emailTokenDigest": "sha256-hmac-single-use-digest"
}
```

Supported `status` values: `"waiting_dependency"` | `"pending"` | `"approved"` | `"revision_requested"` | `"superseded"`.  
Supported `decisionChannel` values: `"web"` | `"word"` | `"email_link"` | `"api"`.

---

## 6. Guided Drafting, Paper Deflection & Workflows (`src/domain/workflows.js`)

Structured deterministically so standard deals generate clean DOCX packets with zero LLM text drift:

```json
{
  "id": "wf-vendor-nda-order",
  "name": "Standard Vendor Intake & NDA Generator",
  "businessUnitId": null,
  "version": 1,
  "deflectionRules": [
    {
      "id": "deflect-1",
      "condition": "paperOrigin == 'counterparty' && contractValueUsd < 50000",
      "action": "offer_our_paper",
      "message": "Contract value is under $50,000. Generate our standard Mutual NDA / Order Form instead of reviewing third-party paper."
    },
    {
      "id": "kickout-1",
      "condition": "contractValueUsd >= 250000 || includesRegulatedData == true",
      "action": "kickout_to_review_desk",
      "targetPlaybookId": "pb-enterprise-msa-v4",
      "message": "Deal exceeds self-serve guardrails. Routed to Legal Review Desk with pre-filled deal variables."
    }
  ],
  "questions": [
    { "id": "q1", "variable": "counterpartyName", "type": "text", "label": "Counterparty legal name", "required": true },
    { "id": "q2", "variable": "contractValueUsd", "type": "number", "label": "Total contract value (USD)", "required": true },
    { "id": "q3", "variable": "effectiveDate", "type": "date", "label": "Effective date", "required": true },
    { "id": "q4", "variable": "paperOrigin", "type": "single_select", "choices": ["our_paper", "counterparty"], "required": true },
    {
      "id": "q5",
      "variable": "signatories",
      "type": "repeating_item",
      "showIf": { "variable": "paperOrigin", "op": "eq", "value": "our_paper" },
      "attributes": [
        { "variable": "fullName", "type": "text", "required": true },
        { "variable": "title", "type": "text", "required": true },
        { "variable": "email", "type": "email", "required": true }
      ]
    }
  ],
  "calculations": [
    { "variable": "noticeDeadlineDate", "formula": "addBusinessDays(effectiveDate, 10)" },
    { "variable": "defaultLiabilityCapUsd", "formula": "contractValueUsd * 1" }
  ],
  "templates": [
    {
      "id": "tpl-nda",
      "fileName": "Mutual_NDA_Standard.docx",
      "outputTitleTemplate": "{{ counterpartyName }}_Mutual_NDA_{{ effectiveDate }}.docx",
      "outputMode": "docx",
      "hideFromRequester": false,
      "generateWhen": "paperOrigin == 'our_paper'",
      "generateMultipleFor": null
    }
  ]
}
```

A `WorkflowSession` persists `{ id, workflowId, businessUnitId, status, variables, missingVariables, generatedArtifacts, linkedReviewId, createdBy, updatedAt }`, enabling both **Data Manager edits + regeneration** and **cross-workflow push** (`NDA -> MSA -> SOW`) on matching variable names.

---

## 7. Multi-Document Tabular Review (`src/domain/matrix.js`)

```json
{
  "id": "mtx-q3-vendor-audit",
  "name": "Q3 High-Criticality Vendor Risk Audit",
  "businessUnitId": "bu-assessment-platforms",
  "visibility": "private",
  "sharedWith": ["priya", "ruth"],
  "reviewIds": ["rev-msa-01", "rev-msa-02", "rev-msa-03"],
  "columns": [
    { "id": "col-cap", "label": "Liability Cap", "type": "text", "prompt": "Extract aggregate liability cap and any super-cap carveouts." },
    { "id": "col-autorenew", "label": "Auto-Renewal", "type": "boolean", "prompt": "Does the agreement renew automatically unless notice is given?" },
    { "id": "col-notice", "label": "Notice Deadline", "type": "date", "prompt": "Compute exact non-renewal notice cutoff date from effective date and notice period." },
    { "id": "col-ai", "label": "AI Training Prohibition", "type": "single_tag", "options": ["Explicitly Prohibited", "Silent / Missing", "Permitted"] }
  ],
  "cells": {
    "rev-msa-01::col-ai": {
      "value": "Silent / Missing",
      "citations": [{ "clauseId": "p5", "start": 0, "end": 148, "quote": "Each party shall protect..." }],
      "explanation": "Confidentiality restricts disclosure but does not address model training on Client Data.",
      "auditState": "flagged",
      "locked": false,
      "updatedBy": "alex",
      "updatedAt": "2026-06-02T16:10:00.000Z"
    }
  }
}
```

Locked cells (`locked: true`) are strictly preserved during batch `Re-run all`.

---

## 8. Institutional Memory, Obligations & Provenance

### 8.1 `InstitutionalMemory` (`src/domain/memory.js`)
Grounded strictly in workspace matters — inspectable, editable, and resettable.

```json
{
  "id": "mem-901",
  "vendorId": "vnd-halvorsen-analytics",
  "businessUnitId": "bu-assessment-platforms",
  "kind": "concession_history",
  "clauseFamily": "liability",
  "summary": "Accepted 12-month fee cap with 2x data-breach super-cap in 2025 MSA renewal.",
  "sourceReviewId": "rev-msa-2025",
  "sourceClauseId": "p6",
  "verifiedBy": "alex",
  "active": true,
  "createdAt": "2025-11-10T18:00:00.000Z"
}
```

### 8.2 `Obligation` & `RenewalAlert` (`src/domain/obligations.js`)
Generated upon `Activate Contract` or registered via standing rules.

```json
{
  "id": "obl-301",
  "reviewId": "rev-msa-01",
  "vendorId": "vnd-halvorsen-analytics",
  "businessUnitId": "bu-assessment-platforms",
  "kind": "renewal_opt_out",
  "title": "Non-renewal notice cutoff (60 days prior to term end)",
  "dueDate": "2029-05-02",
  "alertDaysBefore": [90, 60, 30],
  "owner": "priya",
  "sourceCitation": { "clauseId": "p4", "quote": "written notice of non-renewal at least sixty (60) days" },
  "status": "active"
}
```

### 8.3 `ProvenanceEvent` (`src/domain/provenance.js`)
Tamper-evident per-matter audit ledger extending `src/server/access.js`'s metadata log without logging secrets.

```json
{
  "id": "prv-1042",
  "reviewId": "rev-msa-01",
  "revision": 4,
  "actor": "alex",
  "action": "ai_first_pass_proposal_accepted",
  "playbookId": "pb-enterprise-msa-v4",
  "playbookVersion": 4,
  "provider": "openai:gpt-5.4",
  "promptVersion": "firstpass-v2",
  "clauseId": "p6",
  "spanVerified": true,
  "prevHash": "sha256:...",
  "hash": "sha256:...",
  "at": "2026-06-02T14:18:11.000Z"
}
```

---

## 9. Storage & Migration Strategy

1. **Phase 1 (Zero-Infra Local Reference Mode):** Persist new collections cleanly inside Quill's existing workspace folder (`quill-demo-v2/` or AES-256-GCM encrypted `quill-protected-v2/`) as atomic temp-file-renamed JSON files (`vendors.json`, `business-units.json`, `workflows.json`, `matrices.json`, `memories.json`, `obligations.json`, `provenance/<reviewId>.jsonl`). Zero external DB setup required to clone, run, and test!
2. **Phase 2 (Enterprise Repository Interface):** Define a small async `StorageAdapter` contract (`src/server/storage.js`) so the local encrypted file adapter and future PostgreSQL / SQLite adapters pass the exact same integration test suite.
