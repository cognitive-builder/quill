import { embedSnippet } from "../domain/embeds.js";
import "./embed.css";
import "./workflow-pages.css";

const widgets = [
  ["contract", "Contract summary", "Read-only matter, lifecycle, and verified findings."],
  ["ask", "Cited question", "Ask a question. The widget shows an answer only with verified quotes."],
  ["intake", "Mutual NDA intake", "Preview the answers, then confirm to save a draft intake."],
];

export default function EmbedsPage() {
  const origin = location.origin;
  return (
    <div className="clmWrap workflowPage embedsPage">
      <div className="clmCard">
        <div className="clmCardHead">
          <div>
            <h2>Embeddable widgets</h2>
            <p className="clmSub">
              Host a read-only contract summary, a cited question, or an intake form. Each widget calls the versioned API and keeps the same citation rules. The Word pane stays the Office embed.
            </p>
          </div>
        </div>
      </div>
      {widgets.map(([kind, title, copy]) => {
        const src = kind === "intake"
          ? `/embed.html?kind=intake&workflow=wf-mutual-nda`
          : `/embed.html?kind=${kind}&id=sample`;
        return (
          <section key={kind} className="clmCard" aria-labelledby={`embed-${kind}`}>
            <div className="clmCardHead">
              <div>
                <h3 id={`embed-${kind}`}>{title}</h3>
                <p className="clmSub">{copy}</p>
              </div>
            </div>
            <iframe src={src} title={title} />
            <pre>{embedSnippet({ origin, kind, id: "sample" })}</pre>
          </section>
        );
      })}
    </div>
  );
}
