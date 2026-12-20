import { extractDealMetrics } from "./risk.js";
import { automaticRenewalQuery, renewalTerms, termStatements } from "./terms.js";

// Only use the underlying paragraph text. A proposal or tracked edit is not
// part of that text until accepted, even when it is visible in the editor.
export function detectParties(doc) {
  const names = { clientName: "", providerName: "" };
  const roles =
    /(?:\(\s*(?:the\s+)?["'“‘]?(client|customer|buyer|provider|service provider|supplier|vendor|contractor)["'”’]?\s*\)|\b(client|customer|buyer|provider|service provider|supplier|vendor|contractor)\s*:)/gi;
  for (const { text } of doc.clauses.slice(0, 30)) {
    let previous = 0;
    for (const match of text.matchAll(roles)) {
      const key = /^(client|customer|buyer)$/i.test(match[1] || match[2]) ? "clientName" : "providerName";
      const end = match.index + match[0].length;
      const value = match[1]
        ? text
            .slice(previous, match.index)
            .split(/\bbetween\s+|[:;\n]/i)
            .at(-1)
            .replace(/^[,\s]*and\s+/i, "")
        : text.slice(end).split(/[\n;|]|\s{3,}/)[0];
      const name = value
        .split(/,\s+(?:an?|with|having|organized|incorporated)\s+/i)[0]
        .replace(/^[,\s"'“‘]+|[,\s"'”’]+$/g, "");
      if (name && name.length <= 120 && !names[key]) names[key] = name;
      previous = end;
    }
  }
  return names;
}

// Match actual provisions, not just headings. A match is a lead, not a
// conclusion about the adequacy of a term. Keep the entire paragraph so
// qualifiers, exceptions and conflicting statements remain visible.
const topics = [
  [
    "Parties & effective date",
    /\b(?:effective date|parties|starts?|commence|signed|signatories)\b/i,
    /\b(?:entered into|made (?:as of|between)|effective (?:as of|on|date.{0,8}\d))\b/i,
    "Confirm the parties’ legal names and when duties begin.",
  ],
  [
    "Services",
    /\b(?:scope|services?|statements? of work|sow)\b/i,
    /\b(?:scope of work|statements? of work|perform.{0,40}services|provide.{0,40}services)\b/i,
    "Check deliverables, timing and acceptance criteria.",
  ],
  [
    "Payment",
    /\b(?:pay\w*|invoic\w*|fees?|costs?|billing|net\s*\d+)\b/i,
    /\b(?:invoices?|invoicing|payment (?:is|terms|shall|due)|net[ -]?\d+|pay.{0,30}within)\b/i,
    "Check when invoices are due and how to dispute them.",
  ],
  [
    "Term & renewal",
    /\b(?:renew\w*|term|duration|expires?|expiration|lasts?|extend\w*)\b/i,
    /\b(?:renew\w*|expire[sd]?|continue for|term of (?:this|the) agreement|(?:initial|current) term (?:is|of|shall|will))\b/i,
    "Check duration, automatic extensions and opt-out dates.",
  ],
  [
    "Notice",
    /\b(?:notice\w*|notif\w*)\b/i,
    /\b(?:notice|notify|notification)\b/i,
    "Check when and how each party must send notice.",
  ],
  [
    "Confidentiality",
    /\b(?:confidential\w*|nda|disclos\w*|non-disclosure|surviv\w*)\b/i,
    /\b(?:confidential\w*|non-disclosure|not disclose)\b/i,
    "Check what is protected and how long duties survive.",
  ],
  [
    "Ownership",
    /\b(?:ownership|owns?|ip|intellectual property|rights|work product|licen[sc]\w*)\b/i,
    /\b(?:intellectual property|ownership|owns?|rights.{0,60}(?:deliverables|work product)|licen[sc]e[sd]?)\b/i,
    "Check ownership, use rights and pre-existing materials.",
  ],
  [
    "Liability cap",
    /\b(?:liabilit\w*|liable|caps?|capped|uncapped|exposure|damages)\b/i,
    /\b(?:liabilit\w*.{0,180}(?:exceed|limit\w*|cap\w*|fees|unlimited)|(?:limit\w*|cap\w*|maximum|unlimited|aggregate|total).{0,50}liabilit\w*|damages.{0,40}(?:exceed|capped))\b/i,
    "Check the cap, measurement period and exclusions.",
  ],
  [
    "Indemnity",
    /\b(?:indemni\w*|defend\w*|hold harmless|third.party claims?)\b/i,
    /\b(?:indemni\w*|hold harmless)\b/i,
    "Check who defends claims and pays related costs.",
  ],
  [
    "Termination",
    /\b(?:terminat\w*|cancel\w*|cure|breach|exit|end|ending)\b/i,
    /\b(?:terminat(?:e|es|ing)|termination (?:for|by|upon)|right to cancel|cure.{0,30}breach)\b/i,
    "Check grounds for termination, notice and cure rights.",
  ],
  [
    "Governing law",
    /\b(?:laws?|govern\w*|jurisdiction)\b/i,
    /\b(?:governed by|laws of|governing law|construed in accordance with)\b/i,
    "Confirm which law applies.",
  ],
  [
    "Amendments",
    /\b(?:amend\w*|modif\w*)\b/i,
    /\b(?:amendments?|amended|modification)\b/i,
    "Check how changes must be documented and approved.",
  ],
  [
    "Disputes",
    /\b(?:disput\w*|arbitrat\w*|courts?|venue|litigat\w*)\b/i,
    /\b(?:arbitrat\w*|mediation|dispute resolution|venue|exclusive jurisdiction)\b/i,
    "Confirm where and how disputes are resolved.",
  ],
  [
    "Privacy & security",
    /\b(?:data|privacy|security|personal information|gdpr)\b/i,
    /\b(?:personal (?:data|information)|data (?:protection|processing|security)|privacy|security incident)\b/i,
    "Check safeguards and breach notification duties if personal data is involved.",
  ],
  [
    "Insurance",
    /\binsur\w*\b/i,
    /\binsurance\b/i,
    "Check any required coverage, limits and evidence of insurance.",
  ],
  [
    "Assignment",
    /\bassign\w*\b/i,
    /\b(?:assignment|assign|assigns)\b/i,
    "Check consent requirements for transfers.",
  ],
  [
    "Force majeure",
    /\b(?:force majeure|unforeseen|acts? of god)\b/i,
    /\b(?:force majeure|acts? of god|beyond.{0,30}control)\b/i,
    "Check what happens when events beyond a party’s control prevent performance.",
  ],
].map(([label, question, provision, check]) => ({ label, question, provision, check }));

function paragraphs(doc) {
  let heading = "";
  const sources = [];
  doc.clauses.forEach(({ kind, id, text, pendingInsert }, index) => {
    if (pendingInsert) return;
    if (kind === "heading") heading = text;
    else if (kind !== "title" && text.trim())
      sources.push({
        clauseId: id,
        heading,
        paragraph: index + 1,
        quote: text,
        revision: doc.revision,
        start: 0,
        end: text.length,
      });
  });
  return sources;
}

const playbookTopics = {
  payment: "Payment",
  renewal: "Term & renewal",
  confidentiality: "Confidentiality",
  ownership: "Ownership",
  liability: "Liability cap",
  indemnity: "Indemnity",
  cure: "Termination",
  law: "Governing law",
};

export function buildBrief(doc, playbookMissing = []) {
  const sources = paragraphs(doc);
  const found = [],
    missing = [];
  for (const { label, provision, check } of topics) {
    const evidence = sources.filter(({ quote }) => provision.test(quote));
    if (evidence.length) found.push({ label, evidence });
    else missing.push({ label, check });
  }
  for (const row of playbookMissing) {
    if (!row?.title) continue;
    const topic = playbookTopics[row.ruleId];
    const existing = missing.find(
      (item) => item.ruleId === row.ruleId || item.label === row.title || (topic && item.label === topic),
    );
    if (existing) {
      existing.ruleId = row.ruleId;
      existing.insertion = row.insertion;
      existing.playbook = true;
      if (row.reason) existing.check = row.reason;
      continue;
    }
    missing.push({
      label: row.title,
      check: row.reason || "No matching playbook language. A miss is a lead, not proof of omission.",
      ruleId: row.ruleId,
      insertion: row.insertion,
      playbook: true,
    });
  }
  return { found, missing };
}

function summary(doc, question, sources) {
  const party = /\b(?:client|customer|buyer)\b/i.test(question)
    ? "Client"
    : /\b(?:provider|supplier|vendor)\b/i.test(question)
      ? "Provider"
      : doc.settings?.party || "Client";
  const client = party === "Client";
  const key = client ? "clientName" : "providerName";
  const name = doc.settings?.[key] || detectParties(doc)[key];
  const role = client ? /\b(?:client|buyer|customer)\b/i : /\b(?:provider|vendor|supplier)\b/i;
  const direct = sources.filter(
    ({ quote }) => role.test(quote) || (name && quote.toLowerCase().includes(name.toLowerCase())),
  );
  const { found } = buildBrief(doc);
  const focus = client
    ? ["Payment", "Ownership", "Indemnity", "Liability cap", "Term & renewal", "Termination"]
    : ["Services", "Payment", "Ownership", "Liability cap", "Indemnity", "Termination"];
  const keyTerms = focus.flatMap(
    (label) => found.find((item) => item.label === label)?.evidence.slice(0, 1) || [],
  );
  const evidence = [...new Map([...keyTerms, ...direct].map((s) => [s.clauseId, s])).values()].slice(0, 6);
  return {
    message: evidence.length
      ? `${party} summary${name ? ` · ${name}` : ""}. Key provisions to verify for this side:`
      : "No matching provisions found for a summary.",
    evidence,
  };
}

const words = (value) => value.toLowerCase().match(/[\p{L}\d]+/gu) || [];
const stop = new Set(
  words(
    "a an about agreement am and any are as at be by can clause clauses contract could do does document draft for from give has have how i in is it me my of on or our please says say shall should show tell terms that the their there this to under we what when where which who why will with would",
  ),
);

const advice =
  /\b(?:market|benchmark\w*|typical\w*|usual\w*|customary|standard|industry|reasonable|fair|common practice|enforceable|enforce|enforcement|legal advice|legally binding|going rate|other companies|lawyer|opinion)\b/i;
const adviceAsk =
  /\b(?:should (?:we|i|you|the client|counsel)|would you recommend|do you recommend|give me (?:a |your )?(?:recommendation|opinion)|what should|counsel should|okay for us|ok for us|live with|acceptable|recommend(?:ed|ation|s)?|sign this|accept this|reject this|compare to other)\b/i;
const recommendation =
  /\b(?:you should|i recommend|we recommend|i advise|i suggest|should accept|should reject|ought to accept|do not accept|don't accept|do not reject|don't reject|accept this|reject this|accept the|reject the|this cap is acceptable|ok to accept|okay to accept|should be accepted|should agree|sign as-is|counsel should|i'd reject|i would reject|we should|yes,? accept|accept it)\b/i;
export function adviceQuestion(input) {
  const text = String(input || "");
  return advice.test(text) || adviceAsk.test(text);
}

export function adviceAnswer(input) {
  const text = String(input || "");
  return adviceQuestion(text) || recommendation.test(text);
}

function adviceTokens(value) {
  return [...String(value || "").toLowerCase().matchAll(new RegExp(advice.source, "gi"))].map((match) => match[0]);
}

export function introducedAdvice(source, value) {
  const src = String(source || "").toLowerCase();
  return adviceTokens(value).some((token) => !src.includes(token));
}

export function claimedAdvice(source, value) {
  const text = String(value || "");
  if (introducedAdvice(source, text)) return true;
  return recommendation.test(text) && !recommendation.test(String(source || ""));
}

// A provider can rank retrieved evidence, not assert a conclusion. Accept a
// citation when the quote is an exact slice of the accepted text supplied for
// that clause, even if the model returns a shorter start/end than the supplied
// span. Prefer the model's offsets when they match the quote. If they do not,
// accept only when that quote occurs once in the supplied span, so the slice
// is unambiguous. Render from the source so qualifiers stay visible. Reject a
// paraphrase, pending or tracked wording, another clause, unmatched offsets
// for a non-unique quote, and a quote that is not found in the supplied span.
function offsetsMatchQuote(span, citation) {
  const { start, end, quote } = citation;
  return Number.isInteger(start) && Number.isInteger(end) && start >= span.start && end <= span.end &&
    start < end && end - start === quote.length &&
    span.quote.slice(start - span.start, end - span.start) === quote;
}

function uniqueQuoteInSpan(span, quote) {
  const first = span.quote.indexOf(quote);
  return first >= 0 && first === span.quote.lastIndexOf(quote);
}

function suppliedSlice(span, citation) {
  if (!citation || span.clauseId !== citation.clauseId) return false;
  const { quote } = citation;
  if (typeof quote !== "string" || !quote || !span.quote.includes(quote)) return false;
  return offsetsMatchQuote(span, citation) || uniqueQuoteInSpan(span, quote);
}

export function selectedSpan(output, spans) {
  const { answer, citations } = output || {};
  if (typeof answer !== "string" || !answer.trim() || !Array.isArray(citations) || citations.length !== 1) return -1;
  const [citation] = citations;
  if (typeof citation?.quote !== "string" || citation.quote.trim() !== answer.trim()) return -1;
  return spans.findIndex((span) => suppliedSlice(span, citation));
}

export function locateCitation(doc, citation) {
  const index = doc.clauses.findIndex((clause) => clause.id === citation?.clauseId);
  const clause = doc.clauses[index];
  if (!clause || clause.pendingInsert || clause.kind === "heading" || clause.kind === "title" || !clause.text?.trim()) return null;
  const start = citation.start;
  const end = citation.end;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > clause.text.length || start >= end)
    return null;
  const quote = clause.text.slice(start, end);
  if (citation.quote !== quote) return null;
  let heading = "";
  for (let i = index; i >= 0; i--)
    if (doc.clauses[i].kind === "heading") {
      heading = doc.clauses[i].text;
      break;
    }
  return {
    clauseId: clause.id,
    heading,
    paragraph: index + 1,
    quote,
    revision: doc.revision,
    start,
    end,
  };
}

export function validateCitations(doc, citations = [], allowed = null) {
  const seen = new Set();
  const evidence = [];
  const allowedIds = allowed ? new Set(allowed) : null;
  for (const citation of citations) {
    const source = locateCitation(doc, citation);
    if (!source || seen.has(source.clauseId)) continue;
    if (allowedIds && !allowedIds.has(source.clauseId)) continue;
    seen.add(source.clauseId);
    evidence.push(source);
  }
  return evidence;
}

export function answerQuestion(doc, input) {
  const question = input.trim();
  if (adviceQuestion(question))
    return {
      message: "I can only quote this contract. I can’t verify market practice or give legal advice.",
      evidence: [],
    };
  const sources = paragraphs(doc);
  if (automaticRenewalQuery(question) != null) {
    const { autoRenew, citations, conflicting } = renewalTerms(termStatements(doc));
    const relevant = new Set(citations.map((c) => c.clauseId));
    const evidence = sources.filter((s) => relevant.has(s.clauseId));
    const message = conflicting
      ? "The accepted provisions conflict about automatic renewal. Review them together before relying on either."
      : autoRenew == null
        ? "I couldn't establish whether renewal is automatic. Check for conditions or missing terms."
        : autoRenew
          ? "The accepted text provides for automatic renewal. Check the cited language for opt-out requirements."
          : "The accepted text rules out automatic renewal.";
    return { message, evidence, structured: true };
  }
  if (/\b(?:(?:contract|deal|agreement|order) (?:value|price|amount)|total (?:contract )?(?:fees?|amount|price|value))\b/i.test(question)) {
    // A metadata override can drive routing but is not evidence of the
    // contract's wording. Never present a standalone fee as a computed total.
    const { contractValueCitation } = extractDealMetrics({ clauses: doc.clauses });
    const evidence = sources.filter((s) => s.clauseId === contractValueCitation?.clauseId);
    return {
      message: evidence.length
        ? `The stated price is ${contractValueCitation.quote}. Check the cited term and billing period; no additional periods or line items are assumed.`
        : "I couldn't verify a single price from the accepted text. Check the fee schedule for separate amounts or missing terms.",
      evidence, structured: true,
    };
  }
  if (/\b(?:summar\w*|overview|brief|key terms|obligations)\b/i.test(question))
    return summary(doc, question, sources);
  const intents = topics.filter(({ question: pattern }) => pattern.test(question));
  const tokens = [...new Set(words(question).filter((w) => !stop.has(w)))];
  const ranked = [];
  for (const source of sources) {
    const { quote, heading } = source;
    const terms = new Set(words(quote + " " + heading));
    const matches = tokens.filter((w) => terms.has(w)).length;
    const direct = intents.filter(({ provision }) => provision.test(quote));
    const score =
      direct.length * 4 + matches + (intents.some((topic) => topic.question.test(heading)) ? 2 : 0);
    if (direct.length || (matches && (matches === tokens.length || matches >= 2)))
      ranked.push({ source, score });
  }
  ranked.sort((a, b) => b.score - a.score);
  let evidence = ranked.slice(0, 5).map(({ source }) => source);
  if (/\b(?:surviv\w*|how long)\b/i.test(question) && /\bconfidential/i.test(question))
    evidence = evidence.filter(({ quote }) => /\b(?:surviv\w*|years?|period)\b/i.test(quote));
  return {
    message: evidence.length
      ? `Closest contract language${ranked.length > 5 ? " · top 5 matches" : ""}. Check the wording for exceptions.`
      : "No matching language found. Try another term or check the draft manually.",
    evidence,
  };
}

function localResult(result, source = "local") {
  return { ...result, source, generated: false };
}

export async function assistBrief(doc, input, { enabled = false, complete } = {}) {
  const local = answerQuestion(doc, input);
  if (local.structured || adviceQuestion(input) || !enabled || !complete || !local.evidence.length) return localResult(local);
  try {
    const spans = local.evidence.slice(0, 5).map(({ clauseId, heading, paragraph, quote, start, end }) => ({
      clauseId, heading, paragraph, quote, start, end,
    }));
    const output = await complete({
      question: input.trim(),
      party: doc.settings?.party || "Client",
      spans,
    });
    const index = selectedSpan(output, spans);
    if (index < 0 || !local.evidence.every((item) => locateCitation(doc, item))) return localResult(local, "fallback");
    const evidence = [local.evidence[index], ...local.evidence.filter((_, i) => i !== index)];
    return {
      message: evidence.length === 1
        ? `The accepted contract language states: “${evidence[0].quote}”`
        : "Several provisions may qualify or conflict with one another. Review the cited wording together.",
      evidence,
      source: "ai",
      generated: true,
    };
  } catch {
    return localResult(local, "fallback");
  }
}
