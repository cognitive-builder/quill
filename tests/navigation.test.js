import assert from "node:assert/strict";
import test from "node:test";
import { readRoute, locationFor, pageParams, taskRoute } from "../src/client/navigation.js";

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
});

test("a deep link retains both matter and exact task across reload", () => {
  const id = "nda";
  const source = "task-123";
  const roundTrip = (kind) => readRoute(locationFor(...taskRoute(kind, id, source)).slice(1));
  assert.deepEqual(roundTrip("approval"), { view: "approvals", id, tab: "approvals", stepId: source });
  assert.deepEqual(roundTrip("obligation"), { view: "obligations", id, obligationId: source });
  assert.deepEqual(roundTrip("hidden_redline"), { view: "review", id, panel: "rounds", issue: source });
});
