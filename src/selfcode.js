import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { LlmClient } from "./llm.js";
import { nowIso, readText } from "./util.js";

const PROTECTED = ["src", "public", "scripts", "package.json", "AGENTS.md"];

/** Copia de seguridad del código antes de tocarlo. */
export function snapshotCode(config) {
  const stamp = nowIso().replace(/[:.]/g, "-");
  const dir = path.join(config.dataDir, "backups", stamp);
  fs.mkdirSync(dir, { recursive: true });
  for (const rel of PROTECTED) {
    const src = path.join(config.workspace, rel);
    if (fs.existsSync(src)) fs.cpSync(src, path.join(dir, rel), { recursive: true });
  }
  return dir;
}

export function restoreCode(config, backupDir) {
  for (const rel of PROTECTED) {
    const src = path.join(backupDir, rel);
    if (!fs.existsSync(src)) continue;
    const dst = path.join(config.workspace, rel);
    fs.rmSync(dst, { recursive: true, force: true });
    fs.cpSync(src, dst, { recursive: true });
  }
}

/** Pide al LLM propuestas de mejora en forma de reemplazos exactos find/replace. */
export async function proposeCodeImprovements({ config, store, provider, focus = "" }) {
  const srcDir = path.join(config.workspace, "src");
  const names = fs.readdirSync(srcDir).filter((f) => f.endsWith(".js"));
  const preferred = ["agent.js", "tools.js", "server.js", "db.js", "llm.js", "util.js"];
  const picked = [...new Set([...preferred.filter((n) => names.includes(n)).slice(0, 5)])];
  const files = picked
    .map((name) => `### src/${name}\n${readText(path.join(srcDir, name), "").slice(0, 5200)}`)
    .join("\n\n");
  const llm = new LlmClient(config, provider);
  const prompt = `Eres un ingeniero senior revisando el código de Adria. Propón hasta 3 mejoras pequeñas, seguras y verificables (robustez, seguridad, rendimiento, DX). Cada propuesta se aplica con reemplazos exactos find/replace sobre archivos existentes de src/ (sin dependencias nuevas, sin romper APIs).

Devuelve SOLO JSON: {"proposals":[{"title":"...","rationale":"...","changes":[{"file":"src/archivo.js","find":"texto exacto que aparece UNA sola vez","replace":"texto nuevo"}]}]}

Reglas:
- "find" debe existir literalmente UNA sola vez en el archivo, con el espaciado exacto.
- Cambios pequeños y de bajo riesgo (validaciones, manejo de errores, condiciones límite, seguridad).
- No modifiques pruebas ni elimines funciones.

Reglas del proyecto:
${readText(path.join(config.workspace, "AGENTS.md"), "").slice(0, 1200)}

Código actual:
${files.slice(0, 26000)}${focus ? `\n\nFoco pedido por el usuario: ${focus}` : ""}`;
  const response = await llm.chat({
    messages: [
      { role: "system", content: "Revisas código y respondes únicamente JSON válido." },
      { role: "user", content: prompt },
    ],
    temperature: 0.2,
    maxTokens: 2600,
  });
  const raw = response.content || "";
  const match = raw.match(/\{[\s\S]*\}/);
  let parsed = { proposals: [] };
  try {
    parsed = JSON.parse(match ? match[0] : raw);
  } catch {
    parsed = { proposals: [] };
  }
  const saved = [];
  for (const item of (parsed.proposals || []).slice(0, 3)) {
    if (!item?.title || !Array.isArray(item.changes)) continue;
    const title = String(item.title).slice(0, 140);
    if (store.codeProposalByTitle(title)) continue;
    const changes = item.changes
      .filter((c) => c && c.file && typeof c.find === "string" && c.find && typeof c.replace === "string")
      .slice(0, 5);
    if (!changes.length) continue;
    const id = store.codeProposalAdd({
      title,
      rationale: String(item.rationale ?? "").slice(0, 700),
      changes: JSON.stringify(changes),
      now: nowIso(),
    });
    saved.push(store.codeProposalGet(id));
  }
  return saved;
}

/** Aplica una propuesta con backup, comprobación de sintaxis y tests; revierte si falla. */
export function applyCodeProposal({ config, store, id, runTests = true }) {
  const proposal = store.codeProposalGet(id);
  if (!proposal) throw new Error("Propuesta no encontrada.");
  const changes = JSON.parse(proposal.changes || "[]");
  const root = path.resolve(config.workspace);
  const backup = snapshotCode(config);
  try {
    for (const change of changes) {
      const abs = path.resolve(root, change.file);
      if (!abs.startsWith(root + path.sep) || !/^(src|public|scripts)[\\/]/.test(change.file)) {
        throw new Error(`Archivo no permitido: ${change.file}`);
      }
      const text = fs.readFileSync(abs, "utf8");
      const first = text.indexOf(change.find);
      if (first < 0) throw new Error(`No se encontró el texto exacto en ${change.file}.`);
      if (text.indexOf(change.find, first + change.find.length) >= 0) {
        throw new Error(`El texto aparece más de una vez en ${change.file}.`);
      }
      fs.writeFileSync(abs, text.slice(0, first) + change.replace + text.slice(first + change.find.length), "utf8");
    }
    for (const file of fs.readdirSync(path.join(root, "src")).filter((f) => f.endsWith(".js"))) {
      const check = spawnSync(process.execPath, ["--check", path.join(root, "src", file)], {
        encoding: "utf8",
        windowsHide: true,
      });
      if (check.status !== 0) {
        throw new Error(`Error de sintaxis en src/${file}: ${(check.stderr || "").slice(0, 300)}`);
      }
    }
    if (runTests) {
      const test = spawnSync(process.execPath, ["--test"], {
        cwd: root,
        encoding: "utf8",
        timeout: 180000,
        windowsHide: true,
      });
      if (test.status !== 0) {
        throw new Error(`Tests fallaron: ${(test.stderr || test.stdout || "").slice(-500)}`);
      }
    }
    const version = Number(store.metaGet("code_version") ?? 0) + 1;
    store.metaSet("code_version", String(version));
    store.metaSet("code_last_update", nowIso());
    store.codeProposalSetStatus(id, "aplicado", "tests ok", nowIso());
    return { ok: true, version, backup: path.basename(backup), tests: runTests ? "ok" : "omitidos" };
  } catch (error) {
    restoreCode(config, backup);
    store.codeProposalSetStatus(id, "rechazado", error.message, null);
    return { ok: false, restored: true, error: error.message };
  }
}
