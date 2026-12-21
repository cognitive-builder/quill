import { useMemo, useState } from "react";
import { Check, CheckCheck } from "lucide-react";
import { Modal, useDesk, Diff } from "../client/ui.jsx";
import { batchReviewRows } from "../domain/word-review.js";

export default function WordBatch() {
  const { doc, send, close, role, toast, focus } = useDesk();
  const rows = useMemo(() => batchReviewRows(doc), [doc]);
  const [picked, setPicked] = useState(() => new Set(rows.map((row) => row.id)));
  const [busy, setBusy] = useState(false);
  const editable = role !== "viewer";
  const chosen = rows.filter((row) => picked.has(row.id));

  function toggle(id) {
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function decide(status, comment = false) {
    if (!editable || busy || !chosen.length) return;
    setBusy(true);
    try {
      await send({
        type: "decide",
        ids: chosen.map((row) => row.id),
        status,
        ...(comment && { comment: true, audience: "word" }),
      });
      toast(
        status === "tracked"
          ? comment
            ? `${chosen.length} ${chosen.length === 1 ? "edit" : "edits"} tracked with comments`
            : `${chosen.length} ${chosen.length === 1 ? "change" : "changes"} tracked · See Changes`
          : "Suggestion dismissed",
      );
      close();
    } catch (error) {
      toast(error.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal title="Batch review" wide>
      <div className="wordBatch">
        <p>Compare CURRENT wording with each PROPOSED edit before tracking.</p>
        {!rows.length ? (
          <p>No eligible proposals to review.</p>
        ) : (
          <div className="wordBatchList">
            {rows.map((row) => (
              <article key={row.id} className="wordBatchRow">
                <label className="wordBatchPick">
                  <input
                    type="checkbox"
                    checked={picked.has(row.id)}
                    disabled={!editable || busy}
                    onChange={() => toggle(row.id)}
                  />
                  <strong>{row.title}</strong>
                  <small>{row.priority}</small>
                </label>
                <div className="wordBatchCols">
                  <section>
                    <small>CURRENT</small>
                    <p>{row.current}</p>
                  </section>
                  <section>
                    <small>PROPOSED</small>
                    <p>
                      <Diff before={row.current} after={row.proposed} brief />
                    </p>
                  </section>
                </div>
                {row.reason && <p className="summaryReason">{row.reason}</p>}
                <button type="button" className="issueSource" onClick={() => focus(row.clauseId)}>
                  Show clause
                </button>
              </article>
            ))}
          </div>
        )}
        {editable && rows.length > 0 && (
          <div className="wordActions">
            <button className="primary" disabled={busy || !chosen.length} onClick={() => decide("tracked", true)}>
              <Check />
              Approve and add comment
            </button>
            <button className="outline" disabled={busy || !chosen.length} onClick={() => decide("tracked")}>
              <CheckCheck />
              Track selected
            </button>
            <button disabled={busy || !chosen.length} onClick={() => decide("dismissed")}>
              Dismiss selected
            </button>
          </div>
        )}
      </div>
    </Modal>
  );
}
