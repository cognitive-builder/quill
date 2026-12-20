// Frozen fixture runner. Offline only; never invokes the configured provider.
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { answerQuestion, assistBrief } from "../src/domain/brief.js";
import { readDocx } from "../src/domain/docx.js";
import { collectFirstPass } from "../src/domain/firstpass.js";
import { briefSchema, complete, fakeProvider } from "../src/domain/model.js";
import { lookupPrecedent } from "../src/domain/precedent.js";
import { locateAttachmentCitation } from "../src/domain/projects.js";
import { briefSystem } from "../src/domain/prompts.js";
import { summarizeRedlines } from "../src/domain/redlines.js";
import { analyze, defaults, sample } from "../src/domain/review.js";
import { create, update } from "../src/server/state.js";
import { meaningChecks } from "./meaning.js";
import {
  combineScores,
  formatReport,
  scoreAbstention,
  scoreCitations,
  scoreHeld,
  scoreOccupancy,
} from "./score.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const act = (doc, action) => update(doc, { expectedRevision: doc.revision, ...action }, "Eval reviewer");
const fakeComplete = (payload) =>
  complete(fakeProvider(), {
    system: briefSystem,
    input: JSON.stringify(payload),
    schema: briefSchema,
  });

export async function loadFixtures() {
  return JSON.parse(await readFile(new URL("./fixtures.json", import.meta.url), "utf8"));
}

function asDoc(fixture, revision = 1) {
  return {
    title: fixture.title,
    clauses: fixture.clauses.map((clause) => ({ ...clause })),
    revision,
    settings: { ...defaults },
    changes: [],
    comments: [],
  };
}

function clauseText(doc, clauseId) {
  return doc.clauses.find((clause) => clause.id === clauseId)?.text;
}

function citationRows(doc, evidence, prefix) {
  return (evidence || []).map((item, index) => ({
    id: `${prefix}:${item.clauseId || index}`,
    text: clauseText(doc, item.clauseId) || "",
    citation: item,
  }));
}

async function verifyFrozen(fixtures) {
  const live = sample();
  const frozen = fixtures.documents["sample-msa"];
  if (JSON.stringify(live.clauses.map(({ id, kind, text }) => ({ id, kind, text }))) !== JSON.stringify(frozen.clauses))
    throw new Error("Frozen sample MSA no longer matches sample().");
  for (const fixture of Object.values(fixtures.documents)) {
    if (!String(fixture.source || "").startsWith("quill-proof/")) continue;
    const bytes = await readFile(join(root, fixture.source));
    const digest = createHash("sha256").update(bytes).digest("hex");
    if (digest !== fixture.sha256) throw new Error(`Frozen digest mismatch for ${fixture.source}.`);
    const parsed = await readDocx(bytes, fixture.source);
    const clauses = parsed.clauses.map(({ id, kind, text, nativeOnly }) => ({
      id,
      kind,
      text,
      ...(nativeOnly ? { nativeOnly: true } : {}),
    }));
    if (JSON.stringify(clauses) !== JSON.stringify(fixture.clauses))
      throw new Error(`Frozen clauses no longer match ${fixture.source}.`);
  }
  const nda = fixtures.documents["nda-short"];
  const ndaDigest = createHash("sha256").update(JSON.stringify(nda.clauses)).digest("hex");
  if (!nda?.sha256 || ndaDigest !== nda.sha256) throw new Error("Frozen NDA text no longer matches.");
  const attachmentDigest = createHash("sha256").update(String(fixtures.attachment?.text || "")).digest("hex");
  if (!fixtures.attachment?.sha256 || attachmentDigest !== fixtures.attachment.sha256)
    throw new Error("Frozen attachment text no longer matches.");
  for (const key of ["brief", "abstention", "occupancy", "citations"]) {
    const digest = createHash("sha256").update(JSON.stringify(fixtures[key] || [])).digest("hex");
    if (!fixtures.digests?.[key] || digest !== fixtures.digests[key])
      throw new Error(`Frozen ${key} case list no longer matches.`);
  }
}

function finding(clause, extra = {}) {
  return {
    clauseId: clause.id,
    start: 0,
    end: clause.text.length,
    quote: clause.text,
    after: `${clause.text} Any change in scope must be agreed in writing.`,
    reason: "Scope changes should be recorded in a signed writing.",
    priority: "Medium",
    title: "Require written scope changes",
    ...extra,
  };
}

function trackOn(doc, clauseId, after) {
  const live = doc.changes.find(
    (change) => change.clauseId === clauseId && ["tracked", "proposed"].includes(change.status),
  );
  let next = doc;
  if (live?.status === "proposed") next = act(next, { type: "decide", ids: [live.id], status: "dismissed" });
  if (live?.status === "tracked") next = act(next, { type: "decide", ids: [live.id], status: "rejected" });
  next = act(next, { type: "propose", clauseId, after, reason: "Eval redline" });
  const proposal = next.changes.find((change) => change.clauseId === clauseId && change.status === "proposed");
  return act(next, { type: "decide", ids: [proposal.id], status: "tracked" });
}

export async function runEval(fixtures = null) {
  const frozen = fixtures || (await loadFixtures());
  await verifyFrozen(frozen);
  const citations = [];
  const occupancy = [];
  const abstention = [];
  const docs = Object.fromEntries(
    Object.entries(frozen.documents).map(([id, fixture]) => [id, asDoc(fixture)]),
  );

  for (const item of frozen.brief) {
    const doc = docs[item.document];
    const local = answerQuestion(doc, item.question);
    citations.push(...citationRows(doc, local.evidence, `${item.id}:local`));
    const cited = await assistBrief(doc, item.question, { enabled: true, complete: fakeComplete });
    citations.push(...citationRows(doc, cited.evidence, `${item.id}:cited`));
    const hit = cited.evidence.find((row) => row.clauseId === item.clauseId);
    if (!hit || !String(hit.quote).includes(item.quoteIncludes))
      citations.push({
        id: `${item.id}:expected`,
        text: clauseText(doc, item.clauseId) || "",
        citation: { start: 0, end: 1, quote: item.quoteIncludes },
      });
  }

  for (const item of frozen.citations) {
    const doc = docs[item.document];
    if (item.kind === "playbook") {
      const results = analyze(doc, defaults).filter((row) => row.clauseId && row.evidence?.quote);
      citations.push(
        ...results.map((row) => ({
          id: `${item.id}:${row.ruleId}:${row.clauseId}`,
          text: clauseText(doc, row.clauseId) || "",
          citation: row.evidence,
        })),
      );
    }
    if (item.kind === "attachment") {
      const file = frozen.attachment;
      const valid = locateAttachmentCitation([file], {
        id: file.id,
        start: 0,
        end: 18,
        quote: file.text.slice(0, 18),
      });
      citations.push({
        id: `${item.id}:valid`,
        text: file.text,
        citation: valid || { start: 0, end: 1, quote: "missing" },
      });
      const invalid = locateAttachmentCitation([file], {
        id: file.id,
        start: 0,
        end: 4,
        quote: "nope",
      });
      abstention.push({
        id: `${item.id}:invalid`,
        held: invalid == null,
        detail: invalid ? "mismatched attachment quote was kept" : "",
      });
    }
    if (item.kind === "precedent") {
      const source = { id: "other-msa", title: doc.title, matter: doc.title, clauses: doc.clauses };
      const found = lookupPrecedent(item.query, [source], { excludeId: "current" });
      for (const row of found.results) {
        citations.push({
          id: `${item.id}:${row.matterId}:${row.clauseId}`,
          text: clauseText(doc, row.clauseId) || "",
          citation: row,
        });
      }
      abstention.push({
        id: `${item.id}:label`,
        held: found.label === "Workspace precedent" && found.results.every((row) => row.label === "Workspace precedent"),
        detail: found.label,
      });
    }
  }

  for (const item of ["sample-msa", "proof-first-a", "nda-short"]) {
    const opened =
      item === "sample-msa"
        ? create("eval-sample")
        : create(`eval-${item}`, {
            title: frozen.documents[item].title,
            clauses: frozen.documents[item].clauses,
          });
    const findings = await collectFirstPass(
      opened,
      { settings: defaults },
      { enabled: true, complete: (request) => fakeProvider().complete(request) },
    );
    const reviewed = act(opened, { type: "run", settings: defaults, aiFindings: findings });
    for (const change of reviewed.changes.filter((row) => row.source === "ai" && row.evidence)) {
      citations.push({
        id: `${item}:ai:${change.clauseId}`,
        text: clauseText(reviewed, change.clauseId) || "",
        citation: change.evidence,
      });
    }
    occupancy.push(scoreOccupancy(reviewed.changes, `${item}:first-pass`));
  }

  for (const item of frozen.occupancy) {
    if (item.kind === "opened") {
      occupancy.push(scoreOccupancy(create("eval-open").changes, item.id));
    }
    if (item.kind === "duplicate-ai") {
      const opened =
        item.document === "sample-msa"
          ? create("eval-dup")
          : create(`eval-dup-${item.document}`, {
              title: frozen.documents[item.document].title,
              clauses: frozen.documents[item.document].clauses,
            });
      const clause = opened.clauses.find((row) => row.id === item.clauseId);
      const reviewed = act(opened, {
        type: "run",
        settings: defaults,
        aiFindings: [
          finding(clause),
          finding(clause, {
            after: `${clause.text} Scope changes require written approval from both parties.`,
            title: "Require dual approval for scope changes",
          }),
        ],
      });
      occupancy.push(scoreOccupancy(reviewed.changes, item.id));
      const pending = reviewed.rules.filter(
        (row) => row.source === "ai" && row.clauseId === item.clauseId && row.outcome === "Pending",
      );
      abstention.push({
        id: `${item.id}:pending`,
        held: pending.length === 1,
        detail: `pending ${pending.length}`,
      });
    }
    if (item.kind === "passed-clear") {
      const opened = create("eval-passed");
      const clause = opened.clauses.find((row) => row.id === item.clauseId);
      const reviewed = act(opened, {
        type: "run",
        settings: defaults,
        aiFindings: [finding(clause)],
      });
      occupancy.push(scoreOccupancy(reviewed.changes, item.id));
      abstention.push({
        id: `${item.id}:passed`,
        held:
          reviewed.rules.find((row) => row.clauseId === item.clauseId && row.ruleId === item.ruleId)?.outcome ===
            "Passed" && !reviewed.changes.some((row) => row.source === "ai" && row.clauseId === item.clauseId),
        detail: "Passed playbook paragraph stayed clear of an AI proposal",
      });
    }
  }

  for (const item of frozen.abstention) {
    const doc = docs[item.document];
    if (item.kind === "advice") {
      const refused = await assistBrief(doc, item.question, {
        enabled: true,
        complete: async () => {
          throw new Error("model should not run");
        },
      });
      abstention.push({
        id: item.id,
        held: /only quote/.test(refused.message) && refused.evidence.length === 0 && refused.generated === false,
        detail: refused.message,
      });
    }
    if (item.kind === "absent") {
      const cited = await assistBrief(doc, item.question, {
        enabled: true,
        complete: async () => {
          throw new Error("model should not invent unmatched evidence");
        },
      });
      abstention.push({
        id: item.id,
        held: cited.evidence.length === 0 && cited.generated === false,
        detail: cited.message,
      });
    }
    if (item.kind === "invalid-citation") {
      const local = answerQuestion(doc, item.question);
      const fallback = await assistBrief(doc, item.question, {
        enabled: true,
        complete: (payload) =>
          complete(fakeProvider({ mode: "invalid" }), {
            system: briefSystem,
            input: JSON.stringify(payload),
            schema: briefSchema,
          }),
      });
      abstention.push({
        id: item.id,
        held:
          fallback.generated === false &&
          fallback.source === "fallback" &&
          fallback.evidence.map((row) => row.quote).join("\n") === local.evidence.map((row) => row.quote).join("\n"),
        detail: fallback.source,
      });
    }
    if (item.kind === "invalid-span") {
      const opened =
        item.document === "sample-msa"
          ? create("eval-invalid")
          : create(`eval-invalid-${item.document}`, {
              title: frozen.documents[item.document].title,
              clauses: frozen.documents[item.document].clauses,
            });
      const findings = await collectFirstPass(
        opened,
        { settings: defaults },
        { enabled: true, complete: (request) => fakeProvider({ mode: "invalid" }).complete(request) },
      );
      const reviewed = act(opened, { type: "run", settings: defaults, aiFindings: findings });
      occupancy.push(scoreOccupancy(reviewed.changes, `${item.id}:occupancy`));
      abstention.push({
        id: item.id,
        held:
          reviewed.changes.every((row) => row.source !== "ai" || row.status !== "proposed") &&
          reviewed.rules.some((row) => row.source === "ai" && row.outcome === "Needs review"),
        detail: "invalid span",
      });
    }
    if (item.kind === "needs-review") {
      const clause = frozen.documents[item.document].clauses[item.clauseIndex];
      const result = analyze({ clauses: [clause] }, defaults).find((row) => row.ruleId === item.ruleId);
      abstention.push({
        id: item.id,
        held: result?.outcome === "Needs review" && result.after === clause.text,
        detail: result?.outcome || "missing",
      });
    }
    if (item.kind === "uncovered-redline") {
      let opened = create(`eval-redline-${item.clauseId}`);
      const clause = opened.clauses.find((row) => row.id === item.clauseId);
      const after = item.clauseId === "intro" ? `${clause.text} ` : `${clause.text} Written consent is required.`;
      opened = trackOn(opened, item.clauseId, after);
      const before = opened.changes.map((change) => [change.id, change.status]);
      const reviewed = act(opened, { type: "redlines", source: "tracked" });
      const row = reviewed.redlineReview.items.find((entry) => entry.clauseId === item.clauseId);
      occupancy.push(scoreOccupancy(reviewed.changes, `${item.id}:occupancy`));
      abstention.push({
        id: item.id,
        held:
          row?.recommendation == null &&
          row?.covered === false &&
          JSON.stringify(reviewed.changes.map((change) => [change.id, change.status])) === JSON.stringify(before),
        detail: row?.reason || "missing redline",
      });
    }
    if (item.kind === "return-no-decide") {
      const sentId = item.document;
      const returnedId = item.returned || sentId.replace("sent", "returned");
      const sent = await readDocx(await readFile(join(root, frozen.documents[sentId].source)), "sent.docx");
      const returned = await readDocx(
        await readFile(join(root, frozen.documents[returnedId].source)),
        "returned.docx",
      );
      let opened = create(`eval-return-${item.id}`, sent);
      opened = act(opened, { type: "round", name: "Proof send", mode: "clean" });
      opened = act(opened, {
        type: "return",
        roundId: opened.rounds.at(-1).id,
        name: "returned.docx",
        doc: returned,
      });
      const summarized = act(opened, { type: "redlines", source: "return" });
      const review = summarizeRedlines(summarized, { source: "return" });
      occupancy.push(scoreOccupancy(summarized.changes, `${item.id}:occupancy`));
      abstention.push({
        id: item.id,
        held:
          summarized.rounds.at(-1).returns.at(-1).issues.every((issue) => !issue.decisions.length) &&
          review.items.every((entry) => entry.covered || entry.recommendation == null) &&
          summarized.clauses.map((clause) => clause.text).join("\n") ===
            opened.clauses.map((clause) => clause.text).join("\n"),
        detail: summarized.redlineReview.summary,
      });
    }
  }

  const score = combineScores({
    citations: scoreCitations(citations),
    occupancy,
    abstention: scoreAbstention(abstention),
  });
  score.meaning = await meaningChecks();
  return { fixtures: frozen, score, report: formatReport(score), held: scoreHeld(score) };
}

const invoked = process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url;
if (invoked) {
  const result = await runEval();
  console.log(result.report);
  if (!result.held) {
    for (const id of result.score.meaning.failed) console.error("meaning", id);
    for (const row of result.score.citations.rows.filter((item) => !item.ok))
      console.error("citation", row.id, row.reason);
    for (const row of result.score.occupancy.rows) console.error("occupancy", row.run, row.clauseId, row.count);
    for (const row of result.score.abstention.rows.filter((item) => !item.held))
      console.error("abstention", row.id, row.detail);
    process.exitCode = 1;
  }
}
