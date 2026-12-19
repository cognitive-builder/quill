import {
  FIRST_PASS_VERSION,
  PLAYBOOK_GENERATE_VERSION,
  PLAYBOOK_RUN_VERSION,
  PROMPT_VERSION,
} from "./prompts.js";

export { FIRST_PASS_VERSION, PLAYBOOK_GENERATE_VERSION, PLAYBOOK_RUN_VERSION, PROMPT_VERSION };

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

export async function complete(
  provider,
  request,
  { timeoutMs = 8000, secrets = [] } = {},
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

function snippet(quote) {
  return quote.length > 220 ? `${quote.slice(0, 217).trimEnd()}…` : quote;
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
      (!allowed || allowed.has(clause.id)),
  );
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
        answer: `The accepted contract language states: “${snippet(span.quote)}”`,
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

export function httpProvider({ endpoint, key, model, fetchImpl = fetch }) {
  return {
    name: "configured",
    async complete({ system, input, signal }) {
      const response = await fetchImpl(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${key}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          response_format: { type: "json_object" },
          messages: [
            { role: "system", content: system },
            { role: "user", content: input },
          ],
        }),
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
  const key = env.QUILL_AI_KEY;
  const endpoint = env.QUILL_AI_ENDPOINT;
  if (key && endpoint)
    return httpProvider({
      endpoint,
      key,
      model: env.QUILL_AI_MODEL || "gpt-4o-mini",
    });
  return null;
}

export function providerLabel(provider) {
  if (!provider) return "none";
  return provider.name === "fake" ? "fake" : "configured";
}
