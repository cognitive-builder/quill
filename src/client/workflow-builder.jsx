import { useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowUp, FileUp, Plus, Save, Trash2, Upload, Workflow } from "lucide-react";
import { QUESTION_TYPES } from "../domain/workflows.js";

const TYPE_LABELS = {
  text: "Text",
  email: "Email",
  number: "Number",
  date: "Date",
  boolean: "Yes / No",
  single_select: "Choice",
  repeating_item: "Repeating list",
  entity_ref: "Pick from a list",
};

const OPS = [
  ["eq", "equals"],
  ["neq", "does not equal"],
  ["gt", "is greater than"],
  ["gte", "is at least"],
  ["lt", "is less than"],
  ["lte", "is at most"],
];

const emptyAttribute = () => ({
  variable: "",
  type: "text",
  label: "",
  required: true,
});

const emptyQuestion = () => ({
  id: `q-${Math.random().toString(36).slice(2, 8)}`,
  variable: "",
  type: "text",
  label: "",
  required: true,
  choicesText: "",
  attributes: [emptyAttribute()],
  sourceVariable: "",
  showIfEnabled: false,
  showIfVariable: "",
  showIfOp: "eq",
  showIfValue: "",
  showIfText: "",
});

function slugId(name) {
  const slug = String(name || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 40);
  return slug ? `wf-${slug}` : "";
}

function draftFromWorkflow(workflow) {
  return {
    id: workflow.id || "",
    name: workflow.name || "",
    description: workflow.description || "",
    version: workflow.version || 1,
    businessUnitId: workflow.businessUnitId || null,
    csvTables: workflow.csvTables || {},
    deflectionRules: workflow.deflectionRules || [],
    calculations: workflow.calculations || [],
    questions: (workflow.questions || []).map((question) => {
      const showIf = question.showIf;
      const structured = showIf && typeof showIf === "object" && showIf.variable;
      return {
        ...emptyQuestion(),
        ...question,
        choicesText: (question.choices || []).join("\n"),
        attributes: (question.attributes || [emptyAttribute()]).map((attr) => ({
          ...emptyAttribute(),
          ...attr,
        })),
        showIfEnabled: Boolean(showIf) && showIf !== true,
        showIfVariable: structured ? showIf.variable : "",
        showIfOp: structured ? showIf.op || "eq" : "eq",
        showIfValue: structured ? String(showIf.value ?? "") : "",
        showIfText: typeof showIf === "string" ? showIf : "",
      };
    }),
    templates: (workflow.templates || []).map((tpl) => ({
      id: tpl.id || `tpl-${Math.random().toString(36).slice(2, 8)}`,
      name: tpl.name || "Agreement",
      outputTitleTemplate: tpl.outputTitleTemplate || "{{ counterpartyName }}.docx",
      outputMode: tpl.outputMode || "docx",
      hideFromRequester: Boolean(tpl.hideFromRequester),
      generateWhen: tpl.generateWhen || "true",
      generateMultipleFor: tpl.generateMultipleFor || "",
      body: tpl.body || "",
    })),
  };
}

function emptyDraft() {
  return draftFromWorkflow({
    id: "",
    name: "",
    description: "",
    questions: [
      {
        id: "q1",
        variable: "counterpartyName",
        type: "text",
        label: "Counterparty legal name",
        required: true,
      },
    ],
    templates: [],
  });
}

function parseShowIfValue(op, raw) {
  const text = String(raw ?? "").trim();
  if (op === "in") {
    return text
      .split(",")
      .map((item) => item.trim())
      .filter(Boolean);
  }
  if (text === "true") return true;
  if (text === "false") return false;
  if (text !== "" && /^-?\d+(?:\.\d+)?$/.test(text)) return Number(text);
  return text;
}

function toTemplate(draft) {
  return {
    id: draft.id || slugId(draft.name) || undefined,
    name: draft.name,
    description: draft.description,
    version: draft.id && draft.version ? draft.version + 1 : 1,
    businessUnitId: draft.businessUnitId,
    csvTables: draft.csvTables,
    deflectionRules: draft.deflectionRules,
    calculations: draft.calculations,
    questions: draft.questions.map((question) => {
      const next = {
        id: question.id,
        variable: question.variable.trim(),
        type: question.type,
        label: question.label.trim(),
        required: Boolean(question.required),
      };
      if (question.type === "single_select") {
        next.choices = question.choicesText
          .split(/\n|,/)
          .map((choice) => choice.trim())
          .filter(Boolean);
      }
      if (question.type === "repeating_item") {
        next.attributes = question.attributes.map((attr) => ({
          variable: attr.variable.trim(),
          type: attr.type,
          label: attr.label.trim(),
          required: Boolean(attr.required),
          ...(attr.type === "single_select"
            ? {
                choices: String(attr.choicesText || (attr.choices || []).join("\n"))
                  .split(/\n|,/)
                  .map((choice) => choice.trim())
                  .filter(Boolean),
              }
            : {}),
        }));
      }
      if (question.type === "entity_ref") next.sourceVariable = question.sourceVariable.trim();
      if (question.showIfEnabled) {
        if (question.showIfText.trim()) next.showIf = question.showIfText.trim();
        else if (question.showIfVariable.trim()) {
          next.showIf = {
            variable: question.showIfVariable.trim(),
            op: question.showIfOp,
            value: parseShowIfValue(question.showIfOp, question.showIfValue),
          };
        }
      }
      return next;
    }),
    templates: draft.templates
      .filter((tpl) => tpl.body.trim())
      .map((tpl) => ({
        id: tpl.id,
        name: tpl.name.trim() || "Agreement",
        outputTitleTemplate: tpl.outputTitleTemplate,
        outputMode: "docx",
        hideFromRequester: Boolean(tpl.hideFromRequester),
        generateWhen: tpl.generateWhen || "true",
        ...(tpl.generateMultipleFor ? { generateMultipleFor: tpl.generateMultipleFor } : {}),
        body: tpl.body,
      })),
  };
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body ? "POST" : "GET",
    headers: body ? { "Content-Type": "application/json" } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || "Request failed"), { status: res.status });
  return data;
}

function toBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export default function WorkflowBuilder({ workflows, canBuild, busy, onSaved, onPreview }) {
  const [selectedId, setSelectedId] = useState(workflows[0]?.id || "new");
  const selected = workflows.find((wf) => wf.id === selectedId);
  const [draft, setDraft] = useState(() => (selected ? draftFromWorkflow(selected) : emptyDraft()));
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saving, setSaving] = useState(false);
  const [goldenFile, setGoldenFile] = useState(null);
  const [proposal, setProposal] = useState(null);
  const [drafting, setDrafting] = useState(false);
  const [dragOver, setDragOver] = useState(false);
  const fileInput = useRef(null);
  const variables = useMemo(
    () => draft.questions.map((q) => q.variable.trim()).filter(Boolean),
    [draft.questions],
  );

  function load(id) {
    setSelectedId(id);
    setError("");
    setNotice("");
    setProposal(null);
    const workflow = workflows.find((wf) => wf.id === id);
    setDraft(workflow ? draftFromWorkflow(workflow) : emptyDraft());
  }

  function patch(next) {
    setDraft((current) => ({ ...current, ...next }));
  }

  function patchQuestion(index, next) {
    setDraft((current) => ({
      ...current,
      questions: current.questions.map((question, i) => (i === index ? { ...question, ...next } : question)),
    }));
  }

  function moveQuestion(index, delta) {
    setDraft((current) => {
      const next = [...current.questions];
      const target = index + delta;
      if (target < 0 || target >= next.length) return current;
      [next[index], next[target]] = [next[target], next[index]];
      return { ...current, questions: next };
    });
  }

  async function takeGolden(file) {
    if (!file) return;
    if (!/\.docx$/i.test(file.name)) {
      setError("Choose a Word document (.docx).");
      return;
    }
    setError("");
    setNotice("");
    setProposal(null);
    setGoldenFile({ name: file.name, dataBase64: toBase64(await file.arrayBuffer()) });
  }

  async function draftFromDocument() {
    if (!canBuild || drafting || busy || saving || !goldenFile) return;
    setDrafting(true);
    setError("");
    setNotice("");
    try {
      const next = await api("/api/workflows/reverse-tag", { file: goldenFile });
      setProposal(next);
      setSelectedId("new");
      setDraft(draftFromWorkflow(next.workflow));
      setNotice(`Drafted ${next.fields.length} fields from ${next.source.name}. Review them, then save.`);
    } catch (e) {
      setError(e.message);
    } finally {
      setDrafting(false);
    }
  }

  async function save() {
    if (!canBuild || saving || busy) return;
    setSaving(true);
    setError("");
    setNotice("");
    try {
      const payload = toTemplate(draft);
      if (proposal && !workflows.some((wf) => wf.id === payload.id)) payload.version = 1;
      for (const tpl of payload.templates) {
        const lint = await api("/api/workflows/lint", { template: tpl.body });
        if (!lint.valid) {
          throw new Error(
            `Template "${tpl.name}" needs a fix before publish: ${lint.errors.map((e) => e.message).join(" ")}`,
          );
        }
      }
      const saved = proposal
        ? (await api("/api/workflows/reverse-tag/save", { proposal, workflow: payload, confirmed: true })).workflow
        : await api("/api/workflows", payload);
      setNotice(`Saved ${saved.name}. Intake now uses this definition.`);
      setProposal(null);
      onSaved?.(saved);
      setSelectedId(saved.id);
      setDraft(draftFromWorkflow(saved));
    } catch (e) {
      setError(e.message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="wpBuilder">
      {canBuild && (
        <section className="clmCard wpReverseTag" aria-labelledby="wp-reverse-title">
          <div className="clmCardHead">
            <h2 id="wp-reverse-title">Start from a document</h2>
          </div>
          <p className="clmSub">
            Upload a golden DOCX. Quill drafts variables and a questionnaire for your review. Save the workflow after you
            check the fields.
          </p>
          <div
            className={"wpReverseDrop" + (dragOver ? " isOver" : "")}
            onDragOver={(event) => {
              event.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(event) => {
              event.preventDefault();
              setDragOver(false);
              takeGolden(event.dataTransfer.files?.[0]);
            }}
          >
            <Upload aria-hidden="true" />
            <p>Drop a golden DOCX here, or choose a file.</p>
            <button
              type="button"
              className="outline"
              disabled={busy || saving || drafting}
              onClick={() => fileInput.current?.click()}
            >
              <FileUp aria-hidden="true" /> Choose DOCX
            </button>
            <input
              ref={fileInput}
              id="wp-golden-docx"
              type="file"
              hidden
              aria-label="Golden DOCX"
              accept=".docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
              onChange={(event) => {
                takeGolden(event.target.files?.[0]);
                event.target.value = "";
              }}
            />
          </div>
          {goldenFile && (
            <p className="wpReverseFile" role="status">
              Ready to draft from {goldenFile.name}.
            </p>
          )}
          <div className="wpActions">
            <button
              type="button"
              className="primary"
              disabled={!goldenFile || busy || saving || drafting}
              onClick={draftFromDocument}
            >
              {drafting ? "Drafting fields…" : "Draft fields"}
            </button>
          </div>
          {proposal && (
            <div className="wpReverseReview">
              <h3>Drafted fields</h3>
              <p className="clmSub">
                These fields stay in this review until you save. Edit labels, types, and the tagged template below.
              </p>
              {proposal.fields.length ? (
                <ul className="wpReverseFields">
                  {proposal.fields.map((field) => (
                    <li key={field.variable}>
                      <strong>{field.label}</strong>
                      <span>
                        {field.variable} · {TYPE_LABELS[field.type] || field.type}
                      </span>
                      {field.quote && <small>Quoted from the document: {field.quote}</small>}
                    </li>
                  ))}
                </ul>
              ) : (
                <p role="status">Add intake fields for this document, then save.</p>
              )}
            </div>
          )}
        </section>
      )}
      <aside className="clmCard wpBuilderList">
        <div className="clmCardHead">
          <h2>Workflows</h2>
          {canBuild && (
            <button type="button" className="outline" disabled={busy || saving} onClick={() => load("new")}>
              <Plus /> New workflow
            </button>
          )}
        </div>
        <div className="wpBuilderItems">
          {workflows.map((wf) => (
            <button
              key={wf.id}
              type="button"
              aria-pressed={selectedId === wf.id}
              disabled={busy || saving}
              onClick={() => load(wf.id)}
            >
              <Workflow />
              <span>
                <strong>{wf.name}</strong>
                <small>
                  {wf.questions?.length || 0} fields · Version {wf.version || 1}
                </small>
              </span>
            </button>
          ))}
        </div>
      </aside>
      <section className="clmCard wpBuilderEditor">
        <div className="clmCardHead">
          <h2>{selectedId === "new" ? "New workflow" : draft.name || "Workflow"}</h2>
          {draft.id && onPreview && (
            <button type="button" className="outline" onClick={() => onPreview(draft.id)}>
              Preview intake
            </button>
          )}
        </div>
        <p className="clmSub">
          Define typed fields, variable names, Show-if rules, and repeating lists. Intake renders this definition.
          Template check stays the publish gate.
        </p>
        {error && (
          <p className="wpError" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="wpResult" role="status">
            {notice}
          </p>
        )}
        <fieldset disabled={!canBuild || busy || saving} className="wpBuilderFields">
          <div className="govGrid">
            <label>
              Workflow name
              <input
                required
                value={draft.name}
                onChange={(e) => patch({ name: e.target.value, id: draft.id || slugId(e.target.value) })}
              />
            </label>
            <label>
              Workflow ID
              <input
                value={draft.id}
                onChange={(e) => patch({ id: e.target.value })}
                placeholder="wf-custom-intake"
              />
            </label>
            <label className="wpFull">
              Description
              <textarea
                rows={2}
                value={draft.description}
                onChange={(e) => patch({ description: e.target.value })}
              />
            </label>
          </div>
          <div className="clmCardHead">
            <h3>Intake fields</h3>
            <button
              type="button"
              className="outline"
              onClick={() => patch({ questions: [...draft.questions, emptyQuestion()] })}
            >
              <Plus /> Add field
            </button>
          </div>
          {draft.questions.map((question, index) => (
            <article className="wpQuestionCard" key={question.id || index}>
              <div className="clmCardHead">
                <strong>Field {index + 1}</strong>
                <div className="wpActions">
                  <button type="button" onClick={() => moveQuestion(index, -1)} disabled={index === 0} aria-label="Move field up">
                    <ArrowUp />
                  </button>
                  <button
                    type="button"
                    onClick={() => moveQuestion(index, 1)}
                    disabled={index === draft.questions.length - 1}
                    aria-label="Move field down"
                  >
                    <ArrowDown />
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      patch({ questions: draft.questions.filter((_, i) => i !== index) })
                    }
                    disabled={draft.questions.length === 1}
                    aria-label="Remove field"
                  >
                    <Trash2 />
                  </button>
                </div>
              </div>
              <div className="govGrid">
                <label>
                  Label
                  <input
                    value={question.label}
                    onChange={(e) => patchQuestion(index, { label: e.target.value })}
                  />
                </label>
                <label>
                  Variable name
                  <input
                    value={question.variable}
                    onChange={(e) => patchQuestion(index, { variable: e.target.value })}
                    placeholder="counterpartyName"
                  />
                </label>
                <label>
                  Field type
                  <select
                    value={question.type}
                    onChange={(e) => patchQuestion(index, { type: e.target.value })}
                  >
                    {QUESTION_TYPES.map((type) => (
                      <option key={type} value={type}>
                        {TYPE_LABELS[type]}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="clmCheck">
                  <input
                    type="checkbox"
                    checked={question.required}
                    onChange={(e) => patchQuestion(index, { required: e.target.checked })}
                  />
                  Required
                </label>
                {question.type === "single_select" && (
                  <label className="wpFull">
                    Choices, one per line
                    <textarea
                      rows={3}
                      value={question.choicesText}
                      onChange={(e) => patchQuestion(index, { choicesText: e.target.value })}
                    />
                  </label>
                )}
                {question.type === "entity_ref" && (
                  <label>
                    Source list variable
                    <select
                      value={question.sourceVariable}
                      onChange={(e) => patchQuestion(index, { sourceVariable: e.target.value })}
                    >
                      <option value="">Choose a repeating list</option>
                      {draft.questions
                        .filter((item) => item.type === "repeating_item" && item.variable)
                        .map((item) => (
                          <option key={item.variable} value={item.variable}>
                            {item.label || item.variable}
                          </option>
                        ))}
                    </select>
                  </label>
                )}
              </div>
              {question.type === "repeating_item" && (
                <div className="wpRepeatEditor">
                  <div className="clmCardHead">
                    <h4>Repeating fields</h4>
                    <button
                      type="button"
                      className="outline"
                      onClick={() =>
                        patchQuestion(index, { attributes: [...question.attributes, emptyAttribute()] })
                      }
                    >
                      <Plus /> Add repeating field
                    </button>
                  </div>
                  {question.attributes.map((attr, attrIndex) => (
                    <div className="govGrid" key={attrIndex}>
                      <label>
                        Field label
                        <input
                          value={attr.label}
                          onChange={(e) =>
                            patchQuestion(index, {
                              attributes: question.attributes.map((item, i) =>
                                i === attrIndex ? { ...item, label: e.target.value } : item,
                              ),
                            })
                          }
                        />
                      </label>
                      <label>
                        Variable name
                        <input
                          value={attr.variable}
                          onChange={(e) =>
                            patchQuestion(index, {
                              attributes: question.attributes.map((item, i) =>
                                i === attrIndex ? { ...item, variable: e.target.value } : item,
                              ),
                            })
                          }
                        />
                      </label>
                      <label>
                        Field type
                        <select
                          value={attr.type}
                          onChange={(e) =>
                            patchQuestion(index, {
                              attributes: question.attributes.map((item, i) =>
                                i === attrIndex ? { ...item, type: e.target.value } : item,
                              ),
                            })
                          }
                        >
                          {["text", "email", "number", "date", "boolean"].map((type) => (
                            <option key={type} value={type}>
                              {TYPE_LABELS[type]}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="clmCheck">
                        <input
                          type="checkbox"
                          checked={attr.required}
                          onChange={(e) =>
                            patchQuestion(index, {
                              attributes: question.attributes.map((item, i) =>
                                i === attrIndex ? { ...item, required: e.target.checked } : item,
                              ),
                            })
                          }
                        />
                        Required
                      </label>
                    </div>
                  ))}
                </div>
              )}
              <label className="clmCheck">
                <input
                  type="checkbox"
                  checked={question.showIfEnabled}
                  onChange={(e) => patchQuestion(index, { showIfEnabled: e.target.checked })}
                />
                Show if
              </label>
              {question.showIfEnabled && (
                <div className="govGrid">
                  {question.showIfText ? (
                    <label className="wpFull">
                      Condition
                      <input
                        value={question.showIfText}
                        onChange={(e) => patchQuestion(index, { showIfText: e.target.value })}
                      />
                    </label>
                  ) : (
                    <>
                      <label>
                        When
                        <select
                          value={question.showIfVariable}
                          onChange={(e) => patchQuestion(index, { showIfVariable: e.target.value })}
                        >
                          <option value="">Choose a variable</option>
                          {variables
                            .filter((name) => name !== question.variable)
                            .map((name) => (
                              <option key={name} value={name}>
                                {name}
                              </option>
                            ))}
                        </select>
                      </label>
                      <label>
                        Comparison
                        <select
                          value={question.showIfOp}
                          onChange={(e) => patchQuestion(index, { showIfOp: e.target.value })}
                        >
                          {OPS.map(([value, label]) => (
                            <option key={value} value={value}>
                              {label}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label>
                        Value
                        <input
                          value={question.showIfValue}
                          onChange={(e) => patchQuestion(index, { showIfValue: e.target.value })}
                        />
                      </label>
                    </>
                  )}
                </div>
              )}
            </article>
          ))}
          <div className="clmCardHead">
            <h3>Document template</h3>
            <button
              type="button"
              className="outline"
              onClick={() =>
                patch({
                  templates: [
                    ...draft.templates,
                    {
                      id: `tpl-${Math.random().toString(36).slice(2, 8)}`,
                      name: "Agreement",
                      outputTitleTemplate: "{{ counterpartyName }}.docx",
                      outputMode: "docx",
                      hideFromRequester: false,
                      generateWhen: "true",
                      generateMultipleFor: "",
                      body: "",
                    },
                  ],
                })
              }
            >
              <Plus /> Add template
            </button>
          </div>
          {draft.templates.map((tpl, index) => (
            <div className="wpTemplateCard" key={tpl.id}>
              <label>
                Template name
                <input
                  value={tpl.name}
                  onChange={(e) =>
                    patch({
                      templates: draft.templates.map((item, i) =>
                        i === index ? { ...item, name: e.target.value } : item,
                      ),
                    })
                  }
                />
              </label>
              <label>
                Template text
                <textarea
                  rows={8}
                  value={tpl.body}
                  onChange={(e) =>
                    patch({
                      templates: draft.templates.map((item, i) =>
                        i === index ? { ...item, body: e.target.value } : item,
                      ),
                    })
                  }
                  placeholder="Use {{ variableName }} for intake answers."
                />
              </label>
            </div>
          ))}
        </fieldset>
        {canBuild ? (
          <button type="button" className="primary" disabled={busy || saving} onClick={save}>
            <Save /> {saving ? "Saving…" : "Save workflow"}
          </button>
        ) : (
          <p className="clmSub">View only · Owners can define workflows.</p>
        )}
      </section>
    </div>
  );
}
