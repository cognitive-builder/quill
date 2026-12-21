import { useEffect, useMemo, useState } from "react";
import { GitBranch } from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import "./contract-family.css";

const TYPE_OPTIONS = [
  ["msa", "MSA"],
  ["dpa", "DPA"],
  ["baa", "BAA"],
  ["sow", "SOW"],
  ["order_form", "Order Form"],
  ["amendment", "Amendment"],
  ["side_letter", "Side Letter"],
];

function flatten(nodes, acc = []) {
  for (const node of nodes || []) {
    acc.push(node);
    flatten(node.children, acc);
  }
  return acc;
}

function FamilyTree({ nodes, currentId, onOpen }) {
  if (!nodes?.length) return null;
  return (
    <ul className="famTree">
      {nodes.map((node) => (
        <li className="famNode" key={node.docId}>
          <button
            type="button"
            className="famNodeBtn"
            aria-current={node.docId === currentId ? "true" : undefined}
            onClick={() => onOpen(node.docId)}
          >
            <span className="clmPill info">{node.typeLabel || node.docType}</span>
            <span>
              <strong>{node.title}</strong>
              <span className="clmSub">{node.lifecycleState}</span>
            </span>
            <span className="clmPill neutral">{node.children?.length || 0} child{(node.children?.length || 0) === 1 ? "" : "ren"}</span>
          </button>
          {node.children?.length > 0 && (
            <ul className="famChildren">
              {node.children.map((child) => (
                <li key={child.docId}>
                  <FamilyTree nodes={[child]} currentId={currentId} onOpen={onOpen} />
                </li>
              ))}
            </ul>
          )}
        </li>
      ))}
    </ul>
  );
}

export function FamilyReviewPanel({ doc, reveal, openDoc }) {
  const [context, setContext] = useState(null);
  useEffect(() => {
    let live = true;
    setContext(null);
    if (!doc?.id) return undefined;
    response(`/api/families?id=${encodeURIComponent(doc.id)}`)
      .then((data) => live && setContext(data.context || null))
      .catch(() => live && setContext(null));
    return () => {
      live = false;
    };
  }, [doc?.id, doc?.revision]);

  if (!context) return null;
  const conflicts = context.conflicts || [];
  return (
    <section className="famReview" aria-label="Contract family hierarchy">
      <div className="clmCardHead">
        <h3>
          <GitBranch size={14} /> {context.familyName}
        </h3>
        <span className={`clmPill ${conflicts.length ? "high" : "ok"}`}>
          {conflicts.length ? `${conflicts.length} unintended override${conflicts.length === 1 ? "" : "s"}` : "Parent terms loaded"}
        </span>
      </div>
      <div className="famPath" aria-label="Family path">
        {(context.path || []).map((step, index) => (
          <span key={step.docId}>
            {index > 0 ? " → " : ""}
            <button type="button" className="issueSource" onClick={() => openDoc?.(step.docId)}>
              {step.typeLabel}
            </button>
          </span>
        ))}
      </div>
      <p className="clmSub" style={{ margin: 0 }}>
        Governing parent clauses load with AI off. Quotes are exact spans from the linked family.
      </p>
      {context.childExplicitlyControls && (
        <p className="clmSub" style={{ margin: 0 }}>
          This document states that it controls on conflict, so parent-term differences are treated as an explicit override.
        </p>
      )}
      {conflicts.map((conflict, index) => (
        <div className="famConflict" key={`${conflict.topic}-${index}`}>
          <span className={`clmPill ${conflict.severity === "high" ? "high" : "warning"}`}>
            {conflict.severity.toUpperCase()} · {conflict.topic.replace("_", " ")}
          </span>
          <p style={{ margin: 0 }}>{conflict.summary}</p>
          {conflict.childCitation && (
            <button type="button" className="issueSource" onClick={() => reveal?.(conflict.childCitation)}>
              Show this document’s wording
            </button>
          )}
          {conflict.parentCitation && (
            <>
              <p className="famQuote">Parent: “{conflict.parentCitation.quote}”</p>
              <button
                type="button"
                className="issueSource"
                onClick={() =>
                  openDoc?.(conflict.parentCitation.docId, {
                    clauseId: conflict.parentCitation.clauseId,
                    ...conflict.parentCitation,
                  })
                }
              >
                Show parent wording
              </button>
            </>
          )}
          {conflict.childCitation && <p className="famQuote">This document: “{conflict.childCitation.quote}”</p>}
        </div>
      ))}
      <details className="famGoverning" open={conflicts.length === 0}>
        <summary>Governing parent clauses</summary>
        {(context.governingClauses || [])
          .filter((item) => item.parentDocType === "msa" || ["liability", "governing_law", "precedence"].includes(item.topic))
          .slice(0, 6)
          .map((item) => (
          <div className="famConflict" key={`${item.parentDocId}-${item.topic}`}>
            <strong>
              {item.parentTypeLabel} · {item.label}
            </strong>
            <button
              type="button"
              className="issueSource"
              onClick={() => openDoc?.(item.parentDocId, { clauseId: item.citation.clauseId, ...item.citation })}
            >
              {item.parentTitle}
            </button>
            <p className="famQuote">“{item.citation.quote}”</p>
          </div>
        ))}
      </details>
    </section>
  );
}

export default function ContractFamilies({
  families,
  precedence,
  role,
  busy,
  setBusy,
  toast,
  familyName,
  setFamilyName,
  familyParty,
  setFamilyParty,
  createNewFamily,
  refreshAll,
}) {
  const { doc, openDoc } = useDesk();
  const [docs, setDocs] = useState([]);
  const [familyId, setFamilyId] = useState(families[0]?.id || "");
  const [linkDocId, setLinkDocId] = useState(doc?.id || "");
  const [linkType, setLinkType] = useState("sow");
  const [parentDocId, setParentDocId] = useState("");
  const active = families.find((family) => family.id === familyId) || families[0];
  const members = useMemo(() => flatten(active?.roots), [active]);
  const canEdit = role !== "viewer";

  useEffect(() => {
    response("/api/list")
      .then((rows) => setDocs(Array.isArray(rows) ? rows : []))
      .catch(() => setDocs([]));
  }, [families.length]);

  useEffect(() => {
    if (!familyId && families[0]?.id) setFamilyId(families[0].id);
  }, [families, familyId]);

  async function linkMember(event) {
    event.preventDefault();
    if (!active || !linkDocId || !canEdit) return;
    setBusy(true);
    try {
      await response("/api/families", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type: "link",
          familyId: active.id,
          docId: linkDocId,
          docType: linkType,
          parentDocId: parentDocId || null,
        }),
      });
      toast("Linked document into the family tree");
      refreshAll();
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="famWrap">
      <form onSubmit={createNewFamily} className="clmCard tinted">
        <div className="clmCardHead">
          <strong>Link Contract Family Hierarchy (MSA → DPA → SOW → Amendment)</strong>
        </div>
        <div className="clmInlineRow">
          <input
            value={familyName}
            onChange={(e) => setFamilyName(e.target.value)}
            placeholder="Family name (e.g. Northstar Cloud Master Family)"
          />
          <input
            value={familyParty}
            onChange={(e) => setFamilyParty(e.target.value)}
            placeholder="Counterparty"
            style={{ flex: "0 1 220px" }}
          />
          <button className="primary" disabled={busy || !canEdit || !doc || !familyName.trim()}>
            Create Family with Current Doc
          </button>
        </div>
      </form>

      {active && canEdit && (
        <form onSubmit={linkMember} className="clmCard">
          <div className="clmCardHead">
            <strong>Add a child document</strong>
            <span className="clmSub">Parent links stay inside this family. Cycles are rejected.</span>
          </div>
          <div className="famLinkRow">
            <select aria-label="Family" value={active.id} onChange={(e) => setFamilyId(e.target.value)}>
              {families.map((family) => (
                <option key={family.id} value={family.id}>
                  {family.name}
                </option>
              ))}
            </select>
            <select aria-label="Document to link" value={linkDocId} onChange={(e) => setLinkDocId(e.target.value)}>
              <option value="">Select a contract</option>
              {docs.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
            <select aria-label="Document type" value={linkType} onChange={(e) => setLinkType(e.target.value)}>
              {TYPE_OPTIONS.map(([id, label]) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
            <select aria-label="Parent document" value={parentDocId} onChange={(e) => setParentDocId(e.target.value)}>
              <option value="">No parent (root)</option>
              {members.map((member) => (
                <option key={member.docId} value={member.docId}>
                  {member.typeLabel} · {member.title}
                </option>
              ))}
            </select>
            <button className="primary" disabled={busy || !linkDocId}>
              Link into family
            </button>
          </div>
        </form>
      )}

      {precedence && (
        <div className="clmCard">
          <div className="clmCardHead">
            <strong>Current Doc Precedence · {precedence.familyName}</strong>
            <span className={`clmPill ${precedence.conflicts.length ? "high" : "ok"}`}>
              {precedence.conflicts.length} conflict(s)
            </span>
          </div>
          <p className="clmSub" style={{ margin: 0 }}>
            Document type: {precedence.typeLabel || precedence.docType} · Ancestors: {precedence.ancestors.length}
          </p>
          {(precedence.governingClauses || []).slice(0, 4).map((item) => (
            <div className="clmFeedRow" key={`${item.parentDocId}-${item.topic}`}>
              <span className="clmPill info">{item.parentTypeLabel}</span>
              <span style={{ flex: 1 }}>
                <strong>{item.label}</strong>
                <div className="clmSub">“{item.citation.quote}”</div>
              </span>
            </div>
          ))}
          {precedence.conflicts.map((conflict, idx) => (
            <div className="clmFeedRow" key={idx}>
              <span className="clmPill high">{conflict.severity.toUpperCase()}</span>
              <span style={{ flex: 1 }}>{conflict.summary}</span>
            </div>
          ))}
        </div>
      )}

      {families.length === 0 ? (
        <div className="clmCard">
          <p className="clmSub" style={{ margin: 0 }}>
            No contract families created yet. Link an MSA with its child DPAs, SOWs, and Amendments to detect
            cross-document precedence conflicts automatically.
          </p>
        </div>
      ) : (
        families.map((family) => (
          <article className="clmCard" key={family.id}>
            <div className="clmCardHead">
              <strong>{family.name}</strong>
              <span className="clmPill info">{family.memberCount} document(s)</span>
            </div>
            <div className="clmSub">Counterparty: {family.counterparty || "—"}</div>
            <FamilyTree nodes={family.roots} currentId={doc?.id} onOpen={(id) => openDoc(id)} />
          </article>
        ))
      )}
    </div>
  );
}
