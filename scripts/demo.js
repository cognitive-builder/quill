import { randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { parseEnv } from "node:util";
import { main } from "../src/server/server.js";

// A native PostgreSQL URL wins. The Docker path persists credentials between
// runs, keeps the administrator password out of the Node server environment,
// and never writes the operator's model credentials into the Compose file.
if (!process.env.QUILL_DATABASE_URL) {
  const file = ".env.quill-db";
  const port = process.env.QUILL_DB_PORT || "5433";
  if (!/^[1-9]\d{0,4}$/.test(port) || Number(port) > 65535) throw Error("Invalid QUILL_DB_PORT.");
  if (!fs.existsSync(file)) {
    const secret = () => randomBytes(32).toString("hex");
    fs.writeFileSync(file, `QUILL_DB_ADMIN_PASSWORD=${secret()}\nQUILL_DB_PASSWORD=${secret()}\n`, {
      mode: 0o600,
      flag: "wx",
    });
  }
  const vars = parseEnv(fs.readFileSync(file, "utf8"));
  if (!vars.QUILL_DB_PASSWORD || !vars.QUILL_DB_ADMIN_PASSWORD) throw Error("Incomplete .env.quill-db");
  try {
    execFileSync("docker", ["compose", "-f", "deploy/docker-compose.postgres.yml", "up", "-d", "--wait"], {
      stdio: "inherit",
      env: {
        ...process.env,
        QUILL_DB_ADMIN_PASSWORD: vars.QUILL_DB_ADMIN_PASSWORD,
        QUILL_DB_PASSWORD: vars.QUILL_DB_PASSWORD,
        QUILL_DB_PORT: port,
      },
    });
  } catch {
    console.error(
      `Could not start PostgreSQL. Check Docker Desktop, Compose and port ${port}, or set QUILL_DATABASE_URL for a native database.`,
    );
    process.exit(1);
  }
  process.env.QUILL_DATABASE_URL = `postgresql://quill:${encodeURIComponent(vars.QUILL_DB_PASSWORD)}@127.0.0.1:${port}/quill`;
  console.log(`Quill demo database · Docker PostgreSQL · 127.0.0.1:${port}/quill`);
} else {
  console.log("Quill demo database · using QUILL_DATABASE_URL · Docker startup skipped");
}

// Optional, local-only provider configuration. Never use this file to select
// a database or workspace, and let explicit process settings take precedence.
const providerKeys = ["QUILL_AI_ENDPOINT", "QUILL_AI_KEY", "OPENAI_API_KEY", "QUILL_AI_PROVIDER"];
if (!providerKeys.some((key) => process.env[key]) && fs.existsSync(".env.quill-ai")) {
  const local = parseEnv(fs.readFileSync(".env.quill-ai", "utf8"));
  for (const [key, value] of Object.entries(local)) {
    if (key.startsWith("QUILL_AI_") || key === "OPENAI_API_KEY") process.env[key] ??= value;
  }
}
process.env.QUILL_DATA ||= "quill-postgres-demo";
process.env.QUILL_DEMO = "1";
await main();
