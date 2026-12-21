import { useEffect, useMemo, useState } from "react";
import { Check, Download, Flag, Lock, RefreshCw, Table2, Unlock } from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import { valueSourceLabel } from "./insights-data.js";
import { PRIVILEGE_HEADER } from "../domain/privilege.js";
import "./review-matrix.css";

const TYPE_LABELS = {
  text: "Text",
  date: "Date",
  boolean: "Boolean",
  single_tag: "Single-Tag",
  multi_tag: "Multi-Tag",
};

function cellValue(cell) {
  if (Array.isArray(cell?.value)) return cell.value.join(", ") || "—";
  if (cell?.value == null || cell.value === "") return "—";
  if (typeof cell.value === "boolean") return cell.value ? "Yes" : "No";
  return String(cell.value);
}

function citationsOf(cell) {
  if (Array.isArray(cell?.citations) && cell.citations.length) return cell.citations;
  return cell?.citation ? [cell.citation] : [];
}

export default function ReviewMatrix({
  matrices,
  accounts = [],
  role,
  busy,
  setBusy,
  toast,
  newMatrixName,
  setNewMatrixName,
  activeMatrixId,
  setActiveMatrixId,
  setMatrices,
}) {
  const { workspacePolicy } = useDesk();
  const privilegeOn = Boolean(workspacePolicy?.privilegeHeadersOnInternalNotes);
  const [selected, setSelected] = useState(null);
  const [columnLabel, setColumnLabel] = useState("");
  const [columnType, setColumnType] = useState("text");
  const [columnPrompt, setColumnPrompt] = useState("");
  const [shareVisibility, setShareVisibility] = useState("workspace");
  const [shareWith, setShareWith] = useState([]);
  const activeMatrix = matrices?.find((m) => m.id === activeMatrixId) || matrices?.[0];
  const canEdit = role !== "viewer";
  useEffect(() => {
    setShareVisibility(activeMatrix?.visibility || "workspace");
    setShareWith(activeMatrix?.sharedWith || []);
  }, [activeMatrix?.id, activeMatrix?.visibility, activeMatrix?.sharedWith]);

  const selectedCell = useMemo(() => {
    if (!selected || !activeMatrix) return null;
    const row = activeMatrix.rows.find((item) => item.docId === selected.docId);
    const column = activeMatrix.columns.find((item) => item.id === selected.columnId);
    const cell = row?.cells?.[selected.columnId];
    return row && column && cell ? { row, column, cell } : null;
  }, [activeMatrix, selected]);

  async function postMatrix(body) {
    setBusy(true);
    try {
      return await response("/api/matrix", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    } finally {
      setBusy(false);
    }
  }

  function replaceMatrix(matrix) {
    setMatrices((prev) => prev.map((item) => (item.id === matrix.id ? matrix : item)));
  }

  async function createNewMatrix() {
    try {
      const data = await postMatrix({ type: "create", name: newMatrixName || "Portfolio Matrix" });
      setMatrices((prev) => [data.matrix, ...prev]);
      setActiveMatrixId(data.matrix.id);
      setSelected(null);
      toast(`Created matrix "${data.matrix.name}"`);
    } catch (error) {
      toast(error.message);
    }
  }

  async function rerunActiveMatrix() {
    if (!activeMatrix) return;
    try {
      const data = await postMatrix({ type: "rerun", matrixId: activeMatrix.id });
      replaceMatrix(data.matrix);
      toast(
        `Re-ran matrix: ${data.summary.refreshedCount} refreshed, ${data.summary.preservedCount} locked/approved preserved`,
      );
    } catch (error) {
      toast(error.message);
    }
  }

  async function auditSelected(status) {
    if (!selectedCell || !activeMatrix) return;
    try {
      const data = await postMatrix({
        type: "audit",
        matrixId: activeMatrix.id,
        docId: selectedCell.row.docId,
        columnId: selectedCell.column.id,
        status,
      });
      replaceMatrix(data.matrix);
      toast(`Marked cell ${status}`);
    } catch (error) {
      toast(error.message);
    }
  }

  async function rerunSelected() {
    if (!selectedCell || !activeMatrix) return;
    try {
      const data = await postMatrix({
        type: "rerun",
        matrixId: activeMatrix.id,
        docId: selectedCell.row.docId,
        columnId: selectedCell.column.id,
      });
      replaceMatrix(data.matrix);
      toast("Re-ran this cell from the current contract text");
    } catch (error) {
      toast(error.message);
    }
  }

  async function addColumn(event) {
    event.preventDefault();
    if (!activeMatrix || !columnLabel.trim()) return;
    try {
      const data = await postMatrix({
        type: "column",
        matrixId: activeMatrix.id,
        column: {
          label: columnLabel.trim(),
          type: columnType,
          prompt: columnPrompt.trim() || columnLabel.trim(),
        },
      });
      replaceMatrix(data.matrix);
      setColumnLabel("");
      setColumnPrompt("");
      toast(`Added ${TYPE_LABELS[columnType]} column`);
    } catch (error) {
      toast(error.message);
    }
  }

  async function saveShare(event) {
    event.preventDefault();
    if (!activeMatrix) return;
    try {
      const data = await postMatrix({
        type: "share",
        matrixId: activeMatrix.id,
        visibility: shareVisibility,
        sharedWith: shareWith,
      });
      replaceMatrix(data.matrix);
      toast(
        shareVisibility === "private"
          ? "Matrix is private to you and workspace owners"
          : shareVisibility === "shared"
            ? "Matrix shared with the selected accounts"
            : "Matrix is visible to the workspace",
      );
    } catch (error) {
      toast(error.message);
    }
  }

  function openCell(row, column) {
    setSelected({ docId: row.docId, columnId: column.id });
  }

  const locked = selectedCell?.cell.status === "locked";

  return (
    <div className="mxWrap">
      <div className="clmCard tinted">
        <div className="clmInlineRow">
          {matrices.length > 1 && (
            <select
              aria-label="Review matrix"
              value={activeMatrix.id}
              onChange={(e) => {
                setActiveMatrixId(e.target.value);
                setSelected(null);
              }}
            >
              {matrices.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name} · {m.id}
                </option>
              ))}
            </select>
          )}
          <input
            aria-label="New matrix name"
            value={newMatrixName}
            onChange={(e) => setNewMatrixName(e.target.value)}
            placeholder="New matrix name (e.g. Q4 Vendor Diligence)"
          />
          <button type="button" className="primary" disabled={busy || !canEdit || !matrices} onClick={createNewMatrix}>
            <Table2 size={14} /> Build Matrix Across Workspace
          </button>
          {activeMatrix && (
            <>
              <button type="button" className="outline" disabled={busy || !canEdit} onClick={rerunActiveMatrix}>
                <RefreshCw size={14} /> Re-run All (Preserve Locked)
              </button>
              <a
                className="btn outline"
                href={`/api/matrix?matrixId=${encodeURIComponent(activeMatrix.id)}&format=csv`}
                download
              >
                <Download size={14} /> Export CSV
              </a>
              <a
                className="btn outline"
                href={`/api/matrix?matrixId=${encodeURIComponent(activeMatrix.id)}&format=xlsx`}
                download
              >
                <Download size={14} /> Export XLSX
              </a>
            </>
          )}
        </div>
        <p className="clmSub mxLead">
          Click a cell to verify the cited passage, cross-clause reasoning, and Re-run, Lock, Flag, or Approve.
          Extraction is deterministic and works with AI off. Locked cells stay unchanged on batch re-run.{" "}
          {privilegeOn
            ? "Internal CSV and XLSX exports carry a privilege header."
            : "Internal CSV and XLSX exports follow the workspace privilege-header policy."}
        </p>
        {activeMatrix && privilegeOn && (
          <p className="mxPrivilege" role="note">
            {PRIVILEGE_HEADER}
          </p>
        )}
      </div>

      {activeMatrix ? (
        <>
          <div className="clmTableWrap pfTable mxTableWrap">
            <table className="clmTable mxTable">
              <thead>
                <tr>
                  <th>Contract / Matter</th>
                  {activeMatrix.columns.map((column) => (
                    <th key={column.id}>
                      {column.label}
                      <small>{TYPE_LABELS[column.type] || "Text"}</small>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {activeMatrix.rows.map((row) => (
                  <tr key={row.docId}>
                    <td style={{ minWidth: 180 }}>
                      <strong>{row.title}</strong>
                      <div className="clmSub">{row.matter !== row.title ? row.matter : row.docId}</div>
                    </td>
                    {activeMatrix.columns.map((column) => {
                      const cell = row.cells?.[column.id];
                      const status = cell?.status || "extracted";
                      const active = selected?.docId === row.docId && selected?.columnId === column.id;
                      return (
                        <td key={column.id} data-label={column.label}>
                          <button
                            type="button"
                            className={`mxCell ${status}${active ? " active" : ""}`}
                            aria-label={`${row.title} ${column.label}`}
                            onClick={() => openCell(row, column)}
                          >
                            <span className="mxValue">{cellValue(cell)}</span>
                            {cell?.contractValueSource && (
                              <span className="clmSub">{valueSourceLabel(cell.contractValueSource)}</span>
                            )}
                            <span
                              className={`clmPill ${
                                status === "locked" ? "locked" : status === "approved" ? "ok" : status === "flagged" ? "high" : "neutral"
                              }`}
                            >
                              {status}
                            </span>
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {canEdit && (
            <div className="mxTools">
              <form className="clmCard" onSubmit={addColumn}>
                <div className="clmCardHead">
                  <strong>Add typed column</strong>
                </div>
                <div className="clmInlineRow">
                  <input
                    aria-label="Column label"
                    value={columnLabel}
                    onChange={(e) => setColumnLabel(e.target.value)}
                    placeholder="Column label"
                  />
                  <select aria-label="Column type" value={columnType} onChange={(e) => setColumnType(e.target.value)}>
                    {Object.entries(TYPE_LABELS).map(([value, label]) => (
                      <option key={value} value={value}>
                        {label}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label="Column prompt"
                    value={columnPrompt}
                    onChange={(e) => setColumnPrompt(e.target.value)}
                    placeholder="What to extract from each contract"
                  />
                  <button className="outline" disabled={busy || !columnLabel.trim()}>
                    Add column
                  </button>
                </div>
              </form>
              <form className="clmCard" onSubmit={saveShare}>
                <div className="clmCardHead">
                  <strong>Matrix sharing</strong>
                  <span className="clmPill neutral">{activeMatrix.visibility || "workspace"}</span>
                </div>
                <div className="clmInlineRow">
                  <select
                    aria-label="Matrix visibility"
                    value={shareVisibility}
                    onChange={(e) => setShareVisibility(e.target.value)}
                  >
                    <option value="workspace">Workspace</option>
                    <option value="private">Private</option>
                    <option value="shared">Shared with individuals</option>
                  </select>
                  <button className="outline" disabled={busy}>
                    Save sharing
                  </button>
                </div>
                {shareVisibility === "shared" && (
                  <fieldset className="mxShareList">
                    <legend>Share with</legend>
                    {accounts.length ? (
                      accounts.map((account) => (
                        <label key={account.username}>
                          <input
                            type="checkbox"
                            checked={shareWith.includes(account.username)}
                            onChange={(e) =>
                              setShareWith((prev) =>
                                e.target.checked
                                  ? [...prev, account.username]
                                  : prev.filter((name) => name !== account.username),
                              )
                            }
                          />
                          {account.name || account.username}
                          {account.username ? ` · @${account.username}` : ""}
                        </label>
                      ))
                    ) : (
                      <p className="clmSub">Add workspace accounts before sharing this matrix with named people.</p>
                    )}
                  </fieldset>
                )}
                <p className="clmSub">
                  Private matrices stay with the creator and workspace owners. Individual sharing lists named accounts.
                </p>
              </form>
            </div>
          )}
        </>
      ) : (
        <div className="clmCard">
          <p className="clmSub" style={{ margin: 0 }}>
            No matrix yet. Click <strong>Build Matrix Across Workspace</strong> to extract typed fields with verified
            character-span citations across every contract.
          </p>
        </div>
      )}

      {selectedCell && (
        <div className="mxScrim" onClick={() => setSelected(null)}>
          <div
            className="mxPopover"
            role="dialog"
            aria-modal="true"
            aria-labelledby="mxCellTitle"
            aria-label={`${selectedCell.row.title} · ${selectedCell.column.label}`}
            onClick={(event) => event.stopPropagation()}
          >
            <div className="mxPopoverHead">
              <div>
                <strong id="mxCellTitle">
                  {selectedCell.row.title} · {selectedCell.column.label}
                </strong>
                <div className="clmSub">
                  {TYPE_LABELS[selectedCell.column.type] || "Text"} · {selectedCell.cell.status}
                  {selectedCell.cell.auditedBy ? ` · ${selectedCell.cell.auditedBy}` : ""}
                </div>
              </div>
              <button type="button" className="outline" onClick={() => setSelected(null)}>
                Close
              </button>
            </div>
            <p className="mxPopoverValue">{cellValue(selectedCell.cell)}</p>
            <section>
              <h3>Cited contract passages</h3>
              {citationsOf(selectedCell.cell).length ? (
                citationsOf(selectedCell.cell).map((citation) => (
                  <blockquote key={`${citation.clauseId}-${citation.start}-${citation.end}`}>
                    {citation.quote}
                    <small>
                      {citation.clauseId} · {citation.start}–{citation.end}
                    </small>
                  </blockquote>
                ))
              ) : (
                <p className="clmSub">No verified citation for this cell. The value is unresolved until a span matches.</p>
              )}
            </section>
            <section>
              <h3>Cross-clause reasoning</h3>
              <p>{selectedCell.cell.explanation || "Reasoning is limited to verified wording in this contract."}</p>
            </section>
            {canEdit && (
              <div className="mxActions">
                <button type="button" className="outline" aria-label="Re-run" disabled={busy || locked} onClick={rerunSelected}>
                  <RefreshCw size={14} /> Re-run
                </button>
                <button
                  type="button"
                  className="outline"
                  aria-label={locked ? "Unlock" : "Lock"}
                  disabled={busy}
                  onClick={() => auditSelected(locked ? "extracted" : "locked")}
                >
                  {locked ? <Unlock size={14} /> : <Lock size={14} />} {locked ? "Unlock" : "Lock 🔒"}
                </button>
                <button type="button" className="outline" aria-label="Flag" disabled={busy} onClick={() => auditSelected("flagged")}>
                  <Flag size={14} /> Flag ⚑
                </button>
                <button type="button" className="primary" aria-label="Approve" disabled={busy} onClick={() => auditSelected("approved")}>
                  <Check size={14} /> Approve ✓
                </button>
              </div>
            )}
            {locked && <p className="clmSub">Locked cells stay unchanged on Re-run until they are unlocked.</p>}
          </div>
        </div>
      )}
    </div>
  );
}
