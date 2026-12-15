import fs from "node:fs";
import path from "node:path";

const base = path.join(process.env.USERPROFILE, "OneDrive", "Documentos", "PROYECTOS");
const SKIP = new Set(["node_modules", ".git", "dist", "build", ".next", "venv", ".venv", "__pycache__"]);

function scan(dir, depth = 0) {
  const info = { files: 0, last: 0, readme: false, git: false, pkg: false, todo: false, todoText: [] };
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return info; }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    try { const st = fs.statSync(full); if (st.mtimeMs > info.last) info.last = st.mtimeMs; } catch {}
    if (e.isDirectory()) {
      if (SKIP.has(e.name)) continue;
      if (e.name === ".git") info.git = true;
      if (depth < 3) {
        const sub = scan(full, depth + 1);
        info.files += sub.files;
        if (sub.last > info.last) info.last = sub.last;
        info.readme ||= sub.readme;
        info.git ||= sub.git;
        info.pkg ||= sub.pkg;
        info.todo ||= sub.todo;
        info.todoText.push(...sub.todoText);
      }
    } else {
      info.files++;
      const n = e.name.toLowerCase();
      if (n.startsWith("readme")) info.readme = true;
      if (n === "package.json") info.pkg = true;
      if (n.includes("todo") || n.includes("pendiente")) info.todo = true;
      if (/\.(md|txt)$/i.test(n) && info.todoText.length < 5) {
        try {
          const txt = fs.readFileSync(full, "utf8");
          const lines = txt.split(/\r?\n/).filter((l) => /^\s*[-*]\s*\[ \]/.test(l) || /\bTODO\b|\bPENDIENTE\b/i.test(l));
          for (const l of lines.slice(0, 3)) info.todoText.push(`${e.name}: ${l.trim().slice(0, 120)}`);
        } catch {}
      }
    }
  }
  return info;
}

const rows = [];
for (const e of fs.readdirSync(base, { withFileTypes: true })) {
  if (!e.isDirectory()) continue;
  const full = path.join(base, e.name);
  const info = scan(full);
  rows.push({ name: e.name, ...info, last: new Date(info.last).toISOString().slice(0, 10) });
}
rows.sort((a, b) => b.last.localeCompare(a.last));
for (const r of rows) {
  console.log(`${r.last} | ${r.name} | files=${r.files}${r.readme ? " | README" : ""}${r.git ? " | git" : ""}${r.pkg ? " | pkg" : ""}${r.todo ? " | TODO" : ""}`);
  for (const t of r.todoText) console.log(`    - ${t}`);
}
