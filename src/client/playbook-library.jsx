import { useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpen, ChevronRight, Download, FileUp } from "lucide-react";
import { response, useDesk } from "./ui.jsx";
import { PRIVILEGE_HEADER } from "../domain/privilege.js";
import { reviewMatter } from "./navigation.js";
import { defaults } from "../domain/review.js";
import { approverLabel, LADDER_RUNGS } from "../domain/playbook.js";
import {
  exportPlaybookDocx,
  exportPlaybookJson,
  KIND_LABELS,
  LIBRARY_SCOPES,
  PAPER_LABELS,
  playbookVisibleInScope,
  SOURCE_KIND_LABELS,
} from "../domain/playbook-import.js";

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function download(filename, blob) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

function approvedLabel(book) {
  if (book.starter) return "Starter template";
  if (!book.approvedAt && !book.createdAt) return "Not saved yet";
  return new Date(book.approvedAt || book.createdAt).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
    timeZone: "America/New_York",
  });
}

async function uploadBody(file) {
  if (!/\.(txt|docx|json)$/i.test(file.name)) throw Error("Choose a TXT, DOCX, or JSON playbook file.");
  if (file.size > (/\.txt$|\.json$/i.test(file.name) ? 200000 : 20 * 1024 * 1024)) throw Error("Choose a smaller file.");
  const name = file.name.replace(/\.(txt|docx|json)$/i, "");
  if (/\.json$/i.test(file.name)) return { name, json: JSON.parse(await file.text()) };
  if (/\.txt$/i.test(file.name)) return { name, text: await file.text() };
  return { name, dataBase64: toBase64(await file.arrayBuffer()) };
}

export async function importPlaybookFile(file) {
  return response("/api/playbooks/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(await uploadBody(file)),
  });
}

export function PlaybookBadges({ book }) {
  return (
    <span className="wsBadges">
      <span className="wsBadge">{book.paperLabel || PAPER_LABELS[book.paper] || PAPER_LABELS.third_party}</span>
      <span className="wsBadge">{book.kindLabel || KIND_LABELS[book.kind] || "Custom"}</span>
      <span className="wsBadge">{book.owner || book.author || "Workspace"}</span>
      <span className="wsBadge">{(book.visibility || book.playbook?.visibility) === "private" ? "Private" : "Shared"}</span>
      <span className="wsBadge">Approved {approvedLabel(book)}</span>
      {book.sourceKind && book.sourceKind !== "authored" ? (
        <span className="wsBadge">{SOURCE_KIND_LABELS[book.sourceKind] || book.sourceKind}</span>
      ) : null}
    </span>
  );
}

export function Playbooks() {
  const { route, doc, show, navigate, setPlaybookDraft, lastReviewId, role, name, username, workspacePolicy } = useDesk();
  const privilegeOn = Boolean(workspacePolicy?.privilegeHeadersOnInternalNotes);
  const deskId = reviewMatter(route, lastReviewId);
  const file = useRef(null);
  const [scope, setScope] = useState("all");
  const [books, setBooks] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState("");
  const [draft, setDraft] = useState(null);
  const [draftName, setDraftName] = useState("");
  const [paper, setPaper] = useState("third_party");
  const [visibility, setVisibility] = useState("shared");
  const load = () =>
    response("/api/playbooks")
      .then((list) => {
        setBooks(list);
        setError("");
      })
      .catch((err) => setError(err.message));
  useEffect(() => {
    load();
  }, []);
  if (!books) {
    return error ? (
      <div role="alert">
        {error}{" "}
        <button className="outline" onClick={load}>
          Try again
        </button>
      </div>
    ) : (
      <p role="status">Loading workspace…</p>
    );
  }
  const visible = books.filter((book) => playbookVisibleInScope(book, scope, name, username));
  const starters = books.filter((item) => item.starter);
  const book =
    visible.find((item) => item.id === (route.book || doc.settings.playbookId)) ||
    (scope === "private" ? starters.find((item) => item.id === route.book) : null) ||
    visible[0] ||
    null;
  const importFile = async (event) => {
    const input = event.target.files[0];
    if (!input) return;
    event.target.value = "";
    setBusy("Importing playbook");
    setError("");
    try {
      const next = await importPlaybookFile(input);
      setDraft(next);
      setDraftName(next.name || "Imported playbook");
      setPaper(next.paper || "third_party");
      setVisibility(next.visibility || "shared");
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  };
  const reviewInDesk = () => {
    if (!draft) return;
    setPlaybookDraft({ ...draft, name: draftName, paper, visibility, draft: true });
    navigate("review", deskId ? { id: deskId } : {});
    show({ type: "settings", book: { name: draftName, playbook: draft } });
  };
  const saveDraft = async () => {
    if (!draft) return;
    setBusy("Saving playbook");
    setError("");
    try {
      const matterId = deskId || doc.id || "sample";
      const current = await response("/api/doc?id=" + encodeURIComponent(matterId));
      const saved = await response("/api/action?id=" + encodeURIComponent(matterId), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          author: name,
          action: {
            type: "policy",
            expectedRevision: current.revision,
            name: draftName.trim(),
            settings: {
              ...defaults,
              playbook: {
                name: draftName.trim(),
                kind: draft.kind || "custom",
                paper,
                visibility,
                sourceKind: draft.sourceKind,
                rules: draft.rules,
              },
            },
          },
        }),
      });
      const policy = saved.policies.at(-1);
      setDraft(null);
      await load();
      navigate("playbooks", { book: policy.id });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  };
  const exportJson = () => {
    const payload = exportPlaybookJson(book.playbook, {
      owner: book.owner,
      approvedAt: book.approvedAt,
      privilegeHeader: privilegeOn,
    });
    download(`${book.name.replace(/\s+/g, "_")}.json`, new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" }));
  };
  const exportDocx = async () => {
    const bytes = await exportPlaybookDocx(book.playbook, { privilegeHeader: privilegeOn });
    download(
      `${book.name.replace(/\s+/g, "_")}.docx`,
      new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document" }),
    );
  };
  return (
    <div className="wsBooksWrap">
      <div className="wsLibraryBar">
        <div className="wsScopeTabs" role="tablist" aria-label="Playbook library">
          {LIBRARY_SCOPES.map(([id, label]) => (
            <button key={id} role="tab" aria-selected={scope === id} onClick={() => setScope(id)}>
              {label}
            </button>
          ))}
        </div>
        {role === "owner" && (
          <div className="wsLibraryActions">
            <input hidden type="file" accept=".txt,.docx,.json" ref={file} onChange={importFile} />
            <button className="outline" disabled={!!busy} onClick={() => file.current.click()}>
              <FileUp /> Import playbook
            </button>
          </div>
        )}
      </div>
      <p className="wsEmpty">
        Import a Word playbook, annotated template, or gold-standard agreement. Extraction is deterministic and works
        with AI off. Review the ladder rules before saving. Off-standard percentages come only from workspace history.
      </p>
      {error && (
        <p className="wsEmpty" role="alert">
          {error}
        </p>
      )}
      {busy && <p role="status">{busy}…</p>}
      {draft && (
        <section className="wsCard wsImportReview" aria-label="Imported playbook review">
          <div className="wsCardHead">
            <h2>Owner review · {draft.sourceLabel || "Imported playbook"}</h2>
          </div>
          <p>
            {draft.review?.extracted || draft.rules.length} rules extracted. {draft.review?.note}
          </p>
          <label>
            Playbook name
            <input maxLength={100} value={draftName} onChange={(e) => setDraftName(e.target.value)} />
          </label>
          <label>
            Paper
            <select aria-label="Paper type" value={paper} onChange={(e) => setPaper(e.target.value)}>
              <option value="third_party">Third-Party Paper</option>
              <option value="our_paper">Our Paper</option>
            </select>
          </label>
          <label>
            Library
            <select aria-label="Playbook visibility" value={visibility} onChange={(e) => setVisibility(e.target.value)}>
              <option value="shared">Shared</option>
              <option value="private">Private</option>
            </select>
          </label>
          <ol className="wsImportRules">
            {draft.rules.map((rule) => (
              <li key={rule.id}>
                <b>{rule.name}</b>
                <small>Standard: {rule.preferred || rule.ladder?.standard?.modelWording || "—"}</small>
                <small>Fallback 1: {rule.fallback || rule.ladder?.fallback_1?.modelWording || "—"}</small>
                <small>Walk-away: {(rule.unacceptable || []).join("; ") || "—"}</small>
              </li>
            ))}
          </ol>
          {role === "owner" && (
            <div className="wsLibraryActions">
              <button className="primary" disabled={!draftName.trim() || !!busy} onClick={saveDraft}>
                Save playbook version
              </button>
              <button className="outline" disabled={!!busy} onClick={reviewInDesk}>
                Review in Review Desk
              </button>
              <button disabled={!!busy} onClick={() => setDraft(null)}>
                Discard draft
              </button>
            </div>
          )}
        </section>
      )}
      <div className="wsBooks">
        <section className="wsCard">
          {visible.map((item) => (
            <button
              key={item.id}
              className="wsRow"
              aria-pressed={item === book}
              onClick={() => navigate("playbooks", { book: item.id })}
            >
              <BookOpen />
              <span className="wsText">
                <b>{item.name}</b>
                <small>
                  v{item.version} · {item.playbook.rules.length} rules
                </small>
                <PlaybookBadges book={item} />
              </span>
              <ChevronRight />
            </button>
          ))}
          {!visible.length && <p className="wsEmpty">No playbooks in this library view.</p>}
          {scope === "private" && (
            <div className="wsStarterKeep" aria-label="Starter templates">
              <b>Starter templates</b>
              <p className="wsEmpty">Starter templates stay shared.</p>
              {starters.map((item) => (
                <button
                  key={item.id}
                  className="wsRow"
                  aria-pressed={item === book}
                  onClick={() => navigate("playbooks", { book: item.id })}
                >
                  <BookOpen />
                  <span className="wsText">
                    <b>{item.name}</b>
                    <small>
                      v{item.version} · {item.playbook.rules.length} rules
                    </small>
                    <PlaybookBadges book={item} />
                  </span>
                  <ChevronRight />
                </button>
              ))}
              {!starters.length && <p className="wsEmpty">No starter templates in this workspace.</p>}
            </div>
          )}
        </section>
        {book && (
          <section className="wsCard">
            <div className="wsCardHead">
              <h2>{book.name}</h2>
              <button
                onClick={() => {
                  setPlaybookDraft(null);
                  navigate("review", deskId ? { id: deskId } : {});
                  show({ type: "settings", book });
                }}
              >
                Use in Review Desk <ArrowRight />
              </button>
            </div>
            <PlaybookBadges book={book} />
            <div className="wsLibraryActions">
              <button className="outline" onClick={exportJson}>
                <Download /> Export JSON
              </button>
              <button className="outline" onClick={exportDocx}>
                <Download /> Export DOCX
              </button>
            </div>
            {privilegeOn && (
              <p className="wsPrivilege" role="note">
                {PRIVILEGE_HEADER}
              </p>
            )}
            {role === "owner" && !book.starter && (
              <label className="wsVisibility">
                Library
                <select
                  aria-label="Saved playbook visibility"
                  value={book.visibility || "shared"}
                  disabled={!!busy}
                  onChange={async (event) => {
                    setBusy("Updating playbook access");
                    setError("");
                    try {
                      await response("/api/playbooks", {
                        method: "POST",
                        headers: { "Content-Type": "application/json" },
                        body: JSON.stringify({ id: book.id, visibility: event.target.value }),
                      });
                      await load();
                    } catch (err) {
                      setError(err.message);
                    } finally {
                      setBusy("");
                    }
                  }}
                >
                  <option value="shared">Shared</option>
                  <option value="private">Private</option>
                </select>
              </label>
            )}
            <p className="wsEmpty">
              {deskId && doc.id === deskId ? `Current contract: ${doc.title}` : "Choose a contract in Review Desk to apply this playbook."}
            </p>
            {(book.changelog || []).filter((item) => item.summary).length > 0 && (
              <section className="wsChangelog" aria-label="Playbook changelog">
                <b>Changelog</b>
                <ol>
                  {(book.changelog || []).filter((item) => item.summary).map((item) => (
                    <li key={item.version}>
                      <strong>{item.label || `New in v${item.version}`}</strong>
                      <span>{item.summary}</span>
                    </li>
                  ))}
                </ol>
              </section>
            )}
            {book.playbook.rules.map((rule) => {
              const history = book.history?.rules?.[rule.id];
              return (
                <details className="wsRule" key={rule.id}>
                  <summary>
                    {rule.name}
                    <small>{rule.priority}</small>
                  </summary>
                  <p>{rule.instruction}</p>
                  <ol className="wsLadder" aria-label={`${rule.name} fallback ladder`}>
                    {LADDER_RUNGS.map((key) => {
                      const rung = rule.ladder?.[key];
                      if (!rung) return null;
                      return (
                        <li key={key} className={`wsRung wsRung-${key}`}>
                          <b>{rung.label}</b>
                          <span>{rung.guidance}</span>
                          {rung.modelWording ? <small>Approved wording: {rung.modelWording}</small> : null}
                          <small>Approver: {approverLabel(rung.approverRole, rung.approverName)}</small>
                          {rung.extraApprover && (
                            <small>
                              Extra approver: {approverLabel(rung.extraApprover.approverRole)} · {rung.extraApprover.reason}
                            </small>
                          )}
                        </li>
                      );
                    })}
                  </ol>
                  {(rule.conditionalApprovers || []).length > 0 && (
                    <ul className="wsApprovers">
                      {rule.conditionalApprovers.map((item) => (
                        <li key={`${item.approverRole}:${item.when}`}>
                          Extra approver: {approverLabel(item.approverRole)} · {item.reason}
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="wsHistory">
                    {history?.hasHistory
                      ? `Off standard in ${history.offStandard} of ${history.papersReviewed} papers (${history.offStandardPct}%). Last ${book.history.windowDays} days: Standard ${history.landing90.standard} · Fallback 1 ${history.landing90.fallback_1} · Fallback 2 ${history.landing90.fallback_2} · Walk-away ${history.landing90.walk_away}. Open papers with this issue: ${history.openPapers}.`
                      : "No workspace history yet."}
                  </p>
                  {rule.escalation && <small>{rule.escalation}</small>}
                </details>
              );
            })}
          </section>
        )}
      </div>
    </div>
  );
}
