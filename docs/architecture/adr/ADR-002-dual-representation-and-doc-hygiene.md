# ADR-002: Dual Representation, Consistency QA, and Word-First Counterparty Round-Trips

- **Status:** Accepted
- **Scope:** Layer 1 (`docx.js`, `consistency.js`, `hygiene.js`, `rounds.js`, `handoff.js`) & Layer 2 (`firstpass.js`, `redlines.js`, `src/word/`)

## Context

Two structural failure modes plague contract review platforms:
1. **Drafting drift after AI redlines:** Redline generators insert playbook language using generic terms (`"Customer Data"`, `"Vendor"`) into contracts that define `"Client Data"` and `"Provider"`, omit definitions required by newly inserted clauses, or leave broken section references (`Section 14.3` after a clause renumbers to `14.4`).
2. **Counterparty portal rejection:** External law firms and vendor counsel overwhelmingly refuse to negotiate inside proprietary browser editors; they expect a clean Microsoft Word `.docx` with standard tracked changes over email.

## Decision

1. **Maintain a synchronized dual representation:** Keep Quill's clause-level prose model (`clauses[]`, `changes[]`, `comments[]`, `rounds[]`) strictly synchronized with structured deal metadata (`dealVariables`, `definedTerms`, `consistencyReport`, `hygieneReport`, `riskSummary`). Changes to either side update or invalidate derived checks deterministically on revision increment.
2. **First-class Consistency QA & Defined-Term Translation:**
   - Parse Section 1 / inline definitions prior to redline generation so drafted replacements adopt the counterparty's defined terms automatically.
   - Run a post-redline `Consistency` pass flagging undefined capitalized terms, terminology mismatches, missing `§1` definitions for newly inserted clauses, and broken internal section references with 1-click fixes.
   - Run a deterministic pre-signature `Hygiene` pass flagging unfilled template brackets (`[Agreement Term]`, `[30/45]`, `TBD`), entity-name drift across signature blocks, and missing referenced exhibits.
3. **Never force counterparties out of Microsoft Word:**
   - Preserve Quill's Office.js Word add-in (`src/word/`) as a peer surface sharing finding IDs and project context with Web Desk.
   - Treat sanitized `.docx` export (verified by `src/domain/handoff.js` with explicit proof of stripped internal comments and metadata) and round-aware returned-DOCX intake (`src/domain/rounds.js` with 3-mode review scope and Hidden Redline detection) as the primary external negotiation protocol.

## Consequences

- **Positive:** Eliminates the most embarrassing AI drafting defects; aligns cleanly with real-world external counsel habits; allows Quill's `Consistency` and `Hygiene` passes to run both in the browser and inside Microsoft Word.
- **Tradeoff:** DOCX XML structure remains complex (tables, nested numbering, footnotes); Quill preserves its explicit `nativeOnly` safety boundary so unsupported structures stay safely in Word rather than being flattened destructively.
