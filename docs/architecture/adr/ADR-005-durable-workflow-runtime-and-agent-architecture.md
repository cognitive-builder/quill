# ADR-005: Pluggable Durable Workflow Runtime (DBOS + Temporal + Local) & Governed Agent Architecture

- **Status:** Accepted
- **Date:** 2026-12-19

## Context

Quill's 6-layer enterprise CLM platform spans two fundamentally different kinds of work:
1. **Pure legal & commercial business rules** — defined-term linting, pre-signature hygiene, 4-rung playbook evaluation, deal-value risk scoring, FSM transition guards, clause-scoped approval math, and deterministic DOCX template assembly.
2. **Long-running, human-in-the-loop, crash-sensitive orchestration** — multi-day approval cycles with SLA nudges and single-use email approvals, 90/60/30-day renewal notice timers, pauseable guided intake sessions, and bounded-concurrency multi-document tabular extractions.

Simultaneously, Quill's AI capabilities must remain strictly auditable, span-verified, zero-leak, and vendor-agnostic without surrendering control to opaque agent loops.

## Decisions

### 1. Pluggable `WorkflowRuntime` Port (`src/server/workflow-runtime.js`)
Keep all domain business rules pure inside `src/domain/*` and introduce a server-side `WorkflowRuntime` port with three concrete adapters selected via `QUILL_WORKFLOW_RUNTIME=local|dbos|temporal`:
- **`local` (`LocalDurableRuntime`)**: Event-sourced, JSONL-journaled durable local runtime (`workflows-journal.jsonl`). Memoizes completed steps across restarts, supports human signals, timers, queries, and bounded batch concurrency with **zero external infrastructure** — ensuring instant cloning, demos, and `npm test` execution.
- **`dbos` (`DbosWorkflowRuntime`)**: Postgres-backed durable execution via `@dbos-inc/dbos-sdk` running in-process inside Node.js (`DBOS.registerWorkflow`, `DBOS.runStep`, `DBOS.send/recv`, `DBOS.sleep`, `WorkflowQueue`). Ideal for enterprises wanting **zero extra cluster/broker infrastructure** and transactional alignment with PostgreSQL (`deploy/docker-compose.dbos.yml`).
- **`temporal` (`TemporalWorkflowRuntime`)**: Dedicated durable workflow execution via `@temporalio/client` + `@temporalio/worker` (`Signals`, `Queries`, durable timers, Activity retry policies). Ideal for large enterprise IT environments standardized on Temporal Cloud / self-hosted Temporal or **polyglot workers** (e.g., Python OCR/document-AI Activities orchestrated alongside Node.js legal services) (`deploy/docker-compose.temporal.yml`).

### 2. Thin Structured-Output Core + Durable Steps + Bounded Verified Agent + Native MCP Server
Rather than locking Quill into LangChain, LangGraph, CrewAI, or a single vendor's agent SDK:
- Keep `src/domain/model.js` as Quill's thin, zero-dependency, provider-agnostic structured-output core (OpenAI GPT-5.x/6, Anthropic, Ollama/OpenAI-compatible, and deterministic `fake`).
- Wrap multi-step AI operations (e.g., batch tabular review) as durable steps/activities inside `WorkflowRuntime` so rate-limit retries, concurrency limits, and crash recovery come from DBOS/Temporal rather than ad-hoc framework loops.
- Provide a small, auditable **bounded tool-calling `AgentLoop`** (`src/domain/agent.js`, Layer 5) where every tool is read-only or proposal-only and every citation/output is verified deterministically (`verifySpan`, `leaksInternal`).
- Expose Quill's deterministic legal capabilities through a **native Model Context Protocol (MCP) server** (`src/server/mcp.js`, Layer 6) so external enterprise agents (Claude, Cursor, OpenAI Agents SDK, LangGraph) can consume Quill cleanly as a governed legal tool server.

## Consequences
- **Positive:** Domain logic stays 100% testable in milliseconds without Postgres or Temporal; enterprises can pick DBOS (minimal ops) or Temporal (enterprise scale/polyglot) via a single environment variable; zero framework lock-in on the AI layer.
- **Tradeoff:** Optional SDK dependencies (`@dbos-inc/dbos-sdk`, `@temporalio/client`) are dynamically imported at runtime when selected and verified in CI via strict contract tests against injected SDK doubles.
