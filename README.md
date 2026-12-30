# Quill

Contract review and redlining for the browser and Microsoft Word.

**Author:** Sashi Kumar Nagulakonda  
**Benchmark:** Gavel  
**Repository:** https://github.com/cognitive-builder/quill

Quill helps legal and commercial teams inspect a draft, apply playbook-driven proposals, collaborate on tracked changes and comments, and export a controlled redline—locally, with an optional Word task pane that syncs the open document. Gavel is the contract-review benchmark: Quill aims for equivalent review capability and a clearer local workflow.

## Value

- **Review where work already happens.** Use the web desk for multi-reviewer sessions, or sideload the Word add-in to work against the live document.
- **Playbook with evidence.** A deterministic rules engine surfaces proposals tied to source text, rule identity, and rationale—not generative legal advice.
- **Controlled handoff.** Export counterparty, clean, accepted-text, or internal packages with explicit comment and proposal inclusion. Files download locally; nothing is emailed.
- **Round-aware workflow.** Mark a sent round, ingest a returned DOCX, and decide on untracked counterparty changes before the next pass.

## Features

| Area | What you get |
| --- | --- |
| Review desk | Sample MSA, outline navigation, proposal / tracked / clean / accepted views |
| Deal risk scoring | Extracts stated contract value, term, and liability terms. Why it matters shows dollar exposure only from those figures. Issues rank 0–100 in the clause rail beside a vertical risk minimap. Deal facts such as patient data can surface a missing health-data or DPA clause with a proposed insert. Scoring works with AI off and does not invent market-standard amounts |
| Pre-signature hygiene | Checks flags unfilled placeholders, legal-entity mismatches, and missing referenced exhibits with AI off |
| PDF and scan intake | Text PDFs extract locally. Scanned PDFs and PNG/JPEG images use local OCR when Tesseract and Poppler are installed. Extracted text is previewed and must be confirmed before it becomes a matter |
| Decisions | Track, accept, reject, dismiss; undo within the same saved revision; bulk apply for eligible filtered proposals |
| Collaboration | Paragraph and suggestion comments with Internal, Counterparty, or Word visibility; resolve / reopen; one active revision per paragraph |
| Contention | Concurrent proposal edits with owner comparison; rejected writes on stale revisions |
| Policy & rules | Which party you represent, Light / Balanced / Aggressive posture, governing-law preference, scoped selection checks, preferred/fallback wording, escalation and approval routing. Light avoids low-priority nitpicks. Aggressive pushes toward Standard using only the playbook and the contract. Fallback 1 wording is marked Accept? and is not auto-redlined unless workspace policy auto-accepts a vetted Fallback 1 governing law |
| Playbooks | Owner-authored MSA, NDA, and DPA starters plus custom rules with a four-rung ladder (Standard, Fallback 1, Fallback 2, Walk-away), approved wording, and named approvers. Existing preferred/fallback/unacceptable playbooks still load. Import a Word playbook, annotated template, gold-standard agreement, TXT, or JSON with AI off; extracted ladder rules stay inert until an owner reviews and saves. The library lists All, My Playbooks, Shared, Private, and Starter Templates with paper, contract type, owner, visibility, and last approved date. Shared playbooks are workspace-wide. Private playbooks stay with the saving account and owners. Export a playbook as DOCX or JSON with an internal privilege header. Generate a draft from TXT or DOCX when cited AI is on. Run all rules or one rule. Each review shows a compact scorecard of rules checked, rules that need changes, and Passed or Failed pills. Off-standard percentages come only from workspace history. Outcomes include Passed, Fallback acceptable, Flagged, Missing, and Needs review |
| Compare & export | Version compare; Counterparty (tracked-only by default), Clean, Accepted text only, Internal. Internal copies carry a privilege header. Counterparty copies do not. Send the redline shows a deterministic pre-flight proof (tracked-change count, internal comments removed, Word author/revision metadata cleaned), names the file `Counterparty_Agreement_Redline_YYYYMMDD.docx`, and drafts a diplomatic cover email. The business requester is Cc'd only when that fact is on the matter. Cover-email drafting works with AI off |
| Review scope | Review Entire Document, Review Tracked Changes, or Review Changes Since Version against a prior saved round, on the web desk and Word pane. Deterministic scope filtering works with AI off |
| Returns | Sent-round snapshots, returned Word intake as the next Word version (`v1` sent → `v2` returned), demo return for walkthroughs. Ingest runs Changes Since Version and Hidden/Untracked Redline analysis from the stored files. The counterparty stays in Word. Quill does not watch an email inbox; upload the DOCX they returned |
| Redlines | Summarize tracked or returned markup. Playbook review recommends Accept, Reject, or Revise. Uncovered redlines are listed with no automatic action. Missing playbook terms can be proposed as insertions. Clause rewrite stays a proposal. Comment drafts are labeled Internal, Client, or Counterparty; Internal text never enters a counterparty draft |
| Brief | Accepted-text Q&A and missing-term checks with citations. Optional cited AI answers stay off until enabled; local quotes remain the default |
| Projects | Matter projects keep standing instructions and deal-file attachments. Word and the web desk share the same project. First-pass findings can cite an attachment |
| Precedent | Compare a clause to wording this workspace already accepted. Results are labeled workspace precedent, never market |
| Tabular review | Portfolio matrix extracts Date, Boolean, Text, Single-Tag, and Multi-Tag columns across workspace contracts. Click a cell to inspect cited passages and cross-clause reasoning, then Re-run, Lock, Flag, or Approve. Locked and approved cells survive batch re-run. Export CSV or XLSX with an internal privilege header. Matrices can be workspace-visible, private to the creator and owners, or shared with named workspace accounts. Extraction works with AI off and does not invent market-standard statistics |
| Contract families | Portfolio trees link MSA → DPA → SOW → Amendment. Reviewing a child loads the governing parent’s liability, governing law, and order-of-precedence clauses and flags unintended overrides with exact citations. Hierarchy lookup works with AI off |
| Contract lifecycle | Matters move through Draft, Internal Review, Approval, Counterparty Review, Ready for Signature, Out for Signature, Signed, and Active, plus Cancelled, Terminated, and Expired. Cancel approval, Revoke signature state, and Redraft reverse the path. A Currently with badge shows Internal, External, or Agents. Activate Contract asks for confirmation before a signed matter becomes Active. Ready for Signature, Out for Signature, and Signed stay tracking stages. Prepare envelope and Issue signature envelope are separate confirmed actions. The local demo records the envelope and sends a signature request only when DocuSign or Adobe Sign credentials are configured. Activation still requires Signed and the existing gate. The lifecycle works with AI off |
| Clause-scoped approvals | Selecting Standard, Fallback 1, Fallback 2, or Walk-away on a playbook clause recalculates the required approval chain from the rung’s approver and recorded deal or vendor facts. Each stage shows a LOGIC CONDITION badge and elapsed time from the recorded assignment. Routing works with AI off and does not invent market statistics |
| Negotiation timeline | Review Desk, returned rounds, and the Lifecycle page show recorded versions, sent turns, returns, comments, approvals, and lifecycle moves for a matter. Cycle time is computed only from stored lifecycle timestamps. The timeline works with AI off and does not invent counterparty last-seen telemetry, predicted response times, or dispute history |
| Drafting canvas | Split-screen canvas for a matter: conversational copilot beside a clean or tracked document, Jurisdictions / EN-US / Company Profile chips, selection Ask AI, and Accept all / Reject all diff review. `/` inserts a contract and `@` inserts a person. Deterministic rewrite, missing-term insert, and comment drafts work with `QUILL_AI_KEY` unset. Cited AI drafting stays opt-in. Lifecycle state and Currently with badges stay visible |
| Portfolio risk map | Portfolio overview plots matters on a log-scale contract value by risk score bubble matrix. The shaded escalate-early zone is risk 75+ and value over $1M. Selecting a bubble shows value, risk, department, function, Waiting on, and SLA countdown from the matter record. Queue tabs are Needs me, Waiting on others, and Sent & signed, with Waiting on: Agents as a first-class assignee. The map works with AI off and does not invent market-standard statistics |
| Repository search | `Cmd+K` opens instant faceted search across All, Matters, Templates, Counterparties, and Owners, with saved views, custom tags, and expiry urgency filters from recorded dates. Cross-contract Q&A quotes recorded passages only. Search works with AI off. Unsupported questions abstain and never invent citations |
| Inspector | Review Desk and the Word pane share a TASKS, PLAYBOOK, and PRECEDENT inspector. Tasks keep the original suggestions, changes, comments, and checks. Playbook shows the active four-rung ladder and failure reason. Precedent shows verified accepted language from prior workspace deals. A rule that hits more than one span is grouped as Proposed change(s) [N], with Show, accept or reject, and regenerate. These inspector paths work with AI off |
| First pass | Review document collects party, posture, jurisdiction, context, and instructions. A timed six-stage trace (Paper intake, Clause matcher, Deviation scorer, Redline drafter, Consistency checker, Approval router) streams over the review channel while the original document stays readable. Every review summary includes a scope disclosure of clauses and exhibits read, missing referenced schedules, and evidence spans. The disclosure is deterministic with AI off. Playbook rules run first. Fallback 1 clauses show a blue Accept? badge, and matching clauses collapse into a playbook-match count. Optional AI findings appear only with verified spans and stay proposals until Track |
| Specialist agents | Sales Contract Agent, Mutual NDA Agent, Procurement Agent, Privacy / DPA Agent, and Vendor Screening Agent store instructions plus workspace knowledge, memory, and connector pointers. In-playbook reviews run the deterministic first pass. Playbook breaches open an exception brief with the clause diff and recorded counterparty memory. Approve and send prepares a draft. Take over opens the matter. The agents work with AI off and do not send email |
| Intake and routing | Resume a saved intake, assemble the packet and open its linked review. In protected mode, owners assign work to eligible accounts and only an assigned account can decide its approval or update its obligation |
| Blueprints | Catalog of repeatable intake blueprints with All, My, Org, and Community tabs. Drop transcripts, pricing PDFs, and email threads to propose intake fields from quoted file text. Review and confirm before a draft intake opens. Generate stays on the intake form. Deterministic extractors work with `QUILL_AI_KEY` unset and leave missing or conflicting values unresolved |
| Legal Front Door | Inbox of inbound packets, deterministic create-review and skip-invoice rules, Tasks Created vs Tasks Skipped audit, and a Kanban of active reviews using recorded lifecycle and Currently with. Triage works with `QUILL_AI_KEY` unset |
| Mail and drive | Open a PDF or DOCX from a connected Outlook, Gmail, SharePoint, or Google Drive file into existing intake. Draft a mailbox reply, then confirm it. Slack and Teams cards wrap a signed approval record. Confirmation records the action. Quill does not send mail or chat, and it does not archive the original file. This path works with `QUILL_AI_KEY` unset |
| Deadlines | Renewal notices and invoice clocks use accepted terms and confirmed dates. Missing or conflicting inputs stay unresolved. Review the source before relying on a deadline |
| Word add-in | Office.js task pane: 30-second Desktop/Online/web setup, Chat with numbered citations and placeholder warnings, drag-and-drop context files, Approve and add comment, CURRENT vs PROPOSED batch review, live Sync • with the web desk, bidirectional sync, selection check, Word-audience comments, the same 3-mode review scope as the web desk, and the same TASKS, PLAYBOOK, and PRECEDENT inspector. Deterministic pane tools work with AI off |
| Workspace policy | Administration shows plain-English toggles for turnaround SLA, early-escalation thresholds, third-party-paper deflection, vetted Fallback 1 governing-law acceptance, Privacy / DPO and Finance / SOX routing, and privilege headers on internal notes. Saved settings drive deterministic review and escalation with AI off. Business units may still override numeric thresholds. |
| Workspace access | Loopback demo mode, or protected local workspace with owner, reviewer, and viewer roles, matter grants, private and shared playbooks and matrices, sessions, encryption, retention, and activity log — see [docs/ACCESS.md](docs/ACCESS.md) |
| CRM and ticketing sync | Connect Salesforce, HubSpot, Jira, or the local record. First pass pulls recorded deal value, account tier, and close date into the matter. Write-back of review status and the executed package waits for confirmation. While the CRM is disconnected, risk math uses recorded Quill fields. Sync works with `QUILL_AI_KEY` unset |
| Embeds | Hosted widgets at `/embed.html` show a read-only contract summary, a cited question, or Mutual NDA intake. Widgets call `/api/v1` and keep the same citation rules. See [docs/EMBEDS.md](docs/EMBEDS.md) |

## Workflow

The browser opens **Home**. The daily brief, upcoming notices, approvals, recent contracts and returned drafts link to the underlying work. **Dashboard** is a separate portfolio view with drill-downs; **My Work** is the task queue. **Usage** shows usage and review outcomes from recorded workspace activity. **Handbook** opens the platform handbook in the workspace. Use `Ctrl`/`⌘` + `K` to find contracts. Sidebar labels on this build: Home, Dashboard, Ask Quill, Handbook, My Work, Contracts, Review Desk, Drafting Canvas, Intake, Blueprints, Front Door, Mail and drive, Approvals, Vendors, Playbooks, Workflows, Specialists, Portfolio, Obligations, Usage, Reports, Embeds, Administration. The main navigation is a set of bookmarkable pages: reload and browser Back/Forward preserve the page and URL filters. Existing `/?id=…` review links and `/word.html` still open the editor directly. In Review Desk, expand the compact navigation to switch workspaces.

1. **Inspect** — Open the sample, import a DOCX, or open a PDF or PNG/JPEG. PDF and image intake shows an extraction preview; confirm the text before it becomes the matter. Select paragraphs or outline entries; review proposals and tracked markup.
2. **Decide** — Verify rule evidence, then track, accept, reject, or dismiss. Use a second browser seat via **Share** to exercise multi-reviewer flow on the same local server.
3. **Collaborate** — Comment with the intended audience. Suggest custom wording where needed; keep one active revision per paragraph.
4. **Configure** — Set which party you represent, negotiation posture, jurisdiction, and playbook rules. Owners save versioned playbooks; reviewers can run them. If terms, routing or assignees change, check for superseded approval requests before proceeding.
5. **Export** — Compare versions, then open **Send the redline**. Confirm the pre-flight proof, download the dated redline, and copy the cover-email draft. Do not forward internal copies. Quill does not send the email.
6. **Return** — Save a sent round, upload the Word file the counterparty returned (or try the demo return), and decide on differences. Quill stores that file as the next Word version and runs changes-since-version plus hidden-redline analysis. The counterparty stays in Word. Quill does not watch an email inbox. Open **Mail and drive** to choose a connected mailbox or drive file for intake. Open **Negotiation timeline** to see recorded versions, turns, comments, approvals, and lifecycle events.
7. **Reuse** — Save named policies for later matters; use **Brief** against accepted text only.

Keyboard: `Alt`+`↑`/`↓` traverses issues; `Alt`+`H` jumps to high priority; `Alt`+`E` edits. Tab to actions and press Enter. Drag (or focus and arrow) the divider; double-click to reset.

## Quick start

A stranger can clone the public repository and run the local demo with `QUILL_AI_KEY` unset. Full first-walk steps: **[docs/QUICKSTART.md](docs/QUICKSTART.md)**.

```sh
git clone https://github.com/cognitive-builder/quill.git
cd quill
npm ci
unset QUILL_AI_KEY QUILL_AI_ENDPOINT OPENAI_API_KEY QUILL_AI_PROVIDER
QUILL_DATA="$(mktemp -d)" QUILL_DEMO=1 PORT=4173 node server.js
```

Open **http://localhost:4173**. Try Home, the sample Master Services Agreement, **Send the redline**, Ask Quill in **Local mode**, the Aster Grove hidden-redline return, and **Handbook**.

Requires **Node.js 22+**. For the PostgreSQL demo on macOS or Linux, start Docker Desktop and run from the repository root:

```sh
npm ci
npm run demo
```

Open **http://localhost:4173**. Keep the terminal running. This starts a local PostgreSQL 17 container on loopback port 5433, applies migrations and loads 25 synthetic contracts into a new workspace. If `QUILL_DATABASE_URL` is already set, it uses that database instead. Stop the server with `Ctrl+C`, then use `npm run demo:stop` to stop the Docker database without deleting data. [Mac setup, optional OpenAI, migration and backups](docs/POSTGRES.md). Use one server process per data folder.

For the file-backed demo, run `node server.js` without `QUILL_DATABASE_URL`. Set `PORT` to change the HTTP port. Never open the HTML files as `file://`.

Example files: `examples/original.docx`, `examples/marked-up.docx`, `examples/Aster Grove revisions.docx`, `examples/intake-order-form.pdf`, `examples/intake-order-form.png`, and `examples/intake-order-form.jpg`. Upload `Aster Grove revisions.docx` on Aster Grove after a sent round to reproduce the hidden 99.9% to 99.5% return. PDF intake reads embedded text. PNG and JPEG intake need local Tesseract.

The default **empty** local demo folder starts with synthetic contracts, approvals, deadlines, and the **Q4 Enterprise Review Matrix**. Existing data is never reset on startup. For a fresh walkthrough without touching prior work, point `QUILL_DATA` at a new folder:

```sh
QUILL_DATA="$(mktemp -d)" QUILL_DEMO=1 PORT=4180 node server.js
```

`QUILL_DEMO=0` keeps the single review sample. Custom folders only receive the portfolio fixture if explicitly enabled. Protected workspaces never receive the portfolio fixture.

### Ask Quill

Open **Ask Quill** from the sidebar for the full conversation, or from the top bar / Review Desk for the assistant panel. Scope a question to a document, a clause or selection, the portfolio, a linked project attachment, or the platform handbook. Open a citation to inspect its wording. A handbook question quotes the matching handbook section. If the handbook does not cover the question, Ask Quill says so. Handbook reading and handbook citations work with `QUILL_AI_KEY` unset. Actions require an explicit click; asking a question does not edit a contract. History stores up to 20 conversations of 20 turns per protected account, including questions, answers and quoted sources. The unprotected demo has one shared history. Delete a conversation from history to remove it.

For a single automatic-renewal question, select **Auto-renewal** or **No auto-renewal** to inspect the exact accepted provisions in each group. Missing, conditional or contradictory terms are listed separately for review. Counts cover all accessible contracts scanned; up to 100 links per group are shown. Open a source to see the highlighted quotation and any pending change separately. Pending wording isn't answer evidence. A saved answer keeps its original quote and revision; ask again if the source has changed.

A document price answer uses the written price, not an internal override. Other portfolio queries are **text searches**, not legal conclusions. A provider can rank up to five retrieved passages but cannot replace their wording with a free-form assertion. Multiple relevant passages stay visible. Review conditions, amendments and exceptions in the original documents. For one current, complete contract paragraph, **Draft internal comment** opens an editable draft; posting requires confirmation.

Set the two **server runtime secrets** `QUILL_AI_ENDPOINT` and `QUILL_AI_KEY`. For OpenAI the Chat Completions endpoint is `https://api.openai.com/v1/chat/completions`. No other secrets or key file are needed. Alternatively, `OPENAI_API_KEY` alone selects that fixed endpoint; it is never sent to a custom gateway. `QUILL_AI_MODEL` defaults to `gpt-5.4`. Grok Build injects runtime secrets into **new agents**; they do not transfer to a local Mac or a running agent. For local development `npm run demo` also accepts a private `.env.quill-ai` file, ignored by Git. Never put credentials in the client or in Git.

Review the model and opt in as an owner from Ask Quill before using AI. “Configured” describes server configuration, not a successful provider call. Opt-in also applies to other AI-assisted features, including first pass. Only use material you are authorized to share with that provider. Without credentials or consent, local retrieval remains available.

`npm run check:openai` is a separate **opt-in, billable** connectivity check. It sends one synthetic invoice provision to the fixed OpenAI endpoint using the same server keys or local `.env.quill-ai` as `npm run demo`. It reads no workspace data, changes no settings and fails if unconfigured, if the response drops the exception, or if Quill falls back locally. It is not run by `npm test` or CI.

**Protected workspace** (optional):

```sh
node server.js --init alex "Alex Morgan"   # once; back up the printed key
node server.js --protected
```

Details: [accounts, assignment and retention](docs/ACCESS.md). For older workspaces, review and assign legacy work by username, re-evaluate approval routes, and re-extract obligations before relying on dates. Startup does not rewrite prior decisions or infer accounts from names. A protected email approval requires the signed-in assignee; restricted matters must be decided inside Quill. Only the unprotected demo accepts a link without signing in.

## Word sideload

Use a current Microsoft 365 Word host with **WordApi 1.6**. Full host steps, connection modes, recovery, and limits: **[docs/WORD.md](docs/WORD.md)**.

Stop any browser-only server first. On the machine with Word:

```sh
npm ci
npm run cert
npm run word
```

`npm run cert` installs a trusted localhost development certificate (or set `QUILL_KEY` / `QUILL_CERT` to trusted PEM paths). Sideload [`public/manifest.xml`](public/manifest.xml), then **Home → Open Quill**. Prefer **Review open document**; keep one connected task pane; wait for sync before editing the opposite side. A browser tab on `/word.html` is not Word. Word mode loads Microsoft’s Office.js CDN.

## Architecture

| Layer | Role |
| --- | --- |
| Web UI | `src/client/` — desk screens, dialogs, and styles |
| Review logic | `src/domain/review.js`, `src/domain/playbook.js` — sample matter, deterministic MSA rules, and authored playbooks |
| Persistence & sync | `src/server/postgres.js`, `src/server/migrations/` — tenant-scoped PostgreSQL, separate document objects, revision checks and SSE refresh. `src/server/notifications.js` delivers in-app reminders |
| DOCX | `src/domain/docx.js` — import / export of main-body text, paragraph revisions, comments |
| Word bridge | `src/word/` and `public/manifest.xml` — Office.js task pane |
| Access | `src/server/access.js` and `src/client/access.jsx` — demo vs protected workspace |
| Layer 1 — Core QA & Intake | `src/domain/consistency.js`, `hygiene.js`, `pdf.js`, `ocr.js`, `intake.js`, `rounds.js` — defined-term & cross-ref QA, drafting hygiene gate, PDF/OCR intake with Review and Confirm, 3-mode review scope, hidden redline alerts |
| Layer 2 — Playbooks & Risk | `src/domain/playbook.js`, `playbook-import.js`, `risk.js`, `handoff.js` — 4-rung fallback ladders, Word-importable playbooks and scoped library, deal-value risk scoring, `Accept?` triage, Send the redline pre-flight proof, and leak-verified cover email composer |
| Layer 3 — Intake & Assembly | `src/domain/workflows.js`, `assembly.js` — zero-`eval()` conditional workflows, paper deflection kickout, OOXML `.docx` template assembly, Data Manager |
| Layer 4 — Enterprise Governance & Workflows | `src/domain/vendors.js`, `lifecycle.js`, `approvals.js`, `assignments.js`, `src/server/workflow-runtime.js` — business units, vendor profiles, lifecycle gates, scoped approval decisions, single-use signed links and account-based assignments |
| Layer 5 — Portfolio, Matrix & Copilot | `src/domain/matrix.js`, `families.js`, `portfolio.js`, `memory.js`, `agent.js` — Tabular Review Matrix with audit-locked cells, Contract Families & precedence, Portfolio Risk Map & Horizon morning legal brief with recorded-date action queues, `Cmd+K` search, inspectable Institutional Memory & Weekly Playbook Gap Report, read-only verified Deal Desk Copilot |
| Layer 6 — Post-Signature, ROI & Ecosystem | `src/domain/obligations.js`, `analytics.js`, `provenance.js`, `src/server/api.js`, `src/server/mcp.js` — post-signature obligations & durable renewal alerts, baseline-anchored Legal Ops ROI, SHA-256 hash-chained provenance with a per-matter `Provenance · N governed actions` log and JSON/PDF export, `/api/v1/*` REST API for review, playbook evaluation, cited Q&A, and lifecycle, HMAC-signed webhooks, native JSON-RPC 2.0 MCP server (`POST /mcp` and `npm run mcp`). See [docs/API.md](docs/API.md) |
| Model gateway | `src/domain/model.js`, `src/domain/prompts.js`, `src/domain/firstpass.js` — server-side cited Brief answers and first-pass findings; keys never enter the client |
| Projects & precedent | `src/domain/projects.js`, `src/domain/precedent.js` — matter projects, attachment citations, and workspace-only precedent lookup |
| Tests | `tests/` — unit, integration, and browser checks |
| Eval harness | `quill-eval/` — offline checks of citations, occupancy, abstention, meaning and portfolio coverage; not a quality score |
| Build output | `dist/` — compiled assets, local fonts, [third-party notices](dist/THIRD_PARTY_NOTICES.txt) |

PostgreSQL workspaces use the database workflow journal. File-mode workspaces default to the local durable runtime. To run the same approval, intake, renewal, and batch workflows on DBOS or Temporal, follow [docs/WORKFLOW_RUNTIME.md](docs/WORKFLOW_RUNTIME.md), [ADR-005](docs/architecture/adr/ADR-005-durable-workflow-runtime-and-agent-architecture.md), `deploy/docker-compose.dbos.yml`, and `deploy/docker-compose.temporal.yml`.

`npm start` rebuilds the client and starts HTTP; `npm run build` rebuilds only. Sync notifies clients to refetch; conflicting writes are refused. This is revision-based collaboration, not real-time character coauthoring. Snapshots keep the first version plus up to 49 recent ones (fewer for large files).

## Scope and security

Stated clearly so expectations stay accurate:

- **Rules engine** — Deterministic pattern matching for a limited set of English MSA constructs and instruction formats. Not a substantive legal opinion, not a market benchmark. Unmatched rules need human review; a pass applies only to the matched pattern. Jurisdiction preference rewrites governing-law wording; it is not a compliance analysis.
- **Cited Brief (opt-in)** — AI is off by default. The provider can select an exact retrieved passage, including its conditions and exceptions. Brief rejects free-form conclusions even with valid citations and keeps competing evidence visible. Advice and market questions still refuse. When AI is unavailable or verification fails, Brief uses local evidence. Set `QUILL_AI_PROVIDER=fake` for the local test provider, or `QUILL_AI_ENDPOINT` plus `QUILL_AI_KEY` for an operator-chosen model. Keys stay in the server environment, not in the client or activity log.
- **First-pass review (opt-in AI)** — **Review document** still runs the nine playbook rules first. When cited AI is on, the server may add findings the regexes cannot see. A finding becomes a proposal only when its quote matches the current accepted paragraph. Invalid spans are stored as Needs review. Passed playbook matches stay visible. Reviewers can edit proposed wording before Track. One active revision per paragraph still applies. `nativeOnly` paragraphs stay Word-only. After a returned round, the pass can be limited to clauses whose text changed.
- **Writable playbooks** — Owners can edit starter MSA, NDA, and DPA rule text or write a custom playbook with preferred, fallback, and unacceptable positions. Generate-from-file drafts stay inert until saved. Reviewers can run a saved playbook, including one rule at a time, and cannot save. Word and the web desk share finding ids for the same revision. AI remains off by default; generation uses the configured provider.
- **Negotiation turns** — Summarize redlines on the current tracked set or a returned round. Playbook redline review recommends Accept, Reject, or Revise and never applies those decisions automatically. Uncovered or `nativeOnly` redlines are listed with no action. Missing playbook terms can be inserted as proposals. Clause rewrite is a proposal. Counterparty comment drafts exclude Internal thread text.
- **Matter projects** — A project stores standing instructions and TXT/DOCX attachments under this workspace folder. Word and the web desk open the same project for a review. First-pass findings can cite an attachment when the quote matches that file. With AI off, projects stay readable and review falls back to the deterministic rules.
- **Workspace precedent** — Lookup searches accepted clauses in other matters in this data folder only. Results are labeled **Workspace precedent**. Quill does not ship a market corpus and does not label these results as market or industry standard.
- **AI operator controls** — Owners can turn cited AI on or off, see provider status and prompt version, and read a metadata-only usage log (actor, action, review id, provider, prompt version). The usage log is separate from saved Ask Quill conversations. Turning AI off leaves the deterministic desk intact.
- **Governed AI provenance** — Each matter keeps a tamper-evident `Provenance · N governed actions` log of first-pass review, verified spans, human acceptance or override, and approver email-link timestamps. Deterministic review still records entries when cited AI is off. Counts come only from recorded workspace actions. Export JSON or PDF for audit. Provider keys never enter the log.
- **Eval harness** — Frozen fixtures and a local scorer report citation validity, occupancy, and abstention. The runner uses the fake provider only. Quill publishes no accuracy score from this kit. Counsel review is required before any public quality statement.
- **Network** — The server binds to IPv4 loopback only. Demo mode is unencrypted and unauthenticated. Protected mode adds accounts, matter restrictions, HttpOnly sessions, encrypted payloads, retention, and an activity log; see [docs/ACCESS.md](docs/ACCESS.md). This is a local deployment model, not a reviewed production security boundary. Use synthetic data only.
- **DOCX fidelity** — Import covers main-body text, common headings/numbering, paragraph-level text revisions, and comments. Export rebuilds a new package; it is not layout-preserving. Tables and other complex content are routed to Word rather than flattened unsafely. Verify in Word before sharing. Limits include 20 MB compressed, 3,000 paragraphs, and 100,000 characters per paragraph (plus additional XML/review size caps). Prefer small, unencrypted files.
- **Word sync** — No atomic lock across Word and Quill. Overlapping edits may pause for compare / merge / manual reconcile. Unsupported structures pause instead of corrupting the body.

## Develop and verify

```sh
npm ci
npm test
npm run check:word
npm run proof
npm run eval
npx playwright install chromium
npm start
# with the server still running:
npm run e2e
```

- `npm run e2e` creates fresh local test reviews (`CHROME`, `QUILL_URL` optional). `WORD_CHECK=1` adds an HTTPS pane check with Office.js outside Word.
- `npm run proof` (Python 3.9+) runs the offline `quill-proof/` facilitator kit against temporary outputs. The kit is never hosted by the server. See `quill-proof/README.md`.
- `npm run eval` checks citation validity, occupancy, abstention, meaning and portfolio coverage offline. See `quill-eval/README.md`.
- Set `QUILL_TEST_DATABASE_URL` for the PostgreSQL integration tests. With matching `pg_dump` and `pg_restore` tools, `npm run check:recovery` separately rehearses a protected restore using generated data and temporary schemas in a disposable local database. See [the recovery procedure and limits](docs/RECOVERY.md).

Verified on Linux for two-browser collaboration, scoped rules, conflict and role guards, returned rounds, DOCX package checks, compact panes, Office.js load, and shared HTTPS/HTTP state. The development manifest passed Microsoft’s validator. Office unit tests use an API double, not a live Word host. No Windows / macOS / Word-on-the-web user study, assistive-technology study, or counsel-scored benchmark is claimed here.

## Documentation

- [docs/QUICKSTART.md](docs/QUICKSTART.md) — clone, run the local demo with `QUILL_AI_KEY` unset, and try the first walk
- [docs/API.md](docs/API.md) — versioned REST API and MCP tools for review, playbook evaluation, cited Q&A, and matter lifecycle
- [docs/EMBEDS.md](docs/EMBEDS.md) — hosted read-only and intake widgets, citation rules, and the embed contract
- [docs/quill-platform-handbook.md](docs/quill-platform-handbook.md) — glossary, step-by-step capabilities, and demo-portfolio walkthroughs. The same handbook is in the web app under **Handbook**.
- [docs/architecture/README.md](docs/architecture/README.md) — 6-layer AI-native CLM reference architecture, unified domain model, implementation plan, and ADRs
- [docs/WORKFLOW_RUNTIME.md](docs/WORKFLOW_RUNTIME.md) — Local, DBOS, and Temporal workflow runtimes, including clean-clone setup for the live adapters
- [docs/WORD.md](docs/WORD.md) — Word add-in runbook
- [docs/ACCESS.md](docs/ACCESS.md) — Local workspace access, roles, encryption, retention
- [docs/POSTGRES.md](docs/POSTGRES.md) and [docs/RECOVERY.md](docs/RECOVERY.md) — Database setup, migration, storage boundaries and isolated recovery
- [quill-proof/README.md](quill-proof/README.md) — Offline proof kit
- [quill-eval/README.md](quill-eval/README.md) — Frozen citation, occupancy, and abstention eval
- [dist/THIRD_PARTY_NOTICES.txt](dist/THIRD_PARTY_NOTICES.txt) — Bundled dependency notices

## Author

Sashi Kumar Nagulakonda. Gavel is the contract-review benchmark for this public reference.

## License

No project license file is published in this repository. Dependency and font notices ship in [`dist/THIRD_PARTY_NOTICES.txt`](dist/THIRD_PARTY_NOTICES.txt).
