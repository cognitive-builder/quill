import { build } from "esbuild";
import fs from "node:fs";
fs.mkdirSync("dist", { recursive: true });
const { metafile } = await build({
  metafile: true,
  entryPoints: ["src/client/app.jsx", "src/client/embed.jsx"],
  bundle: true,
  outdir: "dist",
  format: "iife",
  minify: true,
  loader: { ".woff2": "file", ".woff": "file" },
  target: "es2021",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"' },
});
for (const word of [true, false]) {
  fs.writeFileSync(
    `dist/${word ? "word" : "index"}.html`,
    `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quill — Contract review</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 50 50'%3E%3Crect width='50' height='50' rx='12' fill='%233159d7'/%3E%3Cpath d='M12 39L34 13M16 31Q12 10 40 8Q38 34 16 31' stroke='white' stroke-width='4' fill='none'/%3E%3C/svg%3E">
<link rel="stylesheet" href="/app.css">
${word ? '<script src="https://appsforoffice.microsoft.com/lib/1/hosted/office.js"></script>' : ""}
</head><body><div id="root"></div><script src="/app.js"></script></body></html>`,
  );
}
fs.writeFileSync(
  "dist/embed.html",
  `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Quill embed</title>
<link rel="icon" href="data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 50 50'%3E%3Crect width='50' height='50' rx='12' fill='%230F5C59'/%3E%3Cpath d='M12 39L34 13M16 31Q12 10 40 8Q38 34 16 31' stroke='white' stroke-width='4' fill='none'/%3E%3C/svg%3E">
<link rel="stylesheet" href="/embed.css">
</head><body><div id="root"></div><script src="/embed.js"></script></body></html>`,
);
for (const name of fs.readdirSync("public"))
  if (name === "manifest.xml" || name.endsWith(".png")) fs.copyFileSync(`public/${name}`, `dist/${name}`);
const packages = new Set(
  Object.keys(metafile.inputs)
    .map((path) => path.match(/^node_modules\/((?:@[^/]+\/)?[^/]+)\//)?.[1])
    .filter(Boolean),
);
const notices = [...packages].sort().map((name) => {
  const folder = `node_modules/${name}`;
  const license = fs.readdirSync(folder).find((n) => /^licen[cs]e(\.|$)/i.test(n));
  const { version } = JSON.parse(fs.readFileSync(`${folder}/package.json`, "utf8"));
  return `${name} ${version}\n\n${license ? fs.readFileSync(`${folder}/${license}`, "utf8") : "See upstream package for terms."}`;
});
fs.writeFileSync("dist/THIRD_PARTY_NOTICES.txt", notices.join("\n\n--------------------\n\n"));
