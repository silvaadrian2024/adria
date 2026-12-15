import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";

/* ------------------------------------------------------------------ */
/* Identidad y tiempo                                                  */
/* ------------------------------------------------------------------ */

export function uid(prefix = "id") {
  return `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
}

export const nowIso = () => new Date().toISOString();

/* ------------------------------------------------------------------ */
/* Archivos                                                            */
/* ------------------------------------------------------------------ */

export function ensureDir(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

export function readText(file, fallback = null) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return fallback;
  }
}

export function writeText(file, text) {
  ensureDir(path.dirname(file));
  fs.writeFileSync(file, text, "utf8");
}

export function exists(file) {
  try {
    fs.accessSync(file);
    return true;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* .env minimalista (sin dependencias)                                 */
/* ------------------------------------------------------------------ */

export function parseEnv(text) {
  const out = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (key) out[key] = value;
  }
  return out;
}

/**
 * Carga .env de varias rutas. Nunca sobreescribe variables ya definidas en el
 * entorno del proceso: el entorno real gana siempre.
 * Por seguridad solo importa claves propias del agente y credenciales
 * (*_API_KEY, *_TOKEN, *_KEY), evitando contaminar el proceso con variables
 * ajenas de otros proyectos (puertos, tokens de apps, etc.).
 */
const DEFAULT_ENV_ALLOW = (key) =>
  key.startsWith("ADRIA_") || /_(API_KEY|TOKEN|KEY)$/i.test(key);

export function loadEnvFiles(files, isAllowed = DEFAULT_ENV_ALLOW) {
  const loaded = [];
  for (const file of files) {
    const text = readText(file);
    if (!text) continue;
    const values = parseEnv(text);
    for (const [key, value] of Object.entries(values)) {
      if (!isAllowed(key)) continue;
      if (value !== "" && process.env[key] === undefined) {
        process.env[key] = value;
      }
    }
    loaded.push(file);
  }
  return loaded;
}

export function candidateEnvFiles(root) {
  return [
    path.join(root, ".env"),
    path.join(os.homedir(), ".adria", ".env"),
    // Compatibilidad con el agente previo del usuario (solo lectura local).
    path.join(os.homedir(), "agente-cerebro-legacy", ".env"),
  ];
}

/* ------------------------------------------------------------------ */
/* Texto                                                               */
/* ------------------------------------------------------------------ */

export function truncate(text, maxBytes = 200_000) {
  const s = String(text ?? "");
  const buf = Buffer.from(s, "utf8");
  if (buf.byteLength <= maxBytes) return s;
  let start = buf.byteLength - maxBytes;
  while (start < buf.byteLength && (buf[start] & 0xc0) === 0x80) start++;
  return `[…salida truncada, se muestran los últimos ${maxBytes} bytes…]\n` +
    buf.subarray(start).toString("utf8");
}

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / 4);
}

export function safeJson(text, fallback = null) {
  try {
    return JSON.parse(text);
  } catch {
    return fallback;
  }
}

/* ------------------------------------------------------------------ */
/* Rutas seguras                                                       */
/* ------------------------------------------------------------------ */

const isWin = process.platform === "win32";
const norm = (p) => (isWin ? path.resolve(p).toLowerCase() : path.resolve(p));

export function isInside(root, target) {
  const r = norm(root);
  const t = norm(target);
  return t === r || t.startsWith(r + path.sep);
}

export function resolveInWorkspace(root, input, { allowOutside = false } = {}) {
  if (typeof input !== "string" || !input.trim()) {
    throw new Error("Ruta vacía.");
  }
  const abs = path.isAbsolute(input) ? path.resolve(input) : path.resolve(root, input);
  if (!allowOutside && !isInside(root, abs)) {
    throw new Error(
      `Ruta fuera del workspace bloqueada: ${abs}\n` +
        `Workspace: ${path.resolve(root)}. Activa permissions.allowOutsideWorkspace para permitirlo.`,
    );
  }
  return abs;
}

export function relativeTo(root, abs) {
  const rel = path.relative(root, abs);
  return rel && !rel.startsWith("..") ? rel : abs;
}

/* ------------------------------------------------------------------ */
/* Colores de consola                                                  */
/* ------------------------------------------------------------------ */

export const color = (() => {
  const enabled = process.stdout?.isTTY && !process.env.NO_COLOR;
  const wrap = (code) => (s) => (enabled ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  return {
    dim: wrap("2"),
    bold: wrap("1"),
    red: wrap("31"),
    green: wrap("32"),
    yellow: wrap("33"),
    blue: wrap("34"),
    magenta: wrap("35"),
    cyan: wrap("36"),
    gray: wrap("90"),
  };
})();

/* ------------------------------------------------------------------ */
/* Glob → RegExp                                                       */
/* ------------------------------------------------------------------ */

export function globToRegExp(glob) {
  let re = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === "*") {
      if (glob[i + 1] === "*") {
        re += ".*";
        i++;
        if (glob[i + 1] === "/") i++;
      } else {
        re += "[^/]*";
      }
    } else if (c === "?") {
      re += "[^/]";
    } else if ("\\^$.|+()[]{}".includes(c)) {
      re += "\\" + c;
    } else {
      re += c === "/" ? (isWin ? "[\\\\/]" : "/") : c;
    }
  }
  return new RegExp("^" + re + "$", isWin ? "i" : "");
}

export function walkFiles(root, { maxFiles = 20_000, skip = new Set() } = {}) {
  const files = [];
  const stack = [root];
  const skipDirs = new Set([".git", "node_modules", ".cache", "dist", "build", ...skip]);
  while (stack.length && files.length < maxFiles) {
    const dir = stack.pop();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!skipDirs.has(entry.name)) stack.push(full);
      } else if (entry.isFile()) {
        files.push(full);
        if (files.length >= maxFiles) break;
      }
    }
  }
  return files;
}
