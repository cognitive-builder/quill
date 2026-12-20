import assert from "node:assert/strict";
import test from "node:test";
import { readRoute, locationFor, pageParams } from "../src/client/navigation.js";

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
