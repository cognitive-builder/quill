# ADR-004: Deterministic Guided Drafting & Paper Deflection (When Not to Use an LLM)

- **Status:** Accepted
- **Scope:** Layer 3 (`workflows.js`, `assembly.js`) & Layer 2 integration (`firstpass.js`)

## Context

In-house legal and vendor management teams spend disproportionate cycle time redlining third-party paper for routine, low-value agreements (NDAs, standard Order Forms, simple consulting SOWs) where the organization already owns approved templates. Using an LLM to generate a complete contract from scratch introduces unnecessary clause drift, numbering mistakes, and hallucinated legal phrasing.

Systems like Gavel Workflows prove that **deterministic conditional document assembly** — pairing structured intake variables with tagged `.docx` templates, clean paragraph removal, repeating tables, and deterministic date/math calculations — produces 100% consistent, counsel-approved first drafts in seconds.

## Decision

1. **Deterministic assembly for standard first-party paper:**
   - Implement a schema-driven workflow engine (`workflows.js`) supporting conditional branching (`Show if`), repeating items with 1-level nesting and entity cross-references, central CSV lookup tables, and deterministic `Calculations` (arithmetic + business-day date math such as `addBusinessDays`, `nextBusinessDay`, `dateDiff`).
   - Implement a deterministic DOCX template renderer (`assembly.js`) supporting `{{ var }}`, inline `{% if %}`, paragraph-removing `{%p if %}` (zero orphan blank lines, automatic numbering updates), repeating tables/signatories, composable clause sub-templates wired directly to Playbook `Standard` clauses, and a pre-flight `Check for Errors` syntax linter.
2. **Use AI only for authoring acceleration, never unverified runtime prose:**
   - AI may optionally assist builders via *"Start with DOCX"* reverse-tagging (proposing variable slots and a draft questionnaire from an uploaded `.docx`), which stays inert until reviewed and saved by an owner.
3. **Seamless `Paper Deflection` and `Kickout` bridge into Review Desk:**
   - Embed policy-driven deflection rules directly in intake (e.g., *third-party paper under `$50,000` -> offer instant assembly on our standard paper*).
   - When deal facts breach self-serve guardrails (e.g., `contractValueUsd >= $250k`, regulated data, or non-negotiable counterparty paper), trigger a `Kickout` transition that automatically opens a Layer 2 Review Desk matter pre-populated with all collected `dealVariables` and `vendorId` — zero re-entry.
4. **Data reuse & partial pre-fill API:**
   - Store structured `WorkflowSession` answers so counsel can edit a variable and regenerate documents, push matching variables across phases (`Intake -> NDA -> MSA -> SOW`), or accept partial JSON pre-fills from CRM/MCP via `POST /api/workflows/:id/sessions` returning a `continuationUrl` that prompts only for missing answers.

## Consequences

- **Positive:** Eliminates LLM drafting risk on standard contracts; cuts third-party redline volume at the source across business units; unifies first-party drafting and third-party negotiation on one shared `DealVariables` and `Playbook` backbone.
- **Tradeoff:** Maintaining clean DOCX XML tags across Word runs requires careful run-coalescing during template parsing — mitigated by keeping a strict template linter (`Check for Errors`) and golden DOCX snapshot tests.
