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
    /\b(?:renew\w*|initial term|expire[sd]?|continue for|term of (?:this|the) agreement)\b/i,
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
  doc.clauses.forEach(({ kind, id, text }, index) => {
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
  /\b(?:market|benchmark\w*|typical\w*|usual\w*|customary|standard|industry|reasonable|fair|common practice|enforceable|legal advice)\b/i;
const recommendation =
  /\b(?:you should|i recommend|we recommend|i advise|should accept|should reject|ought to accept|do not accept|don't accept)\b/i;

export function adviceQuestion(input) {
  return advice.test(String(input || ""));
}

export function adviceAnswer(input) {
  const text = String(input || "");
  return adviceQuestion(text) || recommendation.test(text);
}

export function introducedAdvice(source, value) {
  return adviceQuestion(value) && !adviceQuestion(source);
}

export function locateCitation(doc, citation) {
  const index = doc.clauses.findIndex((clause) => clause.id === citation?.clauseId);
  const clause = doc.clauses[index];
  if (!clause || clause.kind === "heading" || clause.kind === "title" || !clause.text?.trim()) return null;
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

export function validateCitations(doc, citations = []) {
  const seen = new Set();
  const evidence = [];
  for (const citation of citations) {
    const source = locateCitation(doc, citation);
    if (!source || seen.has(source.clauseId)) continue;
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
  const evidence = ranked.slice(0, 5).map(({ source }) => source);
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
  if (adviceQuestion(input) || !enabled || !complete || !local.evidence.length) return localResult(local);
  try {
    const output = await complete({
      question: input.trim(),
      party: doc.settings?.party || "Client",
      spans: local.evidence.map(({ clauseId, heading, paragraph, quote, start, end }) => ({
        clauseId,
        heading,
        paragraph,
        quote,
        start,
        end,
      })),
    });
    const evidence = validateCitations(doc, output?.citations);
    if (!evidence.length || !output?.answer?.trim() || adviceAnswer(output.answer))
      return localResult(local, "fallback");
    return {
      message: output.answer.trim(),
      evidence,
      source: "ai",
      generated: true,
    };
  } catch {
    return localResult(local, "fallback");
  }
}
