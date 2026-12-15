import fs from "node:fs";
import path from "node:path";
import { exists, readText } from "./util.js";

function parseFrontmatter(text) {
  const meta = {};
  let body = text;
  const match = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(text);
  if (match) {
    body = text.slice(match[0].length);
    for (const line of match[1].split(/\r?\n/)) {
      const idx = line.indexOf(":");
      if (idx < 1) continue;
      const key = line.slice(0, idx).trim();
      let value = line.slice(idx + 1).trim();
      if (
        (value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))
      ) {
        value = value.slice(1, -1);
      }
      meta[key] = value;
    }
  }
  return { meta, body };
}

/**
 * Carga skills desde cada directorio. Estructura esperada:
 *   skills/<nombre>/SKILL.md   (frontmatter opcional: name, description)
 */
export function loadSkills(dirs = []) {
  const skills = [];
  const seen = new Set();
  for (const dir of dirs) {
    if (!exists(dir)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const file = path.join(dir, entry.name, "SKILL.md");
      const text = readText(file);
      if (!text) continue;
      const { meta, body } = parseFrontmatter(text);
      const name = (meta.name || entry.name).trim();
      if (seen.has(name)) continue;
      seen.add(name);
      skills.push({
        name,
        description: (meta.description || firstLine(body) || "Sin descripción").trim(),
        path: file,
        dir: path.join(dir, entry.name),
        body: body.trim(),
      });
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name));
}

function firstLine(text) {
  return (
    text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => l && !l.startsWith("#")) ?? ""
  );
}

export function skillIndexPrompt(skills) {
  if (!skills.length) return "";
  const lines = skills.map((s) => `- ${s.name}: ${s.description}`);
  return [
    "## Skills disponibles",
    "Carga una skill con la herramienta skill_load antes de usarla. Son procedimientos probados; síguelos.",
    ...lines,
  ].join("\n");
}
