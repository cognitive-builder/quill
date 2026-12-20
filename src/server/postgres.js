import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import pg from "pg";
import { check, Workspace } from "./access.js";
import { LocalDurableRuntime } from "./workflows/local-adapter.js";
import { registerClmWorkflows } from "./workflow-runtime.js";

export async function migrate(pool) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext('quill.migrations'))");
    const role = (
      await client.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user")
    ).rows[0];
    check(
      !role.rolsuper && !role.rolbypassrls,
      "Quill requires a non-superuser PostgreSQL role without BYPASSRLS.",
    );
    await client.query(`CREATE TABLE IF NOT EXISTS quill_migrations (
      version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const applied = new Set(
      (await client.query("SELECT version FROM quill_migrations")).rows.map((r) => r.version),
    );
    const dir = new URL("./migrations/", import.meta.url);
    for (const version of fs
      .readdirSync(dir)
      .filter((f) => /^\d+-.*\.sql$/.test(f))
      .sort()) {
      if (applied.has(version)) continue;
      await client.query(fs.readFileSync(new URL(version, dir), "utf8"));
      await client.query("INSERT INTO quill_migrations(version) VALUES ($1)", [version]);
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

// The legacy review engine is synchronous. A unit of work exposes its catalog
// and immutable document references synchronously, loading bodies only on use.
// A transaction-scoped tenant lock serializes revision checks across processes.
class PostgresStorage {
  constructor(store, pool, tenantId) {
    this.store = store;
    this.pool = pool;
    this.tenantId = tenantId;
    this.objects = path.join(store.folder, "objects");
    fs.mkdirSync(this.objects, { mode: 0o700, recursive: true });
    this.obligations = store.collectionFile("obligations");
  }

  async transaction(action, { initialize = false, reservation } = {}) {
    const client = await this.pool.connect();
    const tenant = this.tenantId;
    const store = this.store;
    let committed = false;
    let committing = false;
    const tx = {
      client,
      entries: new Map(),
      dirty: new Set(),
      created: [],
      retired: [],
      events: [],
      after: [],
    };
    try {
      await client.query("BEGIN");
      await client.query("SELECT set_config('quill.tenant_id', $1, true)", [tenant]);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [tenant]);
      this.tx = tx;
      const result = await client.query("SELECT protected FROM quill_tenants WHERE tenant_id=$1", [tenant]);
      if (initialize && !result.rowCount) {
        // Reserve the identity before import. On an interrupted COMMIT the next
        // startup can check for this tenant under the same database lock.
        if (reservation) fs.writeFileSync(reservation, tenant, { flag: "wx", mode: 0o600, flush: true });
        await client.query("INSERT INTO quill_tenants(tenant_id,protected) VALUES ($1,$2)", [
          tenant,
          store.protectedMode,
        ]);
        this.importWorkspace();
      } else {
        check(!reservation, "Workspace already registered. Restore its original PostgreSQL marker.");
        check(result.rows[0]?.protected === store.protectedMode, "Workspace not found in this database.");
        await this.loadCatalog();
      }
      const stored = await client.query(
        "SELECT payload FROM quill_workflow_events WHERE tenant_id=$1 ORDER BY sequence",
        [tenant],
      );
      tx.runtime = registerClmWorkflows(
        new LocalDurableRuntime({
          journal: {
            events: [...stored.rows.map((r) => store.decode("workflow-event", r.payload)), ...tx.events],
            append: (event) => tx.events.push(event),
          },
        }),
      );
      if (store.protectedMode) store.meta = store.read("access.enc");
      else store.ai = store.readAiFile();
      const value = await action();
      await this.flush();
      committing = true;
      await client.query("COMMIT");
      committed = true;
      for (const callback of tx.after) callback();
      return value;
    } catch (error) {
      if (!committed) await client.query("ROLLBACK");
      throw error;
    } finally {
      if (this.tx === tx) this.tx = null;
      client.release();
      // On uncertain COMMIT retain both objects; never remove a live document.
      for (const file of committed ? tx.retired : committing ? [] : tx.created) {
        try {
          fs.rmSync(file, { force: true });
        } catch {
          console.error("Quill could not remove an unreferenced document object.");
        }
      }
    }
  }

  importWorkspace() {
    const { store } = this;
    const suffix = store.protectedMode ? ".enc" : ".json";
    const journalName = store.protectedMode ? "workflows-journal.enc.jsonl" : "workflows-journal.jsonl";
    for (const name of fs.readdirSync(store.folder)) {
      const file = path.join(store.folder, name);
      if (name === journalName) {
        const journal = new LocalDurableRuntime({
          cipherKey: store.workflowJournalKey(),
          aad: store.id && `${store.id}/workflows-journal`,
        });
        for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
          if (line.trim()) this.tx.events.push(journal._decodeLine(line));
        }
      } else if (
        (name.endsWith(suffix) && /^[a-z0-9-]+\.(enc|json)$/.test(name)) ||
        (!store.protectedMode && ["ai.usage", "ai.settings"].includes(name))
      ) {
        this.write(name, store.decode(name, fs.readFileSync(file)));
      }
    }
  }

  async loadCatalog() {
    const { store, tx, tenantId } = this;
    const rows = async (sql) => (await tx.client.query(sql, [tenantId])).rows;
    for (const row of await rows("SELECT * FROM quill_records WHERE tenant_id=$1")) {
      tx.entries.set(row.record_key, { object: row.object_id, payload: row.payload });
    }
    for (const row of await rows("SELECT * FROM quill_contracts WHERE tenant_id=$1")) {
      tx.entries.set(store.docFile(row.contract_id), {
        object: row.object_id,
        payload: row.metadata,
        steps: [],
      });
    }
    for (const row of await rows(
      "SELECT contract_id, step_id, payload FROM quill_approvals WHERE tenant_id=$1 ORDER BY ordinal",
    )) {
      tx.entries.get(store.docFile(row.contract_id)).steps.push(row);
    }
    const obligations = await rows(
      "SELECT contract_id, obligation_id, payload FROM quill_obligations WHERE tenant_id=$1 ORDER BY ordinal",
    );
    if (obligations.length)
      tx.entries.set(this.obligations, {
        value: obligations.map((r) =>
          store.decode(`obligation/${r.contract_id}/${r.obligation_id}`, r.payload),
        ),
      });
  }

  files() {
    return [...this.tx.entries.keys()];
  }
  has(name) {
    return this.tx.entries.has(name);
  }
  afterCommit(action) {
    this.tx.after.push(action);
  }
  remove(name) {
    const entry = this.tx.entries.get(name);
    if (entry?.object) this.tx.retired.push(path.join(this.objects, entry.object));
    this.tx.entries.delete(name);
    this.tx.dirty.add(name);
  }
  write(name, value) {
    this.remove(name);
    this.tx.entries.set(name, { value: structuredClone(value) });
  }
  read(name) {
    const { store } = this;
    const entry = this.tx.entries.get(name);
    check(entry, "Record not found.", 404);
    if ("value" in entry) return structuredClone(entry.value);
    if (!entry.object) return store.decode(name, entry.payload);
    const body = store.decode(
      `${name}/${entry.object}`,
      fs.readFileSync(path.join(this.objects, entry.object)),
    );
    if (!entry.steps) return body;
    const metadata = store.decode(name, entry.payload);
    if (entry.steps.length)
      metadata.approvals = entry.steps.map((r) =>
        store.decode(`approval/${r.contract_id}/${r.step_id}`, r.payload),
      );
    return { ...metadata, ...body };
  }
  writeObject(name, value) {
    const id = randomUUID();
    const file = path.join(this.objects, id);
    fs.writeFileSync(file, this.store.encode(`${name}/${id}`, value), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
    this.tx.created.push(file);
    return id;
  }

  async saveContract(name, doc) {
    const { store, tx, tenantId } = this;
    const { clauses, versions, rounds, changes, comments, approvals, ...metadata } = doc;
    if (approvals) metadata.approvals = [];
    const object = this.writeObject(name, { clauses, versions, rounds, changes, comments });
    await tx.client.query(
      `INSERT INTO quill_contracts
      (tenant_id, contract_id, revision, stage, updated_at, object_id, metadata)
      VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (tenant_id, contract_id) DO UPDATE SET
      revision=excluded.revision, stage=excluded.stage, updated_at=excluded.updated_at,
      object_id=excluded.object_id, metadata=excluded.metadata`,
      [
        tenantId,
        doc.id,
        doc.revision,
        doc.lifecycle?.state || "draft",
        doc.updatedAt || versions.at(-1).createdAt,
        object,
        store.encode(name, metadata),
      ],
    );
    await tx.client.query("DELETE FROM quill_approvals WHERE tenant_id=$1 AND contract_id=$2", [
      tenantId,
      doc.id,
    ]);
    for (const [i, step] of (approvals || []).entries()) {
      await tx.client.query(
        `INSERT INTO quill_approvals
        (tenant_id, contract_id, step_id, ordinal, status, due_at, payload) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          tenantId,
          doc.id,
          step.id,
          i,
          step.status,
          step.slaDueAt || null,
          store.encode(`approval/${doc.id}/${step.id}`, step),
        ],
      );
    }
  }
  async flush() {
    const { store, tx, tenantId } = this;
    for (const name of tx.dirty) {
      if (name === this.obligations) continue;
      const entry = tx.entries.get(name);
      const match =
        !/^(col-|project-|attach-)/.test(name) &&
        name.match(store.protectedMode ? /^doc-([a-z0-9-]+)\.enc$/ : /^([a-z0-9-]+)\.json$/);
      if (match) {
        if (entry) {
          check(entry.value.id === match[1], "Mismatched contract id.");
          await this.saveContract(name, entry.value);
        } else {
          await tx.client.query("DELETE FROM quill_contracts WHERE tenant_id=$1 AND contract_id=$2", [
            tenantId,
            match[1],
          ]);
        }
      } else if (!entry) {
        await tx.client.query("DELETE FROM quill_records WHERE tenant_id=$1 AND record_key=$2", [
          tenantId,
          name,
        ]);
      } else {
        const object = name.startsWith("attach-") ? this.writeObject(name, entry.value) : null;
        await tx.client.query(
          `INSERT INTO quill_records(tenant_id, record_key, payload, object_id)
          VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, record_key) DO UPDATE SET
          payload=excluded.payload, object_id=excluded.object_id`,
          [tenantId, name, object ? null : store.encode(name, entry.value), object],
        );
      }
    }
    if (tx.dirty.has(this.obligations)) {
      await tx.client.query("DELETE FROM quill_obligations WHERE tenant_id=$1", [tenantId]);
      for (const [i, o] of (tx.entries.get(this.obligations)?.value || []).entries()) {
        if (!this.has(store.docFile(o.docId))) continue;
        await tx.client.query(
          `INSERT INTO quill_obligations
          (tenant_id, contract_id, obligation_id, ordinal, status, due_on, payload) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
          [
            tenantId,
            o.docId,
            o.id,
            i,
            o.status,
            o.dueDate || null,
            store.encode(`obligation/${o.docId}/${o.id}`, o),
          ],
        );
      }
    }
    for (const event of tx.events) {
      await tx.client.query("INSERT INTO quill_workflow_events(tenant_id,payload) VALUES ($1,$2)", [
        tenantId,
        store.encode("workflow-event", event),
      ]);
    }
  }
}

export async function openPostgres(options, initialize) {
  const store = new Workspace(options);
  const marker = path.join(store.folder, ".quill-postgres");
  const pending = marker + ".pending";
  const existing = fs.existsSync(marker);
  const resume = !existing && fs.existsSync(pending);
  const tenant =
    existing || resume ? fs.readFileSync(existing ? marker : pending, "utf8") : store.id || randomUUID();
  check(
    /^[a-f0-9-]{36}$/.test(tenant) && (!store.id || store.id === tenant),
    "Invalid PostgreSQL workspace identity.",
  );
  const pool = new pg.Pool({ connectionString: options.databaseUrl, connectionTimeoutMillis: 5000 });
  pool.on("error", () => console.error("A PostgreSQL connection was interrupted."));
  try {
    await migrate(pool);
    const storage = new PostgresStorage(store, pool, tenant);
    store.storage = storage;
    const value = await storage.transaction(() => initialize(store), {
      initialize: !existing,
      reservation: !existing && !resume ? pending : undefined,
    });
    if (!existing) fs.renameSync(pending, marker);
    return value;
  } catch (error) {
    await pool.end();
    throw error;
  }
}
