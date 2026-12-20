# Protected PostgreSQL recovery

Back up the **database and complete workspace folder while all writers are stopped**. Keep the matching key separately. PostgreSQL stores references to document and attachment bodies in `objects/`. Neither a database dump alone nor an old import file can recover later edits.

## Run the opt-in rehearsal

- Use Node 22+ with dependencies installed and a **disposable local database**. The login needs `CREATE` on that database to create and rename schemas. It must lack `SUPERUSER` and `BYPASSRLS`; it does not need `CREATEDB`.
- Put `pg_dump` and `pg_restore` on the Node host's `PATH`. Match the server's major version; `pg_dump` cannot dump a newer major version. [Quill's Docker setup](POSTGRES.md) runs PostgreSQL 17 in a container but does not install host tools. Use a separate test database, not the walkthrough volume.

Inject `QUILL_TEST_DATABASE_URL` privately, then run from the repository root:

```sh
npm run check:recovery
```

Use a PostgreSQL URI with a loopback host, a simple database name (letters, digits, `_`, `-`) and optionally a socket directory such as `?host=/var/run/postgresql`. Only `host` and `options` query parameters are accepted; the script replaces `options` with its own restricted search path. Prefer local peer authentication. Keep credentials out of shell history and logs; any database password is passed to the tools via their process environment, not arguments.

The script refuses to run without the test URL. It uses temporary folders, generated accounts and loopback ports, not your configured Quill data, key, server or AI provider. It closes the test server and worker, copies the folder and key separately, and makes a custom-format dump of one random schema. `pg_restore --schema` filters objects without renaming them. The script renames **only its own source schema**, creates an empty replacement, then restores in one transaction.

Before starting the restored application, the rehearsal compares every row in eight tenant tables and the migration ledger against the stopped source. It verifies RLS on each tenant table and that unscoped reads see nothing. This catches missing rows before startup can recreate jobs or apply migrations.

The restored folder must reject a missing key. Fresh logins check roles, matter grants and denials, an accepted redline, original and latest snapshots, a linked attachment, a 60-day notice deadline, a fired timer and a private read receipt. Only the assigned reviewer can approve; only the owner assigned to the renewal can complete it. The test writes a new comment, restarts again, and verifies the decision, edit and completion persist without rescheduling the reminder.

Normal success and failure paths remove the generated schemas and temporary directory. An interruption or lost connection can leave fixtures; identify them individually before any cleanup.

## Why the rehearsal is not a backup command

Quill forces row-level security (RLS), even for table owners. A normal `pg_dump` under the app role can fail. With `--enable-row-security` it can instead **succeed with missing rows**: it exports only what that session can see. The rehearsal sets `quill.tenant_id` to its generated workspace ID via `PGOPTIONS` for both tools, uses `--enable-row-security` on both, and dumps `--inserts` because `COPY FROM` cannot load a table under active RLS. Its `--no-owner --no-privileges` restore tests application grants, not PostgreSQL role or grant recovery.

For a full database backup, use a separately controlled backup role already authorized to read **all** required rows and sequences despite RLS, or a DBA-managed backup system. Never relax tenant policies or give the Quill login `BYPASSRLS`. The single-tenant rehearsal does not test multi-tenant completeness, independent key custody, point-in-time recovery or recovery-time targets.

## Capture a real recovery point

1. Stop **all** Quill writers and workers for the affected workspaces. Keep PostgreSQL running for a logical dump. Inventory the expected tenants, records, Quill revision and database version. Preserve role definitions, ownership, grants and external dependencies separately; a database dump does not provision cluster roles.
2. In a new private directory outside the checkout, take a full dump. This example assumes a verified libpq service profile for the source and a private password file or equivalent authentication. Stop on any error.

   ```sh
   umask 077
   PGSERVICE=quill_backup pg_dump --no-password --format=custom --file=quill.dump
   ```

3. Before resuming writers, copy every corresponding `QUILL_DATA` directory recursively, including dotfiles, `.quill-postgres`, `workspace.id` and all `objects/`. Preserve permissions. If `.quill-postgres.pending` exists, follow the [interrupted migration instructions](POSTGRES.md); do not delete or invent markers.
4. Escrow each [workspace key](ACCESS.md) independently of the backup, indexed by workspace ID. The key is not the owner passphrase or database password. Record checksums and the capture time, verify copies, encrypt and restrict backup storage, and retain the last known-good set. Structural database metadata is not encrypted by Quill.

## Restore and validate in isolation

1. Verify checksums and use only trusted archives: restore executes SQL. Provision an empty database on an isolated server with the required roles and dependencies. Confirm the destination host, database and restore identity independently. For example, with a **different**, verified destination service:

   ```sh
   PGSERVICE=quill_isolated pg_restore --no-password --dbname=quill_recovery \
     --single-transaction --exit-on-error quill.dump
   ```

   Never use `--clean` or `--create` against a live system. Check ownership, permissions, forced RLS, tenant IDs and expected row counts before starting Quill.

2. Restore each folder to a fresh path and retrieve its key to a private path outside it. Keep the backup untouched: startup can run migrations, retention and overdue timers. Disable external integrations and isolate outbound traffic. Set `QUILL_DATABASE_URL` for the restored database and schema using the ordinary non-bypass app login, plus `QUILL_DATA` and `QUILL_KEY_FILE`. Start the matching Quill revision with `node server.js --protected`. Do **not** run `--init`.
3. Sign in again. Verify owner and reviewer access, denied access, recent edits, older versions and attachments, workflow state, due jobs and per-user receipts against the capture inventory. Investigate discrepancies in isolation; a successful `pg_restore` exit alone is not grounds for cutover.
