# Durable workflow runtime

Quill keeps legal rules in `src/domain/*` and runs long-lived work through a `WorkflowRuntime` port. Select the adapter with `QUILL_WORKFLOW_RUNTIME=local|dbos|temporal`. The default is `local`.

A fresh clone, `npm start`, the demo, and `npm test` need no Postgres workflow database and no Temporal server. Leave `QUILL_WORKFLOW_RUNTIME` unset, or set it to `local`.

PostgreSQL workspaces (`QUILL_DATABASE_URL`) keep using the database workflow journal. The DBOS and Temporal adapters apply to file-mode workspaces.

## Local runtime (default)

The local adapter writes `workflows-journal.jsonl` in the workspace folder (encrypted when the workspace is protected). It memoizes completed steps, accepts human signals, stores timers, and runs bounded batch extraction with no extra services.

```sh
npm ci
npm test
npm start
```

## DBOS runtime

DBOS runs in the Quill Node.js process and stores workflow state in PostgreSQL. Use it when you want durable execution without a separate workflow cluster.

```sh
docker compose -f deploy/docker-compose.dbos.yml up -d
npm install @dbos-inc/dbos-sdk
export QUILL_WORKFLOW_RUNTIME=dbos
export DBOS_DATABASE_URL=postgres://quill:quill@localhost:5432/quill
export QUILL_DATA="$PWD/quill-dbos-data"
export PORT=4180
node server.js
```

`deploy/docker-compose.dbos.yml` starts Postgres 16 on port 5432 with user `quill`, password `quill`, and database `quill`. Stop it with `docker compose -f deploy/docker-compose.dbos.yml down`. The named volume keeps workflow state across container restarts.

The adapter dynamically imports `@dbos-inc/dbos-sdk`. It registers one durable workflow, waits for signals with `DBOS.recv`, publishes queryable state with `DBOS.setEvent`, and runs batch items on a `WorkflowQueue`. After a Quill process restart, DBOS recovers pending workflows from Postgres. Approval cycles, guided intake sessions, renewal timers, and batch extraction steps resume from that stored state.

Optional environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `DBOS_DATABASE_URL` | empty | Postgres URL for the DBOS system database |
| `DBOS_SYSTEM_DATABASE_URL` | empty | Alternate name accepted by the adapter |
| `QUILL_DBOS_APP_NAME` | `quill-clm` | DBOS application name |

## Temporal runtime

Temporal uses a dedicated server plus an in-process Quill worker. Use it when the deployment already standardizes on Temporal, or when later activities may run in another language.

```sh
docker compose -f deploy/docker-compose.temporal.yml up -d
npm install @temporalio/client @temporalio/worker @temporalio/workflow
export QUILL_WORKFLOW_RUNTIME=temporal
export TEMPORAL_ADDRESS=localhost:7233
export QUILL_DATA="$PWD/quill-temporal-data"
export PORT=4181
node server.js
```

`deploy/docker-compose.temporal.yml` starts Temporal on port 7233 and the Web UI on [http://localhost:8080](http://localhost:8080). Stop it with `docker compose -f deploy/docker-compose.temporal.yml down`.

The adapter dynamically imports `@temporalio/client` and `@temporalio/worker`. The worker loads `src/server/workflows/temporal-workflows.js`, which uses signals, queries, and durable timers. Activities apply the same approval, intake, batch, and renewal transitions as the local runtime. After a Quill process restart, a new worker continues the open Temporal executions.

Optional environment:

| Variable | Default | Purpose |
| --- | --- | --- |
| `TEMPORAL_ADDRESS` | `localhost:7233` | Temporal frontend |
| `TEMPORAL_NAMESPACE` | `default` | Temporal namespace |
| `TEMPORAL_TASK_QUEUE` | `quill-clm` | Worker task queue |

## Live checks

Contract tests in `tests/workflow-runtime.test.js` inject SDK doubles and run in ordinary `npm test`. Live tests in `tests/workflow-runtime-live.test.js` skip unless the matching SDK is installed and the compose service is reachable.

```sh
# After the DBOS compose stack is up and the SDK is installed:
node --test tests/workflow-runtime-live.test.js

# Restart-recovery runner:
node scripts/live-workflow-runtime.js --runtime dbos --phase start --state /tmp/quill-dbos-live.json --hold
# stop the process, then:
node scripts/live-workflow-runtime.js --runtime dbos --phase recover --state /tmp/quill-dbos-live.json
```

Use `--runtime temporal` with the Temporal compose stack for the same start/recover sequence.

## What stays the same

- Domain modules do not import DBOS or Temporal.
- Cited AI stays off unless an owner enables it. Deterministic review works with `QUILL_AI_KEY` unset.
- `GET /api/workflows/runtime` reports the active adapter and the workflows it can see.
