import assert from "node:assert/strict";
import test from "node:test";
import { assistantMatter, draftingMatter, readRoute, locationFor, pageParams, reviewMatter, taskRoute } from "../src/client/navigation.js";

test("Home has no hidden matter in its URL; legacy share links open the desk", () => {
  assert.deepEqual(readRoute(""), { view: "home" });
  assert.deepEqual(readRoute("?id=sample&as=Maya+Chen"), {
    view: "review",
    id: "sample",
    as: "Maya Chen",
  });
  assert.equal(locationFor("home", pageParams("home", "matter-1")), "/");
  assert.equal(locationFor("review", pageParams("review", "matter-1")), "/?id=matter-1");
});

test("Review Desk opens the review workspace and resumes an explicit or last opened matter", () => {
  assert.equal(locationFor("review"), "/?view=review");
  assert.deepEqual(readRoute("?view=review"), { view: "review" });
  assert.equal(reviewMatter(readRoute(""), ""), undefined);
  assert.equal(reviewMatter(readRoute("?view=review"), ""), undefined);
  assert.equal(reviewMatter(readRoute("?view=contracts"), "demo-voice"), "demo-voice");
  assert.equal(reviewMatter(readRoute("?id=nda"), "demo-voice"), "nda");
  assert.equal(locationFor("review", { id: reviewMatter(readRoute(""), "") }), "/?view=review");
  assert.equal(locationFor("review", { id: reviewMatter(readRoute(""), "demo-voice") }), "/?id=demo-voice");
  assert.equal(locationFor("contracts"), "/?view=contracts");
  assert.equal(locationFor("specialists", pageParams("specialists", "sample")), "/?view=specialists&id=sample");
});

test("Drafting Canvas keeps the matter in the URL and resumes the last opened review", () => {
  assert.equal(locationFor("draft", pageParams("draft", "sample")), "/?view=draft&id=sample");
  assert.deepEqual(readRoute("?view=draft&id=nda"), { view: "draft", id: "nda" });
  assert.equal(draftingMatter(readRoute("?view=draft"), "demo-voice"), "demo-voice");
  assert.equal(locationFor("draft", { id: draftingMatter(readRoute("?view=contracts"), "sample") }), "/?view=draft&id=sample");
});

test("Ask Quill starts at portfolio scope unless a review, individual task or explicit link selects a matter", () => {
  assert.equal(locationFor("assistant", pageParams("assistant", "sample")), "/?view=assistant");
  for (const query of ["", "?view=portfolio&id=sample", "?view=dashboard", "?view=approvals&id=sample"]) {
    assert.equal(assistantMatter(readRoute(query)), undefined);
  }
  for (const query of ["?id=nda", "?view=assistant&id=nda", "?view=approvals&id=nda&stepId=7",
    "?view=obligations&id=nda&obligationId=8"]) {
    const id = assistantMatter(readRoute(query));
    assert.equal(locationFor("assistant", pageParams("assistant", "sample", { id })), "/?view=assistant&id=nda");
  }
});

test("Page navigation replaces the current matter only when explicitly requested", () => {
  const params = pageParams("approvals", "sample", {
    id: "nda",
    tab: "approvals",
  });
  assert.deepEqual(readRoute(locationFor("approvals", params).slice(1)), {
    view: "approvals",
    id: "nda",
    tab: "approvals",
  });
  const filters = pageParams("contracts", "nda", {
    q: "D&B / Inc.",
    stage: "",
    owner: null,
    view: "review",
  });
  assert.deepEqual(readRoute(locationFor("contracts", filters).slice(1)), {
    view: "contracts",
    q: "D&B / Inc.",
  });
});

test("saved legacy and canonical intake URLs restore the same workflow session", () => {
  const intake = { view: "intake", workflow: "wf-vendor-order", session: "wfs-773" };
  assert.deepEqual(readRoute("?workflow=wf-vendor-order&session=wfs-773"), intake);
  assert.deepEqual(readRoute(locationFor("intake", intake).slice(1)), intake);
  assert.equal(readRoute("?view=workflows&workflow=wf-vendor-order").view, "workflows");
  assert.equal(readRoute("?view=workflows&workflow=wf-vendor-order&session=wfs-773").view, "intake");
  assert.equal(readRoute("?session=wfs-773").view, "intake");
});

test("a deep link retains both matter and exact task across reload", () => {
  const id = "nda";
  const source = "task-123";
  const roundTrip = (kind) => readRoute(locationFor(...taskRoute(kind, id, source)).slice(1));
  assert.deepEqual(roundTrip("approval"), { view: "approvals", id, tab: "approvals", stepId: source });
  assert.deepEqual(roundTrip("obligation"), { view: "obligations", id, obligationId: source });
  assert.deepEqual(roundTrip("hidden_redline"), { view: "review", id, panel: "rounds", issue: source });
});
