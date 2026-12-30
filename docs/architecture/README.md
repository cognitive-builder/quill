# Quill · 6-Layer AI-Native CLM Reference Architecture

This document defines the target reference architecture for evolving **Quill** from a local contract review and redlining desk into a **modular, AI-native Contract Lifecycle Management (CLM) reference platform** serving in-house legal, vendor management, procurement, and commercial teams across multiple business units.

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
    Intake["Self-Service Intake & Portals"]
    API["REST API, Webhooks & MCP Server"]
  end

  subgraph Core["Quill Server & Pure Domain Core (src/server + src/domain)"]
    L6["Layer 6 · Post-Signature Ops, ROI Analytics & Open MCP"]
    L5["Layer 5 · Portfolio Intelligence, Tabular Review & Memory"]
    L4["Layer 4 · Multi-BU Lifecycle FSM, Vendor/TPRM & Dynamic Approvals"]
    L3["Layer 3 · Guided Intake, Paper Deflection & Deterministic Assembly"]
    L2["Layer 2 · Executable Playbooks & Negotiation Workbench"]
    L1["Layer 1 · Deterministic Document, Hygiene & Consistency Core"]
  end

  subgraph Store["Encrypted Workspace Store (AES-256-GCM / JSON / Future SQLite/Postgres Adapter)"]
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

Every layer extends Quill's existing single-package layout (`src/domain/`, `src/server/`, `src/client/`, `src/word/`) without breaking backward compatibility for existing reviews, playbooks, rounds, or Word sync.

### Layer 1 · Deterministic Document, Hygiene & Consistency Core
- **Purpose:** Guarantee clean ingestion, structural integrity, and zero-leak handoff before and after AI touches a contract.
- **Already in Quill (`main`):**
  - `src/domain/docx.js` — DOCX XML parser/writer for main body, revisions, comments.
  - `src/domain/handoff.js` — Strict post-build DOCX inspector blocking unexpected parts, metadata, or leaked internal comments.
  - `src/domain/rounds.js` — Sent-round snapshots, ordinal paragraph alignment, and untracked counterparty change detection.
  - `src/domain/projects.js` — `definedTerms(doc)` baseline term extractor.
- **Target Additions:**
  - **Defined-Term & Cross-Reference Consistency Engine (`src/domain/consistency.js`):** Extracts `§1` definitions, flags undefined capitalized terms, detects terminology drift (`"Customer Data"` vs `"Client Data"`), proposes missing `§1` definitions for inserted clauses, and flags broken section references (`§14.3` -> `§14.4`) with 1-click fixes.
  - **Pre-Signature Hygiene Validator (`src/domain/hygiene.js`):** Deterministic scanner for unfilled template brackets (`[Agreement Term]`, `[30/45]`, `TBD`, `____`), legal-entity name mismatches across recitals/signatures, and missing referenced exhibits/schedules.
  - **Multi-Format PDF & Text Intake (`src/domain/pdf.js`):** Native text-PDF extraction + pluggable OCR adapter hook for scanned PDFs with field confirmation before entering the review desk.
  - **3-Mode Review Scope (`Entire Document` / `Tracked Changes` / `Changes Since Version`)** with explicit **Hidden Redline Alert** surfacing.
  - **Sanitized Outbound Proof & Diplomatic Cover Email (`src/domain/handoff.js`):** Explicit pre-send verification receipt (`N tracked changes · internal comments removed · metadata cleaned`) paired with a commercial, counterparty-safe cover email draft.

### Layer 2 · Executable Playbooks & Negotiation Workbench
- **Purpose:** Turn legal policy into structured negotiation ladders and high-precision redlines across both the browser desk and Microsoft Word.
- **Already in Quill (`main`):**
  - `src/domain/playbook.js`, `src/domain/review.js`, `src/domain/firstpass.js`, `src/domain/redlines.js`, `src/domain/prompts.js`, `src/domain/model.js`, `src/word/`.
- **Target Additions:**
  - **4-Rung Executable Playbook Ladders:** Evolve `Preferred / Fallback / Unacceptable` into `Standard / Fallback 1 / Fallback 2 / Walk-away`, where each rung carries approved model text, required approver role, conditional escalation triggers (e.g., DPO for personal/health data; Finance/SOX for deal value `> $1M`), and workspace-derived landing metrics.
  - **Counterparty Defined-Term Translation:** Feed extracted `§1` definitions into redline drafting so every replacement uses the contract's exact defined terms.
  - **Anti-Over-Redlining (`Accept?` Triage) & Pass/Fail Playbook Scorecard:** Explicitly flag counterparty wording that already satisfies `Fallback 1` so counsel avoids unnecessary redlines, summarized in a compact scorecard (`N rules checked · M need changes`).
  - **Deal-Contextualized Risk Scoring & Risk Minimap:** Compute numeric clause risk (`0–100`) and dollar exposure from extracted deal value + liability cap, paired with a vertical clause risk minimap and fact-inferred missing clauses.
  - **Glass-Box Multi-Agent Pipeline & Scope Disclosure:** Stream timed first-pass stages (`Paper intake -> Clause matcher -> Deviation scorer -> Redline drafter -> Consistency checker -> Approval router`) over SSE, and append an explicit **Scope Disclosure** listing inspected clauses and missing schedules.
  - **Word Add-in Upgrades:** 30-second Desktop/Web setup helper, inline citation chat, `Approve and add comment` single click, `CURRENT vs PROPOSED` batch modal, and `TASKS | PLAYBOOK | PRECEDENT` inspector alignment.

### Layer 3 · Guided Intake, Paper Deflection & Deterministic Assembly
- **Purpose:** Prevent low-value or standard agreements from entering slow third-party redline cycles by assembling governed first-party paper deterministically *(inspired by Gavel Workflows)*.
- **Target Modules:**
  - **Conditional Intake & Decision Engine (`src/domain/workflows.js`):** Typed intake questions (Text, Number, Date, Currency, Single/Multi-Select, Combobox, File Upload, Repeating Items with 1-level nesting, Entity References, CSV Lookup Tables), `Show if` branching rules, and deterministic **Calculations** (arithmetic, grouped pronouns/titles, business-day date arithmetic).
  - **Paper Deflection & `Kickout` Router:** Policy-driven rules (e.g., *"Under $50,000 and standard SaaS scope -> auto-assemble our Mutual NDA / Order Form; over $50,000 or counterparty paper -> kick straight into Layer 2 Review Desk with pre-filled Deal Variables"*).
  - **Deterministic DOCX Template Assembly (`src/domain/assembly.js`):** Jinja-like conditional phrase (`{% if %}`), clean paragraph removal (`{%p if %}` with automatic numbering adjustment), repeating tables/signatory blocks, composable clause sub-templates wired directly to Playbook `Standard` clauses, `Check for Errors` template linter, and AI reverse-tagging (*"Start with DOCX"* -> draft variable schema for human approval).
  - **Cross-Workflow Data Reuse & Partial Pre-Fill API:** Reuse structured `DealVariables` from Intake -> NDA -> MSA -> SOW/Amendment without re-typing, and support headless `POST /api/workflows/:id/sessions` returning a `continuationUrl` that prompts only for missing fields.

### Layer 4 · Multi-BU Lifecycle FSM, Vendor/TPRM Risk & Dynamic Approvals
- **Purpose:** Coordinate Legal, Vendor Management, InfoSec/Privacy, Finance, and multiple Business Units under a single auditable lifecycle.
- **Target Modules:**
  - **Unified Multi-BU & Vendor/TPRM Registry (`src/domain/vendors.js`):** First-class `BusinessUnit` and `VendorProfile` entities (`tier/criticality`, `dataCategories`, `infoSecStatus`, `subProcessors`, `businessOwner`, `spendToDate`) linked to every matter.
  - **Production Contract Finite State Machine (`src/domain/lifecycle.js`):** Explicit reversible states (`draft -> internal_review -> approval -> counterparty_review -> ready_for_signature -> out_for_signature -> signed -> active`) plus three distinct terminal states (`cancelled`, `terminated`, `expired`), reversible transitions (`cancel_approval`, `revoke_signature`, `redraft`), explicit `ballInCourt` (`internal` / `external` / `agents`), and an **`Activate Contract` metadata verification gate**.
  - **Live Clause-Scoped Dynamic Approval Router (`src/domain/approvals.js`):** Recomputes required approvers live whenever counsel changes a clause's playbook rung or deal value changes — showing explainable `LOGIC CONDITION` rules (`Auto-route: Value > $50,000`, `Fallback 2 on §8.2 Liability -> Finance + GC`, `Health/Student Data -> Privacy/DPO`).
  - **Approver Bottleneck Board & Signed Email-Link Approvals:** Cross-matter approver columns showing wait times (`Waiting 3 d`), sequential dependencies (`After counsel approves`), 1-click `Nudge`, and single-use HMAC-signed email-link approval tokens logged with timestamp and scope.

### Layer 5 · Portfolio Intelligence, Tabular Review & Institutional Memory
- **Purpose:** Move from reviewing one contract at a time to governing an entire enterprise portfolio.
- **Target Modules:**
  - **Multi-Document Tabular Review Matrix (`src/domain/matrix.js`):** Typed extraction columns (`date`, `boolean`, `text`, `single_tag`, `multi_tag`) executed across N contracts with per-cell cited span popovers, human audit states (`unreviewed`, `approved`, `flagged`, `locked` — where locked cells survive batch re-runs), and CSV/JSON export.
  - **Contract Family Hierarchies (`src/domain/families.js`):** Explicit parent/child trees (`MSA -> DPA / BAA / SOW / Order Form / Amendment`) so reviewing a child SOW or Amendment automatically surfaces governing parent terms and precedence conflicts.
  - **2D Portfolio `Risk Map` & `Horizon` Daily Brief (`src/domain/portfolio.js`):** Log-scale `Contract Value × Risk Score` scatter data with configurable `Escalate Early` thresholds (`risk >= 75 && value >= $1M`), BU/vendor filters, `Cmd+K` faceted search, cross-contract cited Q&A, and daily priority action queues.
  - **Institutional Memory & Weekly Playbook Gap Report (`src/domain/memory.js`):** Workspace-grounded `CounterpartyProfile` history (`prior concessions`, `dispute notes`, `preferred fallbacks`) with explicit inspect/reset provenance controls, plus automated weekly **Playbook Gap Reports** flagging recurring uncovered clauses and near-100%-accepted fallbacks for owner-approved playbook updates.

### Layer 6 · Post-Signature Ops, Legal Ops ROI & Open MCP Platform
- **Purpose:** Operationalize executed commitments, prove Legal Ops ROI, and expose Quill cleanly to enterprise ecosystems.
- **Target Modules:**
  - **Renewal Radar & Post-Signature Obligations (`src/domain/obligations.js`):** Auto-extracts notice cutoffs ("in time to say no"), auto-renewal windows, SLA credits, annual SOC 2 deliverables, insurance-certificate renewals, quarterly business reviews, surviving confidentiality and indemnity, and termination data-deletion duties upon `Activate Contract`, with plain-English standing alert rules and owner assignments. Missing dates stay unresolved.
  - **Cash-Flow Rollups (`src/domain/cashflow.js`):** Builds a monthly commitment projection and upcoming renewal spend from recorded fee amounts, billing frequency, escalators, and dates on active contracts. Missing figures stay unresolved.
  - **Legal Ops ROI & Analytics Engine (`src/domain/analytics.js`):** Aggregates real workspace metadata into baseline-anchored KPIs (turnaround vs SLA, first-pass latency, `% agreed within playbook`, issue landing breakdown `Standard / Fallback / Counterparty / Negotiating`, monthly commitment rollups, and `Business Unit × Clause Family` deviation heatmaps).
  - **Governed AI Provenance Ledger (`src/domain/provenance.js`):** Append-only, tamper-evident per-matter audit log (`Provenance: N governed actions`) capturing playbook version, model/prompt version, verified spans, human decisions, and email-link sign-offs, exportable as JSON/Markdown audit bundles.
  - **Open REST API, Signed Webhooks & Native MCP Server (`src/server/api.js`, `src/server/mcp.js`):** Exposes Quill's deterministic checks, playbook evaluation, cited Q&A, matter lifecycle, tabular extraction, and workflow sessions as versioned HTTP endpoints, outbound lifecycle webhooks, and **Model Context Protocol (MCP)** tools. Clients speak to this server directly. CRM and ticketing sync can pull recorded deal fields and write back review status after confirmation. The versioned API does not send Slack, Teams, or procurement traffic. See [docs/API.md](../API.md).
  - **Mail and drive (`src/domain/surfaces.js`):** Opens a connected Outlook, Gmail, SharePoint, or Google Drive PDF or DOCX into existing intake. Draft replies and Slack or Teams approval cards wrap recorded workspace state. Confirmation records the action. Quill does not send mail or chat, and it does not archive the original file.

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
- **[PR-by-PR Implementation Plan (`IMPLEMENTATION_PLAN.md`)](./IMPLEMENTATION_PLAN.md)** — Vertical-slice engineering plan mapping each layer to concrete files, tests, and fixtures.
- **[ADR-001: Deterministic-First & Cited AI Boundary](./adr/ADR-001-deterministic-first-cited-ai.md)**
- **[ADR-002: Dual Representation, Consistency QA & Word Round-Trip](./adr/ADR-002-dual-representation-and-doc-hygiene.md)**
- **[ADR-003: Multi-BU Isolation, Vendor/TPRM & Clause-Scoped Approvals](./adr/ADR-003-multi-bu-vendor-fsm-and-approvals.md)**
- **[ADR-004: Deterministic Guided Drafting & Paper Deflection](./adr/ADR-004-deterministic-guided-drafting.md)**
- **[ADR-005: Durable Workflow Runtime & Governed Agent Architecture](./adr/ADR-005-durable-workflow-runtime-and-agent-architecture.md)**
- **[Workflow runtime runbook (`../WORKFLOW_RUNTIME.md`)](../WORKFLOW_RUNTIME.md)** — local default plus live DBOS and Temporal setup
