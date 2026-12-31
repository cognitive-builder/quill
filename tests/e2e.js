// Runs against a local Quill server, creating separate reviews (never edits the
// original sample). WORD_CHECK=1 also checks a local HTTPS pane outside Office.
import { chromium } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readDocx } from "../src/domain/docx.js";
import { protectedWorkflow } from "./protected-browser.js";

const origin = process.env.QUILL_URL || "http://localhost:4173";
const browser = await chromium.launch(process.env.CHROME ? { executablePath: process.env.CHROME } : {});
const errors = [];
async function open(url, width, height) {
  const page = await browser.newPage({
    viewport: { width, height },
    hasTouch: width < 500,
    ignoreHTTPSErrors: url.startsWith("https:"),
  });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  return page;
}
const button = (scope, name) => scope.getByRole("button", { name, exact: true });
const click = (p, name) => button(p, name).click();
async function finishReview(page, id) {
  await page.locator(".firstPassTrace").first().waitFor({ timeout: 20000 });
  if (!id) {
    await page.locator(".firstPassTrace[data-status='complete']").first().waitFor({ timeout: 20000 });
    return;
  }
  for (let i = 0; i < 80; i++) {
    const doc = await (await fetch(`${origin}/api/doc?id=${id}`)).json();
    if (doc.firstPassTrace?.stages?.length === 6) return doc;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error("First-pass review did not finish");
}
const dialog = (p) => p.getByRole("dialog");
const visible = (locator) => locator.waitFor({ state: "visible" });
const heading = (p, name) => visible(p.getByRole("heading", { name, exact: true }));
const thread = (p, text) => p.locator(".discussion").filter({ hasText: text });
const payment = "Extend payment terms";
const renewal = "Adjust renewal notice";
const noOverflow = async (page) =>
  assert.ok(
    await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
    "Horizontal overflow",
  );

async function post(path, body) {
  const res = await fetch(`${origin}/api/${path}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const data = await res.json();
  assert.ok(res.ok, `${path}: ${data.error || res.status}`);
  return data;
}

async function checkMixedReturn(page) {
  const clauses = [
    { id: "p1", kind: "p", text: "Consent is required within 15 days." },
    { id: "p2", kind: "p", text: "Fees are $50 due in 15 days." },
  ];
  const action = (doc, fields) => post(`action?id=${doc?.id || "sample"}`, {
    author: "Review lead", action: { expectedRevision: doc?.revision, ...fields },
  });
  const imported = await action(null, { type: "import", doc: { title: "Mixed edits", clauses } });
  const sent = await action(imported, { type: "round", name: "Counsel terms", mode: "redline" });
  const before = "Fees are $75 due in 15 days.";
  const returned = await action(sent, {
    type: "return", roundId: sent.rounds.at(-1).id, name: "Business terms · reply with partial Word tracking.docx",
    doc: {
      clauses: [{ ...clauses[0], text: "Consent is required within 30 days." }, { ...clauses[1], text: before }],
      changes: [{ clauseId: "p2", author: "Vendor", status: "tracked", before, after: "Fees are $75 due in 10 days." }],
    },
  });
  const issues = returned.rounds.at(-1).returns.at(-1).issues;
  const mixed = issues.find((item) => item.tracking === "Mixed");
  assert.ok(mixed);
  const portfolio = await (await fetch(`${origin}/api/portfolio`)).json();
  const target = portfolio.horizon.urgent.flatMap((entry) => entry.affected)
    .find((item) => item.docId === returned.id && item.task === "hidden_redline");
  assert.equal(target.sourceId, mixed.id);
  await page.goto(`${origin}/?id=${target.docId}&panel=rounds&issue=${target.sourceId}`);
  await visible(dialog(page).getByRole("button", { pressed: true }).filter({ hasText: "Mixed" }));
  const active = (issue) => visible(page.locator(`#clause-${sent.rounds.at(-1).sent[issue.source].id}.focus`));
  await active(mixed);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  const modal = dialog(page);
  await visible(modal.getByText(/2 unresolved hidden · 0 unresolved tracked/));
  const picker = modal.getByLabel("Returned issue", { exact: true });
  assert.equal(await picker.inputValue(), mixed.id);
  const other = issues.find((item) => item.tracking === "Untracked");
  await picker.selectOption(other.id);
  await active(other);
  assert.ok(await modal.evaluate((el) => el.contains(document.activeElement)), "Keep keyboard focus in the return");
  assert.equal(new URL(page.url()).searchParams.get("issue"), other.id);
  await picker.selectOption(mixed.id);
  await page.reload();
  await active(mixed);
  await visible(modal.getByText(/Word base: Fees are \$75/));
  assert.ok(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth), "Mixed review overflow");
  for (const name of ["Accept", "Counter", "Escalate"]) {
    assert.ok(await button(modal, name).evaluate((el) => {
      const box = el.getBoundingClientRect();
      return box.height >= 44 && el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2));
    }), `${name} must be reachable on a phone before scrolling`);
  }
  await click(modal, "Counter");
  await modal.getByLabel("Decision rationale").fill("Retain both sent terms.");
  await click(modal, "Track counter");
  await visible(modal.getByText(/1 unresolved hidden · 0 unresolved tracked/));
  await visible(modal.getByText(/1 countered/));
  await page.reload();
  await visible(modal.getByText(/1 countered/));
  await visible(modal.getByText(/This decision is recorded/));
  assert.equal(await button(modal, "Accept").count(), 0);
  await noOverflow(page);
  await page.keyboard.press("Escape");
  await page.waitForURL((url) => url.searchParams.get("id") === returned.id && !url.searchParams.get("panel") && !url.searchParams.get("issue"));
  assert.equal(await dialog(page).count(), 0);
  await page.waitForFunction(() => document.activeElement && document.activeElement !== document.body);
  assert.notEqual(await page.evaluate(() => document.activeElement?.tagName), "BODY");
  await page.reload();
  assert.equal(await dialog(page).count(), 0, "Dismissing a linked return must not reopen it");
  console.log("Mixed Word and silent edits, phone controls, saved counter and remaining count ✓");
  return returned.id;
}

async function checkDefinedTermConsistency(page) {
  const imported = await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "import",
      doc: {
        title: "Defined-term consistency MSA",
        clauses: [
          { id: "intro", kind: "p", text: 'This Agreement is between Acme Inc. ("Customer") and Beta LLC ("Vendor").' },
          { id: "h1", kind: "heading", text: "1. Definitions" },
          { id: "p1", kind: "p", text: '1.1 "Customer Data" means all data submitted by Customer to Vendor.' },
          {
            id: "p2",
            kind: "p",
            text: "Vendor shall keep Client Data encrypted at rest.",
          },
          { id: "h14", kind: "heading", text: "14. Miscellaneous" },
          { id: "p14", kind: "p", text: "14.1 Notices must follow Section 14.3 and Section 1.1." },
          { id: "p144", kind: "p", text: "14.4 Survival. Section 1.1 survives termination." },
        ],
      },
    },
  });
  await page.goto(`${origin}/?id=${imported.id}`);
  await visible(page.getByText("Defined-term consistency MSA"));
  await page.getByRole("button", { name: /^Checks/ }).click();
  await visible(page.getByRole("heading", { name: "Consistency QA" }));
  await visible(page.getByText("Use defined term “Customer Data” instead of “Client Data”"));
  await visible(page.getByText("Broken cross-reference: Section 14.3"));
  await visible(page.getByText(/Section 1\.1 · Checked/).first());
  await page.getByRole("button", { name: "Replace with “Customer Data”" }).click();
  const card = page.locator("#card-p2");
  await visible(card);
  if (await card.locator(".issueSummary").count()) await card.locator(".issueSummary").click();
  await card.getByRole("button", { name: "Track edit" }).click();
  await page.locator("#clause-p2").scrollIntoViewIfNeeded();
  const updated = await page.locator("#clause-p2").innerText();
  assert.match(updated, /Customer Data/);
  assert.doesNotMatch(updated, /Client Data/);
  console.log("Defined-term consistency inspector, checked reference, and apply fix ✓");
}

async function checkReviewScope(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const imported = await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "import",
      doc: {
        title: "Scope Review MSA",
        clauses: [
          {
            id: "intro",
            kind: "p",
            text: 'This Master Services Agreement is entered into by Northstar Labs, Inc. ("Client") and Meridian Studio LLC ("Provider").',
          },
          { id: "h2", kind: "heading", text: "2. Fees and Payment" },
          {
            id: "p2",
            kind: "p",
            text: "Client shall pay all undisputed invoices within fifteen (15) days of receipt.",
          },
          { id: "h6", kind: "heading", text: "6. Limitation of Liability" },
          {
            id: "p6",
            kind: "p",
            text: "Each party’s aggregate liability under this Agreement shall not exceed the fees paid in the twelve (12) months preceding the claim.",
          },
          { id: "h9", kind: "heading", text: "9. Governing Law" },
          {
            id: "p9",
            kind: "p",
            text: "This Agreement shall be governed by the laws of the State of New York.",
          },
        ],
      },
    },
  });
  await page.goto(`${origin}/?id=${imported.id}`);
  const deskScope = page.getByLabel("Review scope", { exact: true });
  await visible(deskScope);
  assert.deepEqual(await deskScope.locator("option").allTextContents(), [
    "Review Entire Document",
    "Review Tracked Changes",
    "Review Changes Since Version",
  ]);
  await click(page, "Review settings");
  const settings = dialog(page);
  await visible(settings.getByRole("group", { name: "Review scope" }));
  await visible(settings.getByRole("button", { name: "Review Entire Document", exact: true }));
  await visible(settings.getByRole("button", { name: "Review Tracked Changes", exact: true }));
  await visible(settings.getByRole("button", { name: "Review Changes Since Version", exact: true }));
  await settings.getByRole("checkbox", { name: /I confirm I represent/ }).check();
  await click(settings, "Run review");
  const entire = await finishReview(page, imported.id);
  const entireCount = entire.changes.filter((change) => change.status === "proposed").length;
  assert.ok(entireCount >= 1);
  const payment = entire.changes.find((change) => change.status === "proposed" && change.clauseId === "p2");
  assert.ok(payment);
  await post(`action?id=${imported.id}`, {
    author: "Review lead",
    action: { type: "decide", ids: [payment.id], status: "tracked", expectedRevision: entire.revision },
  });
  await page.reload();
  await page.getByLabel("Review scope", { exact: true }).selectOption("tracked_changes");
  await page.waitForFunction(
    () => document.querySelector('select[aria-label="Review scope"]')?.value === "tracked_changes",
  );
  let tracked = await (await fetch(`${origin}/api/doc?id=${imported.id}`)).json();
  for (let i = 0; i < 40 && tracked.settings.reviewScopeMode !== "tracked_changes"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    tracked = await (await fetch(`${origin}/api/doc?id=${imported.id}`)).json();
  }
  assert.equal(tracked.settings.reviewScopeMode, "tracked_changes");
  assert.equal(
    tracked.changes.filter((change) => change.status === "proposed" && change.clauseId !== "p2").length,
    0,
  );
  await post(`action?id=${imported.id}`, {
    author: "Review lead",
    action: {
      type: "round",
      name: "Round 1",
      mode: "redline",
      expectedRevision: tracked.revision,
    },
  });
  const sent = await (await fetch(`${origin}/api/doc?id=${imported.id}`)).json();
  const round = sent.rounds.at(-1);
  await post(`action?id=${imported.id}`, {
    author: "Review lead",
    action: {
      type: "return",
      name: "Vendor reply.docx",
      roundId: round.id,
      expectedRevision: sent.revision,
      doc: {
        clauses: round.sent.map(({ id, kind, text }) => ({
          id,
          kind,
          text: id === "p6" ? text.replace("twelve (12) months", "one (1) month") : text,
        })),
      },
    },
  });
  await page.reload();
  await visible(page.getByRole("alert").filter({ hasText: "Hidden/Untracked Redline Alert" }));
  await visible(page.getByText(/changed text outside Word Track Changes/));
  await visible(page.getByText(/Word v2/).first());
  await click(page, "Negotiation rounds");
  await visible(dialog(page).getByRole("region", { name: "Word round-trip versions" }));
  await visible(dialog(page).getByText("Word v1", { exact: true }));
  await visible(dialog(page).getByText("Word v2", { exact: true }));
  await visible(dialog(page).getByText(/does not watch an email inbox/));
  await visible(dialog(page).getByText(/Review Changes Since Version against Round 1/));
  await page.keyboard.press("Escape");
  await page.getByLabel("Review scope", { exact: true }).selectOption("since_version");
  await page.waitForFunction(
    () => document.querySelector('select[aria-label="Review scope"]')?.value === "since_version",
  );
  await visible(page.getByLabel("Prior saved round"));
  let since = await (await fetch(`${origin}/api/doc?id=${imported.id}`)).json();
  for (let i = 0; i < 40 && since.settings.reviewScopeMode !== "since_version"; i++) {
    await new Promise((resolve) => setTimeout(resolve, 150));
    since = await (await fetch(`${origin}/api/doc?id=${imported.id}`)).json();
  }
  assert.equal(since.settings.reviewScopeMode, "since_version");
  assert.equal(since.settings.baselineRoundId, round.id);
  const pane = await open(`${origin}/word.html?id=${imported.id}`, 340, 800);
  const paneScope = pane.getByLabel("Review scope", { exact: true });
  await visible(paneScope);
  assert.deepEqual(await paneScope.locator("option").allTextContents(), [
    "Review Entire Document",
    "Review Tracked Changes",
    "Review Changes Since Version",
  ]);
  await visible(pane.getByRole("alert").filter({ hasText: "Hidden/Untracked Redline Alert" }));
  await visible(pane.getByRole("button", { name: /^Chat/ }));
  await visible(pane.getByText(/Sync •/));
  await pane.close();
  console.log("3-mode review scope, Word pane scope, and Hidden/Untracked Redline Alert ✓");
}

async function checkWordAddinUpgrade(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/?view=review&id=sample`);
  await page.getByRole("button", { name: /Word add-in/ }).click();
  const setup = dialog(page);
  await heading(setup, "Last step: Install in Word");
  await visible(setup.getByText("Takes under 30 seconds."));
  await visible(setup.getByRole("link", { name: "Finish setup in Word for Desktop" }));
  await visible(setup.getByRole("link", { name: "Finish setup in Word 365 Online" }));
  await visible(setup.getByRole("button", { name: "Use Quill in your browser" }));
  await click(setup, "Close");

  const imported = await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "import",
      doc: {
        title: "Placeholder Hosting MSA",
        clauses: [
          { id: "title", kind: "title", text: "Placeholder Hosting MSA" },
          {
            id: "intro",
            kind: "p",
            text: 'This Master Services Agreement is entered into by Northstar Labs, Inc. ("Client") and Meridian Studio LLC ("Provider").',
          },
          { id: "h2", kind: "heading", text: "2. Fees and Payment" },
          {
            id: "p2",
            kind: "p",
            text: "Client shall pay all undisputed invoices within fifteen (15) days of receipt.",
          },
          { id: "h3", kind: "heading", text: "3. Term" },
          { id: "p3", kind: "p", text: "This Agreement lasts for [Agreement Term]." },
          { id: "h6", kind: "heading", text: "6. Limitation of Liability" },
          {
            id: "p6",
            kind: "p",
            text: "Each party’s aggregate liability under this Agreement shall not exceed the fees paid in the twelve (12) months preceding the claim.",
          },
        ],
      },
    },
  });
  await post(`action?id=${imported.id}`, {
    author: "Review lead",
    action: { type: "run", expectedRevision: imported.revision, settings: imported.settings },
  });
  const pane = await open(`${origin}/word.html?id=${imported.id}`, 340, 800);
  await visible(pane.getByText("Word is not connected."));
  await visible(pane.getByText(/Sync •/));
  await visible(pane.getByLabel("Drop extra context files"));
  await visible(pane.getByLabel("Review scope", { exact: true }));
  await pane.getByRole("button", { name: /^Chat/ }).click();
  await visible(pane.getByText("Unfilled placeholders"));
  await pane.getByLabel("Ask about this contract").fill("What is the liability cap?");
  await pane.getByRole("button", { name: "Send question" }).click();
  await visible(pane.getByRole("button", { name: /\[1\]/ }));
  await pane.getByRole("button", { name: /^Suggestions/ }).click();
  await visible(pane.getByRole("button", { name: "Review batch" }));
  await click(pane, "Review batch");
  const batch = dialog(pane);
  await heading(batch, "Batch review");
  await visible(batch.getByText("CURRENT", { exact: true }));
  await visible(batch.getByText("PROPOSED", { exact: true }));
  await click(batch, "Close");
  const paymentIssue = pane.getByRole("button", { name: /Extend payment terms/ });
  if (await paymentIssue.count()) await paymentIssue.click();
  await visible(pane.getByRole("button", { name: "Approve and add comment" }));
  await pane.close();
  console.log("Word add-in 30-second setup, Chat citations, batch modal, and approve-and-comment ✓");
}

async function checkDealRiskScoring(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const imported = await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "import",
      doc: {
        title: "Clinic Hosting MSA",
        clauses: [
          { id: "title", kind: "title", text: "Clinic Hosting MSA" },
          {
            id: "intro",
            kind: "p",
            text: "This Master Services Agreement is entered into by Northstar Labs, Inc. (“Client”) and Meridian Studio LLC (“Provider”).",
          },
          { id: "h1", kind: "heading", text: "1. Fees and Payment" },
          {
            id: "p1",
            kind: "p",
            text: "Fees for the initial term total USD 2,400,000. Client shall pay all undisputed invoices within fifteen (15) days of receipt.",
          },
          { id: "h2", kind: "heading", text: "2. Term" },
          { id: "p2", kind: "p", text: "The initial term is 12 months from the Effective Date." },
          { id: "h3", kind: "heading", text: "3. Limitation of Liability" },
          {
            id: "p3",
            kind: "p",
            text: "Each party’s aggregate liability shall not exceed the fees paid in the three (3) months preceding the claim.",
          },
          { id: "h4", kind: "heading", text: "4. Indemnification" },
          {
            id: "p4",
            kind: "p",
            text: "Client shall defend and indemnify Provider against third-party claims resulting from Client’s breach of this Agreement.",
          },
          { id: "h5", kind: "heading", text: "5. Governing Law" },
          {
            id: "p5",
            kind: "p",
            text: "This Agreement shall be governed by the laws of the State of New York.",
          },
        ],
      },
    },
  });
  await page.goto(`${origin}/?id=${imported.id}`);
  await click(page, "Review settings");
  const settings = dialog(page);
  await settings.getByLabel(/^Instructions/).fill("The vendor will host scheduling and process patient data for the clinic program.");
  await settings.getByRole("checkbox", { name: /I confirm I represent/ }).check();
  await click(settings, "Run review");
  await finishReview(page);
  await page.locator(".rankedIssues").getByRole("button", { name: /Revise the liability cap/ }).click();
  await visible(page.locator(".whyItMatters").filter({ hasText: "Why it matters" }).first());
  await visible(page.getByText(/Dollar exposure from stated figures: \$600,000/));
  await visible(page.locator(".rankedIssues").getByText("Ranked issues"));
  const scores = await page.locator(".rankedIssues .riskScorePill").allInnerTexts();
  assert.ok(scores.length >= 2);
  const numeric = scores.map((value) => Number(value));
  assert.ok(numeric.every((score) => score >= 0 && score <= 100));
  assert.deepEqual(numeric, [...numeric].sort((a, b) => b - a));
  await visible(page.locator(".riskMinimap"));
  assert.ok((await page.locator(".riskMinimap .riskTick").count()) >= 4);
  await page.getByRole("button", { name: /^Checks/ }).click();
  await visible(page.getByText("Missing health-data or DPA clause"));
  await visible(page.getByText("Proposed insert"));
  await click(page, "Propose insert");
  await visible(page.getByRole("button", { name: /^Suggestions/ }));
  await visible(page.getByRole("button", { name: "Insert Missing health-data or DPA clause", exact: true }));
  console.log("Deal exposure, 0-100 ranking, risk minimap, and missing-clause insert ✓");
}

async function checkNegotiationPosture(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const imported = await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "import",
      doc: {
        title: "Fallback 1 MSA",
        clauses: [
          {
            id: "intro",
            kind: "p",
            text: 'This Master Services Agreement is entered into by Northstar Labs, Inc. ("Client") and Meridian Studio LLC ("Provider").',
          },
          { id: "h2", kind: "heading", text: "2. Fees and Payment" },
          {
            id: "p2",
            kind: "p",
            text: "Client shall pay all undisputed invoices within twenty (20) days of receipt.",
          },
          { id: "h6", kind: "heading", text: "6. Limitation of Liability" },
          {
            id: "p6",
            kind: "p",
            text: "Each party’s aggregate liability under this Agreement shall not exceed the fees paid in the three (3) months preceding the event giving rise to the claim.",
          },
          { id: "h9", kind: "heading", text: "9. Governing Law" },
          {
            id: "p9",
            kind: "p",
            text: "This Agreement shall be governed by the laws of the State of Delaware without regard to its conflict of laws principles.",
          },
          { id: "h10", kind: "heading", text: "10. General Provisions" },
          {
            id: "p10",
            kind: "p",
            text: "Any amendment must be in writing and signed by both parties.",
          },
        ],
      },
    },
  });
  await page.goto(`${origin}/?id=${imported.id}`);
  await click(page, "Review settings");
  const settings = dialog(page);
  await visible(settings.getByText("Which party do you represent?"));
  await visible(settings.getByRole("group", { name: "Negotiation posture" }));
  await visible(settings.getByRole("button", { name: "Light", exact: true }));
  await visible(settings.getByRole("button", { name: "Balanced", exact: true }));
  await visible(settings.getByRole("button", { name: "Aggressive", exact: true }));
  await settings.getByRole("button", { name: /Provider/ }).click();
  await settings.getByRole("button", { name: /Light/ }).click();
  await visible(settings.getByText("Avoid nitpicks. Leave Fallback 1 wording in place."));
  await settings.getByRole("button", { name: /Client/ }).click();
  await settings.getByRole("button", { name: /Balanced/ }).click();
  await settings.getByRole("checkbox", { name: /I confirm I represent/ }).check();
  await click(settings, "Run review");
  await finishReview(page);
  await visible(page.locator(".acceptPill").filter({ hasText: "Accept?" }).first());
  await visible(page.getByText(/clauses? match(?:es)? the playbook/));
  const reviewed = await (await fetch(`${origin}/api/doc?id=${imported.id}`)).json();
  assert.ok(reviewed.rules.some((row) => row.outcome === "Fallback acceptable"));
  assert.equal(
    reviewed.changes.filter((change) => change.status === "proposed" && change.ruleId === "payment").length,
    0,
  );
  await page.getByRole("button", { name: /^Checks/ }).click();
  await visible(page.locator(".checksPanel .acceptPill"));
  await visible(page.getByText(/clauses? match(?:es)? the playbook/));
  console.log("Negotiation posture, party selector, and Accept? triage ✓");
}

async function checkPlaybookLadders(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/?view=playbooks`);
  await heading(page, "Playbooks");
  await page.getByRole("button", { name: /MSA starter/ }).click();
  const payment = page.locator("details.wsRule").filter({ hasText: "Payment terms" });
  await payment.locator("summary").click();
  for (const label of ["Standard", "Fallback 1", "Fallback 2", "Walk-away"]) {
    await visible(payment.getByText(label, { exact: true }));
  }
  await visible(payment.getByText(/Approver:/).first());
  const historyText = await payment.locator(".wsHistory").innerText();
  assert.match(historyText, /No workspace history yet\.|Off standard in \d+ of \d+ papers \(\d+%\)/);
  assert.doesNotMatch(historyText, /market/i);

  const sample = await (await fetch(`${origin}/api/doc?id=sample`)).json();
  await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "policy",
      expectedRevision: sample.revision,
      name: "Legacy three-position",
      settings: {
        playbook: {
          name: "Legacy three-position",
          kind: "custom",
          rules: [
            {
              id: "pb:pay-window",
              name: "Payment window",
              instruction: "Invoices should be payable in thirty days. Twenty days is fallback.",
              preferred: "thirty (30) days",
              fallback: "twenty (20) days",
              unacceptable: ["fifteen (15) days"],
              priority: "High",
            },
          ],
        },
      },
    },
  });
  await page.goto(`${origin}/?view=playbooks`);
  await heading(page, "Playbooks");
  await page.getByRole("button", { name: /Legacy three-position/ }).click();
  const legacy = page.locator("details.wsRule").filter({ hasText: "Payment window" });
  await legacy.locator("summary").click();
  for (const label of ["Standard", "Fallback 1", "Fallback 2", "Walk-away"]) {
    await visible(legacy.getByText(label, { exact: true }));
  }
  await visible(legacy.getByText("No workspace history yet."));

  await page.goto(`${origin}/?id=sample`);
  await click(page, "Review settings");
  const settings = dialog(page);
  await settings.getByRole("checkbox", { name: /I confirm I represent/ }).check();
  await click(settings, "Run review");
  await finishReview(page);
  await page.getByRole("button", { name: /^Checks/ }).click();
  const scorecard = page.locator(".checksPanel .playbookScorecard");
  await visible(scorecard);
  const doc = await (await fetch(`${origin}/api/doc?id=sample`)).json();
  const books = await (await fetch(`${origin}/api/playbooks`)).json();
  const playbook =
    doc.settings.playbook ||
    books.find((book) => book.id === (doc.settings.playbookId || "starter:msa"))?.playbook;
  const enabled = (playbook?.rules || []).filter((rule) => rule.enabled !== false);
  const checked = enabled.filter((rule) =>
    doc.rules.some((finding) => finding.ruleId === rule.id && finding.outcome && finding.outcome !== "Not run"),
  );
  const failed = checked.filter((rule) => {
    const outcome = doc.rules.find((finding) => finding.ruleId === rule.id).outcome;
    return !["Passed", "Fallback acceptable"].includes(outcome);
  });
  const summary = await scorecard.locator(".scorecardSummary").innerText();
  assert.equal(
    summary,
    `${checked.length} rules checked · ${failed.length} need ${failed.length === 1 ? "change" : "changes"}`,
  );
  assert.equal(await scorecard.locator(".scorecardPills li").count(), checked.length);
  assert.equal(await scorecard.locator(".pillFailed").count(), failed.length);
  assert.equal(await scorecard.locator(".pillPassed").count(), checked.length - failed.length);
  console.log("Four-rung playbook ladders, three-position reload, and scorecard counts ✓");
}

async function checkPlaybookImport(page) {
  await page.setViewportSize({ width: 1440, height: 900 });
  const ai = await (await fetch(`${origin}/api/ai`)).json();
  assert.equal(ai.enabled, false);
  await page.goto(`${origin}/?view=playbooks`);
  await heading(page, "Playbooks");
  await visible(page.getByRole("tab", { name: "All" }));
  await visible(page.getByRole("tab", { name: "My Playbooks" }));
  await visible(page.getByRole("tab", { name: "Shared" }));
  await visible(page.getByRole("tab", { name: "Starter Templates" }));
  await page.getByRole("tab", { name: "Starter Templates" }).click();
  await page.getByRole("button", { name: /MSA starter/ }).click();
  await visible(page.getByText("Third-Party Paper").first());
  await visible(page.getByText("Starter template").first());
  await page.getByRole("tab", { name: "All" }).click();

  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "Import playbook" }).click();
  await (
    await chooser
  ).setFiles({
    name: "word-playbook.txt",
    mimeType: "text/plain",
    buffer: await readFile(new URL("../examples/word-playbook.txt", import.meta.url)),
  });
  const review = page.getByLabel("Imported playbook review");
  await visible(review.getByRole("heading", { name: /Owner review/ }));
  await visible(review.getByText("Payment terms"));
  await visible(review.getByText(/forty-five \(45\) days/));
  await visible(review.getByText(/does not affect|stay inert|until an owner/i));
  const before = await (await fetch(`${origin}/api/doc?id=sample`)).json();
  await review.getByRole("button", { name: "Save playbook version" }).click();
  await visible(page.getByRole("button", { name: /Client MSA Word Playbook|word-playbook/ }));
  const books = await (await fetch(`${origin}/api/playbooks`)).json();
  const imported = books.find((book) => /word playbook|word-playbook/i.test(book.name));
  assert.ok(imported);
  assert.equal(imported.paperLabel, "Third-Party Paper");
  assert.equal(imported.playbook.rules[0].preferred, "forty-five (45) days");
  assert.equal(imported.history.rules[imported.playbook.rules[0].id].offStandardPct, null);
  await page.getByRole("button", { name: "Export JSON" }).click();
  await page.getByRole("button", { name: "Export DOCX" }).click();
  const after = await (await fetch(`${origin}/api/doc?id=sample`)).json();
  assert.ok(after.revision >= before.revision);

  const generated = await fetch(`${origin}/api/playbooks/generate?id=sample`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text: "Payment terms", name: "Nope" }),
  });
  assert.equal(generated.status, 400);

  await page.goto(`${origin}/?id=sample`);
  await click(page, "Review settings");
  const settings = dialog(page);
  await visible(settings.getByRole("button", { name: "Import playbook · TXT, DOCX, or JSON" }));
  await click(settings, "Close");
  console.log("Word-importable playbooks, scoped library, and AI-off import ✓");
}

function textPdf(lines) {
  const content = [
    "BT",
    "/F1 16 Tf",
    "72 720 Td",
    ...lines.flatMap((line, index) => [
      index ? "0 -22 Td" : "",
      `(${line.replace(/[()\\]/g, "\\$&")}) Tj`,
    ].filter(Boolean)),
    "ET",
  ].join("\n");
  const raw = Buffer.from(content, "latin1");
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${raw.length} >>\nstream\n${content}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  const bufs = [Buffer.from("%PDF-1.4\n", "latin1")];
  objects.forEach((obj, idx) => bufs.push(Buffer.from(`${idx + 1} 0 obj\n${obj}\nendobj\n`, "latin1")));
  bufs.push(Buffer.from(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\n%%EOF\n`, "latin1"));
  return Buffer.concat(bufs);
}

async function checkPresignatureHygiene(page) {
  await page.goto(`${origin}/?id=sample`);
  await visible(page.getByText("Master Services Agreement").first());
  await page.getByRole("button", { name: /^Checks/ }).click();
  await visible(page.getByRole("heading", { name: "Pre-signature hygiene" }));
  await visible(page.getByText("No unfilled brackets, entity mismatches, or missing schedules found."));

  const imported = await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "import",
      doc: {
        title: "Placeholder MSA",
        clauses: [
          { id: "title", kind: "title", text: "Placeholder MSA" },
          {
            id: "intro",
            kind: "p",
            text: 'This Agreement is between Northstar Labs, Inc. ("Client") and Meridian Studio LLC ("Provider").',
          },
          {
            id: "p1",
            kind: "p",
            text: "The initial term is [Agreement Term] with payment due within [30/45] days. Manufacturer: [MANUFACTURER NAME]. Start date TBD.",
          },
        ],
      },
    },
  });
  await page.goto(`${origin}/?id=${imported.id}`);
  await visible(page.getByText("Placeholder MSA").first());
  await page.getByRole("button", { name: /^Checks/ }).click();
  await visible(page.getByText("Bracketed placeholder: [Agreement Term]"));
  await visible(page.getByText("Bracketed placeholder: [MANUFACTURER NAME]"));
  await visible(page.getByText("Unfilled marker: TBD"));

  const pdf = textPdf(["SERVICES ORDER FORM", "1. Fees", "Annual fee is USD 75,000 payable Net 30."]);
  await page.locator('input[type="file"][accept*="pdf"]').setInputFiles({
    name: "Order_Form.pdf",
    mimeType: "application/pdf",
    buffer: pdf,
  });
  const preview = dialog(page);
  await heading(preview, "Review and Confirm");
  await visible(preview.getByText("Embedded PDF text"));
  await visible(preview.getByText("USD 75,000"));
  assert.equal(new URL(page.url()).searchParams.get("id"), imported.id);
  await click(preview, "Confirm into matter");
  await visible(page.getByText("SERVICES ORDER FORM").first());
  await visible(page.getByText("Annual fee is USD 75,000 payable Net 30."));
  console.log("Pre-signature hygiene flags, clean sample, and PDF Review and Confirm ✓");
}

async function checkHandbook() {
  const page = await open(origin, 1440, 900);
  await page.getByRole("link", { name: "Handbook", exact: true }).focus();
  await page.keyboard.press("Enter");
  await heading(page, "Quill platform handbook");
  await visible(page.getByRole("navigation", { name: "Handbook contents" }));
  await page.getByRole("button", { name: "Glossary", exact: true }).focus();
  await page.keyboard.press("Enter");
  await visible(page.getByRole("heading", { name: "3. Glossary", exact: true }));
  await visible(page.getByText("Saved review rules"));
  const handbook = await page.locator(".hbBody").innerText();
  assert.match(handbook, /Tuesday, December 29, 2026/);
  assert.match(handbook, /7b5403e145962697f8f46abef069b8e8a3773e02/);
  assert.doesNotMatch(handbook, /npm ci/);
  assert.doesNotMatch(handbook, /5cef933/);
  assert.equal(await page.getByRole("heading", { name: "5.21 Word add-in", exact: true }).count(), 1);
  await visible(page.getByRole("heading", { name: "5.22 PDF, scan, and image intake", exact: true }));
  await visible(page.getByRole("heading", { name: "5.23 Compare, share, and hygiene", exact: true }));
  await page.getByRole("button", { name: "Ask Quill panel", exact: true }).focus();
  await page.keyboard.press("Enter");
  await visible(page.locator(".aqPanel"));
  await page.keyboard.press("Escape");
  await page.locator(".aqPanel").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "Ask Quill", exact: true }).click();
  await visible(page.locator(".aqPanel"));
  assert.equal(await page.locator(".aqScopes").getByRole("button", { name: "Handbook", exact: true }).getAttribute("aria-pressed"), "true");
  await page.getByLabel("Question for Quill").fill("What is a playbook?");
  await click(page, "Send question");
  const citation = page.getByTitle("Show this handbook section").first();
  await visible(citation);
  assert.match(await citation.innerText(), /Playbook/);
  await citation.click();
  await heading(page, "Quill platform handbook");
  assert.equal(new URL(page.url()).searchParams.get("view"), "handbook");
  await page.getByRole("link", { name: "Ask Quill", exact: true }).click();
  await click(page, "New chat");
  await click(page.locator(".aqScopes"), "Handbook");
  await page.getByLabel("Question for Quill").fill("What is the market-standard liability cap for SaaS contracts?");
  await click(page, "Send question");
  await visible(page.getByText("The handbook does not cover this question."));
  assert.equal(await page.getByTitle("Show this handbook section").count(), 0);
  await page.close();
  console.log("Handbook reader, keyboard open/close, Ask Quill handbook citation, and not-covered abstain ✓");
}

async function checkRenewalEvidence() {
  const page = await open(origin, 1440, 900);
  await page.getByRole("link", { name: "Ask Quill", exact: true }).click();
  await visible(page.locator(".aqPage"));
  assert.equal(await page.locator(".aqPanel").count(), 0);
  await click(page.locator(".aqScopes"), "Portfolio");
  await page.getByLabel("Question for Quill").fill("Which contracts renew automatically?");
  await click(page, "Send question");
  const rows = page.locator(".aqTurn .aqEvidence");
  await visible(rows.first());
  assert.equal(await rows.count(), 13);
  assert.equal(await rows.locator(".aqPending").count(), 2);
  const voice = rows.filter({ hasText: "Voice Recognition API" });
  const insights = rows.filter({ hasText: "Candidate Analytics MSA" });
  assert.equal(await voice.locator(".aqPending").count(), 0);
  await visible(insights.getByText(/Not accepted/));
  const quote = await voice.locator(".aqQuote").innerText();
  assert.match(quote, /60 days/);
  assert.doesNotMatch(quote, /thirty \(30\)/);
  const pendingQuote = await insights.locator(".aqQuote").innerText();
  assert.match(pendingQuote, /ninety \(90\)|90 days/);
  for (const source of [rows.nth(2), rows.last()]) {
    await source.scrollIntoViewIfNeeded();
    assert.ok(await source.evaluate((row) => {
      const stream = row.closest(".aqStream").getBoundingClientRect();
      const box = row.getBoundingClientRect();
      const composer = document.querySelector(".aqBottom form").getBoundingClientRect();
      return box.top >= stream.top && box.bottom <= stream.bottom && composer.top - stream.bottom >= 10;
    }), "The whole source must scroll clear of the question form");
  }
  await insights.getByRole("button").press("Enter");
  await page.waitForURL((url) => url.searchParams.get("id") === "demo-insights" && url.searchParams.get("clause") === "term");
  await visible(page.locator("#clause-term mark"));
  assert.equal(await page.locator("#clause-term mark").innerText(), pendingQuote);
  const comparison = page.locator("#clause-term + .pendingEdit");
  await visible(comparison.getByText(/Not accepted/));
  assert.match(await comparison.locator("del").innerText(), /90/);
  assert.match(await comparison.locator("ins").innerText(), /thirty \(30\)/);
  assert.doesNotMatch(await page.locator("#clause-term").innerText(), /thirty \(30\)/);
  await visible(insights.locator('button[aria-current="true"]'));
  await page.goBack();
  await visible(insights.getByText(/Not accepted/));
  const negative = button(page, /^No auto-renewal\s*12$/);
  await negative.press("Enter");
  assert.equal(await negative.getAttribute("aria-pressed"), "true");
  assert.equal(await rows.count(), 12);
  assert.ok((await rows.locator(".aqQuote").allTextContents()).every((text) => /shall not automatically renew/.test(text)));
  const workbook = rows.filter({ hasText: "Practice Workbook Order Form" });
  const contrary = await workbook.locator(".aqQuote").innerText();
  await workbook.getByRole("button").click();
  await page.waitForURL((url) => url.searchParams.get("id") === "demo-workbooks" && url.searchParams.get("clause") === "term");
  await visible(page.locator("#clause-term mark"));
  assert.equal(await page.locator("#clause-term mark").innerText(), contrary);
  await visible(workbook.locator('button[aria-current="true"]'));
  assert.equal(await negative.getAttribute("aria-pressed"), "true", "Dock the group containing the open source");
  await page.goBack();
  await visible(workbook.locator('button[aria-current="true"]'));
  await page.setViewportSize({ width: 390, height: 844 });
  await click(page, /^Auto-renewal\s*13$/);
  assert.equal(await rows.count(), 13);
  await noOverflow(page);
  await insights.getByRole("button").click();
  await visible(page.locator("#clause-term + .pendingEdit ins"));
  assert.equal(await page.locator(".aqPanel").count(), 0);
  await noOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/?view=portfolio&tab=copilot`);
  for (const [label, submit] of [["Copilot question", "Run Copilot"], ["Ask a portfolio question", "Ask Portfolio"]]) {
    const form = page.locator("form").filter({ has: page.getByLabel(label) });
    await form.getByLabel(label).fill("Which contracts do not renew automatically?");
    await click(form, submit);
    await visible(button(form, /^No auto-renewal\s*12$/));
    assert.equal(await form.locator(".clmFeedRow").count(), 12);
    await click(form, /^Auto-renewal\s*13$/);
    assert.equal(await form.locator(".clmFeedRow").count(), 13);
    assert.equal(await form.locator(".pendingEdit").count(), 2);
  }
  await page.close();
  console.log("Both renewal groups, selected sources on Back, pending notices, comparison and composer clearance ✓");
}

async function checkInspector(page) {
  await page.goto(`${origin}/?id=sample`);
  await visible(page.getByRole("tab", { name: /^TASKS/ }));
  await visible(page.getByRole("button", { name: /^Suggestions/ }));
  await heading(page, payment);
  await page.getByRole("tab", { name: /^PLAYBOOK/ }).click();
  await visible(page.getByLabel("Playbook inspector"));
  await visible(page.getByText("Failure reason"));
  await visible(page.getByLabel("Active playbook ladder"));
  await visible(page.getByText("Walk-away"));
  await visible(page.getByLabel("Playbook inspector").getByRole("button", { name: "Track edit" }).first());
  await visible(page.getByLabel("Playbook inspector").getByRole("button", { name: "Regenerate" }).first());
  const playbookText = await page.getByLabel("Playbook inspector").innerText();
  assert.doesNotMatch(playbookText, /market standard|off standard in \d+%/i);
  await page.getByRole("button", { name: "Show", exact: true }).first().click();
  await visible(page.getByLabel("Playbook inspector"));
  await page.getByRole("tab", { name: /^PRECEDENT/ }).click();
  await visible(page.getByLabel("Precedent inspector"));
  await visible(page.getByText(/Verified accepted language from prior workspace deals/));
  await page.getByLabel("Precedent inspector").getByText(/Looking up workspace precedent|No workspace precedent|Verified accepted language/).first().waitFor();
  const precedentText = await page.getByLabel("Precedent inspector").innerText();
  assert.doesNotMatch(precedentText, /market standard|industry standard/i);
  await page.getByRole("tab", { name: /^TASKS/ }).click();
  await visible(page.getByRole("button", { name: /^Suggestions/ }));
  await heading(page, payment);

  const imported = await post("action?id=sample", {
    author: "Review lead",
    action: {
      type: "import",
      doc: {
        title: "Multi-span payment MSA",
        clauses: [
          { id: "title", kind: "title", text: "Multi-span payment MSA" },
          {
            id: "intro",
            kind: "p",
            text: 'This Agreement is between Northstar Labs, Inc. ("Client") and Meridian Studio LLC ("Provider").',
          },
          { id: "h1", kind: "heading", text: "1. Fees and Payment" },
          {
            id: "p1",
            kind: "p",
            text: "Client shall pay all undisputed invoices within fifteen (15) days of receipt.",
          },
          { id: "h2", kind: "heading", text: "2. Additional Fees" },
          {
            id: "p2",
            kind: "p",
            text: "Client shall pay all undisputed invoices within fifteen (15) days of receipt for additional services.",
          },
        ],
      },
    },
  });
  await post(`action?id=${imported.id}`, {
    author: "Review lead",
    action: {
      type: "run",
      settings: imported.settings,
      expectedRevision: imported.revision,
    },
  });
  await page.goto(`${origin}/?id=${imported.id}`);
  await finishReview(page, imported.id);
  await visible(page.getByText(/Proposed change\(s\) \[2\]/));
  await page.getByRole("tab", { name: /^PLAYBOOK/ }).click();
  await visible(page.getByText(/Proposed change\(s\) \[2\]/));
  await page.getByRole("tab", { name: /^TASKS/ }).click();
  await visible(page.getByRole("button", { name: "Show", exact: true }).first());
  console.log("TASKS, PLAYBOOK, PRECEDENT inspector and multi-span rule cards ✓");
}

async function checkReviewMatrix(page, docId) {
  await page.goto(`${origin}/?view=portfolio&tab=matrix`);
  await visible(page.getByRole("tab", { name: /Tabular Matrix/ }));
  await visible(page.getByRole("button", { name: "Build Matrix Across Workspace" }));
  const cells = page.locator(".mxCell");
  if (!(await cells.count())) await click(page, "Build Matrix Across Workspace");
  await visible(cells.first());
  await cells.first().click();
  const popover = page.getByRole("dialog", { name: /·/ });
  await visible(popover.getByRole("heading", { name: "Cited contract passages" }));
  await visible(popover.getByRole("heading", { name: "Cross-clause reasoning" }));
  await visible(popover.getByRole("button", { name: "Re-run", exact: true }));
  await visible(popover.getByRole("button", { name: /^(Lock|Unlock)$/ }));
  await visible(popover.getByRole("button", { name: "Flag", exact: true }));
  await visible(popover.getByRole("button", { name: "Approve", exact: true }));
  const text = await popover.innerText();
  assert.doesNotMatch(text, /market standard|off standard in \d+%/i);
  if (await popover.getByRole("button", { name: "Unlock", exact: true }).count()) {
    await click(popover, "Unlock");
    await visible(popover.getByRole("button", { name: "Lock", exact: true }));
  }
  await popover.getByRole("button", { name: "Lock", exact: true }).click();
  await visible(popover.getByRole("button", { name: "Unlock", exact: true }));
  await popover.getByRole("button", { name: "Approve", exact: true }).click();
  await visible(popover.getByText(/approved/i));
  await click(popover, "Close");
  await page.goto(`${origin}/?id=${docId}`);
  await visible(page.locator(".desk .stage"));
  console.log("Tabular review matrix popover with Re-run, Lock, Flag, and Approve ✓");
}

async function checkHorizonMorningBrief(page) {
  await page.goto(`${origin}/?view=portfolio&tab=risk`);
  await visible(page.getByText("Your morning legal brief", { exact: true }));
  await visible(page.getByText("Nearing Est. Deal Close Date").first());
  await visible(page.getByText("Overdue approvals").first());
  await visible(page.getByText("External drafts stalled > 5 days").first());
  await visible(page.getByText("Returned rounds with untracked changes").first());
  await visible(page.getByText("Upcoming renewal opt-out cutoffs").first());
  const briefText = await page.locator(".pfHorizon").innerText();
  assert.doesNotMatch(briefText, /market standard|off standard in \d+%/i);
  const { horizon } = await (await fetch(`${origin}/api/portfolio`)).json();
  const briefDay = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  }).format(new Date());
  const briefLabel = new Date(`${briefDay}T12:00:00Z`).toLocaleDateString("en-US", {
    weekday: "long", month: "long", day: "numeric", year: "numeric", timeZone: "UTC",
  });
  assert.equal(horizon.briefTimeZone, "America/New_York");
  assert.equal(horizon.briefDate, briefDay);
  assert.equal(horizon.briefDateLabel, briefLabel);
  assert.match(briefText, new RegExp(briefLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  const dayMs = (day) => Date.parse(`${day}T00:00:00Z`);
  for (const row of horizon.queues.closeDates) {
    const expected = Math.round((dayMs(row.estimatedCloseDate) - dayMs(horizon.briefDate)) / 86_400_000);
    assert.equal(row.daysUntilClose, expected, `${row.title} close-date count must match ${horizon.briefDate}`);
  }
  for (const row of horizon.queues.renewalOptOuts) {
    const expected = Math.round((dayMs(row.dueDate) - dayMs(horizon.briefDate)) / 86_400_000);
    assert.equal(row.daysUntilDue, expected, `${row.title} opt-out count must match ${horizon.briefDate}`);
  }
  assert.ok(horizon.queues.closeDates.length >= 1, "Demo should record at least one nearing close date");
  assert.ok(horizon.queues.stalledExternal.length >= 1, "Demo should include an external draft stalled more than 5 days");
  assert.ok(horizon.queues.returnedRounds.length >= 1, "Demo should include a returned round with untracked changes");
  const open = page.locator('.pfHorizon button[aria-label^="Open "]').first();
  await visible(open);
  const title = await open.getAttribute("aria-label");
  await open.click();
  const id = new URL(page.url()).searchParams.get("id");
  assert.ok(id, "Horizon queue should open the relevant matter");
  const doc = await (await fetch(`${origin}/api/doc?id=${id}`)).json();
  assert.ok(title.includes(doc.title), `Expected ${title} to open ${doc.title}`);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/?view=portfolio&tab=risk`);
  await visible(page.getByText("Your morning legal brief", { exact: true }));
  await noOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/?view=review`);
  await visible(page.locator(".desk .stage"));
  assert.equal(new URL(page.url()).searchParams.get("view"), "review");
  console.log("Horizon morning legal brief queues, recorded dates, and Review Desk routing ✓");
}

async function checkRepositorySearch(page) {
  await page.goto(origin);
  await visible(page.getByRole("heading", { name: /Good (morning|afternoon|evening), Alex/ }));
  await page.keyboard.press("Meta+K");
  const dialog = page.getByRole("dialog", { name: "Search repository" });
  if (!(await dialog.count())) await page.keyboard.press("Control+K");
  await visible(dialog);
  await visible(dialog.getByRole("tab", { name: "All" }));
  await visible(dialog.getByRole("tab", { name: "Matters" }));
  await visible(dialog.getByRole("tab", { name: "Templates" }));
  await visible(dialog.getByRole("tab", { name: "Counterparties" }));
  await visible(dialog.getByRole("tab", { name: "Owners" }));
  await dialog.getByLabel("Search repository").fill("Northstar");
  await visible(dialog.getByRole("tab", { name: /Templates 0/ }));
  await visible(dialog.getByRole("option", { name: /Exam Hosting MSA/ }).first());
  await dialog.getByRole("tab", { name: "Templates" }).click();
  await dialog.getByLabel("Search repository").fill("NDA");
  await visible(dialog.getByRole("option", { name: /Mutual NDA/ }).first());
  await dialog.getByRole("tab", { name: "Owners" }).click();
  await dialog.getByLabel("Search repository").fill("Maya");
  await visible(dialog.getByRole("option", { name: /Maya Chen/ }).first());
  await visible(dialog.getByText(/\d+ matters?/));
  await dialog.getByRole("tab", { name: "Matters" }).click();
  await dialog.getByLabel("Search repository").fill("");
  await dialog.getByLabel("Expiry urgency").selectOption("unrecorded");
  await dialog.getByRole("button", { name: /saas/ }).click();
  await dialog.getByLabel("Saved view name").fill("SaaS matters");
  await dialog.getByRole("button", { name: "Save view" }).click();
  await visible(dialog.getByRole("button", { name: "SaaS matters", exact: true }));
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "hidden" });
  await page.goto(`${origin}/?view=portfolio&tab=copilot`);
  await visible(page.getByText("Faceted repository search"));
  const qa = page.locator("form").filter({ has: page.getByLabel("Ask a portfolio question") });
  await qa.getByLabel("Ask a portfolio question").fill("Which active vendor contracts permit unilateral price increases above 5%?");
  await click(qa, "Ask Portfolio");
  await visible(qa.getByText(/will not invent a citation/i));
  assert.equal(await qa.locator(".clmFeedRow").count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(origin);
  await page.getByRole("button", { name: "Search contracts" }).click();
  await visible(page.getByRole("dialog", { name: "Search repository" }));
  await noOverflow(page);
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/?view=review`);
  await visible(page.locator(".desk .stage"));
  console.log("Faceted Cmd+K repository search, saved views, tags, expiry, and cited Q&A abstention ✓");
}

async function checkMemoryPlaybookGaps(page) {
  await page.goto(`${origin}/?view=portfolio&tab=memory`);
  await visible(page.getByRole("tab", { name: /Memory & Playbook Gaps/ }));
  await visible(page.getByText("Weekly Playbook Gap Report", { exact: true }));
  await visible(page.getByRole("heading", { name: "Blind spots" }));
  await visible(page.getByRole("heading", { name: "Stale positions" }));
  await visible(page.getByText("Past negotiation decisions", { exact: true }));
  await visible(page.getByText("Counterparty profiles", { exact: true }));
  const tabText = await page.locator("[role=tabpanel]").innerText();
  assert.doesNotMatch(tabText, /31 of 33|market standard|Workspace Seed/i);
  assert.match(tabText, /completed review/);
  const inspect = page.getByRole("button", { name: "Inspect" }).first();
  await inspect.click();
  await visible(page.getByRole("heading", { name: "Provenance", exact: true }));
  await page.getByRole("button", { name: "Close" }).click();
  const memory = await (await fetch(`${origin}/api/memory?windowDays=7`)).json();
  const citedId = memory.memory.decisions.find((item) => item.ruleId === "liability")?.matterId;
  if (citedId) {
    const other = memory.memory.decisions.find((item) => item.ruleId === "liability" && item.matterId !== citedId);
    if (other) {
      await page.goto(`${origin}/?id=${other.matterId}`);
      await visible(page.locator(".desk .stage"));
      const citation = page.locator(".memoryCitations").first();
      if (await citation.count()) await visible(citation);
    }
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/?view=portfolio&tab=memory`);
  await visible(page.getByText("Weekly Playbook Gap Report", { exact: true }));
  await noOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log("Memory, counterparty profiles, and weekly playbook gap report ✓");
}

async function checkPortfolioRiskMap(page) {
  await page.goto(`${origin}/?view=portfolio&tab=risk`);
  await visible(page.getByRole("tab", { name: /Horizon & Risk Map/ }));
  await visible(page.getByText("Portfolio Risk Map", { exact: true }));
  await visible(page.getByText("Escalate early (risk 75+ & > $1M)", { exact: true }));
  await visible(page.getByText("Contract value (log scale)"));
  await visible(page.locator(".rmChart svg").getByText("Escalate early (risk 75+ & > $1M)", { exact: true }));
  const mapText = await page.locator(".rmWrap").innerText();
  assert.doesNotMatch(mapText, /market standard|off standard in \d+%/i);
  await page.getByRole("tab", { name: /Waiting on others/ }).click();
  await visible(page.getByText("Waiting on: Agents").first());
  await page.getByRole("tab", { name: /Needs me/ }).click();
  await page.getByRole("tab", { name: /Sent & signed/ }).click();
  await page.getByRole("tab", { name: /All matters/ }).click();
  await page.getByLabel("Department filter").selectOption({ label: "Assessment Platforms" });
  const bubble = page.locator('main circle[role="button"]').first();
  await visible(bubble);
  await bubble.click();
  const card = page.getByLabel(/Selected /);
  await visible(card);
  await visible(card.getByText("Contract value"));
  await visible(card.getByText("Risk score"));
  await visible(card.getByText(/Waiting on:/));
  const sla = await card.innerText();
  assert.match(sla, /\d+ d left|Due today|\d+ d overdue|No SLA/);
  await page.getByLabel("Department filter").selectOption({ label: "All departments" });
  await page.goto(`${origin}/?id=sample`);
  await visible(page.locator(".desk .stage"));
  console.log("Portfolio risk map bubble matrix, queues, filters, and selected-matter card ✓");
}

async function checkContractLifecycle(page) {
  await page.goto(`${origin}/?id=demo-controls`);
  await visible(page.locator(".desk .stage"));
  await visible(page.getByRole("button", { name: "Signed", exact: true }));
  await visible(page.getByText("Currently with Internal"));
  await page.goto(`${origin}/?id=demo-overflow`);
  await visible(page.getByRole("button", { name: "Counterparty Review", exact: true }));
  await visible(page.getByText("Currently with External"));
  await page.goto(`${origin}/?id=demo-exam-hosting-amd`);
  await visible(page.getByText("Currently with Agents"));
  await page.goto(`${origin}/?view=approvals&id=demo-controls&tab=lifecycle`);
  await visible(page.getByRole("heading", { name: "Signed", exact: true }));
  await visible(page.getByText("Currently with Internal"));
  const envelope = page.getByRole("region", { name: "Signature envelope" });
  await visible(envelope.getByText("Prepare envelope records the packet"));
  await visible(envelope.getByRole("heading", { name: "Signature envelope" }));
  await page.getByRole("button", { name: /Activate Contract/ }).click();
  const confirm = page.getByRole("dialog", { name: "Activate Contract" });
  await visible(confirm);
  await visible(confirm.getByRole("heading", { name: "Activate Contract", exact: true }));
  await visible(confirm.getByRole("button", { name: "Confirm activation" }));
  await confirm.getByRole("button", { name: "Keep signed" }).click();
  await visible(page.getByRole("heading", { name: "Signed", exact: true }));
  await page.goto(`${origin}/?view=approvals&id=demo-insights&tab=lifecycle`);
  await visible(page.getByRole("heading", { name: "Approval", exact: true }));
  await visible(page.getByRole("button", { name: "Cancel approval" }));
  await visible(page.getByRole("button", { name: "Redraft" }));
  await page.goto(`${origin}/?view=approvals&id=demo-print-run&tab=lifecycle`);
  await visible(page.getByRole("heading", { name: "Out for Signature", exact: true }));
  await visible(page.getByRole("button", { name: "Revoke signature state" }));
  await page.goto(`${origin}/?view=approvals&tab=board`);
  await visible(page.getByRole("heading", { name: /Approval board|Approvals/ }).first());
  await page.goto(`${origin}/?id=sample`);
  await visible(page.locator(".desk .stage"));
  await visible(page.getByRole("button", { name: "Draft", exact: true }));
  const reviewRecord = page.getByLabel("Vendor and contract record");
  await visible(reviewRecord);
  await reviewRecord.locator("summary").click();
  await visible(page.getByText("Matched from contract"));
  await page.goto(`${origin}/?view=approvals&id=sample&tab=lifecycle`);
  await visible(page.getByLabel("Vendor and contract record"));
  await visible(page.getByText("Confirm the directory vendor before activation"));
  await page.goto(`${origin}/?view=vendors`);
  await visible(page.getByRole("heading", { name: /Vendor profiles/ }));
  await visible(page.getByText("ISO expiry").first());
  await visible(page.getByText("Data categories").first());
  await visible(page.getByText("Sub-processors").first());
  await visible(page.getByRole("button", { name: "Add vendor" }));
  console.log("Contract lifecycle, Currently with badge, and Activate Contract confirmation ✓");
}

async function checkClauseScopedApprovals(page) {
  await page.goto(`${origin}/?id=demo-insights`);
  await visible(page.locator(".desk .stage"));
  await visible(page.getByRole("button", { name: "Approval", exact: true }));
  await visible(page.getByText("Currently with Internal"));
  await visible(page.getByRole("region", { name: "Required approval chain" }));
  await page.goto(`${origin}/?view=approvals&id=demo-insights&tab=approvals`);
  await visible(page.getByRole("heading", { name: "Approval steps" }));
  await visible(page.getByText("LOGIC CONDITION").first());
  await visible(page.getByText(/Assigned /).first());
  const before = await (await fetch(`${origin}/api/approvals?id=demo-insights`)).json();
  const review = await (await fetch(`${origin}/api/doc?id=demo-insights`)).json();
  const openChange = (review.changes || []).find(
    (change) => change.ruleId && ["proposed", "tracked"].includes(change.status) && !change.escalated,
  );
  assert.ok(openChange, "demo-insights needs an open playbook change to select a rung");
  const proposed = await fetch(`${origin}/api/action?id=demo-insights`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      author: "Counsel",
      action: {
        type: "propose",
        id: openChange.id,
        clauseId: openChange.clauseId,
        after: openChange.after,
        reason: openChange.reason,
        position: "Fallback 2",
        rung: "fallback_2",
        expectedRevision: review.revision,
      },
    }),
  });
  assert.equal(proposed.status, 200);
  const after = await (await fetch(`${origin}/api/approvals?id=demo-insights`)).json();
  assert.ok(after.approvals.some((step) => /Fallback 2 selected/.test(step.logicCondition || "")));
  assert.notDeepEqual(
    before.approvals.filter((step) => step.status !== "superseded").map((step) => step.logicCondition).sort(),
    after.approvals.filter((step) => step.status !== "superseded").map((step) => step.logicCondition).sort(),
  );
  await page.goto(`${origin}/?view=approvals&id=demo-insights&tab=approvals`);
  await visible(page.getByText(/Fallback 2 selected/).first());
  console.log("Clause-scoped approval chain, logic conditions, and elapsed assignment time ✓");
}

async function checkNegotiationTimeline(page) {
  await page.goto(`${origin}/?id=demo-accessibility`);
  await visible(page.locator(".desk .stage"));
  await visible(page.getByRole("button", { name: "Internal Review", exact: true }));
  await visible(page.getByText("Currently with Internal"));
  await page.getByRole("main").getByRole("button", { name: "Negotiation timeline", exact: true }).click();
  const timeline = page.getByRole("dialog", { name: "Negotiation timeline" });
  await visible(timeline.getByRole("heading", { name: "Negotiation timeline" }));
  await visible(timeline.getByText("Times and cycle lengths come only from records already stored on this matter."));
  await visible(timeline.getByText(/Sent · Round 1/).first());
  await visible(timeline.getByText(/Returned ·/).first());
  await visible(timeline.getByText("Internal comment", { exact: true }));
  await visible(timeline.getByText(/Lifecycle ·/).first());
  await visible(timeline.getByRole("button", { name: "View cycle time tracker" }));
  assert.equal(await timeline.getByText(/Last seen/i).count(), 0);
  assert.equal(await timeline.getByText(/dispute history/i).count(), 0);
  await click(timeline, "Close");
  await page.goto(`${origin}/?view=approvals&id=demo-accessibility&tab=lifecycle`);
  await visible(page.getByRole("heading", { name: "Internal Review", exact: true }));
  await visible(page.getByText("Currently with Internal"));
  await visible(page.getByRole("heading", { name: "Negotiation timeline" }));
  await visible(page.getByText(/Sent · Round 1/).first());
  await page.goto(`${origin}/?id=sample`);
  await visible(page.locator(".desk .stage"));
  await visible(page.getByRole("button", { name: "Draft", exact: true }));
  console.log("Negotiation timeline of recorded turns, versions, and lifecycle events ✓");
}

async function checkDraftingCanvas(page) {
  await page.goto(`${origin}/?view=draft&id=sample`);
  await visible(page.locator(".dc"));
  await visible(page.getByLabel("Legal context").getByText("Jurisdictions"));
  await visible(page.getByLabel("Legal context").getByText("EN-US"));
  await visible(page.getByLabel("Legal context").getByText("Company Profile"));
  await visible(page.getByRole("button", { name: "Draft", exact: true }));
  await visible(page.getByText("Currently with Internal"));
  await visible(page.getByText("Local drafting · AI off"));
  await page.getByLabel("Drafting copilot message").fill("Make this mutual");
  const indemnity = page.locator(".dcPaper p").filter({ hasText: /indemnif/i }).first();
  await indemnity.click();
  await click(page, "Send");
  await visible(page.locator(".dcDiffBar"));
  await visible(page.getByRole("button", { name: /Accept all/ }));
  await visible(page.getByRole("button", { name: /Reject all/ }));
  assert.match(await page.locator(".dcAcceptAll").innerText(), /Ctrl\+Enter/);
  assert.match(await page.locator(".dcRejectAll").innerText(), /Ctrl\+Backspace/);
  assert.ok(await page.evaluate(() =>
    [...document.querySelectorAll(".dcDiffBar button")].every((btn) => {
      const box = btn.getBoundingClientRect();
      return box.left >= 0 && box.right <= innerWidth && box.width > 0 && btn.scrollWidth <= btn.clientWidth + 1;
    })), "Desktop diff controls and shortcuts must be fully visible");
  await page.getByLabel("Drafting copilot message").fill("/");
  await visible(page.getByRole("listbox", { name: "Contracts" }));
  await page.getByLabel("Drafting copilot message").fill("@");
  await visible(page.getByRole("listbox", { name: "People" }));
  await noOverflow(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`${origin}/?view=draft&id=sample`);
  await visible(page.locator(".dc"));
  await visible(page.getByText("Currently with Internal"));
  await page.getByRole("tab", { name: "Document" }).click();
  assert.equal(await page.locator(".dcPaper").evaluate((paper) => paper.scrollTop), 0);
  assert.ok(await page.evaluate(() => {
    const paper = document.querySelector(".dcPaper");
    const first = paper?.querySelector("h2, p");
    if (!paper || !first) return false;
    return first.getBoundingClientRect().top >= paper.getBoundingClientRect().top - 1;
  }), "Phone document must not clip the opening paragraph");
  assert.ok(await page.evaluate(() =>
    [...document.querySelectorAll(".dc button")].filter((btn) => btn.offsetParent).every((btn) => {
      const box = btn.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44;
    })), "Drafting canvas controls must be at least 44px on a phone");
  assert.ok(await page.evaluate(() =>
    [".dcReject", ".dcAcceptAll", ".dcRejectAll"].every((sel) => {
      const box = document.querySelector(sel)?.getBoundingClientRect();
      return box && box.left >= 0 && box.right <= innerWidth && box.top >= 0 && box.bottom <= innerHeight;
    })), "Phone Reject, Accept all, and Reject all must be fully visible");
  await page.getByRole("tab", { name: "Copilot" }).click();
  assert.ok(await page.evaluate(() => {
    const box = document.querySelector(".dcReject")?.getBoundingClientRect();
    return box && box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight;
  }), "Phone copilot must keep Reject fully visible");
  await noOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`${origin}/?id=sample`);
  await visible(page.locator(".desk .stage"));
  await visible(page.getByRole("button", { name: "Draft", exact: true }));
  await visible(page.getByText("Currently with Internal"));
  console.log("Drafting canvas, context chips, local rewrite, mentions, and lifecycle badges ✓");
}

async function checkApproverBottleneckBoard(page) {
  await page.goto(`${origin}/?view=approvals&tab=board`);
  await visible(page.getByRole("heading", { name: "Who is holding matters" }));
  await visible(page.getByRole("heading", { name: "Approver bottleneck board" }));
  assert.equal(await page.getByText("Yours to approve").count(), 0);
  await visible(page.getByText(/Waiting on /).first());
  await visible(page.getByText(/Waiting /).first());
  await visible(page.getByText("LOGIC CONDITION").first());
  await visible(page.getByText(/Assigned /).first());
  await visible(page.getByText(/Currently with /).first());
  const board = await (await fetch(`${origin}/api/approvals/board`)).json();
  assert.ok(board.holders?.length, "bottleneck board needs recorded holders");
  assert.ok(board.columns.flatMap((column) => column.items).every((item) => item.waitingLabel && item.dependencyLabel));
  const pending = board.columns.flatMap((column) => column.items)
    .find((item) => item.status === "pending" && item.reviewId !== "demo-insights")
    || board.columns.flatMap((column) => column.items).find((item) => item.status === "pending");
  assert.ok(pending, "demo needs a pending approval to nudge");
  const card = page.locator(".boardCard").filter({ hasText: pending.title.replace(/ \((Kickout -> Review Desk|< \$50k Paper Deflection)\)$/, "") }).first();
  await card.getByRole("button", { name: "Nudge" }).click();
  await visible(page.getByText("Reminder logged · No email sent"));
  await card.getByRole("button", { name: "Prepare approval link" }).click();
  await visible(page.getByText("Copy this signed link. Quill does not send email."));
  const href = await card.locator(".boardLink a").getAttribute("href");
  assert.match(href, /view=approve&token=/);
  await page.goto(href);
  await visible(page.getByRole("region", { name: "Email-link approval" }).getByRole("heading", { name: "Approval link" }));
  await visible(page.getByRole("button", { name: "Approve" }));
  await page.getByRole("button", { name: "Approve" }).click();
  await visible(page.getByRole("status").filter({ hasText: /Approved .+ · from email link/ }));
  await page.goto(`${origin}/?view=approvals&tab=board`);
  await visible(page.getByRole("heading", { name: "Recorded email-link decisions" }));
  await visible(page.getByText(/Approved .+ · from email link/).first());
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.evaluate(() =>
    [...document.querySelectorAll(".boardActions button, .clmTabs button")].filter((btn) => btn.offsetParent).every((btn) => {
      const box = btn.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44;
    })), "Approver bottleneck board tap targets must be at least 44px on a phone");
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log("Approver bottleneck board, nudge without email, and signed email-link approval ✓");
}

async function checkContractHierarchy(page) {
  await page.goto(`${origin}/?view=portfolio&tab=families`);
  await visible(page.getByRole("tab", { name: /Contract Families/ }));
  const families = page.locator(".famWrap");
  const tree = families.getByRole("article");
  await visible(tree.getByText("Northstar Cloud · Exam Hosting", { exact: true }));
  await visible(tree.getByRole("button", { name: /MSA/ }).first());
  await visible(tree.getByRole("button", { name: /Exam Hosting DPA/ }));
  await visible(tree.getByRole("button", { name: /Exam Hosting SOW #1/ }));
  await visible(tree.getByRole("button", { name: /Amendment #1 to Exam Hosting SOW/ }));
  const linkDoc = families.getByLabel("Document to link");
  await linkDoc.locator("option", { hasText: "Research Compute Subscription" }).waitFor({ state: "attached" });
  assert.equal(
    await linkDoc.evaluate((el) => el.options[el.selectedIndex]?.textContent || ""),
    "Select a contract",
    "Add a child document must not preselect a contract from another Northstar matter",
  );
  assert.equal(await families.getByRole("button", { name: "Link into family" }).isDisabled(), true);
  const treeText = await tree.innerText();
  assert.doesNotMatch(treeText, /market standard|off standard in \d+%/i);
  await tree.getByRole("button", { name: /Exam Hosting SOW #1/ }).click();
  await page.waitForURL((url) => url.searchParams.get("id") === "demo-exam-hosting-sow");
  const family = page.getByLabel("Contract family hierarchy");
  await visible(family);
  await visible(family.getByText(/unintended override/i));
  await family.locator("details.famGoverning").evaluate((el) => {
    el.open = true;
  });
  await visible(family.getByText(/Limitation of liability/).first());
  await visible(family.getByText(/Governing law/).first());
  const reviewText = await family.innerText();
  assert.match(reviewText, /California|New York|liability/i);
  assert.match(reviewText, /preceding (?:six \(6\)|6) months|three \(3\) months/i);
  assert.doesNotMatch(reviewText, /market standard|off standard in \d+%/i);
  await page.goto(`${origin}/?id=demo-exam-hosting-amd`);
  const amendment = page.getByLabel("Contract family hierarchy");
  await visible(amendment);
  await visible(amendment.getByText(/Parent terms loaded/));
  await visible(amendment.getByText(/explicit override/i));
  assert.equal(await amendment.getByText(/unintended override/i).count(), 0);
  await page.goto(`${origin}/?id=sample`);
  await visible(page.locator(".desk .stage"));
  assert.equal(await page.getByLabel("Contract family hierarchy").count(), 0);
  console.log("Contract family tree, parent clauses, and SOW override flags ✓");
}

async function checkProvenance(page) {
  const log = page.getByLabel("Governed AI provenance");
  await visible(log.getByRole("button", { name: /^Provenance · \d+ governed actions?$/ }));
  const collapsed = await log.innerText();
  assert.match(collapsed, /Deterministic review/);
  assert.doesNotMatch(collapsed, /market standard|off standard in \d+%/i);
  await log.getByRole("button", { name: /^Provenance · \d+ governed actions?$/ }).click();
  await visible(log.getByText("Counts come only from recorded workspace actions. Quill does not invent telemetry."));
  await visible(log.getByRole("link", { name: "Export JSON" }));
  await visible(log.getByRole("link", { name: "Export PDF" }));
  const expanded = await log.innerText();
  assert.match(expanded, /first_pass\.run|human\.accept|Chain verified/);
  assert.doesNotMatch(expanded, /market standard|QUILL_AI_KEY|api[_-]?key/i);
  console.log("Governed AI provenance log, deterministic model, and JSON/PDF export ✓");
}

async function checkReviewExceptions(page, mixedId) {
  await page.goto(origin);
  const ref = `Matter ${mixedId}`;
  for (const title of ["Recent contracts", "Returned drafts"]) {
    const section = page.locator("section.wsCard").filter({ has: page.getByRole("heading", { name: title }) });
    await visible(section.getByText(ref, { exact: false }));
  }
  await page.goto(`${origin}/?view=assistant`);
  await visible(page.locator(".aqContext").getByText("Workspace portfolio"));
  assert.equal(await page.locator(".aqScopes").getByRole("button", { name: "Portfolio", exact: true }).getAttribute("aria-pressed"), "true");
  assert.equal(await page.locator(".aqContext").getByText("Master Services Agreement").count(), 0);
  await page.getByLabel("Question for Quill").fill("Which contracts renew automatically?");
  await click(page, "Send question");
  const review = page.locator(".aqTurn").last().locator(".reviewExceptions");
  assert.ok(await review.locator(".aqSource").evaluateAll((buttons) =>
    buttons.every((btn) => btn.getClientRects().length === 0)),
  "Closed unresolved-contract links must stay hidden");
  await review.locator("summary").click();
  const rows = review.getByRole("button");
  assert.ok((await rows.count()) >= 2);
  assert.ok(await rows.evaluateAll((buttons) => buttons.every((btn) =>
    [...btn.querySelectorAll("span, small")].every((el) =>
      !el.clientWidth || (el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight)))));
  await noOverflow(page);
  await rows.filter({ hasText: ref }).click();
  await page.waitForURL((url) => url.searchParams.get("id") === mixedId);
  console.log("Same-title labels, unclipped renewal exceptions and direct links to unresolved contracts ✓");
}

async function checkIntake(page) {
  const workflowId = "wf-mutual-nda";
  const businessUnitId = "bu-assessment-platforms";
  const answers = { counterpartyName: "Field & Garden", governingLaw: "Delaware", confidentialityYears: 4 };
  const sessions = async () => (await fetch(`${origin}/api/workflows/sessions`)).json();
  const before = await sessions();
  const { session } = await post("workflows/sessions", {
    workflowId, businessUnitId, variables: answers, draft: true,
  });
  const legacy = `${origin}/?workflow=${workflowId}&session=${session.id}`;
  await page.goto(legacy);
  await heading(page, "Saved intake");
  const form = page.locator(".wpIntake");
  assert.equal(await form.getByLabel("Business unit").inputValue(), businessUnitId);
  assert.equal(await form.getByLabel("Counterparty legal name").inputValue(), answers.counterpartyName);
  assert.equal(await form.getByLabel("Governing law").inputValue(), "Delaware");
  for (const name of ["Business purpose", "Effective date", "Full name"]) {
    assert.equal(await form.getByLabel(name).inputValue(), "", `${name} cannot be invented`);
  }
  await form.getByLabel("Business purpose").fill("Joint planning");
  await click(form, "Save draft");
  await visible(form.getByText(/Revision 2/));
  const savedUrl = new URL(page.url());
  assert.equal(savedUrl.searchParams.get("session"), session.id);
  assert.equal(savedUrl.searchParams.get("view"), "intake");
  await page.reload();
  await heading(page, "Saved intake");
  assert.equal(await form.getByLabel("Business purpose").inputValue(), "Joint planning");
  await form.getByLabel("Effective date").fill("2027-03-12");
  await form.getByLabel("Full name").fill("Robin Hart");
  await form.getByLabel("Title", { exact: true }).fill("General Counsel");
  await form.getByLabel("Email").fill("rh@example.test");
  await click(form, "Submit and create review");
  await heading(page, "Completed intake");
  await page.goto(legacy);
  await visible(button(form, "Open linked review"));
  assert.equal(await button(form, "Submit and create review").count(), 0);
  assert.equal(await form.locator("input:enabled,select:enabled,textarea:enabled").count(), 0);
  const after = await sessions();
  assert.equal(after.length, before.length + 1);
  const completed = after.find((item) => item.id === session.id);
  assert.ok(completed.linkedReviewId);
  const doc = await (await fetch(`${origin}/api/doc?id=${completed.linkedReviewId}`)).json();
  assert.match(doc.title, /Field & Garden/);
  assert.notEqual(doc.dealVariables.contractValueUsd, 0, "A missing NDA fee is not zero");
  await click(form, "Open linked review");
  await page.waitForURL((url) => url.searchParams.get("id") === completed.linkedReviewId);
  await visible(page.locator(".desk .stage").getByText(/Joint planning/).first());
  await page.goto(`${legacy}-missing`);
  await visible(page.getByText(/Saved intake not found/));
  assert.equal(await form.count(), 0);
  const draft = await post("workflows/sessions", {
    workflowId, businessUnitId, variables: { counterpartyName: "Continue From Home" }, draft: true,
  });
  await page.goto(`${origin}/?view=workflows&session=${draft.session.id}`);
  await heading(page, "Saved intake");
  assert.equal(await form.getByLabel("Counterparty legal name").inputValue(), "Continue From Home");
  await page.goto(origin);
  await visible(page.getByRole("heading", { name: /Good (morning|afternoon|evening), Alex/ }));
  await page.getByRole("button", { name: /Continue From Home/ }).click();
  await heading(page, "Saved intake");
  assert.equal(new URL(page.url()).searchParams.get("session"), draft.session.id);
  console.log("Legacy and canonical links resume the same intake and lead to a single generated review ✓");
}

async function checkDataManager(page) {
  const answers = {
    counterpartyName: "Packet Counterparty LLC",
    purpose: "Joint evaluation",
    effectiveDate: "2026-08-15",
    governingLaw: "Delaware",
    confidentialityYears: 3,
    includeDpa: true,
    includeOrderForm: false,
    signatories: [{ fullName: "Alex Morgan", title: "VP Legal", email: "alex@meridian.example" }],
  };
  const { session } = await post("workflows/sessions", {
    workflowId: "wf-commercial-packet",
    businessUnitId: "bu-assessment-platforms",
    variables: answers,
  });
  assert.equal(session.generatedArtifacts.length, 3);
  await page.goto(`${origin}/?view=intake&tab=sessions`);
  await heading(page, "Packet Counterparty LLC · Commercial packet");
  await click(page, "Edit session");
  await heading(page, "Edit session");
  const form = page.locator(".wpIntake");
  await visible(form.getByText("Counsel cover memo · Held for counsel"));
  await form.getByLabel("Business purpose").fill("Revised joint evaluation");
  await click(form, "Regenerate documents");
  await visible(form.getByText(/Revision 2/));
  await page.goto(`${origin}/?view=intake&tab=sessions`);
  const card = page.locator("article.clmCard").filter({ hasText: "Packet Counterparty LLC" });
  await card.getByLabel("Push Packet Counterparty LLC into another workflow").selectOption("wf-mutual-nda");
  await click(card, "Push shared variables");
  await heading(page, "Saved intake");
  assert.equal(await form.getByLabel("Counterparty legal name").inputValue(), "Packet Counterparty LLC");
  assert.equal(await form.getByLabel("Business purpose").inputValue(), "Revised joint evaluation");
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log("Data Manager edits a saved packet, regenerates documents, and pushes shared variables ✓");
}

async function checkWorkflowBuilder(page) {
  await page.goto(`${origin}/?view=intake&tab=builder`);
  const builder = page.locator(".wpBuilder");
  await heading(builder, "Workflows");
  await click(builder, "New workflow");
  await builder.getByLabel("Workflow name").fill("Pilot services intake");
  await builder.getByLabel("Description").fill("Collect a counterparty and a Show-if note for a custom intake.");
  await click(builder, "Add field");
  const fields = builder.locator(".wpQuestionCard");
  await fields.nth(1).getByLabel("Label").fill("Needs extra review?");
  await fields.nth(1).getByLabel("Variable name").fill("needsReview");
  await fields.nth(1).getByLabel("Field type").selectOption("boolean");
  await click(builder, "Add field");
  await fields.nth(2).getByLabel("Label").fill("Review note");
  await fields.nth(2).getByLabel("Variable name").fill("reviewNote");
  await fields.nth(2).getByLabel("Show if").check();
  await fields.nth(2).getByLabel("When").selectOption("needsReview");
  await fields.nth(2).getByLabel("Value").fill("true");
  await click(builder, "Add template");
  await builder.getByLabel("Template name").fill("Pilot summary");
  await builder.getByLabel("Template text").fill("Pilot intake for {{ counterpartyName }}.");
  await click(builder, "Save workflow");
  await visible(builder.getByText(/Saved Pilot services intake/));
  const saved = (await (await fetch(`${origin}/api/workflows`)).json()).find((wf) => wf.name === "Pilot services intake");
  assert.ok(saved, "Custom workflow was saved");
  assert.equal(saved.questions.find((q) => q.variable === "reviewNote")?.showIf?.variable, "needsReview");
  await page.goto(`${origin}/?view=intake&workflow=${encodeURIComponent(saved.id)}`);
  await visible(page.getByRole("button", { name: /Pilot services intake/ }));
  const form = page.locator(".wpIntake");
  await form.getByLabel("Counterparty legal name").fill("Pilot Counterparty LLC");
  assert.equal(await form.getByLabel("Review note").count(), 0);
  await form.getByLabel("Needs extra review?").selectOption("true");
  await visible(form.getByLabel("Review note"));
  await form.getByLabel("Review note").fill("Route this pilot to counsel.");
  await click(form, "Save draft");
  await heading(page, "Saved intake");
  assert.equal(await form.getByLabel("Review note").inputValue(), "Route this pilot to counsel.");
  await page.setViewportSize({ width: 390, height: 844 });
  await noOverflow(page);
  await page.setViewportSize({ width: 1440, height: 900 });
  console.log("Owner builder saves a custom workflow and intake renders Show-if fields ✓");
}

// Playwright considers offscreen headings visible. Count the titles actually
// readable inside the scrollable list before any keyboard or pointer action.
async function checkIssues(page, minimum) {
  await heading(page, payment);
  await page.evaluate(() => document.fonts.ready);
  await noOverflow(page);
  const titles = await page.locator(".cards").evaluate((list) => {
    const bounds = list.getBoundingClientRect();
    return [...list.querySelectorAll(".activeIssue, .issueSummary strong")]
      .filter((title) => {
        const rect = title.getBoundingClientRect();
        return (
          rect.height > 0 &&
          rect.top >= bounds.top &&
          rect.bottom <= bounds.bottom &&
          rect.left >= 0 &&
          rect.right <= innerWidth &&
          title.scrollWidth <= title.clientWidth
        );
      })
      .map((title) => title.textContent);
  });
  const { width, height } = page.viewportSize();
  assert.ok(titles.length >= minimum, `${width}x${height}: only ${titles.length} readable issues: ${titles}`);
  assert.deepEqual(titles.slice(0, 2), [payment, renewal]);
  await button(page, "Track edit").click({ trial: true });
  console.log(`${width}x${height}: ${titles.length} fully visible issue headings ✓`);
}

try {
  const a = await open(origin, 1440, 900);
  const nav = (label) =>
    a.getByRole("navigation", { name: "Main" }).getByRole("link", { name: label, exact: true }).click();
  await visible(a.getByRole("heading", { name: /Good (morning|afternoon|evening), Alex/ }));
  const deskLink = a.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Review Desk", exact: true });
  assert.equal(await deskLink.getAttribute("href"), "/?view=review");
  await deskLink.click();
  await visible(a.locator(".desk .stage"));
  assert.equal(new URL(a.url()).searchParams.get("view"), "review");
  assert.equal(new URL(a.url()).searchParams.get("id"), null);
  await a.goto(`${origin}/?view=review`);
  await visible(a.locator(".desk .stage"));
  assert.equal(new URL(a.url()).searchParams.get("view"), "review");
  await nav("Contracts");
  await heading(a, "Contracts");
  await nav("Home");
  const { horizon, riskMap } = await (await fetch(`${origin}/api/portfolio`)).json();
  const returned = horizon.urgent.filter((entry) => entry.kind === "hidden_redline");
  if (returned.length) {
    const priorities = a.locator(".wsGrid .wsCard").first().locator("button.wsRow");
    await visible(priorities.first());
    const affected = returned.flatMap((entry) => entry.affected);
    const leading = await priorities.first().innerText();
    const [source] = affected;
    assert.ok(leading.includes(source.title), `Expected ${source.title} first, found ${leading}`);
    const expand = button(a, /^Show all \d+ priorities$/);
    if (await expand.count()) await expand.click();
    const ids = await priorities.evaluateAll((buttons) => buttons.map((el) => el.dataset.matterId));
    assert.deepEqual(ids.slice(0, affected.length).sort(), affected.map((row) => row.docId).sort());
    await priorities.first().click();
    await visible(dialog(a).getByRole("button", { pressed: true }).filter({ hasText: /Untracked|Mixed/ }));
    assert.equal(new URL(a.url()).searchParams.get("issue"), source.sourceId);
    assert.equal(new URL(a.url()).searchParams.get("id"), source.docId);
    const doc = await (await fetch(`${origin}/api/doc?id=${source.docId}`)).json();
    const round = doc.rounds.at(-1);
    const issue = round.returns.at(-1).issues.find((row) => row.id === source.sourceId);
    const anchor = round.sent[issue.source]?.id;
    if (anchor) {
      await visible(a.locator(`#clause-${anchor}.focus`));
      const section = doc.clauses.slice(0, doc.clauses.findIndex((c) => c.id === anchor) + 1)
        .findLast((c) => c.kind === "heading");
      if (section) assert.equal(
        await a.locator(".sections button.selected div").innerText(), section.text.replace(/^\d+(\.\d+)*\.\s*/, ""),
      );
    }
    await a.goBack();
    await visible(a.locator(".wsBrief"));
  }
  const reminders = async () => (await fetch(`${origin}/api/notifications`)).json();
  const { notifications } = await reminders();
  await a.getByRole("button", { name: /^Notifications/ }).click();
  await visible(a.locator(".notificationInbox"));
  if (notifications.length) {
    const item = notifications.find((row) => !row.read) || notifications[0];
    const view = item.kind === "approval" ? "approvals" : "obligations";
    const reminder = a.locator(".notificationItems button").nth(notifications.indexOf(item));
    await visible(reminder.getByText(item.title, { exact: true }));
    await reminder.click();
    await a.waitForURL(
      (url) => url.searchParams.get("view") === view && url.searchParams.get("id") === item.docId,
    );
    const attribute = item.kind === "approval" ? "data-step-id" : "data-obligation-id";
    await visible(a.locator(`[${attribute}="${item.sourceId}"]`));
    assert.equal(await a.locator(`[${attribute}]`).count(), 1);
    await a.reload();
    await visible(a.locator(`[${attribute}="${item.sourceId}"]`));
    assert.ok((await reminders()).notifications.find((row) => row.id === item.id)?.read);
    await nav("Home");
    console.log("Notification opens its matter and persists the read receipt ✓");
  } else {
    await visible(a.getByText("No active reminders."));
    await click(a, "Close notifications");
  }
  if (riskMap.points.some((p) => p.docId === "demo-voice"))
    await checkRenewalEvidence();
  const vanguard = riskMap.points.find((doc) => doc.docId === "demo-item-bank");
  if (vanguard) {
    await nav("My Work");
    await click(a, /^All work/);
    await click(a, `Obligation: ${vanguard.title} · Auto-renewal notice`);
    const exact = a.locator('[data-obligation-id="obl-demo-item-bank-renewal"]');
    await visible(exact);
    await a.waitForFunction(() => document.querySelectorAll("[data-obligation-id]").length === 1);
    assert.equal(await a.locator("[data-obligation-id]").count(), 1);
    await visible(exact.locator("details[open]"));
    await a.reload();
    await visible(exact);
    await a.setViewportSize({ width: 390, height: 844 });
    assert.ok(await exact.evaluate((el) => {
      const text = el.firstElementChild.getBoundingClientRect();
      return text.width > el.clientWidth * 0.85 && el.querySelector("summary").getBoundingClientRect().height >= 44 &&
        [...el.querySelectorAll(":scope > button")].every((btn) =>
        btn.getBoundingClientRect().height >= 44 && btn.getBoundingClientRect().top >= text.bottom);
    }), "Obligation actions must fit below the source on phones");
    await noOverflow(a);
    await a.setViewportSize({ width: 1440, height: 900 });
    await click(a, "Show all obligations");
    await visible(a.locator("[data-obligation-id]").nth(1));
    await a.goBack();
    await visible(exact);
    const staleLink = new URL(a.url());
    staleLink.searchParams.set("obligationId", "outdated-step");
    await a.goto(staleLink.href);
    await visible(a.getByText(/This obligation was replaced/));
    assert.equal(await a.locator("[data-obligation-id]").count(), 0);
    await a.goto(`${origin}/?view=obligations&obligationId=obl-demo-item-bank-renewal`);
    await visible(exact);
    assert.equal(new URL(a.url()).searchParams.get("id"), "demo-item-bank");
    await a.waitForFunction(() => document.querySelectorAll("[data-obligation-id]").length === 1);
    assert.equal(await a.locator("[data-obligation-id]").count(), 1);
    const pending = (await (await fetch(`${origin}/api/approvals/board`)).json()).columns
      .flatMap((column) => column.items)
      .find((item) => item.reviewId === "demo-insights");
    if (pending) {
      await a.goto(`${origin}/?view=approvals&stepId=${encodeURIComponent(pending.stepId)}`);
      await a.waitForURL((url) => url.searchParams.get("id") === "demo-insights" && url.searchParams.get("stepId"));
      await visible(a.locator(`[data-step-id="${pending.stepId}"]`));
      assert.equal(await a.locator("[data-step-id]").count(), 1);
    }
    console.log("Critical changes first; My Work opens the exact renewal, handles reload, Back and stale links ✓");
  }
  for (const page of [
    "Dashboard",
    "My Work",
    "Intake",
    "Blueprints",
    "Front Door",
    "Mail and drive",
    "Workflows",
    "Vendors",
    "Approvals",
    "Playbooks",
    "Obligations",
    "Usage",
    "Reports",
    "Administration",
    "Ask Quill",
    "Portfolio",
  ]) {
    await nav(page);
    await heading(a, page);
    assert.equal(await dialog(a).count(), 0, `Unexpected dialog on ${page}`);
    if (page === "Approvals" && notifications.some((item) => item.kind === "approval" && item.dueAt)) {
      await visible(a.locator(".boardCard").getByText(/^Due /).first());
    }
    await noOverflow(a);
  }
  const portfolioUrl = a.url();
  await a.reload();
  await heading(a, "Portfolio");
  const openFromPortfolio = async (locator) => {
    await visible(locator);
    const title = await locator.getAttribute("aria-label");
    await locator.press("Enter");
    await visible(a.locator(".desk .stage"));
    const id = new URL(a.url()).searchParams.get("id");
    const doc = await (await fetch(`${origin}/api/doc?id=${id}`)).json();
    assert.ok(title.includes(doc.title), `Expected ${title} to open ${doc.title}`);
    await a.goBack();
    assert.equal(a.url(), portfolioUrl);
    await heading(a, "Portfolio");
  };
  if (horizon.urgent.length > 3) {
    await visible(a.locator(".pfBrief > button"));
    assert.equal(await a.locator(".pfBrief > :not(button)").count(), 3);
    const compactMatters = await a.locator(".pfBrief .pfIssue strong").allInnerTexts();
    assert.equal(new Set(compactMatters).size, compactMatters.length, "Compact brief must not repeat one matter");
    await click(a, `Show all ${horizon.urgent.length} urgent items`);
    assert.equal(await a.locator(".pfBrief > :not(button)").count(), horizon.urgent.length);
    await click(a, "Show fewer");
  }
  await openFromPortfolio(a.locator('.pfBrief button[aria-label^="Open "]').first());
  const bubble = a.locator('main circle[role="button"]').first();
  await visible(bubble);
  await bubble.click();
  await visible(a.getByLabel(/Selected /));
  await a.getByRole("button", { name: /Open matter/ }).click();
  await visible(a.locator(".desk .stage"));
  await a.goBack();
  await heading(a, "Portfolio");
  await a.goForward();
  await visible(a.locator(".desk .stage"));
  await a.goBack();
  await nav("Home");
  await visible(a.locator(".wsBrief"));
  const homeUrl = a.url();
  await click(a, "Ask Quill panel");
  await visible(a.locator(".aqPanel"));
  await visible(a.locator(".wsBrief"));
  assert.deepEqual(
    await a.locator(".wsBrief button span").allInnerTexts(),
    ["Urgent items", "Pending approval steps", "With counterparties", "Open renewals"],
  );
  assert.ok(await a.locator(".wsBrief").evaluate((brief) => {
    const label = brief.querySelector(".wsBriefLabel").getBoundingClientRect();
    const buttons = [...brief.querySelectorAll("button")].map((btn) => btn.getBoundingClientRect());
    return buttons.length === 4 &&
      buttons.every((box) => box.top >= label.bottom - 1) &&
      Math.round(buttons[0].top) === Math.round(buttons[1].top) &&
      Math.round(buttons[2].top) === Math.round(buttons[3].top) &&
      buttons[0].left < buttons[1].left &&
      buttons[2].left < buttons[3].left;
  }), "Daily brief must keep Urgent, Pending, Counterparties, Renewals in order beside Ask Quill");
  assert.equal(a.url(), homeUrl);
  assert.equal(await button(a, "Ask Quill panel").getAttribute("aria-expanded"), "true");
  assert.equal(await a.locator("#ask-quill-panel").count(), 1);
  await a.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Question for Quill");
  assert.ok(await a.evaluate(() => {
    const panel = document.querySelector(".aqPanel").getBoundingClientRect();
    return ["Ask Quill panel", "Search contracts"].every((name) => {
      const box = document.querySelector(`[aria-label="${name}"]`).getBoundingClientRect();
      return box.bottom <= panel.top + 1 || box.right <= panel.left + 1;
    });
  }), "Home Ask Quill must leave the launcher and search usable");
  assert.equal(await a.locator(".aqScopes").getByRole("button", { name: "Portfolio", exact: true }).getAttribute("aria-pressed"), "true");
  await visible(a.locator(".aqContext").getByText("Workspace portfolio"));
  assert.equal(await a.locator(".aqPanel").getByText("Master Services Agreement").count(), 0);
  await click(a.locator(".aqScopes"), "Document");
  await visible(a.getByLabel("Contract", { exact: true }));
  assert.match(await a.locator(".aqContext").innerText(), /Choose a contract/);
  await click(a.locator(".aqScopes"), "Portfolio");
  await a.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Question for Quill");
  const draft = "Which contracts limit liability?";
  await a.keyboard.type(draft);
  assert.equal(await a.getByLabel("Question for Quill").inputValue(), draft);
  await click(a, "Expand Ask Quill");
  await heading(a, "Ask Quill");
  assert.equal(new URL(a.url()).searchParams.get("view"), "assistant");
  assert.equal(new URL(a.url()).searchParams.get("id"), null);
  assert.equal(await a.getByLabel("Question for Quill").inputValue(), draft);
  await a.waitForFunction(() => document.activeElement?.getAttribute("aria-label") === "Question for Quill");
  const question = "Which contracts limit liability?";
  await a.getByLabel("Question for Quill").fill(question);
  await click(a, "Send question");
  const citation = a.getByTitle("Show exact quote in Review Desk").first();
  await visible(citation);
  assert.equal(await a.locator(".aqPanel").count(), 0);
  await visible(a.locator(".aqPage").getByRole("log").getByText(question, { exact: true }));
  await a.getByLabel("Question for Quill").fill("Any exceptions?");
  await click(a, "Send question");
  await visible(a.locator(".aqTurn").nth(1));
  await a.reload();
  await click(a, "Chat history");
  await a.locator(".aqThread").filter({ hasText: question }).first().click();
  await visible(a.locator(".aqTurn").nth(1));
  const quote = await citation.locator(".aqQuote").innerText();
  await citation.click();
  await visible(a.locator(".paper mark"));
  assert.equal(await a.locator(".paper mark").innerText(), quote);
  await visible(a.locator(".desk .reviewWrap .aqTurn").nth(1));
  const draftButton = button(a, "Draft internal comment");
  if (await draftButton.count()) {
    const review = new URL(a.url()).searchParams.get("id");
    const rev = async () => (await (await fetch(`${origin}/api/doc?id=${review}`)).json()).revision;
    const before = await rev();
    await draftButton.click();
    await visible(button(dialog(a), "Post internal comment"));
    assert.equal(await dialog(a).getByLabel("Audience").count(), 0);
    await dialog(a).locator("textarea").fill("Check the cap and exceptions with counsel.");
    await click(dialog(a), "Close");
    assert.equal(await rev(), before, "A draft without confirmation cannot post a comment");
  }
  for (const action of ["Share", "Compare", "Export"]) await button(a, action).click({ trial: true });
  await click(a, "Close Ask Quill");
  await visible(a.locator(".desk .reviewWrap .review"));
  const opened = new URL(a.url()).searchParams.get("id");
  await nav("Home");
  await deskLink.click();
  await a.waitForURL((url) => url.searchParams.get("id") === opened);
  await visible(a.locator(".desk .stage"));
  assert.notEqual(opened, "sample");
  await a.setViewportSize({ width: 390, height: 844 });
  assert.ok(await a.evaluate(() =>
    [...document.querySelectorAll(".desk header button")].filter((btn) => btn.offsetParent).every((btn) => {
      const box = btn.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44;
    })), "Review Desk header controls must be at least 44px on a phone");
  assert.ok(await a.evaluate(() =>
    [...document.querySelectorAll(".tools button")].filter((btn) => btn.offsetParent).every((btn) => {
      const box = btn.getBoundingClientRect();
      return box.width >= 44 && box.height >= 44;
    })), "Review Desk toolbar controls must be at least 44px on a phone");
  assert.ok(await a.locator(".desk header .menu:first-child strong").evaluate((el) =>
    el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1),
  "Phone Review Desk title must show in full");
  for (const action of ["Share", "Compare", "Export"]) {
    const control = a.locator(".desk header").getByRole("button", { name: action, exact: true });
    await visible(control);
    assert.match(await control.innerText(), new RegExp(action), `${action} must show its label on a phone`);
    assert.ok(await control.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), `${action} label must stay unclipped on a phone`);
  }
  await a.getByTitle("Switch document").click();
  await visible(a.locator(".desk header .dropdown").getByRole("button", { name: "Share review" }));
  await visible(a.locator(".desk header .dropdown").getByRole("button", { name: "Compare versions" }));
  await a.keyboard.press("Escape");
  await a.setViewportSize({ width: 1440, height: 900 });
  await click(a, "Workspace navigation");
  await nav("Dashboard");
  await a.locator(".insMetric").filter({ hasText: "High risk" }).click();
  await heading(a, "Contracts");
  assert.equal(new URL(a.url()).searchParams.get("risk"), "high");
  await a.reload();
  await heading(a, "Contracts");
  assert.equal(new URL(a.url()).searchParams.get("risk"), "high");
  console.log("Assistant panel, expanded follow-up, saved history and exact quote; Dashboard drill-down ✓");
  await nav("Home");
  await a.setViewportSize({ width: 390, height: 844 });
  await visible(a.locator(".wsBrief"));
  await noOverflow(a);
  await click(a, "Workspace navigation");
  await nav("Dashboard");
  await heading(a, "Dashboard");
  await noOverflow(a);
  const unit = a.locator(".insHeading .insSelect span");
  assert.ok(await unit.evaluate((el) => el.scrollWidth <= el.clientWidth), "Business unit label clipped");
  if (riskMap.points.some((pt) => pt.docId === "demo-insights")) {
    const phone = await open(portfolioUrl, 390, 844);
    const tableFits = () =>
      phone
        .locator(".pfTable")
        .evaluate((el) => el.scrollWidth <= el.clientWidth && el.scrollHeight <= el.clientHeight);
    const marker = phone.locator('circle[role="button"][aria-label*="demo-insights"]');
    await visible(marker);
    assert.ok(await tableFits(), "Nested mobile risk table overflow");
    await noOverflow(phone);
    await marker.tap();
    await visible(phone.getByLabel(/Selected /));
    await phone.getByRole("button", { name: /Open matter/ }).tap();
    await phone.waitForURL((url) => url.searchParams.get("id") === "demo-insights");
    await button(phone, "Ask Quill panel").tap();
    await phone.getByLabel("Question for Quill").fill(question);
    await button(phone, "Send question").tap();
    const source = phone.locator(".aqSource").first();
    await visible(source);
    assert.match(await source.innerText(), /three \(3\) months/);
    assert.doesNotMatch(await source.innerText(), /twelve \(12\) months/);
    await visible(phone.locator(".aqPending").filter({ hasText: /Not accepted.*twelve \(12\)/ }));
    await source.tap();
    await visible(phone.locator("#clause-liability mark"));
    assert.equal(await phone.locator(".aqPanel").count(), 0);
    await noOverflow(phone);
    await phone.goto(portfolioUrl);
    await phone.getByRole("tab", { name: /Tabular Matrix/ }).tap();
    const cell = phone.locator(".pfTable td[data-label]").first();
    await visible(cell.or(phone.getByText(/No matrix yet/)));
    if (!(await cell.count())) await click(phone, "Build Matrix Across Workspace");
    await visible(cell);
    assert.ok(await tableFits(), "Nested mobile matrix overflow");
    await noOverflow(phone);
    await phone.close();
    console.log("Mobile risk map tap, accepted text versus pending redline, source and matrix fit ✓");
  }
  await a.setViewportSize({ width: 1440, height: 900 });
  await nav("Contracts");
  await click(a, "Fresh sample");
  await a.waitForURL((url) => url.searchParams.get("id") && url.searchParams.get("id") !== "sample");
  await visible(a.getByText("Saved", { exact: true }));
  console.log("Home, routed workspaces, portfolio brief and risk map, browser history, mobile navigation ✓");
  const docId = new URL(a.url()).searchParams.get("id");
  const read = async () => (await fetch(`${origin}/api/doc?id=${docId}`)).json();
  assert.equal((await read()).revision, 1);
  await checkIssues(a, 5);
  await checkProvenance(a);
  await checkReviewMatrix(a, docId);
  if (process.env.QUILL_SCREENSHOT) await a.screenshot({ path: process.env.QUILL_SCREENSHOT });

  let pane;
  if (process.env.WORD_CHECK) {
    const port = process.env.QUILL_HTTPS_PORT || 3000;
    pane = await open(`https://localhost:${port}/word.html?id=${docId}`, 300, 720);
    await visible(pane.getByText("Word is not connected."));
    assert.ok(await pane.evaluate(() => !!window.Office?.onReady), "Office.js did not load");
    await checkIssues(pane, 4);
    await pane.setViewportSize({ width: 340, height: 800 });
    await visible(pane.getByText("Word is not connected."));
    await checkIssues(pane, 5);
  }

  await click(a, "Share");
  const other = await dialog(a).getByRole("link", { name: "Open as Maya Chen" }).getAttribute("href");
  assert.equal(new URL(other).searchParams.get("id"), docId);
  const b = await open(other, 1270, 850);
  await visible(dialog(a).getByTitle("Maya Chen"));
  await click(dialog(a), "Close");

  await button(a, payment).focus();
  await a.keyboard.press("Alt+ArrowDown");
  await heading(a, renewal);
  await a.keyboard.press("Alt+h");
  await heading(a, "Clarify deliverable ownership");
  await a.keyboard.press("Alt+ArrowUp");
  await heading(a, renewal);
  await a.keyboard.press("Alt+e");
  await visible(a.getByLabel("Document paragraph"));
  await a.keyboard.press("Escape");
  await button(a, "Dismiss").press("Enter");
  await visible(button(b, "Suggestions 5"));
  await button(a, "Undo").press("Enter");
  await visible(button(b, "Suggestions 6"));
  await click(a, /§ 2 Extend payment terms/);
  await heading(a, payment);
  console.log("Alt+Down/Up/H/E, keyboard dismissal and synced undo ✓");

  await click(a, "Track edit");
  await click(b, "Changes 2");
  await heading(b, payment);
  await click(b, "Accept");
  await visible(a.locator("#clause-p2:not(.tracked)").filter({ hasText: "thirty (30)" }));
  await heading(a, renewal);
  await click(a, "Track edit");
  await click(b, /§ 3 Adjust renewal notice/);
  await heading(b, renewal);
  await click(b, "Reject");
  await visible(a.locator("#clause-p3:not(.tracked)").filter({ hasText: "ninety (90)" }));
  const decisions = (await read()).changes;
  for (const [clauseId, status] of [
    ["p2", "accepted"],
    ["p3", "rejected"],
  ]) {
    const change = decisions.find((c) => c.clauseId === clauseId && c.status === status);
    assert.ok(change, `${clauseId} ${status}`);
    assert.equal(change.status, status);
    assert.equal(change.appliedBy, "Alex Morgan");
    assert.equal(change.reviewedBy, "Maya Chen");
  }

  const internal = "Keep the negotiating limit private.";
  const external = "Can we approve this?";
  const reply = "Yes, confirmed.";
  const commentBox = (page) => dialog(page).getByRole("textbox", { name: "Comment", exact: true });
  await click(a, "Add comment");
  await commentBox(a).fill(internal);
  await click(dialog(a), "Post comment");
  await visible(thread(a, internal).getByText("Internal only"));
  await click(a, "Add comment");
  const draftReady = a.waitForResponse((res) => res.url().includes("/api/comment-draft") && res.ok());
  await dialog(a)
    .getByLabel(/Audience/)
    .selectOption("external");
  await draftReady;
  await commentBox(a).fill(external);
  assert.equal(await commentBox(a).inputValue(), external);
  await click(dialog(a), "Post comment");
  await visible(thread(a, external));
  await click(b, "Comments 4");
  const response = thread(b, external).getByLabel("Reply", { exact: true });
  await response.fill(reply);
  await response.press("Enter");
  await visible(thread(a, external).getByText(reply));
  await click(thread(a, external), "Resolve");
  await thread(b, external).waitFor({ state: "hidden" });
  await click(b, "Resolved threads");
  await click(thread(b, external), "Reopen");
  await visible(thread(a, external).getByText(reply));
  console.log("Two reviewers: track, accept, reject, comment audiences, reply, resolve, reopen ✓");

  await click(a, "Compare");
  await a.locator(".comparison ins").first().waitFor();
  await click(dialog(a), "Close");
  await click(a, "Review settings");
  const settings = dialog(a);
  assert.ok(await button(settings, "Run review").isDisabled());
  await click(settings, "Aggressive");
  await settings.getByLabel(/^Instructions/).fill("Net 60");
  await visible(settings.getByText("Recognized · 1"));
  await settings.getByText("Playbooks, rules & approvals").waitFor();
  await settings.getByLabel("Rules to run").selectOption("payment");
  await settings
    .getByRole("checkbox", {
      name: /I confirm I represent Northstar Labs, Inc\. \(Client\)/,
    })
    .check();
  await visible(settings.getByText("Payment terms · 1 flagged"));
  await click(settings, "Run review");
  await finishReview(a);
  await visible(button(b, "Client Aggressive Full document"));
  await visible(a.locator("#clause-p2 ins").filter({ hasText: "sixty (60)" }));
  const reviewed = await read();
  assert.deepEqual(
    reviewed.rules.filter((r) => r.revision === reviewed.revision).map((r) => r.ruleId),
    ["payment"],
  );

  await click(a, "Brief");
  await dialog(a).getByLabel("Ask about this contract").fill("When are invoices due?");
  await click(dialog(a), "Ask");
  const answer = dialog(a).locator('[aria-live="polite"]');
  await visible(answer.locator("blockquote").filter({ hasText: "thirty (30)" }));
  await click(answer, /Fees and Payment/);
  await visible(a.locator("#clause-p2 mark").filter({ hasText: "thirty (30)" }));
  console.log("Compare, party confirmation, one-rule review, brief Q&A with accepted-text citation ✓");

  const proposed = "The parties will approve each statement of work in writing.";
  await a.locator("#clause-p1").dblclick();
  await a.getByLabel("Document paragraph").fill(proposed);
  await click(a, "Propose edit");
  await visible(a.locator("#clause-p1.proposed"));
  await click(b, /^Suggestions \d+/);
  const reviewer = pane || b;
  await reviewer.locator(".cards").getByRole("button", { name: /Suggested wording/ }).click();
  await heading(reviewer, "Suggested wording");
  await click(reviewer, "Track edit");
  await visible(a.locator("#clause-p1.tracked"));
  await b.locator("#card-p1").waitFor({ state: "hidden" });
  assert.equal(
    (await read()).changes.find((c) => c.clauseId === "p1").appliedBy,
    pane ? "Word Reviewer" : "Maya Chen",
  );
  console.log(
    pane ? "Manual proposal, Office.js, disconnected HTTPS pane → HTTP sync ✓" : "Manual proposal ✓",
  );

  await click(a, "Export");
  const preview = dialog(a).getByRole("region", {
    name: "Inspected document text",
  });
  await visible(dialog(a).getByRole("heading", { name: "Send the redline" }));
  await visible(dialog(a).getByText("Counterparty preview"));
  await visible(dialog(a).getByText("DOCX inspected"));
  await visible(dialog(a).getByText(/tracked change.*internal comments removed.*Word author\/revision metadata cleaned/));
  await visible(dialog(a).getByText(/_Redline_\d{8}\.docx/));
  await visible(dialog(a).getByLabel("Diplomatic cover email").getByText(/Hi /));
  assert.equal(await dialog(a).getByText(/^Cc:/).count(), 0);
  await visible(dialog(a).getByText("No business requester is recorded on this matter, so no Cc is added."));
  assert.doesNotMatch(await dialog(a).getByLabel("Diplomatic cover email").innerText(), /Keep the negotiating limit private|walk-away|market standard/i);
  assert.doesNotMatch(await preview.innerText(), /Keep the negotiating limit private|Can we approve this/);
  await dialog(a)
    .getByRole("checkbox", { name: /Can we approve this/ })
    .check();
  await visible(preview.getByText(external));
  await visible(preview.getByText(reply, { exact: false }));
  await click(dialog(a), "Marked only");
  await visible(preview.locator("ins").first());
  await dialog(a).getByLabel("Save as sent round").check();
  const downloaded = a.waitForEvent("download");
  await click(dialog(a), "Download DOCX");
  const file = await downloaded;
  assert.match(file.suggestedFilename(), /_Redline_\d{8}\.docx$/);
  const bytes = await readFile(await file.path());
  const parsed = await readDocx(bytes, file.suggestedFilename());
  assert.equal(parsed.changes.length, 2);
  assert.ok(parsed.changes.some((c) => c.after === proposed));
  assert.deepEqual(
    parsed.comments.map((c) => c.text),
    [external],
  );
  assert.deepEqual(
    parsed.comments[0].replies.map((r) => r.text),
    [reply],
  );

  await click(a, "Negotiation rounds");
  await click(dialog(a), "Try demo return");
  await visible(dialog(a).getByText(/Simulated return/).first());
  await visible(dialog(a).getByText("Word v2", { exact: true }));
  await visible(dialog(a).getByText(/does not watch an email inbox/));
  await click(dialog(a), /Untracked.*Amount/);
  await visible(dialog(a).locator("ins").filter({ hasText: "USD 5,760" }));
  await click(dialog(a), "Counter");
  await dialog(a).getByLabel("Decision rationale").fill("Decline the added fee.");
  await click(dialog(a), "Track counter");
  await visible(button(dialog(a), /Amount.*Countered/));
  await click(dialog(a), "Current draft");
  await heading(a, "Counter · Amount");
  await visible(b.locator("#clause-p2.tracked del").filter({ hasText: "USD 5,760" }));
  console.log("Sent round, demo return, untracked fee detected and countered in the shared draft ✓");

  const chooser = a.waitForEvent("filechooser");
  await click(a, "Open DOCX");
  await (
    await chooser
  ).setFiles({
    name: file.suggestedFilename(),
    mimeType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    buffer: bytes,
  });
  await heading(dialog(a), "Review document");
  assert.ok(![null, "sample", docId].includes(new URL(a.url()).searchParams.get("id")));
  await click(dialog(a), "Close");
  await heading(a, "Revised wording");
  await click(a, "Comments 1");
  await visible(thread(a, external).getByText(reply));
  assert.equal(await thread(a, internal).count(), 0);
  console.log("Inspected external DOCX, selected thread only, tracked edits and replies reopened ✓");

  await b.setViewportSize({ width: 390, height: 844 });
  await click(b, "Open review");
  await click(b, "Review settings");
  await heading(dialog(b), "Review document");
  await noOverflow(b);
  await click(dialog(b), "Close");
  console.log("Mobile review panel ✓");
  await checkDefinedTermConsistency(a);
  await checkPresignatureHygiene(a);
  await checkIntake(a);
  await checkDataManager(a);
  await checkWorkflowBuilder(a);
  await checkPlaybookLadders(a);
  await checkPlaybookImport(a);
  await checkInspector(a);
  await checkHorizonMorningBrief(a);
  await checkHandbook();
  await checkRepositorySearch(a);
  await checkMemoryPlaybookGaps(a);
  await checkPortfolioRiskMap(a);
  await checkContractLifecycle(a);
  await checkClauseScopedApprovals(a);
  await checkNegotiationTimeline(a);
  await checkDraftingCanvas(a);
  await checkApproverBottleneckBoard(a);
  await checkContractHierarchy(a);
  await checkProvenance(a);
  await checkNegotiationPosture(a);
  await checkDealRiskScoring(a);
  await checkReviewScope(a);
  await checkWordAddinUpgrade(a);
  const mixedId = await checkMixedReturn(a);
  await checkReviewExceptions(a, mixedId);
  assert.deepEqual(errors, []);
  await protectedWorkflow(browser);
} finally {
  await browser.close();
}
