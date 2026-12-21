const text = (value, max) => typeof value === "string" && value.length <= max;

export const PROJECT_LIMITS = {
  name: 100,
  instructions: 5000,
  attachmentName: 200,
  attachmentText: 50000,
  attachments: 12,
};

export function projectIdOk(id) {
  return typeof id === "string" && /^[a-z0-9-]{1,60}$/.test(id);
}

export function validateProject(project) {
  if (!project || typeof project !== "object") throw Object.assign(new Error("Invalid project."), { status: 400 });
  if (!projectIdOk(project.id)) throw Object.assign(new Error("Invalid project."), { status: 400 });
  if (!text(project.name, PROJECT_LIMITS.name) || !project.name.trim())
    throw Object.assign(new Error("Enter a project name."), { status: 400 });
  if (!text(project.instructions || "", PROJECT_LIMITS.instructions))
    throw Object.assign(new Error("Standing instructions must be 5,000 characters or less."), { status: 400 });
  if (!Array.isArray(project.reviewIds) || project.reviewIds.some((id) => !projectIdOk(id)))
    throw Object.assign(new Error("Invalid project."), { status: 400 });
  if (!Array.isArray(project.attachments) || project.attachments.length > PROJECT_LIMITS.attachments)
    throw Object.assign(new Error("A project can keep 12 attachments."), { status: 400 });
  for (const item of project.attachments) {
    if (!projectIdOk(item?.id) || !text(item.name, PROJECT_LIMITS.attachmentName) || !item.name.trim())
      throw Object.assign(new Error("Invalid attachment."), { status: 400 });
    if (!Number.isInteger(item.chars) || item.chars < 1 || item.chars > PROJECT_LIMITS.attachmentText)
      throw Object.assign(new Error("Invalid attachment."), { status: 400 });
  }
  return project;
}

export function validateAttachment(file) {
  if (!file || typeof file !== "object") throw Object.assign(new Error("Invalid attachment."), { status: 400 });
  if (!projectIdOk(file.id) || !projectIdOk(file.projectId))
    throw Object.assign(new Error("Invalid attachment."), { status: 400 });
  if (!text(file.name, PROJECT_LIMITS.attachmentName) || !file.name.trim())
    throw Object.assign(new Error("Choose a TXT or DOCX file."), { status: 400 });
  if (!text(file.text, PROJECT_LIMITS.attachmentText) || !file.text.trim())
    throw Object.assign(new Error("No text found in this file."), { status: 400 });
  return file;
}

export function publicProject(project, attachments = []) {
  if (!project) return null;
  const files = new Map(attachments.map((file) => [file.id, file]));
  return {
    id: project.id,
    name: project.name,
    instructions: project.instructions || "",
    reviewIds: [...(project.reviewIds || [])],
    createdAt: project.createdAt,
    updatedAt: project.updatedAt,
    author: project.author,
    attachments: (project.attachments || []).map((item) => {
      const file = files.get(item.id);
      return {
        id: item.id,
        name: item.name,
        chars: item.chars,
        createdAt: item.createdAt,
        text: file?.text || "",
      };
    }),
  };
}

export function applyProjectSettings(settings = {}, project, attachments = []) {
  const next = { ...settings };
  delete next.attachments;
  if (!project) {
    delete next.projectId;
    delete next.projectInstructions;
    delete next.projectContext;
    return next;
  }
  const context = attachments
    .map((file) => file.text)
    .filter(Boolean)
    .join("\n\n")
    .slice(0, 100000);
  return {
    ...next,
    projectId: project.id,
    projectInstructions: project.instructions || "",
    projectContext: context,
    attachments: attachments.map(({ id, name, text }) => ({ id, name, text })),
  };
}

export function stripProjectRuntime(settings = {}) {
  const next = { ...settings };
  delete next.attachments;
  delete next.projectContext;
  delete next.projectInstructions;
  delete next.workspacePolicy;
  return next;
}

export function locateAttachmentCitation(attachments, citation) {
  const file = (attachments || []).find((item) => item.id === citation?.id);
  if (!file?.text) return null;
  const start = citation.start;
  const end = citation.end;
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 || end > file.text.length || start >= end)
    return null;
  const quote = file.text.slice(start, end);
  if (citation.quote !== quote) return null;
  return {
    id: file.id,
    name: file.name,
    start,
    end,
    quote,
  };
}

export function definedTerms(doc) {
  const defined = [];
  const seen = new Set();
  for (const [index, clause] of (doc.clauses || []).entries()) {
    if (!clause?.text) continue;
    const pattern =
      /\(\s*(?:the\s+)?[“"]([^”"]{2,80})[”"]\s*\)|[“"]([^”"]{2,80})[”"]\s+(?:means|shall mean)/gi;
    for (const match of clause.text.matchAll(pattern)) {
      const term = (match[1] || match[2] || "").trim();
      const key = term.toLowerCase();
      if (!term || seen.has(key)) continue;
      seen.add(key);
      defined.push({
        term,
        clauseId: clause.id,
        paragraph: index + 1,
        quote: clause.text,
        start: match.index,
        end: match.index + match[0].length,
      });
    }
  }
  return defined;
}
