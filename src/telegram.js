import { Agent } from "./agent.js";
import { PERMISSION_MODES } from "./config.js";
import { listPersonas, personaFor } from "./personas.js";
import { nowIso, uid } from "./util.js";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const API_BASE = "https://api.telegram.org/bot";
const MAX_MESSAGE = 4000;
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000;
const PROGRESS_TOOLS = new Set(["run_shell", "write_file", "edit_file", "task"]);

const HELP = `Soy Adria, tu agente local.

Puedo leer y editar archivos, ejecutar comandos, gestionar tu agenda y tus redes, y delegar en subagentes.

Comandos:
/help · esta ayuda
/new [persona] · nueva conversación (adria, nova, forge, pulse)
/personas · agentes disponibles
/sessions · sesiones guardadas
/resume <id|#> · retomar una sesión
/mode <readonly|ask|auto|full> · permisos
/status · estado actual
/agenda · próximos eventos
/redes · publicaciones y borradores
/cancel · detener el trabajo actual
/id · tu chat id

También puedes escribirme directamente lo que quieras hacer.`;

function chunk(text, size = MAX_MESSAGE) {
  const out = [];
  let rest = String(text ?? "");
  while (rest.length > size) {
    let cut = rest.lastIndexOf("\n", size);
    if (cut < size * 0.5) cut = size;
    out.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  if (rest) out.push(rest);
  return out.length ? out : [""];
}

function summarize(name, args) {
  if (!args || typeof args !== "object") return "";
  if (name === "run_shell") return args.command;
  if (args.path) return args.path;
  if (name === "task") return args.description;
  const json = JSON.stringify(args);
  return json.length > 80 ? json.slice(0, 80) + "…" : json;
}

/**
 * Canal de Telegram para Adria: long polling, aprobaciones con botones y
 * comandos de agenda/redes. Usa un bot propio (TELEGRAM_ADRIA_TOKEN).
 */
export async function createTelegramBot({
  config,
  store,
  provider,
  mcp,
  skills,
  token,
  chatIds = [],
  log = () => {},
  onReady = () => {},
}) {
  const storeFile = path.join(config.dataDir, "telegram-chats.json");
  let savedChats = [];
  try {
    const parsed = JSON.parse(fs.readFileSync(storeFile, "utf8"));
    if (Array.isArray(parsed)) savedChats = parsed;
  } catch {
    /* aún no hay chats emparejados */
  }
  const allowed = new Set([...chatIds.map(String), ...savedChats.map(String)].filter(Boolean));
  let pairingMode = allowed.size === 0;
  const pairCode = String(crypto.randomInt(100000, 1000000));
  const saveAllowed = () => {
    try {
      fs.mkdirSync(config.dataDir, { recursive: true });
      fs.writeFileSync(storeFile, JSON.stringify([...allowed]), "utf8");
    } catch {
      /* ignore */
    }
  };
  const chats = new Map(); // chatId -> { agent, sessionId, running }
  const approvals = new Map(); // approvalId -> { resolve, chatId, messageId }
  let offset = 0;
  let stopped = false;
  let me = null;

  async function api(method, payload, timeoutMs = 25_000) {
    const response = await fetch(`${API_BASE}${token}/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload ?? {}),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const data = await response.json().catch(() => ({}));
    if (!data.ok) {
      const error = new Error(data.description || `Telegram HTTP ${response.status}`);
      error.telegram = data;
      throw error;
    }
    return data.result;
  }

  async function send(chatId, text, extra = {}) {
    const parts = chunk(text);
    let last = null;
    for (const part of parts) {
      last = await api("sendMessage", {
        chat_id: chatId,
        text: part || "(vacío)",
        disable_web_page_preview: true,
        ...extra,
      });
    }
    return last;
  }

  async function typing(chatId) {
    await api("sendChatAction", { chat_id: chatId, action: "typing" }).catch(() => {});
  }

  function chatState(chatId) {
    if (!chats.has(chatId)) chats.set(chatId, { agent: null, sessionId: null, running: false });
    return chats.get(chatId);
  }

  function buildAgent(state, chatId) {
    const agent = new Agent({
      config,
      store,
      provider,
      sessionId: state.sessionId ?? undefined,
      mode: config.permissions.mode,
      persona: state.persona ?? "adria",
      skills,
      mcpTools: mcp.tools,
      onEvent: (event) => {
        if (event.type !== "tool_start") return;
        if (!PROGRESS_TOOLS.has(event.name)) return;
        send(chatId, `🔧 ${event.name} ${summarize(event.name, event.args)}`).catch(() => {});
      },
      approve: (info) => requestApproval(chatId, info),
    });
    state.agent = agent;
    state.sessionId = agent.sessionId;
    return agent;
  }

  async function requestApproval(chatId, info) {
    const approvalId = uid("ap");
    const detail =
      info.tool === "run_shell"
        ? `$ ${info.args?.command ?? ""}`
        : JSON.stringify(info.args ?? {}, null, 2);
    const diff = info.diff ? `\n\n${info.diff.slice(0, 2500)}` : "";
    const text = `⚠ Aprobación requerida · ${info.tool}\n\n${detail}${diff}`;
    const message = await send(chatId, text, {
      reply_markup: {
        inline_keyboard: [
          [
            { text: "✅ Permitir", callback_data: `ap|${approvalId}|1` },
            { text: "⛔ Rechazar", callback_data: `ap|${approvalId}|0` },
          ],
        ],
      },
    });
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        approvals.delete(approvalId);
        resolve(false);
      }, APPROVAL_TIMEOUT_MS);
      approvals.set(approvalId, {
        resolve: (value) => {
          clearTimeout(timer);
          approvals.delete(approvalId);
          resolve(Boolean(value));
        },
        chatId,
        messageId: message?.message_id,
      });
    });
  }

  async function handleCallback(query) {
    const [kind, approvalId, decision] = String(query.data ?? "").split("|");
    if (kind !== "ap" || !approvalId) return;
    const entry = approvals.get(approvalId);
    if (!entry) {
      await api("answerCallbackQuery", {
        callback_query_id: query.id,
        text: "Aprobación expirada.",
        show_alert: true,
      }).catch(() => {});
      return;
    }
    entry.resolve(decision === "1");
    await api("answerCallbackQuery", {
      callback_query_id: query.id,
      text: decision === "1" ? "Permitido" : "Rechazado",
    }).catch(() => {});
    if (entry.messageId) {
      await api("editMessageReplyMarkup", {
        chat_id: query.message?.chat?.id ?? entry.chatId,
        message_id: entry.messageId,
        reply_markup: { inline_keyboard: [] },
      }).catch(() => {});
    }
  }

  async function runAgent(chatId, state, text) {
    const agent = state.agent ?? buildAgent(state, chatId);
    state.running = true;
    const typingTimer = setInterval(() => typing(chatId), 4500);
    typing(chatId).catch(() => {});
    try {
      const reply = await agent.send(text);
      state.sessionId = agent.sessionId;
      await send(chatId, reply || "(sin respuesta)");
    } catch (error) {
      await send(chatId, `Error: ${error.message}`);
    } finally {
      clearInterval(typingTimer);
      state.running = false;
    }
  }

  async function handleCommand(chatId, state, command, arg) {
    switch (command) {
      case "/start":
        return send(chatId, pairingMode ? `Tu chat id es ${chatId}.` : "Hola, soy Adria. ¿Qué hacemos?");
      case "/help":
        return send(chatId, HELP);
      case "/id":
        return send(chatId, `chat_id: ${chatId}`);
      case "/personas":
        return send(
          chatId,
          listPersonas()
            .map((p) => `- ${p.id}: ${p.name} · ${p.tagline}`)
            .join("\n"),
        );
      case "/new": {
        const persona = arg && personaFor(arg).id === arg ? arg : "adria";
        state.agent = null;
        state.sessionId = null;
        state.persona = persona;
        return send(chatId, `Nueva conversación con ${personaFor(persona).name}.`);
      }
      case "/sessions": {
        const rows = store.listSessions(15);
        if (!rows.length) return send(chatId, "No hay sesiones.");
        return send(
          chatId,
          rows
            .map((s, i) => `${i + 1}. ${s.id} · ${s.title ?? "(sin título)"} · ${s.message_count} msg`)
            .join("\n"),
        );
      }
      case "/resume": {
        const rows = store.listSessions(15);
        const index = Number(arg);
        const target = Number.isInteger(index) && index > 0 ? rows[index - 1]?.id : arg;
        if (!target || !store.getSession(target)) return send(chatId, "Sesión no encontrada.");
        state.agent = null;
        state.sessionId = target;
        return send(chatId, `Sesión reanudada: ${target}`);
      }
      case "/mode": {
        if (!PERMISSION_MODES.includes(arg)) {
          return send(chatId, `Modo inválido. Usa: ${PERMISSION_MODES.join(", ")}`);
        }
        config.permissions.mode = arg;
        if (state.agent) state.agent.mode = arg;
        return send(chatId, `Modo: ${arg}`);
      }
      case "/status": {
        const s = state.sessionId ? store.getSession(state.sessionId) : null;
        return send(
          chatId,
          [
            `proveedor: ${provider}`,
            `modelo: ${agentModel()}`,
            `modo: ${config.permissions.mode}`,
            `sesión: ${state.sessionId ?? "(nueva)"}`,
            `título: ${s?.title ?? "—"}`,
            `corriendo: ${state.running ? "sí" : "no"}`,
          ].join("\n"),
        );
      }
      case "/agenda": {
        const from = nowIso();
        const to = new Date(Date.now() + 7 * 86_400_000).toISOString();
        const rows = store.agendaList({ from, to, limit: 30 });
        if (!rows.length) return send(chatId, "Sin eventos en los próximos 7 días.");
        return send(
          chatId,
          rows.map((r) => `#${r.id} ${r.start_at} · ${r.title}`).join("\n"),
        );
      }
      case "/redes": {
        const rows = store.socialList({ limit: 20 });
        if (!rows.length) return send(chatId, "Sin publicaciones.");
        return send(
          chatId,
          rows
            .map((r) => `#${r.id} [${r.status}] ${r.channel} · ${r.content.slice(0, 80)}`)
            .join("\n"),
        );
      }
      case "/cancel": {
        state.agent?.cancel();
        return send(chatId, "Cancelado.");
      }
      default:
        return send(chatId, `Comando desconocido: ${command}. Usa /help.`);
    }
  }

  function agentModel() {
    return config.providers?.[provider]?.model ?? "—";
  }

  async function handleMessage(message) {
    const chatId = String(message.chat.id);
    const text = (message.text ?? "").trim();
    if (!text) return;

    if (pairingMode) {
      if (text.startsWith("/pair")) {
        const code = text.split(/\s+/)[1] ?? "";
        if (code !== pairCode) {
          await send(chatId, "Código incorrecto. Mira el código en la consola de Adria (PC).");
          return;
        }
        allowed.add(chatId);
        pairingMode = false;
        saveAllowed();
        await send(chatId, "✅ Chat emparejado. Ya puedes hablar con Adria. Escribe /help.");
        log(`Telegram emparejado con chat ${chatId}.`);
        return;
      }
      await send(
        chatId,
        "Bot en modo emparejamiento.\nMira el código en la consola de Adria (PC) y envía:\n/pair CÓDIGO",
      );
      return;
    }

    if (!allowed.has(chatId)) {
      await send(chatId, "No autorizado.");
      return;
    }

    const state = chatState(chatId);

    if (text.startsWith("/")) {
      const [command, ...rest] = text.split(/\s+/);
      await handleCommand(chatId, state, command, rest.join(" ").trim());
      return;
    }

    if (state.running) {
      await send(chatId, "Todavía estoy trabajando. Espera o usa /cancel.");
      return;
    }
    await runAgent(chatId, state, text);
  }

  async function poll() {
    while (!stopped) {
      try {
        const updates = await api(
          "getUpdates",
          {
            offset,
            timeout: 50,
            allowed_updates: ["message", "callback_query"],
          },
          60_000,
        );
        for (const update of updates) {
          offset = Math.max(offset, update.update_id + 1);
          try {
            if (update.message) await handleMessage(update.message);
            else if (update.callback_query) await handleCallback(update.callback_query);
          } catch (error) {
            log(`Telegram update error: ${error.message}`);
          }
        }
      } catch (error) {
        if (stopped) break;
        log(`Telegram polling error: ${error.message}`);
        await new Promise((resolve) => setTimeout(resolve, 4000));
      }
    }
  }

  me = await api("getMe");
  const init = await api("getUpdates", { offset: -1, limit: 1, timeout: 0 });
  if (init.length) offset = init[0].update_id + 1;
  log(
    `Telegram: @${me.username} listo${
      pairingMode ? ` (modo emparejamiento: envía /pair ${pairCode} desde tu Telegram)` : ""
    }.`,
  );
  onReady({ username: me.username });
  poll().catch((error) => log(`Telegram detenido: ${error.message}`));

  return {
    username: me.username,
    async notify(text) {
      const targets = allowed.size ? [...allowed] : [];
      for (const chatId of targets) {
        await send(chatId, text).catch(() => {});
      }
    },
    stop() {
      stopped = true;
      for (const [, entry] of approvals) entry.resolve(false);
      approvals.clear();
    },
  };
}
