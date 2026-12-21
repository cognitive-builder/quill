import { adviceQuestion } from "./brief.js";
import { MAX_QUOTE } from "./portfolio.js";

export const HANDBOOK_SOURCE = "docs/quill-platform-handbook.md";
export const HANDBOOK_TITLE = "Quill platform handbook";
export const HANDBOOK_DOC_ID = "handbook";
export const HANDBOOK_NOT_COVERED = "The handbook does not cover this question.";

const STOP = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "being", "of", "to", "in", "on",
  "for", "and", "or", "with", "from", "by", "as", "at", "that", "this", "these", "those", "it",
  "its", "do", "does", "did", "how", "what", "when", "where", "who", "why", "which", "can",
  "could", "should", "would", "i", "we", "you", "me", "my", "our", "your", "about", "into",
  "than", "then", "so", "if", "not", "no", "yes", "please", "tell", "show", "explain", "define",
  "meaning", "mean", "means", "quill", "handbook", "platform", "section", "page",
]);

const HANDBOOK_INTENT =
  /\b(?:handbook|glossary|walkthrough|scenario\s+[a-h]|how\s+(?:do|can|to)\s+i|what\s+(?:is|does|are)|what's|define|meaning\s+of)\b/i;

export function slugify(heading) {
  return String(heading || "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "section";
}

function stripMd(text) {
  return String(text || "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\|/g, " ")
    .replace(/^#+\s+/gm, "")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(text) {
  return stripMd(text)
    .toLowerCase()
    .split(/[^a-z0-9+]+/)
    .filter((word) => word.length > 1 && !STOP.has(word));
}

function uniqueSlug(base, used) {
  let id = base;
  let n = 2;
  while (used.has(id)) id = `${base}-${n++}`;
  used.add(id);
  return id;
}

function sectionKind(heading, parentHeading) {
  if (/^3\.\s+Glossary$/i.test(heading) || /^glossary$/i.test(heading)) return "glossary";
  if (/^5\.\s+Step-by-step/i.test(heading) || /^5\.\d+/.test(heading) || /^5\.\s+Step-by-step/i.test(parentHeading))
    return "procedure";
  if (/^6\.\s+Scenario/i.test(heading) || /^Scenario\s+[A-H]/i.test(heading) || /^6\.\s+Scenario/i.test(parentHeading))
    return "scenario";
  return "section";
}

function parseGlossary(markdown, sectionId) {
  const rows = [];
  for (const line of markdown.split("\n")) {
    const match = line.match(/^\|\s*\*\*(.+?)\*\*\s*\|\s*(.+?)\s*\|$/);
    if (!match || /^term$/i.test(match[1])) continue;
    rows.push({
      term: match[1].trim(),
      meaning: match[2].trim(),
      quote: line.trim(),
      sectionId,
    });
  }
  return rows;
}

export function parseHandbook(markdown) {
  const source = String(markdown || "").replace(/\r\n/g, "\n");
  const lines = source.split("\n");
  const used = new Set();
  const sections = [];
  let current = null;
  let title = HANDBOOK_TITLE;
  const intro = [];

  const push = () => {
    if (!current) return;
    current.markdown = current.lines.join("\n").trim();
    current.text = stripMd(current.markdown);
    delete current.lines;
    sections.push(current);
  };

  for (const line of lines) {
    const heading = line.match(/^(#{1,3})\s+(.+)$/);
    if (heading) {
      const level = heading[1].length;
      const text = heading[2].trim();
      if (level === 1) {
        title = text;
        continue;
      }
      push();
      const parent = [...sections].reverse().find((item) => item.level < level);
      current = {
        id: uniqueSlug(slugify(text), used),
        level,
        heading: text,
        parentId: parent?.id,
        kind: sectionKind(text, parent?.heading),
        lines: [],
      };
      continue;
    }
    if (current) current.lines.push(line);
    else intro.push(line);
  }
  push();

  const glossarySection = sections.find((item) => item.kind === "glossary");
  const glossary = glossarySection ? parseGlossary(glossarySection.markdown, glossarySection.id) : [];
  return {
    title,
    source: HANDBOOK_SOURCE,
    markdown: source,
    intro: intro.join("\n").trim(),
    sections,
    glossary,
    procedures: sections.filter((item) => item.kind === "procedure" && item.level === 3),
    scenarios: sections.filter((item) => item.kind === "scenario" && item.level === 3),
  };
}

function units(handbook) {
  const rows = [];
  for (const entry of handbook.glossary) {
    rows.push({
      sectionId: entry.sectionId,
      heading: "3. Glossary",
      kind: "glossary",
      term: entry.term,
      quote: entry.quote,
      text: `${entry.term} ${entry.meaning}`,
    });
  }
  for (const section of handbook.sections) {
    if (section.kind === "glossary") continue;
    const body = section.markdown || section.heading;
    rows.push({
      sectionId: section.id,
      heading: section.heading,
      kind: section.kind,
      quote: body.length <= MAX_QUOTE ? body : body.slice(0, MAX_QUOTE),
      excerpt: body.length > MAX_QUOTE,
      text: `${section.heading} ${section.text}`,
    });
  }
  return rows;
}

function glossaryHit(question, handbook) {
  const asked = stripMd(question).toLowerCase();
  const ranked = handbook.glossary
    .map((entry) => ({ entry, term: entry.term.toLowerCase() }))
    .filter(({ term }) => asked.includes(term))
    .sort((a, b) => b.term.length - a.term.length);
  return ranked[0]?.entry;
}

function scoreUnit(question, unit) {
  const qTokens = tokens(question);
  if (!qTokens.length) return 0;
  const hay = tokens(unit.text);
  const heading = tokens(unit.heading);
  const term = unit.term ? tokens(unit.term) : [];
  let score = 0;
  const asked = stripMd(question).toLowerCase();
  const hayText = stripMd(unit.text).toLowerCase();
  if (unit.term && asked.includes(unit.term.toLowerCase())) score += 12;
  if (asked.includes(unit.heading.toLowerCase())) score += 10;
  const phrase = qTokens.join(" ");
  if (phrase.length > 8 && hayText.includes(phrase)) score += 8;
  for (const word of qTokens) {
    if (term.includes(word)) score += 6;
    else if (heading.includes(word)) score += 4;
    else if (hay.includes(word)) score += 1;
  }
  const howTo = /^(?:how (?:do|can|to) i|how to)\b/i.test(asked);
  if (howTo && unit.kind === "procedure") score += 8;
  if (howTo && unit.kind === "glossary") score -= 4;
  if (/\bscenario\s+[a-h]\b/i.test(asked) && unit.kind === "scenario") score += 8;
  if (/\bscenario\s+[a-h]\b/i.test(asked) && unit.kind === "glossary") score -= 4;
  return score;
}

export function isHandbookQuestion(question, handbook) {
  const text = String(question || "").trim();
  if (!text) return false;
  if (/\b(?:handbook|glossary|walkthrough|scenario\s+[a-h])\b/i.test(text)) return true;
  if (!HANDBOOK_INTENT.test(text)) return false;
  if (glossaryHit(text, handbook)) return true;
  const asked = tokens(text);
  return handbook.sections.some((section) => {
    if (section.level < 2) return false;
    const heading = tokens(section.heading);
    return heading.length && heading.every((word) => asked.includes(word) || STOP.has(word));
  }) || handbook.procedures.concat(handbook.scenarios).some((section) => {
    const heading = tokens(section.heading);
    return heading.filter((word) => asked.includes(word)).length >= Math.min(2, heading.length);
  });
}

function citation(unit) {
  const quote = unit.quote.trim();
  return {
    handbook: true,
    docId: HANDBOOK_DOC_ID,
    title: HANDBOOK_TITLE,
    heading: unit.heading,
    sectionId: unit.sectionId,
    clauseId: `handbook:${unit.sectionId}`,
    start: 0,
    end: quote.length,
    quote,
    ...(unit.excerpt && { excerpt: true }),
    ...(unit.term && { term: unit.term }),
  };
}

export function answerHandbookQuestion(handbook, question) {
  const local = { source: "local", generated: false, structured: true, scope: "handbook" };
  const asked = String(question || "").trim();
  if (!asked) return { ...local, message: HANDBOOK_NOT_COVERED, evidence: [] };
  // Market and advice questions are outside the handbook. A question that
  // names the handbook can still quote the handbook's own limits.
  if (adviceQuestion(asked) && !/\bhandbook\b/i.test(asked))
    return { ...local, message: HANDBOOK_NOT_COVERED, evidence: [] };

  const howTo = /^(?:how (?:do|can|to) i|how to)\b/i.test(asked);
  const ranked = units(handbook)
    .filter((unit) => !(howTo && unit.kind === "glossary"))
    .map((unit) => ({ unit, score: scoreUnit(asked, unit) }))
    .filter((row) => row.score >= 8)
    .sort((a, b) => b.score - a.score || a.unit.heading.localeCompare(b.unit.heading));

  const glossary = glossaryHit(asked, handbook);
  const define = /^(?:what(?:'s| is| does)|define|meaning of)\b/i.test(asked);
  if (glossary && define) {
    const unit = {
      sectionId: glossary.sectionId,
      heading: "3. Glossary",
      term: glossary.term,
      quote: glossary.quote,
    };
    return {
      ...local,
      message: `Handbook · 3. Glossary: “${glossary.term} — ${stripMd(glossary.meaning)}”`,
      evidence: [citation(unit)],
    };
  }

  if (!ranked.length) {
    const phrase = stripMd(asked).toLowerCase().replace(/^(?:what(?:'s| is| does)|how (?:do|can|to) i|how to)\s+/i, "").replace(/\?+$/, "").trim();
    if (phrase.length >= 4) {
      const hits = units(handbook)
        .filter((unit) => !(howTo && unit.kind === "glossary"))
        .filter((unit) => stripMd(unit.text).toLowerCase().includes(phrase));
      if (hits.length) {
        const evidence = hits.slice(0, 3).map(citation);
        return {
          ...local,
          message: evidence.length === 1
            ? `Handbook · ${evidence[0].heading}: “${stripMd(evidence[0].quote).slice(0, 500)}”`
            : "Several handbook sections match. Review the cited wording together.",
          evidence,
        };
      }
    }
    return { ...local, message: HANDBOOK_NOT_COVERED, evidence: [] };
  }

  const best = ranked[0].score;
  const chosen = ranked.filter((row) => row.score >= Math.max(8, best - 3)).slice(0, 3);
  const evidence = chosen.map((row) => citation(row.unit));
  const first = evidence[0];
  const message = evidence.length === 1
    ? `Handbook · ${first.heading}: “${stripMd(first.quote).slice(0, 500)}”`
    : "Several handbook sections match. Review the cited wording together.";
  return { ...local, message, evidence };
}

export function handbookView(handbook) {
  return {
    title: handbook.title,
    source: handbook.source,
    intro: handbook.intro,
    markdown: handbook.markdown,
    glossary: handbook.glossary.map(({ term, meaning, sectionId }) => ({ term, meaning, sectionId })),
    procedures: handbook.procedures.map(({ id, heading }) => ({ id, heading })),
    scenarios: handbook.scenarios.map(({ id, heading }) => ({ id, heading })),
    sections: handbook.sections.map(({ id, level, heading, parentId, kind, markdown }) => ({
      id, level, heading, parentId, kind, markdown,
    })),
  };
}
