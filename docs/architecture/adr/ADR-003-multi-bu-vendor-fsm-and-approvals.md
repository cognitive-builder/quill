# ADR-003: Multi-BU Isolation, Unified Vendor/TPRM Model, Contract FSM, and Dynamic Approvals

- **Status:** Accepted
- **Scope:** Layer 4 (`vendors.js`, `lifecycle.js`, `approvals.js`, `access.js`) & Layer 5 (`families.js`, `portfolio.js`)

## Context

In enterprises with multiple business units and shared in-house Legal, InfoSec/Privacy, Finance, and Vendor Management teams, contract risk is never purely textual. A 12-month liability cap means something completely different for a `$20k` low-criticality design vendor than for a `$2.4M` high-criticality SaaS vendor processing regulated assessment or personal data.

Furthermore, static linear approval checklists break down in practice: either every low-risk contract gets stuck waiting on Finance/Privacy unnecessarily, or counsel accepts a non-standard fallback rung mid-negotiation without re-triggering the right executive sign-off.

## Decision

1. **First-class `BusinessUnit` and `VendorProfile` entities:**
   - Every matter and contract family binds to a `businessUnitId` and `vendorId`.
   - `VendorProfile` stores legal + vendor/TPRM metadata together (`criticality`, `riskScore`, `infoSec.status`, `dataCategories`, `subProcessors`, `dpaRequired`, `vendorOwner`, `annualizedSpendUsd`).
   - Workspace policy follows explicit inheritance: `Global Base Policy -> BU Commercial Overrides` (where BUs may tighten or adjust commercial thresholds like paper deflection `< $50k`, but cannot weaken global legal `walk_away` guards).
2. **Production Contract Finite State Machine (`lifecycle.js`):**
   - Enforce an explicit transition graph (`draft -> internal_review -> approval -> counterparty_review -> ready_for_signature -> out_for_signature -> signed -> active`) plus three distinct terminal states (`cancelled`, `terminated`, `expired`).
   - Support explicit reversible transitions (`cancel_approval`, `revoke_signature`, `redraft`), explicit `ballInCourt` tracking (`internal` | `external` | `agents`), and an `Activate Contract` gate requiring verified metadata, passing pre-signature hygiene, and obligation extraction before entering `active`.
3. **Live Clause-Scoped Dynamic Approval Routing (`approvals.js`):**
   - Bind approver roles and conditional predicates directly to each rung of the 4-rung Playbook Ladder (`standard`, `fallback_1`, `fallback_2`, `walk_away`).
   - Recompute the required approval chain deterministically whenever a rung, deal value, or vendor risk attribute changes, emitting human-readable `LOGIC CONDITION` explanations (`Auto-route: Value >= $1M (SOX control)`).
   - Support both an **Approver-Column Bottleneck Board** (`Waiting X d`, `Nudge`) and **single-use HMAC-signed email-link approvals** so business/finance/privacy approvers can sign off on scoped deviations without full workspace onboarding, logged into the provenance ledger.

## Consequences

- **Positive:** Legal, Vendor Management, InfoSec, and BU leaders share one source of truth; approval routes stay provably synchronized with actual redline concessions; zero-login email approvals remove the primary deal-velocity bottleneck.
- **Tradeoff:** Approval rules require careful invalidation semantics when a contract is edited after approval — handled cleanly by tying each `ApprovalStep` to `revision` and marking prior approvals `superseded` if scoped clauses change.
