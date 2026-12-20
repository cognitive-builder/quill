import { ArrowUpRight } from "lucide-react";
import { useDesk } from "./ui.jsx";
import { matterReference } from "./insights-data.js";

export default function ReviewExceptions({ coverage, keepConversation = false }) {
  const { openDoc } = useDesk();
  const { reviewNeeded: rows, unresolvedDocs } = coverage || {};
  if (!rows?.length) return null;
  return (
    <details className="reviewExceptions">
      <summary>
        Check {unresolvedDocs} unresolved {unresolvedDocs === 1 ? "contract" : "contracts"}
        {rows.length < unresolvedDocs && ` (first ${rows.length} shown)`}
      </summary>
      {rows.map((item) => (
        <button
          key={item.docId}
          type="button"
          className="aqSource"
          title={item.docId}
          onClick={() => openDoc(item.docId, null, { keepConversation })}
        >
          <span>{item.title} <ArrowUpRight /></span>
          <small>{matterReference(item)} · {item.reason}</small>
        </button>
      ))}
    </details>
  );
}
