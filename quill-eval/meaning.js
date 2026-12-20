// These cases check the legal direction of the answer and the population
// being counted. A matching source offset alone cannot pass them.
import { citedAnswer, localAnswer } from "../src/domain/assistant.js";
import { fakeProvider } from "../src/domain/model.js";

function contract(id, ...paragraphs) {
  return { id, title: `Synthetic ${id}`, revision: 1,
    clauses: paragraphs.map((text, i) => ({ id: `p${i}`, kind: "p", text })) };
}

const no = "This Agreement shall not renew automatically. Either party may propose a new written agreement.";
const yes = "This Agreement automatically renews for successive terms unless either party gives ninety (90) days’ written notice.";
const option = "The services may renew automatically with mutual written consent.";
const limit = "Client's liability shall not exceed $75,000. This cap does not apply to fraud.";
const invoice = "Supplier must pay the subcontractor within fifteen (15) days of invoice receipt.";

export async function meaningChecks() {
  const cases = [];
  const record = (id, held) => cases.push({ id, held: Boolean(held) });
  const docs = new Map([
    contract("no", no), contract("disputed", no, yes), contract("optional", option),
    contract("silent", invoice), ...Array.from({ length: 8 }, (_, i) => contract(`yes-${i}`, yes)),
  ].map((doc) => [doc.id, doc]));
  for (const [question, expected] of [
    ["Which contracts auto-renew?", 8],
    ["Which contracts renew?", 8],
    ["Which contracts do not renew automatically?", 1],
    ["Which contracts do not renew?", 1],
  ]) {
    const result = localAnswer({ doc: docs.get("no"), docs, question });
    record(question, result.coverage?.matchedDocs === expected && result.evidence.length === expected &&
      result.coverage.unresolvedDocs === 3 && result.coverage.conflictingDocs === 1 &&
      result.evidence.every(({ docId }) => expected === 1 ? docId === "no" : docId.startsWith("yes-")) &&
      result.coverage.oppositeCitations?.length === 9 - expected &&
      result.coverage.oppositeCitations.every(({ docId, quote }) => expected === 1
        ? docId.startsWith("yes-") && quote.includes("automatically renews")
        : docId === "no" && quote.includes("not renew automatically")));
  }
  const conflict = localAnswer({ doc: docs.get("disputed"), question: "Does this contract renew automatically?" });
  const nearbyConflict = localAnswer({ doc: docs.get("disputed"), question: "Is renewal automatic?" });
  record("nearby renewal question keeps both conflicting terms", /conflict/i.test(nearbyConflict.message) && nearbyConflict.evidence.length === 2);
  record("retain both contradictory terms", /conflict/i.test(conflict.message) && conflict.evidence.length === 2);
  const price = localAnswer({
    doc: contract("price", "Supplier must maintain insurance of $5,000,000.", "Fees for the initial term total $50,000."),
    question: "What is the contract value?",
  });
  record("price is not insurance", price.evidence[0]?.clauseId === "p1" && price.message.includes("$50,000"));

  for (const [id, text, question, answer] of [
    ["negation", no, "Describe renewal terms.", "This Agreement shall renew automatically."],
    ["opt-out", yes, "What are the renewal terms?", "This Agreement automatically renews for successive terms."],
    ["party", invoice, "When is payment due?", "The subcontractor must pay Supplier within fifteen (15) days of invoice receipt."],
    ["clock", invoice, "When is payment due?", "Supplier must pay within fifteen (15) days of signature."],
    ["exception", limit, "What is the liability cap?", "Client's liability shall not exceed $75,000 including fraud."],
  ]) {
    const local = localAnswer({ doc: contract(id, text), question });
    const request = { scope: "document", history: [], question };
    const supported = await citedAnswer(local, { ...request, provider: fakeProvider() });
    const rejected = await citedAnswer(local, { ...request, provider: {
      complete({ input }) { return { answer, citations: JSON.parse(input).spans }; },
    } });
    record(id, supported.generated && supported.evidence[0].quote === text && rejected.source === "fallback" &&
      rejected.message.includes(text) && !rejected.message.includes(answer));
  }
  return { checked: cases.length, failed: cases.filter((item) => !item.held).map((item) => item.id) };
}
