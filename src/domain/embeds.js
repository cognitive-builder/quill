// Hosted embed helpers. Widgets quote verified review evidence and cited answers only.

export const EMBED_KINDS = ["contract", "ask", "intake"];
export const EMBED_SOURCE = "quill-embed";

export function verifiedFindings(review) {
  return (review?.findings || []).filter((row) => row?.evidence?.quote && row.evidence.clauseId);
}

export function verifiedCitations(answer) {
  return (answer?.evidence || answer?.citations || []).filter((row) => row?.quote);
}

export function publicIntakeWorkflow(workflow) {
  return {
    id: workflow.id,
    name: workflow.name,
    description: workflow.description || "",
    questions: (workflow.questions || []).map((question) => ({
      id: question.id,
      variable: question.variable,
      type: question.type,
      label: question.label,
      required: Boolean(question.required),
      choices: Array.isArray(question.choices) ? question.choices : [],
      attributes: Array.isArray(question.attributes)
        ? question.attributes.map((attr) => ({
            variable: attr.variable,
            type: attr.type,
            label: attr.label,
            required: Boolean(attr.required),
          }))
        : [],
    })),
  };
}

export function embedSnippet({ origin = "http://127.0.0.1:4180", kind = "contract", id = "sample", workflow = "wf-mutual-nda" } = {}) {
  const params = new URLSearchParams({ kind });
  if (kind === "intake") params.set("workflow", workflow);
  else params.set("id", id);
  const src = `${origin.replace(/\/$/, "")}/embed.html?${params}`;
  const title = kind === "intake" ? "Quill intake" : kind === "ask" ? "Quill cited question" : "Quill contract summary";
  return `<iframe src="${src}" title="${title}" width="100%" height="640" loading="lazy"></iframe>`;
}
