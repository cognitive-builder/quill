# Quill PostgreSQL workspaces

## Local walkthrough

With Node 22+ and Docker Desktop running, open Terminal in the repository root. If another copy of Quill is already on port 4173, stop that copy or use `PORT=4174 npm run demo` and open port 4174 instead.

```sh
npm ci             # first run, or after a dependency change
npm run demo
```

Visit `http://localhost:4173`. The app runs in Node on your Mac. Only PostgreSQL 17 runs in Docker. The command starts `deploy/docker-compose.postgres.yml` with a persistent volume and a non-superuser application login. Docker exposes PostgreSQL on `127.0.0.1:5433` (`QUILL_DB_PORT` overrides this), so an existing native instance on 5432 can stay running. On first use the script generates two separate database passwords in the ignored, private `.env.quill-db`. Keep it with the database volume, outside Git. Credentials are applied by the PostgreSQL image only when initializing an empty volume.

The first launch creates an independent local workspace with 22 synthetic contracts. It does not download edits or credentials from a cloud preview. Press `Ctrl+C` in Terminal to stop Quill, then `npm run demo:stop` to stop the Compose database without removing its volume. Run `npm run demo` again in the **same checkout** to resume. If you move the checkout, preserve `.env.quill-db`, the workspace folder and the Docker volume together.

**Optional OpenAI:** Ask Quill defaults to local retrieval. For model-assisted evidence selection, inject `QUILL_AI_ENDPOINT` and `QUILL_AI_KEY` into the local Node process. Alternatively, put the pair in a private, Git-ignored `.env.quill-ai` file at the repository root (restrict it to the current user with `chmod 600 .env.quill-ai`). Use `https://api.openai.com/v1/chat/completions` for OpenAI. `npm run demo` reads this file only if the shell has no provider credentials, endpoint or provider selection. Restart Quill, then open **Ask Quill → Local mode** to inspect the service and model before enabling workspace AI. Enabling allows requests containing questions and matching text to leave your Mac; provider charges may apply. No extra key or key file is required.

## Existing PostgreSQL

To use native PostgreSQL or a pre-existing container instead, supply a `QUILL_DATABASE_URL` to the server process **before** `npm run demo`. This bypasses Docker startup. For example, on macOS, after creating a `quill` database owned by a non-superuser `quill` role:

```sh
QUILL_DATABASE_URL=postgresql://quill@localhost:5432/quill npm run demo
```

Use your normal local authentication or a password manager. The account must be able to create tables in its schema and cannot have `SUPERUSER` or `BYPASSRLS`. The application creates its schema objects on startup. No `pgvector` extension or embedding service is needed for cited retrieval.

`npm run demo` uses the unprotected `quill-postgres-demo/` folder and fictional data. To reset the walkthrough without deleting anything, supply a different empty `QUILL_DATA` folder. Do not use real contracts in demo mode. Production use, remote serving, external mail and live model credentials are separate operational decisions.

## Protected mode and migration

Use the [protected workspace instructions](ACCESS.md) with `QUILL_DATABASE_URL` set. For a new organization, choose a unique `QUILL_DATA` folder and initialize the owner once. Run `node server.js --protected` with the same folder, key configuration and database URL each time. The server uses the folder's tenant identity, never a request-supplied tenant ID. A different tenant gets its own folder and workspace key. Accounts, sessions and editor event streams remain scoped to a workspace. Use one server per folder.

To import an existing file workspace, stop writers, back up the folder and key, then point the server at **a copy** with the same protection mode and key. Enable PostgreSQL before startup. The first launch applies the numbered SQL migrations, imports the existing documents, project files, settings, registries and workflow events in a transaction, and records the tenant in `.quill-postgres`. Subsequent launches read the database, not the old snapshots. The server refuses to reopen the migrated folder as a file workspace. Keep pre-migration copies subject to your retention policy: deleting a live record cannot delete independent backups or the original import files. To revert to the original state, use the untouched source folder without the database URL; this does not include post-migration work.

If startup is interrupted and `.quill-postgres.pending` remains, retry with the **same database and folder**. Quill checks whether the original import committed before deciding whether to import again. Do not delete either marker or point a migrated folder at a new, empty database.

Back up the **database and the entire stopped workspace folder together**, including the tenant marker, `objects/`, and `workspace.id` where present. Protect the matching key separately. Test restoration into an isolated database before retiring a backup. Database-only restores cannot recover missing document bodies. Never commit the data directory.

See [protected recovery](RECOVERY.md) for the procedure and the opt-in `npm run check:recovery` rehearsal. A dump under the application role can omit other tenants under row-level security. Do not treat that rehearsal as a production backup command.

## Storage boundaries

- PostgreSQL holds contract metadata and revisions, individual approval steps and obligations, workspace records, workflow events, notification jobs and per-user read receipts. Protected payloads retain AES-GCM encryption; structural fields such as IDs, states, revisions and due dates are visible to database operators.
- Immutable local objects contain review text, comments, changes, version snapshots, rounds and attachment bodies. Quill writes the new object before committing its reference and retires the old object after success. A process crash may leave an unreferenced object. Backups and orphan cleanup require operator oversight.
- Every database phase sets a transaction-local tenant with forced row-level security. A tenant advisory lock serializes active database work. Uploads are read before checkout; password derivation, packet assembly, PDF parsing and model calls run without holding the lock or a pool client. A suspended read must have no pending writes. Quill reacquires a fresh snapshot, rechecks permissions and validates relevant inputs before accepting results. Refresh and retry on a conflict.
- Sign-in and session checks skip the contract catalog. Basic document, version, consistency and event-stream reads select one contract plus access and project context. Lists, playbooks, retention checks and reminders use scoped metadata instead of reading version objects. Older contracts without list fields fall back to the body for listing and retention until their next save. Each protected payload, including the new fields, uses the workspace key.
- Workflow history replays only for operations that need the runtime, startup and scheduled work. Updating one obligation preserves unchanged rows. Lists still read tenant metadata, and portfolio analysis reads the visible portfolio; this is not a horizontally scaled service. The database role and host are trusted; do not expose database access to workspace users.
- Business webhooks run **after commit** and log delivery outcomes in a separate transaction. Delivery is best-effort, not a durable outbox: a crash can lose a send or its log entry. An explicit webhook test waits for the result without holding the tenant lock.
- A worker in the server processes reminders on startup and every 30 seconds, with durable delivery and read receipts. Notifications are in-app only. The worker catches up when the server next starts. The file-backed mode derives reminders on demand. Use the authenticated HTTP MCP endpoint for database workspaces; standalone stdio MCP is for file workspaces.

## Verification

Set `QUILL_TEST_DATABASE_URL` to a disposable PostgreSQL database with permission to create schemas, then run `npm test`. PostgreSQL checks run in isolated temporary schemas and cover migration, RLS, rollback, cross-process conflicts, restart, protected grants and reminder delivery. They also pause uploads, every cited-AI route and webhook delivery while another request reads or edits the same workspace, including overlapping provider calls, account revocation and fallback answers. Re-extracting the seven demo renewals keeps their named owners. `npm run e2e` exercises a running synthetic server; use `QUILL_URL` to choose it. The browser suite creates reviews and conversations, so use a separate walkthrough folder.
