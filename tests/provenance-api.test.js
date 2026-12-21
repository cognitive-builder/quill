import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { createHandler } from "../src/server/server.js";

async function openDemo(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "quill-provenance-"));
  const handler = createHandler({ folder, env: {}, demo: false });
  const server = http.createServer(handler).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.close();
    server.closeAllConnections();
    await handler.dispose();
    fs.rmSync(folder, { recursive: true, force: true });
  });
  const origin = `http://127.0.0.1:${server.address().port}`;
  async function request(route, body, status = 200) {
    const res = await fetch(`${origin}${route}`, body && {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (route.includes("format=pdf")) {
      const bytes = Buffer.from(await res.arrayBuffer());
      assert.equal(res.status, status, `${route}: ${res.status}`);
      return { res, bytes };
    }
    const data = await res.json();
    assert.equal(res.status, status, `${route}: ${data.error || res.status}`);
    return data;
  }
  return { origin, request };
}

test("matter provenance records deterministic first-pass, human decisions, and JSON/PDF export with AI off", async (t) => {
  const { request } = await openDemo(t);
  const sample = await request("/api/doc?id=sample");
  const opened = await request("/api/provenance?id=sample");
  assert.match(opened.label, /^Provenance · \d+ governed actions?$/);
  assert.ok(opened.governedActionCount >= 1);
  assert.equal(opened.model, "deterministic");
  assert.equal(opened.aiEnabled, false);
  assert.equal(opened.verification.valid, true);
  assert.ok(opened.entries.some((entry) => entry.eventType === "first_pass.run" && entry.model === "deterministic"));
  assert.ok(opened.playbookVersion >= 1);
  assert.doesNotMatch(JSON.stringify(opened), /market standard|off standard in \d+%/i);

  const proposed = sample.changes.find((change) => change.status === "proposed");
  assert.ok(proposed, "sample review should propose at least one change");
  await request("/api/action?id=sample", {
    author: "Alex Morgan",
    action: { type: "decide", ids: [proposed.id], status: "tracked", expectedRevision: sample.revision },
  });
  const after = await request("/api/provenance?id=sample");
  assert.ok(after.governedActionCount > opened.governedActionCount);
  assert.ok(after.entries.some((entry) => entry.eventType === "human.accept" && entry.humanDecision === "tracked"));
  assert.ok(after.entries.some((entry) => (entry.verifiedSpans || []).some((span) => span.quote)));

  const json = await request("/api/provenance?id=sample&format=json");
  assert.equal(json.format, "quill-provenance-audit");
  assert.equal(json.docId, "sample");
  assert.equal(json.verification.valid, true);

  const pdf = await request("/api/provenance?id=sample&format=pdf");
  assert.equal(pdf.bytes.subarray(0, 5).toString(), "%PDF-");
  assert.match(pdf.bytes.toString("utf8"), /governed/);
});

test("fresh sample and review stay deterministic when cited AI is off", async (t) => {
  const { request } = await openDemo(t);
  const created = await request("/api/action?id=sample", {
    author: "Alex Morgan",
    action: { type: "sample" },
  });
  const provenance = await request(`/api/provenance?id=${created.id}`);
  assert.equal(provenance.model, "deterministic");
  assert.equal(provenance.aiEnabled, false);
  assert.ok(provenance.entries.every((entry) => entry.model === "deterministic" || entry.model === "human"));
  const rerun = await request(`/api/action?id=${created.id}`, {
    author: "Alex Morgan",
    action: { type: "run", settings: created.settings, expectedRevision: created.revision },
  });
  assert.ok(rerun.changes.some((change) => change.status === "proposed"));
  const after = await request(`/api/provenance?id=${created.id}`);
  assert.ok(after.entries.filter((entry) => entry.eventType === "first_pass.run").length >= 2);

  await request(`/api/cover-email?id=${created.id}`, { tone: "collaborative" });
  await request(`/api/cover-email?id=${created.id}`, { tone: "collaborative" });
  const drafted = await request(`/api/provenance?id=${created.id}`);
  assert.equal(drafted.entries.filter((entry) => entry.eventType === "cover_email.draft").length, 1);
});
