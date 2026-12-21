import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { once } from "node:events";
import { test } from "node:test";
import JSZip from "jszip";
import { Workspace } from "../src/server/access.js";
import { createHandler } from "../src/server/server.js";
import { installMatterAccess, matterPermissions, withMatterAccess } from "../src/server/matter-access.js";
import { starterMsa, playbookVisibleTo } from "../src/domain/playbook.js";
import { exportMatrixCsv, exportMatrixXlsx, matrixVisibleTo, shareMatrix, createMatrix } from "../src/domain/matrix.js";
import { exportPlaybookDocx } from "../src/domain/playbook-import.js";
import { exportProvenanceJson, createProvenanceLedger } from "../src/domain/provenance.js";
import { PRIVILEGE_HEADER } from "../src/domain/privilege.js";
import { defaults } from "../src/domain/review.js";

const owner = { username: "alex", name: "Alex Morgan", password: "owner test passphrase" };
const reviewer = { username: "sam", name: "Sam Editor", password: "reviewer test password", role: "reviewer" };
const viewer = { username: "ted", name: "Ted Reader", password: "viewer test password", role: "viewer" };

test("private playbooks stay with the recorded username and owners", () => {
  const book = { author: "Alex Morgan", authorUsername: "alex", playbook: { visibility: "private", rules: [] } };
  assert.equal(playbookVisibleTo(book, { protectedMode: false, role: "reviewer", username: "sam" }), true);
  assert.equal(playbookVisibleTo(book, { protectedMode: true, role: "reviewer", username: "sam" }), false);
  assert.equal(playbookVisibleTo(book, { protectedMode: true, role: "reviewer", username: "alex" }), true);
  assert.equal(playbookVisibleTo(book, { protectedMode: true, role: "owner", username: "owner" }), true);
  assert.equal(playbookVisibleTo({ author: "Alex Morgan", playbook: { visibility: "private" } }, { protectedMode: true, role: "reviewer", name: "Alex Morgan" }), false);
  assert.equal(playbookVisibleTo({ starter: true, playbook: { visibility: "private" } }, { protectedMode: true, role: "viewer", username: "ted" }), true);
});

test("internal exports carry a privilege header and do not invent users", async () => {
  assert.match(exportMatrixCsv(createMatrix({ name: "Export", docs: [] })), new RegExp(PRIVILEGE_HEADER.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const bytes = await exportMatrixXlsx(createMatrix({ name: "Export", docs: [] }));
  const zip = await JSZip.loadAsync(bytes);
  const sheet = await zip.file("xl/worksheets/sheet1.xml").async("string");
  assert.match(sheet, /PRIVILEGED AND CONFIDENTIAL/);
  const playbook = await exportPlaybookDocx(starterMsa());
  const book = await JSZip.loadAsync(playbook);
  assert.match(await book.file("word/header1.xml").async("string"), /PRIVILEGED AND CONFIDENTIAL/);
  const json = exportProvenanceJson(createProvenanceLedger(), { exportedAt: "2026-12-21T12:00:00.000Z" });
  assert.equal(json.privilege.header, PRIVILEGE_HEADER);
  assert.equal(json.privilege.audience, "internal");
  const shared = shareMatrix(createMatrix({ name: "Share", docs: [], createdBy: "alex" }), { visibility: "shared", sharedWith: [] }, "alex");
  assert.deepEqual(shared.sharedWith, []);
  assert.equal(matrixVisibleTo(shared, { protectedMode: true, role: "reviewer", username: "sam" }), false);
});

function workspace(t) {
  const root = mkdtempSync(join(tmpdir(), "quill-access-controls-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return { folder: join(root, "workspace"), keyFile: join(root, "key"), protectedMode: true };
}

async function serve(t, config) {
  const handler = createHandler(config);
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
    handler.dispose();
  });
  const base = `http://127.0.0.1:${server.address().port}/api/`;
  const request = (route, cookie, body) =>
    fetch(base + route, {
      method: body ? "POST" : "GET",
      headers: { "Content-Type": "application/json", ...(cookie && { cookie }) },
      body: body && JSON.stringify(body),
    });
  const call = async (route, cookie, body, status = 200) => {
    const res = await request(route, cookie, body);
    const data = route.includes("format=") ? await res.text() : await res.json();
    assert.equal(res.status, status, typeof data === "string" ? data : data.error || route);
    return data;
  };
  const login = async (user) => {
    const res = await request("login", null, user);
    assert.equal(res.status, 200, await res.text());
    return res.headers.get("set-cookie").split(";")[0];
  };
  return { call, login };
}

test("protected roles hide private playbooks, private matrices, and restricted matters", async (t) => {
  const config = workspace(t);
  await Workspace.init(config, owner);
  const { call, login } = await serve(t, config);
  const admin = await login(owner);
  await call("access", admin, { type: "add", ...reviewer });
  await call("access", admin, { type: "add", ...viewer });
  const editor = await login(reviewer);
  const reader = await login(viewer);
  assert.equal((await call("ai", admin)).enabled, false);

  const current = await call("doc", admin);
  const saved = await call("action?id=sample", admin, {
    author: owner.name,
    action: {
      type: "policy",
      expectedRevision: current.revision,
      name: "Owner private playbook",
      settings: {
        ...defaults,
        playbook: {
          name: "Owner private playbook",
          kind: "custom",
          visibility: "private",
          rules: starterMsa().rules.slice(0, 1),
        },
      },
    },
  });
  const policy = saved.policies.at(-1);
  assert.equal(policy.authorUsername, "alex");
  assert.equal(policy.playbook.visibility, "private");

  const ownerBooks = await call("playbooks", admin);
  const reviewerBooks = await call("playbooks", editor);
  assert.ok(ownerBooks.some((book) => book.id === policy.id));
  assert.equal(reviewerBooks.some((book) => book.id === policy.id), false);
  assert.equal((await call("policies", editor)).some((item) => item.id === policy.id), false);
  const reviewerDoc = await call("doc", editor);
  assert.equal(reviewerDoc.policies.some((item) => item.id === policy.id), false);

  await call("playbooks", editor, { id: policy.id, visibility: "shared" }, 403);
  await call("playbooks", admin, { id: policy.id, visibility: "shared" });
  assert.ok((await call("playbooks", editor)).some((book) => book.id === policy.id && book.visibility === "shared"));
  await call("playbooks", admin, { id: policy.id, visibility: "private" });

  const created = await call("matrix", admin, { type: "create", name: "Counsel matrix", visibility: "private" });
  assert.equal(created.matrix.visibility, "private");
  assert.equal(created.matrix.createdBy, "alex");
  const reviewerMatrices = await call("matrix", editor);
  assert.equal(reviewerMatrices.matrices.some((item) => item.id === created.matrix.id), false);
  const csv = await call(`matrix?matrixId=${encodeURIComponent(created.matrix.id)}&format=csv`, editor, null, 404);
  assert.equal(csv.includes("Counsel"), false);
  const ownerCsv = await call(`matrix?matrixId=${encodeURIComponent(created.matrix.id)}&format=csv`, admin);
  assert.doesNotMatch(ownerCsv, /PRIVILEGED AND CONFIDENTIAL/);
  await call("matrix", editor, { type: "share", matrixId: created.matrix.id, visibility: "workspace" }, 404);
  const shared = await call("matrix", admin, {
    type: "share",
    matrixId: created.matrix.id,
    visibility: "shared",
    sharedWith: ["sam"],
  });
  assert.deepEqual(shared.matrix.sharedWith, ["sam"]);
  assert.ok((await call("matrix", editor)).matrices.some((item) => item.id === created.matrix.id));
  assert.equal((await call("matrix", reader)).matrices.some((item) => item.id === created.matrix.id), false);
  const accounts = (await call("matrix", admin)).accounts.map((account) => account.username).sort();
  assert.deepEqual(accounts, ["alex", "sam", "ted"]);

  const extra = await call("action?id=sample", admin, { author: owner.name, action: { type: "sample" } });
  await call("matter-access", admin, { docId: extra.id, restricted: true, grants: ["ted"] });
  const readerList = (await call("list", reader)).map((item) => item.id);
  const editorList = (await call("list", editor)).map((item) => item.id);
  assert.ok(readerList.includes(extra.id));
  assert.equal(editorList.includes(extra.id), false);
  await call(`doc?id=${extra.id}`, editor, null, 404);
  await call(`drafting?id=${extra.id}`, editor, null, 404);
  const readerDraft = await call(`drafting?id=${extra.id}`, reader);
  assert.equal(readerDraft.id, extra.id);
  assert.equal(readerDraft.contracts.some((item) => item.id === extra.id), true);
  const editorDraft = await call("drafting?id=sample", editor);
  assert.equal(editorDraft.contracts.some((item) => item.id === extra.id), false);
});

test("matter grants still hide mixed matrices from accounts without every member", (t) => {
  const root = mkdtempSync(join(tmpdir(), "quill-matter-matrix-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const store = new Workspace({ folder: join(root, "workspace"), protectedMode: true, keyFile: join(root, "key") }, {
    username: "alex",
    name: "Alex Morgan",
    role: "owner",
  });
  store.meta.users.push({ username: "sam", name: "Sam Editor", role: "reviewer", digest: "x" });
  installMatterAccess(store);
  for (const id of ["sample", "shared", "restricted"]) {
    store.write(store.docFile(id), { id, title: id, settings: {}, revision: 1, policies: [] });
  }
  matterPermissions(store, { username: "alex", role: "owner" }, { docId: "restricted", restricted: true, grants: [] });
  const matrix = createMatrix({
    name: "Mixed",
    docs: [
      { id: "shared", title: "Shared", clauses: [] },
      { id: "restricted", title: "Restricted", clauses: [] },
    ],
    createdBy: "alex",
  });
  store.writeCollection("matrices", [matrix]);
  withMatterAccess(store, { username: "sam", role: "reviewer" }, () => {
    assert.deepEqual(store.readCollection("matrices", []), []);
  });
});
