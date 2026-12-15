import fs from "node:fs";
import path from "node:path";
import net from "node:net";
import { spawn } from "node:child_process";
import { resolveInWorkspace, truncate } from "./util.js";

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function findBrowserExecutable(preferred) {
  if (preferred && fs.existsSync(preferred)) return preferred;
  const candidates =
    process.platform === "win32"
      ? [
          path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
          path.join(process.env.ProgramFiles ?? "", "Microsoft/Edge/Application/msedge.exe"),
          path.join(process.env.ProgramFiles ?? "", "Google/Chrome/Application/chrome.exe"),
          path.join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
        ]
      : process.platform === "darwin"
        ? [
            "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
            "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
          ]
        : ["/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/microsoft-edge"];
  return candidates.find((candidate) => candidate && fs.existsSync(candidate)) ?? null;
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => resolve(port));
    });
  });
}

class CdpConnection {
  constructor(url) {
    this.url = url;
    this.nextId = 0;
    this.pending = new Map();
    this.ws = new WebSocket(url);
    this.opened = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", () => resolve());
      this.ws.addEventListener("error", () => reject(new Error("No se pudo conectar al navegador (CDP).")));
    });
    this.ws.addEventListener("message", (event) => {
      let message;
      try {
        message = JSON.parse(event.data);
      } catch {
        return;
      }
      if (message.id && this.pending.has(message.id)) {
        const { resolve, reject, timer } = this.pending.get(message.id);
        this.pending.delete(message.id);
        clearTimeout(timer);
        if (message.error) reject(new Error(message.error.message ?? "CDP error"));
        else resolve(message.result ?? {});
      }
    });
    this.ws.addEventListener("close", () => {
      for (const [, pending] of this.pending) {
        clearTimeout(pending.timer);
        pending.reject(new Error("Conexión CDP cerrada."));
      }
      this.pending.clear();
    });
  }

  async send(method, params = {}, timeoutMs = 30_000) {
    await this.opened;
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Tiempo de espera agotado en ${method}.`));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {
      /* ignore */
    }
  }
}

const SNAPSHOT_SCRIPT = `(() => {
  const interactive = 'a[href],button,input,textarea,select,summary,[role="button"],[role="link"],[role="tab"],[role="checkbox"],[contenteditable="true"],[onclick]';
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 1 && r.height > 1 && s.visibility !== 'hidden' && s.display !== 'none';
  };
  const els = [...document.querySelectorAll(interactive)].filter(visible);
  window.__adriaRefs = els;
  const describe = (el, i) => {
    const tag = el.tagName.toLowerCase();
    const type = el.getAttribute('type');
    const name = (el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.innerText || el.value || el.getAttribute('title') || '').replace(/\\s+/g, ' ').trim().slice(0, 90);
    let extra = '';
    if (tag === 'a' && el.href) extra = ' href=' + el.href.slice(0, 120);
    if (tag === 'input' || tag === 'textarea') extra = ' [' + (type || 'text') + ']';
    if (el.disabled) extra += ' disabled';
    return '[' + (i + 1) + '] ' + tag + (type ? ':' + type : '') + ' "' + name + '"' + extra;
  };
  const lines = els.slice(0, 180).map(describe);
  const text = (document.body ? document.body.innerText : '').replace(/\\n{3,}/g, '\\n\\n').trim();
  return {
    title: document.title,
    url: location.href,
    count: els.length,
    elements: lines,
    text: text.slice(0, 2500),
  };
})()`;

export class BrowserManager {
  constructor(config) {
    this.config = config;
    this.proc = null;
    this.port = null;
    this.pages = new Map(); // targetId -> { cdp, wsUrl }
    this.activeId = null;
    this.launching = null;
  }

  get options() {
    return { enabled: true, headless: true, executable: null, ...(this.config.browser ?? {}) };
  }

  get running() {
    return Boolean(this.proc && this.proc.exitCode === null);
  }

  executable() {
    return findBrowserExecutable(this.options.executable);
  }

  async ensureLaunched() {
    if (this.running && this.port) return;
    if (this.launching) return this.launching;
    this.launching = this.#launch().finally(() => {
      this.launching = null;
    });
    return this.launching;
  }

  async #launch() {
    if (this.proc) await this.shutdown();
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await this.#launchOnce();
      } catch (error) {
        await this.shutdown();
        if (attempt === 1) throw error;
        await sleep(700);
      }
    }
  }

  async #launchOnce() {
    const exe = this.executable();
    if (!exe) throw new Error("No encontré Edge ni Chrome para automatizar.");
    const port = await freePort();
    const profileName = this.config.browser?.profile || "default";
    const profile = path.join(this.config.dataDir, `browser-profile-${profileName}`);
    fs.mkdirSync(profile, { recursive: true });
    const args = [
      `--remote-debugging-port=${port}`,
      `--user-data-dir=${profile}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--disable-features=Translate,MediaRouter",
      "--window-size=1440,900",
      "--disable-popup-blocking",
      "--hide-crash-restore-bubble",
      "--disable-sync",
      "--no-service-autorun",
      "--disable-background-mode",
    ];
    if (this.options.headless !== false) args.push("--headless=new", "--disable-gpu");
    args.push("about:blank");
    this.proc = spawn(exe, args, { stdio: "ignore", windowsHide: true });
    this.port = port;
    this.proc.on("exit", () => {
      this.pages.forEach((page) => page.cdp.close());
      this.pages.clear();
      this.activeId = null;
      this.port = null;
    });
    process.once("exit", () => {
      try {
        if (this.proc && this.proc.exitCode === null) this.proc.kill();
      } catch {
        /* ignore */
      }
    });

    const started = Date.now();
    while (Date.now() - started < 20_000) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/json/version`, {
          signal: AbortSignal.timeout(800),
        });
        if (response.ok) return;
      } catch {
        /* aún arrancando */
      }
      await sleep(150);
    }
    throw new Error("El navegador no respondió en el puerto de depuración.");
  }

  async #json(pathname, method = "GET") {
    const response = await fetch(`http://127.0.0.1:${this.port}${pathname}`, {
      method,
      signal: AbortSignal.timeout(10_000),
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`CDP HTTP ${response.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : {};
  }

  async listTabs() {
    await this.ensureLaunched();
    const list = await this.#json("/json/list");
    return list
      .filter((item) => item.type === "page")
      .filter((item) => !/^(edge|chrome|devtools|chrome-extension):/i.test(item.url))
      .map((item) => ({ id: item.id, url: item.url, title: item.title, wsUrl: item.webSocketDebuggerUrl }));
  }

  async newTab(url = "about:blank") {
    await this.ensureLaunched();
    let target;
    try {
      target = await this.#json(`/json/new?${encodeURIComponent(url)}`, "PUT");
    } catch {
      target = await this.#json(`/json/new?${encodeURIComponent(url)}`, "GET");
    }
    this.activeId = target.id;
    return { id: target.id, url: target.url, title: target.title, wsUrl: target.webSocketDebuggerUrl };
  }

  async closeTab(targetId) {
    await this.#json(`/json/close/${encodeURIComponent(targetId)}`);
    this.pages.get(targetId)?.cdp.close();
    this.pages.delete(targetId);
    if (this.activeId === targetId) this.activeId = null;
  }

  async activateTab(targetId) {
    await this.#json(`/json/activate/${encodeURIComponent(targetId)}`);
    this.activeId = targetId;
  }

  async currentPage() {
    await this.ensureLaunched();
    let tabs = await this.listTabs();
    if (!tabs.length) {
      await this.newTab("about:blank");
      tabs = await this.listTabs();
    }
    let target = tabs.find((tab) => tab.id === this.activeId) ?? tabs[0];
    if (!target.wsUrl) {
      target = (await this.listTabs()).find((tab) => tab.id === target.id) ?? tabs[0];
    }    let page = this.pages.get(target.id);
    if (!page) {
      const cdp = new CdpConnection(target.wsUrl);
      await cdp.opened;
      await cdp.send("Page.enable").catch(() => {});
      await cdp.send("Runtime.enable").catch(() => {});
      await cdp.send("DOM.enable").catch(() => {});
      const downloadDir = path.join(this.config.workspace, "downloads");
      fs.mkdirSync(downloadDir, { recursive: true });
      await cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloadDir }).catch(() => {});
      page = { id: target.id, cdp };
      this.pages.set(target.id, page);
    }
    this.activeId = target.id;
    return page;
  }

  async waitReady(page, timeoutMs = 15_000) {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      try {
        const result = await page.cdp.send("Runtime.evaluate", {
          expression: "document.readyState",
          returnByValue: true,
        });
        if (result.result?.value === "complete") return true;
      } catch {
        /* navegando */
      }
      await sleep(200);
    }
    return false;
  }

  async evaluate(page, expression, awaitPromise = true) {
    const result = await page.cdp.send("Runtime.evaluate", {
      expression,
      awaitPromise,
      returnByValue: true,
    });
    if (result.exceptionDetails) {
      throw new Error(result.exceptionDetails.exception?.description ?? result.exceptionDetails.text ?? "Error JS");
    }
    return result.result?.value;
  }

  async navigate(url) {
    const target = /^https?:\/\//i.test(url)
      ? url
      : /^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(url)
        ? `https://${url}`
        : null;
    if (!target) throw new Error("URL inválida. Usa http(s)://… o un dominio.");
    const page = await this.currentPage();
    const result = await page.cdp.send("Page.navigate", { url: target });
    if (result.errorText) throw new Error(`No se pudo navegar: ${result.errorText}`);
    await sleep(300);
    await this.waitReady(page);
    const info = await this.evaluate(
      page,
      `({ url: location.href, title: document.title, text: (document.body?.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 600) })`,
    );
    return info;
  }

  async snapshot() {
    const page = await this.currentPage();
    return this.evaluate(page, SNAPSHOT_SCRIPT);
  }

  async #resolveTarget(page, { ref, selector, text }) {
    const resolveScript = `(() => {
      let el = null;
      let index = -1;
      const ref = ${ref != null ? Number(ref) : "null"};
      const selector = ${selector ? JSON.stringify(selector) : "null"};
      const text = ${text ? JSON.stringify(String(text)) : "null"};
      if (ref != null && window.__adriaRefs) { el = window.__adriaRefs[ref - 1] ?? null; index = ref; }
      if (!el && selector) el = document.querySelector(selector);
      if (!el && text) {
        const needle = text.toLowerCase();
        const candidates = [...document.querySelectorAll('a,button,[role="button"],input[type="submit"],summary')];
        el = candidates.find((node) => ((node.innerText || node.value || node.getAttribute('aria-label') || '').toLowerCase().includes(needle))) ?? null;
      }
      if (!el) return null;
      el.scrollIntoView({ block: 'center', inline: 'center' });
      const r = el.getBoundingClientRect();
      const label = (el.innerText || el.value || el.getAttribute('aria-label') || el.getAttribute('placeholder') || el.tagName).toString().replace(/\\s+/g, ' ').trim().slice(0, 80);
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height, label };
    })()`;
    const box = await this.evaluate(page, resolveScript);
    if (!box) throw new Error("No encontré el elemento (ref/selector/texto). Toma un snapshot nuevo.");
    return box;
  }

  async #mouseClick(page, x, y) {
    const base = { x, y, button: "left", clickCount: 1 };
    await page.cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y });
    await page.cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", ...base });
    await page.cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...base });
  }

  async click(target) {
    const page = await this.currentPage();
    const box = await this.#resolveTarget(page, target);
    await this.#mouseClick(page, box.x, box.y);
    await sleep(450);
    await this.waitReady(page, 5000);
    const info = await this.evaluate(
      page,
      `({ url: location.href, title: document.title, text: (document.body?.innerText ?? '').replace(/\\s+/g,' ').trim().slice(0, 500) })`,
    );
    return { clicked: box.label, ...info };
  }

  async type(target, text, submit = false) {
    const page = await this.currentPage();
    const box = await this.#resolveTarget(page, target);
    await this.#mouseClick(page, box.x, box.y);
    await sleep(120);
    await page.cdp.send("Input.insertText", { text: String(text ?? "") });
    await sleep(120);
    if (submit) {
      for (const type of ["keyDown", "keyUp"]) {
        await page.cdp.send("Input.dispatchKeyEvent", {
          type,
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          text: type === "keyDown" ? "\r" : undefined,
        });
      }
      await sleep(500);
      await this.waitReady(page, 5000);
    }
    return { typed: box.label, submitted: Boolean(submit), url: (await this.snapshot()).url };
  }

  async scroll({ dy = 600, dx = 0, to } = {}) {
    const page = await this.currentPage();
    const result = await this.evaluate(
      page,
      to === "bottom"
        ? `(window.scrollTo(0, document.body.scrollHeight), { y: window.scrollY, max: document.body.scrollHeight })`
        : to === "top"
          ? `(window.scrollTo(0, 0), { y: 0 })`
          : `(window.scrollBy(${Number(dx) || 0}, ${Number(dy) || 0}), { y: window.scrollY })`,
    );
    await sleep(300);
    return result;
  }

  async screenshot({ path: output, fullPage = false } = {}) {
    const page = await this.currentPage();
    const params = { format: "png" };
    if (fullPage) {
      const metrics = await page.cdp.send("Page.getLayoutMetrics");
      const size = metrics.cssContentSize ?? metrics.contentSize;
      params.clip = { x: 0, y: 0, width: size.width, height: size.height, scale: 1 };
      params.captureBeyondViewport = true;
    }
    const result = await page.cdp.send("Page.captureScreenshot", params);
    const rel = output || path.join("browser-shots", `shot-${Date.now()}.png`);
    const abs = resolveInWorkspace(this.config.workspace, rel, {
      allowOutside: this.config.permissions.allowOutsideWorkspace,
    });
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, Buffer.from(result.data, "base64"));
    return { path: path.relative(this.config.workspace, abs), bytes: fs.statSync(abs).size };
  }

  async read(maxChars = 8000) {
    const page = await this.currentPage();
    const info = await this.evaluate(
      page,
      `({ title: document.title, url: location.href, text: document.body ? document.body.innerText : '' })`,
    );
    return { title: info.title, url: info.url, text: truncate(info.text, maxChars) };
  }

  async evaluateJs(script) {
    const page = await this.currentPage();
    const value = await this.evaluate(page, String(script));
    return typeof value === "string" ? value : JSON.stringify(value, null, 2);
  }

  async back() {
    const page = await this.currentPage();
    const history = await page.cdp.send("Page.getNavigationHistory");
    if (!history.entries?.length || history.currentIndex <= 0) return { moved: false };
    const entry = history.entries[history.currentIndex - 1];
    await page.cdp.send("Page.navigateToHistoryEntry", { entryId: entry.id });
    await sleep(400);
    await this.waitReady(page);
    return { moved: true, url: entry.url };
  }

  async closeActiveTab() {
    const page = await this.currentPage();
    const id = page.id;
    await this.closeTab(id);
    return { closed: id, remaining: (await this.listTabs()).length };
  }

  async activeInfo() {
    const page = await this.currentPage();
    return this.evaluate(page, `({ url: location.href, title: document.title })`);
  }

  async screenshotRaw() {
    const page = await this.currentPage();
    const result = await page.cdp.send("Page.captureScreenshot", { format: "png" });
    return result.data;
  }

  async clickAt(x, y) {
    const page = await this.currentPage();
    await this.#mouseClick(page, Number(x), Number(y));
    await sleep(350);
    await this.waitReady(page, 5000);
    return true;
  }

  async typeText(text, submit = false) {
    const page = await this.currentPage();
    await page.cdp.send("Input.insertText", { text: String(text ?? "") });
    await sleep(100);
    if (submit) {
      for (const type of ["keyDown", "keyUp"]) {
        await page.cdp.send("Input.dispatchKeyEvent", {
          type,
          key: "Enter",
          code: "Enter",
          windowsVirtualKeyCode: 13,
          nativeVirtualKeyCode: 13,
          text: type === "keyDown" ? "\r" : undefined,
        });
      }
      await sleep(450);
      await this.waitReady(page, 5000);
    }
    return true;
  }

  async reload() {
    const page = await this.currentPage();
    await page.cdp.send("Page.reload", {});
    await sleep(400);
    await this.waitReady(page);
    return true;
  }

  async upload({ ref, selector, files }) {
    const page = await this.currentPage();
    const listToUpload = (Array.isArray(files) ? files : [files]).map((file) =>
      resolveInWorkspace(this.config.workspace, file, {
        allowOutside: this.config.permissions.allowOutsideWorkspace,
      }),
    );
    if (!listToUpload.length) throw new Error("Indica al menos un archivo a subir.");
    for (const file of listToUpload) {
      if (!fs.existsSync(file)) throw new Error(`Archivo no encontrado: ${file}`);
    }
    const expression =
      ref != null
        ? `window.__adriaRefs?.[${Number(ref) - 1}] ?? null`
        : `document.querySelector(${JSON.stringify(String(selector ?? ""))})`;
    const result = await page.cdp.send("Runtime.evaluate", { expression });
    if (!result.result?.objectId) throw new Error("No encontré el input de archivo (ref/selector).");
    await page.cdp.send("DOM.setFileInputFiles", {
      files: listToUpload,
      objectId: result.result.objectId,
    });
    await sleep(250);
    return { uploaded: listToUpload.map((file) => path.basename(file)), count: listToUpload.length };
  }

  async listDownloads() {
    const dir = path.join(this.config.workspace, "downloads");
    if (!fs.existsSync(dir)) return [];
    return fs
      .readdirSync(dir)
      .filter((name) => !name.endsWith(".crdownload") && !name.endsWith(".tmp"))
      .map((name) => {
        const stat = fs.statSync(path.join(dir, name));
        return { name, bytes: stat.size, modified: stat.mtime.toISOString() };
      })
      .sort((a, b) => b.modified.localeCompare(a.modified));
  }

  async shutdown() {
    this.pages.forEach((page) => page.cdp.close());
    this.pages.clear();
    this.activeId = null;
    const proc = this.proc;
    this.proc = null;
    this.port = null;
    if (proc && proc.exitCode === null && proc.pid) {
      await new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (!settled) {
            settled = true;
            resolve();
          }
        };
        proc.once("exit", done);
        try {
          if (process.platform === "win32") {
            spawn("taskkill", ["/PID", String(proc.pid), "/T", "/F"], {
              stdio: "ignore",
              windowsHide: true,
            });
          } else {
            proc.kill("SIGKILL");
          }
        } catch {
          done();
        }
        setTimeout(done, 2500);
      });
      await sleep(350);
    }
  }
}

let shared = null;

export function getBrowser(config) {
  if (!shared) shared = new BrowserManager(config);
  return shared;
}
