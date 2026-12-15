/* Adria — app de escritorio local. Sin frameworks. */

let TOKEN = document.querySelector('meta[name="adria-token"]').content;
(() => {
  try {
    const url = new URL(location.href);
    const invite = url.searchParams.get("t");
    if (invite) {
      localStorage.setItem("adria_token", invite);
      url.searchParams.delete("t");
      history.replaceState(null, "", url.pathname + url.search + url.hash);
    }
    const stored = localStorage.getItem("adria_token");
    if (stored) TOKEN = stored;
  } catch {
    /* ignore */
  }
})();
const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];

const state = {
  info: null,
  sessions: [],
  activeId: null,
  views: new Map(),
  running: new Set(),
  fsPath: ".",
  editingPath: null,
  skills: [],
  personas: [],
  tab: "files",
  eventsAbort: null,
  terminals: new Map(),
  activePty: null,
  recognition: null,
  listening: false,
  pendingFiles: [],
  voiceMode: false,
  voiceBusy: false,
  voiceRec: null,
  voiceUseRecorder: false,
  voiceMedia: null,
  voiceFinal: "",
  voiceName: localStorage.getItem("adria_voice") || "",
  voiceRate: Number(localStorage.getItem("adria_voice_rate")) || 1,
};

/* ================================================================== */
/* API y streaming                                                    */
/* ================================================================== */

async function api(path, { method = "GET", body } = {}) {
  const response = await fetch(path, {
    method,
    headers: {
      "x-adria-token": TOKEN,
      ...(body ? { "content-type": "application/json" } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let data = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

async function streamSSE(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let index;
    while ((index = buffer.indexOf("\n\n")) >= 0) {
      const block = buffer.slice(0, index);
      buffer = buffer.slice(index + 2);
      let event = "message";
      let data = "";
      for (const line of block.split("\n")) {
        if (line.startsWith("event:")) event = line.slice(6).trim();
        else if (line.startsWith("data:")) data += line.slice(5).trim();
      }
      if (!data) continue;
      try {
        onEvent(event, JSON.parse(data));
      } catch {
        /* frame inválido */
      }
    }
  }
}

async function streamGET(path, onEvent, signal) {
  const response = await fetch(path, { headers: { "x-adria-token": TOKEN }, signal });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  await streamSSE(response, onEvent);
}

/* ================================================================== */
/* Utilidades                                                         */
/* ================================================================== */

function toast(message, kind = "ok") {
  const el = document.createElement("div");
  el.className = `toast ${kind === "error" ? "error" : ""}`;
  el.textContent = message;
  $("#toasts").append(el);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity .25s";
    setTimeout(() => el.remove(), 300);
  }, 4200);
}

function notify(title, body) {
  toast(`${title} — ${body}`);
  try {
    if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, icon: "/icon-192.png" });
    }
  } catch {
    /* sin notificaciones */
  }
}

function relTime(iso) {
  const diff = (Date.now() - new Date(iso).getTime()) / 1000;
  if (Number.isNaN(diff)) return "";
  if (diff < 60) return "ahora";
  if (diff < 3600) return `hace ${Math.floor(diff / 60)} min`;
  if (diff < 86400) return `hace ${Math.floor(diff / 3600)} h`;
  if (diff < 604800) return `hace ${Math.floor(diff / 86400)} d`;
  return new Date(iso).toLocaleDateString();
}

function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function stripAnsi(text) {
  return String(text)
    .replace(/\x1b\][^\x07]*\x07/g, "")
    .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, "")
    .replace(/\x1b[@-_]/g, "");
}

function hexToRgba(hex, alpha) {
  const value = hex.replace("#", "");
  const r = parseInt(value.slice(0, 2), 16);
  const g = parseInt(value.slice(2, 4), 16);
  const b = parseInt(value.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

function personaInfo(id) {
  return (
    state.personas.find((persona) => persona.id === id) ??
    state.personas[0] ?? {
      id: "adria",
      name: "Adria",
      color: "#6df0b0",
      icon: "",
      tagline: "Asistente general",
    }
  );
}

function personaIcon(id, size = 16) {
  const persona = personaInfo(id);
  if (persona.avatar) {
    const img = document.createElement("img");
    img.src = persona.avatar;
    img.alt = persona.name;
    return img;
  }
  const span = document.createElement("span");
  span.style.display = "inline-flex";
  span.style.color = persona.color;
  span.innerHTML = `<svg viewBox="0 0 24 24" width="${size}" height="${size}" aria-hidden="true">${persona.icon}</svg>`;
  return span;
}

function buildAvatar(id) {
  const persona = personaInfo(id);
  const el = document.createElement("div");
  el.className = "avatar";
  el.style.background = hexToRgba(persona.color, 0.14);
  el.style.color = persona.color;
  el.title = `${persona.name} · ${persona.tagline}`;
  el.append(personaIcon(id, 16));
  return el;
}

function escapeHtml(text) {
  return String(text).replace(/[&<>"']/g, (c) =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
}

/* ================================================================== */
/* Markdown seguro                                                    */
/* ================================================================== */

function inlineMd(text) {
  return text
    .replace(/`([^`]+)`/g, "<code>$1</code>")
    .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\n]+)\*/g, "$1<em>$2</em>")
    .replace(
      /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>',
    );
}

function renderMarkdown(source) {
  const lines = escapeHtml(source).split(/\r?\n/);
  const out = [];
  let i = 0;
  let paragraph = [];
  let list = null;

  const flushParagraph = () => {
    if (paragraph.length) {
      out.push(`<p>${inlineMd(paragraph.join(" "))}</p>`);
      paragraph = [];
    }
  };
  const flushList = () => {
    if (list) {
      out.push(
        `<${list.type}>${list.items.map((x) => `<li>${inlineMd(x)}</li>`).join("")}</${list.type}>`,
      );
      list = null;
    }
  };

  while (i < lines.length) {
    const line = lines[i];
    if (line.startsWith("```")) {
      flushParagraph();
      flushList();
      const lang = line.slice(3).trim();
      const code = [];
      i++;
      while (i < lines.length && !lines[i].startsWith("```")) code.push(lines[i++]);
      i++;
      out.push(`<pre><code${lang ? ` data-lang="${lang}"` : ""}>${code.join("\n")}</code></pre>`);
      continue;
    }
    if (!line.trim()) {
      flushParagraph();
      flushList();
      i++;
      continue;
    }
    const heading = /^(#{1,3})\s+(.*)$/.exec(line);
    if (heading) {
      flushParagraph();
      flushList();
      const level = heading[1].length;
      out.push(`<h${level}>${inlineMd(heading[2])}</h${level}>`);
      i++;
      continue;
    }
    if (/^>\s?/.test(line)) {
      flushParagraph();
      flushList();
      const quote = [];
      while (i < lines.length && /^>\s?/.test(lines[i])) quote.push(lines[i++].replace(/^>\s?/, ""));
      out.push(`<blockquote>${inlineMd(quote.join(" "))}</blockquote>`);
      continue;
    }
    const ordered = /^\s*\d+\.\s+(.*)$/.exec(line);
    const bullet = /^\s*[-*]\s+(.*)$/.exec(line);
    if (ordered || bullet) {
      flushParagraph();
      const type = ordered ? "ol" : "ul";
      if (!list || list.type !== type) {
        flushList();
        list = { type, items: [] };
      }
      list.items.push((ordered || bullet)[1]);
      i++;
      continue;
    }
    if (/^\s*(---|\*\*\*)\s*$/.test(line)) {
      flushParagraph();
      flushList();
      out.push("<hr />");
      i++;
      continue;
    }
    paragraph.push(line.trim());
    i++;
  }
  flushParagraph();
  flushList();
  return out.join("");
}

/* ================================================================== */
/* Vistas por sesión (permite agentes en paralelo)                    */
/* ================================================================== */

function createView(id, persona = "adria") {
  const el = document.createElement("div");
  el.className = "session-view";
  el.dataset.id = id;

  const empty = document.createElement("div");
  empty.className = "empty";
  empty.innerHTML = `
    <img src="/avatar.png" class="empty-avatar" alt="Adria" />
    <h2>¿Qué hacemos hoy?</h2>
    <p>Adria puede leer y editar archivos, ejecutar comandos, buscar, recordar, gestionar tu agenda y tus redes.</p>
    <div class="suggestions">
      <button data-suggest="Revisa la estructura de este proyecto y hazme un resumen.">Resume el proyecto</button>
      <button data-suggest="Ejecuta las pruebas y explícame qué falla.">Correr pruebas</button>
      <button data-suggest="Busca TODOs y proponme un plan priorizado.">Buscar TODOs</button>
    </div>`;
  el.append(empty);

  $("#messages").append(el);
  const view = {
    id,
    persona,
    el,
    empty,
    loaded: false,
    messages: 0,
    turn: null,
    toolMap: new Map(),
    steps: 0,
  };
  bindSuggestions(view);
  state.views.set(id, view);
  return view;
}

function getView(id) {
  return state.views.get(id) ?? createView(id);
}

function activateView(id) {
  state.activeId = id;
  for (const view of state.views.values()) {
    view.el.classList.toggle("active", view.id === id);
  }
  const session = state.sessions.find((s) => s.id === id);
  $("#chatTitle").textContent = session?.title || "Nueva conversación";
  const view = state.views.get(id);
  $("#chatSub").textContent = view
    ? `${view.messages} mensajes${session ? ` · ${relTime(session.updated_at)}` : ""}`
    : "—";
  updateUsage(session);
  updateComposer();
  renderSessions();
  scrollBottom();
  $("#input").focus();
}

function scrollBottom() {
  const box = $("#messages");
  box.scrollTop = box.scrollHeight;
}

function dropEmpty(view) {
  if (view.empty) {
    view.empty.remove();
    view.empty = null;
  }
}

function appendMessage(view, role, content, attachments = null) {
  dropEmpty(view);
  const wrap = document.createElement("div");
  wrap.className = `msg ${role}`;
  const avatar = role === "user" ? buildAvatar("user") : buildAvatar(view.persona);
  if (role === "user") {
    avatar.className = "avatar";
    avatar.style.background = "#232b39";
    avatar.style.color = "var(--blue)";
    avatar.textContent = "TÚ";
    avatar.title = "Tú";
  }
  const body = document.createElement("div");
  body.className = "content";
  const bubble = document.createElement("div");
  bubble.className = "bubble";
  if (role === "user") {
    bubble.textContent = content;
  } else {
    bubble.innerHTML = renderMarkdown(content || "");
    addBubbleActions(bubble, content);
  }
  body.append(bubble);
  if (Array.isArray(attachments) && attachments.length) {
    const list = document.createElement("div");
    list.className = "att-list";
    for (const att of attachments) {
      const chip = document.createElement("span");
      chip.className = "att-chip";
      if (att.previewUrl) {
        const img = document.createElement("img");
        img.src = att.previewUrl;
        img.alt = att.name || "adjunto";
        chip.append(img);
      } else {
        const ic = document.createElement("span");
        ic.className = "att-icon";
        ic.textContent = att.kind === "image" ? "🖼" : att.kind === "pdf" ? "📕" : "📄";
        chip.append(ic);
      }
      const name = document.createElement("span");
      name.className = "att-name";
      name.textContent = att.name || "archivo";
      name.title = att.name || "";
      chip.append(name);
      list.append(chip);
    }
    body.append(list);
  }
  wrap.append(avatar, body);
  view.el.append(wrap);
  view.messages++;
  if (state.activeId === view.id) scrollBottom();
  return bubble;
}

function assistantTurn(view) {
  dropEmpty(view);
  const wrap = document.createElement("div");
  wrap.className = "msg assistant";
  const avatar = buildAvatar(view.persona);
  const body = document.createElement("div");
  body.className = "content";
  const tools = document.createElement("div");
  tools.className = "tools";
  const thinking = document.createElement("div");
  thinking.className = "thinking";
  thinking.hidden = true;
  thinking.innerHTML =
    '<span class="dots"><i></i><i></i><i></i></span><span class="t-label">pensando…</span>';
  body.append(tools, thinking);
  wrap.append(avatar, body);
  view.el.append(wrap);
  const turn = { wrap, body, tools, thinking, bubble: null };
  view.turn = turn;
  view.toolMap = new Map();
  view.messages++;
  if (state.activeId === view.id) scrollBottom();
  return turn;
}

function ensureTurn(view) {
  return view.turn ?? assistantTurn(view);
}

function argSummary(name, args) {
  if (!args || typeof args !== "object") return "";
  if (name === "run_shell") return args.command;
  if (args.path) return args.path;
  if (args.url) return args.url;
  if (args.query) return args.query;
  if (name === "todo_write") return `${args.items?.length ?? 0} tarea(s)`;
  if (name === "task") return args.description;
  const json = JSON.stringify(args);
  return json.length > 90 ? json.slice(0, 90) + "…" : json;
}

function toolCard(name, summary, output, status = "run") {
  const details = document.createElement("details");
  details.className = `tool ${status}`;
  const head = document.createElement("summary");
  const icon = document.createElement("span");
  icon.className = "t-icon";
  icon.textContent = "›";
  const nameEl = document.createElement("span");
  nameEl.className = "t-name";
  nameEl.textContent = name;
  const argEl = document.createElement("span");
  argEl.className = "t-arg";
  argEl.textContent = summary || "";
  const stateEl = document.createElement("span");
  stateEl.className = "t-state";
  stateEl.textContent = status === "ok" ? "ok" : status === "fail" ? "error" : "…";
  head.append(icon, nameEl, argEl, stateEl);
  const pre = document.createElement("pre");
  pre.className = "t-body";
  pre.textContent = output || "ejecutando…";
  details.append(head, pre);
  return details;
}

function renderDiff(diff) {
  const box = document.createElement("pre");
  box.className = "a-diff";
  for (const line of String(diff).split("\n")) {
    const row = document.createElement("div");
    row.textContent = line || " ";
    if (line.startsWith("+")) row.className = "d-add";
    else if (line.startsWith("-")) row.className = "d-del";
    else if (line.startsWith("@@")) row.className = "d-hunk";
    box.append(row);
  }
  return box;
}

function approvalCard(data, into) {
  const box = document.createElement("div");
  box.className = "approval";
  const head = document.createElement("div");
  head.className = "a-head";
  head.textContent = `⚠ Aprobación requerida · ${data.tool}`;
  const cmd = document.createElement("div");
  cmd.className = "a-cmd";
  cmd.textContent =
    data.tool === "run_shell"
      ? `$ ${data.args?.command ?? ""}`
      : JSON.stringify(data.args ?? {}, null, 2);
  box.append(head, cmd);
  if (data.diff) box.append(renderDiff(data.diff));

  const actions = document.createElement("div");
  actions.className = "a-actions";
  const allow = document.createElement("button");
  allow.className = "btn tiny primary";
  allow.textContent = "Permitir";
  const deny = document.createElement("button");
  deny.className = "btn tiny danger";
  deny.textContent = "Rechazar";
  actions.append(allow, deny);
  box.append(actions);
  into.append(box);
  if (state.activeId) scrollBottom();

  const decide = async (value) => {
    allow.disabled = deny.disabled = true;
    try {
      await api(`/v1/approvals/${encodeURIComponent(data.approvalId)}`, {
        method: "POST",
        body: { allow: value },
      });
      actions.remove();
      const done = document.createElement("div");
      done.className = "a-done";
      done.textContent = value ? "Permitido por el usuario." : "Rechazado por el usuario.";
      box.append(done);
    } catch (error) {
      toast(error.message, "error");
    }
  };
  allow.addEventListener("click", () => decide(true));
  deny.addEventListener("click", () => decide(false));
}

function addBubbleActions(bubble, text) {
  const wrap = document.createElement("div");
  wrap.className = "b-actions";
  const copy = document.createElement("button");
  copy.title = "Copiar";
  copy.textContent = "⧉";
  copy.addEventListener("click", async (event) => {
    event.stopPropagation();
    try {
      await navigator.clipboard.writeText(text);
      toast("Copiado.");
    } catch {
      toast("No se pudo copiar.", "error");
    }
  });
  wrap.append(copy);
  if ("speechSynthesis" in window && text) {
    const speak = document.createElement("button");
    speak.title = "Leer en voz alta";
    speak.textContent = "🔊";
    speak.addEventListener("click", (event) => {
      event.stopPropagation();
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.lang = "es-MX";
      window.speechSynthesis.speak(utterance);
    });
    wrap.append(speak);
  }
  bubble.append(wrap);
}

function bindSuggestions(view) {
  view.el.querySelectorAll("[data-suggest]").forEach((button) => {
    button.addEventListener("click", () => {
      $("#input").value = button.dataset.suggest;
      autoResize();
      $("#input").focus();
    });
  });
}

/* ================================================================== */
/* Sesiones                                                           */
/* ================================================================== */

async function loadSessions() {
  const { sessions } = await api("/v1/sessions");
  state.sessions = sessions;
  renderSessions();
}

function renderSessions() {
  const list = $("#sessionList");
  const filter = $("#sessionSearch").value.trim().toLowerCase();
  list.innerHTML = "";
  const rows = state.sessions.filter(
    (s) => !filter || (s.title ?? "").toLowerCase().includes(filter),
  );
  if (!rows.length) {
    const empty = document.createElement("div");
    empty.className = "session-item";
    empty.style.color = "var(--muted-2)";
    empty.style.cursor = "default";
    empty.textContent = "Sin sesiones todavía.";
    list.append(empty);
    return;
  }
  for (const session of rows) {
    const item = document.createElement("div");
    item.className = `session-item${session.id === state.activeId ? " active" : ""}`;
    item.dataset.id = session.id;

    const title = document.createElement("div");
    title.className = "s-title";
    const icon = document.createElement("span");
    icon.className = "s-persona";
    icon.style.color = personaInfo(session.persona ?? "adria").color;
    icon.append(personaIcon(session.persona ?? "adria", 13));
    const label = document.createElement("span");
    label.textContent = session.title || "Nueva conversación";
    title.append(icon, label);

    const meta = document.createElement("div");
    meta.className = "s-meta";
    const tokens = (session.prompt_tokens ?? 0) + (session.completion_tokens ?? 0);
    meta.textContent = `${session.message_count} msg · ${relTime(session.updated_at)}${
      tokens ? ` · ${tokens} tok` : ""
    }`;

    const del = document.createElement("button");
    del.className = "s-del";
    del.textContent = "✕";
    del.title = "Eliminar sesión";
    del.addEventListener("click", async (event) => {
      event.stopPropagation();
      if (!confirm("¿Eliminar esta sesión?")) return;
      await api(`/v1/sessions/${encodeURIComponent(session.id)}`, { method: "DELETE" });
      state.views.get(session.id)?.el.remove();
      state.views.delete(session.id);
      if (state.activeId === session.id) {
        state.activeId = null;
        const next = state.views.keys().next().value ?? null;
        if (next) activateView(next);
        else await newSession();
      }
      await loadSessions();
    });

    item.append(title, meta, del);
    if (state.running.has(session.id)) {
      const run = document.createElement("span");
      run.className = "s-run";
      run.title = "Ejecutando";
      item.append(run);
    }
    item.addEventListener("click", () => openSession(session.id));
    list.append(item);
  }
}

function resetEmpty() {
  $("#chatTitle").textContent = "Nueva conversación";
  $("#chatSub").textContent = "—";
  updateUsage(null);
  updateComposer();
}

async function newSession(persona) {
  if (!persona) {
    openPersonaPicker();
    return;
  }
  try {
    const { sessionId, persona: chosen } = await api("/v1/sessions", {
      method: "POST",
      body: { persona },
    });
    const view = getView(sessionId);
    view.persona = chosen ?? persona;
    activateView(sessionId);
    $("#sessionsPanel").classList.remove("open");
    await loadSessions();
    $("#input").focus();
  } catch (error) {
    toast(error.message, "error");
  }
}

function openPersonaPicker() {
  if (!state.personas.length) {
    api("/v1/personas")
      .then(({ personas }) => {
        state.personas = personas;
      })
      .catch(() => {});
  }
  const grid = $("#personaGrid");
  grid.innerHTML = "";
  for (const persona of state.personas) {
    const card = document.createElement("button");
    card.className = "persona-card";
    const icon = document.createElement("span");
    icon.className = "persona-icon";
    icon.style.background = hexToRgba(persona.color, 0.14);
    icon.style.color = persona.color;
    icon.append(personaIcon(persona.id, 19));
    const info = document.createElement("span");
    const name = document.createElement("div");
    name.className = "p-name";
    name.textContent = persona.name;
    const desc = document.createElement("div");
    desc.className = "p-desc";
    desc.textContent = persona.tagline;
    info.append(name, desc);
    card.append(icon, info);
    card.addEventListener("click", () => {
      $("#personaModal").hidden = true;
      newSession(persona.id);
    });
    grid.append(card);
  }
  $("#personaModal").hidden = false;
}

async function openSession(id) {
  let view = state.views.get(id);
  if (!view) {
    view = createView(id);
    try {
      const data = await api(`/v1/sessions/${encodeURIComponent(id)}`);
      view.loaded = true;
      view.persona = data.session.persona ?? "adria";
      let toolGroup = null;
      for (const row of data.messages) {
        if (row.role === "user") {
          toolGroup = null;
          let atts = [];
          if (row.attachments) {
            try {
              atts = JSON.parse(row.attachments);
            } catch {
              atts = [];
            }
          }
          appendMessage(view, "user", row.content ?? "", atts);
        } else if (row.role === "assistant") {
          toolGroup = null;
          if (row.content) appendMessage(view, "assistant", row.content);
        } else if (row.role === "tool") {
          if (!toolGroup) {
            const turn = assistantTurn(view);
            turn.thinking.remove();
            toolGroup = turn.tools;
            view.turn = null;
          }
          toolGroup.append(toolCard(row.name || "tool", "", row.content ?? "", "ok"));
        }
      }
      if (!data.messages.length) {
        view.empty?.remove();
        view.empty = null;
        view.el.insertAdjacentHTML(
          "afterbegin",
          `<div class="empty"><div class="empty-mark">A</div><h2>¿Qué hacemos hoy?</h2><p>Escribe abajo para empezar.</p></div>`,
        );
        view.empty = view.el.firstElementChild;
      }
    } catch (error) {
      toast(error.message, "error");
      return;
    }
  }
  activateView(id);
  $("#sessionsPanel").classList.remove("open");
  loadTodos();
}

/* ================================================================== */
/* Eventos globales (todos los agentes)                               */
/* ================================================================== */

async function connectEvents() {
  const controller = new AbortController();
  state.eventsAbort = controller;
  for (;;) {
    try {
      await streamGET("/v1/events", (event, data) => {
        if (event === "ping" || event === "ready") return;
        handleEvent(data);
      }, controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      if (/401/.test(error.message)) {
        toast("Token de la sesión cambiado. Recarga la página.", "error");
        return;
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}

function handleEvent(data) {
  if (data.type === "reminder") {
    notify(`Recordatorio: ${data.item.title}`, new Date(data.item.start_at).toLocaleString());
    loadAgenda();
    return;
  }
  if (data.type === "social_due") {
    notify(`Publicación programada · ${data.post.channel}`, data.post.content.slice(0, 120));
    loadSocial();
    return;
  }
  const id = data.sessionId;
  if (!id) return;
  const view = getView(id);
  const session = state.sessions.find((s) => s.id === id);
  if (session?.persona) view.persona = session.persona;

  switch (data.type) {
    case "thinking": {
      const turn = ensureTurn(view);
      turn.thinking.hidden = false;
      turn.thinking.querySelector(".t-label").textContent = `pensando · paso ${data.step}`;
      view.steps = data.step;
      break;
    }
    case "assistant_delta": {
      const turn = ensureTurn(view);
      turn.thinking.hidden = true;
      if (!turn.bubble || turn.bubble.dataset.streaming !== "1") {
        const bubble = document.createElement("div");
        bubble.className = "bubble";
        bubble.dataset.streaming = "1";
        turn.body.append(bubble);
        turn.bubble = bubble;
        turn.streamText = "";
      }
      turn.streamText = (turn.streamText ?? "") + data.text;
      turn.bubble.textContent = turn.streamText;
      if (state.activeId === id && !state.scrollPending) {
        state.scrollPending = true;
        requestAnimationFrame(() => {
          state.scrollPending = false;
          const box = $("#messages");
          box.scrollTop = box.scrollHeight;
        });
      }
      break;
    }
    case "tool_start": {
      const turn = ensureTurn(view);
      if (turn.bubble?.dataset.streaming === "1") {
        turn.bubble.remove();
        turn.bubble = null;
        turn.streamText = "";
      }
      turn.thinking.hidden = false;
      const card = toolCard(data.name, argSummary(data.name, data.args), "", "run");
      turn.tools.append(card);
      if (!view.toolMap.has(data.name)) view.toolMap.set(data.name, []);
      view.toolMap.get(data.name).push(card);
      if (state.activeId === id) scrollBottom();
      break;
    }
    case "tool_end": {
      const card = view.toolMap.get(data.name)?.shift();
      if (card) {
        card.className = `tool ${data.ok ? "ok" : "fail"}`;
        card.querySelector(".t-state").textContent = data.ok ? "ok" : "error";
        card.querySelector(".t-body").textContent = data.output || data.preview || "";
        if (data.diff) {
          const box = document.createElement("div");
          box.className = "t-diff";
          const head = document.createElement("div");
          head.className = "t-diff-head";
          head.textContent = "diff";
          box.append(head, renderDiff(data.diff));
          card.append(box);
        }
      }
      if (data.name === "write_file" || data.name === "edit_file") loadDir(state.fsPath);
      if (data.name === "todo_write" && state.activeId === id) loadTodos();
      break;
    }
    case "tool_denied": {
      const turn = ensureTurn(view);
      turn.tools.append(toolCard(data.name, argSummary(data.name, data.args), "Rechazado.", "fail"));
      break;
    }
    case "tool_approval": {
      break;
    }
    case "approval_request": {
      const turn = ensureTurn(view);
      turn.thinking.hidden = false;
      turn.thinking.querySelector(".t-label").textContent = "esperando aprobación…";
      approvalCard(data, turn.tools);
      state.running.add(id);
      renderSessions();
      break;
    }
    case "usage": {
      const session = state.sessions.find((s) => s.id === id);
      if (session) {
        session.prompt_tokens = data.totalPrompt;
        session.completion_tokens = data.totalCompletion;
      }
      if (state.activeId === id) updateUsage(session ?? { prompt_tokens: data.totalPrompt, completion_tokens: data.totalCompletion });
      break;
    }
    case "done": {
      const turn = ensureTurn(view);
      turn.thinking.hidden = true;
      const finalText = data.reply || turn.streamText || "";
      let bubble = turn.bubble;
      if (!bubble) {
        bubble = document.createElement("div");
        bubble.className = "bubble";
        turn.body.append(bubble);
        turn.bubble = bubble;
      }
      bubble.dataset.streaming = "0";
      bubble.innerHTML = renderMarkdown(finalText);
      addBubbleActions(bubble, finalText);
      turn.streamText = "";
      view.turn = null;
      state.running.delete(id);
      markDone(id);
      loadSessions().then(() => {
        const session = state.sessions.find((s) => s.id === id);
        if (state.activeId === id && session) {
          $("#chatTitle").textContent = session.title || "Conversación";
        }
      });
      if (state.activeId === id) {
        scrollBottom();
        updateComposer();
      }
      if (state.voiceMode) voiceOnReply(finalText);
      break;
    }
    case "error": {
      const turn = ensureTurn(view);
      turn.thinking.hidden = true;
      const row = document.createElement("div");
      row.className = "error-row";
      row.textContent = `Error: ${data.message}`;
      turn.body.append(row);
      view.turn = null;
      state.running.delete(id);
      markDone(id);
      if (state.activeId === id) updateComposer();
      if (state.voiceMode) {
        state.voiceBusy = false;
        voiceStartListening();
      }
      break;
    }
    default:
      break;
  }
}

function markDone(id) {
  const session = state.sessions.find((s) => s.id === id);
  if (session) session.updated_at = new Date().toISOString();
  renderSessions();
}

function updateUsage(session) {
  const chip = $("#usageChip");
  if (!session) {
    chip.textContent = "";
    return;
  }
  const tokens = (session.prompt_tokens ?? 0) + (session.completion_tokens ?? 0);
  chip.textContent = tokens ? `${tokens} tok` : "";
}

/* ================================================================== */
/* Enviar / detener                                                   */
/* ================================================================== */

function updateComposer() {
  const running = state.activeId && state.running.has(state.activeId);
  $("#sendBtn").disabled = Boolean(running);
  $("#stopBtn").hidden = !running;
  $("#statusDot").classList.toggle("busy", state.running.size > 0);
}

function fileKind(file) {
  const ext = String(file.name).split(".").pop().toLowerCase();
  if (String(file.type).startsWith("image/") || ["png", "jpg", "jpeg", "webp", "gif", "bmp", "svg", "avif"].includes(ext)) return "image";
  if (ext === "pdf") return "pdf";
  if (["docx", "pptx", "xlsx"].includes(ext)) return "office";
  return "text";
}

function currentProviderVision() {
  const name = state.info?.provider;
  return Boolean(state.info?.providers?.find((p) => p.name === name)?.vision);
}

function renderPendingFiles() {
  const box = $("#pendingFiles");
  box.innerHTML = "";
  box.hidden = !state.pendingFiles.length;
  state.pendingFiles.forEach((item, index) => {
    const chip = document.createElement("span");
    chip.className = "att-chip";
    if (item.previewUrl) {
      const img = document.createElement("img");
      img.src = item.previewUrl;
      img.alt = item.name;
      chip.append(img);
    } else {
      const ic = document.createElement("span");
      ic.className = "att-icon";
      ic.textContent = item.kind === "pdf" ? "📕" : "📄";
      chip.append(ic);
    }
    const name = document.createElement("span");
    name.className = "att-name";
    name.textContent = item.name;
    name.title = item.name;
    const del = document.createElement("button");
    del.className = "att-del";
    del.textContent = "✕";
    del.title = "Quitar";
    del.addEventListener("click", () => {
      if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      state.pendingFiles.splice(index, 1);
      renderPendingFiles();
    });
    chip.append(name, del);
    box.append(chip);
  });
}

function addPendingFiles(fileList) {
  const files = [...(fileList ?? [])];
  if (!files.length) return;
  for (const file of files) {
    if (file.size > 20 * 1024 * 1024) {
      toast(`${file.name} supera los 20 MB.`, "error");
      continue;
    }
    const kind = fileKind(file);
    state.pendingFiles.push({
      file,
      name: file.name,
      mime: file.type || "application/octet-stream",
      size: file.size,
      kind,
      previewUrl: kind === "image" ? URL.createObjectURL(file) : null,
      uploaded: null,
    });
  }
  renderPendingFiles();
  if (state.pendingFiles.some((f) => f.kind === "image") && !currentProviderVision()) {
    toast("El modelo actual no analiza imágenes. Cambia a openai/openrouter u Ollama con visión; los documentos sí se analizan.", "error");
  }
}

function readFileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]+,/, ""));
    reader.onerror = () => reject(new Error(`No se pudo leer ${file.name}`));
    reader.readAsDataURL(file);
  });
}

async function uploadPendingFiles() {
  for (const item of state.pendingFiles) {
    if (item.uploaded) continue;
    const data = await readFileBase64(item.file);
    const response = await api("/v1/uploads", {
      method: "POST",
      body: { name: item.name, mime: item.mime, data },
    });
    item.uploaded = response.attachment;
  }
}

async function sendMessage(text) {
  const message = text.trim();
  const hasFiles = state.pendingFiles.length > 0;
  if (!message && !hasFiles) return;
  if (!state.activeId) await newSession();
  const id = state.activeId;
  if (!id) return;
  if (state.running.has(id)) return toast("Este agente todavía está trabajando.", "error");

  const view = getView(id);
  let uploaded = [];
  if (hasFiles) {
    try {
      await uploadPendingFiles();
      uploaded = state.pendingFiles.map((item) => ({ ...item.uploaded, previewUrl: item.previewUrl }));
    } catch (error) {
      return toast(error.message, "error");
    }
  }
  const displayText = message || (hasFiles ? "Analiza los archivos adjuntos." : "");
  appendMessage(view, "user", displayText, uploaded);
  assistantTurn(view).thinking.hidden = false;
  if (hasFiles) {
    state.pendingFiles = [];
    renderPendingFiles();
  }
  $("#input").value = "";
  autoResize();

  state.running.add(id);
  updateComposer();
  renderSessions();

  try {
    const response = await api("/v1/chat/async", {
      method: "POST",
      body: {
        message: displayText,
        sessionId: id,
        attachments: uploaded.map((a) => ({
          name: a.name,
          path: a.path,
          mime: a.mime,
          size: a.size,
          kind: a.kind,
        })),
      },
    });
    if (response.sessionId && response.sessionId !== id) {
      // La sesión se creó en el servidor: adopta su id.
      state.running.delete(id);
      state.running.add(response.sessionId);
      state.activeId = response.sessionId;
      updateComposer();
    }
  } catch (error) {
    state.running.delete(id);
    toast(error.message, "error");
    updateComposer();
    const turn = view.turn;
    if (turn) {
      turn.thinking.hidden = true;
      const row = document.createElement("div");
      row.className = "error-row";
      row.textContent = `Error: ${error.message}`;
      turn.body.append(row);
    }
  }
}

async function stopTurn() {
  const id = state.activeId;
  if (!id) return;
  await api("/v1/cancel", { method: "POST", body: { sessionId: id } }).catch(() => {});
  state.running.delete(id);
  const view = state.views.get(id);
  if (view?.turn) view.turn.thinking.hidden = true;
  updateComposer();
  renderSessions();
}

/* ================================================================== */
/* Archivos                                                           */
/* ================================================================== */

function joinPath(base, name) {
  if (base === "." || base === "") return name;
  return `${base.replace(/[\\/]+$/, "")}/${name}`;
}

function parentPath(current) {
  if (!current || current === "." || current === "/") return ".";
  const parts = current.split(/[\\/]/).filter(Boolean);
  parts.pop();
  return parts.length ? parts.join("/") : ".";
}

async function loadDir(path) {
  try {
    const data = await api(`/v1/fs/list?path=${encodeURIComponent(path)}`);
    state.fsPath = data.path;
    $("#fsPath").textContent = data.path === "." ? "workspace" : data.path;
    const list = $("#fileList");
    list.innerHTML = "";
    for (const entry of data.entries) {
      const row = document.createElement("div");
      row.className = `file-row ${entry.type}`;
      const icon = document.createElement("span");
      icon.className = "f-icon";
      icon.textContent = entry.type === "dir" ? "▸" : "·";
      const name = document.createElement("span");
      name.textContent = entry.name;
      const size = document.createElement("span");
      size.className = "f-size";
      size.textContent = entry.type === "file" ? bytes(entry.size) : "";
      row.append(icon, name, size);
      row.addEventListener("click", () => {
        const next = joinPath(state.fsPath, entry.name);
        if (entry.type === "dir") loadDir(next);
        else openEditor(next);
      });
      list.append(row);
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

async function openEditor(path) {
  try {
    const data = await api(`/v1/fs/read?path=${encodeURIComponent(path)}`);
    state.editingPath = data.path;
    $("#editorPath").textContent = data.path;
    $("#editorText").value = data.content;
    $("#editor").hidden = false;
    $("#fileList").hidden = true;
  } catch (error) {
    toast(error.message, "error");
  }
}

function closeEditor() {
  $("#editor").hidden = true;
  $("#fileList").hidden = false;
  state.editingPath = null;
}

async function saveEditor() {
  if (!state.editingPath) return;
  try {
    await api("/v1/fs/write", {
      method: "POST",
      body: { path: state.editingPath, content: $("#editorText").value },
    });
    toast(`Guardado: ${state.editingPath}`);
    loadDir(state.fsPath);
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ================================================================== */
/* Tareas, memoria, skills, ajustes                                   */
/* ================================================================== */

function renderTodos(items) {
  const list = $("#todoList");
  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = '<div class="todo" style="color:var(--muted-2)">Sin tareas en esta sesión.</div>';
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = `todo ${item.status}`;
    const mark = document.createElement("span");
    mark.className = "mark";
    mark.textContent = item.status === "done" ? "✓" : item.status === "in_progress" ? "◐" : "○";
    const text = document.createElement("span");
    text.textContent = item.text;
    row.append(mark, text);
    list.append(row);
  }
}

async function loadTodos() {
  if (!state.activeId) return renderTodos([]);
  try {
    const data = await api(`/v1/sessions/${encodeURIComponent(state.activeId)}`);
    renderTodos(data.todos || []);
  } catch {
    renderTodos([]);
  }
}

async function loadMemory() {
  try {
    const { memory } = await api("/v1/memory");
    const list = $("#memoryList");
    list.innerHTML = "";
    if (!memory.length) {
      list.innerHTML = '<div class="memory-item" style="color:var(--muted-2)">Memoria vacía.</div>';
      return;
    }
    for (const item of memory) {
      const row = document.createElement("div");
      row.className = "memory-item";
      const text = document.createElement("div");
      text.textContent = item.text;
      row.append(text);
      if (item.tags) {
        const tags = document.createElement("div");
        tags.className = "m-tags";
        tags.textContent = item.tags;
        row.append(tags);
      }
      const del = document.createElement("button");
      del.className = "m-del";
      del.textContent = "✕";
      del.addEventListener("click", async () => {
        await api(`/v1/memory/${item.id}`, { method: "DELETE" });
        loadMemory();
      });
      row.append(del);
      list.append(row);
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

async function addMemory() {
  const input = $("#memoryInput");
  const text = input.value.trim();
  if (!text) return;
  try {
    await api("/v1/memory", { method: "POST", body: { text } });
    input.value = "";
    loadMemory();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function loadSkills() {
  try {
    const { skills } = await api("/v1/skills");
    state.skills = skills;
    const list = $("#skillList");
    list.innerHTML = "";
    if (!skills.length) {
      list.innerHTML = '<div class="skill-row" style="color:var(--muted-2)">No hay skills.</div>';
      return;
    }
    for (const skill of skills) {
      const row = document.createElement("div");
      row.className = "skill-row";
      const name = document.createElement("div");
      name.className = "k-name";
      name.textContent = skill.name;
      const desc = document.createElement("div");
      desc.className = "k-desc";
      desc.textContent = skill.description;
      row.append(name, desc);
      row.addEventListener("click", () => {
        const body = $("#skillBody");
        body.hidden = false;
        body.textContent = skill.body;
      });
      list.append(row);
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

async function loadPlugins() {
  try {
    const { plugins } = await api("/v1/plugins");
    const box = $("#pluginList");
    box.innerHTML = "";
    for (const p of plugins) {
      const card = document.createElement("div");
      card.className = "plugin-card";
      const top = document.createElement("div");
      top.className = "plugin-top";
      const icon = document.createElement("div");
      icon.className = "plugin-icon";
      icon.textContent = p.icon || "🧩";
      const meta = document.createElement("div");
      const name = document.createElement("div");
      name.className = "plugin-name";
      name.textContent = p.name;
      const tag = document.createElement("div");
      tag.className = "plugin-tag";
      tag.textContent = p.tagline;
      meta.append(name, tag);
      top.append(icon, meta);
      const desc = document.createElement("div");
      desc.className = "plugin-desc";
      desc.textContent = p.description;
      const foot = document.createElement("div");
      foot.className = "plugin-foot";
      const cat = document.createElement("span");
      cat.className = "plugin-cat";
      cat.textContent = `${p.type === "mcp" ? "MCP" : "Skill"} · ${p.category}`;
      const spacer = document.createElement("span");
      spacer.className = "spacer";
      const btn = document.createElement("button");
      btn.className = `btn tiny ${p.installed ? "" : "primary"}`;
      btn.textContent = p.installed ? "Desinstalar" : "Instalar";
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          if (p.installed) {
            if (!confirm(`¿Desinstalar ${p.name}?`)) {
              btn.disabled = false;
              return;
            }
            await api(`/v1/plugins/${p.id}/uninstall`, { method: "POST", body: {} });
            toast(`${p.name} desinstalado.`);
          } else {
            const env = {};
            for (const [key, label] of Object.entries(p.env || {})) {
              const value = prompt(`${label} (${key})`);
              if (value === null) {
                btn.disabled = false;
                return;
              }
              env[key] = value.trim();
            }
            const res = await api(`/v1/plugins/${p.id}/install`, { method: "POST", body: { env } });
            toast(res.message || `${p.name} instalado.`);
            if (res.type === "mcp" && res.connected === false) {
              toast("MCP guardado, pero no conectó todavía; revisa credenciales o reinicia.", "error");
            }
            refreshInfo().catch(() => {});
          }
        } catch (error) {
          toast(error.message, "error");
        }
        loadPlugins();
      });
      foot.append(cat, spacer, btn);
      card.append(top, desc, foot);
      card.dataset.search = `${p.name} ${p.tagline} ${p.description} ${p.category} ${p.type === "mcp" ? "mcp conector" : "skill"}`.toLowerCase();
      box.append(card);
    }
    applyPluginFilter();
  } catch (error) {
    toast(error.message, "error");
  }
}

function applyPluginFilter() {
  const q = ($("#pluginFilter")?.value || "").trim().toLowerCase();
  const cards = $$("#pluginList .plugin-card");
  let visible = 0;
  for (const card of cards) {
    const match = !q || card.dataset.search.includes(q);
    card.hidden = !match;
    if (match) visible += 1;
  }
  const empty = $("#pluginEmpty");
  if (empty) empty.hidden = visible > 0 || cards.length === 0;
}

async function loadMembers() {
  const list = document.getElementById("memberList");
  if (!list) return;
  try {
    const { members } = await api("/v1/members");
    list.innerHTML = "";
    if (!members.length) {
      list.innerHTML = '<div style="color:var(--faint);font-size:12px">Sin invitados todavía.</div>';
      return;
    }
    for (const m of members) {
      const row = document.createElement("div");
      row.style.cssText = "display:flex;align-items:center;gap:6px;padding:6px 0;border-bottom:1px solid var(--border);font-size:12px";
      const name = document.createElement("span");
      name.textContent = m.name;
      name.style.fontWeight = "600";
      const link = document.createElement("input");
      link.readOnly = true;
      link.value = `${location.origin}/?t=${m.token}`;
      link.style.cssText = "flex:1;min-width:0;font-size:10px;background:var(--surface);border:1px solid var(--border);border-radius:6px;padding:3px 5px;color:var(--muted)";
      link.addEventListener("focus", () => link.select());
      const copy = document.createElement("button");
      copy.className = "btn tiny";
      copy.textContent = "Copiar";
      copy.addEventListener("click", async () => {
        try {
          await navigator.clipboard.writeText(link.value);
          toast("Enlace copiado.");
        } catch {
          toast("No se pudo copiar.", "error");
        }
      });
      const del = document.createElement("button");
      del.className = "btn tiny danger";
      del.textContent = "✕";
      del.addEventListener("click", async () => {
        await api(`/v1/members/${m.id}`, { method: "DELETE" });
        loadMembers();
      });
      row.append(name, link, copy, del);
      list.append(row);
    }
  } catch {
    /* ignore */
  }
}

async function loadAuditPanel() {
  const box = document.getElementById("auditBox");
  const cp = document.getElementById("cpBox");
  if (!box || !cp) return;
  try {
    const audit = await api("/v1/audit?limit=8");
    box.innerHTML = audit.entries.length
      ? audit.entries
          .map(
            (e) =>
              `<div style="padding:3px 0;border-bottom:1px solid var(--border)">${e.ok ? "✅" : "❌"} <b>${escapeHtml(e.tool)}</b> · ${escapeHtml(String(e.summary || "").slice(0, 70))}</div>`,
          )
          .join("")
      : '<div style="color:var(--faint)">Sin acciones registradas.</div>';
    const cps = await api("/v1/checkpoints");
    cp.innerHTML = cps.checkpoints.length
      ? '<div style="color:var(--faint);margin-bottom:4px">Checkpoints (restaurar):</div>' +
        cps.checkpoints
          .slice(0, 8)
          .map(
            (k) =>
              `<div style="display:flex;gap:6px;align-items:center;padding:3px 0"><span style="flex:1;overflow:hidden;text-overflow:ellipsis">${escapeHtml(k.path)}</span><button class="btn tiny" data-cp="${k.id}">Restaurar</button></div>`,
          )
          .join("")
      : "";
    cp.querySelectorAll("[data-cp]").forEach((button) =>
      button.addEventListener("click", async () => {
        try {
          const result = await api(`/v1/checkpoints/${button.dataset.cp}/restore`, { method: "POST", body: {} });
          toast(`Restaurado: ${result.restored}`);
        } catch (error) {
          toast(error.message, "error");
        }
      }),
    );
  } catch {
    /* ignore */
  }
}

function renderSettings() {
  if (!state.info) return;
  const body = $("#settingsBody");
  body.innerHTML = "";
  const info = state.info;
  const kv = (key, value) => {
    const row = document.createElement("div");
    row.className = "kv";
    const k = document.createElement("span");
    k.textContent = key;
    const v = document.createElement("span");
    v.textContent = value;
    row.append(k, v);
    return row;
  };
  const hasKey = info.providers.some((p) => p.auth);
  const steps = [
    { done: hasKey, text: hasKey ? "Proveedor de IA configurado" : "Configura una clave de proveedor (OpenAI, DeepSeek, OpenRouter…) u Ollama local" },
    { done: state.sessions.length > 0, text: state.sessions.length ? "Conversación iniciada" : "Escribe tu primer mensaje a un agente" },
    { done: info.skills.length > 0, text: info.skills.length ? `${info.skills.length} skills disponibles` : "Instala una skill o plugin desde el Marketplace" },
    { done: info.mcpTools.length > 0, text: info.mcpTools.length ? `${info.mcpTools.length} herramientas MCP conectadas` : "Conecta un MCP (GitHub, Slack, Playwright…)" },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  const onboarding = document.createElement("div");
  onboarding.className = "onboarding";
  const obTitle = document.createElement("h4");
  obTitle.textContent = `Primeros pasos · ${doneCount}/${steps.length}`;
  onboarding.append(obTitle);
  for (const step of steps) {
    const row = document.createElement("div");
    row.className = `ob-item${step.done ? " done" : ""}`;
    const mark = document.createElement("span");
    mark.className = "ob-mark";
    mark.textContent = step.done ? "✓" : "○";
    const text = document.createElement("span");
    text.textContent = step.text;
    row.append(mark, text);
    onboarding.append(row);
  }
  const bar = document.createElement("div");
  bar.className = "ob-bar";
  const fill = document.createElement("i");
  fill.style.width = `${Math.round((doneCount / steps.length) * 100)}%`;
  bar.append(fill);
  onboarding.append(bar);
  body.append(onboarding);

  body.append(kv("Workspace", info.workspace));
  body.append(kv("Modelo", `${info.provider}:${info.model}`));
  body.append(kv("Modo", info.mode));
  body.append(kv("Skills", String(info.skills.length)));
  body.append(kv("Tools MCP", String(info.mcpTools.length)));
  const providers = document.createElement("div");
  providers.className = "field";
  providers.innerHTML = "<label>Proveedores</label>";
  for (const p of info.providers) {
    providers.append(kv(`${p.name}${p.auth ? "" : " · falta clave"}`, p.baseUrl.replace(/^https?:\/\//, "")));
  }
  body.append(providers);

  const pair = document.createElement("div");
  pair.className = "field";
  const label = document.createElement("label");
  label.textContent = "Desde el celular (Android)";
  const url = document.createElement("div");
  url.className = "pair-url";
  url.textContent = location.origin;
  const copy = document.createElement("button");
  copy.className = "btn tiny";
  copy.style.marginTop = "6px";
  copy.textContent = "Copiar enlace";
  copy.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(location.origin);
      toast("Enlace copiado.");
    } catch {
      toast("No se pudo copiar.", "error");
    }
  });
  const note = document.createElement("p");
  note.style.color = "var(--muted-2)";
  note.style.fontSize = "11.5px";
  note.style.marginTop = "8px";
  note.textContent =
    "En la PC: tailscale serve --bg --https=8443 http://127.0.0.1:4141. " +
    "En Android abre esa URL y elige «Añadir a pantalla de inicio».";
  pair.append(label, url, copy, note);
  body.append(pair);

  const voiceField = document.createElement("div");
  voiceField.className = "field";
  const vLabel = document.createElement("label");
  vLabel.textContent = "Voz (lectura y modo llamada)";
  const vSelect = document.createElement("select");
  const voices = window.speechSynthesis?.getVoices?.() ?? [];
  if (!voices.length) {
    const option = document.createElement("option");
    option.textContent = "Sin voces disponibles";
    vSelect.append(option);
  }
  for (const voice of voices) {
    const option = document.createElement("option");
    option.value = voice.name;
    option.textContent = `${voice.name} (${voice.lang})`;
    option.selected = state.voiceName ? voice.name === state.voiceName : /^es/i.test(voice.lang);
    vSelect.append(option);
  }
  vSelect.addEventListener("change", () => {
    state.voiceName = vSelect.value;
    localStorage.setItem("adria_voice", state.voiceName);
  });
  const rate = document.createElement("input");
  rate.type = "range";
  rate.min = "0.6";
  rate.max = "1.6";
  rate.step = "0.1";
  rate.value = String(state.voiceRate);
  rate.addEventListener("input", () => {
    state.voiceRate = Number(rate.value);
    localStorage.setItem("adria_voice_rate", String(state.voiceRate));
  });
  const testVoice = document.createElement("button");
  testVoice.className = "btn tiny";
  testVoice.style.marginTop = "6px";
  testVoice.textContent = "Probar voz";
  testVoice.addEventListener("click", () => speakText("Hola, soy Adria. Así sueno cuando te respondo."));
  voiceField.append(vLabel, vSelect, rate, testVoice);
  body.append(voiceField);

  if (state.info?.actor?.role === "owner") {
    const teamField = document.createElement("div");
    teamField.className = "field";
    const tLabel = document.createElement("label");
    tLabel.textContent = "Multijugador · invitar personas";
    const list = document.createElement("div");
    list.id = "memberList";
    list.style.marginBottom = "8px";
    const row = document.createElement("div");
    row.style.cssText = "display:flex;gap:6px";
    const nameInput = document.createElement("input");
    nameInput.id = "memberName";
    nameInput.placeholder = "Nombre del invitado";
    nameInput.style.flex = "1";
    const addBtn = document.createElement("button");
    addBtn.className = "btn tiny primary";
    addBtn.textContent = "Crear invitado";
    addBtn.addEventListener("click", async () => {
      const name = nameInput.value.trim();
      if (!name) return toast("Escribe un nombre.", "error");
      try {
        await api("/v1/members", { method: "POST", body: { name } });
        nameInput.value = "";
        loadMembers();
        toast("Invitado creado. Copia su enlace.");
      } catch (error) {
        toast(error.message, "error");
      }
    });
    row.append(nameInput, addBtn);
    teamField.append(tLabel, list, row);
    const note = document.createElement("p");
    note.style.cssText = "color:var(--faint);font-size:11px;margin-top:6px";
    note.textContent =
      "El invitado entra con su enlace (?t=…) y puede chatear, usar canales y ver sesiones; las acciones de dueño (ajustes, plugins, terminal, equipo, aprobaciones) quedan restringidas.";
    teamField.append(note);
    body.append(teamField);
    loadMembers();
  }

  const auditField = document.createElement("div");
  auditField.className = "field";
  const auditLabel = document.createElement("label");
  auditLabel.textContent = "Auditoría y checkpoints";
  const auditBox = document.createElement("div");
  auditBox.id = "auditBox";
  auditBox.style.cssText = "font-size:11.5px;color:var(--muted)";
  auditBox.textContent = "Cargando…";
  const cpBox = document.createElement("div");
  cpBox.id = "cpBox";
  cpBox.style.cssText = "font-size:11.5px;margin-top:6px";
  auditField.append(auditLabel, auditBox, cpBox);
  body.append(auditField);
  loadAuditPanel();

  const ioField = document.createElement("div");
  ioField.className = "field";
  const ioLabel = document.createElement("label");
  ioLabel.textContent = "Importar / exportar agentes, skills y workflows";
  const ioRow = document.createElement("div");
  ioRow.style.cssText = "display:flex;gap:6px;flex-wrap:wrap";
  const expBtn = document.createElement("button");
  expBtn.className = "btn tiny";
  expBtn.textContent = "Exportar bundle";
  expBtn.addEventListener("click", async () => {
    try {
      const data = await api("/v1/export");
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = `adria-bundle-${Date.now()}.json`;
      link.click();
      URL.revokeObjectURL(link.href);
      toast("Bundle exportado.");
    } catch (error) {
      toast(error.message, "error");
    }
  });
  const impBtn = document.createElement("button");
  impBtn.className = "btn tiny primary";
  impBtn.textContent = "Importar bundle";
  const impInput = document.createElement("input");
  impInput.type = "file";
  impInput.accept = ".json,application/json";
  impInput.hidden = true;
  impInput.addEventListener("change", async () => {
    const file = impInput.files?.[0];
    if (!file) return;
    try {
      const bundle = JSON.parse(await file.text());
      const res = await api("/v1/import", { method: "POST", body: { bundle } });
      toast(`Importado: ${res.skills} skills, ${res.agents} agentes, ${res.workflows} workflows`);
      refreshInfo().catch(() => {});
      loadSkills();
    } catch (error) {
      toast(error.message, "error");
    }
    impInput.value = "";
  });
  impBtn.addEventListener("click", () => impInput.click());
  ioRow.append(expBtn, impBtn, impInput);
  ioField.append(ioLabel, ioRow);
  body.append(ioField);

  const hint = document.createElement("p");
  hint.style.color = "var(--muted-2)";
  hint.style.fontSize = "11.5px";
  hint.textContent =
    "Cambia proveedor o modelo desde la barra superior. Aplican a la siguiente conversación.";
  body.append(hint);
}

/* ================================================================== */
/* Agenda y redes                                                     */
/* ================================================================== */

async function loadAgenda() {
  try {
    const { agenda } = await api("/v1/agenda");
    renderAgenda(agenda);
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderAgenda(items) {
  const list = $("#agendaList");
  list.innerHTML = "";
  if (!items.length) {
    list.innerHTML = '<div class="agenda-item" style="color:var(--muted-2)">Sin eventos.</div>';
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = `agenda-item${item.status === "hecho" ? " done" : ""}`;
    const when = document.createElement("div");
    when.className = "a-when";
    when.textContent = new Date(item.start_at).toLocaleString("es-MX", {
      weekday: "short",
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    });
    const title = document.createElement("div");
    title.className = "a-title";
    title.textContent = item.title;
    row.append(when, title);
    if (item.notes) {
      const notes = document.createElement("div");
      notes.className = "s-meta";
      notes.textContent = item.notes;
      row.append(notes);
    }
    const actions = document.createElement("div");
    actions.className = "a-actions";
    if (item.status !== "hecho") {
      const done = document.createElement("button");
      done.className = "btn tiny";
      done.textContent = "Hecho";
      done.addEventListener("click", async () => {
        await api(`/v1/agenda/${item.id}`, { method: "PATCH", body: { status: "hecho" } });
        loadAgenda();
      });
      actions.append(done);
    }
    const del = document.createElement("button");
    del.className = "btn tiny danger";
    del.textContent = "Borrar";
    del.addEventListener("click", async () => {
      await api(`/v1/agenda/${item.id}`, { method: "DELETE" });
      loadAgenda();
    });
    actions.append(del);
    row.append(actions);
    list.append(row);
  }
}

async function addAgenda() {
  const title = $("#agendaTitle").value.trim();
  const start = $("#agendaStart").value;
  if (!title || !start) return toast("Título y fecha son obligatorios.", "error");
  try {
    await api("/v1/agenda", {
      method: "POST",
      body: { title, start_at: new Date(start).toISOString(), notes: $("#agendaNotes").value.trim() || null },
    });
    $("#agendaTitle").value = "";
    $("#agendaNotes").value = "";
    loadAgenda();
    toast("Evento agendado.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function askNotifications() {
  if (!("Notification" in window)) return toast("Este navegador no soporta notificaciones.", "error");
  const permission = await Notification.requestPermission();
  toast(
    permission === "granted" ? "Notificaciones activadas." : "Notificaciones no autorizadas.",
    permission === "granted" ? "ok" : "error",
  );
}

async function loadSocial() {
  try {
    const { posts } = await api("/v1/social");
    renderSocial(posts);
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderSocial(posts) {
  const list = $("#socialList");
  list.innerHTML = "";
  if (!posts.length) {
    list.innerHTML = '<div class="social-item" style="color:var(--muted-2)">Sin publicaciones.</div>';
    return;
  }
  for (const post of posts) {
    const row = document.createElement("div");
    row.className = "social-item";
    const head = document.createElement("div");
    const channel = document.createElement("span");
    channel.className = "s-channel";
    channel.textContent = post.channel;
    const badge = document.createElement("span");
    badge.className = `badge ${post.status}`;
    badge.textContent = post.status;
    head.append(channel, badge);
    const content = document.createElement("div");
    content.className = "s-content";
    content.textContent = post.content;
    row.append(head, content);
    if (post.scheduled_at) {
      const meta = document.createElement("div");
      meta.className = "s-meta";
      meta.textContent = `Programado: ${new Date(post.scheduled_at).toLocaleString("es-MX")}`;
      row.append(meta);
    }
    const actions = document.createElement("div");
    actions.className = "s-actions";
    const copy = document.createElement("button");
    copy.className = "btn tiny";
    copy.textContent = "Copiar";
    copy.addEventListener("click", async () => {
      try {
        await navigator.clipboard.writeText(post.content);
        toast("Texto copiado.");
      } catch {
        toast("No se pudo copiar.", "error");
      }
    });
    actions.append(copy);
    if (post.status !== "publicado") {
      const publish = document.createElement("button");
      publish.className = "btn tiny primary";
      publish.textContent = "Publicar";
      publish.title = "Publicar ahora con las credenciales configuradas";
      publish.addEventListener("click", async () => {
        publish.disabled = true;
        try {
          await api(`/v1/social/${post.id}/publish`, { method: "POST" });
          toast(`Publicado en ${post.channel}.`);
          loadSocial();
        } catch (error) {
          toast(error.message, "error");
          publish.disabled = false;
        }
      });
      actions.append(publish);
      const done = document.createElement("button");
      done.className = "btn tiny";
      done.textContent = "Ya publicado";
      done.addEventListener("click", async () => {
        await api(`/v1/social/${post.id}`, {
          method: "PATCH",
          body: { status: "publicado", published_at: new Date().toISOString() },
        });
        loadSocial();
      });
      actions.append(done);
    }
    const del = document.createElement("button");
    del.className = "btn tiny danger";
    del.textContent = "Borrar";
    del.addEventListener("click", async () => {
      await api(`/v1/social/${post.id}`, { method: "DELETE" });
      loadSocial();
    });
    actions.append(del);
    row.append(actions);
    list.append(row);
  }
}

async function addSocial() {
  const channel = $("#socialChannel").value;
  const content = $("#socialContent").value.trim();
  if (!content) return toast("Escribe el contenido.", "error");
  const when = $("#socialWhen").value;
  try {
    await api("/v1/social", {
      method: "POST",
      body: {
        channel,
        content,
        scheduled_at: when ? new Date(when).toISOString() : null,
      },
    });
    $("#socialContent").value = "";
    $("#socialWhen").value = "";
    loadSocial();
    toast(when ? "Publicación programada." : "Borrador guardado.");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ================================================================== */
/* Equipo, canales, workflows y automejora                            */
/* ================================================================== */

const team = { channels: [], agents: [], workflows: [], activeChannel: null, messages: [] };

async function loadTeam() {
  try {
    const data = await api("/v1/team");
    team.channels = data.channels;
    team.agents = data.agents;
    team.workflows = data.workflows;
    if (!team.activeChannel || !team.channels.some((c) => c.id === team.activeChannel)) {
      team.activeChannel = team.channels[0]?.id ?? null;
    }
    renderChannels();
    renderTeamAgents();
    if (team.activeChannel) await loadChannelMessages();
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderChannels() {
  const box = $("#chanTabs");
  box.innerHTML = "";
  for (const channel of team.channels) {
    const button = document.createElement("button");
    button.className = `chan-tab${channel.id === team.activeChannel ? " active" : ""}`;
    button.textContent = `#${channel.name}`;
    button.addEventListener("click", () => {
      team.activeChannel = channel.id;
      renderChannels();
      loadChannelMessages();
    });
    box.append(button);
  }
}

async function loadChannelMessages() {
  if (!team.activeChannel) return;
  try {
    const data = await api(`/v1/channels/${team.activeChannel}/messages`);
    team.messages = data.messages;
    renderChannelMessages();
  } catch {
    /* ignore */
  }
}

function renderChannelMessages() {
  const box = $("#chanMessages");
  box.innerHTML = "";
  if (!team.messages.length) {
    box.innerHTML =
      '<div class="chan-msg" style="color:var(--faint)">Sin mensajes. Escribe o pide a un agente que use channel_send.</div>';
    return;
  }
  for (const message of team.messages) {
    const row = document.createElement("div");
    row.className = "chan-msg";
    const who = document.createElement("b");
    who.textContent = message.sender;
    const text = document.createElement("span");
    text.textContent = message.content;
    const time = document.createElement("span");
    time.className = "t";
    time.textContent = relTime(message.created_at);
    row.append(who, text, time);
    box.append(row);
  }
  box.scrollTop = box.scrollHeight;
}

async function sendChannel() {
  const input = $("#chanInput");
  const content = input.value.trim();
  if (!content || !team.activeChannel) return;
  input.value = "";
  try {
    await api(`/v1/channels/${team.activeChannel}/messages`, {
      method: "POST",
      body: { sender: "Tú", content },
    });
    loadChannelMessages();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function newChannel() {
  const name = prompt("Nombre del canal (sin #):");
  if (!name) return;
  try {
    const { channel } = await api("/v1/channels", { method: "POST", body: { name } });
    team.activeChannel = channel.id;
    await loadTeam();
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderTeamAgents() {
  const box = $("#teamAgents");
  box.innerHTML = "";
  if (!team.agents.length) {
    box.innerHTML =
      '<div class="team-agent" style="color:var(--faint)">Sin agentes personalizados. Los 4 robots base siguen disponibles.</div>';
    return;
  }
  for (const agent of team.agents) {
    const row = document.createElement("div");
    row.className = "team-agent";
    const icon = document.createElement("span");
    icon.className = "s-persona";
    icon.style.color = personaInfo(agent.persona).color;
    icon.append(personaIcon(agent.persona, 13));
    const name = document.createElement("span");
    name.textContent = agent.name;
    const role = document.createElement("span");
    role.className = "ta-role";
    role.textContent = agent.role ? `· ${agent.role}` : "";
    const del = document.createElement("button");
    del.className = "ta-del";
    del.textContent = "✕";
    del.addEventListener("click", async () => {
      await api(`/v1/team/agents/${agent.id}`, { method: "DELETE" });
      loadTeam();
    });
    row.append(icon, name, role, del);
    box.append(row);
  }
}

async function addTeamAgent() {
  const name = $("#teamName").value.trim();
  if (!name) return toast("Ponle nombre al agente.", "error");
  try {
    await api("/v1/team/agents", {
      method: "POST",
      body: {
        name,
        role: $("#teamRole").value.trim() || null,
        instructions: $("#teamInstructions").value.trim() || null,
        persona: "adria",
      },
    });
    $("#teamName").value = "";
    $("#teamRole").value = "";
    $("#teamInstructions").value = "";
    loadTeam();
    toast("Agente creado. Adria puede delegarle tareas con delegate.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function loadWorkflows() {
  try {
    const data = await api("/v1/workflows");
    team.workflows = data.workflows;
    renderWorkflows();
  } catch (error) {
    toast(error.message, "error");
  }
}

function renderWorkflows() {
  const box = $("#workflowList");
  box.innerHTML = "";
  if (!team.workflows.length) {
    box.innerHTML =
      '<div class="wf-item" style="color:var(--faint)">Sin workflows. Crea uno con un paso por línea.</div>';
    return;
  }
  for (const workflow of team.workflows) {
    const item = document.createElement("div");
    item.className = "wf-item";
    const name = document.createElement("div");
    name.className = "wf-name";
    name.textContent = workflow.name;
    const meta = document.createElement("div");
    meta.className = "wf-meta";
    meta.textContent =
      `${workflow.steps.length} paso(s) · ` +
      workflow.steps.map((s) => s.name || String(s.prompt).slice(0, 28)).join(" → ");
    const actions = document.createElement("div");
    actions.className = "wf-actions";
    const run = document.createElement("button");
    run.className = "btn tiny primary";
    run.textContent = "Ejecutar";
    run.addEventListener("click", async () => {
      run.disabled = true;
      run.textContent = "Ejecutando…";
      const out = $("#wfResult");
      out.hidden = false;
      out.textContent = "Ejecutando workflow…";
      try {
        const data = await api(`/v1/workflows/${workflow.id}/run`, { method: "POST", body: {} });
        out.textContent = (data.outputs || [])
          .map((o) => `## ${o.step}\n${o.output}`)
          .join("\n\n");
      } catch (error) {
        out.textContent = `Error: ${error.message}`;
        toast(error.message, "error");
      }
      run.disabled = false;
      run.textContent = "Ejecutar";
    });
    const del = document.createElement("button");
    del.className = "btn tiny danger";
    del.textContent = "Borrar";
    del.addEventListener("click", async () => {
      await api(`/v1/workflows/${workflow.id}`, { method: "DELETE" });
      loadWorkflows();
    });
    actions.append(run, del);
    item.append(name, meta, actions);
    box.append(item);
  }
}

async function saveWorkflow() {
  const name = $("#wfName").value.trim();
  const lines = $("#wfSteps")
    .value.split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!name || !lines.length) return toast("Nombre y al menos un paso.", "error");
  const steps = lines.map((prompt, index) => ({ name: `Paso ${index + 1}`, prompt }));
  try {
    await api("/v1/workflows", { method: "POST", body: { name, steps } });
    $("#wfName").value = "";
    $("#wfSteps").value = "";
    loadWorkflows();
    toast("Workflow guardado.");
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ------------------------ workflows visuales ----------------------- */

let wfEdit = { id: null, name: "", steps: [], trigger: { type: "manual" }, token: null };

function wfToken() {
  try {
    return [...crypto.getRandomValues(new Uint8Array(12))].map((b) => b.toString(16).padStart(2, "0")).join("");
  } catch {
    return "tok" + Date.now();
  }
}

async function wfLoadList() {
  try {
    const data = await api("/v1/workflows");
    team.workflows = data.workflows.map((w) => ({ ...w, trigger: w.trigger ?? null }));
    wfRenderList();
  } catch (error) {
    toast(error.message, "error");
  }
}

function wfRenderList() {
  const box = $("#workflowList");
  box.innerHTML = "";
  if (!team.workflows.length) {
    box.innerHTML = '<div class="wf-item" style="color:var(--faint)">Sin workflows. Crea uno con ＋.</div>';
    return;
  }
  for (const w of team.workflows) {
    const item = document.createElement("div");
    item.className = "wf-item";
    item.style.cursor = "pointer";
    const name = document.createElement("div");
    name.className = "wf-name";
    name.textContent = w.name;
    const meta = document.createElement("div");
    meta.className = "wf-meta";
    const t = w.trigger;
    meta.textContent = `${w.steps.length} paso(s) · ${
      !t ? "manual" : t.type === "webhook" ? "webhook" : t.type === "schedule" ? (t.everyMinutes ? `cada ${t.everyMinutes} min` : `diario ${t.dailyAt}`) : "manual"
    }`;
    item.append(name, meta);
    item.addEventListener("click", () => wfOpen(w));
    box.append(item);
  }
}

function wfOpen(w) {
  const steps = (w.steps || []).map((s, i) => ({
    name: s.name || `Paso ${i + 1}`,
    prompt: s.prompt || "",
    persona: s.persona || "adria",
    x: Number.isFinite(s.x) ? s.x : 24 + (i % 3) * 232,
    y: Number.isFinite(s.y) ? s.y : 24 + Math.floor(i / 3) * 168,
  }));
  wfEdit = { id: w.id, name: w.name, steps, trigger: w.trigger || { type: "manual" }, token: w.trigger?.token ?? null };
  $("#wfName").value = w.name;
  wfSyncTriggerInputs();
  wfRenderCanvas();
  $("#wfResult").hidden = true;
  $("#wfHint").textContent = `Editando #${w.id}`;
}

function wfNew() {
  wfEdit = {
    id: null,
    name: "",
    steps: [{ name: "Paso 1", prompt: "", persona: "adria", x: 24, y: 24 }],
    trigger: { type: "manual" },
    token: null,
  };
  $("#wfName").value = "";
  wfSyncTriggerInputs();
  wfRenderCanvas();
  $("#wfHint").textContent = "Nuevo workflow";
}

function wfSyncTriggerInputs() {
  const t = wfEdit.trigger || { type: "manual" };
  const sel = $("#wfTriggerType");
  if (t.type === "webhook") {
    sel.value = "webhook";
    $("#wfTriggerValue").value = "";
    $("#wfTriggerValue").placeholder = "(se genera al guardar)";
    $("#wfHookInfo").textContent = `POST ${location.origin}/v1/hooks/${t.token || "…"}`;
  } else if (t.type === "schedule" && t.dailyAt) {
    sel.value = "schedule-daily";
    $("#wfTriggerValue").value = t.dailyAt;
    $("#wfHookInfo").textContent = "";
  } else if (t.type === "schedule") {
    sel.value = "schedule-every";
    $("#wfTriggerValue").value = String(t.everyMinutes || 60);
    $("#wfHookInfo").textContent = "";
  } else {
    sel.value = "manual";
    $("#wfTriggerValue").value = "";
    $("#wfHookInfo").textContent = "";
  }
}

function wfReadTrigger() {
  const type = $("#wfTriggerType").value;
  const value = $("#wfTriggerValue").value.trim();
  if (type === "webhook") {
    const token = wfEdit.token || wfEdit.trigger?.token || wfToken();
    wfEdit.token = token;
    return { type: "webhook", token };
  }
  if (type === "schedule-every") return { type: "schedule", everyMinutes: Math.max(1, Number(value) || 60) };
  if (type === "schedule-daily") return { type: "schedule", dailyAt: /^\d{1,2}:\d{2}$/.test(value) ? value : "09:00" };
  return { type: "manual" };
}

function wfDrawLinks() {
  const svg = $("#wfLinks");
  const width = Math.max(600, ...wfEdit.steps.map((s) => s.x + 240));
  const height = Math.max(280, ...wfEdit.steps.map((s) => s.y + 200));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", width);
  svg.setAttribute("height", height);
  let paths = "";
  for (let i = 0; i + 1 < wfEdit.steps.length; i++) {
    const a = wfEdit.steps[i];
    const b = wfEdit.steps[i + 1];
    const x1 = a.x + 200;
    const y1 = a.y + 72;
    const x2 = b.x;
    const y2 = b.y + 72;
    const dx = Math.max(40, Math.abs(x2 - x1) / 2);
    paths += `<path d="M ${x1} ${y1} C ${x1 + dx} ${y1}, ${x2 - dx} ${y2}, ${x2} ${y2}" fill="none" stroke="rgba(208,175,237,.65)" stroke-width="2.5"/><circle cx="${x1}" cy="${y1}" r="4" fill="#d0afed"/><circle cx="${x2}" cy="${y2}" r="4" fill="#d0afed"/>`;
  }
  svg.innerHTML = paths;
}

function wfRenderCanvas() {
  const canvas = $("#wfCanvas");
  [...canvas.querySelectorAll(".wf-node")].forEach((node) => node.remove());
  const width = Math.max(600, ...wfEdit.steps.map((s) => s.x + 240));
  const height = Math.max(280, ...wfEdit.steps.map((s) => s.y + 200));
  canvas.style.width = width + "px";
  canvas.style.height = height + "px";
  wfEdit.steps.forEach((step, index) => {
    const node = document.createElement("div");
    node.className = "wf-node";
    node.style.left = step.x + "px";
    node.style.top = step.y + "px";
    const head = document.createElement("div");
    head.className = "wf-node-head";
    const label = document.createElement("span");
    label.textContent = `Paso ${index + 1}`;
    const del = document.createElement("button");
    del.className = "wf-del";
    del.textContent = "✕";
    del.title = "Eliminar paso";
    del.addEventListener("click", () => {
      wfEdit.steps.splice(index, 1);
      wfRenderCanvas();
    });
    head.append(label, del);
    const ta = document.createElement("textarea");
    ta.placeholder = "Instrucción del paso…";
    ta.value = step.prompt;
    ta.addEventListener("input", () => {
      step.prompt = ta.value;
    });
    const persona = document.createElement("select");
    const personas = state.personas?.length
      ? state.personas
      : [
          { id: "adria", name: "Adria" },
          { id: "nova", name: "Nova" },
          { id: "forge", name: "Forge" },
          { id: "pulse", name: "Pulse" },
        ];
    for (const p of personas) {
      const option = document.createElement("option");
      option.value = p.id;
      option.textContent = p.name;
      option.selected = (step.persona || "adria") === p.id;
      persona.append(option);
    }
    persona.addEventListener("change", () => {
      step.persona = persona.value;
    });
    node.append(head, ta, persona);
    head.addEventListener("mousedown", (event) => {
      if (event.target === del) return;
      event.preventDefault();
      node.classList.add("dragging");
      const startX = event.clientX - step.x;
      const startY = event.clientY - step.y;
      const onMove = (ev) => {
        step.x = Math.max(0, ev.clientX - startX);
        step.y = Math.max(0, ev.clientY - startY);
        node.style.left = step.x + "px";
        node.style.top = step.y + "px";
        wfDrawLinks();
      };
      const onUp = () => {
        node.classList.remove("dragging");
        document.removeEventListener("mousemove", onMove);
        document.removeEventListener("mouseup", onUp);
      };
      document.addEventListener("mousemove", onMove);
      document.addEventListener("mouseup", onUp);
    });
    canvas.append(node);
  });
  wfDrawLinks();
}

async function wfSave() {
  const name = $("#wfName").value.trim();
  if (!name) return toast("Ponle nombre al workflow.", "error");
  const steps = wfEdit.steps
    .filter((step) => (step.prompt || "").trim())
    .map((step, index) => ({
      name: `Paso ${index + 1}`,
      prompt: step.prompt.trim(),
      persona: step.persona || "adria",
      x: Math.round(step.x),
      y: Math.round(step.y),
    }));
  if (!steps.length) return toast("Añade al menos un paso con instrucción.", "error");
  const trigger = wfReadTrigger();
  try {
    const saved = wfEdit.id
      ? (await api(`/v1/workflows/${wfEdit.id}`, { method: "PATCH", body: { name, steps, trigger } })).workflow
      : (await api("/v1/workflows", { method: "POST", body: { name, steps, trigger } })).workflow;
    wfEdit.id = saved.id;
    wfEdit.token = trigger.token ?? wfEdit.token;
    wfEdit.trigger = trigger;
    await wfLoadList();
    wfSyncTriggerInputs();
    $("#wfHint").textContent = `Guardado #${saved.id}`;
    toast("Workflow guardado.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function wfRun() {
  await wfSave();
  if (!wfEdit.id) return;
  const out = $("#wfResult");
  out.hidden = false;
  out.textContent = "Ejecutando…";
  try {
    const data = await api(`/v1/workflows/${wfEdit.id}/run`, { method: "POST", body: {} });
    out.textContent = (data.outputs || []).map((o) => `## ${o.step}\n${o.output}`).join("\n\n");
  } catch (error) {
    out.textContent = `Error: ${error.message}`;
    toast(error.message, "error");
  }
  wfLoadList();
}

async function wfDelete() {
  if (!wfEdit.id) return wfNew();
  if (!confirm("¿Borrar este workflow?")) return;
  await api(`/v1/workflows/${wfEdit.id}`, { method: "DELETE" }).catch(() => {});
  wfNew();
  wfLoadList();
}

/* --------------------------- automejora ---------------------------- */

async function loadInsights() {
  try {
    loadCodeProposals();
    const data = await api("/v1/evolve");
    const box = $("#insightList");
    box.innerHTML = "";
    if (!data.insights.length) {
      box.innerHTML =
        '<div class="wf-item" style="color:var(--faint)">Aún no hay aprendizajes. Pulsa ✨ para analizar tus conversaciones recientes.</div>';
      return;
    }
    const kindNames = { preference: "Preferencia", lesson: "Lección", skill: "Skill", tool: "Herramienta" };
    for (const item of data.insights) {
      const row = document.createElement("div");
      row.className = "wf-item";
      const title = document.createElement("div");
      title.className = "wf-name";
      title.textContent = `${kindNames[item.kind] ?? item.kind} · ${item.title}`;
      const desc = document.createElement("div");
      desc.className = "wf-meta";
      desc.textContent = `${item.description || ""} · ${item.status}`;
      row.append(title, desc);
      if (item.body) {
        const body = document.createElement("div");
        body.className = "wf-meta";
        body.style.whiteSpace = "pre-wrap";
        body.textContent = item.body.slice(0, 320);
        row.append(body);
      }
      const actions = document.createElement("div");
      actions.className = "wf-actions";
      if (item.status === "nuevo") {
        const apply = document.createElement("button");
        apply.className = "btn tiny primary";
        apply.textContent = "Aplicar";
        apply.addEventListener("click", async () => {
          try {
            const result = await api(`/v1/evolve/apply/${item.id}`, { method: "POST", body: {} });
            toast(result.applied || "Aplicado.");
            loadInsights();
          } catch (error) {
            toast(error.message, "error");
          }
        });
        const dismiss = document.createElement("button");
        dismiss.className = "btn tiny danger";
        dismiss.textContent = "Descartar";
        dismiss.addEventListener("click", async () => {
          await api(`/v1/evolve/dismiss/${item.id}`, { method: "POST", body: {} });
          loadInsights();
        });
        actions.append(apply, dismiss);
        row.append(actions);
      }
      box.append(row);
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

async function loadCodeProposals() {
  try {
    const data = await api("/v1/self/code");
    $("#codeVersion").textContent = data.version;
    const box = $("#codeList");
    box.innerHTML = "";
    if (!data.proposals.length) {
      box.innerHTML =
        '<div class="wf-item" style="color:var(--faint)">Sin propuestas de código. Pulsa 🧠 para revisar el propio código.</div>';
      return;
    }
    for (const p of data.proposals) {
      const row = document.createElement("div");
      row.className = "wf-item";
      const title = document.createElement("div");
      title.className = "wf-name";
      title.textContent = `${p.title} · ${p.status}`;
      const why = document.createElement("div");
      why.className = "wf-meta";
      why.textContent = `${p.rationale || ""} · ${p.changes.length} cambio(s)`;
      row.append(title, why);
      if (p.result) {
        const r = document.createElement("div");
        r.className = "wf-meta";
        r.textContent = String(p.result).slice(0, 240);
        row.append(r);
      }
      if (p.status === "propuesto") {
        const actions = document.createElement("div");
        actions.className = "wf-actions";
        const apply = document.createElement("button");
        apply.className = "btn tiny";
        apply.textContent = "Aplicar y probar";
        apply.addEventListener("click", () => applyCode(p.id, false));
        const applyRestart = document.createElement("button");
        applyRestart.className = "btn tiny primary";
        applyRestart.textContent = "Aplicar y reiniciar";
        applyRestart.addEventListener("click", () => applyCode(p.id, true));
        actions.append(apply, applyRestart);
        row.append(actions);
      }
      box.append(row);
    }
  } catch {
    /* ignore */
  }
}

async function reviewCode() {
  const button = $("#codeReview");
  button.disabled = true;
  toast("Revisando el código de Adria…");
  try {
    const data = await api("/v1/self/code/analyze", { method: "POST", body: {} });
    toast(data.proposals?.length ? `${data.proposals.length} propuesta(s) nuevas.` : "Sin propuestas nuevas.");
    loadCodeProposals();
  } catch (error) {
    toast(error.message, "error");
  }
  button.disabled = false;
}

async function applyCode(id, restart) {
  if (!confirm(restart ? "¿Aplicar y reiniciar Adria?" : "¿Aplicar y ejecutar tests?")) return;
  try {
    const result = await api(`/v1/self/code/apply/${id}`, { method: "POST", body: { restart } });
    if (result.ok) {
      toast(`Aplicado · versión v${result.version}${restart ? " · reiniciando…" : ""}`);
      if (restart) setTimeout(() => location.reload(), 3000);
    } else {
      toast(result.error || "No aplicada (revertida).", "error");
    }
    loadCodeProposals();
  } catch (error) {
    toast(error.message, "error");
  }
}

async function restartAdria() {
  if (!confirm("¿Reiniciar Adria? La ventana se reconectará sola.")) return;
  try {
    await api("/v1/self/restart", { method: "POST", body: {} });
    toast("Reiniciando…");
    setTimeout(() => location.reload(), 2500);
  } catch (error) {
    toast(error.message, "error");
  }
}

async function analyzeNow() {
  const button = $("#evolveNow");
  button.disabled = true;
  try {
    const result = await api("/v1/evolve/analyze", { method: "POST", body: {} });
    if (result.skipped) toast(result.skipped);
    else if (!result.insights?.length) toast("No encontré mejoras nuevas.");
    else toast(`Aprendí ${result.insights.length} mejora(s).`);
    loadInsights();
  } catch (error) {
    toast(error.message, "error");
  }
  button.disabled = false;
}

/* ================================================================== */
/* Terminal persistente                                               */
/* ================================================================== */

function termStrip(text) {
  return stripAnsi(text).replace(/\r/g, "");
}

function createTerminal() {
  return api("/v1/pty", { method: "POST", body: { cwd: "." } })
    .then(({ ptyId, shell }) => {
      const term = { id: ptyId, shell, buffer: "", hist: [], histIdx: -1, controller: new AbortController() };
      state.terminals.set(ptyId, term);
      termStream(term);
      activateTerminal(ptyId);
      return term;
    })
    .catch((error) => toast(error.message, "error"));
}

async function termStream(term) {
  for (;;) {
    term.buffer = ""; // el servidor reenvía el buffer completo al conectar
    try {
      await streamGET(
        `/v1/pty/${term.id}/stream`,
        (event, data) => {
          if (event !== "data") return;
          term.buffer = (term.buffer + data.data).slice(-200_000);
          if (state.activePty === term.id) {
            const out = $("#terminalOut");
            out.textContent = termStrip(term.buffer);
            out.scrollTop = out.scrollHeight;
          }
        },
        term.controller.signal,
      );
    } catch {
      if (term.controller.signal.aborted) return;
      await new Promise((resolve) => setTimeout(resolve, 1200));
    }
  }
}

function activateTerminal(id) {
  state.activePty = id;
  const term = state.terminals.get(id);
  if (!term) return;
  $("#terminal").hidden = false;
  $("#termPrompt").textContent = term.shell.toLowerCase().includes("powershell") ? "PS>" : "$";
  const out = $("#terminalOut");
  out.textContent = termStrip(term.buffer);
  out.scrollTop = out.scrollHeight;
  renderTermTabs();
  $("#terminalCmd").focus();
}

function renderTermTabs() {
  const tabs = $("#termTabs");
  tabs.innerHTML = "";
  for (const term of state.terminals.values()) {
    const tab = document.createElement("button");
    tab.className = `term-tab${term.id === state.activePty ? " active" : ""}`;
    tab.textContent = term.shell;
    tab.addEventListener("click", () => activateTerminal(term.id));
    const close = document.createElement("span");
    close.className = "term-x";
    close.textContent = "✕";
    close.addEventListener("click", async (event) => {
      event.stopPropagation();
      term.controller.abort();
      await api(`/v1/pty/${term.id}`, { method: "DELETE" }).catch(() => {});
      state.terminals.delete(term.id);
      if (state.activePty === term.id) {
        const next = state.terminals.keys().next().value ?? null;
        if (next) activateTerminal(next);
        else {
          state.activePty = null;
          $("#terminal").hidden = true;
        }
      }
      renderTermTabs();
    });
    tab.append(close);
    tabs.append(tab);
  }
}

async function sendTerminal() {
  const input = $("#terminalCmd");
  const command = input.value;
  if (!command.trim() || !state.activePty) return;
  const term = state.terminals.get(state.activePty);
  input.value = "";
  term.hist.push(command);
  term.histIdx = term.hist.length;
  term.buffer += `${$("#termPrompt").textContent} ${command}\n`;
  const out = $("#terminalOut");
  out.textContent = termStrip(term.buffer);
  out.scrollTop = out.scrollHeight;
  try {
    await api(`/v1/pty/${term.id}/input`, {
      method: "POST",
      body: { data: command + "\r\n" },
    });
  } catch (error) {
    toast(error.message, "error");
  }
}

/* ================================================================== */
/* Workspace de código                                                */
/* ================================================================== */

const code = {
  open: false,
  tabs: new Map(),
  order: [],
  active: null,
  flat: null,
  palette: { mode: null, items: [], index: 0 },
};

const LANG_NAMES = {
  js: "JavaScript",
  ts: "TypeScript",
  json: "JSON",
  html: "HTML",
  css: "CSS",
  md: "Markdown",
  py: "Python",
  ps1: "PowerShell",
  sh: "Shell",
  yml: "YAML",
  sql: "SQL",
  go: "Go",
  rs: "Rust",
  java: "Java",
  c: "C",
  cpp: "C++",
  php: "PHP",
  rb: "Ruby",
  txt: "Texto",
};

const KEYWORDS = new Set(
  ("const let var function return if else for while class extends new import export default async await " +
    "try catch throw typeof instanceof switch case break continue do in of this null undefined true false " +
    "public private static void interface type enum implements readonly package struct fn use mut impl " +
    "def elif lambda from as with yield None True False self").split(" "),
);

function langOf(path) {
  const ext = path.split(".").pop().toLowerCase();
  if (ext === "mjs" || ext === "cjs" || ext === "jsx") return "js";
  if (ext === "tsx") return "ts";
  if (ext === "htm" || ext === "svg") return "html";
  if (ext === "yaml") return "yml";
  if (ext === "markdown") return "md";
  if (ext === "bash" || ext === "zsh") return "sh";
  return LANG_NAMES[ext] ? ext : "txt";
}

function highlightCode(source, lang) {
  if (source.length > 200_000) return escapeHtml(source);
  if (lang === "md") {
    return escapeHtml(source)
      .split("\n")
      .map((line) => {
        if (/^#{1,6}\s/.test(line)) return `<span class="tok-k">${line}</span>`;
        if (/^```/.test(line)) return `<span class="tok-c">${line}</span>`;
        if (/^>\s/.test(line)) return `<span class="tok-s">${line}</span>`;
        return line;
      })
      .join("\n");
  }
  const esc = escapeHtml;
  const re =
    /(\/\/[^\n]*|\/\*[\s\S]*?\*\/|#[^\n]*)|("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`)|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|\b([A-Za-z_$][\w$]*)\b|([{}()[\];,.<>+\-*/%=&|!?:]+)/g;
  let out = "";
  let last = 0;
  let match;
  while ((match = re.exec(source))) {
    out += esc(source.slice(last, match.index));
    if (match[1]) out += `<span class="tok-c">${esc(match[1])}</span>`;
    else if (match[2]) out += `<span class="tok-s">${esc(match[2])}</span>`;
    else if (match[3]) out += `<span class="tok-n">${esc(match[3])}</span>`;
    else if (match[4]) {
      const word = match[4];
      if (KEYWORDS.has(word)) out += `<span class="tok-k">${esc(word)}</span>`;
      else if (source[re.lastIndex] === "(") out += `<span class="tok-f">${esc(word)}</span>`;
      else out += esc(word);
    } else if (match[5]) out += `<span class="tok-t">${esc(match[5])}</span>`;
    last = re.lastIndex;
  }
  out += esc(source.slice(last));
  return out;
}

async function openCodeWs() {
  $("#codeWs").hidden = false;
  code.open = true;
  loadCodeTree();
  refreshGit();
  if (code.active) renderCode();
}

function closeCodeWs() {
  $("#codeWs").hidden = true;
  code.open = false;
}

async function loadCodeTree() {
  const root = $("#cwTree");
  root.innerHTML = "";
  await renderDir(".", root, 0);
}

async function renderDir(path, into, level) {
  try {
    const data = await api(`/v1/fs/list?path=${encodeURIComponent(path)}`);
    for (const entry of data.entries) {
      const full = joinPath(path, entry.name);
      const node = document.createElement("div");
      node.className = `cw-node${entry.type === "dir" ? " dir" : ""}`;
      node.style.paddingLeft = `${6 + level * 12}px`;
      node.dataset.path = full;
      node.textContent = `${entry.type === "dir" ? "▸" : "·"} ${entry.name}`;
      if (code.active === full) node.classList.add("active");
      node.addEventListener("click", async () => {
        if (entry.type === "dir") {
          let children = node._children;
          if (!children) {
            children = document.createElement("div");
            node.after(children);
            node._children = children;
            await renderDir(full, children, level + 1);
          }
          children.hidden = !children.hidden;
          node.textContent = `${children.hidden ? "▸" : "▾"} ${entry.name}`;
        } else {
          openCodeFile(full);
        }
      });
      into.append(node);
    }
  } catch (error) {
    toast(error.message, "error");
  }
}

async function openCodeFile(path) {
  let tab = code.tabs.get(path);
  if (!tab) {
    try {
      const data = await api(`/v1/fs/read?path=${encodeURIComponent(path)}`);
      tab = { content: data.content, saved: data.content, lang: langOf(path) };
      code.tabs.set(path, tab);
      code.order.push(path);
    } catch (error) {
      return toast(error.message, "error");
    }
  }
  code.active = path;
  $("#codeWs").hidden = false;
  code.open = true;
  renderCodeTabs();
  renderCode();
  for (const node of $$("#cwTree .cw-node")) {
    node.classList.toggle("active", node.dataset.path === path);
  }
}

function renderCodeTabs() {
  const tabs = $("#cwTabs");
  tabs.innerHTML = "";
  for (const path of code.order) {
    const tab = code.tabs.get(path);
    const button = document.createElement("button");
    button.className = `cw-tab${path === code.active ? " active" : ""}`;
    const label = document.createElement("span");
    label.textContent = path.split(/[\\/]/).pop();
    button.title = path;
    button.append(label);
    if (tab && tab.content !== tab.saved) {
      const dot = document.createElement("span");
      dot.className = "dot";
      button.append(dot);
    }
    const close = document.createElement("span");
    close.textContent = "✕";
    close.style.color = "var(--muted-2)";
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      closeCodeTab(path);
    });
    button.append(close);
    button.addEventListener("click", () => openCodeFile(path));
    tabs.append(button);
  }
}

function renderCode() {
  const tab = code.active ? code.tabs.get(code.active) : null;
  const input = $("#cwInput");
  if (!tab) {
    input.value = "";
    $("#cwHighlight").innerHTML = "";
    $("#cwLines").textContent = "";
    $("#cwPath").textContent = "—";
    $("#cwLang").textContent = "";
    $("#cwDirty").textContent = "";
    return;
  }
  input.value = tab.content;
  $("#cwHighlight").innerHTML = highlightCode(tab.content, tab.lang);
  $("#cwLines").textContent = Array.from(
    { length: tab.content.split("\n").length },
    (_, i) => i + 1,
  ).join("\n");
  $("#cwPath").textContent = code.active;
  $("#cwLang").textContent = LANG_NAMES[tab.lang] ?? tab.lang;
  $("#cwDirty").textContent = tab.content === tab.saved ? "" : "● sin guardar";
  $("#cwSave").disabled = tab.content === tab.saved;
  syncCodeScroll();
  updateCodePos();
}

function syncCodeScroll() {
  const input = $("#cwInput");
  $("#cwHighlight").scrollTop = input.scrollTop;
  $("#cwHighlight").scrollLeft = input.scrollLeft;
  $("#cwLines").scrollTop = input.scrollTop;
}

function updateCodePos() {
  const input = $("#cwInput");
  const before = input.value.slice(0, input.selectionStart);
  const line = before.split("\n").length;
  const col = before.length - before.lastIndexOf("\n");
  $("#cwPos").textContent = `${line}:${col}`;
}

function onCodeInput() {
  const tab = code.active ? code.tabs.get(code.active) : null;
  if (!tab) return;
  tab.content = $("#cwInput").value;
  $("#cwHighlight").innerHTML = highlightCode(tab.content, tab.lang);
  $("#cwLines").textContent = Array.from(
    { length: tab.content.split("\n").length },
    (_, i) => i + 1,
  ).join("\n");
  $("#cwDirty").textContent = tab.content === tab.saved ? "" : "● sin guardar";
  $("#cwSave").disabled = tab.content === tab.saved;
  syncCodeScroll();
  updateCodePos();
}

async function saveCode() {
  const tab = code.active ? code.tabs.get(code.active) : null;
  if (!tab) return;
  try {
    await api("/v1/fs/write", {
      method: "POST",
      body: { path: code.active, content: tab.content },
    });
    tab.saved = tab.content;
    renderCodeTabs();
    renderCode();
    refreshGit();
    toast(`Guardado: ${code.active}`);
  } catch (error) {
    toast(error.message, "error");
  }
}

function closeCodeTab(path) {
  const tab = code.tabs.get(path);
  if (tab && tab.content !== tab.saved && !confirm(`¿Cerrar ${path} sin guardar?`)) return;
  code.tabs.delete(path);
  code.order = code.order.filter((item) => item !== path);
  if (code.active === path) {
    code.active = code.order[code.order.length - 1] ?? null;
  }
  renderCodeTabs();
  renderCode();
}

function askAboutCode() {
  const tab = code.active ? code.tabs.get(code.active) : null;
  if (!tab) return;
  const input = $("#cwInput");
  const selection = input.value.slice(input.selectionStart, input.selectionEnd);
  const prompt = selection
    ? `Revisa esta selección de ${code.active} y propón una mejora:\n\n\`\`\`${tab.lang}\n${selection}\n\`\`\``
    : `Revisa ${code.active} y dime qué mejorarías (corrección, seguridad y claridad).`;
  closeCodeWs();
  $("#input").value = prompt;
  autoResize();
  $("#input").focus();
}

async function refreshGit() {
  try {
    const status = await api("/v1/git/status");
    $("#cwGit").textContent = status.repo
      ? `${status.branch ?? "git"} · ${status.changes.length} cambio(s)`
      : "sin git";
  } catch {
    $("#cwGit").textContent = "";
  }
}

/* --------------------------- paleta -------------------------------- */

async function loadFlatFiles() {
  if (code.flat) return code.flat;
  const { files } = await api("/v1/fs/tree");
  code.flat = files;
  return files;
}

function commands() {
  return [
    { kind: "acción", label: "Nueva conversación", run: () => openPersonaPicker() },
    { kind: "vista", label: "Abrir workspace de código", run: () => openCodeWs() },
    { kind: "vista", label: "Navegador automático", run: () => openBrowserWs() },
    { kind: "archivo", label: "Buscar archivo…", run: () => openPalette("files") },
    { kind: "vista", label: "Terminal", run: () => toggleTerminal() },
    { kind: "vista", label: "Agenda", run: () => openInspector("agenda") },
    { kind: "vista", label: "Redes sociales", run: () => openInspector("social") },
    { kind: "vista", label: "Memoria", run: () => openInspector("memory") },
    { kind: "vista", label: "Skills", run: () => openInspector("skills") },
    { kind: "vista", label: "Ajustes", run: () => openInspector("settings") },
    { kind: "acción", label: "Exportar conversación (.md)", run: () => exportChat() },
    { kind: "acción", label: "Detener agente activo", run: () => stopTurn() },
    { kind: "acción", label: "Recargar app", run: () => location.reload() },
  ];
}

function openInspector(tab) {
  $("#inspector").classList.add("open");
  showTab(tab);
}

async function exportChat() {
  const id = state.activeId;
  if (!id) return toast("No hay conversación activa.", "error");
  try {
    const data = await api(`/v1/sessions/${encodeURIComponent(id)}`);
    const body = data.messages
      .filter((m) => m.role !== "tool" && m.content)
      .map((m) => `**${m.role === "user" ? "Tú" : "Adria"}**\n\n${m.content}`)
      .join("\n\n---\n\n");
    const markdown = `# ${data.session.title ?? "Conversación"}\n\n${body}\n`;
    const blob = new Blob([markdown], { type: "text/markdown" });
    const link = document.createElement("a");
    link.href = URL.createObjectURL(blob);
    link.download = `adria-${id}.md`;
    link.click();
    URL.revokeObjectURL(link.href);
    toast("Conversación exportada.");
  } catch (error) {
    toast(error.message, "error");
  }
}

async function openPalette(mode = "commands") {
  code.palette = { mode, items: [], index: 0 };
  const overlay = $("#palette");
  overlay.hidden = false;
  const input = $("#paletteInput");
  input.value = "";
  input.placeholder = mode === "files" ? "Buscar archivo…" : "Comando…";
  input.focus();
  await renderPalette("");
}

async function renderPalette(query) {
  const list = $("#paletteList");
  list.innerHTML = "";
  const q = query.trim().toLowerCase();
  let items;
  if (code.palette.mode === "files") {
    const files = await loadFlatFiles().catch(() => []);
    items = files
      .filter((file) => !q || file.toLowerCase().includes(q))
      .slice(0, 80)
      .map((file) => ({ kind: "archivo", label: file, run: () => openCodeFile(file) }));
  } else {
    items = commands().filter(
      (item) => !q || item.label.toLowerCase().includes(q) || item.kind.includes(q),
    );
  }
  code.palette.items = items;
  code.palette.index = 0;
  if (!items.length) {
    list.innerHTML = '<div class="palette-empty">Sin resultados.</div>';
    return;
  }
  items.forEach((item, index) => {
    const row = document.createElement("div");
    row.className = `palette-item${index === 0 ? " active" : ""}`;
    const kind = document.createElement("span");
    kind.className = "p-kind";
    kind.textContent = item.kind;
    const label = document.createElement("span");
    label.className = "p-label";
    label.textContent = item.label;
    row.append(kind, label);
    row.addEventListener("click", () => runPalette(index));
    list.append(row);
  });
}

function movePalette(delta) {
  const items = code.palette.items;
  if (!items.length) return;
  code.palette.index = (code.palette.index + delta + items.length) % items.length;
  $$("#paletteList .palette-item").forEach((row, index) => {
    row.classList.toggle("active", index === code.palette.index);
  });
}

function runPalette(index) {
  const item = code.palette.items[index ?? code.palette.index];
  $("#palette").hidden = true;
  item?.run();
}

/* ================================================================== */
/* Navegador automático dentro de la web                              */
/* ================================================================== */

const nav = {
  open: false,
  timer: null,
  busy: false,
  running: false,
  tabs: [],
  activeId: null,
  shotUrl: null,
  etag: null,
  wheel: 0,
  wheelTimer: null,
};

function openBrowserWs() {
  $("#browserWs").hidden = false;
  nav.open = true;
  refreshBrowser();
  clearInterval(nav.timer);
  nav.timer = setInterval(refreshBrowser, 1500);
}

function closeBrowserWs() {
  $("#browserWs").hidden = true;
  nav.open = false;
  clearInterval(nav.timer);
  nav.timer = null;
}

function renderBrTabs() {
  const box = $("#brTabs");
  box.innerHTML = "";
  for (const tab of nav.tabs) {
    const button = document.createElement("button");
    button.className = `br-tab${tab.id === nav.activeId ? " active" : ""}`;
    button.textContent = (tab.title || tab.url || "pestaña").slice(0, 26);
    button.title = tab.url;
    button.addEventListener("click", async () => {
      await api("/v1/browser/activate", { method: "POST", body: { id: tab.id } }).catch(() => {});
      refreshBrowser();
    });
    box.append(button);
  }
}

async function refreshBrowser() {
  if (!nav.open || nav.busy) return;
  nav.busy = true;
  try {
    const st = await api("/v1/browser/state");
    nav.running = st.running;
    nav.tabs = st.tabs;
    nav.activeId = st.activeId;
    const active = st.tabs.find((tab) => tab.id === st.activeId) ?? st.tabs[0];
    const urlInput = $("#brUrl");
    if (document.activeElement !== urlInput && active) {
      urlInput.value = active.url === "about:blank" ? "" : active.url;
    }
    $("#brStatus").textContent = st.running
      ? `${st.tabs.length} pestaña(s) · ${active?.title ?? "sin título"}`
      : "navegador apagado";
    renderBrTabs();
    const img = $("#brShot");
    const hint = $("#brHint");
    if (st.running) {
      const headers = { "x-adria-token": TOKEN };
      if (nav.etag) headers["if-none-match"] = nav.etag;
      const response = await fetch("/v1/browser/screenshot", { headers });
      if (response.status === 200) {
        nav.etag = response.headers.get("etag");
        const blob = await response.blob();
        const url = URL.createObjectURL(blob);
        await new Promise((resolve) => {
          const probe = new Image();
          probe.onload = resolve;
          probe.onerror = resolve;
          probe.src = url;
        });
        const previous = nav.shotUrl;
        nav.shotUrl = url;
        img.src = url;
        img.hidden = false;
        hint.hidden = true;
        if (previous) setTimeout(() => URL.revokeObjectURL(previous), 400);
      }
    } else {
      nav.etag = null;
      img.hidden = true;
      hint.hidden = false;
      hint.textContent =
        "El navegador está apagado. Escribe una URL arriba y pulsa «Ir», o pídele a Adria que navegue y verás la página aquí en vivo.";
    }
  } catch (error) {
    $("#brHint").hidden = false;
    $("#brHint").textContent = error.message;
  } finally {
    nav.busy = false;
  }
}

async function brNavigate() {
  const url = $("#brUrl").value.trim();
  if (!url) return;
  const hint = $("#brHint");
  hint.hidden = false;
  hint.textContent = "Navegando…";
  try {
    await api("/v1/browser/navigate", { method: "POST", body: { url } });
  } catch (error) {
    toast(error.message, "error");
  }
  refreshBrowser();
}

async function brAction(path, body) {
  try {
    await api(path, { method: "POST", body: body ?? {} });
  } catch (error) {
    toast(error.message, "error");
  }
  refreshBrowser();
}

async function brTypeText(submit) {
  const text = $("#brType").value;
  if (!text && !submit) return;
  try {
    await api("/v1/browser/type", { method: "POST", body: { text, submit } });
    $("#brType").value = "";
  } catch (error) {
    toast(error.message, "error");
  }
  refreshBrowser();
}

function bindBrowserPanel() {
  $$('[data-action="browser"]').forEach((el) => el.addEventListener("click", openBrowserWs));
  $("#brClose").addEventListener("click", closeBrowserWs);
  $("#brGo").addEventListener("click", brNavigate);
  $("#brUrl").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      brNavigate();
    }
  });
  $("#brBack").addEventListener("click", () => brAction("/v1/browser/back"));
  $("#brReload").addEventListener("click", () => brAction("/v1/browser/reload"));
  $("#brNewTab").addEventListener("click", () => brAction("/v1/browser/new-tab", { url: "about:blank" }));
  $("#brSend").addEventListener("click", () => brTypeText(false));
  $("#brType").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      brTypeText(true);
    }
  });
  $("#brShot").addEventListener("click", async (event) => {
    const img = event.currentTarget;
    if (!img.naturalWidth) return;
    const rect = img.getBoundingClientRect();
    const x = Math.round(((event.clientX - rect.left) / rect.width) * img.naturalWidth);
    const y = Math.round(((event.clientY - rect.top) / rect.height) * img.naturalHeight);
    try {
      await api("/v1/browser/click", { method: "POST", body: { x, y } });
    } catch (error) {
      toast(error.message, "error");
    }
    refreshBrowser();
  });
  $("#brView").addEventListener(
    "wheel",
    (event) => {
      if (!nav.running) return;
      event.preventDefault();
      nav.wheel += event.deltaY;
      if (!nav.wheelTimer) {
        nav.wheelTimer = setTimeout(async () => {
          const dy = nav.wheel;
          nav.wheel = 0;
          nav.wheelTimer = null;
          await api("/v1/browser/scroll", { method: "POST", body: { dy } }).catch(() => {});
          refreshBrowser();
        }, 180);
      }
    },
    { passive: false },
  );
}

/* ================================================================== */
/* Voz                                                                */
/* ================================================================== */

function toggleVoice() {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) return toast("Este navegador no soporta dictado.", "error");
  if (state.listening) {
    state.recognition?.stop();
    return;
  }
  const recognition = new Recognition();
  recognition.lang = "es-MX";
  recognition.interimResults = true;
  recognition.continuous = false;
  let base = $("#input").value;
  recognition.onresult = (event) => {
    let text = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      text += event.results[i][0].transcript;
    }
    $("#input").value = `${base} ${text}`.trim();
    autoResize();
  };
  recognition.onend = () => {
    state.listening = false;
    $("#micBtn").classList.remove("rec");
  };
  recognition.onerror = () => {
    state.listening = false;
    $("#micBtn").classList.remove("rec");
  };
  state.recognition = recognition;
  state.listening = true;
  $("#micBtn").classList.add("rec");
  recognition.start();
}

/* ================================================================== */
/* Navegación y eventos                                               */
/* ================================================================== */

/* ------------------------ voz conversacional ----------------------- */

function voicePick() {
  const voices = window.speechSynthesis?.getVoices?.() ?? [];
  const es = voices.filter((v) => /^es/i.test(v.lang));
  return es.find((v) => v.name === state.voiceName) ?? es[0] ?? voices[0] ?? null;
}

function voicePlain(markdown) {
  return String(markdown ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/https?:\/\/\S+/g, " enlace ")
    .replace(/[#*_>~|]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function speakText(text) {
  return new Promise((resolve) => {
    if (!("speechSynthesis" in window) || !text) return resolve();
    try {
      window.speechSynthesis.cancel();
      const utterance = new SpeechSynthesisUtterance(String(text).slice(0, 4500));
      const voice = voicePick();
      if (voice) {
        utterance.voice = voice;
        utterance.lang = voice.lang;
      } else utterance.lang = "es-MX";
      utterance.rate = state.voiceRate;
      utterance.onend = () => resolve();
      utterance.onerror = () => resolve();
      window.speechSynthesis.speak(utterance);
    } catch {
      resolve();
    }
  });
}

function voiceStartListening() {
  if (!state.voiceMode || !state.voiceRec) return;
  $("#voiceStatus").hidden = false;
  $("#voiceStatus").textContent = "🎙 Escuchando…";
  try {
    state.voiceRec.start();
  } catch {
    /* ya activo */
  }
}

function voiceStopListening() {
  try {
    state.voiceRec?.abort?.();
  } catch {
    /* ignore */
  }
}

function stopVoiceMode() {
  state.voiceMode = false;
  state.voiceBusy = false;
  voiceStopListening();
  if (state.voiceMedia) {
    try {
      if (state.voiceMedia.recorder?.state !== "inactive") state.voiceMedia.recorder.stop();
    } catch {
      /* ignore */
    }
    try {
      state.voiceMedia.stream?.getTracks?.().forEach((track) => track.stop());
    } catch {
      /* ignore */
    }
    state.voiceMedia = null;
  }
  try {
    window.speechSynthesis?.cancel?.();
  } catch {
    /* ignore */
  }
  $("#voiceModeBtn").classList.remove("rec");
  $("#voiceStatus").hidden = true;
}

function voiceListenAgain() {
  if (!state.voiceMode) return;
  if (state.voiceUseRecorder) {
    startRecorderVoice();
  } else {
    setTimeout(() => voiceStartListening(), 250);
  }
}

async function startRecorderVoice() {
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === "undefined") {
    stopVoiceMode();
    return toast("Este navegador no permite grabar micrófono.", "error");
  }
  state.voiceMode = true;
  state.voiceUseRecorder = true;
  state.voiceBusy = false;
  $("#voiceModeBtn").classList.add("rec");
  $("#voiceStatus").hidden = false;
  $("#voiceStatus").textContent = "🎙 Grabando… pulsa 📞 de nuevo para enviar";
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const recorder = new MediaRecorder(stream);
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data?.size) chunks.push(event.data);
    };
    recorder.onstop = async () => {
      try {
        stream.getTracks().forEach((track) => track.stop());
      } catch {
        /* ignore */
      }
      state.voiceMedia = null;
      if (!state.voiceMode) return;
      const blob = new Blob(chunks, { type: recorder.mimeType || "audio/webm" });
      if (blob.size < 800) {
        state.voiceBusy = false;
        if (state.voiceMode) startRecorderVoice();
        return;
      }
      await transcribeAndSend(blob);
    };
    state.voiceMedia = { recorder, stream };
    recorder.start();
  } catch (error) {
    stopVoiceMode();
    toast(`No se pudo usar el micrófono: ${error.message}`, "error");
  }
}

async function transcribeAndSend(blob) {
  state.voiceBusy = true;
  $("#voiceStatus").hidden = false;
  $("#voiceStatus").textContent = "⏳ Transcribiendo…";
  try {
    const base64 = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]+,/, ""));
      reader.onerror = () => reject(new Error("No se pudo leer el audio."));
      reader.readAsDataURL(blob);
    });
    const data = await api("/v1/voice/transcribe", {
      method: "POST",
      body: { audio: base64, mime: blob.type || "audio/webm" },
    });
    const text = String(data.text ?? "").trim();
    if (!text) {
      state.voiceBusy = false;
      $("#voiceStatus").textContent = "🎙 No te entendí, prueba otra vez";
      if (state.voiceMode) startRecorderVoice();
      return;
    }
    $("#voiceStatus").textContent = `⏳ ${text.slice(0, 80)}`;
    await sendMessage(text);
  } catch (error) {
    state.voiceBusy = false;
    toast(error.message, "error");
    if (state.voiceMode) startRecorderVoice();
  }
}

async function startVoiceMode() {
  if (state.voiceMode) {
    if (state.voiceMedia && state.voiceMedia.recorder && state.voiceMedia.recorder.state === "recording") {
      state.voiceMedia.recorder.stop();
      return;
    }
    stopVoiceMode();
    return;
  }
  if (!state.activeId) {
    openPersonaPicker();
    return toast("Elige un agente primero.", "error");
  }
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    return startRecorderVoice();
  }
  state.voiceUseRecorder = false;
  state.voiceMode = true;
  state.voiceBusy = false;
  state.voiceFinal = "";
  const rec = new Recognition();
  state.voiceRec = rec;
  rec.lang = "es-MX";
  rec.continuous = false;
  rec.interimResults = true;
  rec.onresult = (event) => {
    let interim = "";
    let final = "";
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const t = event.results[i][0].transcript;
      if (event.results[i].isFinal) final += t;
      else interim += t;
    }
    $("#voiceStatus").hidden = false;
    $("#voiceStatus").textContent = `🎙 ${interim || final}`;
    if (final.trim()) state.voiceFinal = final.trim();
  };
  rec.onerror = (event) => {
    if (event.error === "no-speech" || event.error === "aborted") return;
    if (["network", "not-allowed", "service-not-allowed", "audio-capture", "language-not-supported"].includes(event.error)) {
      state.voiceBusy = false;
      voiceStopListening();
      state.voiceUseRecorder = true;
      startRecorderVoice();
      return;
    }
    $("#voiceStatus").textContent = `⚠ ${event.error}`;
  };
  rec.onend = async () => {
    if (!state.voiceMode || state.voiceBusy) return;
    const text = state.voiceFinal.trim();
    state.voiceFinal = "";
    if (!text) {
      setTimeout(() => voiceListenAgain(), 250);
      return;
    }
    state.voiceBusy = true;
    $("#voiceStatus").textContent = `⏳ ${text.slice(0, 80)}`;
    try {
      await sendMessage(text);
    } catch {
      state.voiceBusy = false;
      voiceListenAgain();
    }
  };
  $("#voiceModeBtn").classList.add("rec");
  voiceStartListening();
}

async function voiceOnReply(reply) {
  if (!state.voiceMode) return;
  $("#voiceStatus").hidden = false;
  $("#voiceStatus").textContent = "🔊 Hablando…";
  await speakText(voicePlain(reply));
  if (!state.voiceMode) return;
  state.voiceBusy = false;
  setTimeout(() => {
    if (state.voiceMode) voiceListenAgain();
  }, 250);
}

function showTab(tab) {
  state.tab = tab;
  $$(".tab").forEach((el) => el.classList.toggle("active", el.dataset.panel === tab));
  $$(".panel").forEach((el) => el.classList.toggle("active", el.dataset.panel === tab));
  $$(".rail-btn[data-tab]").forEach((el) => el.classList.toggle("active", el.dataset.tab === tab));
  if (tab === "files") loadDir(state.fsPath);
  if (tab === "agenda") loadAgenda();
  if (tab === "social") loadSocial();
  if (tab === "team") loadTeam();
  if (tab === "flujos") wfLoadList();
  if (tab === "mejora") loadInsights();
  if (tab === "todos") loadTodos();
  if (tab === "memory") loadMemory();
  if (tab === "skills") loadSkills();
  if (tab === "plugins") loadPlugins();
  if (tab === "settings") renderSettings();
}

function autoResize() {
  const input = $("#input");
  input.style.height = "auto";
  input.style.height = Math.min(input.scrollHeight, 180) + "px";
}

function bind() {
  $("#sendBtn").addEventListener("click", () => sendMessage($("#input").value));
  $("#stopBtn").addEventListener("click", stopTurn);
  $("#micBtn").addEventListener("click", toggleVoice);
  $("#voiceModeBtn").addEventListener("click", () => startVoiceMode());
  $("#attachBtn").addEventListener("click", () => $("#fileInput").click());
  $("#fileInput").addEventListener("change", (event) => {
    addPendingFiles(event.target.files);
    event.target.value = "";
  });
  $("#input").addEventListener("paste", (event) => {
    const files = [...(event.clipboardData?.files ?? [])];
    if (files.length) {
      event.preventDefault();
      addPendingFiles(files);
    }
  });
  {
    const composer = document.querySelector(".composer");
    ["dragover", "dragenter"].forEach((type) =>
      composer.addEventListener(type, (event) => {
        event.preventDefault();
        composer.classList.add("dragover");
      }),
    );
    ["dragleave", "drop"].forEach((type) =>
      composer.addEventListener(type, (event) => {
        event.preventDefault();
        composer.classList.remove("dragover");
      }),
    );
    composer.addEventListener("drop", (event) => {
      if (event.dataTransfer?.files?.length) addPendingFiles(event.dataTransfer.files);
    });
  }
  $("#input").addEventListener("input", autoResize);
  $("#input").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      sendMessage($("#input").value);
    }
  });

  document.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") {
      event.preventDefault();
      newSession();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      $("#input").focus();
    }
    if ((event.ctrlKey || event.metaKey) && event.key === "`") {
      event.preventDefault();
      toggleTerminal();
    }
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      openPalette("commands");
    }
    if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === "p") {
      event.preventDefault();
      openPalette("files");
    }
    if (event.key === "Escape") {
      if (!$("#palette").hidden) $("#palette").hidden = true;
      else if (!$("#browserWs").hidden) closeBrowserWs();
      else if (!$("#codeWs").hidden) closeCodeWs();
      else $("#terminal").hidden = true;
    }
  });

  $("#newSession").addEventListener("click", () => newSession());
  $("#sessionsToggle").addEventListener("click", () => {
    $("#sessionsPanel").classList.toggle("open");
  });
  $("#sessionSearch").addEventListener("input", renderSessions);
  $$(".tab").forEach((el) => el.addEventListener("click", () => showTab(el.dataset.panel)));
  $$(".rail-btn[data-tab]").forEach((el) =>
    el.addEventListener("click", () => {
      const tab = el.dataset.tab;
      const inspector = $("#inspector");
      if (tab === "chat") {
        inspector.classList.remove("open");
        return;
      }
      inspector.classList.add("open");
      showTab(tab);
    }),
  );

  $("#fsUp").addEventListener("click", () => loadDir(parentPath(state.fsPath)));
  $("#fsRefresh").addEventListener("click", () => loadDir(state.fsPath));
  $("#editorClose").addEventListener("click", closeEditor);
  $("#editorSave").addEventListener("click", saveEditor);

  $("#memoryAdd").addEventListener("click", addMemory);
  $("#memoryInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") addMemory();
  });

  $("#agendaAdd").addEventListener("click", () => addAgenda());
  $("#notifyBtn").addEventListener("click", () => askNotifications());
  $("#socialSave").addEventListener("click", () => addSocial());
  $("#personaCancel").addEventListener("click", () => {
    $("#personaModal").hidden = true;
  });

  $("#channelNew").addEventListener("click", () => newChannel());
  $("#teamRefresh").addEventListener("click", () => loadTeam());
  $("#chanSend").addEventListener("click", () => sendChannel());
  $("#chanInput").addEventListener("keydown", (event) => {
    if (event.key === "Enter") sendChannel();
  });
  $("#teamAdd").addEventListener("click", () => addTeamAgent());
  $("#wfSave").addEventListener("click", () => wfSave());
  $("#wfNew").addEventListener("click", () => wfNew());
  $("#wfRefresh").addEventListener("click", () => wfLoadList());
  $("#wfRun").addEventListener("click", () => wfRun());
  $("#wfDelete").addEventListener("click", () => wfDelete());
  $("#wfAddStep").addEventListener("click", () => {
    const index = wfEdit.steps.length;
    wfEdit.steps.push({
      name: `Paso ${index + 1}`,
      prompt: "",
      persona: "adria",
      x: 24 + (index % 3) * 232,
      y: 24 + Math.floor(index / 3) * 168,
    });
    wfRenderCanvas();
  });
  $("#wfTriggerType").addEventListener("change", () => {
    const type = $("#wfTriggerType").value;
    const input = $("#wfTriggerValue");
    if (type === "schedule-every") {
      input.placeholder = "minutos (ej: 60)";
      input.value = input.value || "60";
      $("#wfHookInfo").textContent = "";
    } else if (type === "schedule-daily") {
      input.placeholder = "HH:MM";
      input.value = "09:00";
      $("#wfHookInfo").textContent = "";
    } else if (type === "webhook") {
      input.value = "";
      input.placeholder = "(se genera al guardar)";
      const token = wfEdit.token || wfToken();
      wfEdit.token = token;
      $("#wfHookInfo").textContent = `POST ${location.origin}/v1/hooks/${token}`;
    } else {
      input.value = "";
      input.placeholder = "";
      $("#wfHookInfo").textContent = "";
    }
  });
  $("#evolveNow").addEventListener("click", () => analyzeNow());
  $("#evolveRefresh").addEventListener("click", () => loadInsights());
  $("#codeReview").addEventListener("click", () => reviewCode());
  $("#codeRestart").addEventListener("click", () => restartAdria());
  $("#pluginsRefresh").addEventListener("click", () => loadPlugins());
  $("#pluginFilter")?.addEventListener("input", applyPluginFilter);

  $("#terminalToggle").addEventListener("click", toggleTerminal);
  $("#terminalClose").addEventListener("click", () => {
    $("#terminal").hidden = true;
  });

  $$('[data-action="code"]').forEach((el) => el.addEventListener("click", openCodeWs));
  $("#cwClose").addEventListener("click", closeCodeWs);
  $("#cwSave").addEventListener("click", saveCode);
  $("#cwAsk").addEventListener("click", askAboutCode);
  $("#cwInput").addEventListener("input", onCodeInput);
  $("#cwInput").addEventListener("scroll", syncCodeScroll);
  $("#cwInput").addEventListener("click", updateCodePos);
  $("#cwInput").addEventListener("keyup", updateCodePos);
  $("#cwInput").addEventListener("keydown", (event) => {
    if (event.key === "Tab") {
      event.preventDefault();
      const input = $("#cwInput");
      input.setRangeText("  ", input.selectionStart, input.selectionEnd, "end");
      onCodeInput();
    }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") {
      event.preventDefault();
      saveCode();
    }
  });

  $("#paletteInput").addEventListener("input", (event) => renderPalette(event.target.value));
  $("#paletteInput").addEventListener("keydown", (event) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      movePalette(1);
    } else if (event.key === "ArrowUp") {
      event.preventDefault();
      movePalette(-1);
    } else if (event.key === "Enter") {
      event.preventDefault();
      runPalette();
    } else if (event.key === "Escape") {
      $("#palette").hidden = true;
    }
  });
  $("#palette").addEventListener("click", (event) => {
    if (event.target.id === "palette") $("#palette").hidden = true;
  });
  bindBrowserPanel();
  $("#termNew").addEventListener("click", createTerminal);
  $("#terminalRun").addEventListener("click", sendTerminal);
  $("#terminalCmd").addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      sendTerminal();
      return;
    }
    const term = state.terminals.get(state.activePty);
    if (!term) return;
    if (event.key === "ArrowUp") {
      event.preventDefault();
      if (term.histIdx > 0) term.histIdx--;
      $("#terminalCmd").value = term.hist[term.histIdx] ?? "";
    }
    if (event.key === "ArrowDown") {
      event.preventDefault();
      if (term.histIdx < term.hist.length - 1) term.histIdx++;
      else term.histIdx = term.hist.length;
      $("#terminalCmd").value = term.hist[term.histIdx] ?? "";
    }
  });

  $("#providerSelect").addEventListener("change", async (event) => {
    try {
      const settings = await api("/v1/settings", {
        method: "POST",
        body: { provider: event.target.value },
      });
      $("#modelInput").value = settings.model;
      await refreshInfo();
      toast(`Proveedor: ${settings.provider}`);
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("#modelInput").addEventListener("change", async (event) => {
    try {
      await api("/v1/settings", { method: "POST", body: { model: event.target.value } });
      await refreshInfo();
    } catch (error) {
      toast(error.message, "error");
    }
  });

  $("#modeSelect").addEventListener("change", async (event) => {
    try {
      await api("/v1/settings", { method: "POST", body: { mode: event.target.value } });
      updateModeHint(event.target.value);
      await refreshInfo();
    } catch (error) {
      toast(error.message, "error");
    }
  });
}

function toggleTerminal() {
  const panel = $("#terminal");
  if (panel.hidden) {
    if (state.activePty) activateTerminal(state.activePty);
    else createTerminal();
  } else {
    panel.hidden = true;
  }
}

function updateModeHint(mode) {
  const labels = {
    readonly: "solo lectura · no puede escribir ni ejecutar",
    ask: "las acciones sensibles pedirán confirmación",
    auto: "escribe libremente · ejecución pedirá confirmación",
    full: "sin confirmaciones · úsalo solo en entornos de confianza",
  };
  $("#composerHint").textContent = `modo ${mode} · ${labels[mode] ?? ""}`;
  $("#modeSelect").classList.toggle("mode-full", mode === "full");
}

async function refreshInfo() {
  state.info = await api("/v1/info");
  fillTopbar();
  renderSettings();
}

function fillTopbar() {
  const info = state.info;
  if (!info) return;
  $("#workspaceLabel").textContent = info.workspace;
  $("#workspaceLabel").title = info.workspace;
  const select = $("#providerSelect");
  select.innerHTML = "";
  for (const provider of info.providers) {
    const option = document.createElement("option");
    option.value = provider.name;
    option.textContent = `${provider.name}${provider.auth ? "" : " (sin clave)"}`;
    option.selected = provider.name === info.provider;
    select.append(option);
  }
  $("#modelInput").value = info.model;
  $("#modeSelect").value = info.mode;
  updateModeHint(info.mode);
}

async function init() {
  bind();
  try {
    await refreshInfo();
    state.personas = state.info.personas ?? [];
    await loadSessions();
    const { running } = await api("/v1/running");
    for (const id of running) state.running.add(id);
    updateComposer();
    connectEvents();
    if (state.sessions.length) await openSession(state.sessions[0].id);
    else openPersonaPicker();
    loadDir(state.fsPath);
    if (state.info.skills.length) loadSkills();
    if ("serviceWorker" in navigator) {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    }
    if ("speechSynthesis" in window) {
      window.speechSynthesis.onvoiceschanged = () => {
        if (state.tab === "settings") renderSettings();
      };
    }
  } catch (error) {
    toast(error.message, "error");
    $("#chatSub").textContent = "No se pudo conectar con el servidor";
  }
}

init();
