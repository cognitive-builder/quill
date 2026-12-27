import { createHash } from "node:crypto";
import { check } from "./access.js";

const key = (...parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");
const instant = (s) =>
  typeof s === "string" && Number.isFinite(Date.parse(s)) ? new Date(s).toISOString() : null;
const foldName = (value) => String(value || "").trim().toLowerCase();

// The trigger time and source, not a mutable title, assignee or review
// revision, identify an occurrence. Never persist the display fields.
function reminders(tenantId, store, documents = visibleDocuments(store), recipient = null) {
  const titles = new Map();
  const jobs = new Map();
  const addressed = (username) => !store.protectedMode ||
    (Boolean(username) && (!recipient || recipient.username === username));
  const addressedApproval = (step) => {
    if (store.protectedMode) return addressed(step.assigneeUsername);
    const viewer = foldName(recipient?.name) || "alex morgan";
    return !step.assignee || foldName(step.assignee) === viewer;
  };
  function add(kind, docId, sourceId, label, dueAt, fireAt) {
    if (!sourceId || !fireAt) return;
    const id = key(tenantId, kind, docId, sourceId, fireAt);
    jobs.set(id, { id, kind, docId, sourceId, title: titles.get(docId), label, dueAt, fireAt });
  }
  for (const doc of documents) {
    titles.set(doc.id, doc.title);
    for (const step of doc.approvals || []) {
      if (step.status !== "pending" || !addressedApproval(step)) continue;
      const label = step.approverLabel || "Approval";
      const due = instant(step.slaDueAt);
      add("approval", doc.id, step.id, label, due, due);
      add("approval", doc.id, step.id, label, due, instant(step.lastNudgedAt));
    }
  }
  for (const item of store.readCollection("obligations", [])) {
    if (!titles.has(item.docId) || !addressed(item.ownerUsername) || !["open", "in_progress"].includes(item.status)) continue;
    const due = instant(item.dueDate);
    const label = item.category?.replaceAll("_", " ") || "Obligation";
    add("obligation", item.docId, item.id, label, due, instant(item.alertAt) || due);
  }
  return jobs;
}

// The caller holds the tenant transaction. Propagate errors so a failed tick
// rolls back in full and the next invocation can retry all due deliveries.
export async function processNotifications(client, tenantId, store, now = new Date()) {
  const jobs = [...reminders(tenantId, store).values()];
  await client.query(
    `WITH wanted AS (
       SELECT * FROM unnest($2::text[], $3::text[], $4::timestamptz[]) AS w(job_id, contract_id, fire_at)
     ), scheduled AS (
       INSERT INTO quill_notification_jobs (tenant_id, job_id, contract_id, fire_at)
       SELECT $1, w.job_id, w.contract_id, w.fire_at FROM wanted w
       WHERE NOT EXISTS (
         SELECT 1 FROM quill_notification_jobs j
         WHERE j.tenant_id = $1 AND j.job_id = w.job_id AND j.contract_id = w.contract_id
           AND j.cancelled_at IS NULL
       )
       ON CONFLICT (tenant_id, job_id) DO UPDATE SET cancelled_at = NULL, contract_id = EXCLUDED.contract_id
     )
     UPDATE quill_notification_jobs j SET cancelled_at = $5
     WHERE tenant_id = $1 AND cancelled_at IS NULL
       AND NOT EXISTS (SELECT 1 FROM wanted w WHERE w.job_id = j.job_id)`,
    [tenantId, jobs.map((j) => j.id), jobs.map((j) => j.docId), jobs.map((j) => j.fireAt), now],
  );
  const result = await client.query(
    `UPDATE quill_notification_jobs SET delivered_at = $2
     WHERE tenant_id = $1 AND delivered_at IS NULL AND cancelled_at IS NULL AND fire_at <= $2`,
    [tenantId, now],
  );
  return { delivered: result.rowCount };
}

// Neither the worker nor a bell refresh needs clause or version bodies.
function* visibleDocuments(store, ids) {
  if (store.reminderSources) {
    yield* store.reminderSources(ids);
  } else if (ids && store.load) {
    for (const id of ids) if (store.has(id)) yield store.load(id);
  } else {
    for (const doc of store.documents()) if (store.has(doc.id)) yield doc;
  }
}

export async function inbox(client, tenantId, store, actor, body = null) {
  check(!store.protectedMode || actor?.username, "Sign in to this workspace.", 401);
  const userId = key(tenantId, actor?.username ?? actor?.id ?? actor?.name ?? null);
  const delivered = new Map();
  let ids;
  if (client) {
    const { rows } = await client.query(
      `SELECT j.job_id, j.contract_id, r.read_at FROM quill_notification_jobs j
       LEFT JOIN quill_notification_reads r
         ON r.tenant_id = j.tenant_id AND r.job_id = j.job_id AND r.user_id = $2
       WHERE j.tenant_id = $1 AND j.contract_id IS NOT NULL
         AND j.cancelled_at IS NULL AND j.delivered_at IS NOT NULL`,
      [tenantId, userId],
    );
    ids = new Set(rows.map((row) => row.contract_id));
    for (const row of rows) delivered.set(row.job_id, Boolean(row.read_at));
  }
  const jobs = reminders(tenantId, store, visibleDocuments(store, ids), actor);
  let receipts;
  if (!client) {
    // Disk demos have no worker. Derive due items on demand, storing only receipts.
    const now = new Date().toISOString();
    receipts = store.readCollection("notification-reads", []);
    const read = new Set(receipts.filter((r) => r.userId === userId).map((r) => r.id));
    for (const job of jobs.values()) if (job.fireAt <= now) delivered.set(job.id, read.has(job.id));
  }

  // Recheck the live source even between worker ticks. A manual nudge and
  // an SLA crossing for the same pending step share one inbox slot.
  const latest = new Map();
  for (const [id, read] of delivered) {
    const job = jobs.get(id);
    if (!job) continue;
    const slot = JSON.stringify([job.kind, job.docId, job.sourceId]);
    if (!latest.has(slot) || latest.get(slot).fireAt < job.fireAt) latest.set(slot, { ...job, read });
  }
  const notifications = [...latest.values()].sort(
    (a, b) => b.fireAt.localeCompare(a.fireAt) || a.id.localeCompare(b.id),
  );
  if (body !== null) {
    check(
      typeof body.id === "string" && body.id && (!body.type || body.type === "read"),
      "Choose a notification.",
    );
    const item = notifications.find((n) => n.id === body.id);
    check(item, "Notification no longer available.", 404);
    if (!item.read) {
      if (client) {
        await client.query(
          `INSERT INTO quill_notification_reads (tenant_id, user_id, job_id)
           VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`,
          [tenantId, userId, item.id],
        );
      } else {
        store.writeCollection("notification-reads", [...receipts, { userId, id: item.id }]);
      }
      item.read = true;
    }
  }
  return { notifications, unread: notifications.filter((n) => !n.read).length };
}
