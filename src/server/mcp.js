// Native Model Context Protocol (MCP) Server — JSON-RPC 2.0 over Streamable HTTP (/mcp) & stdio (Layer 6 / ADR-005).
// Exposes Quill's deterministic, citation-verified legal tools to Claude Desktop, Cursor, or any MCP client.

import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import { Workspace } from "./access.js";
import { create } from "./state.js";
import { checkConsistency } from "../domain/consistency.js";
import { checkHygiene } from "../domain/hygiene.js";
import { playbookVisibleTo, resolvePlaybook, starterMsa } from "../domain/playbook.js";
import { createMatrix } from "../domain/matrix.js";
import { createWorkflowSession, seedWorkflows } from "../domain/workflows.js";
import { appendProvenanceEntry, createProvenanceLedger, verifyProvenanceChain } from "../domain/provenance.js";
import { loadHandbook } from "./handbook.js";
import {
  answerCitedQuestion,
  lifecycleSnapshot,
  playbookSnapshot,
  reviewSnapshot,
} from "./platform.js";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export const MCP_TOOLS = [
  {
    name: "quill_check_consistency",
    description: "Run Quill deterministic defined-term, cross-reference, and numbering consistency QA on a contract.",
    inputSchema: {
      type: "object",
      properties: { docId: { type: "string", description: "Workspace document ID (default: 'sample')" } },
    },
  },
  {
    name: "quill_check_hygiene",
    description: "Run Quill drafting hygiene gate (placeholders, entity mismatches, missing schedules) on a contract.",
    inputSchema: {
      type: "object",
      properties: { docId: { type: "string", description: "Workspace document ID (default: 'sample')" } },
    },
  },
  {
    name: "quill_evaluate_playbook",
    description: "Score a contract against its active 4-rung playbook ladder, deal-value risk math, and Accept? triage.",
    inputSchema: {
      type: "object",
      properties: { docId: { type: "string", description: "Workspace document ID (default: 'sample')" } },
    },
  },
  {
    name: "quill_review",
    description: "Read the current deterministic review findings, verified evidence spans, and scope disclosure for a matter.",
    inputSchema: {
      type: "object",
      properties: { docId: { type: "string", description: "Workspace document ID (default: 'sample')" } },
    },
  },
  {
    name: "quill_brief_qa",
    description: "Answer a question about a contract using Quill's deterministic clause-grounded brief Q&A with verified citations.",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        docId: { type: "string", description: "Workspace document ID (default: 'sample')" },
        question: { type: "string", description: "Legal question about the contract" },
      },
    },
  },
  {
    name: "quill_cited_qa",
    description: "Ask a cited question against a matter, the accessible portfolio, or the platform handbook. Answers quote recorded sources only.",
    inputSchema: {
      type: "object",
      required: ["question"],
      properties: {
        question: { type: "string", description: "Question about recorded contract or handbook text" },
        docId: { type: "string", description: "Workspace document ID for document scope (default: 'sample')" },
        scope: { type: "string", description: "document, portfolio, or handbook" },
      },
    },
  },
  {
    name: "quill_lifecycle",
    description: "Read a matter lifecycle state, Currently with, allowed transitions, and the Activate Contract gate.",
    inputSchema: {
      type: "object",
      properties: { docId: { type: "string", description: "Workspace document ID (default: 'sample')" } },
    },
  },
  {
    name: "quill_matrix_extract",
    description: "Extract typed tabular review fields with verified exact citations across one or more workspace contracts.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", description: "Optional matrix title" },
        docIds: { type: "array", items: { type: "string" }, description: "Optional subset of document IDs" },
      },
    },
  },
  {
    name: "quill_prefill_workflow",
    description: "Evaluate a guided intake workflow with partial answers and return Paper Deflection routing & validation.",
    inputSchema: {
      type: "object",
      required: ["workflowId"],
      properties: {
        workflowId: { type: "string", description: "Starter or custom workflow ID (e.g. 'wf-mutual-nda')" },
        answers: { type: "object", description: "Pre-filled questionnaire answers" },
      },
    },
  },
  {
    name: "quill_verify_provenance",
    description: "Cryptographically verify Quill's SHA-256 hash-chained AI & governance provenance ledger.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

export function createMcpServer({
  store,
  getWorkflows,
  getProvenance,
  recordProvenance,
  resolvePlaybookFor,
  loadLifecycleContext,
  getWorkspacePolicy = () => null,
  aiEnabled = () => false,
} = {}) {
  const loadDoc = (docId = "sample") => {
    const id = String(docId || "sample");
    if (!store.has(id)) {
      throw Object.assign(new Error(`Document not found: ${id}`), { code: -32602 });
    }
    return store.load(id);
  };

  const playbookForDoc = (doc, actor) => {
    if (typeof resolvePlaybookFor === "function") {
      const resolved = resolvePlaybookFor(doc, actor);
      if (resolved) return resolved;
    }
    const saved = [...store.documents()]
      .flatMap((d) => d.policies || [])
      .filter((item) => playbookVisibleTo(item, actor));
    return resolvePlaybook(doc.settings || {}, saved) || starterMsa();
  };

  async function callTool(name, args = {}, actor = null) {
    let result;
    if (name === "quill_check_consistency") {
      const doc = loadDoc(args.docId);
      result = checkConsistency(doc);
    } else if (name === "quill_check_hygiene") {
      const doc = loadDoc(args.docId);
      result = checkHygiene(doc);
    } else if (name === "quill_evaluate_playbook") {
      const doc = loadDoc(args.docId);
      const playbook = playbookForDoc(doc, actor);
      result = playbookSnapshot(
        doc,
        playbook,
        typeof getWorkspacePolicy === "function" ? getWorkspacePolicy() : null,
      );
    } else if (name === "quill_review") {
      const doc = loadDoc(args.docId);
      const playbook = playbookForDoc(doc, actor);
      result = reviewSnapshot(doc, {
        playbook,
        aiEnabled: typeof aiEnabled === "function" ? aiEnabled() : Boolean(aiEnabled),
      });
    } else if (name === "quill_brief_qa" || name === "quill_cited_qa") {
      if (!args.question || !String(args.question).trim()) {
        throw Object.assign(new Error("question is required"), { code: -32602 });
      }
      const scope = name === "quill_brief_qa" ? "document" : args.scope || "document";
      result = await answerCitedQuestion({
        store,
        handbook: loadHandbook(),
        question: String(args.question),
        scope,
        docId: args.docId || "sample",
        aiEnabled: false,
      });
    } else if (name === "quill_lifecycle") {
      const doc = loadDoc(args.docId);
      const context = typeof loadLifecycleContext === "function" ? loadLifecycleContext(doc) : {};
      result = lifecycleSnapshot(doc, context);
    } else if (name === "quill_matrix_extract") {
      const allDocs = [...store.documents()];
      const docs = Array.isArray(args.docIds) && args.docIds.length
        ? allDocs.filter((d) => args.docIds.includes(d.id))
        : allDocs;
      result = createMatrix({ name: args.name || "MCP Ad-hoc Matrix", docs });
    } else if (name === "quill_prefill_workflow") {
      const workflows = getWorkflows ? getWorkflows() : seedWorkflows();
      const wf = workflows.find((w) => w.id === args.workflowId);
      if (!wf) throw Object.assign(new Error(`Workflow not found: ${args.workflowId}`), { code: -32602 });
      result = createWorkflowSession(wf, args.answers || {}, { actor: "MCP Client" });
    } else if (name === "quill_verify_provenance") {
      const ledger = getProvenance ? getProvenance() : { entries: [] };
      result = verifyProvenanceChain(ledger);
    } else {
      throw Object.assign(new Error(`Unknown MCP tool: ${name}`), { code: -32601 });
    }

    if (typeof recordProvenance === "function") {
      recordProvenance({
        docId: args.docId || null,
        eventType: `mcp.${name}`,
        actor: "MCP Client",
        model: "mcp-jsonrpc-2.0",
        input: args,
        outputSummary: `Executed MCP tool ${name}`,
      });
    }

    return {
      content: [{ type: "text", text: JSON.stringify(result, null, 2) }],
      structuredContent: result,
      isError: false,
    };
  }

  async function handleJsonRpc(message, actor = null) {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      return {
        jsonrpc: "2.0",
        id: message?.id ?? null,
        error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." },
      };
    }
    const { id, method, params = {} } = message;

    // Notifications require no response
    if (method === "notifications/initialized" && id === undefined) return null;

    try {
      if (method === "initialize") {
        return {
          jsonrpc: "2.0",
          id,
          result: {
            protocolVersion: MCP_PROTOCOL_VERSION,
            capabilities: { tools: { listChanged: false } },
            serverInfo: { name: "quill-clm-mcp", version: "2.0.0" },
          },
        };
      }
      if (method === "ping") {
        return { jsonrpc: "2.0", id, result: {} };
      }
      if (method === "tools/list") {
        return { jsonrpc: "2.0", id, result: { tools: MCP_TOOLS } };
      }
      if (method === "tools/call") {
        if (!params?.name) {
          return {
            jsonrpc: "2.0",
            id,
            error: { code: -32602, message: "tools/call requires params.name." },
          };
        }
        const toolResult = await callTool(params.name, params.arguments || {}, actor);
        return { jsonrpc: "2.0", id, result: toolResult };
      }
      return {
        jsonrpc: "2.0",
        id,
        error: { code: -32601, message: `Method not found: ${method}` },
      };
    } catch (err) {
      return {
        jsonrpc: "2.0",
        id,
        error: { code: err.code || -32000, message: err.message || "MCP tool execution failed." },
      };
    }
  }

  return { handleJsonRpc, tools: MCP_TOOLS };
}

// Standalone stdio transport entrypoint: `node src/server/mcp.js`
export async function runStdioMcpServer(options = {}) {
  const folder = options.folder || process.env.QUILL_DATA || "quill-demo-v2";
  const protectedMode = Boolean(options.protectedMode ?? process.env.QUILL_PROTECTED === "1");
  const keyFile = options.keyFile || process.env.QUILL_KEY_FILE;
  const store = new Workspace({ folder, protectedMode, keyFile });
  if (!store.has("sample")) store.write(store.docFile("sample"), create("sample", null, "Alex Morgan"));
  const getProvenance = () =>
    store.readCollection("provenance", () => store.writeCollection("provenance", createProvenanceLedger()));
  const mcp = createMcpServer({
    store,
    getWorkflows: () => store.readCollection("workflows", () => seedWorkflows()),
    getProvenance,
    recordProvenance: (entry) => {
      const next = appendProvenanceEntry(getProvenance(), entry);
      store.writeCollection("provenance", next);
      return next;
    },
  });

  const rl = createInterface({ input: process.stdin, crlfDelay: Infinity });
  for await (const line of rl) {
    if (!line.trim()) continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      process.stdout.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } })}\n`,
      );
      continue;
    }
    const response = await mcp.handleJsonRpc(parsed);
    if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runStdioMcpServer().catch((err) => {
    process.stderr.write(`${err.message}\n`);
    process.exit(1);
  });
}
