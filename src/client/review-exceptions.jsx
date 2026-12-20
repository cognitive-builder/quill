import { useState } from "react";
import { ArrowUpRight } from "lucide-react";
import { useDesk } from "./ui.jsx";
import { matterReference } from "./insights-data.js";

// Keep affirmative and negative citations mutually exclusive, with separate
// links (not evidence) for matters the accepted text cannot resolve.
export default function EvidenceGroups({ coverage, matches, keepConversation = false, anchor, children }) {
  const other = coverage?.oppositeCitations;
  const [alternate, select] = useState(() => !!anchor && !!other?.some((c) => c.docId === anchor.docId));
  return (
    <>
      <ReviewExceptions coverage={coverage} keepConversation={keepConversation} />
      {other?.length > 0 ? (
        <div className="renewalGroups" role="group" aria-label="Renewal evidence">
          {[false, true].map((opposite) => (
            <button
              key={String(opposite)}
              type="button"
              aria-pressed={alternate === opposite}
              onClick={() => select(opposite)}
            >
              {coverage.positive !== opposite ? "Auto-renewal" : "No auto-renewal"}
              <b>{opposite ? coverage.oppositeDocs : coverage.matchedDocs}</b>
            </button>
          ))}
        </div>
      ) : coverage?.oppositeDocs > 0 && (
        <small>This saved answer has no links for the other group. Ask again to see its sources.</small>
      )}
      {children(alternate && other?.length ? other : matches)}
    </>
  );
}

function ReviewExceptions({ coverage, keepConversation }) {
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
          <span><span>{item.title}</span><ArrowUpRight size={15} /></span>
          <small>
            {!item.title.endsWith(item.docId.slice(0, 8)) && `${matterReference(item)} · `}
            {item.reason}
          </small>
        </button>
      ))}
    </details>
  );
}
