# ADR-001: Deterministic-First Core with Schema-Constrained, Cited AI Boundary

- **Status:** Accepted
- **Scope:** All 6 layers of Quill (`src/domain/`, `src/server/`, `src/client/`, `src/word/`)

## Context

Enterprise legal and vendor management teams will not adopt an AI contract platform that silently alters agreement prose, fabricates "market standard" statistics, leaks internal notes to counterparties, or stops working when an LLM provider is unavailable or disabled.

Quill already establishes strong baseline safety rules on `main`: AI is off by default, model calls stay server-side behind strict JSON schemas (`src/domain/model.js`), findings require verified quote spans against the current clause text (`validSpan`), advice and market-standard questions refuse (`claimedAdvice`), and outbound DOCX packages undergo byte-level inspection (`src/domain/handoff.js`). As Quill expands into full CLM (intake, approvals, tabular review, obligations, and MCP), those invariants must scale across every new layer.

## Decision

1. **Deterministic core by default:** Every structural operation must have a deterministic implementation that works with `QUILL_AI_KEY` unset:
   - Document ingestion, paragraph alignment, and hidden-redline diffing (`docx.js`, `pdf.js`, `rounds.js`)
   - Defined-term extraction, cross-reference linting, and unfilled-bracket/entity hygiene (`consistency.js`, `hygiene.js`)
   - Conditional intake, business-day date calculations, paper deflection, and DOCX template assembly (`workflows.js`, `assembly.js`)
   - Contract FSM transitions and clause-scoped dynamic approval routing (`lifecycle.js`, `approvals.js`)
   - DOCX metadata/comment scrubbing and internal-leak guards (`handoff.js`, `leaksInternal`)
2. **Schema-constrained, cited AI for language judgment only:** AI is reserved for tasks that genuinely require semantic reading or drafting (non-regex playbook matching, clause rewriting in counterparty defined terms, multi-document extraction, diplomatic cover-email polish, and cited Q&A).
3. **Hard grounding & human-in-the-loop invariants:**
   - Every AI finding, tabular cell, or Q&A answer must carry verified character spans (`clauseId`, `start`, `end`, `quote`) matching the current revision; invalid spans downgrade to `needs_review` and never auto-apply.
   - AI recommendations stay proposals until explicitly tracked, accepted, or approved by an authorized human role.
   - External side effects (`Send redline`, `Send email`, `Issue eSignature`, `Push CRM`) are always distinct user-confirmed actions, never silent consequences of an AI pass.
   - Workspace analytics (e.g., `off standard in XX% of papers`, `Playbook Gap Report`) compute exclusively from real workspace records — never LLM-estimated "market benchmarks."

## Consequences

- **Positive:** High trust with General Counsel, InfoSec, and Risk teams; deterministic tests run fast and offline with zero LLM flakiness; AI model swaps (OpenAI, Anthropic, local gateways) stay isolated behind `src/domain/model.js`.
- **Tradeoff:** More upfront engineering in deterministic parsers, linters, and rule evaluators compared to prompt-only prototypes — which is precisely what differentiates a production AI-native CLM from a chat wrapper.
