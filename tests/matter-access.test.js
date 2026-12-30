import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { Workspace } from "../src/server/access.js";
import {
  checkEmailApprovalAccess,
  checkMatterRoute,
  installMatterAccess,
  matterPermissions,
  withMatterAccess,
} from "../src/server/matter-access.js";
import { appendProvenanceEntry, createProvenanceLedger, verifyProvenanceChain } from "../src/domain/provenance.js";

const owner = { username: "alex", name: "Alex", role: "owner" };
const reviewer = { username: "sue", name: "Sue", role: "reviewer" };
const viewer = { username: "ted", name: "Ted", role: "viewer" };
const missing = { status: 404, message: "Document not found" };
const denied = { status: 403, message: "Access denied." };

function workspace(t, { demo = false, catalog = false } = {}) {
  const root = mkdtempSync(join(tmpdir(), "quill-matter-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const options = { folder: join(root, "workspace"), protectedMode: !demo, keyFile: join(root, "key") };
  const store = new Workspace(options, demo ? undefined : owner);
  if (!demo) {
    store.meta.users.push({ ...reviewer, digest: "private" }, viewer, { username: "old", role: "disabled" });
  }
  if (catalog) {
    // Mimic the synchronous per-transaction PostgreSQL record catalog.
    const entries = new Map();
    store.storage = {
      files: () => [...entries.keys()],
      has: (key) => entries.has(key),
      read: (key) => structuredClone(entries.get(key)),
      write: (key, value) => entries.set(key, structuredClone(value)),
      remove: (key) => entries.delete(key),
    };
  }
  installMatterAccess(store);
  for (const id of ["sample", "shared", "restricted"]) {
    store.write(store.docFile(id), { id, title: `Review ${id}`, settings: {}, revision: 1 });
  }
  return store;
}

const restrict = (store, grants = []) =>
  matterPermissions(store, owner, { docId: "restricted", restricted: true, grants });
const listed = (store) => [...store.documents()].map((doc) => doc.id).sort();

test("demo is unchanged and protected workspaces start shared", (t) => {
  for (const demo of [true, false]) {
    const store = workspace(t, { demo });
    const before = store.load;
    installMatterAccess(store);
    assert.equal(store.load, before);
    if (demo) {
      assert.equal(store.load, Workspace.prototype.load);
      assert.throws(() => matterPermissions(store, owner, null), denied);
      store.writeCollection("matter-permissions", { restricted: [] });
    }
    withMatterAccess(store, reviewer, () => {
      checkMatterRoute(store, reviewer, "/api/memory");
      assert.deepEqual(listed(store), ["restricted", "sample", "shared"]);
      assert.equal(store.load("restricted").revision, 1);
    });
  }
});

test("owners manage explicit account grants without exposing account storage or restricting sample", (t) => {
  const store = workspace(t);
  const result = matterPermissions(store, owner, null);
  assert.deepEqual(result.users, [reviewer, viewer]);
  assert.equal(result.matters.length, 2);
  assert.ok(result.matters.every((item) => !item.restricted && !item.grants.length));
  assert.throws(() => matterPermissions(store, reviewer, null), denied);
  assert.throws(() => matterPermissions(store, viewer, { docId: "shared", restricted: true }), denied);
  for (const grants of [["old"], ["alex"], ["Sue"], ["unknown"], ["sue", "sue"], "sue"]) {
    assert.throws(() => restrict(store, grants), { status: 400 });
  }
  for (const docId of ["sample", "absent"]) {
    assert.throws(() => matterPermissions(store, owner, { docId, restricted: true }), missing);
  }
  assert.deepEqual(store.readCollection("matter-permissions", {}), {});
  restrict(store, ["ted"]);
  assert.deepEqual(store.readCollection("matter-permissions"), { restricted: ["ted"] });
  withMatterAccess(store, viewer, () => {
    assert.equal(store.load("restricted").revision, 1);
    assert.throws(() => store.authorize(viewer, "comment"), { status: 403 });
    assert.throws(() => store.write(store.docFile("restricted"), store.load("restricted")), denied);
  });
  withMatterAccess(store, reviewer, () => {
    assert.throws(() => store.readCollection("matter-permissions"), denied);
    assert.throws(() => store.writeCollection("matter-permissions", {}), denied);
    assert.throws(() => store.load("restricted"), missing);
  });
  restrict(store, ["sue"]);
  withMatterAccess(store, reviewer, () => {
    store.authorize(reviewer, "comment");
    store.write(store.docFile("restricted"), { ...store.load("restricted"), revision: 2 });
    assert.throws(() => store.authorize(reviewer, "approve"), { status: 403 });
  });
  matterPermissions(store, owner, { docId: "restricted", restricted: false });
  withMatterAccess(store, viewer, () => assert.equal(store.load("restricted").revision, 2));
});

test("restricting a matter disables email approvals and retires outstanding links before re-sharing", (t) => {
  const store = workspace(t);
  const doc = store.load("restricted");
  const pending = { status: "pending", emailTokenDigest: "fixture", emailTokenUsed: false };
  store.write(store.docFile(doc.id), { ...doc, approvals: [pending] });
  checkEmailApprovalAccess(store, doc.id);
  restrict(store, [reviewer.username]);
  assert.throws(() => checkEmailApprovalAccess(store, doc.id), { status: 403 });
  withMatterAccess(store, reviewer, () => {
    assert.ok(store.has(doc.id));
    assert.throws(() => checkEmailApprovalAccess(store, doc.id), { status: 403 });
    checkEmailApprovalAccess(store, "shared");
  });
  matterPermissions(store, owner, { docId: doc.id, restricted: false });
  checkEmailApprovalAccess(store, doc.id);
  assert.deepEqual(store.load(doc.id).approvals, [{ ...pending, emailTokenUsed: true }]);
});

test("parallel requests, nested owner work and background maintenance keep distinct views", async (t) => {
  const store = workspace(t);
  restrict(store, ["ted"]);
  const views = await Promise.all(
    [reviewer, owner, viewer].map((actor) =>
      withMatterAccess(store, actor, async () => {
        await Promise.resolve();
        assert.ok(withMatterAccess(store, owner, () => store.has("restricted")));
        return listed(store);
      }),
    ),
  );
  assert.deepEqual(views, [["sample", "shared"], listed(store), listed(store)]);
  assert.ok(store.has("restricted"));
  const inFlight = withMatterAccess(store, viewer, async () => {
    assert.ok(store.has("restricted"));
    await Promise.resolve();
    return store.load("restricted");
  });
  restrict(store);
  await assert.rejects(inFlight, { status: 409 });
  withMatterAccess(store, viewer, () => assert.equal(store.has("restricted"), false));
});

test("fallback factories stay scoped and usage logging preserves hidden history", (t) => {
  const store = workspace(t);
  restrict(store);
  store.logUsage(owner, "First pass", "restricted");
  withMatterAccess(store, reviewer, () => {
    assert.deepEqual(
      store.readCollection("empty", () => listed(store)),
      ["sample", "shared"],
    );
    store.logUsage(reviewer, "First pass", "shared");
    assert.deepEqual(
      store.readUsage().map((row) => row.documentId),
      ["shared"],
    );
  });
  assert.deepEqual(
    store.readUsage().map((row) => row.documentId),
    ["shared", "restricted"],
  );
});

for (const catalog of [false, true]) {
  const backend = catalog ? "catalog" : "disk";
  test(`${backend}: scope direct and linked reads and preserve mixed projects on shared edits`, (t) => {
    const store = workspace(t, { catalog });
    const file = { projectId: "mixed", id: "notes", text: "Project notes" };
    const mixed = { id: "mixed", reviewIds: ["shared", "restricted"], attachments: [{ id: file.id }] };
    store.saveProject(mixed);
    store.saveAttachment(file);
    store.saveProject({ id: "open", reviewIds: ["sample"], attachments: [] });
    store.write(store.docFile("shared"), { ...store.load("shared"), settings: { projectId: mixed.id } });
    const thread = {
      id: "a",
      owner: "sue",
      turns: [{ scope: "attachment", docId: "shared", attachmentId: "notes" }],
    };
    store.writeCollection("assistant", [thread]);
    restrict(store);
    withMatterAccess(store, reviewer, () => {
      assert.equal(store.has("restricted"), false);
      assert.throws(() => store.load("restricted"), missing);
      assert.throws(() => store.read(store.docFile("restricted")), { status: 404 });
      assert.throws(() => store.write(store.docFile("restricted"), { id: "restricted" }), missing);
      assert.equal(store.hasProject("mixed"), false);
      assert.equal(store.projectForReview("shared"), null);
      assert.deepEqual(store.readCollection("assistant"), []);
      store.writeCollection("assistant", []);
      assert.deepEqual(
        [...store.projects()].map((item) => item.id),
        ["open"],
      );
      assert.throws(() => store.loadProject("mixed"), { status: 404 });
      assert.throws(() => store.attachmentsFor(mixed), { status: 404 });
      assert.throws(() => store.saveAttachment(file), { status: 404 });
      assert.throws(() => store.saveProject({ ...mixed, reviewIds: ["shared"] }), { status: 404 });
      assert.throws(() => store.saveProject({ id: "open", reviewIds: ["restricted"] }), denied);
      assert.throws(() => store.deleteProjectFiles(mixed), { status: 404 });
      const shared = store.load("shared");
      assert.equal(shared.settings.projectId, undefined);
      store.write(store.docFile(shared.id), { ...shared, revision: 2 });
      store.saveProject({ ...store.loadProject("open"), name: "Updated" });
      assert.equal(store.projectForReview("sample").name, "Updated");
      withMatterAccess(store, owner, () => {
        store.saveProject({ ...store.loadProject("open"), reviewIds: ["sample", "restricted"] });
      });
      assert.equal(store.projectForReview("sample"), null);
      assert.ok(store.has("sample"));
    });
    assert.equal(store.load("shared").revision, 2);
    assert.equal(store.load("shared").settings.projectId, "mixed");
    assert.equal(store.loadProject("open").name, "Updated");
    assert.deepEqual(store.loadProject("mixed"), mixed);
    assert.deepEqual(store.loadAttachment("mixed", "notes"), file);
    assert.deepEqual(store.readCollection("assistant"), [thread]);
  });

  test(`${backend}: scoped collection replacements preserve hidden rows and derived records`, (t) => {
    const store = workspace(t, { catalog });
    restrict(store);
    const collections = {
      obligations: [{ docId: "shared" }, { docId: "restricted" }],
      "workflow-sessions": [
        { linkedReviewId: null },
        { pushedFromSessionId: "2" },
        { pushedFromSessionId: "3" },
        { linkedReviewId: "restricted" },
      ],
      families: [{ members: [{ docId: "shared" }] }, { members: [{ docId: "sample", parentDocId: "restricted" }] }],
      matrices: [{ rows: [{ docId: "shared" }] }, { rows: [{ docId: "shared" }, { docId: "restricted" }] }],
      assistant: [
        { owner: "sue", turns: [{ docId: "shared" }] },
        { owner: "sue", turns: [{ docId: "sample", contextDocIds: ["restricted"] }] },
        { owner: "sue", turns: [{ docId: "sample", evidence: [{ docId: "restricted" }] }] },
        { owner: "sue", turns: [{ docId: "sample", coverage: { oppositeCitations: [{ docId: "restricted" }] } }] },
        { owner: "sue", turns: [{ docId: "sample", coverage: { reviewNeeded: [{ docId: "restricted" }] } }] },
        { owner: "ted", turns: [{ docId: "shared" }] },
      ],
    };
    for (const [name, input] of Object.entries(collections)) {
      const rows = input.map((row, i) => ({ id: String(i), ...row }));
      store.writeCollection(name, rows);
      const updated = { ...rows[0], status: "updated" };
      withMatterAccess(store, reviewer, () => {
        assert.deepEqual(store.readCollection(name), [rows[0]]);
        assert.deepEqual(store.read(store.collectionFile(name)), [rows[0]]);
        assert.throws(() => store.writeCollection(name, [{ ...updated, id: "1" }]), denied);
        assert.deepEqual(store.writeCollection(name, [updated]), [updated]);
      });
      assert.deepEqual(store.readCollection(name), [updated, ...rows.slice(1)]);
    }
    withMatterAccess(store, reviewer, () => {
      assert.throws(
        () => store.writeCollection("workflow-sessions", [{ id: "copy", pushedFromSessionId: "1" }]),
        denied,
      );
      assert.throws(() => store.writeCollection("obligations", [{ id: "new", docId: "restricted" }]), denied);
      store.write(store.collectionFile("obligations"), []);
    });
    assert.deepEqual(store.readCollection("obligations"), [{ id: "1", docId: "restricted" }]);
  });
}

test("shared endpoints are guarded only for partial views and audit appends keep the original ledger", (t) => {
  const store = workspace(t);
  const memory = { counterparties: { private: {} }, outcomes: [{ matterId: "restricted" }] };
  const ledger = appendProvenanceEntry(createProvenanceLedger(), { docId: "restricted", eventType: "review" });
  store.writeCollection("memory", memory);
  store.writeCollection("provenance", ledger);
  restrict(store, ["ted"]);
  const global = [
    "/api/workflows/runtime",
    "/api/memory",
    "/api/v1/provenance",
    "/api/v1/webhooks",
    "/api/surfaces",
    "/mcp",
    "/api/mcp",
  ];
  for (const actor of [owner, viewer]) {
    withMatterAccess(store, actor, () => {
      for (const route of global) checkMatterRoute(store, actor, route);
      assert.deepEqual(store.readCollection("memory"), memory);
    });
  }
  withMatterAccess(store, reviewer, () => {
    for (const route of global) assert.throws(() => checkMatterRoute(store, reviewer, route), denied);
    for (const route of ["/api/portfolio", "/api/v1/obligations", "/api/v1/analytics/roi"]) {
      checkMatterRoute(store, reviewer, route);
    }
    assert.deepEqual(store.readCollection("memory").outcomes, []);
    assert.throws(() => store.writeCollection("memory", {}), denied);
    assert.throws(() => store.readCollection("provenance"), denied);
    checkMatterRoute(store, reviewer, "/api/provenance");
    assert.equal(store.readCollection("provenance").entries[0].docId, "restricted");
    checkMatterRoute(store, reviewer, "/api/first-pass");
    store.writeCollection(
      "provenance",
      appendProvenanceEntry(store.readCollection("provenance"), {
        docId: "shared",
        eventType: "first_pass.run",
      }),
    );
  });
  const next = store.readCollection("provenance");
  assert.deepEqual(next.entries[0], ledger.entries[0]);
  assert.equal(verifyProvenanceChain(next).valid, true);
  assert.deepEqual(store.readCollection("memory"), memory);
});
