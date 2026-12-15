import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { candidateEnvFiles, exists, loadEnvFiles, readText, safeJson } from "./util.js";

const INSTALL_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const DEFAULTS = {
  workspace: ".",
  defaultProvider: "deepseek",
  // Cadena opcional de respaldo si el proveedor principal falla o agota cuota.
  // Ej: ["openrouter", "ollama"]. Vacío = sin failover.
  defaultProviderChain: [],
  providers: {
    deepseek: {
      type: "openai",
      baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-chat",
      apiKeyEnv: "DEEPSEEK_API_KEY",
      vision: false,
    },
    openai: {
      type: "openai",
      baseUrl: "https://api.openai.com/v1",
      model: "gpt-4.1-mini",
      apiKeyEnv: "OPENAI_API_KEY",
      vision: true,
    },
    ollama: {
      type: "openai",
      baseUrl: "http://127.0.0.1:11434/v1",
      model: "qwen2.5:7b",
      apiKeyEnv: null,
      vision: false,
    },
    openrouter: {
      type: "openai",
      baseUrl: "https://openrouter.ai/api/v1",
      model: "deepseek/deepseek-chat",
      apiKeyEnv: "OPENROUTER_API_KEY",
      vision: true,
    },
    claude: {
      type: "cli",
      command: "claude",
      args: ["-p", "{prompt}"],
      model: "claude-code (CLI)",
    },
    codex: {
      type: "cli",
      command: "codex",
      args: ["exec", "--skip-git-repo-check", "{prompt}"],
      model: "codex (CLI)",
    },
    opencode: {
      type: "cli",
      command: "opencode",
      args: ["run", "{prompt}"],
      shell: true,
      model: "opencode (CLI)",
    },
    grok: {
      type: "cli",
      command: "grok",
      args: ["-p", "{prompt}"],
      model: "grok (CLI)",
    },
    gemini: {
      type: "cli",
      command: "gemini",
      args: ["-p", "{prompt}"],
      model: "gemini (CLI)",
    },
    "opencode-acp": {
      type: "acp",
      command: "opencode",
      args: ["acp"],
      shell: true,
      model: "opencode (ACP)",
    },
    "grok-acp": {
      type: "acp",
      command: "grok",
      args: ["agent", "stdio"],
      model: "grok (ACP)",
    },
  },
  permissions: {
    mode: "ask",
    allowOutsideWorkspace: false,
    sandbox: true,
  },
  limits: {
    maxSteps: 30,
    maxHistory: 60,
    maxTokens: 8192,
    temperature: 0.3,
    shellTimeoutMs: 120000,
    maxToolOutputBytes: 200000,
  },
  server: {
    host: "127.0.0.1",
    port: 4141,
    token: null,
  },
  skills: {
    dirs: ["./skills"],
  },
  mcp: {
    servers: {},
  },
  terminal: {
    shell: null,
    args: null,
  },
  telegram: {
    enabled: false,
    tokenEnv: "TELEGRAM_ADRIA_TOKEN",
    token: null,
    chatIds: [],
    notify: true,
  },
  browser: {
    enabled: true,
    headless: true,
    executable: null,
    profile: "default",
  },
  social: {
    accounts: {},
  },
  evolve: {
    enabled: true,
    intervalHours: 12,
    autoApply: true,
    minMessages: 13,
  },
  voice: {
    whisperPython: null,
    whisperModel: "base",
    language: null,
  },
  memory: {
    enabled: true,
    injectTopK: 4,
  },
};

export const PERMISSION_MODES = ["readonly", "ask", "auto", "full"];
export const CONFIG_FILENAME = "adria.config.json";

function deepMerge(base, override) {
  if (Array.isArray(override)) return override.slice();
  if (override && typeof override === "object" && !Array.isArray(override)) {
    const out = { ...(base && typeof base === "object" ? base : {}) };
    for (const [key, value] of Object.entries(override)) {
      out[key] = deepMerge(out[key], value);
    }
    return out;
  }
  return override === undefined ? base : override;
}

/**
 * Carga la configuración de Adria.
 * Orden: defaults ← adria.config.json ← variables de entorno.
 */
export function loadConfig({ root = process.cwd(), configPath, envFiles } = {}) {
  const resolvedRoot = path.resolve(root);
  const envLoaded = loadEnvFiles(
    envFiles ?? [...candidateEnvFiles(resolvedRoot), path.join(resolvedRoot, ".adria.env")],
  );

  const localConfig = configPath ?? path.join(resolvedRoot, CONFIG_FILENAME);
  const installConfig = path.join(INSTALL_DIR, CONFIG_FILENAME);
  const file = configPath ?? (exists(localConfig) ? localConfig : exists(installConfig) ? installConfig : localConfig);
  const fileConfig = exists(file) ? safeJson(readText(file), {}) : {};

  let config = deepMerge(DEFAULTS, fileConfig || {});
  // El workspace es la carpeta desde la que se invoca; los datos (sesiones, agenda,
  // memoria, equipo) y las skills instaladas son globales de la instalación.
  config.workspace = resolvedRoot;
  config.installDir = INSTALL_DIR;
  config.configPath = file;
  config.configLoaded = exists(file);
  config.envLoaded = envLoaded;
  config.dataDir = path.join(INSTALL_DIR, "data");
  config.dbPath = path.join(config.dataDir, "adria.db");

  if (process.env.ADRIA_PROVIDER) config.defaultProvider = process.env.ADRIA_PROVIDER;
  if (process.env.ADRIA_TOKEN) config.server.token = process.env.ADRIA_TOKEN;
  if (process.env.ADRIA_PORT) config.server.port = Number(process.env.ADRIA_PORT);
  if (process.env.ADRIA_HOST) config.server.host = process.env.ADRIA_HOST;
  if (process.env.ADRIA_MODEL) {
    const provider = config.providers[config.defaultProvider];
    if (provider) provider.model = process.env.ADRIA_MODEL;
  }
  if (process.env.ADRIA_TELEGRAM_CHAT_ID) {
    config.telegram.chatIds = String(process.env.ADRIA_TELEGRAM_CHAT_ID)
      .split(",")
      .map((id) => id.trim())
      .filter(Boolean);
  }

  if (!PERMISSION_MODES.includes(config.permissions.mode)) {
    throw new Error(
      `permissions.mode inválido: "${config.permissions.mode}". Usa: ${PERMISSION_MODES.join(", ")}`,
    );
  }

  const skillDirs = [
    path.join(INSTALL_DIR, "skills"),
    ...(config.skills.dirs || []).map((dir) =>
      path.isAbsolute(dir) ? dir : path.resolve(resolvedRoot, dir),
    ),
  ];
  config.skills.dirs = [...new Set(skillDirs)];

  return config;
}

/** Devuelve la definición efectiva de un proveedor, resolviendo su API key. */
export function resolveProvider(config, name = config.defaultProvider) {
  const provider = config.providers[name];
  if (!provider) {
    throw new Error(
      `Proveedor desconocido: "${name}". Disponibles: ${Object.keys(config.providers).join(", ")}`,
    );
  }
  const apiKey = provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : null;
  return {
    name,
    type: provider.type ?? "openai",
    baseUrl: (provider.baseUrl || "").replace(/\/+$/, ""),
    model: provider.model,
    command: provider.command,
    args: provider.args,
    shell: provider.shell === true,
    env: provider.env ?? {},
    apiKey,
    apiKeyEnv: provider.apiKeyEnv ?? null,
    headers: provider.headers ?? {},
    vision: Boolean(provider.vision),
    temperature: provider.temperature,
    maxTokens: provider.maxTokens,
  };
}

/**
 * Devuelve la cadena de proveedores a intentar: el principal primero y luego
 * los respaldos configurados (sin duplicados y solo los que existen).
 */
export function providerChain(config, name = config.defaultProvider) {
  const chain = [name];
  const add = (list) => {
    for (const item of list ?? []) {
      if (typeof item === "string" && item && config.providers[item] && !chain.includes(item)) {
        chain.push(item);
      }
    }
  };
  add(config.providers[name]?.fallback);
  add(config.defaultProviderChain);
  return chain;
}

/** Lista proveedores y si tienen credencial configurada. */
export function providerStatus(config) {
  return Object.entries(config.providers).map(([name, p]) => ({
    name,
    model: p.model ?? p.command,
    baseUrl: p.baseUrl ?? p.command,
    auth:
      p.type === "cli"
        ? "cli"
        : p.type === "acp"
          ? "acp"
          : p.apiKeyEnv
            ? process.env[p.apiKeyEnv]
              ? "ok"
              : "falta"
            : "sin-clave",
    isDefault: name === config.defaultProvider,
  }));
}

export function saveConfig(config, file = path.join(config.workspace, CONFIG_FILENAME)) {
  const clean = { ...config };
  delete clean.configPath;
  delete clean.configLoaded;
  delete clean.envLoaded;
  delete clean.dataDir;
  delete clean.dbPath;
  fs.writeFileSync(file, JSON.stringify(clean, null, 2) + "\n", "utf8");
  return file;
}
