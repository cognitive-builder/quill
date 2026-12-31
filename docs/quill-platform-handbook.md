# Quill platform handbook

Quill is a contract-review web app and Microsoft Word add-in. This handbook is for in-house legal readers and for anyone using Quill as a public reference.

**Build walked:** `7b5403e145962697f8f46abef069b8e8a3773e02`  
**Commit subject:** Add CRM and ticketing sync with confirmed write-back (#93)  
**Walk date:** Tuesday, December 29, 2026  
**Walk mode:** local unprotected demo, file-backed, cited AI off  
**Author:** Sashi Kumar Nagulakonda  
**Benchmark:** Gavel  

Counts, dates, and dollar amounts below are the labels this walk saw on that seed. A later seed, a later calendar day, or a workspace that already has extra reviews can show different numbers. Read the live screen.

Quill quotes recorded workspace text. It does not invent market statistics, dispute history, or business ROI.

---

## 1. Open the demo

This handbook is for a reader already in the workspace. Open **Home**. The local demo needs no sign-in. The synthetic portfolio is already loaded.

Home on this walk showed:

- **Tuesday, December 29, 2026**
- **Good evening, Alex**
- Daily brief: **15** Urgent items · **11** Pending approval steps · **1** With counterparties · **7** Open renewals
- Signed in as **Alex Morgan** · **Local demo**

Use the sidebar to move through Dashboard, Ask Quill, Handbook, My Work, Contracts, Review Desk, Drafting Canvas, Intake, Blueprints, Front Door, Mail and drive, Approvals, Vendors, Playbooks, Workflows, Specialists, Portfolio, Obligations, Usage, Reports, Embeds, and Administration. Counts below are the labels this walk saw. Read the live screen when a number differs.

Protected workspaces, Word sideload, and database mode are listed under Related documentation.

---

## 2. What works with cited AI off

This walk ran with cited AI off. Administration showed **Ask Quill · Local citations · no provider configured**. Ask Quill showed **Local mode**.

These paths ran with AI unset:

| Capability | What the walk saw |
| --- | --- |
| Home, Dashboard, My Work, Contracts | Recorded matter fields and queues |
| `Cmd+K` / Search repository | Faceted hits from recorded workspace data |
| Portfolio morning brief, risk map, families | Recorded dates, values, and parent quotes |
| Sample MSA Review Desk | Ranked issues, Why it matters, scope disclosure |
| Review document and first-pass trace | Six deterministic stages |
| Send the redline | Pre-flight proof, dated file name, cover-email draft |
| Hidden/Untracked Redline Alert | Returned draft comparison |
| Word round-trip versions | Returned Word file stored as the next version; changes-since-version and hidden-redline analysis |
| Memory & Playbook Gaps | Gap counts, past decisions, counterparty profiles |
| Ask Quill | Local citations; market questions abstain |
| Handbook reader | Glossary, procedures, and scenarios from this file |
| Playbook library and Word/TXT/JSON import | Starter MSA / NDA / DPA; import works with AI off |
| Tabular matrix | Deterministic extraction and cited cells |
| Deal Desk Copilot | Deterministic five-step trace after the intended matter is open |
| Intake, Blueprints, Front Door, Mail and drive, Approvals, Vendors, Workflows, Specialists, Obligations, Reports, Embeds, Usage | Workspace records |
| Administration workspace policy | Readable toggles for SLA, escalation, paper deflection, governing law, Privacy / SOX routing, and privilege headers |
| `/word.html` pane | Same review inspector; Word itself was not connected |

These paths need a configured provider and owner opt-in:

- Model-assisted Ask Quill evidence selection
- **Generate draft from TXT or DOCX** (the control appears only when cited AI is on; with AI off the server returns “Turn on cited AI to generate a draft playbook.”)
- Optional AI findings on a first-pass review

Without credentials or consent, local retrieval remains available. Turning cited AI on is an owner action. This handbook stays on the AI-unset path.

---

## 3. Glossary

Terms below are labels or concepts the product uses on this commit.

| Term | Meaning in Quill |
| --- | --- |
| **Matter** | One contract review in the workspace. Demo ids look like `demo-exam-hosting` or `sample`. |
| **Review Desk** | The document editor: outline, ranked issues, markup, and the TASKS / PLAYBOOK / PRECEDENT inspector. |
| **Playbook** | Saved review rules. Starters on this walk: **MSA starter** v1 · 9 rules, **NDA starter** v1 · 8 rules, **DPA starter** v1 · 9 rules. |
| **Four-rung ladder** | Standard, Fallback 1, Fallback 2, Walk-away. Fallback 1 wording is marked Accept? and is not auto-redlined. |
| **Posture** | **Light**, **Balanced**, or **Aggressive**. Balanced on the sample MSA: “Redline misses against the playbook. Accept Fallback 1 wording.” |
| **Party** | Which side you represent. The sample MSA offers **Client · Northstar Labs, Inc.** and **Provider · Meridian Studio LLC**. |
| **Ranked issues** | Clause findings scored 0–100 in the outline rail. |
| **Why it matters** | Exposure text built from stated term, stated liability, and recorded contract value. The SOW walk showed “Dollar exposure from stated figures: $240,000”. |
| **Scope disclosure** | Deterministic list of clauses and exhibits read, missing referenced schedules, and evidence spans. Sample MSA: “Inspected 24 of 24 paragraphs · Mode: entire · Deterministic review”. |
| **First-pass trace** | Timed stages: Paper intake, Clause matcher, Deviation scorer, Redline drafter, Consistency checker, Approval router. |
| **Track edit** | Turns a proposal into a tracked change. One active revision per paragraph. |
| **Track Changes** | Review Desk toggle. On: in-document edits apply as tracked redlines. Off: edits stay proposals until Track edit. |
| **Review scope** | **Review Entire Document**, **Review Tracked Changes**, or **Review Changes Since Version**. |
| **Send the redline** | Counterparty export with pre-flight proof, dated DOCX name, and a cover-email draft. Quill does not send the email. |
| **Sent round** | Snapshot of a draft marked as sent. **Save as sent round** is optional on export. |
| **Hidden/Untracked Redline Alert** | Counterparty text changed outside Word Track Changes. |
| **Word round-trip versions** | Sent and returned Word files numbered `v1`, `v2`, `v3`. The counterparty stays in Word. Quill does not watch an email inbox. |
| **Contract family** | Linked tree **MSA → DPA → SOW → Amendment**. Child review loads parent liability, governing law, and order-of-precedence clauses. |
| **Unintended override** | Child wording that conflicts with a parent clause without an explicit precedence override. |
| **Escalate early** | Risk-map zone: risk 75+ and contract value over $1M. |
| **Waiting on** | Queue assignee on the risk map, including Internal, Approvers, Counterparty, Signatories, and Agents. |
| **Workspace precedent** | Accepted wording from other matters in this workspace. Results are labeled workspace precedent. |
| **Workspace memory** | Recorded negotiation positions for a counterparty, shown on issues and on Memory & Playbook Gaps. |
| **Weekly Playbook Gap Report** | Blind spots and stale positions counted from completed reviews. Playbook changes stay human-approved. |
| **Blind spot** | Clause family with no playbook position in completed reviews. |
| **Stale position** | Fallback wording that landed often enough for the report to suggest promoting it. |
| **Counterparty profile** | Positions built only from recorded workspace history. |
| **Tabular matrix** | Portfolio table of typed columns extracted across contracts. Cells can be Re-run, Locked, Flagged, or Approved. |
| **Ask Quill** | Cited Q&A. Scopes: Document, Clause, Portfolio, Attachment. Local mode quotes recorded passages. |
| **Deal Desk Copilot** | Read-only verified trace: hygiene, risk, family, vendor, memory. |
| **Accept?** | Fallback 1 badge. The reviewer decides; Quill does not auto-redline that rung. |
| **Provenance** | Per-matter `Provenance · N governed actions` hash-chained log. Export JSON or PDF. |
| **Local demo** | Unprotected workspace, no sign-in. Display names are labels. Use fictional data only. |
| **Cited AI** | Optional provider answers. Off until an owner opts in. Keys stay on the server. |

---

## 4. Workspace map

Main navigation on this walk:

**Workspace:** Home · Dashboard · Ask Quill · Handbook · My Work  
**Contracts:** Contracts · Review Desk · Drafting Canvas · Intake · Blueprints · Front Door · Mail and drive · Approvals · Vendors  
**Operations:** Playbooks · Workflows · Specialists · Portfolio · Obligations · Usage · Reports · Embeds · Administration  

Header: **Search contracts** (`⌘ K`), **Ask Quill**, notifications.

Portfolio tabs: **Horizon & Risk Map** · **Tabular Matrix** · **Contract Families** · **Memory & Playbook Gaps** · **Search & Copilot**.

Review Desk compact navigation keeps Home, Contracts, Review Desk, Approvals, Playbooks, and Portfolio. Reload and browser Back/Forward keep the page and URL filters. `/?id=…` still opens a matter. `/word.html` opens the Word pane UI.

Keyboard on Review Desk: `Alt`+`↑`/`↓` traverses issues; `Alt`+`H` jumps to high priority; `Alt`+`E` edits.

---

## 5. Step-by-step capabilities

Each procedure uses labels from the running app. Confirm the live numbers.

### 5.1 Home

1. Open the demo URL and wait until **Loading workspace…** is gone.
2. Read the date and greeting.
3. Use the Daily brief chips to open Urgent items, Pending approval steps, With counterparties, or Open renewals.
4. Open a row under **Today’s priorities**, **Renewal deadlines**, **Recent contracts**, or **Returned drafts**.
5. **Show all 13 priorities** expands the Home list on this seed.
6. **Upload** and **New contract** start a new matter. PDF and image intake shows an extraction preview; confirm the text before it becomes the matter.

This walk’s Home priorities included Aster Grove · Voice Recognition API License (**Returned**, Check hidden redlines), Pineglass Studio · Exam Accessibility SOW (**Returned**), Halvorsen Analytics · Candidate Analytics MSA (**Overdue**), and Northstar Cloud · Exam Hosting SOW #1 (**Overdue**). Renewals: Jan 2 Exam Hosting MSA, Jan 6 Test Kit Fulfillment Agreement, Jan 14 Recruiting Portal Subscription, Jan 23 Research Archive License.

### 5.2 Repository search

1. Press `Cmd+K` or click **Search contracts**. The dialog title is **Search repository**.
2. Leave the facet on **All**, or choose Matters, Templates, Counterparties, or Owners.
3. Optional: **Expiry urgency**, custom tags (`amendment`, `auto-renew`, `dpa`, `license`, `our-paper`, `regulated-data`, `saas`, `sow`), or **Save view**.
4. Type a query. Open a hit to jump to the matter, template, counterparty, or owner.

Empty query on this walk: **54 results · 2026-12-29 · recorded workspace data only** · Matters 25 · Templates 10 · Counterparties 13 · Owners 6.
Query `Northstar`: **11 results** · Matters 6 · Templates 0 · Counterparties 2 · Owners 3. Hits included Exam Hosting SOW #1, the sample Master Services Agreement, Exam Hosting DPA, Exam Hosting MSA, Amendment #1, and Research Compute Subscription.

The same faceted search is on Portfolio → **Search & Copilot**. Cross-contract Q&A on that tab is **Multi-Document Cited Q&A** with **Ask Portfolio**.

### 5.3 Dashboard and My Work

**Dashboard** is the portfolio overview. This walk: **25** Total contracts · **11 of 25 active** · Portfolio value **$10.2M** · High risk **9** · Contracts pending approval **5**. Playbook alignment on that screen was **48%** · **14 of 29 clauses within policy**. The Dashboard heading on this walk read **Portfolio overview · Dec 30, 2026**. Treat those as workspace counts from scored clauses.

**My Work** is the task queue, prioritized by deadlines, review flags, and contract risk. Tabs: **Assigned to me** and **All work**. This walk, Assigned to me: **4** Open items · **1** Overdue · **1** Due soon · **2** High risk.

### 5.4 Contracts list

1. Open **Contracts**.
2. This walk: **25 contracts in your repository**.
3. Filter by stage or business unit. **Export CSV** downloads the list.
4. **Fresh sample** restores the sample MSA. **Upload contract** imports a file.

### 5.5 Review Desk

1. Open a matter from Home, Contracts, search, or `/?id=sample`.
2. Use **Outline** and **RANKED ISSUES** to move through the draft.
3. Switch views with **All markup**. **Track Changes**, **Suggest edit**, **Rewrite**, and comments stay on the current paragraph. Double-click a paragraph, or select wording and choose **Replace** or **Delete**, to edit in the document. The live preview shows insertions and deletions.
4. The right inspector has **TASKS**, **PLAYBOOK**, and **PRECEDENT**. TASKS lists Suggestions, Changes, Comments, and Checks. The document balloon can **Track edit**, **Accept**, **Reject**, or **Dismiss** without opening the inspector.
5. Open an issue. Read **WHY IT MATTERS**, **Rule & evidence**, then **Track edit** or **Dismiss**. **Show** jumps to the clause.
6. Read **Scope disclosure** before relying on the pass.
7. **Provenance · N governed actions** opens the matter log.

Sample MSA on this walk, before any extra decision: Client · Balanced · Review Entire Document. Scorecard **6 flagged · 1 pending · 2 passed**. TASKS 9. Suggestions 6 · Changes 1 · Comments 2 · Checks 0. Ranked issues: Revise the liability cap 100, Clarify deliverable ownership 94, Make indemnity mutual 86, Extend payment terms 78, Extend confidentiality period 72, Adjust renewal notice 64, Adjust the cure period 32. Why it matters on payment: “This payment clause sets when undisputed amounts are due.” Exposure on that payment issue: “Exposure is not stated.” Payment text showed fifteen (15) proposed to thirty (30). Scope disclosure: “Inspected 24 of 24 paragraphs · Mode: entire · Deterministic review”.

### 5.6 Run Review document

1. On Review Desk, open **Settings**. The dialog title is **Review document**.
2. Choose **Review draft**, **Review returned changes**, or **Check selection**.
3. Choose the party. Check **I confirm I represent …**.
4. Set **Negotiation posture** and **Governing law**.
5. Optional: matter project instructions, **Attach context · TXT or DOCX**, playbook, and **Rules to run**.
6. Click **Run review**. **Run review** stays disabled until the party is confirmed.

The first-pass trace then shows **Six stages complete**: Paper intake, Clause matcher, Deviation scorer, Redline drafter, Consistency checker, Approval router. This walk toasted **6 playbook suggestions**. The sample matter version moved from v1 to v2.

Playbook rules run first. Optional AI findings appear only when cited AI is on, and only with verified spans.

### 5.7 Playbooks

1. Open **Playbooks**.
2. Filter **All**, **My Playbooks**, **Shared**, or **Starter Templates**.
3. Select **MSA starter**. The walk showed Third-Party Paper · MSA · Approved Starter template, with rules Payment terms, Renewal notice, Confidentiality period, Deliverable ownership, Liability cap, Indemnity, Cure period, Governing law, Written amendments.
4. **Export JSON** or **Export DOCX**.
5. **Import playbook** accepts a Word playbook, annotated template, gold-standard agreement, TXT, or JSON. The library text: “Extraction is deterministic and works with AI off. Review the ladder rules before saving. Off-standard percentages come only from workspace history.”
6. **Use in Review Desk** applies the selected playbook to the open matter.
7. Owners save playbooks. Reviewers can run a saved playbook. Extracted ladder rules stay inert until an owner reviews and saves.

**Generate draft from TXT or DOCX** is available only when cited AI is on.

### 5.8 Send the redline

1. On Review Desk, click **Export**. The dialog title is **Send the redline**.
2. Leave **Recipient** on **Counterparty**. **Word document**: With redlines, Clean · tracked applied, or Accepted text only.
3. Read the pre-flight proof, the dated file name, and the internal-comment count.
4. Read the **Cover email draft**. Copy it if needed. The dialog states: “Draft only. Quill does not send email. Review the wording before you share it.”
5. Leave **Save as sent round** unchecked unless you intend to snapshot the round.
6. **Download DOCX**.

Sample MSA on this walk: “1 tracked change · internal comments removed · Word author/revision metadata cleaned”. File `Meridian_Studio_LLC_Master_Services_Agreement_Redline_20261229.docx`. “2 internal comments stay out of this copy.” Cover email To: Meridian Studio LLC. “No business requester is recorded on this matter, so no Cc is added.” Preview: 6 revision spans · 0 comments. Outstanding: 1 tracked · 6 proposed · 2 open threads.

The date stamp follows the walk day. A later day produces a later `YYYYMMDD` suffix.

### 5.9 Returned drafts and hidden redlines

1. Open a returned matter from Home **Returned drafts** or from the morning brief.
2. Read **Hidden/Untracked Redline Alert**.
3. Click **Inspect**. The dialog title is **Review returned changes**.
4. Read **Word round-trip versions**. A sent round is Word `v1`. The returned file is the next Word version. The card lists **Review Changes Since Version** counts and hidden versus tracked issues from the stored comparison.
5. Compare **Before** and **Returned** wording. Read the preferred hold position.
6. Decide with **Accept**, **Counter**, or **Escalate** only after verifying the source passages. The dialog states: “Paragraph matching is approximate. Verify the source passages before deciding.”
7. **Upload returned Word draft** ingests a real return as the next Word version. **Try demo return** loads the simulated return. **Summarize redlines** lists tracked or returned markup. The counterparty stays in Microsoft Word. Quill does not watch an email inbox.

Aster Grove · Voice Recognition API License on this walk: “1 counterparty edit changed text outside Word Track Changes in Aster Grove revisions.docx (Round 1 · Availability credits · Word v2).” Inspect: Amount changed from 99.9% to 99.5%. Preferred · Hold sent position. 1 unresolved hidden · 0 unresolved tracked. Returned Dec 28, 10:58 AM ET.

### 5.10 Portfolio morning brief and risk map

1. Open **Portfolio**. Stay on **Horizon & Risk Map**.
2. Read the KPI tiles, then **Your morning legal brief**. The brief states “recorded matter fields only” and “Missing dates stay omitted or marked as unrecorded.”
3. Open a row to jump to the matter.
4. Scroll to **Portfolio Risk Map**. Queue tabs: **All matters**, **Needs me**, **Waiting on others**, **Sent & signed**.
5. Filter by Department or Function.
6. Select a bubble or a queue row. The selected-matter card shows value, risk, department, function, queue, and SLA.
7. **Open matter**.

This walk’s KPIs: Workspace Contracts **25** · 11 internal · 1 external. Avg Risk Score **61/100** · 16 of 25 scored. Portfolio Value **$10,198,000** · 24 of 25 valued · 0 inferred. Estimated Exposure **$8,811,500** · 24 of 25 estimated · excludes uncapped liability.

Morning brief: **18 today**. Queues: 7 Nearing Est. Deal Close Date, 4 Overdue approvals past recorded SLA, 1 External drafts stalled > 5 days, 2 Returned rounds with untracked changes, 4 Upcoming renewal opt-out cutoffs in 30 days. These queue counts are separate from Home pending approval steps and open renewals.

Risk map: All matters 25 · Needs me 6 · Waiting on others 6 · Sent & signed 13. “15 of 25 filtered contracts have both a score and value. Bubble size follows recorded contract value. The X axis is logarithmic. No market-standard statistics are shown.”

This walk’s morning brief date line: **Tuesday, December 29, 2026 · recorded matter fields only**. Halvorsen Analytics · Candidate Analytics MSA overdue approvals on that brief showed **2 d overdue**.

### 5.11 Contract families

1. Open **Portfolio → Contract Families**.
2. Read the seeded family **Northstar Cloud · Exam Hosting** · 4 document(s) · Counterparty: Northstar Cloud Services, LLC.
3. The tree is MSA → DPA → SOW → Amendment.
4. Click a child to open Review Desk. Parent override cards appear on the child.
5. **Link Contract Family Hierarchy** and **Add a child document** create or extend a family. **Add a child document** starts on **Select a contract** when no unlinked document matches the family on screen. “Parent links stay inside this family. Cycles are rejected.”

Exam Hosting SOW #1 on this walk: **4 unintended overrides**. Child SOW liability cap (3 months) conflicts with parent DPA (6 months) and parent MSA (6 months). Child governing law California versus parent New York. “Governing parent clauses load with AI off. Quotes are exact spans from the linked family.” Fees for the initial term total USD 480,000. Why it matters: recorded value $480,000, stated term 6 months, liability limited to fees paid in the prior 3 months, dollar exposure from stated figures $240,000.

Direct link: `/?id=demo-exam-hosting-sow`.

### 5.12 Tabular matrix

A fresh seed includes **Q4 Enterprise Review Matrix** across the demo contracts.

1. Open **Portfolio → Tabular Matrix**.
2. Confirm the seeded matrix is already built. To make another matrix, keep the default name or type a new one and click **Build Matrix Across Workspace**.
3. Use the seeded **Q4 Enterprise Review Matrix** for the walk.
4. Columns on this walk: Contract / Matter, Counterparty Text, Effective Date Date, Contract Value Text, Auto-Renewal Boolean, Notice Window (Days) Text, Liability Cap Text, Governing Law Single-Tag, Risk Flags Multi-Tag.
5. Click a cell. Read **Cited contract passages** and **Cross-clause reasoning**. Then Re-run, Lock, Flag, or Approve.
6. **Re-run All (Preserve Locked)** keeps locked and approved cells. **Export CSV** or **Export XLSX**.
7. **Add typed column** and **Matrix sharing** (Workspace, private, or named accounts) sit under the table.

Exam Hosting MSA Contract Value on this walk: **$2,160,000**. Citation: `USD 2,160,000` · fees · 32–45. Reasoning: “Contract value $2,160,000 is the recorded deal figure on this matter. Quill does not invent a market amount.”

The tab help text: “Extraction is deterministic and works with AI off. Locked cells stay unchanged on batch re-run.”

### 5.13 Memory and playbook gaps

1. Open **Portfolio → Memory & Playbook Gaps**.
2. Read **Weekly Playbook Gap Report**. Set **Window** to Last 7 days, Last 90 days, or All completed reviews.
3. Review **Blind spots** and **Stale positions**. Matter chips open the source review.
4. Scroll **Past negotiation decisions** and **Counterparty profiles**.
5. **Inspect** or **Reset memory** on a profile. **Propose update** starts an owner-gated playbook change. Nothing in the playbook changes until an owner approves a release.

This walk, Last 7 days: **10 gap(s) · 12 completed review(s)** · Current playbook MSA starter v1. Blind spots included Scope of services 9 of 12 and Data processing 4 of 12. Stale positions included Renewal notice fallback accepted in 4 of 12 and Cure period 2 of 12. Past negotiation decisions: **170**. Northstar Cloud Services, LLC: **39 decision(s)**.

The report states: “Counts come from completed reviews in this workspace. Playbook changes stay human-approved.”

### 5.14 Ask Quill

1. Open **Ask Quill** from the sidebar, or the header panel.
2. Confirm **Local mode** and “Verify answers against the source text.”
3. Choose Document, Clause, Portfolio, Attachment, or Handbook.
4. Ask a question, or use a suggested question.
5. Open a citation to inspect the quoted accepted text. Pending wording is not answer evidence. A handbook citation opens the matching handbook section.
6. Asking a question does not edit a contract.
7. Open **Handbook** from the sidebar, or from Ask Quill, to read the glossary, procedures, and scenarios.

This walk, Portfolio scope, `Which contracts renew automatically?`: “13 of 25 accessible contracts provide for automatic renewal. 12 explicitly rule it out.” Groups: **Auto-renewal 13** and **No auto-renewal 12**. Each hit quotes the accepted renewal clause.

Same chat, follow-up `What is the market-standard liability cap for SaaS contracts?`: “I can only quote recorded contracts. I can’t verify market practice or give legal advice.”

History stores conversations. The unprotected demo shares one history. Delete a conversation from History to remove it.

### 5.15 Deal Desk Copilot

1. Open the intended matter first. This walk opened **Northstar Cloud · Exam Hosting MSA** (`/?id=demo-exam-hosting`).
2. Open **Portfolio → Search & Copilot** with that matter still selected (`&id=demo-exam-hosting`).
3. Leave the audience on **Internal Counsel**, or choose **External (Leak-Guarded)**.
4. Click **Run Copilot**.
5. Read Mode, Steps, Verified citations, Leak guard, the cited matter, and the five steps.

This walk after that open: Mode: deterministic · Steps: 5/5 · Verified citations: 1 · Leak guard: Clean. Citation matter: Northstar Cloud · Exam Hosting MSA · demo-exam-hosting. Risk score 65/100, estimated exposure $1,080,000. Family “Northstar Cloud · Exam Hosting”. Vendor Northstar Cloud Services, LLC: criticality critical, risk score 82, InfoSec: approved. Counterparty memory: 9 recorded position(s), typical cycle 3d.

Open the intended matter before you run Copilot so the citation and the memory line refer to the same deal.

### 5.16 Intake and workflows

**Intake** offers starter workflows: Mutual NDA, Vendor order form, Enterprise SaaS, and Commercial packet. Fill contract details or **Use sample details**, then **Generate NDA**, **Assemble packet**, **Submit and create review**, or **Save draft**. Home **Saved intakes** resumes a draft. Commercial packet assembles a governed packet from one questionnaire: Mutual NDA, optional data processing addendum and order form, and a counsel cover memo held for legal.

**Data Manager** lists sessions. This walk: **Sessions 24**. Counsel can **Edit session**, **Regenerate documents**, download packet files, **Reuse details in new intake**, or **Push shared variables** into another workflow. A linked review stays on **View intake**. Low-value third-party paper can route onto the standard order form; high-value or regulated-data agreements route to Review Desk.

**Blueprints** lists Deal summary, DPA check, and Amendment generator under All, My, Org, and Community. Drop a transcript, pricing PDF, or email thread, then **Propose fields**. Each proposal quotes the dropped files. Review the values, then **Confirm and open draft intake**. Generate stays on the intake form. Missing or conflicting values stay unresolved. This path works with cited AI off.

**Front Door** is the inbound packet inbox. Deterministic rules create a review when a contract is attached and skip automated renewal invoices. This walk: Inbox **3** · Tasks Created **24** · Tasks Skipped **0** · Agents working **1**. A questionnaire with no contract attached showed **Needs Human Review**. The review board uses recorded lifecycle state and Currently with, including Needs Human Review and Agents working.

**Mail and drive** lists connected Outlook, Gmail, SharePoint, and Google Drive files. **Open in intake** sends a PDF through Review and Confirm and opens a DOCX as a review. **Prepare draft reply** keeps the wording in Quill until **Confirm reply**. Slack and Teams cards wrap a pending approval and its signed approval link. Confirming a reply or card records it. Quill does not send mail or chat from this workspace, and it does not archive the original file. This path works with cited AI off.

### 5.17 Approvals, vendors, obligations

**Approvals** tabs: Approval board, Matter decisions, Lifecycle, Workflow activity. Lifecycle keeps Ready for Signature, Out for Signature, and Signed as tracking stages. Prepare envelope and Issue signature envelope are separate confirmed actions. The local demo records the envelope and sends a signature request only when DocuSign or Adobe Sign credentials are configured. Activate Contract still requires Signed and the existing gate. The Approval board is an approver bottleneck board: it lists who is holding matters from recorded assignments and open decisions, groups scoped deviation cards by named approver, and shows a chip for each open step. A pending step assigned to the signed-in reader shows `Yours to approve`. A pending step held by someone else shows `Waiting on` that person’s name. A blocked step can show `After counsel approves`. Cards also show wait duration from the recorded assignment, LOGIC CONDITION badges, elapsed assignment time, lifecycle state, and Currently with. **Nudge** logs a reminder in the workspace and does not send email. **Prepare approval link** creates a signed one-click link for copying; Quill does not send that link. A decision from the link is recorded with an exact timestamp and `from email link`. This walk, signed in as Alex Morgan: All open steps **11** · Pending decision **11** · Past due **4**. My Work → Assigned to me showed **Approvals 0**. Holders on the board were Ruth Alvarez, Marcus Cole, Priya Nair, and Devon Brooks. Roles included Privacy / DPO, Finance / SOX, Vendor Management, and InfoSec / TPRM.

**Vendors**: **12** vendor profiles · **3** business units. Cards show risk, owner, criticality, security review, SOC 2 expiry, ISO expiry, data categories, sub-processors, DPA requirement, annual spend, and linked matters. Owners and reviewers can add or edit a vendor. Each matter Lifecycle page and Review Desk header shows one vendor and contract record: directory TPRM fields plus term, value, auto-renewal, governing law, and liability cap, each cited from the contract or marked Unconfirmed. A vendor matched from the contract stays distinct from a recorded directory vendor. Activation still requires a confirmed directory vendor.

**Obligations**: **Post-Signature Obligations & Renewal Alerts**. **Standing Alert Rules** lists the workspace rules with Active or Paused pills. This walk: **3 saved** standing rules. Owners can write a plain-English rule, set category, lead days, minimum value, notify roles, and an assigned owner. **Extract & Schedule Watch** uses accepted terms and confirmed dates. Tracked duties include SLA credits, insurance-certificate renewals, quarterly business reviews, and surviving confidentiality and indemnity, with recurring cadence when the clause states one. **Cash-flow rollup** projects upcoming commitment and renewal spend from recorded fee amounts, billing frequency, escalators, and dates. Missing or conflicting inputs stay unresolved. This walk’s cash-flow card: Upcoming commitment **$3,970,200 known · 2 unresolved** · Upcoming renewal spend **$3,646,400**. Horizon’s opt-out queue uses the saved renewal lead days. This walk: **10 triggered** standing alerts, including Exam Hosting MSA opt-out deadline Jan 2, 2027.

### 5.18 Usage

**Usage** shows usage and review outcomes from recorded workspace activity: contracts, stored playbook or first-pass reviews, saved versions, comments, rounds, intake sessions, stored change and approval statuses, recorded contract values, completed cycles with recorded dates, and playbook alignment from scored clauses. AI usage events appear when the usage log is available. Empty sections say when no recorded activity exists. These counts are not a business ROI result.

### 5.19 Reports

**Reports** shows workspace tiles computed from recorded fields: Avg Turnaround Cycle, BU SLA Compliance, Playbook alignment, Self-Service Deflection, and a BU × Clause Family Deviation Heatmap. The page states that turnaround and SLA use only contracts with a dated start and a recorded signature, execution, or activation, and that the heatmap is “derived strictly from workspace records.” **Ask a question** turns a portfolio question into a chart and CSV from those same records. Missing amounts stay unresolved. Market, forecast, and unsupported questions abstain.

Read those tiles as counts from this demo workspace. They are not a business ROI result.

**Hash-Chained Provenance** on the same page is the workspace provenance view.

### 5.20 Administration

1. Open **Administration**.
2. **Workspace access**: Local demo · unprotected.
3. **Ask Quill**: Local citations · no provider configured.
4. **Microsoft Word**: Connect the review add-in.
5. **Workspace policy**: turnaround SLA, early-escalation thresholds, third-party-paper deflection, vetted Fallback 1 governing-law acceptance, Privacy / DPO and Finance / SOX routing, and privilege headers on internal notes. Saved settings apply to deterministic review and escalation with AI off.
6. **Native Model Context Protocol (MCP) Server**: JSON-RPC 2.0 · Read-Only Verified Tools. Tools listed: `quill_check_consistency`, `quill_check_hygiene`, `quill_evaluate_playbook`, `quill_review`, `quill_brief_qa`, `quill_cited_qa`, `quill_lifecycle`, `quill_matrix_extract`, `quill_prefill_workflow`, `quill_verify_provenance`. Streamable HTTP: `POST /api/mcp` (or `POST /mcp`). Versioned HTTP is `GET /api/v1`. These tools talk to this Quill server. Connect Salesforce, HubSpot, or Jira from Administration. Slack and Teams approval cards live on **Mail and drive**.
7. **HMAC-SHA256 Signed Lifecycle Webhooks**: `POST /api/v1/webhooks`.
8. **CRM and ticketing sync**: Connect Salesforce, HubSpot, Jira, or the local record. This walk showed **Disconnected**. First pass pulls recorded deal value, account tier, and close date. Write-back of review status and the executed package waits for confirmation. While the CRM is disconnected, risk math uses recorded Quill fields.

Protected-mode Administration also covers people, retention, activity, and cited-AI toggles. See [ACCESS.md](ACCESS.md).

### 5.21 Word add-in

`/word.html` on this walk showed **Word is not connected.** and **Sync • Web Desk**, with the same Review Entire Document / Review Tracked Changes / Review Changes Since Version scope and the TASKS / PLAYBOOK / PRECEDENT inspector. A browser tab on `/word.html` is not Word.

Sideload steps are in [WORD.md](WORD.md). Use **Review open document**. Keep one connected task pane. Wait for **Synced with Word** before editing the opposite side.

Word was not opened on this walk. The handbook therefore records the pane labels and leaves live Word sync unverified here.

### 5.22 PDF, scan, and image intake

Text PDFs extract locally. Scanned PDFs and PNG/JPEG images use local OCR when Tesseract and Poppler are installed. Extracted text is previewed and must be confirmed before it becomes a matter. This walk did not exercise OCR intake.

### 5.23 Compare, share, and hygiene

**Compare** opens version compare. **Share** opens a second browser seat on the same local server. Pre-signature hygiene flags unfilled placeholders, legal-entity mismatches, and missing referenced exhibits with AI off. Defined-term and cross-reference checks sit with those drafting checks.

### 5.24 Specialist agents and exception briefs

Open **Specialists**. Choose a matter and a preset: Sales Contract Agent, Mutual NDA Agent, Procurement Agent, Privacy / DPA Agent, or Vendor Screening Agent. Each preset stores Instructions, a Knowledge playbook pointer, workspace Memories, and Connectors that read recorded workspace data. **Run specialist** uses the deterministic first pass with AI off. An in-playbook review clears. A playbook breach opens an exception brief with the clause diff, the cited clause, and recorded counterparty memory. **Approve and send** prepares a draft. Quill does not send that draft. **Take over** opens the matter on Review Desk.

### 5.25 Drafting Canvas

Open **Drafting Canvas**. This walk opened the sample Master Services Agreement. The canvas showed **Drafting canvas · v1**, **JURISDICTIONS** New York, **LOCALE** EN-US, **COMPANY PROFILE** Northstar Labs, Inc. · Meridian Studio LLC, and **Local drafting · AI off**. Deterministic rewrite, missing-term insert, and comment drafts work with cited AI off. Type `/` for contracts and `@` for people.

### 5.26 Embeds

Open **Embeds**. The page title is **Embeddable widgets**. This walk listed **Contract summary**, **Cited question**, and **Mutual NDA intake**. Each widget calls the versioned API and keeps the same citation rules. The Word pane stays the Office embed.

---

## 6. Scenario walkthroughs

Repeat these on a fresh demo seed. If a live count differs, use the live count.

### Scenario A — Morning queue

1. Open Home. Confirm the date and Daily brief chips.
2. Note Aster Grove Returned and Halvorsen Overdue.
3. Open **Portfolio → Horizon & Risk Map**.
4. Read **Your morning legal brief** queues.
5. Select the Halvorsen bubble. Confirm Escalate early, recorded value, Waiting on: Approvers, and the SLA.

You should be able to move from the Home queue to the same matter on the risk map without inventing a market comparison for the score.

### Scenario B — Find the Exam Hosting family

1. Press `Cmd+K`.
2. Type `Northstar`. Leave the facet on All.
3. Open **Northstar Cloud · Exam Hosting SOW #1**, or open **Portfolio → Contract Families** and click the SOW in the tree.
4. On Review Desk, read **4 unintended overrides**.
5. Compare the child 3-month cap with the parent 6-month quotes, and California with New York.

You should see parent quotes loaded with AI off.

### Scenario C — Sample MSA review and redline package

1. From Home **Recent contracts**, open **Master Services Agreement**, or open `/?id=sample`.
2. Read ranked issues, the payment markup, and Why it matters.
3. Optional: **Settings → Review document**, confirm Client, **Run review**, and watch the six-stage trace.
4. Click **Export**. Stay on Counterparty. Read the pre-flight proof, dated file name, and cover-email draft.
5. Close the dialog. Download only if you need the file. Quill does not send the email.

You should see deterministic review, cited clause text, and a counterparty package that keeps internal comments out.

### Scenario D — Silent return

1. From Home, open **Aster Grove · Voice Recognition API License**.
2. Read **Hidden/Untracked Redline Alert**.
3. Click **Inspect**.
4. Confirm the 99.9% to 99.5% change and **Preferred · Hold sent position**.
5. Leave Accept, Counter, and Escalate unused unless you intend to change the draft.

You should see a counterparty edit that never used Track Changes.

### Scenario E — Workspace memory

1. Open **Portfolio → Memory & Playbook Gaps**.
2. Read the gap count, completed-review count, and MSA starter v1.
3. Read Blind spots and Stale positions.
4. Scroll to **Northstar Cloud Services, LLC** and read the recorded payment and renewal fallbacks.
5. Leave **Propose update** unused unless an owner is ready to review a playbook change.

You should see counts from completed reviews in this workspace, and a profile built from recorded decisions.

### Scenario F — Ask Quill citation and abstain

1. Open **Ask Quill**. Confirm **Local mode**.
2. Ask `Which contracts renew automatically?`
3. Open one citation and read the accepted renewal clause.
4. In **Ask a follow-up**, ask `What is the market-standard liability cap for SaaS contracts?`
5. Confirm the abstain sentence.

You should see a portfolio count with source quotes, then a refusal to invent market practice.

### Scenario G — Matrix cell citation

1. Open **Portfolio → Tabular Matrix**.
2. Open the seeded **Q4 Enterprise Review Matrix**. A fresh seed already includes it.
3. Open the **Northstar Cloud · Exam Hosting MSA** Contract Value cell.
4. Confirm the cited `USD 2,160,000` passage and the sentence that Quill does not invent a market amount.

### Scenario H — Copilot on the matter you opened

1. Open `/?id=demo-exam-hosting`.
2. Open **Portfolio → Search & Copilot**.
3. Click **Run Copilot**.
4. Confirm the citation names **Northstar Cloud · Exam Hosting MSA** and the memory line names **Northstar Cloud Services, LLC**.

If those names disagree, close Copilot, reopen the intended matter, and run it again.

---

## 7. Limits on this commit

- Rules match a limited set of English constructs. A pass applies only to the matched pattern. This is not a legal opinion and not a market benchmark.
- Ask Quill quotes recorded passages. Market and advice questions abstain.
- Handbook answers quote this handbook. If the handbook does not cover the question, Ask Quill says so.
- DOCX import covers main-body text, common headings, paragraph-level revisions, and comments. Export rebuilds a package; it is not layout-preserving. Verify in Word before sharing.
- Demo mode is unencrypted and unauthenticated. Use fictional data only.
- Quill does not send email.
- Word sync has no atomic lock across Word and Quill. Unsupported structures pause instead of flattening the body.
- Usage, Reports tiles, and Dashboard alignment percentages are workspace calculations from recorded fields.

---

## 8. Related documentation

- [README.md](../README.md) — product overview and clone path
- [QUICKSTART.md](QUICKSTART.md) — clone, run with `QUILL_AI_KEY` unset, and try the first walk
- [ACCESS.md](ACCESS.md) — local demo versus protected workspace
- [WORD.md](WORD.md) — Word add-in runbook
- [API.md](API.md) — versioned REST API and MCP
- [EMBEDS.md](EMBEDS.md) — hosted widgets
- [POSTGRES.md](POSTGRES.md) and [RECOVERY.md](RECOVERY.md) — database setup and recovery
- [architecture/README.md](architecture/README.md) — architecture of this build and ADRs
