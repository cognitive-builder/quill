import { AsyncLocalStorage } from "node:async_hooks";
import { check } from "./access.js";
import { assistantSourceIds } from "./assistant.js";

const ACL = "matter-permissions";
const installed = new WeakMap();
const scopedLists = new Set(["obligations", "workflow-sessions", "families", "matrices", "assistant", "front-door-packets"]);
const workspaceRoutes = new Set([
  "/api/memory",
  "/api/workflows/runtime",
  "/api/v1/provenance",
  "/api/v1/webhooks",
  "/api/surfaces",
  "/api/mcp",
  "/mcp",
]);
const ledgerWriters = new Set([
  "/api/action",
  "/api/first-pass",
  "/api/lifecycle",
  "/api/esignature",
  "/api/crm",
  "/api/approvals",
  "/api/copilot",
  "/api/specialists",
  "/api/v1/obligations",
]);

function permit(ok) {
  check(ok, "Access denied.", 403);
}

// A link is never an access grant, even for a signed-in recipient.
export function checkEmailApprovalAccess(store, docId) {
  if (!store.protectedMode) return;
  const state = installed.get(store);
  permit(state);
  const restricted = state.context.run(null, () => Object.hasOwn(store.readCollection(ACL, {}), docId));
  check(!restricted, "Restricted matters require a decision in the workspace.", 403);
}

// Only workspace owners may see this directory or choose assignees. Routing
// itself uses the same eligibility check, including after a grant is removed.
export function assignableAccounts(store, docId) {
  if (!store.protectedMode) return null;
  const state = installed.get(store);
  permit(state && store.has(docId));
  const acl = state.context.run(null, () => store.readCollection(ACL, {}));
  const shared = !Object.hasOwn(acl, docId);
  const grants = acl[docId];
  return store.meta.users
    .filter(({ username, role }) => role === "owner" ||
      (role === "reviewer" && (shared || (Array.isArray(grants) && grants.includes(username)))))
    .map(({ username, name }) => ({ username, name }));
}

export function approvalRuntimeInfo(store, runtime) {
  const scope = installed.get(store)?.context.getStore();
  const info = runtime.info();
  // Aggregate counts refer to all workflows, not just the visible board.
  return scope?.hidden.size ? { kind: info.kind, durable: info.durable } : info;
}

// Missing entry = shared. An empty grant list is deliberately owners-only.
export function matterPermissions(store, actor, body) {
  permit(store.protectedMode && actor?.role === "owner");
  const users = store.meta.users
    .filter(({ role }) => role === "reviewer" || role === "viewer")
    .map(({ username, name, role }) => ({ username, name, role }));
  const eligible = new Set(users.map((user) => user.username));
  const acl = { ...store.readCollection(ACL, {}) };
  if (body !== null) {
    const { docId, restricted, grants = [] } = body || {};
    check(typeof docId === "string" && docId !== "sample" && store.has(docId), "Document not found", 404);
    check(
      typeof restricted === "boolean" &&
        Array.isArray(grants) &&
        (restricted || !grants.length) &&
        grants.length <= eligible.size &&
        new Set(grants).size === grants.length &&
        grants.every((username) => eligible.has(username)),
      "Choose a sharing option and valid workspace accounts.",
    );
    if (restricted) {
      // Invalidate outstanding links so re-sharing never revives them.
      const doc = store.load(docId);
      if (doc.approvals?.some((step) => step.emailTokenDigest && !step.emailTokenUsed)) {
        const approvals = doc.approvals.map((step) =>
          step.emailTokenDigest ? { ...step, emailTokenUsed: true } : step,
        );
        store.write(store.docFile(docId), { ...doc, approvals });
      }
      const collaboration = { ...store.readCollection("matter-collaboration", {}) };
      if (collaboration[docId]?.links?.some((link) => !link.revoked)) {
        collaboration[docId] = {
          ...collaboration[docId],
          links: collaboration[docId].links.map((link) =>
            link.revoked ? link : { ...link, revoked: true, digest: null },
          ),
        };
        store.writeCollection("matter-collaboration", collaboration);
      }
      acl[docId] = [...grants];
    } else delete acl[docId];
    store.writeCollection(ACL, acl);
    const state = installed.get(store);
    if (state) state.version++;
    store.log(actor, restricted ? "Updated restricted matter access" : "Shared matter with workspace", docId);
  }
  const matters = [];
  for (const { id, title, matter } of store.documents()) {
    if (id === "sample") continue;
    const restricted = Object.hasOwn(acl, id);
    const grants = restricted && Array.isArray(acl[id]) ? acl[id].filter((username) => eligible.has(username)) : [];
    matters.push({ id, title, matter, restricted, grants });
  }
  return { users, matters };
}

export function withMatterAccess(store, actor, callback) {
  if (!store.protectedMode) return callback();
  const state = installed.get(store);
  permit(state && ["owner", "reviewer", "viewer"].includes(actor?.role));
  if (actor.role === "owner") return state.context.run(null, callback);
  const acl = state.context.run(null, () => store.readCollection(ACL, {}));
  const hidden = new Set();
  for (const [id, grants] of Object.entries(acl)) {
    if (id !== "sample" && !(Array.isArray(grants) && grants.includes(actor.username))) hidden.add(id);
  }
  return state.context.run({ actor, hidden, version: state.version }, callback);
}

// A second process can change the ACL or join a project to a restricted
// matter without touching this process's in-memory version counters.
export function recheckMatterAccess(store, actor) {
  if (!store.protectedMode || actor.role === "owner") return;
  const state = installed.get(store);
  const scope = state?.context.getStore();
  permit(scope && scope.actor.username === actor.username);
  const current = withMatterAccess(store, actor, () => state.context.getStore().hidden);
  check(scope.version === state.version && scope.hidden.size === current.size &&
    [...current].every((id) => scope.hidden.has(id)), "Access changed. Refresh and try again.", 409);
  delete scope.projects;
}

// Call before dispatch. Global timer operations require their own owner
// check, unlike scoped reads/updates on the shared obligations endpoint.
export function checkMatterRoute(store, actor, route) {
  if (!store.protectedMode || actor?.role === "owner") return;
  const scope = installed.get(store)?.context.getStore();
  permit(scope && scope.actor.username === actor.username);
  if (!scope.hidden.size) return;
  permit(!workspaceRoutes.has(route));
  scope.route = route;
}

// Mixed matrices and families have their own names, notes and derived data.
// Treat the entire record as private, not just the matching row/member.
function privateIds(scope, name, rows, privateLinks) {
  const hidden = (id) => scope.hidden.has(id);
  const ids = new Set();
  const children = new Map();
  for (const row of rows) {
    if (name === "workflow-sessions" && row.pushedFromSessionId) {
      const parent = row.pushedFromSessionId;
      if (!children.has(parent)) children.set(parent, []);
      children.get(parent).push(row.id);
    }
    if (
      hidden(row.docId) ||
      hidden(row.linkedReviewId) ||
      (name === "matrices" && row.rows.some((cell) => hidden(cell.docId))) ||
      (name === "families" && row.members.some((m) => hidden(m.docId) || hidden(m.parentDocId))) ||
      (name === "assistant" &&
        (row.owner !== scope.actor.username ||
          row.turns.some(
            (turn) =>
              (turn.scope === "attachment" && privateLinks.has(turn.docId)) ||
              [...assistantSourceIds(turn)].some(hidden),
          )))
    )
      ids.add(row.id);
  }
  // Pushed sessions copy source answers, including through multiple pushes.
  for (const id of ids) for (const child of children.get(id) || []) ids.add(child);
  return ids;
}

function mergeList(scope, name, current, next, privateLinks) {
  permit(Array.isArray(next));
  const ids = privateIds(scope, name, current, privateLinks);
  const retained = current.filter((item) => ids.has(item.id));
  const denied = privateIds(scope, name, [...retained, ...next], privateLinks);
  permit(next.every((item) => !ids.has(item.id) && !denied.has(item.id)));
  // Keep the relative order of both sets and don't return retained rows.
  let index = 0;
  const merged = [];
  for (const item of current) {
    if (ids.has(item.id)) merged.push(item);
    else if (index < next.length) merged.push(next[index++]);
  }
  return merged.concat(next.slice(index));
}

function checkCollection(scope, name, write) {
  permit(name !== ACL);
  if (!scope.hidden.size) return;
  if (name === "memory") permit(!write);
  if (name === "webhooks" || name === "webhook-deliveries") {
    permit(["/api/lifecycle", "/api/approvals", "/api/action", "/api/first-pass"].includes(scope.route) &&
      (!write || name === "webhook-deliveries"));
  }
  // Never filter or rewrite the shared chain. The only trusted consumers
  // append audit events or return a verification boolean, not ledger data.
  if (name === "provenance") {
    permit(
      ledgerWriters.has(scope.route) ||
        scope.route === "/api/provenance" ||
        /^\/api\/v1\/contracts\/[^/]+$/.test(scope.route) ||
        /^\/api\/v1\/contracts\/[^/]+\/esignature$/.test(scope.route) ||
        /^\/api\/v1\/contracts\/[^/]+\/crm$/.test(scope.route) ||
        scope.route === "/api/v1/crm",
    );
  }
}

// Install once on the Workspace, not its storage adapter. Both local and PG
// repositories delegate to this.read/write. Run only synchronous internal
// operations outside the request view to avoid filtering or merging twice.
export function installMatterAccess(store) {
  if (!store.protectedMode || installed.has(store)) return store;
  const context = new AsyncLocalStorage();
  const state = { context, version: 0, projectVersion: 0 };
  installed.set(store, state);
  const raw = (work) => context.run(null, work);
  function wrap(method, scoped) {
    const original = store[method]?.bind(store);
    if (!original) return;
    store[method] = (...args) => {
      const scope = context.getStore();
      // Don't let a request resume after an ACL change with a stale view.
      check(!scope || scope.version === state.version, "Access changed. Refresh and try again.", 409);
      const result = scope ? scoped(scope, original, ...args) : original(...args);
      // A different request can link a shared project to a restricted
      // document while a local request is waiting for model output.
      if ((method === "write" || method === "removeFile") && args[0].startsWith("project-")) {
        state.projectVersion++;
      }
      return result;
    };
  }

  function projects(scope) {
    if (scope.projects?.version === state.projectVersion) return scope.projects;
    const ids = new Set(),
      links = new Map(),
      files = new Set();
    const visible = [];
    if (scope.hidden.size && store.projects) {
      for (const project of raw(() => [...store.projects()])) {
        if (!project.reviewIds?.some((id) => scope.hidden.has(id))) {
          visible.push(project);
          continue;
        }
        ids.add(project.id);
        for (const id of project.reviewIds) links.set(id, project.id);
        for (const item of project.attachments || []) files.add(store.attachFile(project.id, item.id));
      }
    }
    return (scope.projects = { ids, links, files, visible, version: state.projectVersion });
  }
  function visibleFile(scope, file) {
    if (file === store.collectionFile(ACL) || file === "access.enc") return false;
    if (!scope.hidden.size) return true;
    if (file.startsWith("doc-")) return !scope.hidden.has(file.slice(4, -4));
    if (file.startsWith("guest-")) {
      const rest = file.slice(6, file.endsWith(".enc") ? -4 : -5);
      const split = rest.indexOf("--");
      return split > 0 && !scope.hidden.has(rest.slice(0, split));
    }
    if (file.startsWith("project-")) return !projects(scope).ids.has(file.slice(8, -4));
    if (file.startsWith("attach-")) return !projects(scope).files.has(file);
    return true;
  }
  function exposedDoc(scope, doc) {
    if (!doc.settings?.projectId || !projects(scope).ids.has(doc.settings.projectId)) return doc;
    const { projectId, ...settings } = doc.settings;
    return { ...doc, settings };
  }
  function writableProject(scope, project) {
    const { ids, links } = projects(scope);
    check(!ids.has(project.id), "Project not found", 404);
    permit(!project.reviewIds?.some((id) => scope.hidden.has(id) || links.has(id)));
  }

  wrap("has", (s, has, id) => !s.hidden.has(id) && has(id));
  wrap("load", (s, load, id) => {
    check(!s.hidden.has(id), "Document not found", 404);
    return exposedDoc(s, load(id));
  });
  wrap("documents", (s, documents) => {
    if (!s.hidden.size) return documents();
    // Workspace enumerates this.files() before this.load(). Exclude hidden
    // keys before opening any document bodies, including PG object files.
    const docs = store.files ? [...documents()] : raw(() => [...documents()]);
    return docs
      .filter((d) => !s.hidden.has(d.id))
      .map((d) => exposedDoc(s, d))
      .values();
  });
  wrap("hasProject", (s, has, id) => !projects(s).ids.has(id) && has(id));
  wrap("loadProject", (s, load, id) => {
    check(!projects(s).ids.has(id), "Project not found", 404);
    return load(id);
  });
  wrap("projects", (s, list) => (s.hidden.size ? projects(s).visible.values() : list()));
  wrap("projectForReview", (s, get, id) => (s.hidden.has(id) || projects(s).links.has(id) ? null : get(id)));
  wrap("loadAttachment", (s, load, id, file) => {
    check(!projects(s).ids.has(id), "Attachment not found", 404);
    return load(id, file);
  });
  wrap("unlinkReview", (s, unlink, id, options) => {
    check(!s.hidden.has(id) && !projects(s).links.has(id), "Document not found", 404);
    return unlink(id, options);
  });
  wrap("readUsage", (s, read) => read().filter((row) => !s.hidden.has(row.documentId)));
  wrap("logUsage", (s, log, actor, action, id, extra) => {
    check(!s.hidden.has(id), "Document not found", 404);
    return raw(() => log(actor, action, id, extra));
  });

  wrap("readCollection", (s, read, name, fallback) => {
    checkCollection(s, name, false);
    // ROI and Copilot can still run on visible documents without shared memory.
    if (s.hidden.size && name === "memory") return { version: 2, counterparties: {}, outcomes: [], decisions: [], edits: [], resets: [] };
    // Fallback factories can call back into the store. Keep them scoped.
    let data = raw(() => read(name));
    if (data === undefined) data = typeof fallback === "function" ? fallback() : structuredClone(fallback);
    if (!s.hidden.size || !scopedLists.has(name) || data == null) return data;
    const ids = privateIds(s, name, data, name === "assistant" && projects(s).links);
    return data.filter((item) => !ids.has(item.id));
  });
  wrap("writeCollection", (s, write, name, data) => {
    checkCollection(s, name, true);
    if (!s.hidden.size || !scopedLists.has(name)) return raw(() => write(name, data));
    permit(s.actor.role === "reviewer" || name === "assistant");
    const previous = raw(() => store.readCollection(name, []));
    const merged = mergeList(s, name, previous, data, name === "assistant" && projects(s).links);
    raw(() => write(name, merged));
    return data;
  });

  wrap("files", (s, files) => files().filter((file) => visibleFile(s, file)));
  wrap("exists", (s, exists, file) => visibleFile(s, file) && exists(file));
  wrap("removeFile", (s, remove, file) => {
    permit(s.actor.role === "reviewer" && !file.startsWith("col-") && !file.startsWith("doc-"));
    check(visibleFile(s, file), "Record not found.", 404);
    return remove(file);
  });
  wrap("read", (s, read, file) => {
    if (file.startsWith("col-")) return store.readCollection(file.slice(4, -4));
    check(visibleFile(s, file), "Record not found.", 404);
    const data = read(file);
    return file.startsWith("doc-") ? exposedDoc(s, data) : data;
  });
  wrap("write", (s, write, file, data) => {
    if (file.startsWith("col-")) return store.writeCollection(file.slice(4, -4), data);
    if (file.startsWith("doc-")) {
      check(visibleFile(s, file) && !s.hidden.has(data.id), "Document not found", 404);
      permit(s.actor.role === "reviewer" && file === store.docFile(data.id));
      const { ids, links } = projects(s);
      permit(!ids.has(data.settings?.projectId));
      // Editing an otherwise shared matter must not silently detach it from
      // a mixed project whose id was omitted from the request's document.
      if (links.has(data.id)) {
        data = { ...data, settings: { ...data.settings, projectId: links.get(data.id) } };
      }
    } else if (file.startsWith("project-")) {
      permit(s.actor.role === "reviewer" && file === store.projectFile(data.id));
      writableProject(s, data);
    } else if (file.startsWith("attach-")) {
      permit(s.actor.role === "reviewer" && file === store.attachFile(data.projectId, data.id));
      check(visibleFile(s, file) && !projects(s).ids.has(data.projectId), "Attachment not found", 404);
    }
    return write(file, data);
  });
  return store;
}
