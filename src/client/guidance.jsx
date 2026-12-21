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
import { defaults, parseInstructions, ruleNames } from "../domain/review.js";
import { postureHint, postureLabel } from "../domain/posture.js";
import { approverLabel, LADDER_RUNGS, normalizeLadder, previewReview, starterMsa } from "../domain/playbook.js";
import { readDocx } from "../domain/docx.js";
import { answerQuestion, buildBrief, detectParties } from "../domain/brief.js";
import { missingPlaybookTerms } from "../domain/redlines.js";
import { definedTerms } from "../domain/projects.js";
import { ReviewScope } from "./review-scope.jsx";
import "./guidance.css";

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

function emptyRule(index) {
  return {
    id: `pb:rule-${index}`,
    name: "",
    instruction: "",
    preferred: "",
    fallback: "",
    unacceptable: [],
    priority: "Medium",
    escalation: "",
    comments: { internal: "", counterparty: "" },
    enabled: true,
  };
}

function Policy({
  settings,
  update,
  ruleId,
  setRule,
  busy,
  perform,
  confirm,
  onSave,
  draft,
  setDraft,
  books,
  setBooks,
  aiOn,
}) {
  const { doc, role, send } = useDesk();
  const [policies, setPolicies] = useState(doc.policies || []);
  const [error, setError] = useState("");
  const [name, setName] = useState(draft?.name || "");
  const [edit, setEdit] = useState(ruleId);
  const [saved, setSaved] = useState("");
  const file = useRef(null);
  const selected = policies.find((p) => p.id === settings.policyId);
  const active = books.find((p) => p.id === (settings.playbookId || "starter:msa")) || books[0];
  const rules = draft?.rules || active?.playbook?.rules || starterMsa().rules;
  const current = rules.find((rule) => rule.id === edit) || rules[0];
  useEffect(() => {
    let activeLoad = true;
    Promise.all([response("/api/policies"), response("/api/playbooks")])
      .then(([list, playbooks]) => {
        if (!activeLoad) return;
        setPolicies((old) => [...list, ...old.filter((p) => !list.some((v) => v.id === p.id))]);
        setBooks(playbooks);
      })
      .catch(() => {
        if (activeLoad) setError("Workspace versions unavailable. Showing this document’s policies only.");
      });
    return () => {
      activeLoad = false;
    };
  }, []);
  const applyBook = (id) => {
    const book = books.find((item) => item.id === id);
    setSaved("");
    setDraft(null);
    setName(book?.starter ? "" : book?.name || "");
    confirm(false);
    if (!book || book.starter) {
      update({
        playbookId: book?.id || "starter:msa",
        playbookVersion: book?.version || 1,
        policyId: undefined,
        policyVersion: undefined,
      });
      return;
    }
    update({
      ...policySettings({ ...defaults, approvalRouting: "manual", ...book.settings }),
      playbookId: book.id,
      playbookVersion: book.version,
      policyId: book.id,
      policyVersion: book.version,
    });
  };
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
      playbookId: policy.playbook ? policy.id : settings.playbookId,
      playbookVersion: policy.playbook ? policy.version : settings.playbookVersion,
    });
  };
  const editDraft = (patch) => {
    const base = draft || {
      name: active?.starter ? `${active.name} copy` : active?.name || "Custom playbook",
      kind: active?.playbook?.kind || "custom",
      rules: structuredClone(rules),
    };
    setDraft({ ...base, ...patch, draft: true });
  };
  const changeRule = (field) => {
    if (!current) return;
    editDraft({
      rules: rules.map((rule) => {
        if (rule.id !== current.id) return rule;
        const next = { ...rule, ...field };
        if ("preferred" in field || "fallback" in field || "escalation" in field || "unacceptable" in field) {
          next.ladder = normalizeLadder(next.ladder, next);
          if ("preferred" in field) next.ladder.standard = { ...next.ladder.standard, modelWording: field.preferred || "" };
          if ("fallback" in field) next.ladder.fallback_1 = { ...next.ladder.fallback_1, modelWording: field.fallback || "" };
        }
        return next;
      }),
    });
  };
  const changeLadder = (rung, patch) => {
    if (!current) return;
    const ladder = normalizeLadder(current.ladder, current);
    const nextRung = { ...ladder[rung], ...patch };
    if (patch.extraApprover === null) delete nextRung.extraApprover;
    const nextLadder = { ...ladder, [rung]: nextRung };
    const field = { ladder: nextLadder };
    if (rung === "standard" && patch.modelWording != null) field.preferred = patch.modelWording;
    if (rung === "fallback_1" && patch.modelWording != null) field.fallback = patch.modelWording;
    changeRule(field);
  };
  const save = () =>
    perform("Saving playbook", async () => {
      const playbook = {
        name: name.trim(),
        kind: draft?.kind || active?.playbook?.kind || "custom",
        paper: draft?.paper || active?.playbook?.paper || "third_party",
        visibility: draft?.visibility || active?.playbook?.visibility || "shared",
        sourceKind: draft?.sourceKind || active?.playbook?.sourceKind,
        rules: (draft?.rules || rules).map((rule, index) => ({
          ...rule,
          name: rule.name.trim() || `Rule ${index + 1}`,
          instruction: rule.instruction.trim() || rule.name.trim() || `Rule ${index + 1}`,
        })),
      };
      const next = await send({
        type: "policy",
        name: name.trim(),
        settings: { ...policySettings(settings), playbook },
      });
      const policy = next.policies.at(-1);
      onSave(next);
      setPolicies((list) => [...list.filter((p) => p.id !== policy.id), policy]);
      setBooks((list) => [...list.filter((p) => p.id !== policy.id), { ...policy, starter: false }]);
      setDraft(null);
      update({
        policyId: policy.id,
        policyVersion: policy.version,
        playbookId: policy.id,
        playbookVersion: policy.version,
      });
      setSaved(`Saved ${policy.name} · v${policy.version}`);
    });
  const importFile = useRef(null);
  const uploadPlaybook = async (file) => {
    if (!/\.(txt|docx|json)$/i.test(file.name)) throw Error("Choose a TXT, DOCX, or JSON file.");
    const txt = /\.(txt|json)$/i.test(file.name);
    if (file.size > (txt ? 200000 : 20 * 1024 * 1024)) throw Error("Choose a smaller file.");
    const payload = { name: file.name.replace(/\.(txt|docx|json)$/i, "") };
    if (/\.json$/i.test(file.name)) payload.json = JSON.parse(await file.text());
    else if (/\.txt$/i.test(file.name)) payload.text = await file.text();
    else {
      const parsed = await readDocx(await file.arrayBuffer(), file.name);
      payload.text = parsed.clauses.map((c) => c.text).join("\n");
      payload.clauses = parsed.clauses;
      payload.comments = parsed.comments;
    }
    return payload;
  };
  const importPlaybook = async (event) => {
    const input = event.target.files[0];
    if (!input) return;
    event.target.value = "";
    await perform("Importing playbook", async () => {
      const next = await response("/api/playbooks/import?id=" + encodeURIComponent(doc.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(await uploadPlaybook(input)),
      });
      setDraft({ ...next, draft: true });
      setName(next.name || "Imported playbook");
      setSaved("");
    });
  };
  const generate = async (event) => {
    const input = event.target.files[0];
    if (!input) return;
    event.target.value = "";
    await perform("Generating draft", async () => {
      if (!aiOn) throw Error("Turn on cited AI to generate a draft playbook.");
      const payload = await uploadPlaybook(input);
      const next = await response("/api/playbooks/generate?id=" + encodeURIComponent(doc.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ text: payload.text || JSON.stringify(payload.json || {}), name: payload.name }),
      });
      setDraft({ ...next, draft: true });
      setName(next.name || "Generated playbook");
      setSaved("");
    });
  };
  const item = { enabled: true, preferred: "", fallback: "", escalation: "", ...settings.overrides?.[edit] };
  const change = (field) => update({ overrides: { ...settings.overrides, [edit]: { ...item, ...field } } });
  return (
    <details className="guideSection" open>
      <summary>
        <BookOpen /> Playbooks, rules &amp; approvals
        {active && ` · ${active.name} v${active.version}`}
      </summary>
      <div className="guideStack">
        {error && <small role="alert">{error}</small>}
        <label>
          Playbook
          <select
            aria-label="Playbook"
            value={settings.playbookId || "starter:msa"}
            onChange={(e) => applyBook(e.target.value)}
          >
            {books.map((book) => (
              <option key={book.id} value={book.id}>
                {book.name} · v{book.version}
                {book.starter ? " · starter" : ""}
              </option>
            ))}
          </select>
          <small>
            Run uses the selected saved or starter playbook. Unsaved drafts stay inert until an owner saves
            them. Calibrate by running against an agreement you consider correct, then edit rules until the
            expected passes hold.
          </small>
        </label>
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
            {rules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {rule.name || rule.id}
              </option>
            ))}
          </select>
        </label>
        {draft && (
          <div className="guideInset" role="status">
            <b>Unsaved draft</b>
            <small>
              {" "}
              {draft.sourceLabel ? `${draft.sourceLabel} · ` : ""}
              Imported or edited rules do not affect reviews until you save a playbook version.
            </small>
          </div>
        )}
        <label>
          Edit a rule
          <select value={current?.id || ""} onChange={(e) => setEdit(e.target.value)}>
            {rules.map((rule) => (
              <option key={rule.id} value={rule.id}>
                {rule.name || rule.id}
              </option>
            ))}
          </select>
        </label>
        {current && (
          <div className="guideStack guideInset">
            <label className="guideCheck">
              <input
                type="checkbox"
                checked={current.enabled !== false}
                disabled={role !== "owner"}
                onChange={(e) => changeRule({ enabled: e.target.checked })}
              />
              Enable {current.name || "this rule"}
            </label>
            {[
              ["name", "Rule name", 120],
              ["instruction", "Instruction", 2000],
              ["preferred", "Preferred position", 2000],
              ["fallback", "Fallback position", 2000],
              ["escalation", "Escalation note", 1000],
            ].map(([key, label, max]) => (
              <label key={key}>
                {label}
                <textarea
                  rows={key === "name" ? 1 : 2}
                  maxLength={max}
                  value={current[key] || ""}
                  disabled={role !== "owner"}
                  onChange={(e) => changeRule({ [key]: e.target.value })}
                />
              </label>
            ))}
            <label>
              Unacceptable examples
              <textarea
                rows={2}
                value={(current.unacceptable || []).join("\n")}
                disabled={role !== "owner"}
                onChange={(e) =>
                  changeRule({
                    unacceptable: e.target.value
                      .split(/\n+/)
                      .map((line) => line.trim())
                      .filter(Boolean),
                  })
                }
              />
            </label>
            <div className="guideLadder" aria-label="Fallback ladder">
              <b>Fallback ladder</b>
              {LADDER_RUNGS.map((key) => {
                const rung = normalizeLadder(current.ladder, current)[key];
                return (
                  <fieldset className={`guideRung guideRung-${key}`} key={key}>
                    <legend>{rung.label}</legend>
                    <label>
                      Approved wording
                      <textarea
                        rows={2}
                        maxLength={4000}
                        value={rung.modelWording || ""}
                        disabled={role !== "owner"}
                        onChange={(e) => changeLadder(key, { modelWording: e.target.value })}
                      />
                    </label>
                    <label>
                      Guidance
                      <textarea
                        rows={2}
                        maxLength={2000}
                        value={rung.guidance || ""}
                        disabled={role !== "owner"}
                        onChange={(e) => changeLadder(key, { guidance: e.target.value })}
                      />
                    </label>
                    <label>
                      Approver or role
                      <input
                        maxLength={60}
                        value={rung.approverName || approverLabel(rung.approverRole)}
                        disabled={role !== "owner"}
                        onChange={(e) => {
                          const value = e.target.value;
                          const known = Object.entries({
                            reviewer: "Reviewer",
                            legal_manager: "Legal manager",
                            general_counsel: "General counsel",
                            finance_sox: "Finance / SOX",
                            privacy_dpo: "Privacy / DPO",
                          }).find(([, label]) => label.toLowerCase() === value.trim().toLowerCase());
                          changeLadder(key, known ? { approverRole: known[0], approverName: "" } : { approverName: value, approverRole: rung.approverRole });
                        }}
                      />
                      <small>{approverLabel(rung.approverRole, rung.approverName)}</small>
                    </label>
                    <label>
                      Extra approver condition
                      <input
                        maxLength={300}
                        placeholder="e.g. privacy review for health data"
                        value={rung.extraApprover?.when || ""}
                        disabled={role !== "owner"}
                        onChange={(e) =>
                          changeLadder(key, {
                            extraApprover: e.target.value.trim()
                              ? {
                                  when: e.target.value,
                                  approverRole: rung.extraApprover?.approverRole || "privacy_dpo",
                                  reason: rung.extraApprover?.reason || e.target.value,
                                }
                              : null,
                          })
                        }
                      />
                    </label>
                    {rung.extraApprover && (
                      <label>
                        Extra approver role
                        <input
                          maxLength={60}
                          value={rung.extraApprover.approverRole}
                          disabled={role !== "owner"}
                          onChange={(e) =>
                            changeLadder(key, {
                              extraApprover: { ...rung.extraApprover, approverRole: e.target.value },
                            })
                          }
                        />
                      </label>
                    )}
                  </fieldset>
                );
              })}
              {(current.conditionalApprovers || []).length > 0 && (
                <small>
                  Rule conditions:{" "}
                  {current.conditionalApprovers
                    .map((item) => `${approverLabel(item.approverRole)} · ${item.reason}`)
                    .join("; ")}
                </small>
              )}
            </div>
            <label>
              Priority
              <select
                value={current.priority || "Medium"}
                disabled={role !== "owner"}
                onChange={(e) => changeRule({ priority: e.target.value })}
              >
                {["High", "Medium", "Low"].map((priority) => (
                  <option key={priority}>{priority}</option>
                ))}
              </select>
            </label>
            <label>
              Internal comment template
              <textarea
                rows={2}
                maxLength={2000}
                value={current.comments?.internal || ""}
                disabled={role !== "owner"}
                onChange={(e) =>
                  changeRule({ comments: { ...current.comments, internal: e.target.value } })
                }
              />
            </label>
            <label>
              Counterparty comment template
              <textarea
                rows={2}
                maxLength={2000}
                value={current.comments?.counterparty || ""}
                disabled={role !== "owner"}
                onChange={(e) =>
                  changeRule({ comments: { ...current.comments, counterparty: e.target.value } })
                }
              />
            </label>
            {active?.playbook?.kind === "msa" && ruleNames[current.id] && (
              <>
                <small>MSA starter still uses the deterministic matcher. Literal overrides stay optional.</small>
                {["preferred", "fallback", "escalation"].map((key, i) => (
                  <label key={key}>
                    {["Preferred wording override", "Fallback wording override", "Escalation override"][i]}
                    <textarea
                      rows={2}
                      maxLength={key === "escalation" ? 1000 : 2000}
                      value={item[key]}
                      onChange={(e) => change({ [key]: e.target.value })}
                    />
                  </label>
                ))}
              </>
            )}
          </div>
        )}
        {role === "owner" && (
          <div className="guideActions">
            <input hidden type="file" accept=".txt,.docx,.json" ref={importFile} onChange={importPlaybook} />
            <input hidden type="file" accept=".txt,.docx" ref={file} onChange={generate} />
            <button className="outline" disabled={busy} onClick={() => importFile.current.click()}>
              Import playbook · TXT, DOCX, or JSON
            </button>
            {aiOn && (
              <button className="outline" disabled={busy} onClick={() => file.current.click()}>
                Generate draft from TXT or DOCX
              </button>
            )}
            <button
              className="outline"
              disabled={busy}
              onClick={() =>
                editDraft({
                  rules: [...rules, emptyRule(rules.length + 1)],
                })
              }
            >
              Add rule
            </button>
            <button
              className="outline"
              disabled={busy}
              onClick={() => {
                setDraft({
                  name: "Custom playbook",
                  kind: "custom",
                  draft: true,
                  rules: [emptyRule(1), emptyRule(2)],
                });
                setName("Custom playbook");
                setEdit("pb:rule-1");
                setSaved("");
              }}
            >
              New playbook
            </button>
            {rules.length > 1 && (
              <button
                className="outline"
                disabled={busy || !current}
                onClick={() => {
                  const next = rules.filter((rule) => rule.id !== current.id);
                  editDraft({ rules: next });
                  setEdit(next[0]?.id || "");
                }}
              >
                Remove rule
              </button>
            )}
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
              Playbook name
              <input
                maxLength={80}
                value={name}
                placeholder="e.g. Client NDA"
                onChange={(e) => setName(e.target.value)}
              />
              <small>
                Shared playbooks are visible to the workspace. Private playbooks stay with the saving owner.
                Names, selection and attachments stay with this document. Reuse a name to append a version.
              </small>
            </label>
            <label>
              Library
              <select
                aria-label="Playbook visibility"
                value={draft?.visibility || active?.playbook?.visibility || "shared"}
                onChange={(e) => editDraft({ ...(draft || active?.playbook || {}), visibility: e.target.value })}
              >
                <option value="shared">Shared</option>
                <option value="private">Private</option>
              </select>
            </label>
            <button className="outline" disabled={!name.trim() || busy} onClick={save}>
              Save playbook version
            </button>
            {saved && <small role="status">{saved}</small>}
          </>
        ) : (
          <small>Reviewers can run playbooks. Only owners can save or generate drafts.</small>
        )}
      </div>
    </details>
  );
}

export function Project() {
  const { doc, role } = useDesk();
  const file = useRef(null);
  const [project, setProject] = useState(null);
  const [name, setName] = useState(doc.matter || "Matter project");
  const [instructions, setInstructions] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const load = async () => {
    const next = await response("/api/project?id=" + encodeURIComponent(doc.id));
    setProject(next);
    if (next) {
      setName(next.name);
      setInstructions(next.instructions || "");
    }
  };
  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [doc.id, doc.revision]);
  const perform = async (label, work) => {
    setError("");
    setBusy(label);
    try {
      await work();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy("");
    }
  };
  const create = () =>
    perform("Creating project", async () => {
      const next = await response("/api/projects?id=" + encodeURIComponent(doc.id), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ type: "create", name, instructions, reviewId: doc.id }),
      });
      setProject(next.project);
    });
  const save = () =>
    perform("Saving project", async () => {
      setProject(
        await response("/api/projects?id=" + encodeURIComponent(doc.id), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "update", projectId: project.id, name, instructions }),
        }),
      );
    });
  const attach = async (event) => {
    const input = event.target.files[0];
    if (!input) return;
    event.target.value = "";
    await perform("Reading attachment", async () => {
      if (!project) throw Error("Create a project first.");
      if (!/\.(txt|docx)$/i.test(input.name)) throw Error("Choose a TXT or DOCX file.");
      const txt = /\.txt$/i.test(input.name);
      if (input.size > (txt ? 200000 : 20 * 1024 * 1024)) throw Error("Choose a smaller file.");
      const text = txt
        ? await input.text()
        : (await readDocx(await input.arrayBuffer(), input.name)).clauses.map((c) => c.text).join("\n");
      if (!text.trim()) throw Error("No text found in this file.");
      if (text.length > 50000) throw Error("Attachment must be 50,000 characters or less.");
      setProject(
        await response("/api/projects?id=" + encodeURIComponent(doc.id), {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "attach", projectId: project.id, name: input.name, text }),
        }),
      );
    });
  };
  return (
    <Modal title="Matter project">
      <div className="guide">
        <div className="form guideBody">
          <p>
            Standing instructions and deal files stay with this matter. Word and the web desk share the same
            project. Files remain in this workspace folder.
          </p>
          {error && (
            <div className="guideWarning" role="alert">
              {error}
            </div>
          )}
          <label>
            Project name
            <input
              maxLength={100}
              value={name}
              placeholder="e.g. Northstar MSA"
              onChange={(e) => setName(e.target.value)}
              disabled={role === "viewer" || !!busy}
            />
          </label>
          <label>
            Standing instructions
            <textarea
              rows={3}
              maxLength={5000}
              value={instructions}
              placeholder={"Net 45\nKeep the liability cap at fees paid in the prior three months."}
              onChange={(e) => setInstructions(e.target.value)}
              disabled={role === "viewer" || !!busy}
            />
            <small>Reused on the next review of this matter. Recognized lines still apply when AI is off.</small>
          </label>
          {role !== "viewer" && (
            <div className="guideActions">
              {!project ? (
                <button className="primary" disabled={!name.trim() || !!busy} onClick={create}>
                  Create project
                </button>
              ) : (
                <button className="outline" disabled={!name.trim() || !!busy} onClick={save}>
                  Save project
                </button>
              )}
            </div>
          )}
          {project && (
            <>
              <input hidden type="file" accept=".txt,.docx" ref={file} onChange={attach} />
              {role !== "viewer" && (
                <button className="blueText" disabled={!!busy} onClick={() => file.current.click()}>
                  <Paperclip /> Attach deal file · TXT or DOCX
                </button>
              )}
              <div className="guideStack" aria-live="polite">
                <b>
                  Attachments · {project.attachments.length}
                  {busy ? ` · ${busy}…` : ""}
                </b>
                <small>
                  {project.attachments.length
                    ? "Attachment text is citation context only. Lines such as “Net 45” or “old => new” change the review only when they are in standing instructions."
                    : "No deal files yet. Attach a term sheet to cite it on the next first pass. Attachment text is citation context only. Lines such as “Net 45” or “old => new” change the review only when they are in standing instructions."}
                </small>
                {project.attachments.map((item) => (
                  <details key={item.id}>
                    <summary>
                      {item.name} · {item.chars.toLocaleString()} characters
                    </summary>
                    <div className="guideQuote">{item.text}</div>
                  </details>
                ))}
              </div>
            </>
          )}
        </div>
      </div>
    </Modal>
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
    playbookDraft,
    setPlaybookDraft,
  } = useDesk();
  const names = useMemo(() => detectParties(doc), [doc]);
  const [s, set] = useState(() => ({
    ...defaults,
    ...doc.settings,
    ...(modal.book && {
      ...(!modal.book.starter && policySettings({ ...defaults, approvalRouting: "manual", ...modal.book.settings })),
      playbookId: modal.book.id,
      playbookVersion: modal.book.version,
      policyId: modal.book.starter ? undefined : modal.book.id,
      policyVersion: modal.book.starter ? undefined : modal.book.version,
    }),
    clientName: doc.settings.clientName || names.clientName,
    providerName: doc.settings.providerName || names.providerName,
    reviewScopeMode: doc.settings.reviewScopeMode || (doc.settings.changedOnly ? "since_version" : "entire"),
    changedOnly: Boolean(doc.settings.changedOnly),
    baselineRoundId: doc.settings.baselineRoundId || null,
  }));
  const [confirmed, confirm] = useState(false);
  const [ruleId, setRule] = useState(modal.ruleId || "");
  const [range, setRange] = useState(modal.selection || selection || wordSelection || s.selection);
  const [partial, setPartial] = useState(Boolean(modal.selection || s.scope));
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [ai, setAi] = useState({ enabled: false, provider: "none" });
  const [localDraft, setLocalDraft] = useState(null);
  const draft = setPlaybookDraft ? playbookDraft : localDraft;
  const setDraft = setPlaybookDraft || setLocalDraft;
  const [books, setBooks] = useState(() => [
    { id: "starter:msa", name: "MSA starter", version: 1, starter: true, playbook: starterMsa() },
    ...(modal.book && modal.book.id !== "starter:msa" ? [modal.book] : []),
  ]);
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
  const activeBook = books.find((book) => book.id === (s.playbookId || "starter:msa")) || books[0];
  const settings = useMemo(
    () => ({
      ...s,
      playbookId: s.playbookId || "starter:msa",
      playbook: activeBook?.playbook,
      scope: partial && valid ? range.clauseId : "",
      selection: partial && valid ? range : null,
    }),
    [s, partial, valid, range, activeBook],
  );
  const rules = useMemo(
    () => (partial && !valid ? [] : previewReview(doc, settings, ruleId)),
    [doc, settings, ruleId, partial, valid],
  );
  const ruleLabel = (id) =>
    activeBook?.playbook?.rules.find((rule) => rule.id === id)?.name || ruleNames[id] || id;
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
      const { playbook, ...safe } = settings;
      const next = await send({
        type: "run",
        settings: { ...safe, playbookId: safe.playbookId || "starter:msa" },
        ...(ruleId && { ruleId }),
      });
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
        next.aiError
          ? next.aiError
          : aiCount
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
            <legend>Which party do you represent?</legend>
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
          <fieldset className="guideStack" disabled={!!busy}>
            <div role="group" aria-label="Negotiation posture">
              <b>Negotiation posture</b>
              <Choice
                value={postureLabel(s.style)}
                options={["Light", "Balanced", "Aggressive"]}
                onChange={(value) =>
                  update({ style: value === "Balanced" ? "Market" : value === "Aggressive" ? "Firm" : "Light" })
                }
              />
              <small>{postureHint(s.style)}</small>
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
            <button type="button" className="outline" onClick={() => show({ type: "project" })}>
              Matter project · standing instructions and attachments
            </button>
            <Instructions settings={s} update={update} busy={!!busy} read={perform} aiOn={ai.enabled} />
            <Policy
              settings={s}
              update={update}
              ruleId={ruleId}
              setRule={setRule}
              busy={!!busy}
              perform={perform}
              confirm={confirm}
              draft={draft}
              setDraft={setDraft}
              books={books}
              setBooks={setBooks}
              aiOn={ai.enabled}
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
            <div>
              <b>Review scope</b>
              <ReviewScope doc={doc} settings={s} update={update} disabled={!!busy} />
            </div>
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
                    : `${ruleId ? ruleLabel(ruleId) : partial ? "Selection" : "Full draft"} · ${rules.filter((r) => r.outcome === "Flagged").length} flagged`}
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
  const { doc, role, act } = useDesk();
  const { found, missing } = useMemo(() => buildBrief(doc, missingPlaybookTerms(doc)), [doc]);
  const terms = useMemo(() => definedTerms(doc), [doc]);
  const [input, setInput] = useState("");
  const [question, ask] = useState("");
  const [answer, setAnswer] = useState(null);
  const [busy, setBusy] = useState(false);
  const [ai, setAi] = useState({ enabled: false, provider: "none", canConfigure: role === "owner", usage: [] });
  const [section, change] = useState("Key terms");
  useEffect(() => {
    let active = true;
    response("/api/ai")
      .then((status) => {
        if (active) setAi(status);
      })
      .catch(() => {
        if (active) setAi({ enabled: false, provider: "none", canConfigure: false, usage: [] });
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
            <div className="guideInset guideStack">
              <b>AI operator controls</b>
              <label className="guideCheck">
                <input
                  type="checkbox"
                  checked={!!ai.enabled}
                  onChange={(e) => configure(e.target.checked).catch(() => {})}
                />
                Cited AI answers
                {ai.provider === "fake" ? " · local test provider" : ""}
              </label>
              <small>
                Provider: {ai.provider === "fake" ? "local test provider" : ai.provider}
                {ai.promptVersion ? ` · prompt ${ai.promptVersion}` : ""}
                {ai.enabled ? "" : " · deterministic desk stays available"}
              </small>
              <small>Usage log keeps actor, action, review id, provider, and prompt version. It does not store questions or contract text.</small>
              {(ai.usage || []).slice(0, 5).map((entry, index) => (
                <small key={index}>
                  {entry.actor} · {entry.action}
                  {entry.documentId ? ` · ${entry.documentId}` : ""}
                </small>
              ))}
            </div>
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
            <Choice value={section} onChange={change} options={["Key terms", "Missing terms", "Defined terms"]} />
            {section === "Defined terms" ? (
              <>
                <small>
                  {terms.length} defined terms found in accepted text. This is a wording check, not a legal conclusion.
                </small>
                {terms.map((item) => (
                  <section key={item.term}>
                    <h3>{item.term}</h3>
                    <Evidence
                      sources={[
                        {
                          clauseId: item.clauseId,
                          heading: "",
                          paragraph: item.paragraph,
                          quote: item.quote,
                          revision: doc.revision,
                          start: 0,
                          end: item.quote.length,
                        },
                      ]}
                    />
                  </section>
                ))}
              </>
            ) : section === "Key terms" ? (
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
                {missing.map(({ label, check, ruleId, insertion, playbook }) => (
                  <section key={ruleId || label}>
                    <h3>{label}</h3>
                    <p>{check}</p>
                    {playbook && insertion && <div className="guideQuote">{insertion}</div>}
                    {playbook && ruleId && role !== "viewer" && (
                      <button
                        className="outline"
                        onClick={() =>
                          act(
                            { type: "insertMissing", ruleId, after: insertion, expectedRevision: doc.revision },
                            "Insertion proposed",
                          )
                        }
                      >
                        Propose insertion
                      </button>
                    )}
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
