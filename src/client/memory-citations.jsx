import { useDesk } from "./ui.jsx";

export function citationsForChange(doc, change) {
  const cited = doc?.memoryCitations;
  if (!cited || !change) return [];
  return cited.changes?.[change.id] || cited.findings?.[change.ruleId] || [];
}

export default function MemoryCitations({ items, title = "Workspace memory" }) {
  const { openDoc } = useDesk();
  if (!items?.length) return null;
  return (
    <div className="memoryCitations" aria-label={title}>
      <b>{title}</b>
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <button
              type="button"
              className="issueSource"
              onClick={() => openDoc(item.matterId, item.clauseId && item.quote ? item : undefined)}
            >
              {item.summary}
            </button>
            {item.quote ? <small> “{item.quote}”</small> : null}
          </li>
        ))}
      </ul>
    </div>
  );
}
