import { statements } from "./durations.js";

// Only accepted, substantive text can set a deadline. Keep the whole
// statement as evidence, including conditions and negations.
export function termStatements(doc) {
  return (doc.clauses || []).flatMap((c) =>
    c.text && !c.pendingInsert && (!c.kind || c.kind === "p")
      ? statements(c.text).map((row) => ({ ...row, citation: { clauseId: c.id, ...row.evidence } }))
      : [],
  );
}

const months = "january february march april may june july august september october november december".split(
  " ",
);
const datePattern = `(?:20\\d\\d-\\d\\d-\\d\\d|(?:${months.join("|")})\\s+\\d{1,2},?\\s+20\\d\\d)`;
const effective = new RegExp(
  `\\b(?:effective(?:\\s+date)?|entered into|commences?)\\s*[:“”"]?\\s*(?:(?:as of|is|on|from)\\s+)?(${datePattern})\\b`,
  "gi",
);

export function calendarDate(raw) {
  if (typeof raw !== "string" || !new RegExp(`^${datePattern}$`, "i").test(raw)) return null;
  const [month, day, year] = raw.toLowerCase().replace(",", "").split(/\s+/);
  const iso = year
    ? `${year}-${String(months.indexOf(month) + 1).padStart(2, "0")}-${day.padStart(2, "0")}`
    : raw;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? date : null;
}

function unique(values) {
  return new Set(values).size === 1 ? values[0] : null;
}

export function contractDates(rows, variables = {}) {
  const dates = [];
  const terms = [];
  let effectiveCitation = null;
  if (variables.effectiveDate) dates.push(calendarDate(variables.effectiveDate)?.getTime());
  if (variables.termMonths != null) terms.push(variables.termMonths);
  for (const { body, amounts, citation } of rows) {
    for (const [, value] of body.matchAll(effective)) {
      dates.push(calendarDate(value)?.getTime());
      effectiveCitation ??= citation;
    }
    for (const q of amounts) {
      if (
        !/\b(?:initial term|term of (?:this|the) agreement|commence on (?:the )?effective date and continue)(?: (?:is|of|for|shall be|will be|lasts)|:)?$/i.test(
          q.left,
        )
      )
        continue;
      terms.push(q.valid && q.unit !== "day" ? q.value * (q.unit === "year" ? 12 : 1) : null);
    }
  }
  const start = unique(dates);
  const length = unique(terms);
  return {
    effectiveDate: start ? new Date(start) : null,
    effectiveCitation,
    termMonths: Number.isInteger(length) && length > 0 && length <= 1200 ? length : null,
  };
}

const automatic =
  /\b(?:automatically (?:be )?renew(?:s|ed)?|renew(?:s|ed)? automatically|auto[- ‐‑–]?renew(?:s|ed|al)?|automatic renewal|renewal is automatic|renew(?:s)? for successive)\b/i;
const negative =
  /\b(?:not|never|no|without|cannot|doesn['’]t|won['’]t|isn['’]t)\s+(?:be )?(?:automatically (?:be )?renew(?:ed)?|renew automatically|auto[- ‐‑–]?renew(?:al)?|automatic renewal|renew for successive)\b|\b(?:automatic renewal|auto[- ‐‑–]?renewal) (?:is |shall be )?(?:not (?:permitted|allowed|enabled)|prohibited|disabled|excluded|does not apply)\b/i;
const positive =
  /\b(?:automatically (?:be )?renew(?:s|ed)?|renew(?:s|ed)? automatically|auto[- ‐‑–]?renew(?:s|ed)?|renewal is automatic|renew(?:s)? for successive|(?:automatic renewal|auto[- ‐‑–]?renewal) (?:applies|is required|is enabled))\b/i;
const contingent =
  /\b(?:may|might|could|option(?:al)?|if|subject to|provided (?:that|both)|on condition|consent|mutual agreement|approval|only (?:on|with|upon)|example)\b/i;

// Only answer a single, unqualified yes/no or enumeration question. A
// question about dates, a named party or "X or Y" needs separate retrieval.
export function automaticRenewalQuery(question) {
  const query = question.toLowerCase().replace(/['’]t\b/g, "t").replace(/[-‐‑–]/g, " ");
  const automatic = /\b(?:automatic(?:ally)? +renew\w*|renew\w* +automatically|auto *renew\w*|automatic +renewal|renewal +(?:is|be) +automatic)\b/.test(query);
  const renewal = automatic || /\b(?:renew|renews|renewed|renewing|renewal)\b/.test(query);
  if (!renewal) return null;
  // Clause, notice and "mention" questions ask for wording, not a yes/no renewal population.
  if (!automatic && /\b(?:terms?|clauses?|provisions?|notice|notices|deadline|deadlines|days?|mention\w*|search|wording)\b/.test(query))
    return null;
  const rest = query.replace(
    /\b(?:please|list|show|me|find|which|what|are|the|all|of|our|my|this|these|ones?|do|does|will|would|that|is|have|has|with|contain|include|there|any|how|many|in|portfolio|workspace|contracts?|agreements?|documents?|deals?|provisions?|clauses?|terms?|auto|automatic|automatically|(?:auto)?renew(?:al|als|ed|ing|s)?|not|no|never|without|dont|doesnt|wont)\b/g,
    "",
  );
  if (/[^\s?.!]/.test(rest)) return null;
  const negatives = query.match(/\b(?:not|no|without|never|dont|doesnt|wont)\b/g) || [];
  return negatives.length > 1 ? null : negatives.length === 0;
}

function polarity(row) {
  const text = row.body.replace(/\s+/g, " ");
  if (!automatic.test(text)) {
    if (automatic.test(row.previous) && /\b(?:this|the (?:above|preceding)) (?:clause|provision|section|paragraph) (?:is|shall be) (?:hereby )?(?:deleted|superseded|removed|void)\b/i.test(text))
      return null;
    if (/\brenewal (?:is subject to|requires|depends on|is conditional on)\b/i.test(text) &&
        /\b(?:consent|approval|agreement|amendment)\b/i.test(text)) return null;
    if (!row.question && !row.qualified && !contingent.test(text) &&
        /\b(?:agreement|contract|term) (?:will|shall|does) not renew(?:\s*$| (?:at|after|upon) )/i.test(text)) return false;
    return;
  }
  // Opt-out exceptions don't negate automatic renewal. A consent condition
  // or conflicting statement, on the other hand, needs a human reading.
  if (row.question || row.qualified || contingent.test(text)) return null;
  if (negative.test(text)) return automatic.test(text.replace(negative, "")) || /\b(?:unless|except)\b/i.test(text) ? null : false;
  if (/\b(?:not|without|never|no|cannot|would|whether|prohibit\w*)\b/i.test(text.split(/\bunless\b/i)[0]))
    return null;
  return positive.test(text) ? true : null;
}

function calendarDays(row, q) {
  // A contractual business-day calendar may have its own holidays. Never
  // silently substitute calendar days, or take the last number of a range.
  if (
    !q?.valid ||
    q.unit !== "day" ||
    /business|working/i.test(q.qualifier) ||
    row.question ||
    row.qualified ||
    row.amounts.filter((x) => x.unit === "day").length > 1 ||
    /(?:\d+\s*[-–—/]|(?:\d+|[a-z]+)\s+(?:to|or)|\b(?:hundred|thousand)(?: and)?)\s*$/i.test(q.left)
  )
    return null;
  return q.value;
}

export function renewalTerms(rows) {
  const decisions = [];
  const notices = [];
  for (const row of rows) {
    const value = polarity(row);
    if (value !== undefined) decisions.push({ value, citation: row.citation });
    if (
      !/\b(?:renew(?:al|s|ed)?|nonrenewal|opt[- ]?out)\b/i.test(row.body) ||
      !/\b(?:notice|opt[- ]?out)\b/i.test(row.body)
    )
      continue;
    const q = row.amounts.find(
      (a) =>
        a.unit === "day" &&
        (/^[’']?\s*(?:prior |advance |written )*(?:notice|opt[- ]?out)\b/i.test(a.right) ||
          (/\b(?:notice|opt[- ]?out)\b/i.test(a.left) && /^(?:before|prior to|in advance)\b/i.test(a.right))),
    );
    if (q || /\bnon[- ‐‑–]?renewal\b/i.test(row.body))
      notices.push({ value: calendarDays(row, q), citation: row.citation });
  }
  return {
    autoRenew: unique(decisions.map((d) => d.value)),
    citation: decisions[0]?.citation ?? null,
    citations: decisions.map((d) => d.citation),
    conflicting: decisions.some((d) => d.value === true) && decisions.some((d) => d.value === false),
    noticeDays: unique(notices.map((n) => n.value)),
    noticeCitation: notices[0]?.citation ?? null,
  };
}

export function invoiceTerms(rows) {
  const candidates = [];
  for (const row of rows) {
    const { body, amounts, citation } = row;
    const net = body.match(/\bnet\s*[-‐‑–]?\s*(\d{1,3})\b/i);
    if (!net && !/\b(?:invoices?|pay|payable|payment|remit)\b/i.test(body)) continue;
    const q = amounts.find(
      (a) =>
        a.unit === "day" &&
        (/\b(?:within|net|no later than|due in)$/i.test(a.left) ||
          /^(?:of|from|after) (?:the )?(?:invoice|receipt)\b/i.test(a.right)),
    );
    if (!net && (!q || !/\b(?:pay|payable|payment|remit|due|settle|paid)\b/i.test(body))) continue;
    const trigger = /\b(?:receipt|receiv(?:ing|ed))\b/i.test(body) ? "invoice receipt" : "invoice date";
    const days = q ? calendarDays(row, q) : Number(net[1]);
    const uncertain =
      !days ||
      row.qualified ||
      row.question ||
      (!net && !/\binvoices?\b/i.test(body)) ||
      /\b(?:unless|if|except|disputed|nonpayment|business days|working days|before|acceptance|completion|not(?! later than))\b/i.test(
        body,
      ) ||
      (net && (Number(net[1]) !== days || /\d+\s*(?:\/|or|to)\s*\d+/i.test(body)));
    candidates.push({ days: uncertain ? null : days, trigger, citation });
  }
  if (!candidates.length) return null;
  const first = candidates[0];
  return candidates.every((c) => c.trigger === first.trigger && c.days === first.days)
    ? first
    : { ...first, days: null };
}
