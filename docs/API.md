# Quill REST API and MCP server

This document describes the versioned HTTP API and the Model Context Protocol (MCP) server that ship with Quill. Both surfaces read and write the same local workspace as the web desk. They use the same citation checks and the same AI-off default.

Clone https://github.com/cognitive-builder/quill to run this server locally. Leave `QUILL_AI_KEY` unset unless you are opting into cited AI. First-walk steps: [QUICKSTART.md](QUICKSTART.md).

Quill can connect Salesforce, HubSpot, or Jira for recorded deal-field pull and confirmed write-back. The versioned API does not send Slack, Teams, or procurement traffic. A client talks to this server over HTTP or stdio. The workspace **Mail and drive** page can open a connected mailbox or drive file and can prepare Slack or Teams approval cards. Those cards wrap a signed approval record. Quill does not post them until counsel confirms, and this workspace records the confirmation without sending.

Hosted widgets at `/embed.html` call this API and keep the same citation rules. The Word task pane stays the Office embed. See [EMBEDS.md](EMBEDS.md).

## Start the server

```sh
npm ci
unset QUILL_AI_KEY QUILL_AI_ENDPOINT OPENAI_API_KEY QUILL_AI_PROVIDER
QUILL_DATA="$(mktemp -d)" QUILL_DEMO=1 PORT=4180 node server.js
```

The default port is 4173. Set `PORT` when that port is already in use. The listener binds to loopback only.

Protected workspaces require a session cookie. See [ACCESS.md](ACCESS.md).

## Citation and AI-off rules

- Deterministic review, playbook evaluation, cited Q&A, and lifecycle reads work with `QUILL_AI_KEY` unset.
- Cited answers quote recorded contract text or handbook text. Unverified spans are dropped. If no verified source remains, the answer abstains.
- Market-practice and legal-advice questions refuse. Quill does not invent citations, telemetry, or market statistics.
- Cited AI stays off until an owner enables it and a provider is configured. MCP cited Q&A uses the local verified path.
- Asking a question does not edit a contract.

## Versioned REST API

`GET /api/v1` lists the routes on this server.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1` | Catalog of versioned routes and MCP tools |
| GET | `/api/v1/contracts` | List accessible matters |
| GET | `/api/v1/contracts/:id` | Read one matter summary |
| GET | `/api/v1/contracts/:id/review` | Read current review findings and verified evidence |
| POST | `/api/v1/contracts/:id/review` | Run a first-pass review |
| GET | `/api/v1/contracts/:id/playbook` | Evaluate the active playbook, scorecard, and deal-value risk |
| POST | `/api/v1/qa` | Ask a cited question |
| GET | `/api/v1/contracts/:id/lifecycle` | Read lifecycle state, Currently with, and the activation gate |
| POST | `/api/v1/contracts/:id/lifecycle` | Move a matter through the recorded lifecycle guards |
| GET | `/api/v1/contracts/:id/esignature` | Read the prepared or issued signature envelope |
| POST | `/api/v1/contracts/:id/esignature` | Prepare or issue a signature envelope as separate confirmed actions |
| GET | `/api/v1/obligations` | Read post-signature obligations, saved standing alert rules, and cash-flow rollups |
| POST | `/api/v1/analytics/reports` | Ask a natural-language report question. Charts and CSV use recorded workspace figures |
| GET | `/api/v1/analytics/reports` | Run the same report. Add `format=csv` to download the privileged table |
| POST | `/api/v1/obligations` | Extract obligations, update a tracked duty, or save owner-authored standing alert rules |
| GET | `/api/v1/provenance` | Read the hash-chained provenance ledger |
| GET/POST | `/api/v1/webhooks` | List or register signed lifecycle webhooks |
| GET | `/api/v1/intake` | List intake workflows a hosted widget can render |
| POST | `/api/v1/intake` | Preview intake answers. Save a draft only after `confirmed: true` |

Workspace blueprint routes sit beside guided intake. `GET /api/blueprints` lists the catalog. `POST /api/blueprints/autofill` proposes intake fields from dropped files and does not create a session. `POST /api/blueprints/confirm` opens a draft intake only after `confirmed: true`. These routes work with `QUILL_AI_KEY` unset.

Workspace reverse-tagging sits beside the workflow builder. `POST /api/workflows/reverse-tag` reads a golden DOCX and drafts variables plus a questionnaire. The draft stays unsaved. `POST /api/workflows/reverse-tag/save` writes the workflow only after `confirmed: true`. Quotes come from the uploaded document. These routes work with `QUILL_AI_KEY` unset.

Data Manager sits beside guided intake. `GET /api/workflows/sessions` lists saved sessions. `POST /api/workflows/sessions/update` edits an unlinked session and regenerates its documents when the answers are complete. `POST /api/workflows/sessions/push` copies shared variable names into another workflow as a draft. One questionnaire can assemble a governed packet: matching templates generate, and counsel-held documents stay marked `hideFromRequester`. These routes work with `QUILL_AI_KEY` unset.

POST bodies use `Content-Type: application/json`.

### Review

```sh
curl -s http://127.0.0.1:4180/api/v1/contracts/sample/review
curl -s -X POST http://127.0.0.1:4180/api/v1/contracts/sample/review \
  -H 'Content-Type: application/json' \
  -d '{}'
```

The response includes findings, proposed changes, and a scope disclosure. Evidence quotes must match the current accepted clause text. With AI off, the review is the deterministic playbook pass.

### Playbook evaluation

```sh
curl -s http://127.0.0.1:4180/api/v1/contracts/sample/playbook
```

The scorecard and risk figures come from the matter record and the active playbook. They are not a market benchmark.

### Cited Q&A

```sh
curl -s -X POST http://127.0.0.1:4180/api/v1/qa \
  -H 'Content-Type: application/json' \
  -d '{"scope":"document","docId":"sample","question":"What is the liability cap?"}'
```

`scope` is `document`, `portfolio`, or `handbook`. Document scope uses accepted contract text. Portfolio scope searches accessible matters. Handbook scope quotes `docs/quill-platform-handbook.md`.

### Lifecycle

```sh
curl -s http://127.0.0.1:4180/api/v1/contracts/sample/lifecycle
curl -s -X POST http://127.0.0.1:4180/api/v1/contracts/sample/lifecycle \
  -H 'Content-Type: application/json' \
  -d '{"to":"internal_review","reason":"Start review"}'
```

Transitions use the same guards as the desk, including approval completion and the Activate Contract confirmation. Only the matter owner or a workspace owner can write lifecycle changes.

### Signature envelopes

```sh
curl -s http://127.0.0.1:4180/api/v1/contracts/sample/esignature
curl -s -X POST http://127.0.0.1:4180/api/v1/contracts/sample/esignature \
  -H 'Content-Type: application/json' \
  -d '{"type":"prepare","confirmed":true,"provider":"docusign","recipients":[{"name":"Jordan Lee","email":"jordan@example.com"}]}'
curl -s -X POST http://127.0.0.1:4180/api/v1/contracts/sample/esignature \
  -H 'Content-Type: application/json' \
  -d '{"type":"issue","confirmed":true}'
```

Prepare envelope and Issue signature envelope are separate confirmed actions. Ready for Signature, Out for Signature, and Signed stay tracking stages. The local demo records the envelope and sends a signature request only when DocuSign or Adobe Sign credentials are configured. Activation still requires Signed and the existing gate. These routes work with `QUILL_AI_KEY` unset.

### Legal Front Door

```sh
curl -s http://127.0.0.1:4180/api/front-door
curl -s -X POST http://127.0.0.1:4180/api/front-door \
  -H 'Content-Type: application/json' \
  -d '{"type":"triage_all"}'
```

`GET /api/front-door` returns the inbound packet inbox, Tasks Created and Tasks Skipped audit buckets, the saved triage rules, and a Kanban of active reviews. Columns use recorded lifecycle state and Currently with, including Needs Human Review and Agents working. Deterministic rules create a review when a contract is attached and skip automated renewal invoices. Unmatched packets stay in the inbox for counsel. Cited AI stays off unless an owner enables it and a provider is configured; a suggestion is kept only when its quote appears in the packet. Triage works with `QUILL_AI_KEY` unset.

### Obligations and standing alerts

```sh
curl -s http://127.0.0.1:4180/api/v1/obligations
curl -s -X POST http://127.0.0.1:4180/api/v1/obligations \
  -H 'Content-Type: application/json' \
  -d '{"type":"save_rule","rule":{"name":"Sixty-day opt-out watch","description":"Alert legal owner and vendor owner 60 days before auto-renewal opt-out deadline","category":"renewal","leadDays":60,"minValueUsd":50000,"notifyRoles":["legal_owner","vendor_owner"],"assignedOwner":"Legal Operations","enabled":true}}'
```

### Self-service reports

```sh
curl -s -X POST http://127.0.0.1:4180/api/v1/analytics/reports \
  -H 'Content-Type: application/json' \
  -d '{"question":"How many contracts are in each business unit?"}'
curl -s 'http://127.0.0.1:4180/api/v1/analytics/reports?question=How%20many%20contracts%20are%20in%20each%20business%20unit%3F&format=csv'
```

The report maps the question to a fixed plan, then charts and tabulates recorded workspace figures. The same question against the same records returns the same fingerprint. Missing amounts stay unresolved. Market, forecast, and unsupported questions abstain. CSV downloads carry the internal privilege header. Reports work with `QUILL_AI_KEY` unset.

`GET /api/v1/obligations` returns tracked duties, triggered alerts, the workspace standing rules, and a cash-flow rollup. Extraction records renewal, payment, security notice, compliance, termination exit, SLA credits, insurance-certificate renewals, quarterly business reviews, and surviving confidentiality or indemnity, each with a citation from accepted clause text. Recurring cadence is stored when the clause states one. Missing dates and amounts stay unresolved. The cash-flow rollup uses recorded fee amounts, billing frequency, escalators, and dates from active contracts. A missing figure stays unresolved and is left out of a completed total. Owners can save or remove a rule with `type` `save_rule` or `delete_rule`. Evaluation uses recorded obligation dates and stays deterministic with `QUILL_AI_KEY` unset. Horizon’s renewal opt-out queue reads the enabled renewal rule’s lead days.

## MCP server

JSON-RPC 2.0 over Streamable HTTP:

- `POST /mcp`
- `POST /api/mcp` (receives the protected-mode `Path=/api` cookie)

Stdio:

```sh
npm run mcp
```

`initialize`, `tools/list`, and `tools/call` are supported. Accounts with a partial matter view cannot use the workspace-wide MCP routes.

| Tool | What it returns |
| --- | --- |
| `quill_check_consistency` | Defined-term, cross-reference, and numbering checks |
| `quill_check_hygiene` | Placeholder, entity, and missing-schedule checks |
| `quill_evaluate_playbook` | Playbook scorecard and deal-value risk |
| `quill_review` | Current review findings with verified evidence |
| `quill_brief_qa` | Document cited Q&A |
| `quill_cited_qa` | Document, portfolio, or handbook cited Q&A |
| `quill_lifecycle` | Lifecycle state, Currently with, and activation gate |
| `quill_matrix_extract` | Tabular extraction with verified citations |
| `quill_prefill_workflow` | Guided intake pre-fill and paper-deflection routing |
| `quill_verify_provenance` | Hash-chain verification of the provenance ledger |

Example:

```sh
curl -s -X POST http://127.0.0.1:4180/mcp \
  -H 'Content-Type: application/json' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"quill_cited_qa","arguments":{"docId":"sample","question":"What is the liability cap?"}}}'
```

## What this API does not do

- It does not send email or approval links.
- It records a signature envelope on Issue. A signature request is sent only when DocuSign or Adobe Sign credentials are configured.
- CRM and ticketing sync pull recorded deal value, account tier, and close date. Write-back of review status and the executed package waits for confirmation. Slack, Teams, and procurement tools stay outside this API. Workspace approval cards stay on **Mail and drive**.
- Hosted widgets call this API from `/embed.html`. The Word pane stays the Office embed.
- It does not invent sources when a citation cannot be verified.
