# Quill · PR-by-PR Vertical-Slice Implementation Plan

This plan is the historical delivery record for the 6-layer reference architecture. Those slices, and the later Wave 3 platform work, are on `main`. Read [README.md](README.md) for the architecture of the current build. Clone https://github.com/cognitive-builder/quill and start with [QUICKSTART.md](../QUICKSTART.md).

The original plan turned the architecture into **six clean, reviewable, independently testable vertical-slice PRs** targeting `main`. Every PR shipped pure domain logic (`src/domain/`), server endpoints (`src/server/`), interactive Web Desk UI (`src/client/`), synthetic multi-BU fixtures, unit + integration tests (`tests/`), and updated docs.

---

## Delivery Order & Dependencies

```mermaid
flowchart LR
  PR0["PR-0 · Architecture & Domain Model (this PR)"]
  PR1["PR-1 · Layer 1: Consistency QA, Hygiene, PDF Intake & Scope"]
  PR2["PR-2 · Layer 2: 4-Rung Playbooks, Risk Math, Accept? & Cover Email"]
  PR3["PR-3 · Layer 4: Multi-BU, Vendor/TPRM, Contract FSM & Dynamic Approvals"]
  PR4["PR-4 · Layer 3: Guided Intake, Paper Deflection & Deterministic Assembly"]
  PR5["PR-5 · Layer 5: Tabular Review, Contract Families, Risk Map & Memory"]
  PR6["PR-6 · Layer 6: Renewals, Obligations, Legal Ops ROI, Provenance & MCP"]

  PR0 --> PR1 --> PR2 --> PR3 --> PR4 --> PR5 --> PR6
```

> **Why PR-3 (Layer 4) runs ahead of PR-4 (Layer 3):** Introducing `BusinessUnit`, `VendorProfile`, `DealVariables`, and `ContractLifecycle` first allows Guided Intake & Paper Deflection (Layer 3) to route directly into real multi-BU approval queues and vendor records without placeholder stubs.

---

## PR-1 · Layer 1: Deterministic Hygiene, Consistency QA, PDF Intake & Review Scope
**Goal:** Make Quill's deterministic foundation visibly smarter even with AI disabled.

- **Domain modules:**
  - `src/domain/consistency.js` — Section 1 defined-term extraction (building on `definedTerms()` in `projects.js`), undefined capitalized term checks, terminology drift detection (`"Customer Data"` vs `"Client Data"`), missing definition proposer for inserted clauses, and section cross-reference linter (`Section 14.3` -> `Section 14.4`) with 1-click fix patches.
  - `src/domain/hygiene.js` — Deterministic pre-signature validator for unfilled brackets (`[Agreement Term]`, `[30/45]`, `TBD`, `____`), entity-name consistency across recitals and signature blocks, and referenced-but-missing schedule/exhibit detection (`Scope Disclosure`).
  - `src/domain/pdf.js` — Lightweight native PDF text ingestion into Quill's `clauses[]` format (plus clean OCR provider interface for scanned PDFs).
  - `src/domain/rounds.js` — Explicit 3-mode review scope (`entire`, `tracked_changes`, `since_version`) and elevated Hidden/Untracked Redline alerts.
- **Server & UI:**
  - Endpoints: `GET/POST /api/reviews/:id/consistency`, `POST /api/reviews/:id/consistency/:issueId/fix`, `GET /api/reviews/:id/hygiene`, PDF upload path in `src/server/server.js`.
  - UI: New **`Consistency`** & **`Hygiene`** inspector tabs in `src/client/panel.jsx`, 3-mode review scope selector in `src/client/dialogs.jsx` & `src/word/word-pane.jsx`, Scope Disclosure footer, and Hidden Redline alert banner.
- **Tests:** `tests/consistency.test.js`, `tests/hygiene.test.js`, `tests/pdf-intake.test.js`.

---

## PR-2 · Layer 2: 4-Rung Executable Playbooks, Risk Math, `Accept?` Triage & Outbound Handoff
**Goal:** Elevate Quill's core contract review & Word negotiation workflow to best-in-class precision.

- **Domain modules:**
  - `src/domain/playbook.js` — Backward-compatible 4-rung `ladder` (`standard`, `fallback_1`, `fallback_2`, `walk_away`) with approver role bindings, conditional escalation predicates, and compact Pass/Fail Playbook Scorecard computation.
  - `src/domain/risk.js` — Deal-value risk math (extracting dollar value, term, and liability multiplier -> `0–100` clause scores + dollar exposure), `Accept?` candidate detection when counterparty wording satisfies `fallback_1`, and fact-inferred missing clause hints from project context.
  - `src/domain/prompts.js` & `src/domain/firstpass.js` — Defined-term injection so AI redlines adopt counterparty definitions automatically; glass-box 6-stage SSE progress events; explicit Scope Disclosure payload.
  - `src/domain/handoff.js` — Outbound pre-flight proof object (`trackedChangesCount`, `internalCommentsRemoved: true`, `metadataCleaned: true`, standardized filename) + counterparty-safe diplomatic cover-email composer (deterministic template + optional AI polish, verified via `leaksInternal()`).
- **UI & Word Add-in:**
  - Left-rail ranked risk badges (`92` -> `34`) + vertical risk minimap, blue `Accept?` badges, `TASKS | PLAYBOOK | PRECEDENT` inspector tabs, `Send the redline` pre-flight dialog, Playbook Scorecard header bar, and `Approve + Comment` / `CURRENT vs PROPOSED` modal in `src/word/word-pane.jsx`.
- **Tests:** `tests/playbook-ladder.test.js`, `tests/risk-scoring.test.js`, `tests/handoff-cover-email.test.js`.

---

## PR-3 · Layer 4: Multi-BU Registry, Vendor/TPRM Model, Contract FSM & Clause-Scoped Dynamic Approvals
**Goal:** Establish real enterprise CLM governance across Legal, Vendor Management, InfoSec/Privacy, Finance, and Business Units.

- **Domain modules:**
  - `src/domain/vendors.js` — `BusinessUnit` & `VendorProfile` validation, CRUD, policy inheritance (`Global -> BU Override`), and synthetic multi-BU enterprise seed dataset (`Meridian Global` with 3 BUs and 5 fictional vendors).
  - `src/domain/lifecycle.js` — Pure Contract FSM (`draft` through `active` + `cancelled`/`terminated`/`expired`), transition guards, reversible actions (`cancel_approval`, `revoke_signature`, `redraft`), `ballInCourt` tracker, and `Activate Contract` gate.
  - `src/domain/approvals.js` — Deterministic clause-scoped dynamic approval engine recomputing steps from selected playbook rungs + `dealVariables` + `vendor.infoSec`, emitting explainable `LOGIC CONDITION` strings, dependency ordering, wait-time SLA tracking, and single-use HMAC-signed email-link approval tokens.
- **Server & UI:**
  - Endpoints for `/api/business-units`, `/api/vendors`, `/api/lifecycle?id=…`, `/api/approvals?id=…`, `/api/assignments?id=…`, `/api/approvals/board`, and `POST /api/approvals/email` (token in the request body). Protected links require the assigned account and a shared matter; only the unprotected demo allows a token alone.
  - UI: Matter header FSM pill + `Currently with` badge, live **`Approvals`** inspector tab, cross-matter **Approver-Column Bottleneck Board** with `Waiting X d` and `Nudge`, and **Vendor / BU** metadata sidebar.
- **Tests:** `tests/lifecycle-fsm.test.js`, `tests/dynamic-approvals.test.js`, `tests/vendors-multibu.test.js`.

---

## PR-4 · Layer 3: Guided Intake, Paper Deflection & Deterministic Document Assembly
**Goal:** Deliver Gavel-Workflows-grade deterministic first-draft generation seamlessly integrated with Quill's review desk.

- **Domain modules:**
  - `src/domain/workflows.js` — Schema validator and runtime evaluator for conditional questionnaires (`Show if`), repeating items (with 1-level nesting & entity cross-references), CSV lookup tables, deterministic `Calculations` (arithmetic + business-day date functions `addBusinessDays`, `nextBusinessDay`, `dateDiff`), and **Paper Deflection / `Kickout`** routing.
  - `src/domain/assembly.js` — Deterministic DOCX template engine supporting `{{ var }}`, inline `{% if %}`, clean paragraph removal `{%p if %}`, `number_iterator()`, repeating tables/signatory blocks, composable Playbook-backed sub-templates (`include_clause`), `Generate Multiple`, and pre-flight `Check for Errors` syntax linter.
  - Starter workflows: *Mutual NDA Self-Serve*, *Standard Vendor Order Form (< $50k Deflection)*, and *Enterprise SaaS Intake (Kickout -> Review Desk)*.
- **Server & UI:**
  - Headless partial pre-fill API (`POST /api/workflows/:id/sessions` -> `continuationUrl`), Data Manager (`edit & regenerate`, `push into another workflow`), and browser **Guided Intake + Workflow Builder** view.
- **Tests:** `tests/workflows.test.js`, `tests/assembly.test.js`, `tests/paper-deflection.test.js`.

---

## PR-5 · Layer 5: Multi-Doc Tabular Review, Contract Families, Portfolio Risk Map & Institutional Memory
**Goal:** Scale Quill from single-matter redlining to portfolio-wide legal & vendor intelligence.

- **Domain modules:**
  - `src/domain/matrix.js` — Multi-document Tabular Review engine supporting typed columns (`date`, `boolean`, `text`, `single_tag`, `multi_tag`), deterministic + opt-in cited AI cell extraction, per-cell citations, and human audit states (`approved`, `flagged`, `locked` surviving re-runs).
  - `src/domain/families.js` — Contract family hierarchy (`MSA -> DPA -> SOW -> Amendment`) and cross-document precedence lookup during SOW/Amendment reviews.
  - `src/domain/portfolio.js` — 2D `Contract Value × Risk Score` Risk Map generator, `Horizon` morning legal brief queue, `Cmd+K` faceted repository search, and multi-doc cited Q&A scaling `brief.js`.
  - `src/domain/memory.js` — Workspace-grounded `InstitutionalMemory` / `CounterpartyProfile` store with inspect/reset controls + automated **Weekly Playbook Gap Report** generator.
- **Server & UI:**
  - Portfolio home (`Horizon` brief + interactive 2D `Risk Map`), **Tabular Review Matrix** workspace with cell verification popover (`Re-run / Lock / Flag / Approve`), Contract Family tree panel, and **Playbook Gap Report** tab.
- **Tests:** `tests/tabular-matrix.test.js`, `tests/contract-families.test.js`, `tests/memory-gap-report.test.js`.

---

## PR-6 · Layer 6: Post-Signature Renewals, Obligations, Legal Ops ROI, Provenance & Open MCP Server
**Goal:** Close the full CLM loop and expose Quill as programmable infrastructure for enterprise AI ecosystems.

- **Domain modules:**
  - `src/domain/obligations.js` — Post-signature obligation & renewal notice extraction triggered at `Activate Contract`, plain-English standing alert rules ("in time to say no"), and monthly commitment/renewal rollups.
  - `src/domain/analytics.js` — Baseline-anchored Legal Ops ROI metrics (turnaround vs SLA, `% agreed within playbook`, issue landing breakdown, `BU × Clause Family` deviation heatmap) derived strictly from workspace records.
  - `src/domain/provenance.js` — Hash-chained per-matter governed AI provenance ledger with JSON/Markdown audit export.
- **Server & Ecosystem:**
  - `src/server/api.js` — Versioned REST API + signed lifecycle webhooks (`review.state_changed`, `approval.requested`, `contract.activated`, `renewal.window_opened`).
  - `src/server/mcp.js` — Native **Model Context Protocol (MCP)** server exposing Quill's deterministic hygiene, consistency check, playbook evaluation, cited brief Q&A, tabular extraction, and workflow pre-fill tools over stdio / Streamable HTTP.
  - UI: **Renewals & Obligations** view, **Legal Ops ROI Dashboard**, and **Provenance Audit Drawer**.
- **Tests:** `tests/obligations.test.js`, `tests/analytics.test.js`, `tests/provenance.test.js`, `tests/mcp-server.test.js`.

---

## Verification Bar Across Every PR

Every PR must pass before merge:
- `npm test` (unit + API integration tests with `QUILL_AI_PROVIDER=fake` and AI-off fallback verified)
- `npm run build` (clean bundled client)
- `npm run check:word` & `npm run eval` & `npm run proof` (zero regressions on existing Word sync, citation evals, and DOCX handoff checks)
- Real-browser visual & interactive smoke check on `http://localhost:4173`
- Synthetic-data-only discipline verified (zero real client/employer contracts or policies)
