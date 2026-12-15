import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "./config.js";
import { loadSkills } from "./skills.js";
import { nowIso } from "./util.js";
import { CATALOG } from "./plugin-catalog.js";

export function catalog() {
  return CATALOG.map(({ skill, mcp, ...meta }) => ({
    ...meta,
    env: mcp?.env ? Object.fromEntries(Object.entries(mcp.env).map(([k, v]) => [k, v.label])) : {},
  }));
}

export function getPlugin(id) {
  return CATALOG.find((plugin) => plugin.id === id) ?? null;
}

export function installedIds(config, skills = []) {
  const installed = new Set();
  for (const plugin of CATALOG) {
    if (plugin.type === "skill") {
      if (skills.some((skill) => skill.name === plugin.id)) installed.add(plugin.id);
    } else if (config.mcp?.servers?.[plugin.id]) {
      installed.add(plugin.id);
    }
  }
  return installed;
}

export function installPlugin({ config, store, skills, id, env = {} }) {
  const plugin = getPlugin(id);
  if (!plugin) throw new Error(`Plugin "${id}" no encontrado.`);

  if (plugin.type === "skill") {
    const dir = config.skills?.dirs?.[0] ?? path.join(config.workspace, "skills");
    const file = path.join(dir, plugin.id, "SKILL.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      `---\nname: ${plugin.id}\ndescription: ${plugin.skill.description}\n---\n\n# ${plugin.name}\n\n${plugin.skill.body}\n`,
      "utf8",
    );
    if (Array.isArray(skills)) {
      skills.splice(0, skills.length, ...loadSkills(config.skills.dirs));
    }
    store?.pluginMarkInstalled?.(plugin.id, nowIso());
    return { ok: true, type: "skill", id: plugin.id, message: `Skill "${plugin.id}" instalada y activa.` };
  }

  const missing = Object.entries(plugin.mcp.env ?? {})
    .filter(([key, meta]) => meta.required && !String(env[key] ?? "").trim())
    .map(([key]) => key);
  if (missing.length) throw new Error(`Faltan credenciales: ${missing.join(", ")}`);

  const server = {
    command: plugin.mcp.command,
    args: (plugin.mcp.args ?? []).map((arg) => String(arg).replaceAll("{workspace}", config.workspace)),
    env: {},
  };
  for (const key of Object.keys(plugin.mcp.env ?? {})) {
    if (env[key]) server.env[key] = String(env[key]);
  }
  config.mcp = config.mcp ?? { servers: {} };
  config.mcp.servers = config.mcp.servers ?? {};
  config.mcp.servers[plugin.id] = server;
  saveConfig(config, config.configPath ?? path.join(config.workspace, "adria.config.json"));
  store?.pluginMarkInstalled?.(plugin.id, nowIso());
  return {
    ok: true,
    type: "mcp",
    id: plugin.id,
    server: plugin.id,
    message: `MCP "${plugin.name}" instalado.`,
  };
}

export function uninstallPlugin({ config, store, skills, id }) {
  const plugin = getPlugin(id);
  if (!plugin) throw new Error(`Plugin "${id}" no encontrado.`);
  if (plugin.type === "skill") {
    const dir = path.join(config.skills?.dirs?.[0] ?? path.join(config.workspace, "skills"), plugin.id);
    fs.rmSync(dir, { recursive: true, force: true });
    if (Array.isArray(skills)) {
      skills.splice(0, skills.length, ...loadSkills(config.skills.dirs));
    }
  } else if (config.mcp?.servers?.[plugin.id]) {
    delete config.mcp.servers[plugin.id];
    saveConfig(config, config.configPath ?? path.join(config.workspace, "adria.config.json"));
  }
  store?.pluginMarkRemoved?.(id);
  return { ok: true, id, message: `"${plugin.name}" desinstalado.` };
}
