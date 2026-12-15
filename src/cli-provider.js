import { spawn, spawnSync } from "node:child_process";
import { truncate } from "./util.js";

export function commandAvailable(command) {
  if (!command) return false;
  if (/[\\/]/.test(command)) return true;
  const probe = process.platform === "win32" ? "where.exe" : "which";
  const result = spawnSync(probe, [command], { stdio: "ignore", windowsHide: true });
  return result.status === 0;
}

function buildPrompt(messages) {
  const system = messages.find((m) => m.role === "system")?.content ?? "";
  const history = messages
    .filter((m) => m.role !== "system" && m.role !== "tool" && m.content)
    .slice(-12);
  const lines = history.map(
    (m) => `${m.role === "user" ? "Usuario" : "Asistente"}: ${truncate(m.content, 1500)}`,
  );
  return `${truncate(system, 2500)}\n\n--- Conversación ---\n${lines.join("\n\n")}\n\nResponde al último mensaje del usuario.`;
}

/**
 * Ejecuta un agente CLI instalado (Claude Code, Codex, OpenCode, Grok, Gemini…)
 * en modo no interactivo y devuelve su salida como respuesta del asistente.
 */
export function runCliProvider({ provider, messages, cwd, timeoutMs = 300000, signal }) {
  const prompt = buildPrompt(messages);
  const template = Array.isArray(provider.args) && provider.args.length ? provider.args : ["{prompt}"];
  const usesPlaceholder = template.some((arg) => String(arg).includes("{prompt}"));
  const args = template.map((arg) => String(arg).replaceAll("{prompt}", prompt));
  if (!usesPlaceholder) args.push(prompt);

  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(provider.command, args, {
        cwd,
        env: { ...process.env, ...(provider.env ?? {}) },
        shell: provider.shell === true,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      reject(new Error(`No se pudo ejecutar ${provider.command}: ${error.message}`));
      return;
    }
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      fn(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        /* ignore */
      }
      finish(reject, new Error(`CLI ${provider.command} agotó el tiempo (${timeoutMs} ms).`));
    }, timeoutMs);
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          try {
            child.kill();
          } catch {
            /* ignore */
          }
          clearTimeout(timer);
          finish(reject, new Error("Ejecución cancelada."));
        },
        { once: true },
      );
    }
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
      if (stdout.length > 400000) stdout = stdout.slice(-200000);
    });
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk.toString()).slice(-8000);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      finish(reject, new Error(`No se pudo ejecutar ${provider.command}: ${error.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        finish(
          reject,
          new Error(`CLI ${provider.command} terminó con código ${code}: ${stderr.slice(-600)}`),
        );
        return;
      }
      const clean = stdout.replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "").trim();
      finish(resolve, { content: clean || "(sin salida)", toolCalls: [], usage: {} });
    });
  });
}
