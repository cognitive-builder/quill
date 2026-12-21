// Prepare a local protected demo workspace with owner, reviewer, and viewer
// accounts plus a restricted matter, a private playbook, and a private matrix.
// Passphrases come from the environment. This script never prints them.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defaults } from "../src/domain/review.js";
import { starterMsa } from "../src/domain/playbook.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function required(name) {
  const value = process.env[name];
  if (!value)
    throw new Error(`Set ${name} before preparing the protected demo.`);
  return value;
}

function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function waitFor(url, tries = 80) {
  for (let i = 0; i < tries; i++) {
    try {
      const res = await fetch(url);
      if (res.ok || res.status === 401) return;
    } catch {
      // Server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Server did not start: ${url}`);
}

async function main() {
  const folder =
    process.env.QUILL_DATA || path.join(os.homedir(), ".quill-protected-demo");
  const keyFile =
    process.env.QUILL_KEY_FILE ||
    path.join(os.homedir(), ".quill-keys", "protected-demo.key");
  const port = Number(process.env.PORT || 4181);
  check(port >= 4180 && port <= 4200, "Use a PORT between 4180 and 4200.");
  const owner = {
    username: process.env.QUILL_DEMO_OWNER || "alex",
    name: process.env.QUILL_DEMO_OWNER_NAME || "Alex Morgan",
    password: required("QUILL_DEMO_OWNER_PASSPHRASE"),
  };
  const reviewer = {
    username: process.env.QUILL_DEMO_REVIEWER || "sam",
    name: process.env.QUILL_DEMO_REVIEWER_NAME || "Sam Editor",
    password: required("QUILL_DEMO_REVIEWER_PASSPHRASE"),
    role: "reviewer",
  };
  const viewer = {
    username: process.env.QUILL_DEMO_VIEWER || "ted",
    name: process.env.QUILL_DEMO_VIEWER_NAME || "Ted Reader",
    password: required("QUILL_DEMO_VIEWER_PASSPHRASE"),
    role: "viewer",
  };

  fs.mkdirSync(path.dirname(keyFile), { recursive: true, mode: 0o700 });
  if (fs.existsSync(folder) && fs.readdirSync(folder).length) {
    throw new Error(`Protected demo folder is not empty: ${folder}`);
  }
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });

  const init = spawn(
    process.execPath,
    ["server.js", "--init", owner.username, owner.name],
    {
      cwd: root,
      env: {
        ...process.env,
        QUILL_DATA: folder,
        QUILL_KEY_FILE: keyFile,
        QUILL_DEMO: "0",
      },
      stdio: ["pipe", "inherit", "inherit"],
    },
  );
  init.stdin.end(`${owner.password}\n`);
  const initCode = await new Promise((resolve) => init.on("exit", resolve));
  check(initCode === 0, "Protected workspace initialization failed.");

  const server = spawn(process.execPath, ["server.js", "--protected"], {
    cwd: root,
    env: {
      ...process.env,
      QUILL_DATA: folder,
      QUILL_KEY_FILE: keyFile,
      QUILL_DEMO: "0",
      PORT: String(port),
    },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const origin = `http://127.0.0.1:${port}`;
  try {
    await waitFor(`${origin}/api/session`);
    const login = async (user) => {
      const res = await fetch(`${origin}/api/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          username: user.username,
          password: user.password,
        }),
      });
      check(res.ok, `Sign-in failed for ${user.username}`);
      return res.headers.get("set-cookie").split(";")[0];
    };
    const call = async (route, cookie, body, status = 200) => {
      const res = await fetch(`${origin}/api/${route}`, {
        method: body ? "POST" : "GET",
        headers: {
          "Content-Type": "application/json",
          ...(cookie && { cookie }),
        },
        body: body && JSON.stringify(body),
      });
      const data = await res.json();
      check(
        res.status === status,
        data.error || `${route} returned ${res.status}`,
      );
      return data;
    };

    const admin = await login(owner);
    await call("access", admin, { type: "add", ...reviewer });
    await call("access", admin, { type: "add", ...viewer });

    const current = await call("doc", admin);
    const saved = await call("action?id=sample", admin, {
      author: owner.name,
      action: {
        type: "policy",
        expectedRevision: current.revision,
        name: "Owner private playbook",
        settings: {
          ...defaults,
          playbook: {
            name: "Owner private playbook",
            kind: "custom",
            visibility: "private",
            rules: starterMsa().rules.slice(0, 1),
          },
        },
      },
    });
    const playbookId = saved.policies.at(-1).id;

    const extra = await call("action?id=sample", admin, {
      author: owner.name,
      action: { type: "sample" },
    });
    await call("matter-access", admin, {
      docId: extra.id,
      restricted: true,
      grants: [viewer.username],
    });

    const matrix = await call("matrix", admin, {
      type: "create",
      name: "Counsel private matrix",
      visibility: "private",
    });

    const editor = await login(reviewer);
    const reader = await login(viewer);
    const reviewerBooks = await call("playbooks", editor);
    check(
      !reviewerBooks.some((book) => book.id === playbookId),
      "Private playbook leaked to the reviewer.",
    );
    const reviewerMatrices = await call("matrix", editor);
    check(
      !reviewerMatrices.matrices.some((item) => item.id === matrix.matrix.id),
      "Private matrix leaked to the reviewer.",
    );
    const editorList = (await call("list", editor)).map((item) => item.id);
    check(
      !editorList.includes(extra.id),
      "Restricted matter leaked to the reviewer.",
    );
    const readerList = (await call("list", reader)).map((item) => item.id);
    check(
      readerList.includes(extra.id),
      "Viewer grant did not open the restricted matter.",
    );

    const summary = {
      folder,
      keyFile,
      port,
      owner: owner.username,
      reviewer: reviewer.username,
      viewer: viewer.username,
      restrictedMatterId: extra.id,
      privatePlaybookId: playbookId,
      privateMatrixId: matrix.matrix.id,
    };
    const summaryPath = process.env.QUILL_DEMO_SUMMARY;
    if (summaryPath)
      fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
    console.log(`Protected demo ready at ${origin}`);
    console.log(`Data folder: ${folder}`);
    console.log(`Key file: ${keyFile}`);
    console.log(`Restricted matter: ${extra.id}`);
    console.log(`Private playbook: ${playbookId}`);
    console.log(`Private matrix: ${matrix.matrix.id}`);
  } finally {
    server.kill("SIGTERM");
    await new Promise((resolve) => server.on("exit", resolve));
  }
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
