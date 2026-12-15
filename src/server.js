import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawn, spawnSync } from "node:child_process";
import { Agent } from "./agent.js";
import { listPersonas } from "./personas.js";
import { publishPost } from "./publish.js";
import { getBrowser } from "./browser.js";
import { kindOf } from "./docs.js";
import { loadSkills } from "./skills.js";
import { analyzeRecent, applyInsight, autoApplyNew } from "./evolve.js";
import { proposeCodeImprovements, applyCodeProposal } from "./selfcode.js";
import { catalog, getPlugin, installedIds, installPlugin, uninstallPlugin } from "./plugins.js";
import { restoreCheckpoint } from "./checkpoints.js";
import { connectMcpServers } from "./mcp.js";
import { runShell } from "./tools.js";
import {
  ensureDir,
  nowIso,
  readText,
  relativeTo,
  resolveInWorkspace,
  truncate,
  uid,
  walkFiles,
} from "./util.js";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".apk": "application/vnd.android.package-archive",
  ".webmanifest": "application/manifest+json",
};

const PUBLIC_DIR = path.join(import.meta.dirname, "..", "public");
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;

/* ------------------------------------------------------------------ */
/* Token estable de la UI                                              */
/* ------------------------------------------------------------------ */

function getOrCreateToken(config) {
  if (config.server.token) return config.server.token;
  const file = path.join(config.dataDir, ".ui-token");
  const existing = readText(file)?.trim();
  if (existing) return existing;
  ensureDir(config.dataDir);
  const token = crypto.randomBytes(24).toString("hex");
  fs.writeFileSync(file, token, { encoding: "utf8", mode: 0o600 });
  return token;
}

/* ------------------------------------------------------------------ */
/* Helpers HTTP                                                        */
/* ------------------------------------------------------------------ */

function baseHeaders(extra = {}) {
  return {
    "x-content-type-options": "nosniff",
    "referrer-policy": "no-referrer",
    "access-control-allow-origin": "*",
    "access-control-allow-headers": "content-type, authorization, x-adria-token",
    "access-control-allow-methods": "GET, POST, PATCH, DELETE, OPTIONS",
    ...extra,
  };
}

function sendJson(res, status, data, extra = {}) {
  const body = JSON.stringify(data);
  res.writeHead(
    status,
    baseHeaders({
      "content-type": "application/json; charset=utf-8",
      "content-length": Buffer.byteLength(body),
      "cache-control": "no-store",
      ...extra,
    }),
  );
  res.end(body);
}

function readBody(req, limit = 2_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on("data", (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error("Cuerpo demasiado grande."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new Error("JSON inválido."));
      }
    });
    req.on("error", reject);
  });
}

function serveStatic(res, urlPath) {
  const relative = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const abs = path.resolve(PUBLIC_DIR, relative);
  if (!abs.startsWith(path.resolve(PUBLIC_DIR))) {
    res.writeHead(403).end("Forbidden");
    return;
  }
  fs.readFile(abs, (error, data) => {
    if (error) {
      res.writeHead(404, baseHeaders({ "content-type": "text/plain" })).end("No encontrado");
      return;
    }
    res.writeHead(
      200,
      baseHeaders({
        "content-type": MIME[path.extname(abs).toLowerCase()] ?? "application/octet-stream",
        "cache-control": "no-cache",
        "content-security-policy":
          "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
      }),
    );
    res.end(data);
  });
}

function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true; // clientes nativos (curl, scripts)
  if (origin.startsWith("chrome-extension://") || origin.startsWith("moz-extension://")) return true;
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* Servidor                                                            */
/* ------------------------------------------------------------------ */

export function startServer({ config, store, provider, mcp, skills, notifyExternal = null }) {
  const token = getOrCreateToken(config);
  const settings = {
    provider,
    model: config.providers[provider]?.model,
    mode: config.permissions.mode,
  };
  const agents = new Map(); // sessionId -> { agent, runtime }
  const locks = new Map();
  const approvals = new Map(); // approvalId -> resolve
  const subscribers = new Set(); // SSE /v1/events
  const running = new Map(); // sessionId -> Promise
  const ptys = new Map(); // ptyId -> { child, buffer, subscribers }

  const broadcast = (sessionId, event) => {
    if (!subscribers.size) return;
    const line = `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sessionId })}\n\n`;
    for (const client of subscribers) {
      try {
        client.write(line);
      } catch {
        subscribers.delete(client);
      }
    }
  };

  const actorFor = (req) => {
    const header = req.headers.authorization ?? "";
    const bearer = header.startsWith("Bearer ") ? header.slice(7) : "";
    const supplied = req.headers["x-adria-token"] || bearer || "";
    if (supplied && supplied === token) return { name: "Dueño", role: "owner" };
    if (supplied) {
      const member = store.memberByToken(supplied);
      if (member) return { id: member.id, name: member.name, role: member.role ?? "invitado" };
    }
    return null;
  };

  const ownerOnlyPath = (pathname) =>
    pathname.startsWith("/v1/settings") ||
    pathname.startsWith("/v1/plugins") ||
    pathname.startsWith("/v1/self") ||
    pathname.startsWith("/v1/team/agents") ||
    pathname.startsWith("/v1/evolve/analyze") ||
    pathname.startsWith("/v1/evolve/apply") ||
    pathname.startsWith("/v1/evolve/dismiss") ||
    pathname.startsWith("/v1/members") ||
    pathname.startsWith("/v1/approvals") ||
    pathname.startsWith("/v1/checkpoints") ||
    pathname === "/v1/pty" ||
    pathname.startsWith("/v1/pty/");

  const withLock = (key, fn) => {
    const previous = locks.get(key) ?? Promise.resolve();
    const next = previous.then(fn, fn);
    locks.set(
      key,
      next.finally(() => {
        if (locks.get(key) === next) locks.delete(key);
      }),
    );
    return next;
  };

  const requestApproval = (info, sessionId, sink) =>
    new Promise((resolve) => {
      const approvalId = uid("ap");
      const timer = setTimeout(() => {
        approvals.delete(approvalId);
        resolve(false);
      }, APPROVAL_TIMEOUT_MS);
      approvals.set(approvalId, (value) => {
        clearTimeout(timer);
        approvals.delete(approvalId);
        resolve(Boolean(value));
      });
      const event = { type: "approval_request", approvalId, ...info };
      broadcast(sessionId, event);
      sink?.(event);
    });

  const getAgent = (sessionId, persona) => {
    const key = sessionId ?? uid("ses");
    if (agents.has(key)) return agents.get(key).agent;
    const runtime = { sink: null };
    const agent = new Agent({
      config,
      store,
      provider: settings.provider,
      sessionId: sessionId ?? key,
      mode: settings.mode,
      persona: persona ?? "adria",
      skills,
      mcpTools: mcp.tools,
      onEvent: () => {},
      approve: async () => false,
    });
    agent.llm.model = settings.model;
    agent.onEvent = (event) => {
      broadcast(agent.sessionId, event);
      runtime.sink?.(event);
    };
    agent.approve = (info) =>
      runtime.sink || subscribers.size
        ? requestApproval(info, agent.sessionId, runtime.sink)
        : Promise.resolve(false);
    agents.set(key, { agent, runtime });
    return agent;
  };

  const dropAgents = () => agents.clear();

  /* --------------------------- terminal PTY -------------------------- */

  const ptyCommand = () => {
    if (config.terminal?.shell) {
      return { command: config.terminal.shell, args: config.terminal.args ?? [] };
    }
    if (process.platform === "win32") {
      return { command: "powershell.exe", args: ["-NoLogo", "-NoProfile", "-Command", "-"] };
    }
    return { command: process.env.SHELL || "bash", args: ["-i"] };
  };

  const emitPty = (pty, chunk) => {
    const text = Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk);
    pty.buffer = (pty.buffer + text).slice(-200_000);
    const frame = `event: data\ndata: ${JSON.stringify({ data: text })}\n\n`;
    for (const client of pty.subscribers) {
      try {
        client.write(frame);
      } catch {
        pty.subscribers.delete(client);
      }
    }
  };

  const createPty = (cwd) => {
    const spec = ptyCommand();
    const child = spawn(spec.command, spec.args, {
      cwd,
      env: { ...process.env, TERM: "xterm-256color", ADRIA: "1" },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    const id = uid("pty");
    const pty = { id, child, buffer: "", subscribers: new Set(), shell: path.basename(spec.command) };
    child.stdout.on("data", (chunk) => emitPty(pty, chunk));
    child.stderr.on("data", (chunk) => emitPty(pty, chunk));
    child.on("error", (error) => emitPty(pty, `\r\n[error: ${error.message}]\r\n`));
    child.on("exit", (code) => emitPty(pty, `\r\n[proceso terminado: ${code}]\r\n`));
    ptys.set(id, pty);
    return pty;
  };

  /* ----------------------------- rutas ----------------------------- */

  const runningWorkflows = new Set();
  async function runWorkflowById(rawId, input = "", trigger = "manual") {
    const id = Number(rawId);
    const workflow = store.workflowGet(id);
    if (!workflow) throw new Error("Workflow no encontrado.");
    if (runningWorkflows.has(id)) throw new Error("El workflow ya está ejecutándose.");
    runningWorkflows.add(id);
    const steps = JSON.parse(workflow.steps || "[]");
    const runId = store.workflowRunStart(id, nowIso());
    try {
      let context = input ?? "";
      const outputs = [];
      for (let i = 0; i < steps.length; i++) {
        const step = steps[i];
        const sub = new Agent({
          config,
          store,
          provider: settings.provider,
          mode: settings.mode,
          persona: step.persona ?? "adria",
          skills,
          mcpTools: mcp.tools,
          ephemeral: true,
          approve: async () => false,
          onEvent: (event) => broadcast(null, { ...event, workflow: workflow.name, stepIndex: i + 1 }),
        });
        sub.store = null;
        sub.llm.model = settings.model;
        const prompt = `${step.prompt}\n\n${
          context ? `Contexto de pasos anteriores:\n${context}` : ""
        }`.trim();
        const reply = await sub.send(prompt, { title: step.name ?? `Paso ${i + 1}` });
        outputs.push({ step: step.name ?? `Paso ${i + 1}`, output: reply });
        context = `${context}\n\n[${step.name ?? "Paso " + (i + 1)}] ${reply}`.trim().slice(-6000);
      }
      store.workflowRunFinish(runId, "completado", { trigger, outputs }, nowIso());
      broadcast(null, { type: "workflow_done", workflowId: id, runId, status: "completado" });
      return { runId, status: "completado", outputs };
    } catch (error) {
      store.workflowRunFinish(runId, "error", { trigger, error: error.message }, nowIso());
      broadcast(null, { type: "workflow_done", workflowId: id, runId, status: "error", error: error.message });
      throw error;
    } finally {
      runningWorkflows.delete(id);
    }
  }

  let restarting = false;
  const scheduleRestart = () => {
    if (restarting) return;
    restarting = true;
    setTimeout(() => {
      try {
        server.close();
      } catch {
        /* ignore */
      }
      const args = process.argv.slice(2).map((a) => (a === "app" || a === "desktop" ? "serve" : a));
      try {
        const child = spawn(process.execPath, [process.argv[1], ...args], {
          cwd: process.cwd(),
          env: process.env,
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        child.unref();
      } catch {
        /* ignore */
      }
      setTimeout(() => process.exit(0), 400);
    }, 700);
  };

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, "http://localhost");
    const isApi = url.pathname.startsWith("/v1/") || url.pathname === "/health";

    if (req.method === "OPTIONS") {
      res.writeHead(204, baseHeaders()).end();
      return;
    }

    if (!isApi) {
      if (req.method !== "GET") return sendJson(res, 405, { error: "Método no permitido." });
      if (url.pathname === "/") {
        const html = readText(path.join(PUBLIC_DIR, "index.html"));
        if (!html) return sendJson(res, 500, { error: "UI no encontrada." });
        const queryToken = url.searchParams.get("t");
        const queryMember = queryToken ? store.memberByToken(queryToken) : null;
        const body = html.replaceAll("__ADRIA_TOKEN__", queryMember ? queryToken : token);
        res.writeHead(
          200,
          baseHeaders({
            "content-type": "text/html; charset=utf-8",
            "cache-control": "no-cache",
            "content-security-policy":
              "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'",
          }),
        );
        res.end(body);
        return;
      }
      return serveStatic(res, url.pathname);
    }

    try {
      if (url.pathname === "/health") {
        return sendJson(res, 200, { ok: true, service: "adria", time: nowIso() });
      }

      if (url.pathname.startsWith("/v1/hooks/") && req.method === "POST") {
        const hookToken = decodeURIComponent(url.pathname.slice("/v1/hooks/".length));
        const body = await readBody(req).catch(() => ({}));
        const workflow = store.workflows().find((w) => {
          try {
            const t = JSON.parse(w.trigger || "null");
            return t?.type === "webhook" && t.token === hookToken;
          } catch {
            return false;
          }
        });
        if (!workflow) return sendJson(res, 404, { error: "Hook no encontrado." });
        try {
          const result = await runWorkflowById(
            workflow.id,
            body.input ?? JSON.stringify(body),
            "webhook",
          );
          return sendJson(res, 200, { ok: true, ...result });
        } catch (error) {
          return sendJson(res, 500, { error: error.message });
        }
      }

      if (!sameOrigin(req)) {
        return sendJson(res, 403, { error: "Origen no permitido." });
      }
      const actor = actorFor(req);
      if (!actor) {
        return sendJson(res, 401, { error: "Token inválido. Usa x-adria-token." });
      }
      if (actor.role !== "owner" && req.method !== "GET" && ownerOnlyPath(url.pathname)) {
        return sendJson(res, 403, { error: "Solo el dueño puede realizar esta acción." });
      }

      /* --------------------------- info --------------------------- */

      if (url.pathname === "/v1/info" && req.method === "GET") {
        return sendJson(res, 200, {
          workspace: config.workspace,
          actor: { name: actor.name, role: actor.role },
          provider: settings.provider,
          model: settings.model,
          mode: settings.mode,
          providers: Object.entries(config.providers).map(([name, p]) => ({
            name,
            model: p.model,
            baseUrl: p.baseUrl,
            auth: p.apiKeyEnv ? Boolean(process.env[p.apiKeyEnv]) : true,
            vision: Boolean(p.vision),
          })),
          personas: listPersonas(),
          skills: skills.map((s) => ({ name: s.name, description: s.description })),
          mcpTools: [...mcp.tools.keys()],
        });
      }

      /* ------------------------- settings ------------------------- */

      if (url.pathname === "/v1/settings" && req.method === "POST") {
        const body = await readBody(req);
        if (body.provider) {
          if (!config.providers[body.provider]) {
            return sendJson(res, 400, { error: `Proveedor desconocido: ${body.provider}` });
          }
          settings.provider = body.provider;
          settings.model = config.providers[body.provider].model;
          dropAgents();
        }
        if (body.model) {
          settings.model = String(body.model);
          dropAgents();
        }
        if (body.mode) {
          if (!["readonly", "ask", "auto", "full"].includes(body.mode)) {
            return sendJson(res, 400, { error: "Modo inválido." });
          }
          settings.mode = body.mode;
          for (const { agent } of agents.values()) agent.mode = body.mode;
        }
        return sendJson(res, 200, settings);
      }

      /* --------------------------- events -------------------------- */

      if (url.pathname === "/v1/events" && req.method === "GET") {
        res.writeHead(
          200,
          baseHeaders({
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          }),
        );
        res.write(`event: ready\ndata: ${JSON.stringify({ time: nowIso() })}\n\n`);
        subscribers.add(res);
        const heartbeat = setInterval(() => {
          try {
            res.write("event: ping\ndata: {}\n\n");
          } catch {
            /* ignore */
          }
        }, 15_000);
        req.on("close", () => {
          clearInterval(heartbeat);
          subscribers.delete(res);
        });
        return;
      }

      if (url.pathname === "/v1/running" && req.method === "GET") {
        return sendJson(res, 200, { running: [...running.keys()] });
      }

      /* --------------------------- skills ------------------------- */

      if (url.pathname === "/v1/skills" && req.method === "GET") {
        return sendJson(res, 200, { skills: skills.map((s) => ({ ...s })) });
      }

      /* -------------------------- sessions ------------------------ */

      if (url.pathname === "/v1/sessions" && req.method === "GET") {
        return sendJson(res, 200, { sessions: store.listSessions(60) });
      }

      if (url.pathname === "/v1/sessions" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const agent = getAgent(null, body.persona);
        agent.ensureSession();
        return sendJson(res, 200, { sessionId: agent.sessionId, persona: agent.persona });
      }

      if (url.pathname.startsWith("/v1/sessions/")) {
        const id = decodeURIComponent(url.pathname.slice("/v1/sessions/".length));
        const session = store.getSession(id);
        if (!session) return sendJson(res, 404, { error: "Sesión no encontrada." });
        if (req.method === "DELETE") {
          store.deleteSession(id);
          agents.delete(id);
          return sendJson(res, 200, { deleted: id });
        }
        return sendJson(res, 200, {
          session,
          messages: store.getMessages(id),
          todos: store.todoList(id),
        });
      }

      /* --------------------------- memoria ------------------------ */

      if (url.pathname === "/v1/memory" && req.method === "GET") {
        const q = url.searchParams.get("q");
        return sendJson(res, 200, {
          memory: q ? store.memorySearch(q, 30) : store.memoryList(100),
        });
      }

      if (url.pathname === "/v1/memory" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.text) return sendJson(res, 400, { error: "Falta text." });
        const id = store.memoryAdd({
          text: body.text,
          tags: body.tags ?? null,
          now: nowIso(),
        });
        return sendJson(res, 200, { id });
      }

      if (url.pathname.startsWith("/v1/memory/") && req.method === "DELETE") {
        const id = Number(url.pathname.split("/").pop());
        if (!Number.isInteger(id)) return sendJson(res, 400, { error: "id inválido." });
        store.memoryDelete(id);
        return sendJson(res, 200, { deleted: id });
      }

      if (url.pathname === "/v1/personas" && req.method === "GET") {
        return sendJson(res, 200, { personas: listPersonas() });
      }

      /* --------------------------- agenda ------------------------- */

      if (url.pathname === "/v1/agenda" && req.method === "GET") {
        const from = url.searchParams.get("from") ?? undefined;
        const to = url.searchParams.get("to") ?? undefined;
        return sendJson(res, 200, { agenda: store.agendaList({ from, to, limit: 200 }) });
      }

      if (url.pathname === "/v1/agenda" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.title || !body.start_at) {
          return sendJson(res, 400, { error: "Faltan title y start_at." });
        }
        const start = new Date(body.start_at);
        if (Number.isNaN(start.getTime())) {
          return sendJson(res, 400, { error: "start_at inválido." });
        }
        let remindAt = null;
        if (Number.isInteger(body.remind_minutes)) {
          remindAt = new Date(start.getTime() - body.remind_minutes * 60_000).toISOString();
        }
        const item = store.agendaAdd({
          title: body.title,
          notes: body.notes ?? null,
          start_at: start.toISOString(),
          end_at: body.end_at ? new Date(body.end_at).toISOString() : null,
          kind: body.kind ?? "evento",
          remind_at: remindAt,
          now: nowIso(),
        });
        return sendJson(res, 200, { item });
      }

      if (url.pathname.startsWith("/v1/agenda/")) {
        const id = Number(decodeURIComponent(url.pathname.split("/").pop()));
        if (!Number.isInteger(id)) return sendJson(res, 400, { error: "id inválido." });
        if (req.method === "PATCH") {
          const body = await readBody(req);
          const item = store.agendaUpdate(id, body);
          if (!item) return sendJson(res, 404, { error: "Evento no encontrado." });
          return sendJson(res, 200, { item });
        }
        if (req.method === "DELETE") {
          store.agendaDelete(id);
          return sendJson(res, 200, { deleted: id });
        }
      }

      /* ---------------------------- redes ------------------------- */

      if (url.pathname === "/v1/social" && req.method === "GET") {
        const status = url.searchParams.get("status") ?? undefined;
        return sendJson(res, 200, { posts: store.socialList({ status, limit: 200 }) });
      }

      if (url.pathname === "/v1/social" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.channel || !body.content) {
          return sendJson(res, 400, { error: "Faltan channel y content." });
        }
        const post = store.socialAdd({
          channel: String(body.channel).toLowerCase(),
          content: body.content,
          media: body.media ?? null,
          scheduled_at: body.scheduled_at ? new Date(body.scheduled_at).toISOString() : null,
          status: body.scheduled_at ? "programado" : "borrador",
          now: nowIso(),
        });
        return sendJson(res, 200, { post });
      }

      if (/^\/v1\/social\/\d+\/publish$/.test(url.pathname) && req.method === "POST") {
        const id = Number(url.pathname.split("/")[3]);
        const post = store.socialGet(id);
        if (!post) return sendJson(res, 404, { error: "Publicación no encontrada." });
        try {
          const result = await publishPost(config, post);
          const updated = store.socialUpdate(id, {
            status: "publicado",
            published_at: nowIso(),
          });
          return sendJson(res, 200, { result, post: updated });
        } catch (error) {
          return sendJson(res, 400, { error: error.message });
        }
      }

      if (url.pathname.startsWith("/v1/social/")) {
        const id = Number(decodeURIComponent(url.pathname.split("/").pop()));
        if (!Number.isInteger(id)) return sendJson(res, 400, { error: "id inválido." });
        if (req.method === "PATCH") {
          const body = await readBody(req);
          const post = store.socialUpdate(id, body);
          if (!post) return sendJson(res, 404, { error: "Publicación no encontrada." });
          return sendJson(res, 200, { post });
        }
        if (req.method === "DELETE") {
          store.socialDelete(id);
          return sendJson(res, 200, { deleted: id });
        }
      }

      /* ---------------------------- equipo ------------------------ */

      if (url.pathname === "/v1/team" && req.method === "GET") {
        return sendJson(res, 200, {
          agents: store.teamAgents(),
          channels: store.channels(),
          workflows: store.workflows().map((w) => {
            let steps = [];
            try {
              steps = JSON.parse(w.steps);
            } catch {
              /* ignore */
            }
            return { id: w.id, name: w.name, stepCount: steps.length };
          }),
        });
      }

      if (url.pathname === "/v1/team/agents" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.name) return sendJson(res, 400, { error: "Falta name." });
        const id = store.teamAgentAdd({
          name: body.name,
          role: body.role ?? null,
          instructions: body.instructions ?? null,
          persona: body.persona ?? "adria",
          now: nowIso(),
        });
        return sendJson(res, 200, { agent: store.teamAgents().find((a) => a.id === id) });
      }

      if (url.pathname.startsWith("/v1/team/agents/") && req.method === "DELETE") {
        const id = Number(url.pathname.split("/").pop());
        store.teamAgentDelete(id);
        return sendJson(res, 200, { deleted: id });
      }

      if (url.pathname === "/v1/channels" && req.method === "POST") {
        const body = await readBody(req);
        const name = String(body.name ?? "").trim().replace(/^#/, "");
        if (!name) return sendJson(res, 400, { error: "Falta name." });
        try {
          const channel = store.channelAdd(name, body.topic ?? null, nowIso());
          return sendJson(res, 200, { channel });
        } catch {
          return sendJson(res, 400, { error: "Ese canal ya existe." });
        }
      }

      if (url.pathname.startsWith("/v1/channels/")) {
        const parts = url.pathname.split("/");
        const id = Number(parts[3]);
        if (!Number.isInteger(id)) return sendJson(res, 400, { error: "id inválido." });
        if (parts[4] === "messages" && req.method === "GET") {
          return sendJson(res, 200, { messages: store.channelMessages(id, 200) });
        }
        if (parts[4] === "messages" && req.method === "POST") {
          const body = await readBody(req);
          if (!store.channelGet(id)) return sendJson(res, 404, { error: "Canal no encontrado." });
          if (!body.content) return sendJson(res, 400, { error: "Falta content." });
          store.channelMessageAdd({
            channelId: id,
            sender: body.sender ?? "Tú",
            content: body.content,
            now: nowIso(),
          });
          return sendJson(res, 200, { ok: true });
        }
      }

      if (url.pathname === "/v1/workflows" && req.method === "GET") {
        return sendJson(res, 200, {
          workflows: store.workflows().map((w) => ({
            ...w,
            steps: JSON.parse(w.steps),
            trigger: w.trigger ? JSON.parse(w.trigger) : null,
          })),
          runs: store.workflowRuns(10),
        });
      }

      if (url.pathname === "/v1/workflows" && req.method === "POST") {
        const body = await readBody(req);
        const steps = Array.isArray(body.steps)
          ? body.steps
              .map((step) => (typeof step === "string" ? { prompt: step } : step))
              .filter((step) => step && step.prompt)
          : [];
        if (!body.name || !steps.length) {
          return sendJson(res, 400, { error: "Faltan name y al menos un paso." });
        }
        let workflow = store.workflowAdd(body.name, steps, nowIso());
        if (body.trigger) workflow = store.workflowUpdate(workflow.id, { trigger: body.trigger }) ?? workflow;
        return sendJson(res, 200, { workflow });
      }

      if (url.pathname.startsWith("/v1/workflows/")) {
        const parts = url.pathname.split("/");
        const id = Number(parts[3]);
        if (req.method === "DELETE") {
          store.workflowDelete(id);
          return sendJson(res, 200, { deleted: id });
        }
        if (req.method === "PATCH") {
          const body = await readBody(req).catch(() => ({}));
          const updated = store.workflowUpdate(id, body);
          if (!updated) return sendJson(res, 404, { error: "Workflow no encontrado." });
          return sendJson(res, 200, {
            workflow: {
              ...updated,
              steps: JSON.parse(updated.steps || "[]"),
              trigger: updated.trigger ? JSON.parse(updated.trigger) : null,
            },
          });
        }
        if (parts[4] === "run" && req.method === "POST") {
          const workflow = store.workflowGet(id);
          if (!workflow) return sendJson(res, 404, { error: "Workflow no encontrado." });
          const body = await readBody(req).catch(() => ({}));
          const steps = JSON.parse(workflow.steps);
          const runId = store.workflowRunStart(id, nowIso());
          try {
            let context = body.input ?? "";
            const outputs = [];
            for (let i = 0; i < steps.length; i++) {
              const step = steps[i];
              const sub = new Agent({
                config,
                store,
                provider: settings.provider,
                mode: settings.mode,
                persona: step.persona ?? "adria",
                skills,
                mcpTools: mcp.tools,
                ephemeral: true,
                approve: async () => false,
                onEvent: (event) =>
                  broadcast(null, { ...event, workflow: workflow.name, stepIndex: i + 1 }),
              });
              sub.store = null;
              sub.llm.model = settings.model;
              const prompt = `${step.prompt}\n\n${
                context ? `Contexto de pasos anteriores:\n${context}` : ""
              }`.trim();
              const reply = await sub.send(prompt, { title: step.name ?? `Paso ${i + 1}` });
              outputs.push({ step: step.name ?? `Paso ${i + 1}`, output: reply });
              context = `${context}\n\n[${step.name ?? "Paso " + (i + 1)}] ${reply}`
                .trim()
                .slice(-6000);
            }
            store.workflowRunFinish(runId, "completado", outputs, nowIso());
            return sendJson(res, 200, { runId, status: "completado", outputs });
          } catch (error) {
            store.workflowRunFinish(runId, "error", { error: error.message }, nowIso());
            return sendJson(res, 500, { error: error.message });
          }
        }
      }

      /* --------------------------- evolución ---------------------- */

      if (url.pathname === "/v1/evolve" && req.method === "GET") {
        return sendJson(res, 200, {
          insights: store.insights(80).map((i) => {
            let content = {};
            try {
              content = JSON.parse(i.content || "{}");
            } catch {
              content = { description: i.content || "", body: "" };
            }
            return { ...i, content: undefined, ...content };
          }),
          lastEvolve: store.metaGet("last_evolve"),
        });
      }

      if (url.pathname === "/v1/evolve/analyze" && req.method === "POST") {
        try {
          const result = await analyzeRecent({ config, store, provider: settings.provider });
          if (!result.skipped && result.insights.length) {
            if (config.evolve.autoApply !== false) {
              await autoApplyNew({ config, store, skills, insights: result.insights });
            }
            broadcast(null, { type: "insights_updated", count: result.insights.length });
          }
          return sendJson(res, 200, {
            analyzed: result.analyzed ?? 0,
            skipped: result.skipped ?? null,
            insights: (result.insights ?? []).map((i) => store.insightGet(i.id)),
          });
        } catch (error) {
          return sendJson(res, 500, { error: error.message });
        }
      }

      if (url.pathname.startsWith("/v1/evolve/apply/") && req.method === "POST") {
        const id = Number(url.pathname.split("/").pop());
        try {
          const result = applyInsight({ config, store, skills }, id);
          broadcast(null, { type: "insights_updated", count: 1 });
          return sendJson(res, 200, result);
        } catch (error) {
          return sendJson(res, 400, { error: error.message });
        }
      }

      if (url.pathname.startsWith("/v1/evolve/dismiss/") && req.method === "POST") {
        const id = Number(url.pathname.split("/").pop());
        return sendJson(res, 200, { insight: store.insightSetStatus(id, "descartado") });
      }

  /* ----------------------- automejora de código --------------------- */

  if (url.pathname === "/v1/self/code" && req.method === "GET") {
        return sendJson(res, 200, {
          version: Number(store.metaGet("code_version") ?? 0),
          lastUpdate: store.metaGet("code_last_update"),
          proposals: store.codeProposals(20).map((p) => ({
            ...p,
            changes: JSON.parse(p.changes || "[]"),
          })),
        });
      }

      if (url.pathname === "/v1/self/code/analyze" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        try {
          const proposals = await proposeCodeImprovements({
            config,
            store,
            provider: settings.provider,
            focus: body.focus ?? "",
          });
          return sendJson(res, 200, { proposals });
        } catch (error) {
          return sendJson(res, 500, { error: error.message });
        }
      }

      if (url.pathname.startsWith("/v1/self/code/apply/") && req.method === "POST") {
        const id = Number(url.pathname.split("/").pop());
        const body = await readBody(req).catch(() => ({}));
        try {
          const result = applyCodeProposal({ config, store, id });
          if (result.ok && body.restart) scheduleRestart();
          return sendJson(res, 200, result);
        } catch (error) {
          return sendJson(res, 400, { error: error.message });
        }
      }

      if (url.pathname === "/v1/self/restart" && req.method === "POST") {
        scheduleRestart();
        return sendJson(res, 200, { ok: true, restarting: true });
      }

      /* --------------------------- archivos ---------------------- */

      if (url.pathname === "/v1/uploads" && req.method === "POST") {
        const body = await readBody(req, 30_000_000).catch(() => null);
        if (!body || !body.data || !body.name) {
          return sendJson(res, 400, { error: "Faltan name y data (base64)." });
        }
        const raw = Buffer.from(String(body.data).replace(/^data:[^,]+,/, ""), "base64");
        if (raw.length > 20_000_000) {
          return sendJson(res, 400, { error: "Archivo demasiado grande (máx. 20 MB)." });
        }
        const safe = String(body.name).replace(/[^\w.\-() ]+/g, "_").slice(0, 120) || "archivo";
        const dir = path.join(config.workspace, "uploads");
        fs.mkdirSync(dir, { recursive: true });
        const fileName = `${Date.now()}-${safe}`;
        fs.writeFileSync(path.join(dir, fileName), raw);
        return sendJson(res, 200, {
          attachment: {
            name: safe,
            path: path.join("uploads", fileName).replace(/\\/g, "/"),
            mime: body.mime || "application/octet-stream",
            size: raw.length,
            kind: kindOf(safe, body.mime || ""),
          },
        });
      }

      if (url.pathname === "/v1/uploads/file" && req.method === "GET") {
        const abs = resolveInWorkspace(config.workspace, url.searchParams.get("path") || "", {
          allowOutside: false,
        });
        if (!fs.existsSync(abs) || !fs.statSync(abs).isFile()) {
          return sendJson(res, 404, { error: "Archivo no encontrado." });
        }
        const data = fs.readFileSync(abs);
        res.writeHead(
          200,
          baseHeaders({
            "content-type": MIME[path.extname(abs).toLowerCase()] ?? "application/octet-stream",
            "content-length": data.length,
            "cache-control": "no-store",
          }),
        );
        res.end(data);
        return;
      }

      /* --------------------------- voz (Whisper) ------------------ */

      if (url.pathname === "/v1/voice/transcribe" && req.method === "POST") {
        const body = await readBody(req, 30_000_000).catch(() => null);
        if (!body?.audio) return sendJson(res, 400, { error: "Falta audio (base64)." });
        const raw = Buffer.from(String(body.audio).replace(/^data:[^,]+,/, ""), "base64");
        const mime = String(body.mime || "audio/webm");
        const ext = mime.includes("wav") ? "wav" : mime.includes("ogg") ? "ogg" : mime.includes("mp4") || mime.includes("m4a") ? "m4a" : mime.includes("mpeg") ? "mp3" : "webm";
        const tmpDir = path.join(config.dataDir, "tmp");
        fs.mkdirSync(tmpDir, { recursive: true });
        const input = path.join(tmpDir, `voice-${Date.now()}.${ext}`);
        const wav = `${input}.conv.wav`;
        fs.writeFileSync(input, raw);
        try {
          const ff = spawnSync("ffmpeg", ["-y", "-i", input, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav], { encoding: "utf8", windowsHide: true, timeout: 30000 });
          if (ff.error || ff.status !== 0) {
            throw new Error("ffmpeg no pudo convertir el audio: " + String(ff.stderr || ff.error?.message || "").slice(-200));
          }
          const candidates = [
            config.voice?.whisperPython,
            process.env.ADRIA_WHISPER_PYTHON,
            path.join(config.dataDir, "voice-venv", "Scripts", "python.exe"),
            path.join(process.env.USERPROFILE ?? "", "OneDrive/Documentos/PROYECTOS/YOUTUBE AGENTE/.venv/Scripts/python.exe"),
          ].filter(Boolean);
          const python = candidates.find((candidate) => fs.existsSync(candidate)) ?? "python";
          const script = path.join(config.installDir ?? path.resolve("."), "scripts", "transcribe.py");
          const tr = spawnSync(python, [script, wav, config.voice?.whisperModel || "base", config.voice?.language || ""], { encoding: "utf8", windowsHide: true, timeout: 120000 });
          if (tr.error || tr.status !== 0) {
            throw new Error(String(tr.stderr || tr.error?.message || "Error transcribiendo").slice(-300));
          }
          const text = (tr.stdout || "").trim().split(/\r?\n/).filter(Boolean).pop() ?? "";
          return sendJson(res, 200, { text });
        } catch (error) {
          return sendJson(res, 500, { error: error.message });
        } finally {
          fs.rmSync(input, { force: true });
          fs.rmSync(wav, { force: true });
        }
      }

      /* ---------------------- exportar / importar ----------------- */

      if (url.pathname === "/v1/export" && req.method === "GET") {
        if (actor.role !== "owner") return sendJson(res, 403, { error: "Solo el dueño exporta." });
        return sendJson(res, 200, {
          adria: 1,
          exportedAt: nowIso(),
          skills: skills.map((s) => ({ name: s.name, description: s.description, body: s.body })),
          agents: store.teamAgents().map(({ id, created_at, ...rest }) => rest),
          workflows: store.workflows().map((w) => ({
            name: w.name,
            steps: JSON.parse(w.steps || "[]"),
            trigger: w.trigger ? JSON.parse(w.trigger) : null,
          })),
        });
      }

      if (url.pathname === "/v1/import" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const bundle = body.bundle;
        if (!bundle || bundle.adria !== 1) {
          return sendJson(res, 400, { error: "Bundle inválido (falta adria: 1)." });
        }
        const counts = { skills: 0, agents: 0, workflows: 0 };
        const dir = config.skills?.dirs?.[0] ?? path.join(config.workspace, "skills");
        for (const skill of Array.isArray(bundle.skills) ? bundle.skills : []) {
          if (!skill?.name || !skill?.body) continue;
          const slug = String(skill.name).toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "");
          if (!slug) continue;
          const file = path.join(dir, slug, "SKILL.md");
          if (fs.existsSync(file)) continue;
          fs.mkdirSync(path.dirname(file), { recursive: true });
          fs.writeFileSync(
            file,
            `---\nname: ${slug}\ndescription: ${String(skill.description ?? slug).replace(/\s+/g, " ").slice(0, 160)}\n---\n\n${skill.body}\n`,
            "utf8",
          );
          counts.skills++;
        }
        if (counts.skills) skills.splice(0, skills.length, ...loadSkills(config.skills.dirs));
        for (const agent of Array.isArray(bundle.agents) ? bundle.agents : []) {
          if (!agent?.name || store.teamAgentByName(agent.name)) continue;
          store.teamAgentAdd({
            name: agent.name,
            role: agent.role ?? null,
            instructions: agent.instructions ?? null,
            persona: agent.persona ?? "adria",
            now: nowIso(),
          });
          counts.agents++;
        }
        for (const wf of Array.isArray(bundle.workflows) ? bundle.workflows : []) {
          if (!wf?.name || !Array.isArray(wf.steps) || !wf.steps.length) continue;
          if (store.workflowByName(wf.name)) continue;
          let saved = store.workflowAdd(wf.name, wf.steps, nowIso());
          if (wf.trigger) saved = store.workflowUpdate(saved.id, { trigger: wf.trigger }) ?? saved;
          counts.workflows++;
        }
        return sendJson(res, 200, counts);
      }

      /* ------------------- auditoría y checkpoints ---------------- */

      if (url.pathname === "/v1/audit" && req.method === "GET") {
        const limit = Math.min(Number(url.searchParams.get("limit")) || 100, 500);
        return sendJson(res, 200, { entries: store.auditList(limit) });
      }

      if (url.pathname === "/v1/checkpoints" && req.method === "GET") {
        return sendJson(res, 200, { checkpoints: store.checkpointList(50) });
      }

      if (/^\/v1\/checkpoints\/\d+\/restore$/.test(url.pathname) && req.method === "POST") {
        const id = Number(url.pathname.split("/")[3]);
        try {
          return sendJson(res, 200, restoreCheckpoint(store, config, id));
        } catch (error) {
          return sendJson(res, 400, { error: error.message });
        }
      }

      /* --------------------------- miembros ----------------------- */

      if (url.pathname === "/v1/members" && req.method === "GET") {
        if (actor.role !== "owner") {
          return sendJson(res, 403, { error: "Solo el dueño ve los invitados." });
        }
        return sendJson(res, 200, {
          members: store.memberList(),
          owner: { name: "Dueño", role: "owner" },
        });
      }

      if (url.pathname === "/v1/members" && req.method === "POST") {
        const body = await readBody(req);
        const name = String(body.name ?? "").trim();
        if (!name) return sendJson(res, 400, { error: "Falta name." });
        const memberToken = crypto.randomBytes(18).toString("hex");
        const member = store.memberAdd({
          name: name.slice(0, 60),
          role: "invitado",
          token: memberToken,
          now: nowIso(),
        });
        return sendJson(res, 200, { member });
      }

      if (url.pathname.startsWith("/v1/members/") && req.method === "DELETE") {
        const id = Number(url.pathname.split("/").pop());
        store.memberDelete(id);
        return sendJson(res, 200, { deleted: id });
      }

      /* --------------------------- plugins ----------------------- */

      if (url.pathname === "/v1/plugins" && req.method === "GET") {
        const installed = installedIds(config, skills);
        return sendJson(res, 200, {
          plugins: catalog().map((plugin) => ({
            ...plugin,
            installed: installed.has(plugin.id),
            installedAt: store.pluginsInstalled().find((row) => row.id === plugin.id)?.installed_at ?? null,
          })),
        });
      }

      if (/^\/v1\/plugins\/[^/]+\/install$/.test(url.pathname) && req.method === "POST") {
        const id = decodeURIComponent(url.pathname.split("/")[3]);
        const body = await readBody(req).catch(() => ({}));
        try {
          const result = installPlugin({
            config,
            store,
            skills,
            id,
            env: body.env ?? {},
          });
          if (result.type === "mcp") {
            const plugin = getPlugin(id);
            const server = config.mcp.servers[id];
            if (plugin && server) {
              const connected = await connectMcpServers(
                { mcp: { servers: { [id]: server } } },
                { log: (message) => console.log(`  ${message}`) },
              );
              for (const [toolName, tool] of connected.tools) mcp.tools.set(toolName, tool);
              mcp.clients.push(...connected.clients);
              result.connected = connected.tools.size > 0;
              result.errors = connected.errors;
              result.tools = [...connected.tools.keys()].length;
              dropAgents();
            }
          }
          return sendJson(res, 200, result);
        } catch (error) {
          return sendJson(res, 400, { error: error.message });
        }
      }

      if (/^\/v1\/plugins\/[^/]+\/uninstall$/.test(url.pathname) && req.method === "POST") {
        const id = decodeURIComponent(url.pathname.split("/")[3]);
        try {
          const result = uninstallPlugin({ config, store, skills, id });
          for (const toolName of [...mcp.tools.keys()]) {
            if (toolName.startsWith(`mcp__${id}__`)) mcp.tools.delete(toolName);
          }
          dropAgents();
          return sendJson(res, 200, result);
        } catch (error) {
          return sendJson(res, 400, { error: error.message });
        }
      }

      /* ------------------------------ fs -------------------------- */

      if (url.pathname === "/v1/fs/list" && req.method === "GET") {
        const target = resolveInWorkspace(config.workspace, url.searchParams.get("path") || ".", {
          allowOutside: config.permissions.allowOutsideWorkspace,
        });
        const stat = fs.statSync(target);
        if (!stat.isDirectory()) return sendJson(res, 400, { error: "No es un directorio." });
        const entries = fs
          .readdirSync(target, { withFileTypes: true })
          .map((entry) => {
            let size = 0;
            try {
              if (entry.isFile()) size = fs.statSync(path.join(target, entry.name)).size;
            } catch {
              /* ignore */
            }
            return {
              name: entry.name,
              type: entry.isDirectory() ? "dir" : "file",
              size,
            };
          })
          .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === "dir" ? -1 : 1));
        return sendJson(res, 200, {
          path: path.relative(config.workspace, target) || ".",
          entries,
        });
      }

      if (url.pathname === "/v1/fs/tree" && req.method === "GET") {
        const files = walkFiles(config.workspace, { maxFiles: 4000 });
        return sendJson(res, 200, {
          files: files.map((file) => relativeTo(config.workspace, file)),
        });
      }

      if (url.pathname === "/v1/git/status" && req.method === "GET") {
        const output = await runShell("git status --porcelain=v1 -b", {
          cwd: config.workspace,
          timeoutMs: 10_000,
          maxBytes: 40_000,
        });
        if (/not a git repository/i.test(output)) {
          return sendJson(res, 200, { repo: false });
        }
        const body = output.split("--- stdout ---")[1] ?? "";
        const lines = body.split(/\r?\n/).filter(Boolean);
        let branch = null;
        const changes = [];
        for (const line of lines) {
          if (line.startsWith("## ")) {
            branch = line.slice(3).split("...")[0].trim();
            continue;
          }
          const status = line.slice(0, 2).trim();
          const file = line.slice(3).trim();
          if (file) changes.push({ status, path: file });
        }
        return sendJson(res, 200, { repo: true, branch, changes });
      }

      if (url.pathname === "/v1/fs/read" && req.method === "GET") {
        const target = resolveInWorkspace(config.workspace, url.searchParams.get("path") || "", {
          allowOutside: config.permissions.allowOutsideWorkspace,
        });
        const stat = fs.statSync(target);
        if (!stat.isFile()) return sendJson(res, 400, { error: "No es un archivo." });
        if (stat.size > 2_000_000) return sendJson(res, 400, { error: "Archivo demasiado grande." });
        const buf = fs.readFileSync(target);
        if (buf.subarray(0, 8000).includes(0)) {
          return sendJson(res, 400, { error: "Archivo binario." });
        }
        return sendJson(res, 200, {
          path: path.relative(config.workspace, target),
          content: buf.toString("utf8"),
          size: stat.size,
        });
      }

      if (url.pathname === "/v1/fs/write" && req.method === "POST") {
        const body = await readBody(req);
        const target = resolveInWorkspace(config.workspace, body.path || "", {
          allowOutside: config.permissions.allowOutsideWorkspace,
        });
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, body.content ?? "", "utf8");
        return sendJson(res, 200, { saved: path.relative(config.workspace, target) });
      }

      /* -------------------------- terminal ----------------------- */

      if (url.pathname === "/v1/ptys" && req.method === "GET") {
        return sendJson(res, 200, {
          ptys: [...ptys.values()].map((pty) => ({ id: pty.id, shell: pty.shell })),
        });
      }

      if (url.pathname === "/v1/pty" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const cwd = resolveInWorkspace(config.workspace, body.cwd || ".", {
          allowOutside: config.permissions.allowOutsideWorkspace,
        });
        const pty = createPty(cwd);
        return sendJson(res, 200, { ptyId: pty.id, shell: pty.shell });
      }

      if (url.pathname.startsWith("/v1/pty/")) {
        const rest = url.pathname.slice("/v1/pty/".length).split("/");
        const pty = ptys.get(rest[0]);
        if (!pty) return sendJson(res, 404, { error: "Terminal no encontrada." });

        if (rest[1] === "stream" && req.method === "GET") {
          res.writeHead(
            200,
            baseHeaders({
              "content-type": "text/event-stream; charset=utf-8",
              "cache-control": "no-cache, no-transform",
              connection: "keep-alive",
              "x-accel-buffering": "no",
            }),
          );
          if (pty.buffer) {
            res.write(`event: data\ndata: ${JSON.stringify({ data: pty.buffer })}\n\n`);
          }
          pty.subscribers.add(res);
          const heartbeat = setInterval(() => {
            try {
              res.write("event: ping\ndata: {}\n\n");
            } catch {
              /* ignore */
            }
          }, 15_000);
          req.on("close", () => {
            clearInterval(heartbeat);
            pty.subscribers.delete(res);
          });
          return;
        }

        if (rest[1] === "input" && req.method === "POST") {
          const body = await readBody(req);
          if (typeof body.data === "string" && pty.child.stdin.writable) {
            pty.child.stdin.write(body.data);
          }
          return sendJson(res, 200, { ok: true });
        }

        if (rest[1] === "resize" && req.method === "POST") {
          return sendJson(res, 200, { ok: true });
        }

        if (req.method === "DELETE") {
          try {
            pty.child.kill();
          } catch {
            /* ignore */
          }
          ptys.delete(pty.id);
          for (const client of pty.subscribers) {
            try {
              client.end();
            } catch {
              /* ignore */
            }
          }
          return sendJson(res, 200, { deleted: pty.id });
        }
        return sendJson(res, 404, { error: "Ruta de terminal no encontrada." });
      }

      if (url.pathname === "/v1/terminal" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.command) return sendJson(res, 400, { error: "Falta command." });
        const cwd = resolveInWorkspace(config.workspace, body.cwd || ".", {
          allowOutside: config.permissions.allowOutsideWorkspace,
        });
        const output = await runShell(body.command, {
          cwd,
          timeoutMs: Math.min(Number(body.timeout_ms) || 60_000, 600_000),
          maxBytes: 200_000,
        });
        return sendJson(res, 200, { output });
      }

      /* -------------------------- aprobación ---------------------- */

      if (url.pathname.startsWith("/v1/approvals/") && req.method === "POST") {
        const id = decodeURIComponent(url.pathname.split("/").pop());
        const resolve = approvals.get(id);
        if (!resolve) return sendJson(res, 404, { error: "Aprobación expirada." });
        const body = await readBody(req);
        resolve(Boolean(body.allow));
        return sendJson(res, 200, { resolved: id, allow: Boolean(body.allow) });
      }

      if (url.pathname === "/v1/cancel" && req.method === "POST") {
        const body = await readBody(req);
        if (body.sessionId && agents.has(body.sessionId)) {
          agents.get(body.sessionId).agent.cancel();
          agents.delete(body.sessionId);
        }
        return sendJson(res, 200, { cancelled: true });
      }

      /* --------------------------- navegador --------------------- */

      if (url.pathname === "/v1/browser/state" && req.method === "GET") {
        const bm = getBrowser(config);
        const running = bm.running;
        const tabs = running ? await bm.listTabs() : [];
        const active = running ? await bm.activeInfo().catch(() => null) : null;
        return sendJson(res, 200, {
          running,
          activeId: bm.activeId,
          tabs: tabs.map((tab) => ({
            id: tab.id,
            url: active && tab.id === bm.activeId && active.url ? active.url : tab.url,
            title: active && tab.id === bm.activeId && active.title ? active.title : tab.title,
            active: tab.id === bm.activeId,
          })),
        });
      }

      if (url.pathname === "/v1/browser/navigate" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.url) return sendJson(res, 400, { error: "Falta url." });
        const info = await getBrowser(config).navigate(String(body.url));
        return sendJson(res, 200, { ok: true, info });
      }

      if (url.pathname === "/v1/browser/new-tab" && req.method === "POST") {
        const body = await readBody(req).catch(() => ({}));
        const tab = await getBrowser(config).newTab(body.url || "about:blank");
        return sendJson(res, 200, { ok: true, tab: { id: tab.id, url: tab.url } });
      }

      if (url.pathname === "/v1/browser/activate" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.id) return sendJson(res, 400, { error: "Falta id." });
        await getBrowser(config).activateTab(String(body.id));
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/v1/browser/close-tab" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.id) return sendJson(res, 400, { error: "Falta id." });
        await getBrowser(config).closeTab(String(body.id));
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/v1/browser/back" && req.method === "POST") {
        return sendJson(res, 200, { ok: true, result: await getBrowser(config).back() });
      }

      if (url.pathname === "/v1/browser/reload" && req.method === "POST") {
        await getBrowser(config).reload();
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/v1/browser/click" && req.method === "POST") {
        const body = await readBody(req);
        await getBrowser(config).clickAt(Number(body.x), Number(body.y));
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/v1/browser/type" && req.method === "POST") {
        const body = await readBody(req);
        await getBrowser(config).typeText(body.text ?? "", Boolean(body.submit));
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/v1/browser/scroll" && req.method === "POST") {
        const body = await readBody(req);
        await getBrowser(config).scroll({ dy: Number(body.dy) || 0 });
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/v1/browser/close" && req.method === "POST") {
        await getBrowser(config).shutdown();
        return sendJson(res, 200, { ok: true });
      }

      if (url.pathname === "/v1/browser/screenshot" && req.method === "GET") {
        const bm = getBrowser(config);
        if (!bm.running) return sendJson(res, 409, { error: "El navegador no está iniciado." });
        const base64 = await bm.screenshotRaw();
        const png = Buffer.from(base64, "base64");
        const etag = `"${crypto.createHash("sha1").update(png).digest("hex")}"`;
        if (req.headers["if-none-match"] === etag) {
          res.writeHead(304, baseHeaders({ etag, "cache-control": "no-store" }));
          res.end();
          return;
        }
        res.writeHead(
          200,
          baseHeaders({
            "content-type": "image/png",
            "content-length": png.length,
            "cache-control": "no-store",
            etag,
          }),
        );
        res.end(png);
        return;
      }

      /* ----------------------------- chat ------------------------- */

      if (url.pathname === "/v1/chat/async" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.message && !(Array.isArray(body.attachments) && body.attachments.length)) return sendJson(res, 400, { error: "Falta message o attachments." });
        const agent = getAgent(body.sessionId);
        if (running.has(agent.sessionId)) {
          return sendJson(res, 409, { error: "La sesión ya está ejecutando.", sessionId: agent.sessionId });
        }
        const task = withLock(agent.sessionId, () =>
          agent.send(body.message, { title: body.title, attachments: body.attachments }),
        )
          .then((reply) => {
            broadcast(agent.sessionId, { type: "done", reply, usage: agent.usage });
          })
          .catch((error) => {
            if (!/cancelada/i.test(error.message)) {
              broadcast(agent.sessionId, { type: "error", message: error.message });
            }
          })
          .finally(() => {
            running.delete(agent.sessionId);
          });
        running.set(agent.sessionId, task);
        return sendJson(res, 202, { sessionId: agent.sessionId, started: true });
      }

      if (url.pathname === "/v1/chat" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.message && !(Array.isArray(body.attachments) && body.attachments.length)) return sendJson(res, 400, { error: "Falta message o attachments." });
        const agent = getAgent(body.sessionId);
        const entry = agents.get(agent.sessionId);
        const reply = await withLock(agent.sessionId, () =>
          agent.send(body.message, { title: body.title, attachments: body.attachments }),
        );
        entry.runtime.sink = null;
        return sendJson(res, 200, { sessionId: agent.sessionId, reply });
      }

      if (url.pathname === "/v1/chat/stream" && req.method === "POST") {
        const body = await readBody(req);
        if (!body.message && !(Array.isArray(body.attachments) && body.attachments.length)) return sendJson(res, 400, { error: "Falta message o attachments." });
        const agent = getAgent(body.sessionId);
        const entry = agents.get(agent.sessionId);

        res.writeHead(
          200,
          baseHeaders({
            "content-type": "text/event-stream; charset=utf-8",
            "cache-control": "no-cache, no-transform",
            connection: "keep-alive",
            "x-accel-buffering": "no",
          }),
        );
        const send = (event, data) => {
          if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };
        entry.runtime.sink = (event) => send(event.type ?? "event", event);
        send("open", { sessionId: agent.sessionId });

        let closed = false;
        req.on("close", () => {
          closed = true;
          entry.runtime.sink = null;
        });

        const heartbeat = setInterval(() => send("ping", { time: Date.now() }), 15_000);
        try {
          const reply = await withLock(agent.sessionId, () =>
            agent.send(body.message, { title: body.title, attachments: body.attachments }),
          );
          send("done", { sessionId: agent.sessionId, reply, usage: agent.usage });
        } catch (error) {
          send("error", { message: error.message });
        } finally {
          clearInterval(heartbeat);
          entry.runtime.sink = null;
          if (!closed) res.end();
        }
        return;
      }

      return sendJson(res, 404, { error: "Ruta no encontrada." });
    } catch (error) {
      if (!res.headersSent) sendJson(res, 500, { error: error.message });
      else {
        try {
          res.end();
        } catch {
          /* ignore */
        }
      }
    }
  });

  const { host, port } = config.server;
  server.on("error", (error) => {    if (error.code === "EADDRINUSE") {
      console.error(`\nEl puerto ${port} ya está en uso. Usa ADRIA_PORT= otro puerto.\n`);
    } else {
      console.error(`\nError del servidor: ${error.message}\n`);
    }
    process.exitCode = 1;
  });
  server.listen(port, host, () => {
    const url = `http://${host}:${port}`;
    console.log(`\n  ADRIA · app local en ${url}`);
    console.log(`  token UI: ${token}`);
    console.log(`  (guardado en ${path.join(config.dataDir, ".ui-token")})\n`);
  });

  let evolveRunning = false;
  const tick = () => {
    const now = nowIso();
    for (const item of store.agendaDueReminders(now)) {
      broadcast(null, { type: "reminder", item });
      notifyExternal?.(`⏰ Recordatorio: ${item.title}\n${item.start_at}`);
    }
    for (const post of store.socialDue(now)) {
      broadcast(null, { type: "social_due", post });
      notifyExternal?.(`📣 Publicación programada (${post.channel}):\n${post.content.slice(0, 500)}`);
    }
    if (config.evolve?.enabled !== false && !evolveRunning) {
      const interval = (config.evolve?.intervalHours ?? 12) * 3600_000;
      const last = store.metaGet("last_evolve") ?? store.metaGet("last_evolve_attempt");
      if (!last || Date.now() - Date.parse(last) > interval) {
        const users =
          store.db.prepare(`SELECT COUNT(*) AS c FROM messages WHERE role = 'user'`).get()?.c ?? 0;
        if (users >= (config.evolve?.minMessages ?? 13)) {
          evolveRunning = true;
          store.metaSet("last_evolve_attempt", nowIso());
          analyzeRecent({ config, store, provider: settings.provider })
            .then(async (result) => {
              if (result.insights?.length) {
                if (config.evolve.autoApply !== false) {
                  await autoApplyNew({ config, store, skills, insights: result.insights });
                }
                broadcast(null, { type: "insights_updated", count: result.insights.length });
              }
            })
            .catch(() => {})
            .finally(() => {
              evolveRunning = false;
            });
        }
      }
    }
    for (const wf of store.workflows()) {
      let trigger = null;
      try {
        trigger = JSON.parse(wf.trigger || "null");
      } catch {
        trigger = null;
      }
      if (!trigger || trigger.type !== "schedule" || trigger.enabled === false) continue;
      if (runningWorkflows.has(Number(wf.id))) continue;
      const last = store.workflowLastRun(wf.id);
      const lastAt = last?.created_at ? Date.parse(last.created_at) : 0;
      let due = false;
      if (trigger.everyMinutes > 0) {
        due = lastAt > 0 && Date.now() - lastAt >= trigger.everyMinutes * 60000;
      } else if (/^\d{1,2}:\d{2}$/.test(trigger.dailyAt || "")) {
        const [h, m] = trigger.dailyAt.split(":").map(Number);
        const nowDate = new Date();
        const sameDay = lastAt > 0 && new Date(lastAt).toDateString() === nowDate.toDateString();
        due = nowDate.getHours() === h && nowDate.getMinutes() === m && !sameDay;
      }
      if (due) runWorkflowById(wf.id, trigger.input ?? "", "schedule").catch(() => {});
    }
  };
  const reminderTimer = setInterval(tick, 30_000);
  reminderTimer.unref?.();
  server.on("close", () => clearInterval(reminderTimer));
  tick();

  return { server, token, url: `http://${host}:${port}` };
}
