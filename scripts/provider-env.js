import fs from "node:fs";
import { parseEnv } from "node:util";

// Keep demo startup and the opt-in provider check on the same configuration.
// Never combine a local gateway with a key from an unrelated environment.
export function loadProviderEnv() {
  const configured = ["QUILL_AI_ENDPOINT", "QUILL_AI_KEY", "OPENAI_API_KEY", "QUILL_AI_PROVIDER"];
  if (configured.some((key) => process.env[key]) || !fs.existsSync(".env.quill-ai")) return;
  const local = parseEnv(fs.readFileSync(".env.quill-ai", "utf8"));
  for (const [key, value] of Object.entries(local)) {
    if (key.startsWith("QUILL_AI_") || key === "OPENAI_API_KEY") process.env[key] ??= value;
  }
}
