import { pathToFileURL } from "node:url";
import { citedAnswer, localAnswer } from "../src/domain/assistant.js";
import { resolveProvider } from "../src/domain/model.js";
import { loadProviderEnv } from "./provider-env.js";

// No workspace, API server, database, conversation history or customer data.
export async function checkOpenAI(provider) {
  if (provider?.name !== "configured" || provider.service !== "OpenAI") {
    throw Error("OpenAI is not configured for this process. No request sent.");
  }
  const text = "Supplier must pay undisputed invoices within fifteen (15) days of receipt, except for taxes.";
  const question = "When are invoices due?";
  const doc = { id: "synthetic", title: "Example only", revision: 1, clauses: [{ id: "fee", kind: "p", text }] };
  const local = localAnswer({ doc, question });
  const result = await citedAnswer(local, { provider, timeoutMs: 45_000, question, scope: "document", history: [] });
  if (result.source !== "ai" || result.evidence.length !== 1 || result.evidence[0].quote !== text)
    throw Error("OpenAI did not return a verified selection. A local fallback is not a successful check.");
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  loadProviderEnv();
  try {
    await checkOpenAI(resolveProvider());
    console.log("OpenAI returned the complete synthetic provision, including its exception.");
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
