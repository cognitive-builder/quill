import test from "node:test";
import assert from "node:assert/strict";
import { create, update } from "../src/server/state.js";
import {
  canDecideChange,
  canEditParagraph,
  draftFromEdit,
  replaceSpan,
  selectionAfter,
  workingText,
} from "../src/domain/document-edit.js";

const act = (doc, action) => update(doc, { expectedRevision: doc.revision, ...action }, "Test reviewer");

test("selection edits rewrite only the chosen span", () => {
  const text = "Client shall pay all undisputed invoices within fifteen (15) days of receipt.";
  const start = text.indexOf("fifteen (15)");
  const end = start + "fifteen (15)".length;
  assert.equal(
    replaceSpan(text, start, end, "thirty (30)"),
    "Client shall pay all undisputed invoices within thirty (30) days of receipt.",
  );
  assert.equal(
    selectionAfter({ text, start, end, quote: "fifteen (15)", replacement: "thirty (30)" }),
    "Client shall pay all undisputed invoices within thirty (30) days of receipt.",
  );
  assert.equal(selectionAfter({ text, start, end, quote: "fifteen (15)", replacement: "fifteen (15)" }), null);
  assert.equal(selectionAfter({ text, start, end, quote: "sixty (60)", replacement: "thirty (30)" }), null);
  assert.throws(() => replaceSpan(text, 4, 2, "x"));
});

test("in-document drafts use proposed wording and keep tracked paragraphs locked", () => {
  const clause = { id: "p2", kind: "p", text: "Pay within fifteen (15) days." };
  const proposed = { status: "proposed", after: "Pay within thirty (30) days." };
  assert.equal(workingText(clause, proposed), proposed.after);
  assert.equal(workingText(clause, { status: "tracked", after: proposed.after }), clause.text);
  assert.equal(
    draftFromEdit({
      clause,
      start: 11,
      end: 23,
      quote: "fifteen (15)",
      replacement: "forty-five (45)",
    }),
    "Pay within forty-five (45) days.",
  );
  assert.equal(canEditParagraph({ role: "reviewer", clause, change: proposed }), true);
  assert.equal(canEditParagraph({ role: "viewer", clause }), false);
  assert.equal(canEditParagraph({ role: "owner", clause, change: { status: "tracked" } }), false);
  assert.equal(canDecideChange({ status: "proposed" }), true);
  assert.equal(canDecideChange({ status: "tracked", escalated: true }), false);
});

test("a selection edit can be proposed, tracked, and accepted from the document text", () => {
  const doc = create("sample");
  const clause = doc.clauses.find((item) => item.id === "p1");
  const quote = "statements of work";
  const start = clause.text.indexOf(quote);
  const after = selectionAfter({
    text: clause.text,
    start,
    end: start + quote.length,
    quote,
    replacement: "written statements of work",
  });
  const proposed = act(doc, { type: "propose", clauseId: "p1", after, reason: "Document edit" });
  const suggestion = proposed.changes.find((change) => change.clauseId === "p1" && change.status === "proposed");
  assert.equal(suggestion.after, after);
  assert.match(suggestion.after, /written statements of work/);
  const tracked = act(proposed, { type: "decide", ids: [suggestion.id], status: "tracked" });
  assert.equal(tracked.clauses.find((item) => item.id === "p1").text, clause.text);
  const accepted = act(tracked, { type: "decide", ids: [suggestion.id], status: "accepted" });
  assert.equal(accepted.clauses.find((item) => item.id === "p1").text, after);
});
