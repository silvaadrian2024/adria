import fs from "node:fs";
import path from "node:path";
import { nowIso, resolveInWorkspace } from "./util.js";

/** Guarda una copia del archivo antes de que el agente lo modifique. */
export function makeCheckpoint(store, config, sessionId, filePath) {
  if (!store || !filePath) return null;
  try {
    const abs = resolveInWorkspace(config.workspace, filePath, {
      allowOutside: config.permissions.allowOutsideWorkspace,
    });
    const rel = path.relative(config.workspace, abs);
    let exists = false;
    let bytes = 0;
    let backupPath = null;
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      exists = true;
      const dir = path.join(config.dataDir, "checkpoints", String(sessionId).replace(/[^\w-]/g, "_"));
      fs.mkdirSync(dir, { recursive: true });
      backupPath = path.join(dir, `${Date.now()}-${Math.random().toString(16).slice(2, 8)}.bak`);
      fs.copyFileSync(abs, backupPath);
      bytes = fs.statSync(abs).size;
    }
    const id = store.checkpointAdd({
      sessionId,
      path: rel,
      backupPath,
      existed: exists,
      bytes,
      now: nowIso(),
    });
    return store.checkpointGet(id);
  } catch {
    return null;
  }
}

/** Restaura un checkpoint (o elimina el archivo si antes no existía). */
export function restoreCheckpoint(store, config, id) {
  const row = store.checkpointGet(id);
  if (!row) throw new Error("Checkpoint no encontrado.");
  const abs = resolveInWorkspace(config.workspace, row.path, {
    allowOutside: config.permissions.allowOutsideWorkspace,
  });
  if (row.existed && row.backup_path) {
    if (!fs.existsSync(row.backup_path)) throw new Error("La copia de seguridad ya no existe.");
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.copyFileSync(row.backup_path, abs);
  } else {
    fs.rmSync(abs, { force: true });
  }
  return { restored: row.path, deleted: !row.existed, id };
}
