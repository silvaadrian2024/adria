import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { resolveInWorkspace } from "./util.js";

const SCRIPTS = path.join(import.meta.dirname, "..", "scripts", "desktop");

function runScript(name, args = [], timeout = 30000) {
  if (process.platform !== "win32") {
    throw new Error("Computer Use de escritorio solo está implementado para Windows.");
  }
  const result = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-STA", "-ExecutionPolicy", "Bypass", "-File", path.join(SCRIPTS, name), ...args],
    { encoding: "utf8", windowsHide: true, timeout },
  );
  if (result.error) throw new Error(result.error.message);
  if (result.status !== 0) {
    throw new Error((result.stderr || result.stdout || `Error ejecutando ${name}`).trim().slice(0, 400));
  }
  return (result.stdout || "").trim();
}

const b64 = (text) => Buffer.from(String(text ?? ""), "utf8").toString("base64");

export function desktopScreenshot(config, { path: output } = {}) {
  const rel = output || path.join("desktop-shots", `shot-${Date.now()}.png`);
  const abs = resolveInWorkspace(config.workspace, rel, {
    allowOutside: config.permissions.allowOutsideWorkspace,
  });
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  const size = runScript("screenshot.ps1", ["-Out", abs]);
  return { path: path.relative(config.workspace, abs), size, bytes: fs.statSync(abs).size };
}

export function desktopClick({ x, y, button = "left", double = false }) {
  const args = ["-X", String(Math.round(Number(x))), "-Y", String(Math.round(Number(y))), "-Button", button === "right" ? "right" : "left"];
  if (double) args.push("-Double");
  return runScript("click.ps1", args);
}

export function desktopType(text, enter = false) {
  const args = ["-TextB64", b64(text)];
  if (enter) args.push("-Enter");
  return runScript("type.ps1", args);
}

export function desktopKey(keys) {
  return runScript("key.ps1", ["-KeysB64", b64(keys)]);
}

export function desktopScroll(delta) {
  return runScript("scroll.ps1", ["-Delta", String(Math.round(Number(delta) || 0))]);
}

export function desktopWindows() {
  return runScript("windows.ps1");
}
