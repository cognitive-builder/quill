import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "../src/server/access.js";
import { openHandler } from "../src/server/server.js";

// An isolated protected workspace; never add accounts to the demo or the
// running user's workspace. PostgreSQL cross-process checks live in postgres.test.js.
export async function protectedWorkflow(browser) {
  const root = await mkdtemp(join(tmpdir(), "quill-ui-"));
  const config = { protectedMode: true, env: {}, folder: join(root, "workspace"), keyFile: join(root, "key") };
  const password = randomUUID();
  const pages = [];
  const errors = [];
  let server, handler;
  try {
    await Workspace.init(config, { username: "owner", name: "Dana Lead", password });
    handler = await openHandler(config);
    server = createServer(handler).listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = `http://127.0.0.1:${server.address().port}`;
    const visible = (node) => node.waitFor({ state: "visible" });
    const button = (scope, name) => scope.getByRole("button", { name, exact: true });
    async function signIn(username) {
      const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true });
      pages.push(page);
      page.on("pageerror", (e) => errors.push(e.message));
      page.setDefaultTimeout(8000);
      await page.goto(base);
      await page.getByLabel("Username").fill(username);
      await page.getByLabel(/^Passphrase/).fill(password);
      await button(page, "Sign in").click();
      await visible(page.locator(".wsWelcome").getByText(`@${username}`, { exact: false }));
      return page;
    }
    async function touchTargets(page) {
      const undersized = await page.evaluate(() => {
        const selectors = ".wsTop button, .wsWelcome button, .wsCardHead button, .clmTabs button, .wpActions button, .accountAssignment button, .insSegments button, .insTask button, .clmFeedRow button";
        return [...document.querySelectorAll(selectors)].filter((b) => {
          const r = b.getBoundingClientRect();
          return r.width && r.height && (r.width < 44 || r.height < 44);
        }).map((b) => b.textContent || b.ariaLabel);
      });
      assert.deepEqual(undersized, []);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    const owner = await signIn("owner");
    await touchTargets(owner);
    for (const username of ["alex.one", "alex.two"]) {
      const r = await owner.request.post(base + "/api/access", {
        data: { type: "add", username, password, name: "Alex Lee", role: "reviewer" },
      });
      assert.equal(r.status(), 200);
    }
    const approvals = base + "/?view=approvals&id=sample&tab=approvals";
    await owner.goto(approvals);
    const assign = async (label, username) => {
      const select = owner.getByLabel(label);
      await select.selectOption(username);
      await select.locator("..").locator("..").getByRole("button").click();
    };
    await assign("Matter owner", "alex.one");
    await visible(owner.getByText("Matter owner updated", { exact: true }));
    await assign("Privacy / DPO approver", "alex.two");
    await visible(owner.getByRole("heading", { name: /Privacy .*@alex.two/ }));
    assert.equal(await button(owner, "Approve").count(), 0);
    await touchTargets(owner);
    await button(owner, "Lifecycle").click();
    await visible(
      owner.getByRole("region", { name: "Vendor and contract record" }).getByText(/Northstar .*matched from the contract/),
    );
    await owner.goto(base + "/?view=obligations&id=sample");
    await button(owner, "Extract & Schedule Watch").click();
    await visible(owner.getByText(/1 without a confirmed amount/));
    await button(owner.locator('[data-obligation-id="obl-sample-renewal"]'), "Manage").click();
    await assign("Obligation owner", "alex.two");
    await visible(owner.getByText("Owner: Alex Lee · @alex.two"));

    const one = await signIn("alex.one");
    const priorities = (page) => page.locator(".wsGrid .wsCard").first().locator(".wsRow");
    await priorities(one).filter({ hasText: "Resolve walk-away language" }).click();
    await one.waitForURL((url) => Boolean(url.searchParams.get("clause")));
    await one.goto(approvals);
    await visible(one.getByText(/Only @alex.two can record/));
    await visible(button(one, "Re-evaluate routing"));
    assert.equal(await button(one, "Approve").count(), 0);
    await one.goto(base + "/?view=work");
    await visible(one.getByText("Awaiting invoice receipt"));
    await touchTargets(one);

    const two = await signIn("alex.two");
    await visible(priorities(two).filter({ hasText: "Auto-renewal notice" }));
    assert.equal(await priorities(two).count(), 2);
    await priorities(two).filter({ hasText: "Privacy / DPO approval" }).click();
    await visible(button(two, "Approve"));
    assert.equal(await button(two, "Re-evaluate routing").count(), 0);
    await touchTargets(two);
    await button(two, "Approve").click();
    await visible(two.locator("[data-step-id] p").filter({ hasText: /Alex Lee · @alex.two/ }));
    await two.goto(base);
    await priorities(two).filter({ hasText: "Auto-renewal notice" }).click();
    await button(two, "Complete").click();
    await button(two, "Cancel").click();
    await button(two, "Complete").click();
    await button(two, "Confirm completion").click();
    await visible(button(two, "Reopen"));
    await touchTargets(two);
    assert.deepEqual(errors, []);
    console.log("Protected personal queues, assignments, approvals and confirmed completion on mobile ✓");
  } finally {
    await Promise.all(pages.map((page) => page.close()));
    server?.close();
    server?.closeAllConnections();
    await handler?.dispose();
    await rm(root, { recursive: true, force: true });
  }
}
