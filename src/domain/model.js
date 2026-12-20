import {
  CLAUSE_REWRITE_VERSION,
  COMMENT_DRAFT_VERSION,
  COVER_EMAIL_VERSION,
  FIRST_PASS_VERSION,
  PLAYBOOK_GENERATE_VERSION,
  PLAYBOOK_RUN_VERSION,
  PROMPT_VERSION,
  REDLINE_REVIEW_VERSION,
} from "./prompts.js";

export {
  CLAUSE_REWRITE_VERSION,
  COMMENT_DRAFT_VERSION,
  COVER_EMAIL_VERSION,
  FIRST_PASS_VERSION,
  PLAYBOOK_GENERATE_VERSION,
  PLAYBOOK_RUN_VERSION,
  PROMPT_VERSION,
  REDLINE_REVIEW_VERSION,
};

export const briefSchema = {
  type: "object",
  required: ["answer", "citations"],
  properties: {
    answer: { type: "string", minLength: 1, maxLength: 1200 },
    citations: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        required: ["clauseId", "start", "end", "quote"],
        properties: {
          clauseId: { type: "string", minLength: 1, maxLength: 80 },
          start: { type: "integer", minimum: 0 },
          end: { type: "integer", minimum: 1 },
          quote: { type: "string", minLength: 1, maxLength: 100000 },
        },
      },
    },
  },
};

export const firstPassSchema = {
  type: "object",
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        required: ["clauseId", "start", "end", "quote", "after", "reason", "priority"],
        properties: {
          clauseId: { type: "string", minLength: 1, maxLength: 80 },
          start: { type: "integer", minimum: 0 },
          end: { type: "integer", minimum: 0 },
          quote: { type: "string", minLength: 1, maxLength: 100000 },
          after: { type: "string", minLength: 1, maxLength: 100000 },
          reason: { type: "string", minLength: 1, maxLength: 2000 },
          priority: { type: "string", minLength: 1, maxLength: 20 },
          title: { type: "string", minLength: 1, maxLength: 200 },
          fallback: { type: "string", maxLength: 100000 },
          attachment: {
            type: "object",
            required: ["id", "start", "end", "quote"],
            properties: {
              id: { type: "string", minLength: 1, maxLength: 80 },
              name: { type: "string", maxLength: 200 },
              start: { type: "integer", minimum: 0 },
              end: { type: "integer", minimum: 1 },
              quote: { type: "string", minLength: 1, maxLength: 100000 },
            },
          },
        },
      },
    },
  },
};

export const playbookGenerateSchema = {
  type: "object",
  required: ["rules"],
  properties: {
    rules: {
      type: "array",
      maxItems: 8,
      items: {
        type: "object",
        required: ["name", "instruction"],
        properties: {
          id: { type: "string", minLength: 1, maxLength: 80 },
          name: { type: "string", minLength: 1, maxLength: 120 },
          instruction: { type: "string", minLength: 1, maxLength: 2000 },
          preferred: { type: "string", maxLength: 2000 },
          fallback: { type: "string", maxLength: 2000 },
          unacceptable: {
            type: "array",
            maxItems: 8,
            items: { type: "string", minLength: 1, maxLength: 500 },
          },
          priority: { type: "string", minLength: 1, maxLength: 20 },
          escalation: { type: "string", maxLength: 1000 },
        },
      },
    },
  },
};

export const redlineReviewSchema = {
  type: "object",
  required: ["summary", "items"],
  properties: {
    summary: { type: "string", minLength: 1, maxLength: 2000 },
    items: {
      type: "array",
      maxItems: 80,
      items: {
        type: "object",
        required: ["id"],
        properties: {
          id: { type: "string", minLength: 1, maxLength: 80 },
          recommendation: { type: "string", maxLength: 20 },
          reason: { type: "string", maxLength: 2000 },
          reviseAfter: { type: "string", maxLength: 100000 },
        },
      },
    },
  },
};

export const clauseRewriteSchema = {
  type: "object",
  required: ["after", "reason"],
  properties: {
    after: { type: "string", minLength: 1, maxLength: 100000 },
    reason: { type: "string", minLength: 1, maxLength: 2000 },
  },
};

export const commentDraftSchema = {
  type: "object",
  required: ["text", "audience"],
  properties: {
    text: { type: "string", minLength: 1, maxLength: 5000 },
    audience: { type: "string", minLength: 1, maxLength: 20 },
  },
};

export const coverEmailSchema = {
  type: "object",
  required: ["subject", "body"],
  properties: {
    subject: { type: "string", minLength: 1, maxLength: 200 },
    body: { type: "string", minLength: 40, maxLength: 8000 },
  },
};

export const playbookRunSchema = {
  type: "object",
  required: ["findings"],
  properties: {
    findings: {
      type: "array",
      maxItems: 40,
      items: {
        type: "object",
        required: ["ruleId", "outcome", "reason"],
        properties: {
          ruleId: { type: "string", minLength: 1, maxLength: 80 },
          clauseId: { type: "string", minLength: 1, maxLength: 80 },
          start: { type: "integer", minimum: 0 },
          end: { type: "integer", minimum: 0 },
          quote: { type: "string", maxLength: 100000 },
          outcome: { type: "string", minLength: 1, maxLength: 40 },
          after: { type: "string", maxLength: 100000 },
          reason: { type: "string", minLength: 1, maxLength: 2000 },
          priority: { type: "string", minLength: 1, maxLength: 20 },
        },
      },
    },
  },
};

const secretLike = /(?:bearer\s+)[a-z0-9._\-]+/gi;

export function redact(value, secrets = []) {
  let text = String(value ?? "");
  for (const secret of secrets)
    if (secret) text = text.split(secret).join("[redacted]");
  return text.replace(secretLike, "Bearer [redacted]");
}

function fail(message) {
  throw Object.assign(new Error(message), { status: 502 });
}

function checkType(schema, value, path) {
  if (schema.type === "object") {
    if (!value || typeof value !== "object" || Array.isArray(value))
      fail(`Invalid ${path}.`);
    for (const key of schema.required || [])
      if (!(key in value)) fail(`Missing ${path}.${key}.`);
    for (const [key, child] of Object.entries(schema.properties || {}))
      if (key in value) checkType(child, value[key], `${path}.${key}`);
    return;
  }
  if (schema.type === "array") {
    if (!Array.isArray(value)) fail(`Invalid ${path}.`);
    if (schema.maxItems != null && value.length > schema.maxItems)
      fail(`Invalid ${path}.`);
    value.forEach((item, i) => checkType(schema.items, item, `${path}[${i}]`));
    return;
  }
  if (schema.type === "string") {
    if (typeof value !== "string") fail(`Invalid ${path}.`);
    if (schema.minLength != null && value.length < schema.minLength)
      fail(`Invalid ${path}.`);
    if (schema.maxLength != null && value.length > schema.maxLength)
      fail(`Invalid ${path}.`);
    return;
  }
  if (schema.type === "integer") {
    if (!Number.isInteger(value)) fail(`Invalid ${path}.`);
    if (schema.minimum != null && value < schema.minimum)
      fail(`Invalid ${path}.`);
  }
}

export function validateSchema(schema, value) {
  const parsed = typeof value === "string" ? parseJson(value) : value;
  checkType(schema, parsed, "output");
  return parsed;
}

function parseJson(text) {
  const trimmed = String(text)
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/, "");
  try {
    return JSON.parse(trimmed);
  } catch {
    fail("Model output was not valid JSON.");
  }
}

function abortError() {
  return Object.assign(new Error("Model request timed out."), {
    status: 504,
    timeout: true,
  });
}

export const DEFAULT_AI_MODEL = "gpt-5.4";
export const OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";
export const DEFAULT_AI_TIMEOUT_MS = 30000;

const ALWAYS_REASONING_MODEL =
  /^(?:o[134](?:-|$)|gpt-5(?:$|-mini|-nano|-pro|-chat)|gpt-6(?:$|\.\d+)?-(?:astra|sol)\b|.*-pro(?:-|$))/i;
const DEFAULT_REASONING_MODEL =
  /^(?:o[134](?:-|$)|gpt-5(?:$|-)|gpt-5\.[5-9]|gpt-5\.\d{2}|gpt-[6-9]|gpt-\d{2})/i;
const NO_TEMPERATURE_MODEL = /-chat(?:-|$)/i;

export function supportsTemperature(model, reasoningEffort = "") {
  const id = String(model || "").trim();
  const effort = String(reasoningEffort || "")
    .trim()
    .toLowerCase();
  if (NO_TEMPERATURE_MODEL.test(id)) return false;
  if (effort && effort !== "none") return false;
  if (ALWAYS_REASONING_MODEL.test(id)) return false;
  if (DEFAULT_REASONING_MODEL.test(id)) return effort === "none";
  return true;
}

export async function complete(
  provider,
  request,
  { timeoutMs = DEFAULT_AI_TIMEOUT_MS, secrets = [] } = {},
) {
  if (!provider?.complete) fail("No model provider is configured.");
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const result = await Promise.race([
      provider.complete({ ...request, signal: controller.signal }),
      new Promise((_, reject) => {
        controller.signal.addEventListener(
          "abort",
          () => reject(abortError()),
          { once: true },
        );
      }),
    ]);
    return request.schema ? validateSchema(request.schema, result) : result;
  } catch (error) {
    if (error?.timeout || controller.signal.aborted) throw abortError();
    const wrapped = new Error(
      redact(error.message || "Model request failed.", secrets),
    );
    wrapped.status = error.status || 502;
    throw wrapped;
  } finally {
    clearTimeout(timer);
  }
}

function firstPassTarget(data) {
  const blocked = new Set(
    (data?.regex || [])
      .filter((row) => ["Flagged", "Pending", "Passed"].includes(row.outcome) && row.clauseId)
      .map((row) => row.clauseId),
  );
  const allowed = Array.isArray(data?.changedIds) ? new Set(data.changedIds) : null;
  return (data?.clauses || []).find(
    (clause) =>
      clause.kind === "p" &&
      clause.text?.trim() &&
      !clause.nativeOnly &&
      !blocked.has(clause.id) &&
      (!allowed || allowed.has(clause.id)) &&
      !titleLike(clause),
  );
}

function titleLike(clause) {
  const text = String(clause?.text || "").trim();
  return text.length > 0 && text.length < 80 && !/[.;:]/.test(text) && !/\b(?:shall|will|must|shall not)\b/i.test(text);
}

function playbookGenerateFake(data, mode) {
  if (mode === "empty") return { rules: [] };
  if (mode === "schema") return { text: "unstructured" };
  const lines = String(data?.text || "")
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 24)
    .slice(0, 2);
  const source = lines.length ? lines : ["Each party shall protect confidential information of the other."];
  return {
    rules: source.map((line, index) => ({
      id: `pb:draft-${index + 1}`,
      name: `Draft rule ${index + 1}`,
      instruction: `Check whether the contract includes this position: ${line.slice(0, 180)}`,
      preferred: line.slice(0, 400),
      fallback: "",
      unacceptable: [],
      priority: "Medium",
      escalation: "Review this generated rule before saving the playbook.",
    })),
  };
}

function playbookRunFake(data, mode) {
  if (mode === "schema") return { text: "unstructured" };
  if (mode === "invalid")
    return {
      findings: [
        {
          ruleId: data.rules?.[0]?.id || "pb:draft-1",
          clauseId: data.clauses?.[0]?.id || "p1",
          start: 0,
          end: 4,
          quote: "nope",
          outcome: "Flagged",
          after: "Invented rewrite.",
          reason: "Invented span.",
          priority: "High",
        },
      ],
    };
  const findings = [];
  for (const rule of data?.rules || []) {
    for (const clause of data?.clauses || []) {
      if (clause.kind && clause.kind !== "p") continue;
      if (rule.preferred && clause.text.toLowerCase().includes(String(rule.preferred).toLowerCase())) {
        findings.push({
          ruleId: rule.id,
          clauseId: clause.id,
          start: 0,
          end: clause.text.length,
          quote: clause.text,
          outcome: "Passed",
          after: clause.text,
          reason: "Preferred wording is present.",
          priority: rule.priority || "Medium",
        });
        break;
      }
    }
  }
  return { findings };
}

function redlineReviewFake(data, mode) {
  if (mode === "schema") return { text: "unstructured" };
  const items = (data?.items || []).map((item) => {
    const row = {
      id: item.id,
      reason: item.covered
        ? "Playbook comparison of the redlined wording."
        : "Uncovered redline. No automatic action.",
    };
    if (item.covered && !item.nativeOnly && item.recommendation) row.recommendation = item.recommendation;
    return row;
  });
  return {
    summary: `${items.length} redline${items.length === 1 ? "" : "s"} summarized. Recommendations are not applied.`,
    items,
  };
}

function clauseRewriteFake(data, mode) {
  if (mode === "schema") return { text: "unstructured" };
  const clause = data?.clause;
  if (!clause?.text) return { after: "Rewritten clause.", reason: "No source paragraph." };
  if (/mutual/i.test(data.instruction || "") && /indemnif/i.test(clause.text)) {
    return {
      after: clause.text
        .replace(/^Client shall defend and indemnify Provider/i, "Each party shall defend and indemnify the other party")
        .replace(/Client['’]s breach/i, "its own breach"),
      reason: "Make the indemnity mutual.",
    };
  }
  return {
    after: `${clause.text} ${String(data.instruction || "Revised wording.").trim()}`.replace(/\s+/g, " ").trim(),
    reason: "Rewrite from the reviewer instruction.",
  };
}

function commentDraftFake(data, mode) {
  if (mode === "schema") return { text: "unstructured" };
  const audience = data?.style === "counterparty" ? "external" : "internal";
  const visible = (data?.threads || [])
    .filter((thread) => audience !== "external" || thread.audience !== "internal")
    .map((thread) => thread.text)
    .filter(Boolean);
  let text =
    audience === "external"
      ? `Please confirm this clause: “${String(data?.clause?.text || "").slice(0, 180)}”.`
      : `Internal draft · ${String(data?.clause?.text || "").slice(0, 180)}`;
  if (visible.length) text += ` ${visible.join(" · ")}`;
  return { text: text.trim(), audience };
}

function coverEmailFake(data, mode) {
  if (mode === "schema") return { text: "unstructured" };
  if (mode === "invalid") {
    return {
      subject: "Walk-away terms",
      body: "Please accept our walk-away threshold. Market standard is 80% of deals.",
    };
  }
  const body = String(data?.deterministicBody || "").trim();
  return {
    subject: String(data?.subject || "Markup").slice(0, 200),
    body: body.length >= 40 ? body : `${body}\n\nPlease review the attached draft.`.trim(),
  };
}

function firstPassFake(data, mode) {
  if (mode === "empty") return { findings: [] };
  if (mode === "schema") return { text: "unstructured" };
  const clause = firstPassTarget(data);
  if (!clause) return { findings: [] };
  const finding = {
    clauseId: clause.id,
    start: 0,
    end: clause.text.length,
    quote: clause.text,
    after: `${clause.text} Any change in scope must be agreed in writing.`,
    reason: "Scope changes should be recorded in a signed writing.",
    priority: "Medium",
    title: "Require written scope changes",
  };
  const attachment = data?.attachments?.[0];
  if (attachment?.text) {
    const quote = attachment.text.slice(0, Math.min(attachment.text.length, 120));
    finding.attachment = {
      id: attachment.id,
      name: attachment.name,
      start: 0,
      end: quote.length,
      quote,
    };
    finding.reason = `Project attachment ${attachment.name} states: “${quote}”`;
    finding.title = "Align with project attachment";
  }
  if (mode === "invalid")
    return {
      findings: [{ ...finding, quote: "not in this contract" }],
    };
  if (mode === "duplicate")
    return {
      findings: [
        finding,
        {
          ...finding,
          after: `${clause.text} Scope changes require written approval from both parties.`,
          title: "Require dual approval for scope changes",
        },
      ],
    };
  return { findings: [finding] };
}

export function fakeProvider({ mode = "cite", delayMs = 0 } = {}) {
  return {
    name: "fake",
    async complete({ input, signal }) {
      if (delayMs)
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, delayMs);
          signal?.addEventListener(
            "abort",
            () => {
              clearTimeout(timer);
              reject(abortError());
            },
            { once: true },
          );
        });
      const data = typeof input === "string" ? JSON.parse(input) : input;
      if (data?.task === "first-pass") return firstPassFake(data, mode);
      if (data?.task === "playbook-generate") return playbookGenerateFake(data, mode);
      if (data?.task === "playbook-run") return playbookRunFake(data, mode);
      if (data?.task === "redline-review") return redlineReviewFake(data, mode);
      if (data?.task === "clause-rewrite") return clauseRewriteFake(data, mode);
      if (data?.task === "comment-draft") return commentDraftFake(data, mode);
      if (data?.task === "cover-email") return coverEmailFake(data, mode);
      const span = data?.spans?.[0];
      if (!span) return { answer: "", citations: [] };
      if (mode === "invalid")
        return {
          answer: "The contract uses invented wording.",
          citations: [
            {
              clauseId: span.clauseId,
              start: span.start,
              end: span.end,
              quote: "not in this contract",
            },
          ],
        };
      if (mode === "empty") return { answer: "No citation.", citations: [] };
      if (mode === "schema") return { text: "unstructured" };
      return {
        answer: span.quote,
        citations: [
          {
            clauseId: span.clauseId,
            start: span.start,
            end: span.end,
            quote: span.quote,
          },
        ],
      };
    },
  };
}

export function httpProvider({
  endpoint,
  key,
  model,
  reasoningEffort = "",
  fetchImpl = fetch,
}) {
  const effort = String(reasoningEffort || "")
    .trim()
    .toLowerCase();
  return {
    name: "configured",
    model,
    service: endpoint === OPENAI_ENDPOINT ? "OpenAI" : "Custom provider",
    async complete({ system, input, signal }) {
      const payloadBody = {
        model,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: system },
          { role: "user", content: input },
        ],
      };
      if (effort) payloadBody.reasoning_effort = effort;
      if (supportsTemperature(model, effort)) payloadBody.temperature = 0;
      const response = await fetchImpl(endpoint, {
        method: "POST",
        redirect: "error",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify(payloadBody),
        signal,
      });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok)
        fail(
          redact(
            payload.error?.message || "Model provider rejected the request.",
            [key],
          ),
        );
      const content = payload.choices?.[0]?.message?.content;
      if (!content) fail("Model provider returned no answer.");
      return content;
    },
  };
}

export function resolveProvider(env = process.env, override) {
  if (override) return override;
  const name = String(env.QUILL_AI_PROVIDER || "")
    .trim()
    .toLowerCase();
  if (name === "fake") return fakeProvider();
  // Never forward an ambient OpenAI credential to a custom gateway.
  const custom = env.QUILL_AI_ENDPOINT?.trim();
  const endpoint = custom || OPENAI_ENDPOINT;
  const key = (custom && env.QUILL_AI_KEY?.trim()) || (endpoint === OPENAI_ENDPOINT && env.OPENAI_API_KEY?.trim());
  if (key)
    return httpProvider({
      endpoint,
      key,
      model: env.QUILL_AI_MODEL || DEFAULT_AI_MODEL,
      reasoningEffort: env.QUILL_AI_REASONING_EFFORT || "",
    });
  return null;
}

export function providerLabel(provider) {
  if (!provider) return "none";
  return provider.name === "fake" ? "fake" : "configured";
}
