import { useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowUpRight,
  BookOpen,
  Check,
  FileDiff,
  FileText,
  Paperclip,
  ScanText,
  Search,
  Sparkles,
} from "lucide-react";
import { Choice, Modal, response, shortTime, useDesk, word } from "./ui.jsx";
import { defaults, analyze, parseInstructions, ruleNames } from "./review.js";
import { readDocx } from "./docx.js";
import { answerQuestion, buildBrief, detectParties } from "./brief.js";
import "./guidance.css";

const stance = { Light: "Light", Market: "Balanced", Firm: "Firm" };
const roles = ["Client", "Provider"];
const nameKey = (party) => (party === "Client" ? "clientName" : "providerName");

function Instructions({ settings, update, busy, read, aiOn }) {
  const file = useRef(null);
  const { recognized, ignored } = parseInstructions(settings);
  const attach = async (event) => {
    const input = event.target.files[0];
    if (!input) return;
    event.target.value = "";
    await read("Reading context", async () => {
      if (!/\.(txt|docx)$/i.test(input.name)) throw Error("Choose a TXT or DOCX file.");
      const txt = /\.txt$/i.test(input.name);
      if (input.size > (txt ? 200000 : 20 * 1024 * 1024)) throw Error("Choose a smaller file.");
      const context = txt
        ? await input.text()
        : (await readDocx(await input.arrayBuffer(), input.name)).clauses.map((c) => c.text).join("\n");
      if (!context.trim()) throw Error("No text found in this file.");
      if (context.length > 50000) throw Error("Context must be 50,000 characters or less.");
      update({ context, contextName: input.name });
    });
  };
  return (
    <div className="guideStack">
      <label>
        Instructions
        <textarea
          rows={2}
          placeholder={"Net 45\nbusiness days => calendar days"}
          maxLength={5000}
          value={settings.instructions}
          onChange={(e) => update({ instructions: e.target.value })}
        />
        <small>
          One instruction per line. Use “Net 45” or “old text =&gt; new text” for exact replacements.
          {aiOn ? " Other lines are sent to the cited assistant." : ""}
        </small>
      </label>
      <input hidden type="file" accept=".txt,.docx" ref={file} onChange={attach} />
      <div className="guideActions">
        <button className="blueText" disabled={busy} onClick={() => file.current.click()}>
          <Paperclip /> {settings.contextName ? "Replace context" : "Attach context · TXT or DOCX"}
        </button>
        {settings.contextName && (
          <button onClick={() => update({ context: "", contextName: "" })}>Remove</button>
        )}
      </div>
      {settings.contextName && (
        <details>
          <summary>
            {settings.contextName} · {settings.context.length.toLocaleString()} characters
          </summary>
          <div className="guideQuote">{settings.context}</div>
        </details>
      )}
      {(settings.context || settings.instructions) && (
        <div className="guidePreview" aria-live="polite">
          <b>Recognized · {recognized.length}</b>
          {recognized.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
          <b className="guideWarning">
            {aiOn ? "Sent to assistant" : "Ignored"} · {ignored.length}
          </b>
          {ignored.map((line, i) => (
            <div key={i}>{line}</div>
          ))}
        </div>
      )}
      <small>
        {aiOn
          ? "Recognized shortcuts still apply. Other lines go to the cited assistant. Instructions and attached text are shared with document reviewers."
          : "Only recognized lines affect the review. Instructions and attached text are shared with document reviewers."}
      </small>
    </div>
  );
}

// Document names, attachments and selected text must not leak into a reusable
// workspace policy. Apply only the shared settings when switching versions.
function policySettings(settings) {
  const {
    scope,
    selection,
    contextName,
    context,
    providerName,
    clientName,
    policyId,
    policyVersion,
    ...shared
  } = settings;
  return shared;
}

function Policy({ settings, update, ruleId, setRule, busy, perform, confirm, onSave }) {
  const { doc, role, send } = useDesk();
  const [policies, setPolicies] = useState(doc.policies || []);
  const [error, setError] = useState("");
  const [name, setName] = useState("");
  const [edit, setEdit] = useState(ruleId);
  const [saved, setSaved] = useState("");
  const selected = policies.find((p) => p.id === settings.policyId);
  useEffect(() => {
    let active = true;
    response("/api/policies")
      .then((list) => {
        if (active) setPolicies((old) => [...list, ...old.filter((p) => !list.some((v) => v.id === p.id))]);
      })
      .catch(() => {
        if (active) setError("Workspace versions unavailable. Showing this document’s policies only.");
      });
    return () => {
      active = false;
    };
  }, []);
  const apply = (id) => {
    const policy = policies.find((p) => p.id === id);
    setSaved("");
    setName(policy?.name || "");
    if (!policy) return update({ policyId: undefined, policyVersion: undefined });
    confirm(false);
    update({
      ...policySettings({ ...defaults, approvalRouting: "manual", ...policy.settings }),
      policyId: id,
      policyVersion: policy.version,
    });
  };
  const save = () =>
    perform("Saving policy", async () => {
      const next = await send({ type: "policy", name: name.trim(), settings: policySettings(settings) });
      const policy = next.policies.at(-1);
      onSave(next);
      setPolicies((list) => [...list.filter((p) => p.id !== policy.id), policy]);
      update({ policyId: policy.id, policyVersion: policy.version });
      setSaved(`Saved ${policy.name} · v${policy.version}`);
    });
  const item = { enabled: true, preferred: "", fallback: "", escalation: "", ...settings.overrides?.[edit] };
  const change = (field) => update({ overrides: { ...settings.overrides, [edit]: { ...item, ...field } } });
  return (
    <details className="guideSection" open={ruleId ? true : undefined}>
      <summary>
        <BookOpen /> Policy, rules &amp; approvals{selected && ` · ${selected.name} v${selected.version}`}
      </summary>
      <div className="guideStack">
        {error && <small role="alert">{error}</small>}
        <label>
          Workspace policy
          <select value={settings.policyId || ""} onChange={(e) => apply(e.target.value)}>
            <option value="">Custom settings</option>
            {policies.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name} · v{p.version}
              </option>
            ))}
          </select>
          {selected && (
            <small>
              {selected.author} · {shortTime(selected.createdAt)} · Changes create custom settings.
            </small>
          )}
        </label>
        <label>
          Rules to run
          <select
            value={ruleId}
            onChange={(e) => {
              setRule(e.target.value);
              if (e.target.value) setEdit(e.target.value);
            }}
          >
            <option value="">All enabled rules</option>
            {Object.entries(ruleNames).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Customize a rule
          <select value={edit} onChange={(e) => setEdit(e.target.value)}>
            <option value="">Choose a rule…</option>
            {Object.entries(ruleNames).map(([id, label]) => (
              <option key={id} value={id}>
                {label}
                {settings.overrides?.[id] && " · customized"}
              </option>
            ))}
          </select>
        </label>
        {edit && (
          <div className="guideStack guideInset">
            <label className="guideCheck">
              <input
                type="checkbox"
                checked={item.enabled}
                onChange={(e) => change({ enabled: e.target.checked })}
              />
              Enable {ruleNames[edit]}
            </label>
            <small>Enter literal replacement wording. Leave blank to keep the playbook position.</small>
            {["preferred", "fallback", "escalation"].map((key, i) => (
              <label key={key}>
                {["Preferred wording", "Fallback wording", "Escalation guidance"][i]}
                <textarea
                  rows={2}
                  maxLength={key === "escalation" ? 1000 : 2000}
                  value={item[key]}
                  disabled={!item.enabled}
                  onChange={(e) => change({ [key]: e.target.value })}
                />
              </label>
            ))}
            <button
              className="outline"
              onClick={() => {
                const overrides = { ...settings.overrides };
                delete overrides[edit];
                update({ overrides });
              }}
            >
              Reset this rule
            </button>
          </div>
        )}
        <label>
          Approval routing
          <select
            value={settings.approvalRouting || "manual"}
            onChange={(e) => update({ approvalRouting: e.target.value })}
          >
            <option value="manual">Request approval manually</option>
            <option value="high">Send high priority to owner</option>
            <option value="all">Send all new suggestions to owner</option>
          </select>
          <small>
            Routed suggestions wait for owner approval before anyone can apply them. No email is sent.
          </small>
        </label>
        {role === "owner" ? (
          <>
            <label>
              Policy name
              <input
                maxLength={80}
                value={name}
                placeholder="e.g. Client services"
                onChange={(e) => setName(e.target.value)}
              />
              <small>
                Shares settings and instructions workspace-wide. Names, selection and attachments stay with
                this document. Reuse a name to append a version.
              </small>
            </label>
            <button className="outline" disabled={!name.trim() || busy} onClick={save}>
              Save policy version
            </button>
            {saved && <small role="status">{saved}</small>}
          </>
        ) : (
          <small>Only owners can save workspace policies.</small>
        )}
      </div>
    </details>
  );
}

export function Settings() {
  const {
    doc,
    role,
    modal,
    selection,
    wordSelection,
    captureSelection,
    selectedClause,
    send,
    show,
    close,
    setTab,
    filterBy,
    focus,
    toast,
    setDrawer,
  } = useDesk();
  const names = useMemo(() => detectParties(doc), [doc]);
  const [s, set] = useState(() => ({
    ...defaults,
    ...doc.settings,
    clientName: doc.settings.clientName || names.clientName,
    providerName: doc.settings.providerName || names.providerName,
    changedOnly: Boolean(doc.rounds?.at(-1)?.returns?.length),
  }));
  const [confirmed, confirm] = useState(false);
  const [ruleId, setRule] = useState(modal.ruleId || "");
  const [range, setRange] = useState(modal.selection || selection || wordSelection || s.selection);
  const [partial, setPartial] = useState(Boolean(modal.selection || s.scope));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [ai, setAi] = useState({ enabled: false, provider: "none" });
  const confirmation = useRef(null);
  useEffect(() => {
    let active = true;
    response("/api/ai")
      .then((status) => {
        if (active) setAi(status);
      })
      .catch(() => {
        if (active) setAi({ enabled: false, provider: "none" });
      });
    return () => {
      active = false;
    };
  }, []);
  const valid =
    range?.revision === doc.revision &&
    range?.quote?.trim() &&
    doc.clauses.find((c) => c.id === range.clauseId)?.text.slice(range.start, range.end) === range.quote;
  const update = (patch) => {
    setError("");
    set((prev) => {
      const detach = Object.keys(policySettings(patch)).length && !patch.policyId;
      return { ...prev, ...(detach ? { policyId: undefined, policyVersion: undefined } : {}), ...patch };
    });
  };
  const settings = useMemo(
    () => ({
      ...s,
      scope: partial && valid ? range.clauseId : "",
      selection: partial && valid ? range : null,
    }),
    [s, partial, valid, range],
  );
  const rules = useMemo(
    () => (partial && !valid ? [] : analyze(doc, settings).filter((r) => !ruleId || r.ruleId === ruleId)),
    [doc, settings, ruleId, partial, valid],
  );
  const perform = async (label, action) => {
    setError("");
    setBusy(label);
    try {
      await action();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  };
  const capture = () =>
    perform("Reading selection", async () => {
      const next = await captureSelection();
      if (!next) throw Error("Select text within one paragraph, then check the selection again.");
      setRange(next);
    });
  const disabledRule = ruleId && s.overrides?.[ruleId]?.enabled === false;
  const run = () =>
    perform("Running review", async () => {
      const next = await send({ type: "run", settings, ...(ruleId && { ruleId }) });
      const flagged = next.rules.filter(
        (r) =>
          r.outcome === "Flagged" &&
          (!ruleId || r.ruleId === ruleId) &&
          (!partial || r.clauseId === range.clauseId),
      );
      setTab("Suggestions");
      filterBy("All priorities");
      if (!flagged.length) return show({ type: "rules" });
      close();
      setDrawer(true);
      focus(flagged[0].clauseId, { issueId: flagged[0].changeId });
      const aiCount = flagged.filter((r) => r.source === "ai").length;
      toast(
        aiCount
          ? `${flagged.length} suggestion${flagged.length === 1 ? "" : "s"} · ${aiCount} AI finding${aiCount === 1 ? "" : "s"}`
          : `${flagged.length} playbook suggestion${flagged.length === 1 ? "" : "s"}`,
      );
    });
  const represented = s[nameKey(s.party)].trim();
  return (
    <Modal title="Review document">
      <div className="guide">
        <div className="form guideBody">
          <fieldset className="guideStack" disabled={!!busy}>
            <legend>What would you like to do?</legend>
            <div className="guideModes">
              <button
                aria-pressed={!partial}
                onClick={() => {
                  setPartial(false);
                  setError("");
                }}
              >
                <FileText />
                Review draft
              </button>
              <button onClick={() => show({ type: "rounds" })}>
                <FileDiff />
                Review returned changes
              </button>
              <button
                aria-pressed={partial}
                onClick={() => {
                  setPartial(true);
                  if (!valid) capture();
                }}
              >
                <ScanText />
                Check selection
              </button>
            </div>
            {partial && (
              <div className="guideInset">
                {valid ? (
                  <div className="guideQuote">{range.quote}</div>
                ) : (
                  <small>
                    {range ? "Selection out of date. " : ""}Highlight text within one paragraph{" "}
                    {word ? "in Word" : "in the draft"}.
                  </small>
                )}
                <div className="guideActions">
                  <button className="blueText" onClick={capture}>
                    Refresh selection
                  </button>
                  {selectedClause?.text && !word && (
                    <button
                      onClick={() => {
                        setError("");
                        setRange({
                          clauseId: selectedClause.id,
                          start: 0,
                          end: selectedClause.text.length,
                          quote: selectedClause.text,
                          revision: doc.revision,
                        });
                      }}
                    >
                      Use active paragraph
                    </button>
                  )}
                </div>
              </div>
            )}
          </fieldset>
          <fieldset className="guideStack" disabled={!!busy}>
            <legend>Who do you represent?</legend>
            <div className="guideParties">
              {roles.map((party) => (
                <button
                  key={party}
                  aria-pressed={party === s.party}
                  onClick={() => {
                    update({ party });
                    confirm(false);
                  }}
                >
                  <b>
                    {party}
                    {party === s.party && <Check />}
                  </b>
                  <small>{s[nameKey(party)] || "Name not detected"}</small>
                </button>
              ))}
            </div>
            <details className="guideNames">
              <summary>Verify or edit party names</summary>
              <div className="guideStack">
                {roles.map((party) => {
                  const key = nameKey(party);
                  return (
                    <label key={party}>
                      {party} name
                      <input
                        maxLength={120}
                        value={s[key]}
                        onChange={(e) => {
                          update({ [key]: e.target.value });
                          confirm(false);
                        }}
                      />
                      <small>
                        {names[key]
                          ? `Detected: ${names[key]}`
                          : "No explicit role detected. Verify manually."}
                      </small>
                    </label>
                  );
                })}
              </div>
            </details>
            <label className="guideCheck">
              <input
                ref={confirmation}
                type="checkbox"
                checked={confirmed}
                onChange={(e) => confirm(e.target.checked)}
              />
              I confirm I represent {represented ? `${represented} (${s.party})` : `the ${s.party}`}.
            </label>
          </fieldset>
          <fieldset className="guideBasics" disabled={!!busy}>
            <div role="group" aria-label="Negotiation stance">
              <b>Negotiation stance</b>
              <Choice
                value={stance[s.style]}
                options={Object.values(stance)}
                onChange={(value) => update({ style: value === "Balanced" ? "Market" : value })}
              />
            </div>
            <label>
              Governing law
              <select value={s.jurisdiction} onChange={(e) => update({ jurisdiction: e.target.value })}>
                {["New York", "California", "Delaware", "Texas", "Washington"].map((j) => (
                  <option key={j}>{j}</option>
                ))}
              </select>
            </label>
          </fieldset>
          <fieldset className="guideStack" disabled={!!busy}>
            <Instructions settings={s} update={update} busy={!!busy} read={perform} aiOn={ai.enabled} />
            <Policy
              settings={s}
              update={update}
              ruleId={ruleId}
              setRule={setRule}
              busy={!!busy}
              perform={perform}
              confirm={confirm}
              onSave={(next) => {
                // Saving a policy increments the revision without editing text.
                if (valid && next.revision === doc.revision + 1)
                  setRange({ ...range, revision: next.revision });
              }}
            />
            <label className="guideCheck">
              <input
                type="checkbox"
                checked={s.autoComment}
                onChange={(e) => update({ autoComment: e.target.checked })}
              />
              Add reasoning as comments when applying
            </label>
            {doc.rounds?.at(-1)?.returns?.length ? (
              <label className="guideCheck">
                <input
                  type="checkbox"
                  checked={!!s.changedOnly}
                  onChange={(e) => update({ changedOnly: e.target.checked })}
                />
                Limit this pass to clauses whose text changed
              </label>
            ) : null}
            <small>
              Playbook rules run first. Tracked changes and manual proposals are preserved.
              {ai.enabled
                ? " Cited AI may add findings whose quotes match accepted text."
                : " AI findings stay off until an owner enables cited answers."}
            </small>
          </fieldset>
        </div>
        <div className="guideFooter">
          {error && (
            <div className="guideWarning" role="alert">
              {error}
            </div>
          )}
          <div className="line">
            {role === "viewer" ? (
              <small>View only</small>
            ) : busy ? (
              <small role="status">{busy}…</small>
            ) : !confirmed ? (
              <button className="blueText" onClick={() => confirmation.current.focus()}>
                Confirm side
              </button>
            ) : (
              <small aria-live="polite">
                {partial && !valid
                  ? "Select text"
                  : disabledRule
                    ? "Rule disabled"
                    : `${ruleId ? ruleNames[ruleId] : partial ? "Selection" : "Full draft"} · ${rules.filter((r) => r.outcome === "Flagged").length} flagged`}
                {["high", "all"].includes(s.approvalRouting) && (
                  <>
                    <br />
                    To owner: {s.approvalRouting === "high" ? "high priority" : "all new"}
                  </>
                )}
              </small>
            )}
            <button
              className="primary"
              onClick={run}
              disabled={role === "viewer" || !!busy || !confirmed || (partial && !valid) || !!disabledRule}
            >
              <Sparkles /> Run review
            </button>
          </div>
        </div>
      </div>
    </Modal>
  );
}

function Evidence({ sources }) {
  const { reveal } = useDesk();
  return sources.map((source) => (
    <div className="guideSource" key={source.clauseId}>
      <button className="blueText" onClick={() => reveal(source)}>
        <ArrowUpRight />
        {source.heading && `${source.heading} · `}¶ {source.paragraph}
      </button>
      <blockquote className="guideQuote">{source.quote}</blockquote>
    </div>
  ));
}

export function Brief() {
  const { doc, role } = useDesk();
  const { found, missing } = useMemo(() => buildBrief(doc), [doc]);
  const [input, setInput] = useState("");
  const [question, ask] = useState("");
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState({ enabled: false, provider: "none", canConfigure: role === "owner" });
  const [section, change] = useState("Key terms");
  useEffect(() => {
    let active = true;
    response("/api/ai")
      .then((status) => {
        if (active) setAi(status);
      })
      .catch(() => {
        if (active) setAi({ enabled: false, provider: "none", canConfigure: false });
      });
    return () => {
      active = false;
    };
  }, []);
  const run = (next) => {
    const q = next.trim();
    if (!q) return;
    ask(q);
    setInput(q);
  };
  useEffect(() => {
    if (!question) {
      setAnswer(null);
      return;
    }
    if (!ai.enabled) {
      setAnswer(answerQuestion(doc, question));
      return;
    }
    let active = true;
    setBusy(true);
    response("/api/assist?id=" + encodeURIComponent(doc.id), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ question }),
    })
      .then((result) => {
        if (active) setAnswer(result);
      })
      .catch(() => {
        if (active) setAnswer({ ...answerQuestion(doc, question), source: "fallback", generated: false });
      })
      .finally(() => {
        if (active) setBusy(false);
      });
    return () => {
      active = false;
    };
  }, [ai.enabled, doc, question]);
  const configure = async (enabled) => {
    setAi(
      await response("/api/ai", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ enabled }),
      }),
    );
  };
  const caption = !ai.enabled
    ? "Local keyword matching, not legal advice."
    : answer?.generated
      ? "Cited AI answer · not legal advice. Verify the quoted language."
      : answer?.source === "fallback"
        ? "Cited assistant unavailable. Showing local quotes."
        : ai.provider === "none"
          ? "AI is on, but no model is configured. Local quotes only."
          : "Cited AI answers are on. Quotes must match accepted text.";
  return (
    <Modal title="Contract brief">
      <div className="guide">
        <div className="form guideBody">
          <div>
            <h3>{doc.title}</h3>
            <small>
              Revision {doc.revision} · Original and accepted text only. Excludes pending edits. {caption}
            </small>
          </div>
          {ai.canConfigure && (
            <label className="guideCheck">
              <input
                type="checkbox"
                checked={!!ai.enabled}
                onChange={(e) => configure(e.target.checked).catch(() => {})}
              />
              Cited AI answers
              {ai.provider === "fake" ? " · local test provider" : ""}
            </label>
          )}
          <form
            className="guideStack"
            onSubmit={(e) => {
              e.preventDefault();
              run(input);
            }}
          >
            <label htmlFor="guide-question">Ask about this contract</label>
            <div className="line">
              <input
                id="guide-question"
                value={input}
                maxLength={500}
                placeholder="What is the liability cap?"
                onChange={(e) => setInput(e.target.value)}
              />
              <button className="primary" disabled={!input.trim() || busy}>
                <Search /> {busy ? "Asking…" : "Ask"}
              </button>
            </div>
            <div className="guideActions">
              {["What is the liability cap?", "Client-side summary", "When are invoices due?"].map((q) => (
                <button key={q} type="button" className="outline" disabled={busy} onClick={() => run(q)}>
                  {q}
                </button>
              ))}
            </div>
          </form>
          {answer && (
            <div className="guideInset guideStack" aria-live="polite">
              <div className="line">
                <b>{question}</b>
                <button
                  onClick={() => {
                    ask("");
                    setInput("");
                    setAnswer(null);
                  }}
                >
                  Clear
                </button>
              </div>
              {answer.generated && <small className="guideAi">Model-generated from cited contract text</small>}
              <p>{answer.message}</p>
              <Evidence sources={answer.evidence} />
            </div>
          )}
          <div className="guideStack">
            <Choice value={section} onChange={change} options={["Key terms", "Missing terms"]} />
            {section === "Key terms" ? (
              <>
                <small>
                  {found.length} topic matches · Follow a source to verify the language in context.
                </small>
                {found.map(({ label, evidence }) => (
                  <section key={label}>
                    <h3>{label}</h3>
                    <Evidence sources={evidence.slice(0, 1)} />
                    {evidence.length > 1 && (
                      <details>
                        <summary>{evidence.length - 1} more matches</summary>
                        <Evidence sources={evidence.slice(1)} />
                      </details>
                    )}
                  </section>
                ))}
              </>
            ) : (
              <>
                <small>
                  {missing.length} topics without matching text. This is not proof of omission. Check
                  alternative wording, schedules and attachments.
                </small>
                {missing.map(({ label, check }) => (
                  <section key={label}>
                    <h3>{label}</h3>
                    <p>{check}</p>
                  </section>
                ))}
              </>
            )}
          </div>
        </div>
      </div>
    </Modal>
  );
}
