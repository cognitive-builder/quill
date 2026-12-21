import { latestWordRoundTrip } from "../domain/rounds.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createCipheriv,
  createDecipheriv,
  createHmac,
  randomBytes,
  randomUUID,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";

const derive = promisify(scrypt);
const hours = 3600_000;
const lifetime = 8 * hours;
const allowed = new Set([
  "comment",
  "reply",
  "resolve",
  "propose",
  "run",
  "decide",
  "undo",
  "escalate",
  "native",
  "import",
  "sample",
  "round",
  "return",
  "returnDecision",
  "redlines",
  "reviseRedline",
  "insertMissing",
  "rewrite",
  "linkProject",
  "vendor",
  "applyConsistencyFix",
]);

export function check(ok, message, status = 400) {
  if (!ok) throw Object.assign(new Error(message), { status });
}

function write(file, bytes) {
  const tmp = file + "." + randomUUID() + ".tmp";
  try {
    fs.writeFileSync(tmp, bytes, { mode: 0o600, flag: "wx" });
    fs.renameSync(tmp, file);
  } finally {
    fs.rmSync(tmp, { force: true });
  }
}

function inside(folder, target) {
  const relative = path.relative(folder, target);
  return (
    relative === "" ||
    (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative))
  );
}

// The public workspace ID identifies the key, not an account or a session.
function keyPath(folder, id, keyFile) {
  const file = keyFile || path.join(os.homedir(), ".quill-keys", id + ".key");
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const parent = fs.realpathSync(path.dirname(file));
  check(
    !inside(folder, parent) && !inside(path.resolve("dist"), parent),
    "Keep QUILL_KEY_FILE outside the workspace and dist.",
  );
  check(!fs.existsSync(file) || !fs.lstatSync(file).isSymbolicLink(), "Use a regular key file.");
  return file;
}

function identity({ username, name, role }) {
  return { username, name, role };
}

// Never promote a legacy display label into an access-bearing account. Keep
// the original as historical context when the record is next persisted.
function normalizeOwner(record) {
  if (Object.hasOwn(record, "ownerUsername")) return record;
  return { ...record, legacyOwner: record.owner, owner: null, ownerUsername: null };
}

function pendingEdits(doc) {
  return (doc.changes || [])
    .filter((c) => c.status === "tracked" || c.status === "proposed")
    .map((c) => [c.clauseId, c.status]);
}

// Listing and citation fields that otherwise require opening the immutable body.
// Keep last-version time separate from administrative edits and creation.
export function reviewIndexFields(doc) {
  const latest = doc.rounds?.at(-1);
  return {
    createdAt: doc.createdAt || doc.versions[0].createdAt,
    versionAt: doc.versions.at(-1).createdAt,
    lastRound: latest?.name || "",
    hasReturn: Boolean(latest?.returns?.length),
    lastWordVersion: latestWordRoundTrip(doc)?.n || null,
    pendingEdits: pendingEdits(doc),
  };
}

// Only the status, never proposed wording, belongs in a citation warning.
export function citationState(store, id) {
  check(store.has(id), "Document not found.", 404);
  const row = store.storage?.contractMetadata?.(store.docFile(id), false);
  if (row?.indexFields?.pendingEdits)
    return { revision: row.revision, pending: new Map(row.indexFields.pendingEdits) };
  const doc = store.load(id);
  return { revision: doc.revision, pending: new Map(pendingEdits(doc)) };
}

function validatePassword(password) {
  check(
    typeof password === "string" && password.trim().length >= 12 && password.length <= 256,
    "Use a passphrase of 12–256 characters.",
  );
}

async function hash(password, salt) {
  return derive(password, Buffer.from(salt, "hex"), 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 ** 2 });
}

async function account({ username, name, password, role }) {
  check(
    typeof username === "string" && /^[a-z0-9][a-z0-9_.-]{1,39}$/i.test(username),
    "Use 2–40 letters, numbers, dots, hyphens or underscores for the username.",
  );
  check(
    typeof name === "string" && name.trim() && name.length <= 80 && !/[\u0000-\u001f]/.test(name),
    "Enter a display name up to 80 characters.",
  );
  check(["owner", "reviewer", "viewer"].includes(role), "Select a valid role.");
  validatePassword(password);
  const salt = randomBytes(16).toString("hex");
  return {
    username: username.toLowerCase(),
    name: name.trim(),
    role,
    salt,
    digest: (await hash(password, salt)).toString("hex"),
  };
}

// One instance per local server. No keys, account records or sessions are shared between workspaces.
export class Workspace {
  sessions = new Map();
  failures = [];
  computing = 0;
  onRevoke = () => {};

  static async init(options, owner) {
    const user = await account({ ...owner, role: "owner" });
    const workspace = new Workspace({ ...options, protectedMode: true }, user);
    return workspace;
  }

  constructor({ folder, protectedMode = false, keyFile, now = Date.now, databaseUrl }, initialOwner) {
    this.now = now;
    this.protectedMode = protectedMode;
    fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
    this.folder = fs.realpathSync(folder);
    check(!inside(path.resolve("dist"), this.folder), "Keep workspace data outside dist.");
    const postgres = path.join(this.folder, ".quill-postgres");
    const migrated = fs.existsSync(postgres);
    check(
      databaseUrl || !(migrated || fs.existsSync(postgres + ".pending")),
      "This workspace uses PostgreSQL. Set QUILL_DATABASE_URL before opening it.",
    );
    const marker = path.join(this.folder, "workspace.id");
    if (!protectedMode) {
      check(
        !fs.existsSync(marker) && !fs.existsSync(path.join(this.folder, "access.enc")),
        "Protected workspace. Restart with --protected.",
      );
      if (!migrated) this.ai = this.readAiFile();
      return;
    }
    if (initialOwner) {
      check(!fs.readdirSync(this.folder).length, "Initialize in an empty workspace folder.");
      this.id = randomUUID();
      const file = keyPath(this.folder, this.id, keyFile);
      this.key = randomBytes(32);
      fs.writeFileSync(file, this.key, { flag: "wx", mode: 0o600 });
      fs.writeFileSync(marker, this.id, { flag: "wx", mode: 0o600 });
      this.meta = { users: [initialOwner], days: 0, activity: [], ai: { enabled: false } };
      this.log(initialOwner, "Initialized workspace");
      this.keyFile = file;
    } else {
      check(fs.existsSync(marker), 'Run node server.js --init username "Full Name" first.');
      this.id = fs.readFileSync(marker, "utf8");
      check(/^[a-f0-9-]{36}$/.test(this.id), "Invalid workspace ID.");
      this.key = fs.readFileSync(keyPath(this.folder, this.id, keyFile));
      if (!migrated) this.meta = this.read("access.enc");
    }
  }

  decode(name, data) {
    if (!this.protectedMode) return JSON.parse(data);
    const decipher = createDecipheriv("aes-256-gcm", this.key, data.subarray(0, 12));
    decipher.setAAD(Buffer.from(this.id + "/" + name));
    decipher.setAuthTag(data.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]));
  }

  encode(name, value) {
    const data = JSON.stringify(value);
    if (!this.protectedMode) return Buffer.from(data);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", this.key, iv);
    cipher.setAAD(Buffer.from(this.id + "/" + name));
    const payload = Buffer.concat([cipher.update(data), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), payload]);
  }

  read(name) {
    if (this.storage) return this.storage.read(name);
    return this.decode(name, fs.readFileSync(path.join(this.folder, name)));
  }

  write(name, value) {
    if (this.storage) return this.storage.write(name, value);
    write(path.join(this.folder, name), this.encode(name, value));
  }

  files() {
    return this.storage ? this.storage.files() : fs.readdirSync(this.folder);
  }

  exists(name) {
    return this.storage ? this.storage.has(name) : fs.existsSync(path.join(this.folder, name));
  }

  removeFile(name) {
    if (this.storage) return this.storage.remove(name);
    fs.rmSync(path.join(this.folder, name), { force: true });
  }

  afterCommit(action) {
    if (this.storage) this.storage.afterCommit(action);
    else action();
  }

  outsideTransaction(work) {
    return this.storage ? this.storage.outsideTransaction(work) : work();
  }

  docFile(id) {
    check(typeof id === "string" && /^[a-z0-9-]{1,60}$/.test(id), "Document not found", 404);
    return this.protectedMode ? `doc-${id}.enc` : `${id}.json`;
  }

  has(id) {
    return this.exists(this.docFile(id));
  }

  load(id) {
    check(this.has(id), "Document not found", 404);
    const doc = this.read(this.docFile(id));
    if (!this.protectedMode) return doc;
    for (const step of doc.approvals || []) {
      if (step.assignee && !step.assigneeUsername && ["pending", "waiting_dependency"].includes(step.status)) {
        step.legacyAssignee = step.assignee;
        step.assignee = null;
      }
    }
    return normalizeOwner(doc);
  }

  *documentIds() {
    const pattern = this.protectedMode ? /^doc-([a-z0-9-]{1,60})\.enc$/ : /^([a-z0-9-]{1,60})\.json$/;
    for (const file of this.files()) {
      if (/^(project-|attach-|col-|ai\.)/.test(file)) continue;
      const match = file.match(pattern);
      if (match) yield match[1];
    }
  }

  *documents() {
    for (const id of this.documentIds()) yield this.load(id);
  }

  *reviewIndex() {
    for (const id of this.documentIds()) {
      if (!this.has(id)) continue;
      const row = this.storage?.contractMetadata(this.docFile(id), false);
      // Old PostgreSQL records acquire their projection on the next save.
      const doc = row?.indexFields ? row : this.load(id);
      const { createdAt, versionAt, lastRound, hasReturn, lastWordVersion } =
        row?.indexFields || reviewIndexFields(doc);
      const { title, matter, revision, owner, ownerUsername } = this.protectedMode ? normalizeOwner(doc) : doc;
      yield {
        id, title, matter, revision, owner, ownerUsername, createdAt, versionAt, updatedAt: doc.updatedAt || versionAt,
        lastRound, round: lastRound, hasReturn, lastWordVersion: lastWordVersion || null,
      };
    }
  }

  *savedPolicies() {
    for (const id of this.documentIds()) {
      if (!this.has(id)) continue;
      const doc = this.storage?.contractMetadata(this.docFile(id), false) || this.load(id);
      yield* doc.policies || [];
    }
  }

  *playbookHistoryDocs() {
    for (const id of this.documentIds()) {
      if (!this.has(id)) continue;
      // PostgreSQL keeps review findings in contract metadata. Listing
      // playbooks must not open version objects just to score history.
      yield this.storage?.contractMetadata(this.docFile(id), false) || this.load(id);
    }
  }

  *reminderSources(ids = this.documentIds()) {
    for (const id of ids) {
      // Explicit ids come from tenant-wide jobs. Check the current request's
      // matter grants before decoding even the title or approval steps.
      if (!this.has(id)) continue;
      const { title, approvals } = this.storage?.contractMetadata(this.docFile(id)) || this.load(id);
      yield { id, title, approvals };
    }
  }

  collectionFile(name) {
    check(typeof name === "string" && /^[a-z0-9-]{1,60}$/.test(name), "Invalid collection name.", 400);
    return this.protectedMode ? `col-${name}.enc` : `col-${name}.json`;
  }

  readCollection(name, fallback) {
    const file = this.collectionFile(name);
    if (!this.exists(file)) {
      return typeof fallback === "function" ? fallback() : structuredClone(fallback);
    }
    const value = this.read(file);
    return this.protectedMode && name === "obligations"
      ? value.map((item) => item.owner ? normalizeOwner(item) : item)
      : value;
  }

  writeCollection(name, data) {
    this.write(this.collectionFile(name), data);
    return data;
  }

  approvalSecret() {
    if (this.key) {
      return createHmac("sha256", this.key).update("quill-approval-hmac-v1", "utf8").digest("hex");
    }
    const rec = this.readCollection("hmac-secret", null);
    if (rec?.secret) return rec.secret;
    const secret = randomBytes(32).toString("hex");
    this.writeCollection("hmac-secret", { secret });
    return secret;
  }

  workflowJournalKey() {
    if (!this.key) return null;
    return createHmac("sha256", this.key).update("quill-workflow-journal-v1", "utf8").digest();
  }

  projectFile(id) {
    check(typeof id === "string" && /^[a-z0-9-]{1,60}$/.test(id), "Project not found", 404);
    return this.protectedMode ? `project-${id}.enc` : `project-${id}.json`;
  }

  attachFile(projectId, attachmentId) {
    check(
      typeof projectId === "string" &&
        /^[a-z0-9-]{1,60}$/.test(projectId) &&
        typeof attachmentId === "string" &&
        /^[a-z0-9-]{1,60}$/.test(attachmentId),
      "Attachment not found",
      404,
    );
    return this.protectedMode
      ? `attach-${projectId}-${attachmentId}.enc`
      : `attach-${projectId}-${attachmentId}.json`;
  }

  hasProject(id) {
    return this.exists(this.projectFile(id));
  }

  loadProject(id) {
    check(this.hasProject(id), "Project not found", 404);
    return this.read(this.projectFile(id));
  }

  saveProject(project) {
    this.write(this.projectFile(project.id), project);
    return project;
  }

  *projects() {
    const pattern = this.protectedMode
      ? /^project-([a-z0-9-]{1,60})\.enc$/
      : /^project-([a-z0-9-]{1,60})\.json$/;
    for (const file of this.files()) {
      const match = file.match(pattern);
      if (match) yield this.loadProject(match[1]);
    }
  }

  projectForReview(reviewId) {
    for (const project of this.projects()) if (project.reviewIds?.includes(reviewId)) return project;
    return null;
  }

  loadAttachment(projectId, attachmentId) {
    const name = this.attachFile(projectId, attachmentId);
    check(this.exists(name), "Attachment not found", 404);
    return this.read(name);
  }

  saveAttachment(file) {
    this.write(this.attachFile(file.projectId, file.id), file);
    return file;
  }

  attachmentsFor(project) {
    return (project?.attachments || []).map((item) => this.loadAttachment(project.id, item.id));
  }

  deleteProjectFiles(project) {
    if (!project) return;
    for (const item of project.attachments || []) {
      this.removeFile(this.attachFile(project.id, item.id));
    }
    this.removeFile(this.projectFile(project.id));
  }

  unlinkReview(reviewId, { keepOrphans = false } = {}) {
    for (const project of [...this.projects()]) {
      if (!project.reviewIds?.includes(reviewId)) continue;
      const reviewIds = project.reviewIds.filter((id) => id !== reviewId);
      if (!reviewIds.length && !keepOrphans) this.deleteProjectFiles(project);
      else this.saveProject({ ...project, reviewIds, updatedAt: new Date(this.now()).toISOString() });
    }
  }

  usageFile() {
    return "ai.usage";
  }

  readUsage() {
    if (this.protectedMode) return this.meta?.usage || [];
    if (!this.exists(this.usageFile())) return [];
    try {
      const rows = this.read(this.usageFile());
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  }

  logUsage(actor, action, documentId, extra = {}) {
    const entry = {
      at: new Date(this.now()).toISOString(),
      actor: actor?.username || actor?.name || "Local demo",
      action,
      documentId: documentId || null,
      provider: extra.provider || null,
      promptVersion: extra.promptVersion || null,
    };
    const usage = [entry, ...this.readUsage()].slice(0, 1000);
    if (this.protectedMode) {
      this.log(actor, action, documentId, { usage });
      return entry;
    }
    this.write(this.usageFile(), usage);
    return entry;
  }

  readAiFile() {
    if (!this.exists("ai.settings")) return { enabled: false };
    try {
      return { enabled: Boolean(this.read("ai.settings").enabled) };
    } catch {
      return { enabled: false };
    }
  }

  aiEnabled() {
    return this.protectedMode ? Boolean(this.meta?.ai?.enabled) : Boolean(this.ai?.enabled);
  }

  setAi(actor, enabled) {
    check(typeof enabled === "boolean", "Choose whether cited AI answers are on.");
    check(!this.protectedMode || actor.role === "owner", "Only owners can manage this workspace.", 403);
    if (this.protectedMode) {
      this.log(actor, enabled ? "Enabled cited AI answers" : "Disabled cited AI answers", null, {
        ai: { enabled },
      });
      return { enabled };
    }
    this.ai = { enabled };
    this.write("ai.settings", this.ai);
    return { enabled };
  }

  log(actor, event, documentId, patch) {
    if (!this.protectedMode) return;
    const entry = {
      at: new Date(this.now()).toISOString(),
      actor: actor?.username || "System",
      event,
      documentId,
    };
    const meta = { ...this.meta, ...patch, activity: [entry, ...this.meta.activity.slice(0, 999)] };
    this.write("access.enc", meta);
    this.meta = meta;
  }

  cookieName(req) {
    return `quill_${this.id}_${req.socket.encrypted ? "tls" : "local"}`;
  }

  token(req) {
    const prefix = this.cookieName(req) + "=";
    return req.headers.cookie
      ?.split(/;\s*/)
      .find((c) => c.startsWith(prefix))
      ?.slice(prefix.length);
  }

  cookie(req, res, value) {
    const flags = req.socket.encrypted ? "Secure; SameSite=None; Partitioned" : "SameSite=Strict";
    res.setHeader(
      "Set-Cookie",
      `${this.cookieName(req)}=${value}; Path=/api; Max-Age=${value ? lifetime / 1000 : 0}; HttpOnly; ${flags}`,
    );
  }

  revoke(token) {
    if (this.sessions.delete(token)) this.onRevoke(token);
  }

  session(req) {
    if (!this.protectedMode) return { protectedMode: false, role: "owner", name: null };
    const token = this.token(req);
    const session = this.sessions.get(token);
    if (session && session.expires <= this.now()) this.revoke(token);
    const active = this.sessions.get(token);
    const user = active && this.meta.users.find((u) =>
      u.username === active.username && u.role !== "disabled" && (u.sessionVersion || 0) === active.version);
    if (active && !user) this.revoke(token);
    return { protectedMode: true, ...(user && identity(user)) };
  }

  require(req, owner = false) {
    const user = this.session(req);
    check(user.role, "Sign in to this workspace.", 401);
    check(!owner || user.role === "owner", "Only owners can manage this workspace.", 403);
    return user;
  }

  authorize(actor, type) {
    if (actor.role === "owner" || (actor.role === "reviewer" && allowed.has(type))) return;
    this.log(actor, "Denied document change");
    check(false, "Your role does not allow this change.", 403);
  }

  async login(req, res, { username, password }) {
    this.failures = this.failures.filter((at) => at > this.now() - 60_000);
    check(this.failures.length < 10 && this.computing < 3, "Too many attempts. Try again in a minute.", 429);
    check(
      typeof username === "string" && typeof password === "string" && password.length <= 256,
      "Enter your username and passphrase.",
    );
    const login = username.trim().toLowerCase();
    const before = this.meta.users.find((u) => u.username === login);
    const candidate = before || this.meta.users[0];
    this.computing++;
    let digest;
    try {
      digest = await this.outsideTransaction(() => hash(password, candidate.salt));
    } finally {
      this.computing--;
    }
    // An administrator can remove access while derivation is running.
    const user = this.meta.users.find((u) => u.username === login);
    if (
      !timingSafeEqual(digest, Buffer.from(candidate.digest, "hex")) ||
      !before || !user || user.role === "disabled" || user.role !== before.role ||
      user.salt !== before.salt || user.digest !== before.digest || user.sessionVersion !== before.sessionVersion
    ) {
      this.failures.push(this.now());
      this.log(null, "Failed sign-in");
      check(false, "Incorrect username or passphrase.", 401);
    }
    this.log(user, "Signed in");
    this.revoke(this.token(req));
    const token = randomBytes(32).toString("hex");
    this.sessions.set(token, {
      username: user.username, version: user.sessionVersion || 0, expires: this.now() + lifetime,
    });
    this.cookie(req, res, token);
    return { protectedMode: true, ...identity(user) };
  }

  logout(req, res) {
    const user = this.session(req);
    this.revoke(this.token(req));
    this.cookie(req, res, "");
    if (user.role) this.log(user, "Signed out");
    return { protectedMode: true };
  }

  details(actor) {
    const { days, users, activity } = this.meta;
    return actor.role === "owner" ? { days, users: users.map(identity), activity } : { days };
  }

  async add(req, body) {
    this.require(req, true);
    const user = await this.outsideTransaction(() => account(body));
    const owner = this.require(req, true);
    const { users } = this.meta;
    check(
      !users.some((u) => u.username === user.username),
      "That username is already in use.",
      409,
    );
    this.log(owner, `Added ${user.username} as ${user.role}`, null, { users: [...users, user] });
  }

  setRole(owner, { username, role }) {
    check(["owner", "reviewer", "viewer", "disabled"].includes(role), "Select a valid role.");
    const { users } = this.meta;
    const target = users.find((u) => u.username === username);
    check(target && username !== owner.username, "Select another account.");
    const next = users.map((u) => (u === target ? { ...u, role, sessionVersion: (u.sessionVersion || 0) + 1 } : u));
    this.log(owner, `Changed ${username} to ${role}`, null, { users: next });
    for (const [token, session] of this.sessions) if (session.username === username) this.revoke(token);
  }
}
