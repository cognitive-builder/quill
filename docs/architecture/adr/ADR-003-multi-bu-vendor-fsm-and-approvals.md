# ADR-003: Multi-BU Isolation, Unified Vendor/TPRM Model, Contract FSM, and Dynamic Approvals

- **Status:** Accepted, amended for account-bound decisions in protected workspaces
- **Scope:** Layer 4 (`vendors.js`, `lifecycle.js`, `approvals.js`, `access.js`) & Layer 5 (`families.js`, `portfolio.js`)

## Context

In enterprises with multiple business units and shared in-house Legal, InfoSec/Privacy, Finance, and Vendor Management teams, contract risk is never purely textual. A 12-month liability cap means something completely different for a `$20k` low-criticality design vendor than for a `$2.4M` high-criticality SaaS vendor processing regulated assessment or personal data.

Furthermore, static linear approval checklists break down in practice: either every low-risk contract gets stuck waiting on Finance/Privacy unnecessarily, or counsel accepts a non-standard fallback rung mid-negotiation without re-triggering the right executive sign-off.

## Decision

1. **First-class `BusinessUnit` and `VendorProfile` entities:**
   - Record a `businessUnitId` and `vendorId` on the matter. Text-based vendor matches can trigger routing, but cannot verify the vendor for activation.
   - `VendorProfile` stores legal + vendor/TPRM metadata together (`criticality`, `riskScore`, `infoSec.status`, `dataCategories`, `subProcessors`, `dpaRequired`, `vendorOwner`, `annualizedSpendUsd`).
   - Workspace policy follows explicit inheritance: `Global Base Policy -> BU Commercial Overrides` (where BUs may tighten or adjust commercial thresholds like paper deflection `< $50k`, but cannot weaken global legal `walk_away` guards).
2. **Contract Finite State Machine (`lifecycle.js`):**
   - Enforce the transition graph from `draft` through `internal_review`, optional `counterparty_review`, `approval`, `signature` and `active`. Cancellation can return to draft; termination and expiry are terminal. The signature stage is not an electronic signature service.
   - Support `cancel_approval`, `revoke_signature` and `redraft`. Recheck open approvals before signature and activation. An owner can record a reason for a metadata, hygiene or consistency exception at activation, never to bypass an open decision. On activation, reconcile obligations and their timers.
3. **Live Clause-Scoped Dynamic Approval Routing (`approvals.js`):**
   - Bind approver roles and conditional predicates directly to each rung of the 4-rung Playbook Ladder (`standard`, `fallback_1`, `fallback_2`, `walk_away`).
   - Recompute the required approval chain deterministically whenever a rung, deal value, or vendor risk attribute changes, emitting human-readable `LOGIC CONDITION` explanations (`Auto-route: Value >= $1M (SOX control)`).
   - Support an approver board and single-use signed links. Only the unprotected demo permits a link without a session. For shared protected matters require the assigned account to sign in. Restricted matters require an in-workspace decision. Record the channel and actor in provenance; Quill does not send mail.

## Consequences

- **Positive:** Scope fingerprints bind decisions to terms, policy context, assignees and prerequisite steps. A change to the approval basis supersedes affected decisions and links; a comment alone need not restart the clock.
- **Tradeoff:** Workspace owners must explicitly assign eligible accounts. A legacy name or a decision without a verifiable scope cannot prove authority. Losing access clears assignments, and restoring access does not revive them. See [protected work assignments](../../ACCESS.md#assigning-protected-work).
