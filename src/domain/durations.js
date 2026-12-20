// The editor, obligations and portfolio must agree on "ninety (90)" and
// reject conflicting word/digit pairs. Keep offsets into the original text.
const small =
  "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(
    " ",
  );
const tens = ["", "", "twenty", "thirty", "forty", "fifty", "sixty", "seventy", "eighty", "ninety"];
export function spell(n) {
  return small[n] ?? tens[Math.floor(n / 10)] + (n % 10 ? "-" + small[n % 10] : "");
}
const numbers = new Map(Array.from({ length: 100 }, (_, i) => [spell(i), i]));
const written = [...numbers.keys()].join("|").replaceAll("-", "[-‐‑–\\s]");
const duration = new RegExp(
  `\\b(?:(${written})(?:\\s*\\(\\s*(\\d+)\\s*\\))?|(\\d+))([\\s‐‑–-]+)((?:(?:calendar|business|working)[\\s‐‑–-]+)?)(day|month|year)s?\\b`,
  "gi",
);

export function span(start, quote) {
  return { start, end: start + quote.length, quote };
}

export function statements(text) {
  const rows = [];
  for (const m of text.matchAll(/(?:[^.!?;。！？；\r\n]|\.(?=\d))+/g)) {
    const body = m[0].trim();
    if (!body) continue;
    const evidence = span(m.index + m[0].indexOf(body), body);
    const amounts = [];
    for (const q of body.matchAll(duration)) {
      if (amounts.length === 3) break; // at most one term plus two competing deadlines
      const [quote, word, duplicate, digits, gap, qualifier, unit] = q;
      const value = word ? numbers.get(word.toLowerCase().replace(/[‐‑–\s]/, "-")) : Number(digits);
      const valid = value > 0 && value <= 9999 && (!duplicate || value === Number(duplicate));
      amounts.push({
        evidence: span(evidence.start + q.index, quote),
        value,
        valid,
        unit: unit.toLowerCase(),
        gap,
        qualifier,
        left: body.slice(0, q.index).trimEnd().replace(/\s+/g, " "),
        right: body
          .slice(q.index + quote.length)
          .trimStart()
          .replace(/\s+/g, " "),
      });
    }
    const prior = rows.at(-1);
    // A semicolon or hard line break can introduce a qualification rather
    // than a new obligation. Don't discard that qualification on splitting.
    if (prior && /^(?:or|unless|except|provided|subject\s+to|otherwise|alternatively)\b/i.test(body))
      prior.qualified = true;
    rows.push({
      body,
      evidence,
      amounts,
      previous: prior?.body ?? "",
      question: /[?？]/.test(text[m.index + m[0].length]),
    });
  }
  return rows;
}
