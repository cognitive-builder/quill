import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  HANDBOOK_NOT_COVERED,
  answerHandbookQuestion,
  isHandbookQuestion,
  parseHandbook,
} from "../src/domain/handbook.js";

const markdown = readFileSync("docs/quill-platform-handbook.md", "utf8");
const handbook = parseHandbook(markdown);

test("handbook parser keeps glossary, procedures and scenarios from the source file", () => {
  assert.equal(handbook.title, "Quill platform handbook");
  assert.ok(handbook.glossary.some((row) => row.term === "Playbook"));
  assert.ok(handbook.glossary.some((row) => row.term === "Ask Quill"));
  assert.ok(handbook.procedures.some((row) => row.heading === "5.8 Send the redline"));
  assert.ok(handbook.scenarios.some((row) => row.heading.startsWith("Scenario F")));
  assert.match(handbook.markdown, /Quill quotes recorded workspace text/);
  assert.match(handbook.markdown, /does not invent market statistics/);
  assert.match(handbook.markdown, /7b5403e145962697f8f46abef069b8e8a3773e02/);
  assert.match(handbook.markdown, /Tuesday, December 29, 2026/);
  assert.match(handbook.markdown, /Sashi Kumar Nagulakonda/);
  assert.match(handbook.markdown, /Gavel/);
  assert.doesNotMatch(handbook.markdown, /npm ci/);
  assert.doesNotMatch(handbook.markdown, /5cef933/);
  const numbered = handbook.sections.map((section) => section.heading).filter((heading) => /^5\.\d+/.test(heading));
  assert.equal(new Set(numbered).size, numbered.length);
  assert.ok(numbered.includes("5.21 Word add-in"));
  assert.ok(numbered.includes("5.22 PDF, scan, and image intake"));
  assert.ok(numbered.includes("5.23 Compare, share, and hygiene"));
  assert.ok(numbered.includes("5.24 Specialist agents and exception briefs"));
  assert.ok(numbered.includes("5.25 Drafting Canvas"));
  assert.ok(numbered.includes("5.26 Embeds"));
});

test("glossary questions quote the matching handbook row", () => {
  const turn = answerHandbookQuestion(handbook, "What is a playbook?");
  assert.equal(turn.source, "local");
  assert.equal(turn.generated, false);
  assert.equal(turn.evidence.length, 1);
  assert.equal(turn.evidence[0].handbook, true);
  assert.equal(turn.evidence[0].heading, "3. Glossary");
  assert.match(turn.evidence[0].quote, /\*\*Playbook\*\*/);
  assert.match(turn.evidence[0].quote, /Saved review rules/);
  assert.match(turn.message, /Playbook/);
  assert.ok(markdown.includes(turn.evidence[0].quote));
});

test("procedure and scenario questions cite the matching handbook section", () => {
  const send = answerHandbookQuestion(handbook, "How do I send the redline?");
  assert.equal(send.evidence[0].heading, "5.8 Send the redline");
  assert.match(send.evidence[0].quote, /Download DOCX/);
  assert.ok(markdown.includes("Download DOCX"));

  const scenario = answerHandbookQuestion(handbook, "Walk me through scenario F Ask Quill citation and abstain");
  assert.ok(scenario.evidence.some((item) => /Scenario F/.test(item.heading)));
  assert.match(scenario.evidence.map((item) => item.quote).join("\n"), /Confirm the abstain sentence/);
});

test("uncovered handbook questions abstain without inventing an answer", () => {
  const turn = answerHandbookQuestion(handbook, "What is the market-standard liability cap for SaaS contracts?");
  assert.equal(turn.message, HANDBOOK_NOT_COVERED);
  assert.deepEqual(turn.evidence, []);
  const invented = answerHandbookQuestion(handbook, "How many customers use Quill in Europe?");
  assert.equal(invented.message, HANDBOOK_NOT_COVERED);
  assert.deepEqual(invented.evidence, []);
});

test("handbook intent stays off ordinary contract questions", () => {
  assert.equal(isHandbookQuestion("What is the liability cap?", handbook), false);
  assert.equal(isHandbookQuestion("Which contracts renew automatically?", handbook), false);
  assert.equal(isHandbookQuestion("What is a playbook?", handbook), true);
  assert.equal(isHandbookQuestion("How do I send the redline?", handbook), true);
});
