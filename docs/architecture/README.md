# Quill · 6-Layer AI-Native CLM Reference Architecture

This document describes the architecture of **Quill** on `main`: a local contract review desk and Microsoft Word add-in that also serves as a **modular, AI-native Contract Lifecycle Management (CLM) reference platform** for in-house legal, vendor management, procurement, and commercial teams across multiple business units.

**Author:** Sashi Kumar Nagulakonda. **Benchmark:** Gavel. Clone https://github.com/cognitive-builder/quill and start with [QUICKSTART.md](../QUICKSTART.md). `QUILL_AI_KEY` stays optional.

All examples, entities, vendors, and fixtures in this repository are **100% synthetic** so the architecture, code, and documentation can be shared publicly as an open reference for the engineering and LegalTech community.

---

## 1. Architectural Thesis

Legacy CLM platforms are workflow databases with generative AI bolted on top. Standalone legal AI copilots are single-document Word assistants with no contract lifecycle, vendor risk context, or institutional memory.

An **AI-native CLM** treats every contract as a **dual-representation artifact** from intake through post-signature renewal:

1. **The Legal Prose Representation** — The authoritative `.docx` / `.pdf` text, clause IDs, tracked changes, audience-labeled comment threads, defined terms, and section cross-references.
2. **The Governed Deal Graph** — Structured, queryable records for the owning business unit, vendor/TPRM profile, contract family (`MSA -> DPA -> SOW -> Amendment`), deal variables, playbook rung decisions, clause-scoped approvals, obligations, renewal windows, and workspace memory.

Across all six layers, Quill enforces one governing boundary:

> **Deterministic engineering first; schema-constrained, citation-verified AI second.**

Parsing, diffing, defined-term extraction, cross-reference linting, template assembly, paper deflection, state transitions, approval routing, and DOCX hygiene verification run deterministically in pure domain code — even with AI completely disabled. When AI is enabled, every model output must conform to a strict JSON schema, anchor to verified character spans, and remain a human-reviewable proposal until explicitly accepted.

---

## 2. System Topology (6 Layered Modules)

```mermaid
flowchart TB
  subgraph Channels["Client & Integration Surfaces"]
    Web["Web Desk (src/client)"]
    Word["Word Add-in (src/word)"]
    Intake["Self-Service Intake, Front Door & Portals"]
    API["REST API, Webhooks, MCP Server & Embeds"]
  end

  subgraph Core["Quill Server & Pure Domain Core (src/server + src/domain)"]
    L6["Layer 6 · Post-Signature Ops, ROI Analytics & Open MCP"]
    L5["Layer 5 · Portfolio Intelligence, Tabular Review & Memory"]
    L4["Layer 4 · Multi-BU Lifecycle FSM, Vendor/TPRM & Dynamic Approvals"]
    L3["Layer 3 · Guided Intake, Paper Deflection & Deterministic Assembly"]
    L2["Layer 2 · Executable Playbooks & Negotiation Workbench"]
    L1["Layer 1 · Deterministic Document, Hygiene & Consistency Core"]
  end

  subgraph Store["Workspace Store (file-backed JSON or PostgreSQL; AES-256-GCM in protected mode)"]
    Docs["Matters, Clauses, Rounds & Revisions"]
    Graph["BUs, Vendors, Families, Approvals & Memory"]
    Audit["Provenance, Activity & AI Usage Logs"]
  end

  Web --> L1
  Web --> L2
  Web --> L3
  Web --> L4
  Web --> L5
  Web --> L6
  Word --> L1
  Word --> L2
  Intake --> L3
  API --> L4
  API --> L5
  API --> L6

  L6 --> L5
  L5 --> L4
  L4 --> L3
  L3 --> L2
  L2 --> L1

  L1 --> Store
  L4 --> Store
  L5 --> Store
  L6 --> Store
```

---

## 3. Layer-by-Layer Architecture & Codebase Mapping

Every layer uses Quill's single-package layout (`src/domain/`, `src/server/`, `src/client/`, `src/word/`) and keeps existing reviews, playbooks, rounds, and Word sync loadable. The modules below are on this `main` build.

### Layer 1 · Deterministic Document, Hygiene & Consistency Core
- **Purpose:** Guarantee clean ingestion, structural integrity, and zero-leak handoff before and after AI touches a contract.
- **On this build:**
  - `src/domain/docx.js` — DOCX XML parser/writer for main body, revisions, comments.
  - `src/domain/handoff.js` — Strict post-build DOCX inspector blocking unexpected parts, metadata, or leaked internal comments, plus the Send the redline pre-flight proof and cover-email draft.
  - `src/domain/rounds.js` — Sent-round snapshots, ordinal paragraph alignment, untracked counterparty change detection, and 3-mode review scope.
  - `src/domain/projects.js` — `definedTerms(doc)` baseline term extractor.
  - **Defined-Term & Cross-Reference Consistency Engine (`src/domain/consistency.js`):** Extracts `§1` definitions, flags undefined capitalized terms, detects terminology drift, and flags broken section references.
  - **Pre-Signature Hygiene Validator (`src/domain/hygiene.js`):** Unfilled template brackets, legal-entity name mismatches, and missing referenced exhibits or schedules.
  - **Multi-Format PDF & Text Intake (`src/domain/pdf.js`, `src/domain/ocr.js`):** Native text-PDF extraction and local OCR for scanned PDFs and PNG/JPEG, with Review and Confirm before the matter opens.
  - **Hidden/Untracked Redline Alert** when a returned copy changes text outside Word Track Changes.

### Layer 2 · Executable Playbooks & Negotiation Workbench
- **Purpose:** Turn legal policy into structured negotiation ladders and high-precision redlines across both the browser desk and Microsoft Word.
- **On this build:**
  - `src/domain/playbook.js`, `src/domain/review.js`, `src/domain/firstpass.js`, `src/domain/redlines.js`, `src/domain/prompts.js`, `src/domain/model.js`, `src/word/`.
  - **4-Rung Executable Playbook Ladders:** Standard / Fallback 1 / Fallback 2 / Walk-away, with approved wording, named approvers, and escalation triggers. Older preferred/fallback/unacceptable playbooks still load.
  - **`Accept?` triage and playbook scorecard:** Fallback 1 wording is marked Accept? and is not auto-redlined.
  - **Deal-value risk scoring:** Clause risk 0–100 and dollar exposure from stated figures only.
  - **First-pass trace and scope disclosure:** Paper intake, Clause matcher, Deviation scorer, Redline drafter, Consistency checker, Approval router.
  - **Review Desk in-document editing:** Edit paragraph text, Track Changes, Accept, and Reject on the web desk.
  - **Word add-in:** 30-second setup, citation chat, Approve and add comment, CURRENT vs PROPOSED batch review, and the TASKS / PLAYBOOK / PRECEDENT inspector.

### Layer 3 · Guided Intake, Paper Deflection & Deterministic Assembly
- **Purpose:** Keep low-value or standard agreements on governed first-party paper. Gavel Workflows is the benchmark for this intake and assembly path.
- **On this build:**
  - **Conditional Intake & Decision Engine (`src/domain/workflows.js`):** Typed intake questions, Show-if branching, and deterministic calculations. The visual workflow builder and generic intake renderer sit on Intake and Workflows.
  - **Paper Deflection & Kickout Router:** Low-value third-party paper can route onto the standard order form; high-value or regulated-data agreements route to Review Desk.
  - **Deterministic DOCX Template Assembly (`src/domain/assembly.js`):** Conditional phrases, repeating tables, and template check before publish.
  - **Blueprints:** Catalog autofill from dropped files. Proposed fields stay inert until Review and Confirm.
  - **Legal Front Door:** Inbound packet inbox, deterministic create-review and skip-invoice rules, Tasks Created vs Tasks Skipped, and a review Kanban.

### Layer 4 · Multi-BU Lifecycle FSM, Vendor/TPRM Risk & Dynamic Approvals
- **Purpose:** Coordinate Legal, Vendor Management, InfoSec/Privacy, Finance, and multiple Business Units under a single auditable lifecycle.
- **On this build:**
  - **Unified Multi-BU & Vendor/TPRM Registry (`src/domain/vendors.js`):** Business units and vendor profiles linked to every matter, plus the unified vendor and contract record on Review Desk and Lifecycle.
  - **Contract Finite State Machine (`src/domain/lifecycle.js`):** Draft through Active, plus Cancelled, Terminated, and Expired. Currently with shows Internal, External, or Agents. Activate Contract keeps the existing gate.
  - **Clause-Scoped Dynamic Approval Router (`src/domain/approvals.js`):** Recalculates the chain from the selected playbook rung and recorded deal or vendor facts, with LOGIC CONDITION badges.
  - **Approver Bottleneck Board & Signed Email-Link Approvals:** Recorded wait times, Nudge that logs a reminder, and signed links that Quill does not send.
  - **Four-role matter collaboration:** Reviewer, Approver, Signatory, and Recipient labels, plus expiring guest links that show the approved summary only.
  - **Signature envelopes:** Prepare envelope and Issue signature envelope are separate confirmed actions. The local demo records the envelope and sends a signature request only when credentials are configured.

### Layer 5 · Portfolio Intelligence, Tabular Review & Institutional Memory
- **Purpose:** Move from reviewing one contract at a time to governing an entire enterprise portfolio.
- **On this build:**
  - **Tabular Review Matrix (`src/domain/matrix.js`):** Typed columns, cited cells, Lock / Flag / Approve, and privileged CSV or XLSX export.
  - **Contract Family Hierarchies (`src/domain/families.js`):** MSA → DPA → SOW → Amendment trees and parent-clause override checks.
  - **Portfolio Risk Map & Horizon brief (`src/domain/portfolio.js`):** Recorded value and risk, escalate-early zone, `Cmd+K` search, and cited portfolio Q&A.
  - **Institutional Memory & Weekly Playbook Gap Report (`src/domain/memory.js`):** Counterparty profiles and gap counts from completed reviews. Playbook changes stay owner-approved.
  - **Specialist agents:** Sales Contract Agent, Mutual NDA Agent, Procurement Agent, Privacy / DPA Agent, and Vendor Screening Agent. Approve and send prepares a draft.

### Layer 6 · Post-Signature Ops, Workspace Analytics & Open MCP Platform
- **Purpose:** Operationalize executed commitments, report recorded workspace figures, and expose Quill to local integrations.
- **On this build:**
  - **Post-Signature Obligations (`src/domain/obligations.js`):** Renewal cutoffs, SLA credits, insurance-certificate renewals, quarterly business reviews, surviving confidentiality and indemnity, and owner-authored standing alert rules. Missing dates stay unresolved.
  - **Cash-Flow Rollups (`src/domain/cashflow.js`):** Monthly commitment and renewal spend from recorded fee amounts, billing frequency, escalators, and dates. Missing figures stay unresolved.
  - **Reports (`src/domain/analytics.js`):** Turnaround, SLA, playbook alignment, deflection, and a Business Unit × Clause Family heatmap from workspace records. Natural-language reports chart and export CSV from those same records, or abstain.
  - **Governed provenance ledger (`src/domain/provenance.js`):** Per-matter `Provenance · N governed actions` log with JSON or PDF export.
  - **REST API, webhooks, MCP, and embeds (`src/server/api.js`, `src/server/mcp.js`):** Versioned HTTP, signed lifecycle webhooks, MCP tools, and `/embed.html` widgets. See [API.md](../API.md) and [EMBEDS.md](../EMBEDS.md).
  - **Mail and drive (`src/domain/surfaces.js`):** Opens a connected Outlook, Gmail, SharePoint, or Google Drive PDF or DOCX into intake. Draft replies and Slack or Teams cards stay unsent until confirmed.
  - **CRM and ticketing sync:** Pulls recorded deal value, account tier, and close date. Write-back waits for confirmation. While the CRM is disconnected, risk math uses recorded Quill fields.

---

## 4. Contract Lifecycle State Machine Overview

```mermaid
stateDiagram-v2
  [*] --> draft : Intake / Upload / Assemble
  draft --> internal_review : Start review
  internal_review --> approval : Escalation / non-standard rung
  internal_review --> counterparty_review : Standard & clean
  approval --> internal_review : Revision requested / cancel approval
  approval --> counterparty_review : All scoped approvals granted
  counterparty_review --> internal_review : Counterparty return (Round N+1)
  counterparty_review --> ready_for_signature : Terms agreed + hygiene passed
  ready_for_signature --> out_for_signature : Dispatch signing packet
  out_for_signature --> ready_for_signature : Revoke signature
  out_for_signature --> signed : All parties signed
  signed --> active : Activate Contract (metadata + obligation gate)

  draft --> cancelled : Abandon
  internal_review --> cancelled : Withdraw
  counterparty_review --> cancelled : Deal lost
  active --> terminated : Early termination
  active --> expired : Term ended without renewal
```

---

## 5. Multi-Business-Unit Enterprise Principles

Designed specifically for multi-BU enterprises with shared Legal and Vendor Management functions:

1. **BU-Scoped Visibility with Shared Legal Oversight:** Every matter, vendor relationship, workflow session, and matrix row carries a `businessUnitId`. Business users see only their BU's matters; central Legal, Privacy/InfoSec, and Vendor Management operate cross-BU queues with BU filter slices.
2. **Policy Inheritance (`Global Base -> BU Override -> Deal Exception`):** Global legal standards (e.g., data protection, IP ownership, walk-away liability terms) live in organization-wide playbooks; business units can layer commercial parameters (payment terms, SLA tiers, paper-deflection thresholds) without weakening global walk-away guards.
3. **Explicit Side-Effect Boundaries:** Generating redlines, cover emails, and signing packets is always separated from external transmission (`Send`, `Issue eSignature`, `Push CRM`), requiring explicit confirmation or narrow, auditable workspace policy toggles.
4. **Zero-Hallucination Market Claims:** Analytics such as `off standard in XX% of papers` or `31 of 33 accepted` are computed strictly from verified workspace history — never fabricated from LLM priors.

---

## 6. Architecture Decision Records & Related Docs

- **[Unified Domain Model (`DOMAIN_MODEL.md`)](./DOMAIN_MODEL.md)** — Canonical JSON schemas extending Quill's existing records with zero breaking changes.
- **[PR-by-PR Implementation Plan (`IMPLEMENTATION_PLAN.md`)](./IMPLEMENTATION_PLAN.md)** — Historical vertical-slice delivery record for the six architecture layers.
- **[ADR-001: Deterministic-First & Cited AI Boundary](./adr/ADR-001-deterministic-first-cited-ai.md)**
- **[ADR-002: Dual Representation, Consistency QA & Word Round-Trip](./adr/ADR-002-dual-representation-and-doc-hygiene.md)**
- **[ADR-003: Multi-BU Isolation, Vendor/TPRM & Clause-Scoped Approvals](./adr/ADR-003-multi-bu-vendor-fsm-and-approvals.md)**
- **[ADR-004: Deterministic Guided Drafting & Paper Deflection](./adr/ADR-004-deterministic-guided-drafting.md)**
- **[ADR-005: Durable Workflow Runtime & Governed Agent Architecture](./adr/ADR-005-durable-workflow-runtime-and-agent-architecture.md)**
- **[Workflow runtime runbook (`../WORKFLOW_RUNTIME.md`)](../WORKFLOW_RUNTIME.md)** — local default plus live DBOS and Temporal setup
