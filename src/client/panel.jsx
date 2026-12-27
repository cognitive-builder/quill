import { useState, useEffect, useMemo, useRef } from "react";
import {
  Sparkles,
  BookOpen,
  SlidersHorizontal,
  ChevronUp,
  ChevronDown,
  ChevronRight,
  ListFilter,
  Check,
  CheckCheck,
  X,
  PenLine,
  MessageSquarePlus,
  Send,
  RotateCcw,
  FileCheck2,
  Plus,
  ClipboardList,
  ScanText,
  ArrowUpRight,
  ShieldCheck,
  Undo2,
  BookMarked,
  ChevronsUp,
  Ellipsis,
} from "lucide-react";
import { Icon, Menu, Diff, Avatar, useDesk, reference, headingFor, shortTime, word, response } from "./ui.jsx";
import { changeSummary } from "./document-edit.jsx";
import { checkConsistency } from "../domain/consistency.js";
import { buildScopeDisclosure, checkHygiene } from "../domain/hygiene.js";
import { computePlaybookScorecard, starterMsa } from "../domain/playbook.js";
import { formatUsd, reviewFindings, riskTone, scoreDocumentRisk } from "../domain/risk.js";
import { postureLabel, reviewTriage } from "../domain/posture.js";
import { valueSourceLabel } from "./insights-data.js";
import { analyzeReturnedWord, hiddenRedlines, reviewScopeLabel, scopeSettings } from "../domain/rounds.js";
import { ReviewScope } from "./review-scope.jsx";
import { FirstPassTrace, ScopeDisclosure } from "./first-pass.jsx";
import { ProvenanceLog } from "./provenance.jsx";
import WordChat from "../word/word-chat.jsx";
import { placeholderWarnings } from "../domain/word-review.js";
import { groupRuleEdits, inspectorCounts } from "../domain/inspector.js";
import { InspectorSwitch, PlaybookInspector, PrecedentInspector } from "./inspector.jsx";
import { ApprovalChain } from "./approval-chain.jsx";
import { FamilyReviewPanel } from "./contract-family.jsx";
import MemoryCitations, { citationsForChange } from "./memory-citations.jsx";

function Comment({ item }) {
  const { doc, focus, act, selected, role, workspacePolicy } = useDesk();
  const [reply, set] = useState("");
  return (
    <section
      className={"card discussion " + (selected === item.clauseId ? "current" : "")}
      id={"card-" + item.clauseId}
      onClick={() => focus(item.clauseId, { panel: false })}
    >
      <div className="line">
        <small>{headingFor(doc, item.clauseId).text.slice(0, 44)}</small>
        <Icon
          icon={item.resolved ? RotateCcw : Check}
          disabled={role === "viewer"}
          label={item.resolved ? "Reopen" : "Resolve"}
          onClick={(e) => {
            e.stopPropagation();
            act({ type: "resolve", id: item.id }, item.resolved ? "Thread reopened" : "Thread resolved");
          }}
        />
      </div>
      <small className={"audience " + item.audience}>
        {item.audience === "external"
          ? "Counterparty eligible"
          : item.audience === "word"
            ? "Visible in Word"
            : "Internal only"}
      </small>
      {item.audience !== "external" && item.audience !== "word" && workspacePolicy?.privilegeHeadersOnInternalNotes && (
        <small className="privilegeHeader">ATTORNEY-CLIENT PRIVILEGED / WORK PRODUCT</small>
      )}
      {[item, ...item.replies].map((r, i) => (
        <div className={"reply " + (i ? "indent" : "")} key={r.id}>
          <div className="row">
            <Avatar name={r.author} />
            <b>{r.author}</b>
            <small>{shortTime(r.createdAt)}</small>
          </div>
          <p>{r.text}</p>
        </div>
      ))}
      {!item.resolved && role !== "viewer" && (
        <form
          className="row respond"
          onClick={(e) => e.stopPropagation()}
          onSubmit={async (e) => {
            e.preventDefault();
            if (await act({ type: "reply", id: item.id, text: reply })) set("");
          }}
        >
          <input
            aria-label="Reply"
            value={reply}
            maxLength={5000}
            onChange={(e) => set(e.target.value)}
            placeholder={
              item.audience === "word"
                ? "Reply in Word…"
                : item.audience === "external"
                  ? "External reply…"
                  : "Internal reply…"
            }
          />
          <Icon type="submit" label="Send reply" icon={Send} disabled={!reply.trim()} />
        </form>
      )}
    </section>
  );
}

const canDecide = (c) => !c.nativeOnly && !c.escalated && !c.conflict;
function Suggestion({ item: c, decide, active, riskItem }) {
  const { doc, focus, propose, show, role, act, reveal, setTab, filterBy, setInspector } = useDesk();
  const pending = c.status === "proposed",
    tracked = c.status === "tracked";
  const editable = role !== "viewer" && canDecide(c);
  const ref = reference(doc, c.clauseId);
  const activate = () => focus(c.clauseId, { issueId: c.id });
  const open = () => show({ type: "issue", id: c.id });
  const decision = c.conflict ? "Conflict" : c.escalated ? "Approval" : pending ? c.priority : c.status;
  const riskTier = riskItem ? (riskItem.score >= 75 ? "high" : riskItem.score >= 50 ? "med" : "low") : "";
  return (
    <section
      className={"issue " + (active ? "card current" : "compact")}
      id={"card-" + c.clauseId}
      data-issue={c.id}
    >
      {!active ? (
        <button
          className="issueSummary"
          onClick={activate}
          aria-expanded="false"
          title={changeSummary(c) ? `${c.title} · ${changeSummary(c)}` : c.title}
        >
          <span className="issueNumber">{ref}</span>
          <strong>{c.title}</strong>
          {riskItem?.acceptCandidate && <span className="acceptPill">Accept?</span>}
          {riskItem && (
            <span className={"riskScorePill " + riskTier} title={`Risk score ${riskItem.score}/100`}>
              {riskItem.score}
            </span>
          )}
          <span className={"issuePriority " + (pending ? c.priority : "")}>{decision}</span>
          <ChevronRight size={14} />
        </button>
      ) : (
        <>
          <div className="line">
            <span className="row" style={{ gap: 6 }}>
              <span className={"badge " + (pending ? c.priority : c.status)}>
                {pending && <i className={"dot " + c.priority} />}
                {decision}
                {pending && canDecide(c) ? " priority" : ""}
              </span>
              {riskItem && (
                <span className={"riskScorePill " + riskTier} title={`Clause risk score ${riskItem.score}/100`}>
                  Risk {riskItem.score}
                </span>
              )}
              {riskItem?.acceptCandidate && (
                <span className="acceptPill" title={riskItem.acceptReason || "Within Fallback 1 tolerance"}>
                  Accept?
                </span>
              )}
            </span>
            <button className="issueSource" onClick={() => reveal(c)} title="Show exact evidence">
              {ref} ·{" "}
              {headingFor(doc, c.clauseId).text.replace(/^\d+\.\s*/, "")}
              <ArrowUpRight />
            </button>
            <button className="showClause" onClick={() => reveal(c)}>
              Show
            </button>
          </div>
          <h3>
            <button className="activeIssue" onClick={activate} aria-expanded="true">
              {c.title}
            </button>
          </h3>
          {!pending && (
            <small>
              {c.appliedBy || c.author}
              {c.reviewedBy && !tracked ? " · " + c.reviewedBy : ""}
            </small>
          )}
          {c.reason && <p className="summaryReason">{c.reason}</p>}
          <MemoryCitations items={citationsForChange(doc, c)} />
          {riskItem?.whyItMatters && (
            <div className="whyItMatters">
              <b>Why it matters</b>
              <p>{riskItem.whyItMatters}</p>
              {riskItem.quote && <p className="issueQuote">Quote: “{riskItem.quote}”</p>}
              <p className="exposureAmount">
                {Number.isFinite(riskItem.exposureUsd) && riskItem.exposureUsd > 0
                  ? `Dollar exposure from stated figures: ${formatUsd(riskItem.exposureUsd)}`
                  : riskItem.exposureBasis || "Exposure is not stated."}
              </p>
            </div>
          )}
          {c.attachment?.quote && (
            <p className="summaryReason">
              Cited attachment · {c.attachment.name}: “{c.attachment.quote}”
            </p>
          )}
          {tracked &&
            doc.redlineReview?.items
              ?.filter((item) => item.changeId === c.id)
              .map((item) => (
                <p className="summaryReason" key={item.id}>
                  {item.recommendation ? `Recommend ${item.recommendation}` : "No automatic action"}
                  {item.reason ? ` · ${item.reason}` : ""}
                </p>
              ))}
          <div className="excerpt">
            <Diff before={c.before} after={c.after} brief />
          </div>
          <div className="line issueEvidence">
            <button className="why" onClick={open}>
              <BookOpen /> {c.rule ? "Rule & evidence" : "Details & history"} <ChevronRight />
            </button>
            <small>
              {c.origin === "ai" || c.source === "ai" ? "AI finding" : c.position || "Word"} · v
              {c.revision || 1}
            </small>
          </div>
          {c.nativeOnly && <p>Preserve existing markup. Decide in Word.</p>}
          {c.escalated && <p>Awaiting owner approval · {c.requestedBy}</p>}
          <div className="actions row">
            {c.conflict && (
              <button className="primary" onClick={open}>
                Compare proposals
              </button>
            )}
            {(pending || tracked) && editable && (
              <>
                <button className="primary" onClick={() => decide([c], pending ? "tracked" : "accepted")}>
                  <Check />
                  {pending ? "Track edit" : "Accept"}
                </button>
                {word && pending && (
                  <button
                    className="outline"
                    onClick={() =>
                      act(
                        {
                          type: "decide",
                          ids: [c.id],
                          status: "tracked",
                          comment: true,
                          audience: "word",
                          expectedRevision: doc.revision,
                        },
                        "Tracked edit and added comment",
                      )
                    }
                  >
                    <Check />
                    Approve and add comment
                  </button>
                )}
                <button className="outline" onClick={() => decide([c], pending ? "dismissed" : "rejected")}>
                  {pending ? "Dismiss" : "Reject"}
                </button>
                {tracked &&
                  doc.redlineReview?.items?.some((item) => item.changeId === c.id && item.recommendation === "Revise") && (
                    <button
                      className="outline"
                      onClick={async () => {
                        const next = await act(
                          {
                            type: "reviseRedline",
                            id: c.id,
                            changeId: c.id,
                            expectedRevision: doc.revision,
                          },
                          "Revision proposed",
                        );
                        if (!next) return;
                        setTab("Suggestions");
                        filterBy("All priorities");
                        focus(c.clauseId);
                      }}
                    >
                      Revise
                    </button>
                  )}
                <div className="push" />
                {pending && c.ruleId && (
                  <Icon
                    icon={RotateCcw}
                    label="Regenerate"
                    onClick={async () => {
                      const next = await act(
                        {
                          type: "run",
                          settings: { ...doc.settings, scope: c.clauseId || "", selection: null },
                          ruleId: c.ruleId,
                          expectedRevision: doc.revision,
                        },
                        "Suggestion regenerated",
                      );
                      if (!next) return;
                      setInspector?.("TASKS");
                      setTab("Suggestions");
                      filterBy("All priorities");
                      focus(c.clauseId);
                    }}
                  />
                )}
                {pending && (
                  <Icon icon={PenLine} label="Edit suggestion" onClick={() => propose(c.clauseId)} />
                )}
                <Icon
                  icon={MessageSquarePlus}
                  label="Comment on suggestion"
                  onClick={() => show({ type: "comment", clauseId: c.clauseId, reason: c.reason })}
                />
                <Icon icon={Ellipsis} label="More issue actions" onClick={open} />
              </>
            )}
            {c.escalated && role === "owner" && (
              <button className="primary" onClick={open}>
                Review request
              </button>
            )}
            {!(pending || tracked) && (
              <button className="outline" onClick={open}>
                View decision
              </button>
            )}
            {c.undo?.revision === doc.revision && role !== "viewer" && !tracked && (
              <button
                className="outline"
                onClick={() =>
                  act({ type: "undo", id: c.id, expectedRevision: doc.revision }, "Decision undone")
                }
              >
                <Undo2 />
                Undo
              </button>
            )}
          </div>
        </>
      )}
    </section>
  );
}

function PlaybookScorecard({ scorecard }) {
  const checked = (scorecard.rules || []).filter((rule) => rule.pill !== "unchecked");
  return (
    <section className="playbookScorecard" aria-label="Playbook scorecard">
      <div className="scorecardHeader">
        <h4>Playbook scorecard</h4>
      </div>
      {scorecard.rulesChecked ? (
        <>
          <p className="scorecardSummary">
            {scorecard.rulesChecked} rules checked · {scorecard.needChanges} need{" "}
            {scorecard.needChanges === 1 ? "change" : "changes"}
          </p>
          <div className="scorecardTrack" aria-hidden="true">
            {checked.map((rule) => (
              <span key={rule.ruleId} className={rule.pill === "passed" ? "passed" : "failed"} />
            ))}
          </div>
          <ul className="scorecardPills">
            {checked.map((rule) => (
              <li key={rule.ruleId}>
                <span>{rule.name}</span>
                <span className={rule.pill === "passed" ? "pillPassed" : "pillFailed"}>
                  {rule.pill === "passed" ? "Passed" : "Failed"}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className="scorecardSummary">Run a review to score this playbook.</p>
      )}
    </section>
  );
}

export function Coverage() {
  const { doc, show } = useDesk();
  const rules = doc.rules;
  const groups = [
    ["Flagged", "flagged"],
    ["Fallback acceptable", "fallback"],
    ["Pending", "pending"],
    ["Passed", "passed"],
    ["Missing", "missing"],
    ["Other", "check"],
  ]
    .map(([type, label]) => ({
      type,
      label,
      n: rules.filter((c) =>
        type === "Other"
          ? !["Flagged", "Fallback acceptable", "Pending", "Passed", "Missing"].includes(c.outcome)
          : c.outcome === type,
      ).length,
    }))
    .filter((g) => g.n);
  return (
    <button className="coverage" title="Review rule results" onClick={() => show({ type: "rules" })}>
      {rules.length ? (
        <>
          <span className="outcomeLine">
            {groups.map((g) => (
              <span key={g.type} className={g.type} style={{ flex: g.n }} />
            ))}
          </span>
          <span className="outcomeCounts">
            {groups.map((g) => (
              <span key={g.type}>
                <i className={g.type} />
                {g.n} {g.label}
              </span>
            ))}
            <ChevronRight />
          </span>
        </>
      ) : (
        <span>Run a review to check coverage</span>
      )}
    </button>
  );
}

export default function Review() {
  const {
    doc,
    show,
    tab,
    setTab,
    filter,
    filterBy,
    act,
    focus,
    reveal,
    selected,
    setDrawer,
    propose,
    role,
    highlightId,
    modal,
    toast,
    risk: deskRisk,
    workspacePolicy,
    firstPass,
    inspector = "TASKS",
    setInspector,
    openDoc,
  } = useDesk();
  const [resolved, resolve] = useState(false),
    [past, history] = useState(false);
  const list = useRef(null);
  const suggestions = doc.changes.filter((c) => c.status === "proposed");
  const tracked = doc.changes.filter((c) => c.status === "tracked");
  const threads = doc.comments.filter((c) => !c.resolved);
  const consistency = useMemo(() => checkConsistency(doc), [doc]);
  const localHygiene = useMemo(() => checkHygiene(doc), [doc]);
  const [remoteHygiene, setRemoteHygiene] = useState(null);
  useEffect(() => {
    let live = true;
    setRemoteHygiene(null);
    response(`/api/hygiene?id=${encodeURIComponent(doc.id)}`)
      .then((data) => live && setRemoteHygiene(data))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [doc.id, doc.revision]);
  const hygiene = remoteHygiene || localHygiene;
  const scopeDisclosure = doc.scopeDisclosure || remoteHygiene?.scopeDisclosure || buildScopeDisclosure(doc);
  const hidden = useMemo(() => hiddenRedlines(doc), [doc]);
  const wordReturn = useMemo(() => analyzeReturnedWord(doc), [doc]);
  const playbook = useMemo(() => doc.settings?.playbook || starterMsa(), [doc.settings?.playbook]);
  const risk = useMemo(
    () =>
      deskRisk ||
      scoreDocumentRisk(doc, {
        playbook,
        dealContext: [doc.settings?.context, doc.settings?.instructions, doc.settings?.projectInstructions]
          .filter(Boolean)
          .join("\n"),
        policy: workspacePolicy,
      }),
    [deskRisk, doc, playbook, workspacePolicy],
  );
  const { contractValueSource, contractValueUsd, contractValueCitation, uncappedCitations } = risk.dealMetrics;
  const overallTone = riskTone(risk.overallScore);
  const scorecard = useMemo(
    () => computePlaybookScorecard({ ...doc, findings: reviewFindings(doc) }, playbook),
    [doc, playbook],
  );
  const riskByChangeId = useMemo(
    () => new Map(risk.clauseScores.filter((s) => s.changeId).map((s) => [s.changeId, s])),
    [risk],
  );
  const triage = useMemo(() => reviewTriage(doc), [doc]);
  const inspectorMode = inspector || "TASKS";
  const counts = useMemo(() => inspectorCounts(doc), [doc]);
  const checksCount = consistency.summary.total + hygiene.summary.total + risk.missingClauseHints.length + uncappedCitations.length;
  const tabs = {
    Suggestions: suggestions.length + triage.acceptCount,
    Changes: tracked.length,
    Comments: threads.length,
    Checks: checksCount,
    ...(word ? { Chat: placeholderWarnings(doc).length } : {}),
  };
  const proposals = tab === "Suggestions",
    changes = tab === "Changes",
    checks = tab === "Checks",
    chat = tab === "Chat";
  const items = proposals
    ? suggestions.filter((c) => filter === "All priorities" || c.priority === filter)
    : changes
      ? past
        ? doc.changes
            .filter((c) => !["proposed", "tracked"].includes(c.status))
            .sort((a, b) => (b.timeline?.at(-1)?.revision || 0) - (a.timeline?.at(-1)?.revision || 0))
        : tracked
      : checks || chat
        ? []
        : doc.comments.filter((c) => !!c.resolved === resolved);
  const idx = items.findIndex((c) => c.id === highlightId);
  const current =
    idx !== -1
      ? idx
      : Math.max(
          0,
          items.findIndex((c) => c.clauseId === selected),
        );
  const decisions = items.filter(canDecide);
  const lastUndo = doc.changes.filter((c) => c.undo?.revision === doc.revision);
  const cycle = (direction) => {
    const next = items[current === -1 ? 0 : (current + direction + items.length) % items.length];
    if (next) focus(next.clauseId, { issueId: next.id });
  };
  const nextHigh = () => {
    const ordered = [
      ...suggestions.slice(suggestions.findIndex((c) => c.clauseId === selected) + 1),
      ...suggestions,
    ];
    const next = ordered.find((c) => c.priority === "High");
    if (!next) return toast("No high-priority suggestions.");
    filterBy("All priorities");
    setTab("Suggestions");
    focus(next.clauseId, { issueId: next.id });
  };
  useEffect(() => {
    if (modal) return;
    const key = (e) => {
      if (e.target.closest("input,textarea,select,[contenteditable]") || !e.altKey || e.ctrlKey || e.metaKey)
        return;
      const item = items[current];
      if (!item) return;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        cycle(e.key === "ArrowDown" ? 1 : -1);
      }
      if (e.code === "KeyH") {
        e.preventDefault();
        nextHigh();
      }
      if (e.code === "KeyE" && proposals && role !== "viewer") {
        e.preventDefault();
        if (canDecide(item)) propose(item.clauseId);
        else show({ type: "issue", id: item.id });
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  });
  useEffect(() => {
    const el = list.current?.querySelector(".issue.current");
    if (el && el.getBoundingClientRect().bottom > list.current.getBoundingClientRect().bottom)
      el.scrollIntoView({ block: "nearest" });
  }, [current, highlightId, tab, filter, past]);
  useEffect(() => {
    list.current.scrollTop = 0;
  }, [tab, filter, past, resolved]);
  useEffect(() => {
    history(false);
    resolve(false);
  }, [tab]);
  const decide = async (chosen, status) => {
    const qty = chosen.length;
    const next = await act(
      { type: "decide", ids: chosen.map((c) => c.id), status, expectedRevision: doc.revision },
      status === "tracked"
        ? `${qty} ${qty === 1 ? "change" : "changes"} tracked · See Changes`
        : status === "accepted"
          ? "Changes accepted"
          : proposals
            ? "Suggestion dismissed"
            : "Change rejected",
    );
    if (!next) return;
    const remaining = items.filter((c) => !chosen.includes(c));
    if (remaining.length)
      focus(remaining[Math.min(remaining.length - 1, Math.max(0, items.indexOf(chosen[0])))].clauseId);
    else if (proposals && filter !== "All priorities") filterBy("All priorities");
    else if (proposals && next.changes.some((c) => c.status === "tracked")) setTab("Changes");
    requestAnimationFrame(() => list.current?.querySelector(".activeIssue")?.focus({ preventScroll: true }));
  };
  return (
    <aside className="review">
      <div className="reviewTop">
        <div className="line">
          <h2>
            <Sparkles size={21} />
            Review
          </h2>
          <div className="row">
            <button className="briefButton" onClick={() => show({ type: "brief" })}>
              <BookMarked />
              Brief
            </button>
            <button
              className="deskSettings"
              aria-label="Review settings"
              title="Confirm party, posture and scope"
              onClick={() => show({ type: "settings" })}
            >
              <SlidersHorizontal size={16} />
              <span>Settings</span>
            </button>
            {!word && (
              <Icon className="mobile" icon={X} label="Close panel" onClick={() => setDrawer(false)} />
            )}
          </div>
        </div>
        <button className="playbook" onClick={() => show({ type: "settings" })}>
          <BookOpen size={17} />
          {doc.settings.party}
          <span className="tiny" /> {postureLabel(doc.settings.style)}
          <span className="tiny" />{" "}
          {doc.settings.scope
            ? "Selection"
            : doc.settings.reviewScopeMode === "tracked_changes"
              ? "Tracked only"
              : doc.settings.reviewScopeMode === "since_version" || doc.settings.changedOnly
                ? "Since round"
                : "Full document"}
          <ChevronRight size={14} />
        </button>
        <ReviewScope
          doc={doc}
          settings={doc.settings}
          compact
          disabled={role === "viewer"}
          apply
          onApply={async (patch) => {
            await act(
              {
                type: "run",
                settings: { ...doc.settings, ...scopeSettings(patch.reviewScopeMode, doc, patch) },
                expectedRevision: doc.revision,
              },
              reviewScopeLabel(patch),
            );
          }}
        />
        <Coverage />
      </div>
      <FamilyReviewPanel doc={doc} reveal={reveal} openDoc={openDoc} />
      <InspectorSwitch inspector={inspectorMode} setInspector={setInspector} counts={counts} />
      {inspectorMode === "TASKS" && (
      <div className="tabs">
        {Object.keys(tabs).map((t) => (
          <button key={t} className={tab === t ? "active" : ""} onClick={() => setTab(t)}>
            {t}
            <span>{tabs[t]}</span>
          </button>
        ))}
      </div>
      )}
      {inspectorMode === "TASKS" && (
      <div className="filter line">
        {proposals ? (
          <div className="row">
            <Menu
              align="left"
              title="Filter priority"
              label={
                <>
                  <ListFilter />
                  {filter}
                </>
              }
            >
              {["All priorities", "High", "Medium", "Low"].map((p) => (
                <button
                  key={p}
                  onClick={() => {
                    filterBy(p);
                    const item = suggestions.find((c) => p === "All priorities" || c.priority === p);
                    if (item) focus(item.clauseId);
                  }}
                >
                  {p}
                  {p === filter && <Check />}
                </button>
              ))}
            </Menu>
            <Icon icon={ChevronsUp} label="Next high priority (Alt+H)" onClick={nextHigh} />
          </div>
            ) : changes ? (
          <div className="row">
            <button onClick={() => history(!past)}>
              <FileCheck2 />
              {past ? "Back to pending" : "Decision history"}
            </button>
            <button
              className="outline"
              disabled={role === "viewer"}
              onClick={() =>
                act({ type: "redlines", source: "tracked", expectedRevision: doc.revision }, "Redlines summarized")
              }
            >
              <ScanText />
              Summarize redlines
            </button>
          </div>
        ) : checks ? (
          <div className="row">
            <small className="checksMeta">
              {consistency.definedTerms.length} defined terms · {consistency.checkedReferences} refs checked
            </small>
          </div>
        ) : chat ? (
          <div className="row">
            <small className="checksMeta">Cited answers from this contract. AI stays off unless enabled.</small>
          </div>
        ) : (
          <button onClick={() => resolve(!resolved)}>
            <CheckCheck />
            {resolved ? "Open threads" : "Resolved threads"}
          </button>
        )}
        {!chat && (
          <div className="row stepper">
            <span aria-live="polite">{items.length ? `${current + 1}/${items.length}` : "0/0"}</span>
            <Icon icon={ChevronUp} label="Previous" onClick={() => cycle(-1)} disabled={!items.length} />
            <Icon icon={ChevronDown} label="Next" onClick={() => cycle(1)} disabled={!items.length} />
          </div>
        )}
      </div>
      )}
      {hidden.count > 0 && (
        <div className="hiddenRedlineAlert" role="alert">
          <div>
            <strong>{hidden.title || "Hidden/Untracked Redline Alert"}</strong>
            <small>
              {hidden.count} counterparty {hidden.count === 1 ? "edit" : "edits"} changed text outside Word
              Track Changes in {hidden.returnName} ({hidden.roundName}
              {hidden.wordVersion ? ` · Word v${hidden.wordVersion}` : ""}).
              {wordReturn
                ? ` ${wordReturn.reviewScopeLabel}: ${wordReturn.changedCount} ${
                    wordReturn.changedCount === 1 ? "clause" : "clauses"
                  } changed.`
                : ""}
            </small>
          </div>
          <button className="outline" onClick={() => show({ type: "rounds" })}>
            Inspect
          </button>
        </div>
      )}
      {changes && doc.redlineReview?.source === "tracked" && (
        <div className="info">
          {doc.redlineReview.summary} Recommendations are not applied until you Accept, Reject, or Revise.
        </div>
      )}
      <div ref={list} className="cards">
        {inspectorMode === "PLAYBOOK" ? (
          <PlaybookInspector playbook={playbook} selected={selected} highlightId={highlightId} />
        ) : inspectorMode === "PRECEDENT" ? (
          <PrecedentInspector
            clauseId={selected}
            text={doc.clauses.find((clause) => clause.id === selected)?.text || ""}
          />
        ) : (
        <>
        {!chat && firstPass && firstPass.status !== "complete" && <FirstPassTrace trace={firstPass} />}
        {(checks || proposals || changes) && uncappedCitations.map((citation) => (
          <article key={citation.clauseId} className="checkCard high">
            <div className="line">
              <strong>Unlimited liability wording</strong>
              <button className="issueSource" title="Show liability wording" onClick={() => reveal(citation)}>
                {reference(doc, citation.clauseId)} <ArrowUpRight size={14} />
              </button>
            </div>
            <p>Check which party bears the risk, its scope and any exceptions. Exposure cannot be estimated.</p>
          </article>
        ))}
        {chat ? (
          <WordChat />
        ) : checks ? (
          <div className="checksPanel">
            <section className="checksSection">
              <div className="line">
                <h4>Consistency QA</h4>
                <small>
                  {consistency.summary.total
                    ? `${consistency.summary.total} to review · ${consistency.summary.autoFixable} fixable`
                    : `Clean · ${consistency.checkedReferences} refs verified`}
                </small>
              </div>
              {consistency.checkedReferences > 0 && (
                <small className="checksMeta">
                  {consistency.checkedReferences} valid cross-reference
                  {consistency.checkedReferences === 1 ? "" : "s"} checked
                </small>
              )}
              {consistency.issues.length === 0 ? (
                <div className="checkOk">
                  <ShieldCheck size={16} />
                  <span>No defined-term drift or broken cross-references detected.</span>
                </div>
              ) : (
                consistency.issues.map((issue) => (
                  <article className={"checkCard " + issue.severity} key={issue.id}>
                    <div className="line">
                      <span className={"badge " + (issue.severity === "high" ? "High" : "Medium")}>
                        {issue.kind === "term_mismatch"
                          ? "Defined term"
                          : issue.kind === "broken_cross_reference"
                            ? "Cross-ref"
                            : "Missing def"}
                      </span>
                      <button
                        className="issueSource"
                        onClick={() =>
                          focus(issue.clauseId, {
                            evidence: { start: issue.start, end: issue.end, quote: issue.quote },
                          })
                        }
                      >
                        ¶ {issue.paragraph} <ArrowUpRight />
                      </button>
                    </div>
                    <strong>{issue.title}</strong>
                    <p>{issue.reason}</p>
                    {issue.fixable && role !== "viewer" && (
                      <div className="row">
                        <button
                          className="primary"
                          onClick={async () => {
                            const next = await act(
                              {
                                type: "applyConsistencyFix",
                                issueId: issue.id,
                                expectedRevision: doc.revision,
                              },
                              "Consistency fix proposed · See Suggestions",
                            );
                            if (next) {
                              setTab("Suggestions");
                              focus(issue.fixAction.clauseId);
                            }
                          }}
                        >
                          <Check size={14} /> {issue.fixAction.label}
                        </button>
                      </div>
                    )}
                  </article>
                ))
              )}
              {(consistency.references || []).some((ref) => ref.status === "checked") && (
                <div className="checkedRefs" aria-label="Checked cross-references">
                  {(consistency.references || [])
                    .filter((ref) => ref.status === "checked")
                    .map((ref) => (
                      <button
                        key={ref.id}
                        className="checkOk checkedRef"
                        onClick={() =>
                          focus(ref.clauseId, {
                            evidence: { start: ref.start, end: ref.end, quote: ref.text },
                          })
                        }
                      >
                        <ShieldCheck size={16} />
                        <span>
                          {ref.text} · Checked
                          {ref.heading && ref.heading.length <= 42 ? ` · ${ref.heading}` : ""}
                        </span>
                      </button>
                    ))}
                </div>
              )}
            </section>

            <section className="checksSection">
              <div className="line">
                <h4>Pre-signature hygiene</h4>
                <small>{hygiene.passed ? "Ready to sign" : `${hygiene.summary.total} issue(s)`}</small>
              </div>
              {hygiene.issues.length === 0 ? (
                <div className="checkOk">
                  <ShieldCheck size={16} />
                  <span>No unfilled brackets, entity mismatches, or missing schedules found.</span>
                </div>
              ) : (
                hygiene.issues.map((issue) => (
                  <article className={"checkCard " + issue.severity} key={issue.id}>
                    <div className="line">
                      <span
                        className={
                          "badge " +
                          (issue.severity === "critical" || issue.severity === "high" ? "High" : "Medium")
                        }
                      >
                        {issue.kind === "unfilled_placeholder"
                          ? "Placeholder"
                          : issue.kind === "entity_mismatch"
                            ? "Entity drift"
                            : "Missing exhibit"}
                      </span>
                      <button
                        className="issueSource"
                        onClick={() =>
                          focus(issue.clauseId, {
                            evidence: { start: issue.start, end: issue.end, quote: issue.quote },
                          })
                        }
                      >
                        ¶ {issue.paragraph} <ArrowUpRight />
                      </button>
                    </div>
                    <strong>{issue.title}</strong>
                    <p>{issue.reason}</p>
                  </article>
                ))
              )}
            </section>

            <section className="checksSection">
              <div className="scorecardHeader">
                <h4>Playbook Scorecard &amp; Deal Risk</h4>
                <span className={overallTone !== "none" ? `riskScorePill ${overallTone}` : "clmPill neutral"}>
                  {overallTone !== "none" ? `Risk ${risk.overallScore}/100` : "Unscored"}
                </span>
              </div>
              <PlaybookScorecard scorecard={scorecard} />
              <div className="scorecardBar">
                <div className="scorecardRow" style={{ justifyContent: "space-between" }}>
                  {scorecard.evaluated ? (
                    <span>
                      <strong>{scorecard.withinPlaybook}/{scorecard.evaluated}</strong>{" "}
                      within playbook ({scorecard.passRate}%)
                    </span>
                  ) : <span>No scored playbook rules</span>}
                  {contractValueUsd == null ? <span>Value unknown</span> : (
                    <span>
                      {valueSourceLabel(contractValueSource)} value: <strong>${contractValueUsd.toLocaleString("en-US")}</strong>
                      {contractValueCitation && (
                        <button className="issueSource" aria-label="Show value source" onClick={() => reveal(contractValueCitation)}>
                          <ArrowUpRight size={14} />
                        </button>
                      )}
                    </span>
                  )}
                </div>
                {scorecard.evaluated > 0 && (
                  <div className="clmBarTrack" aria-label="Playbook adherence">
                    <div
                      className={
                        "clmBarFill " +
                        (scorecard.passRate >= 80 ? "emerald" : scorecard.passRate >= 50 ? "amber" : "rose")
                      }
                      style={{ width: `${scorecard.passRate}%` }}
                    />
                  </div>
                )}
                {triage.acceptCount > 0 && (
                  <div className="scorecardRow">
                    <span className="acceptPill">{triage.acceptCount} Accept? candidate{triage.acceptCount === 1 ? "" : "s"}</span>
                  </div>
                )}
                {triage.matchedCount > 0 && (
                  <details className="matchedPlaybook">
                    <summary>
                      {triage.matchedCount} clause{triage.matchedCount === 1 ? "" : "s"}{" "}
                      {triage.matchedCount === 1 ? "matches" : "match"} the playbook
                    </summary>
                    <ul>
                      {triage.matched.map((finding) => (
                        <li key={finding.id || `${finding.ruleId}-${finding.clauseId}`}>
                          {finding.title} · {reference(doc, finding.clauseId)}
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                {risk.escalateEarly && (
                  <p className="scopeMissing">
                    Escalate early
                    {workspacePolicy
                      ? ` · risk ${workspacePolicy.earlyEscalationRiskScore}+ and value over $${Number(workspacePolicy.earlyEscalationValueUsd).toLocaleString("en-US")}`
                      : ""}
                    . Review the flagged language.
                  </p>
                )}
              </div>
              {risk.missingClauseHints.map((hint) => (
                <article className="checkCard high" key={hint.id}>
                  <div className="line">
                    <span className="badge High">Missing clause</span>
                    <small>{hint.priority}</small>
                  </div>
                  <strong>{hint.title}</strong>
                  <p>{hint.reason}</p>
                  {hint.proposedInsert && (
                    <div className="proposedInsert">
                      <b>Proposed insert</b>
                      <div className="quote">{hint.proposedInsert}</div>
                    </div>
                  )}
                  {role !== "viewer" && hint.proposedInsert && (
                    <button
                      className="primary"
                      onClick={async () => {
                        const next = await act(
                          { type: "insertMissing", hintId: hint.id, expectedRevision: doc.revision },
                          "Insertion proposed",
                        );
                        if (!next) return;
                        const inserted = next.changes.find(
                          (change) => change.status === "proposed" && change.before === "" && change.reason === hint.reason,
                        );
                        setTab("Suggestions");
                        filterBy("All priorities");
                        if (inserted) focus(inserted.clauseId, { issueId: inserted.id });
                      }}
                    >
                      Propose insert
                    </button>
                  )}
                </article>
              ))}
            </section>

            <ScopeDisclosure doc={doc} disclosure={scopeDisclosure} reveal={reveal} />
            <ProvenanceLog doc={doc} reveal={reveal} />
          </div>
        ) : (
          <>
            {proposals && triage.acceptCount > 0 && (
              <section className="acceptTriage" aria-label="Accept? triage">
                {triage.accept.map((finding) => (
                  <article className="acceptCard" key={finding.id || `${finding.ruleId}-${finding.clauseId}`}>
                    <div className="line">
                      <span className="acceptPill">Accept?</span>
                      <button
                        className="issueSource"
                        onClick={() => reveal(finding)}
                        title="Show exact evidence"
                      >
                        {reference(doc, finding.clauseId)} <ArrowUpRight size={14} />
                      </button>
                    </div>
                    <strong>{finding.title}</strong>
                    <p>{finding.reason}</p>
                    {role !== "viewer" && finding.after && finding.after !== finding.before && (
                      <button className="outline" onClick={() => propose(finding.clauseId)}>
                        Propose Standard
                      </button>
                    )}
                  </article>
                ))}
              </section>
            )}
            {tab === "Comments"
              ? items.map((c) => <Comment key={c.id} item={c} />)
              : groupRuleEdits(items).map((group) => {
                  const cards = group.changes.map((c) => (
                    <Suggestion
                      key={c.id}
                      item={c}
                      active={items.indexOf(c) === current}
                      decide={decide}
                      riskItem={riskByChangeId.get(c.id)}
                    />
                  ));
                  if (!group.multi) return cards;
                  return (
                    <section className="ruleEditCard" key={group.key} aria-label={group.label}>
                      <div className="ruleEditHead">
                        <strong>
                          {(doc.settings?.playbook?.rules || []).find((rule) => rule.id === group.ruleId)?.name ||
                            group.title}
                        </strong>
                        <span>{group.label}</span>
                      </div>
                      {cards}
                    </section>
                  );
                })}
            {proposals && triage.matchedCount > 0 && (
              <details className="matchedPlaybook">
                <summary>
                  {triage.matchedCount} clause{triage.matchedCount === 1 ? "" : "s"}{" "}
                  {triage.matchedCount === 1 ? "matches" : "match"} the playbook
                </summary>
                <ul>
                  {triage.matched.map((finding) => (
                    <li key={finding.id || `${finding.ruleId}-${finding.clauseId}`}>
                      <button className="issueSource" onClick={() => reveal(finding)}>
                        {finding.title} · {reference(doc, finding.clauseId)}
                      </button>
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {!items.length && !(proposals && (triage.acceptCount || triage.matchedCount)) && (
              <div className="empty">
                <ShieldCheck size={30} />
                <h3>
                  {proposals
                    ? "No open suggestions"
                    : changes
                      ? past
                        ? "No decisions yet"
                        : "No pending changes"
                      : resolved
                        ? "No resolved comments"
                        : "No open comments"}
                </h3>
                {proposals && (
                  <>
                    <p>Check your playbook or propose wording in any paragraph.</p>
                    <button className="outline" onClick={() => show({ type: "settings" })}>
                      Review document
                    </button>
                  </>
                )}
              </div>
            )}
          </>
        )}
        {!checks && !chat && (
          <>
            <ScopeDisclosure doc={doc} disclosure={scopeDisclosure} reveal={reveal} />
            <ProvenanceLog doc={doc} reveal={reveal} />
          </>
        )}
        </>
        )}
        <ApprovalChain compact />
      </div>
      {lastUndo.length > 0 && role !== "viewer" && (
        <div className="undoBar line">
          <small>
            {doc.versions.at(-1).label} · {doc.versions.at(-1).author}
          </small>
          <button
            onClick={async () => {
              const restored = await act(
                { type: "undo", id: lastUndo[0].id, all: true, expectedRevision: doc.revision },
                "Decision restored",
              );
              if (restored) {
                const c = restored.changes.find((v) => v.id === lastUndo[0].id);
                setTab(c.status === "proposed" ? "Suggestions" : "Changes");
                history(false);
                focus(c.clauseId, { issueId: c.id });
                requestAnimationFrame(() =>
                  list.current?.querySelector(".activeIssue")?.focus({ preventScroll: true }),
                );
              }
            }}
          >
            <Undo2 /> Undo
          </button>
        </div>
      )}
      <footer>
        {inspectorMode !== "TASKS" ? (
          <button className="outline" onClick={() => setInspector("TASKS")}>
            Back to tasks
          </button>
        ) : role === "viewer" ? (
          <button className="outline" onClick={() => show({ type: "rules" })}>
            Read-only · Check rules
          </button>
        ) : (
          <>
            {proposals ? (
              <>
                <button className="outline" onClick={() => show({ type: "rules" })}>
                  <ClipboardList />
                  Rules
                </button>
                {word && (
                  <button className="outline" disabled={!decisions.length} onClick={() => show({ type: "batch" })}>
                    Review batch
                  </button>
                )}
                <button
                  className="primary"
                  disabled={!decisions.length}
                  onClick={() => decide(decisions, "tracked")}
                >
                  <CheckCheck />
                  Track {decisions.length} {filter !== "All priorities" ? "filtered " : ""}
                  {decisions.length === 1 ? "edit" : "edits"}
                </button>
              </>
            ) : chat ? (
              <button className="outline" onClick={() => setTab("Suggestions")}>
                Back to suggestions
              </button>
            ) : changes ? (
              <>
                <button className="outline" onClick={() => propose(selected)}>
                  <Plus />
                  Propose
                </button>
                <button
                  className="primary"
                  disabled={!decisions.length || past}
                  onClick={() => decide(decisions, "accepted")}
                >
                  <CheckCheck />
                  Accept all ({tracked.filter(canDecide).length})
                </button>
              </>
            ) : (
              <button
                className="primary"
                onClick={() => {
                  resolve(false);
                  show({ type: "comment", clauseId: selected });
                }}
              >
                <Plus />
                New comment
              </button>
            )}
          </>
        )}
      </footer>
    </aside>
  );
}
