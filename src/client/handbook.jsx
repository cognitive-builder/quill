import { useEffect, useMemo, useState } from "react";
import { BookMarked, Search, Sparkles } from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import "./handbook.css";

function inline(text, keyPrefix) {
  const nodes = [];
  const pattern = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\([^)]+\))/g;
  let last = 0;
  let i = 0;
  for (const match of String(text).matchAll(pattern)) {
    if (match.index > last) nodes.push(text.slice(last, match.index));
    const token = match[0];
    const key = `${keyPrefix}-${i++}`;
    if (token.startsWith("**")) nodes.push(<b key={key}>{token.slice(2, -2)}</b>);
    else if (token.startsWith("`")) nodes.push(<code key={key}>{token.slice(1, -1)}</code>);
    else {
      const link = token.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
      nodes.push(<span key={key}>{link[1]}</span>);
    }
    last = match.index + token.length;
  }
  if (last < text.length) nodes.push(text.slice(last));
  return nodes;
}

function Markdown({ markdown }) {
  const blocks = [];
  const lines = String(markdown || "").split("\n");
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const body = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) body.push(lines[i++]);
      i++;
      blocks.push(
        <pre key={blocks.length}>
          <code>{body.join("\n")}</code>
        </pre>,
      );
      continue;
    }
    if (/^---+$/.test(line.trim())) {
      blocks.push(<hr key={blocks.length} />);
      i++;
      continue;
    }
    if (line.trim().startsWith("|")) {
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith("|")) rows.push(lines[i++]);
      const cells = rows
        .filter((row) => !/^\|\s*-+/.test(row.trim()))
        .map((row) => row.split("|").slice(1, -1).map((cell) => cell.trim()));
      const [head, ...body] = cells;
      blocks.push(
        <div className="hbTable" key={blocks.length}>
          <table>
            {head && (
              <thead>
                <tr>
                  {head.map((cell, n) => (
                    <th key={n}>{inline(cell, `h${n}`)}</th>
                  ))}
                </tr>
              </thead>
            )}
            <tbody>
              {body.map((row, r) => (
                <tr key={r}>
                  {row.map((cell, n) => (
                    <td key={n}>{inline(cell, `c${r}-${n}`)}</td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      continue;
    }
    if (/^\d+\.\s+/.test(line.trim()) || /^[-*]\s+/.test(line.trim())) {
      const ordered = /^\d+\.\s+/.test(line.trim());
      const items = [];
      while (
        i < lines.length &&
        (ordered ? /^\d+\.\s+/.test(lines[i].trim()) : /^[-*]\s+/.test(lines[i].trim()))
      ) {
        items.push(lines[i].trim().replace(ordered ? /^\d+\.\s+/ : /^[-*]\s+/, ""));
        i++;
      }
      const List = ordered ? "ol" : "ul";
      blocks.push(
        <List key={blocks.length}>
          {items.map((item, n) => (
            <li key={n}>{inline(item, `l${n}`)}</li>
          ))}
        </List>,
      );
      continue;
    }
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !/^(#{1,3}\s+|```|---+$|\||\d+\.\s+|[-*]\s+)/.test(lines[i].trim())) {
      para.push(lines[i++]);
    }
    const nodes = [];
    para.forEach((part, n) => {
      const hard = / {2}$/.test(part);
      nodes.push(...inline(part.trim(), `p${blocks.length}-${n}`));
      if (n < para.length - 1) nodes.push(hard ? <br key={`br${blocks.length}-${n}`} /> : " ");
    });
    blocks.push(<p key={blocks.length}>{nodes}</p>);
  }
  return blocks;
}

function matches(section, query) {
  if (!query) return true;
  const hay = `${section.heading}\n${section.markdown}`.toLowerCase();
  return query.split(/\s+/).every((word) => hay.includes(word));
}

export default function Handbook() {
  const { route, navigate, setAssistantOpen, setAssistantTransfer } = useDesk();
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [query, setQuery] = useState("");
  const sectionId = route.section || "";

  useEffect(() => {
    const controller = new AbortController();
    response("/api/handbook", { signal: controller.signal })
      .then((payload) => !controller.signal.aborted && setData(payload))
      .catch((err) => !controller.signal.aborted && setError(err.message || "Unable to load the handbook."));
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!sectionId) return;
    document.getElementById(`handbook-${sectionId}`)?.scrollIntoView({ block: "start" });
    document.querySelector(`.hbToc [aria-current="true"]`)?.scrollIntoView({ block: "nearest" });
  }, [sectionId, data]);

  const q = query.trim().toLowerCase();
  const sections = useMemo(
    () => (data?.sections || []).filter((section) => matches(section, q)),
    [data, q],
  );

  function openSection(id) {
    navigate("handbook", { section: id });
  }

  function askHandbook() {
    setAssistantTransfer({
      question: "",
      target: { scope: "handbook" },
    });
    setAssistantOpen(true);
  }

  if (error)
    return (
      <div className="hbPage" role="alert">
        {error}{" "}
        <button className="outline" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    );
  if (!data) return <p role="status">Loading handbook…</p>;

  return (
    <div className="hbPage">
      <header className="hbHead">
        <div>
          <p className="hbKicker">
            <BookMarked size={16} /> Platform handbook
          </p>
          <h1>{data.title}</h1>
          <p>
            Glossary, step-by-step procedures, and scenario walkthroughs from {data.source}. Counts in
            the handbook are from the walk it records. Read the live screen when a number differs.
          </p>
        </div>
        <div className="hbTools">
          <label className="hbSearch">
            <Search size={16} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search the handbook"
              aria-label="Search the handbook"
            />
          </label>
          <button className="primary" onClick={askHandbook}>
            <Sparkles size={16} /> Ask Quill
          </button>
        </div>
      </header>

      <div className="hbJump" role="navigation" aria-label="Handbook parts">
        <button onClick={() => openSection(data.sections.find((s) => s.kind === "glossary")?.id)}>Glossary</button>
        <button onClick={() => openSection(data.procedures[0]?.id)}>Procedures</button>
        <button onClick={() => openSection(data.scenarios[0]?.id)}>Scenarios</button>
      </div>

      <div className="hbLayout">
        <nav className="hbToc" aria-label="Handbook contents">
          {data.sections.map((section) => (
            <button
              key={section.id}
              className={section.level === 3 ? "hbSub" : ""}
              aria-current={sectionId === section.id ? "true" : undefined}
              onClick={() => openSection(section.id)}
            >
              {section.heading.replaceAll("`", "")}
            </button>
          ))}
        </nav>
        <article className="hbBody">
          {data.intro && !q && <Markdown markdown={data.intro} />}
          {!sections.length && <p>No handbook sections match that search.</p>}
          {sections.map((section) => (
            <section
              key={section.id}
              id={`handbook-${section.id}`}
              className={sectionId === section.id ? "hbFocus" : ""}
            >
              {section.level === 2 ? <h2>{section.heading}</h2> : <h3>{section.heading}</h3>}
              <Markdown markdown={section.markdown} />
            </section>
          ))}
        </article>
      </div>
    </div>
  );
}
