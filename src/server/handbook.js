import fs from "node:fs";
import { handbookView, parseHandbook } from "../domain/handbook.js";

let cached;

export function loadHandbook() {
  const markdown = fs.readFileSync("docs/quill-platform-handbook.md", "utf8");
  if (!cached || cached.markdown !== markdown) cached = parseHandbook(markdown);
  return cached;
}

export function handbookPayload() {
  return handbookView(loadHandbook());
}
