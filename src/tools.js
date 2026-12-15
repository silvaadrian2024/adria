import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import {
  globToRegExp,
  relativeTo,
  resolveInWorkspace,
  truncate,
  walkFiles,
  nowIso,
} from "./util.js";
import { getBrowser } from "./browser.js";
import { publishPost } from "./publish.js";
import { loadSkills } from "./skills.js";
import { analyzeRecent, autoApplyNew, slugifySkill } from "./evolve.js";
import { proposeCodeImprovements, applyCodeProposal } from "./selfcode.js";
import { extractDocument } from "./docs.js";
import { catalog, installedIds, installPlugin } from "./plugins.js";
import { desktopScreenshot, desktopClick, desktopType, desktopKey, desktopScroll, desktopWindows } from "./desktop.js";

/* ================================================================== */
/* Definiciones de herramientas                                       */
/* ================================================================== */

function tool(name, description, risk, parameters, run) {
  return { name, description, risk, parameters, run };
}

/**
 * Construye todas las herramientas disponibles para el agente.
 * `ctx` debe traer: config, store, workspace, sessionId, emit, approve,
 * skills y (opcional) spawnSubagent.
 */
export function buildTools(ctx) {
  const tools = new Map();
  const add = (t) => tools.set(t.name, t);
  const root = ctx.workspace;
  const allowOutside = ctx.config.permissions.allowOutsideWorkspace === true;
  const maxOut = ctx.config.limits.maxToolOutputBytes ?? 200_000;
  const resolve = (p) => resolveInWorkspace(root, p, { allowOutside });
  const rel = (abs) => relativeTo(root, abs);

  /* ----------------------------- archivos ---------------------------- */

  add(
    tool(
      "read_file",
      "Lee un archivo de texto del workspace. Devuelve contenido con números de línea.",
      "read",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "Ruta relativa al workspace." },
          offset: { type: "integer", description: "Línea inicial (1-based).", minimum: 1 },
          limit: { type: "integer", description: "Máximo de líneas.", minimum: 1, maximum: 2000 },
        },
        required: ["path"],
      },
      async ({ path: p, offset = 1, limit = 400 }) => {
        const abs = resolve(p);
        const text = fs.readFileSync(abs, "utf8");
        const lines = text.split(/\r?\n/);
        const start = Math.max(0, offset - 1);
        const slice = lines.slice(start, start + Math.min(limit, 2000));
        const body = slice.map((l, i) => `${start + i + 1}: ${l}`).join("\n");
        return truncate(
          `# ${rel(abs)} (${lines.length} líneas)\n${body}`,
          maxOut,
        );
      },
    ),
  );

  add(
    tool(
      "write_file",
      "Crea o reemplaza un archivo de texto completo. Crea carpetas intermedias.",
      "write",
      {
        type: "object",
        properties: {
          path: { type: "string" },
          content: { type: "string" },
        },
        required: ["path", "content"],
      },
      async ({ path: p, content }) => {
        const abs = resolve(p);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, content ?? "", "utf8");
        return `Escrito ${rel(abs)} (${Buffer.byteLength(content ?? "", "utf8")} bytes).`;
      },
    ),
  );

  add(
    tool(
      "edit_file",
      "Reemplaza un fragmento exacto dentro de un archivo. Falla si el texto no existe o aparece más de una vez (usa replace_all para todas).",
      "write",
      {
        type: "object",
        properties: {
          path: { type: "string" },
          old: { type: "string", description: "Texto exacto a buscar." },
          new: { type: "string", description: "Texto de reemplazo." },
          replace_all: { type: "boolean" },
        },
        required: ["path", "old", "new"],
      },
      async ({ path: p, old, new: replacement, replace_all = false }) => {
        const abs = resolve(p);
        const text = fs.readFileSync(abs, "utf8");
        const first = text.indexOf(old);
        if (first < 0) throw new Error(`No se encontró el texto en ${rel(abs)}.`);
        if (!replace_all) {
          const second = text.indexOf(old, first + old.length);
          if (second >= 0) {
            throw new Error(
              `El texto aparece más de una vez en ${rel(abs)}. Añade contexto o usa replace_all.`,
            );
          }
        }
        const updated = replace_all
          ? text.split(old).join(replacement)
          : text.slice(0, first) + replacement + text.slice(first + old.length);
        fs.writeFileSync(abs, updated, "utf8");
        return `Editado ${rel(abs)}.`;
      },
    ),
  );

  add(
    tool(
      "list_dir",
      "Lista archivos y carpetas de un directorio del workspace.",
      "read",
      {
        type: "object",
        properties: {
          path: { type: "string", description: "Directorio relativo (por defecto '.')." },
        },
      },
      async ({ path: p = "." }) => {
        const abs = resolve(p);
        const entries = fs.readdirSync(abs, { withFileTypes: true });
        const rows = entries.map((e) => {
          const full = path.join(abs, e.name);
          let size = "";
          try {
            if (e.isFile()) size = ` (${fs.statSync(full).size} B)`;
          } catch {
            /* ignore */
          }
          return `${e.isDirectory() ? "d" : "f"} ${e.name}${size}`;
        });
        return `${rel(abs) || "."}:\n${rows.join("\n") || "(vacío)"}`;
      },
    ),
  );

  add(
    tool(
      "glob",
      "Busca archivos por patrón glob (ej: **/*.js, src/**/*.ts).",
      "read",
      {
        type: "object",
        properties: {
          pattern: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 1000 },
        },
        required: ["pattern"],
      },
      async ({ pattern, limit = 200 }) => {
        const re = globToRegExp(pattern);
        const files = walkFiles(root).filter((f) => re.test(rel(f)));
        const shown = files.slice(0, Math.min(limit, 1000));
        return shown.length
          ? shown.map(rel).join("\n")
          : `Sin coincidencias para ${pattern}.`;
      },
    ),
  );

  add(
    tool(
      "grep",
      "Busca texto o expresión regular dentro de archivos del workspace.",
      "read",
      {
        type: "object",
        properties: {
          pattern: { type: "string" },
          path: { type: "string", description: "Carpeta o archivo donde buscar." },
          include: { type: "string", description: "Glob de archivos (ej: *.js)." },
          regex: { type: "boolean" },
          ignore_case: { type: "boolean" },
          limit: { type: "integer", minimum: 1, maximum: 500 },
        },
        required: ["pattern"],
      },
      async ({ pattern, path: scope, include, regex = false, ignore_case = true, limit = 100 }) => {
        const absScope = scope ? resolve(scope) : root;
        const matcher = regex
          ? new RegExp(pattern, ignore_case ? "i" : "")
          : null;
        const needle = ignore_case ? pattern.toLowerCase() : pattern;
        const includeRe = include ? globToRegExp(include) : null;
        const files = fs.statSync(absScope).isDirectory()
          ? walkFiles(absScope)
          : [absScope];
        const hits = [];
        for (const file of files) {
          if (hits.length >= limit) break;
          if (includeRe && !includeRe.test(path.basename(file))) continue;
          let stat;
          try {
            stat = fs.statSync(file);
          } catch {
            continue;
          }
          if (stat.size > 2_000_000) continue;
          let buf;
          try {
            buf = fs.readFileSync(file);
          } catch {
            continue;
          }
          if (buf.subarray(0, 8000).includes(0)) continue;
          const text = buf.toString("utf8");
          const lines = text.split(/\r?\n/);
          for (let i = 0; i < lines.length && hits.length < limit; i++) {
            const line = lines[i];
            const ok = matcher
              ? matcher.test(line)
              : (ignore_case ? line.toLowerCase() : line).includes(needle);
            if (ok) hits.push(`${rel(file)}:${i + 1}: ${line.trim().slice(0, 300)}`);
          }
        }
        return hits.length ? hits.join("\n") : `Sin coincidencias para ${pattern}.`;
      },
    ),
  );

  /* ----------------------------- sistema ----------------------------- */

  add(
    tool(
      "run_shell",
      "Ejecuta un comando de shell en el workspace y devuelve stdout/stderr. Úsalo con cuidado y de forma no interactiva.",
      "exec",
      {
        type: "object",
        properties: {
          command: { type: "string" },
          cwd: { type: "string", description: "Directorio de trabajo (opcional)." },
          timeout_ms: { type: "integer", minimum: 1000, maximum: 900000 },
        },
        required: ["command"],
      },
      async ({ command, cwd, timeout_ms }) =>
        runShell(command, {
          cwd: cwd ? resolve(cwd) : root,
          timeoutMs: timeout_ms ?? ctx.config.limits.shellTimeoutMs,
          maxBytes: maxOut,
          sandbox: ctx.config.permissions.sandbox !== false,
        }),
    ),
  );

  add(
    tool(
      "fetch_url",
      "Descarga una URL http(s) y devuelve el texto (máx. 200 KB).",
      "net",
      {
        type: "object",
        properties: {
          url: { type: "string" },
          method: { type: "string", enum: ["GET", "POST"] },
          body: { type: "string" },
          content_type: { type: "string" },
        },
        required: ["url"],
      },
      async ({ url, method = "GET", body, content_type }) => {
        const parsed = new URL(url);
        if (!["http:", "https:"].includes(parsed.protocol)) {
          throw new Error("Solo se permiten URLs http/https.");
        }
        const response = await fetch(url, {
          method,
          body,
          headers: {
            "user-agent": "Adria/1.0 (+agent)",
            ...(content_type ? { "content-type": content_type } : {}),
          },
          signal: AbortSignal.timeout(30_000),
        });
        const text = await response.text();
        return truncate(
          `HTTP ${response.status} ${response.headers.get("content-type") ?? ""}\n\n${text}`,
          maxOut,
        );
      },
    ),
  );

  /* ----------------------------- memoria ----------------------------- */

  add(
    tool(
      "memory_save",
      "Guarda un hecho duradero sobre el usuario o el proyecto en la memoria a largo plazo.",
      "write",
      {
        type: "object",
        properties: {
          text: { type: "string" },
          tags: { type: "string", description: "Etiquetas separadas por coma." },
        },
        required: ["text"],
      },
      async ({ text, tags }) => {
        const id = ctx.store.memoryAdd({ text, tags: tags ?? null, now: nowIso() });
        return `Memoria guardada (id ${id}).`;
      },
    ),
  );

  add(
    tool(
      "memory_search",
      "Busca en la memoria a largo plazo.",
      "read",
      {
        type: "object",
        properties: {
          query: { type: "string" },
          limit: { type: "integer", minimum: 1, maximum: 20 },
        },
        required: ["query"],
      },
      async ({ query, limit = 5 }) => {
        const rows = ctx.store.memorySearch(query, limit);
        if (!rows.length) return "Sin recuerdos relacionados.";
        return rows.map((r) => `- [${r.id}] ${r.text}${r.tags ? ` (${r.tags})` : ""}`).join("\n");
      },
    ),
  );

  /* ------------------------------ todos ------------------------------ */

  add(
    tool(
      "todo_write",
      "Reemplaza la lista de tareas de la sesión actual. Úsala para planes de varios pasos.",
      "write",
      {
        type: "object",
        properties: {
          items: {
            type: "array",
            items: {
              type: "object",
              properties: {
                text: { type: "string" },
                status: { type: "string", enum: ["pending", "in_progress", "done"] },
              },
              required: ["text"],
            },
          },
        },
        required: ["items"],
      },
      async ({ items }) => {
        ctx.store.todoReplace(ctx.sessionId, items, nowIso());
        return items.map((t) => `[${t.status ?? "pending"}] ${t.text}`).join("\n") || "(lista vacía)";
      },
    ),
  );

  /* ----------------------------- agenda ------------------------------ */

  add(
    tool(
      "agenda_add",
      "Agenda un evento o recordatorio en la agenda personal. Fechas en ISO 8601 (ej: 2026-12-20T09:00).",
      "write",
      {
        type: "object",
        properties: {
          title: { type: "string" },
          start_at: { type: "string", description: "Inicio ISO 8601 local." },
          end_at: { type: "string" },
          notes: { type: "string" },
          kind: { type: "string", enum: ["evento", "tarea", "recordatorio", "cita"] },
          remind_minutes: { type: "integer", description: "Minutos antes para recordar." },
        },
        required: ["title", "start_at"],
      },
      async ({ title, start_at, end_at, notes, kind, remind_minutes }) => {
        const start = new Date(start_at);
        if (Number.isNaN(start.getTime())) throw new Error("start_at inválido (usa ISO 8601).");
        let remind_at = null;
        if (Number.isInteger(remind_minutes)) {
          remind_at = new Date(start.getTime() - remind_minutes * 60_000).toISOString();
        }
        const item = ctx.store.agendaAdd({
          title,
          notes: notes ?? null,
          start_at: start.toISOString(),
          end_at: end_at ? new Date(end_at).toISOString() : null,
          kind: kind ?? "evento",
          remind_at,
          now: nowIso(),
        });
        return `Agendado #${item.id}: ${item.title} · ${item.start_at}${remind_at ? ` · recordatorio ${remind_at}` : ""}`;
      },
    ),
  );

  add(
    tool(
      "agenda_list",
      "Lista los próximos eventos de la agenda.",
      "read",
      {
        type: "object",
        properties: { days: { type: "integer", minimum: 1, maximum: 365 } },
      },
      async ({ days = 30 }) => {
        const from = new Date().toISOString();
        const to = new Date(Date.now() + days * 86_400_000).toISOString();
        const rows = ctx.store.agendaList({ from, to, limit: 100 });
        if (!rows.length) return `Sin eventos en los próximos ${days} días.`;
        return rows
          .map((r) => `#${r.id} [${r.status}] ${r.start_at} · ${r.title}${r.notes ? ` — ${r.notes}` : ""}`)
          .join("\n");
      },
    ),
  );

  add(
    tool(
      "agenda_done",
      "Marca un evento de la agenda como hecho.",
      "write",
      {
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
      },
      async ({ id }) => {
        const item = ctx.store.agendaUpdate(id, { status: "hecho" });
        if (!item) throw new Error(`Evento #${id} no encontrado.`);
        return `Evento #${id} marcado como hecho.`;
      },
    ),
  );

  /* ------------------------------ redes ------------------------------ */

  add(
    tool(
      "social_draft",
      "Crea un borrador o programa una publicación para redes. Canales: instagram, facebook, x, tiktok, linkedin, whatsapp, youtube.",
      "write",
      {
        type: "object",
        properties: {
          channel: { type: "string" },
          content: { type: "string" },
          media: { type: "string", description: "Ruta o URL de imagen/video." },
          scheduled_at: { type: "string", description: "Fecha ISO 8601 para programar." },
        },
        required: ["channel", "content"],
      },
      async ({ channel, content, media, scheduled_at }) => {
        const post = ctx.store.socialAdd({
          channel: String(channel).toLowerCase(),
          content,
          media: media ?? null,
          scheduled_at: scheduled_at ? new Date(scheduled_at).toISOString() : null,
          status: scheduled_at ? "programado" : "borrador",
          now: nowIso(),
        });
        return `Publicación #${post.id} guardada (${post.channel}, ${post.status})${
          post.scheduled_at ? ` para ${post.scheduled_at}` : ""
        }.`;
      },
    ),
  );

  add(
    tool(
      "social_list",
      "Lista las publicaciones y borradores de redes.",
      "read",
      {
        type: "object",
        properties: {
          status: { type: "string", enum: ["borrador", "programado", "publicado"] },
        },
      },
      async ({ status }) => {
        const rows = ctx.store.socialList({ status, limit: 100 });
        if (!rows.length) return "Sin publicaciones.";
        return rows
          .map(
            (r) =>
              `#${r.id} [${r.status}] ${r.channel}${r.scheduled_at ? ` · ${r.scheduled_at}` : ""} · ${r.content.slice(0, 120)}`,
          )
          .join("\n");
      },
    ),
  );

  add(
    tool(
      "social_mark_published",
      "Marca una publicación como publicada una vez que el usuario la subió manualmente. No publica en la red.",
      "write",
      {
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
      },
      async ({ id }) => {
        const post = ctx.store.socialUpdate(id, {
          status: "publicado",
          published_at: nowIso(),
        });
        if (!post) throw new Error(`Publicación #${id} no encontrada.`);
        return `Publicación #${id} marcada como publicada.`;
      },
    ),
  );

  /* --------------------------- navegador ----------------------------- */

  const browser = () => getBrowser(ctx.config);
  const formatSnapshot = (snap) =>
    [
      `# ${snap.title || "(sin título)"}`,
      snap.url,
      `${snap.count} elemento(s) interactivo(s):`,
      ...(snap.elements ?? []),
      "",
      "--- texto visible ---",
      snap.text || "",
    ].join("\n");

  add(
    tool(
      "browser_navigate",
      "Abre una URL en el navegador automático y devuelve título, URL y texto visible.",
      "net",
      {
        type: "object",
        properties: { url: { type: "string" } },
        required: ["url"],
      },
      async ({ url }) => {
        const info = await browser().navigate(url);
        return `# ${info.title || "(sin título)"}\n${info.url}\n\n${info.text || ""}`;
      },
    ),
  );

  add(
    tool(
      "browser_snapshot",
      "Devuelve la página actual como snapshot: elementos interactivos numerados [ref] (para browser_click/browser_type), título, URL y texto.",
      "read",
      { type: "object", properties: {} },
      async () => formatSnapshot(await browser().snapshot()),
    ),
  );

  add(
    tool(
      "browser_click",
      "Hace clic real en un elemento de la página por ref (del snapshot), selector CSS o texto visible.",
      "exec",
      {
        type: "object",
        properties: {
          ref: { type: "integer", description: "Número [ref] del último snapshot." },
          selector: { type: "string" },
          text: { type: "string" },
        },
      },
      async (args) => {
        const result = await browser().click(args);
        return `Clic en "${result.clicked}" → ${result.url}\n${result.text || ""}`;
      },
    ),
  );

  add(
    tool(
      "browser_type",
      "Escribe texto en un campo (por ref, selector o texto) y opcionalmente pulsa Enter.",
      "exec",
      {
        type: "object",
        properties: {
          ref: { type: "integer" },
          selector: { type: "string" },
          text: { type: "string", description: "Texto a escribir." },
          value: { type: "string", description: "Alias de text." },
          submit: { type: "boolean" },
        },
      },
      async (args) => {
        const text = args.text ?? args.value ?? "";
        const result = await browser().type(args, text, Boolean(args.submit));
        return `Escrito en "${result.typed}"${result.submitted ? " (Enter)" : ""} → ${result.url}`;
      },
    ),
  );

  add(
    tool(
      "browser_scroll",
      "Desplaza la página (dy píxeles) o va al inicio/final.",
      "read",
      {
        type: "object",
        properties: {
          dy: { type: "integer" },
          dx: { type: "integer" },
          to: { type: "string", enum: ["top", "bottom"] },
        },
      },
      async (args) => JSON.stringify(await browser().scroll(args)),
    ),
  );

  add(
    tool(
      "browser_screenshot",
      "Toma una captura de la página y la guarda en el workspace (por defecto browser-shots/).",
      "write",
      {
        type: "object",
        properties: {
          path: { type: "string" },
          full_page: { type: "boolean" },
        },
      },
      async ({ path: output, full_page }) => {
        const result = await browser().screenshot({ path: output, fullPage: Boolean(full_page) });
        return `Captura guardada: ${result.path} (${result.bytes} bytes)`;
      },
    ),
  );

  add(
    tool(
      "browser_read",
      "Lee el texto visible de la página actual.",
      "read",
      {
        type: "object",
        properties: { max_chars: { type: "integer" } },
      },
      async ({ max_chars }) => {
        const info = await browser().read(max_chars ?? 8000);
        return `# ${info.title}\n${info.url}\n\n${info.text}`;
      },
    ),
  );

  add(
    tool(
      "browser_eval",
      "Ejecuta JavaScript en la página actual y devuelve el resultado (JSON).",
      "exec",
      {
        type: "object",
        properties: { script: { type: "string" } },
        required: ["script"],
      },
      async ({ script }) => String(await browser().evaluateJs(script)),
    ),
  );

  add(
    tool(
      "browser_tabs",
      "Gestiona pestañas del navegador: list, new (url), activate (target_id) o close (target_id).",
      "exec",
      {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "new", "activate", "close"] },
          url: { type: "string" },
          target_id: { type: "string" },
        },
        required: ["action"],
      },
      async ({ action, url, target_id }) => {
        const b = browser();
        if (action === "new") {
          const tab = await b.newTab(url || "about:blank");
          return `Nueva pestaña ${tab.id}: ${tab.url}`;
        }
        if (action === "activate" && target_id) {
          await b.activateTab(target_id);
          return `Pestaña activa: ${target_id}`;
        }
        if (action === "close" && target_id) {
          await b.closeTab(target_id);
          return `Pestaña cerrada: ${target_id}`;
        }
        const tabs = await b.listTabs();
        return tabs.map((t) => `${t.id} · ${t.title || "(sin título)"} · ${t.url}`).join("\n") || "Sin pestañas.";
      },
    ),
  );

  add(
    tool(
      "browser_back",
      "Retrocede a la página anterior del historial.",
      "read",
      { type: "object", properties: {} },
      async () => JSON.stringify(await browser().back()),
    ),
  );

  add(
    tool(
      "browser_close",
      "Cierra la pestaña activa del navegador automático.",
      "exec",
      { type: "object", properties: {} },
      async () => JSON.stringify(await browser().closeActiveTab()),
    ),
  );

  add(
    tool(
      "browser_upload",
      "Adjunta archivos del workspace a un input type=file de la página actual (por ref del snapshot o selector CSS).",
      "write",
      {
        type: "object",
        properties: {
          ref: { type: "integer" },
          selector: { type: "string" },
          files: { type: "array", items: { type: "string" } },
        },
        required: ["files"],
      },
      async ({ ref, selector, files }) => {
        const result = await browser().upload({ ref, selector, files });
        return `Subidos ${result.count} archivo(s): ${result.uploaded.join(", ")}`;
      },
    ),
  );

  add(
    tool(
      "browser_downloads",
      "Lista los archivos descargados por el navegador automático en la carpeta downloads/ del workspace.",
      "read",
      { type: "object", properties: {} },
      async () => {
        const list = await browser().listDownloads();
        if (!list.length) return "Sin descargas todavía.";
        return list.map((d) => `${d.name} (${d.bytes} bytes, ${d.modified})`).join("\n");
      },
    ),
  );

  add(
    tool(
      "social_publish",
      "Publica ahora una publicación en su red usando las credenciales configuradas (o webhook). Requiere confirmación.",
      "exec",
      {
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
      },
      async ({ id }) => {
        const post = ctx.store.socialGet(id);
        if (!post) throw new Error(`Publicación #${id} no encontrada.`);
        const result = await publishPost(ctx.config, post);
        ctx.store.socialUpdate(id, { status: "publicado", published_at: nowIso() });
        return `Publicado en ${post.channel} (id ${result.id ?? "webhook"}).`;
      },
    ),
  );

  /* ------------------------------ equipo ----------------------------- */

  add(
    tool(
      "team_list",
      "Lista los agentes del equipo, los canales y los workflows disponibles.",
      "read",
      { type: "object", properties: {} },
      async () => {
        const agents =
          ctx.store.teamAgents().map((a) => `- ${a.name}${a.role ? ` (${a.role})` : ""}`).join("\n") ||
          "(sin agentes)";
        const channels = ctx.store.channels().map((c) => `- #${c.name} (${c.message_count} msg)`).join("\n");
        const flows = ctx.store.workflows().map((w) => `- ${w.name}`).join("\n") || "(sin workflows)";
        return `Agentes:\n${agents}\n\nCanales:\n${channels}\n\nWorkflows:\n${flows}`;
      },
    ),
  );

  add(
    tool(
      "channel_send",
      "Envía un mensaje a un canal del equipo (lo crea si no existe).",
      "write",
      {
        type: "object",
        properties: { channel: { type: "string" }, message: { type: "string" } },
        required: ["channel", "message"],
      },
      async ({ channel, message }) => {
        const ch = ctx.store.channelEnsure(channel);
        ctx.store.channelMessageAdd({
          channelId: ch.id,
          sender: ctx.persona ?? "adria",
          content: message,
          now: nowIso(),
        });
        ctx.emit?.({ type: "channel_message", channelId: ch.id, channel: ch.name });
        return `Mensaje enviado a #${ch.name}.`;
      },
    ),
  );

  add(
    tool(
      "channel_read",
      "Lee los últimos mensajes de un canal del equipo.",
      "read",
      {
        type: "object",
        properties: { channel: { type: "string" }, limit: { type: "integer" } },
        required: ["channel"],
      },
      async ({ channel, limit = 30 }) => {
        const ch = ctx.store.channelEnsure(channel);
        const rows = ctx.store.channelMessages(ch.id, limit);
        return rows.length
          ? rows.map((r) => `[${r.created_at}] ${r.sender}: ${r.content}`).join("\n")
          : `#${ch.name} está vacío.`;
      },
    ),
  );

  add(
    tool(
      "read_document",
      "Extrae el texto de un documento del workspace (PDF, DOCX, PPTX, XLSX, TXT, MD, CSV, JSON, código).",
      "read",
      {
        type: "object",
        properties: { path: { type: "string" } },
        required: ["path"],
      },
      async ({ path: filePath }) => {
        const abs = resolve(filePath);
        const doc = extractDocument(abs, path.basename(abs), "");
        const body = doc.text ? truncate(doc.text, maxOut) : "";
        return [doc.note, body].filter(Boolean).join("\n") || "Sin texto extraíble.";
      },
    ),
  );

  /* ---------------------- computer use (escritorio) ------------------- */

  add(
    tool(
      "desktop_screenshot",
      "Toma una captura de la pantalla completa de Windows y la guarda en el workspace (por defecto desktop-shots/).",
      "write",
      { type: "object", properties: { path: { type: "string" } } },
      async ({ path: output }) => {
        const result = desktopScreenshot(ctx.config, { path: output });
        return `Captura guardada: ${result.path} (${result.size}; ${result.bytes} bytes)`;
      },
    ),
  );

  add(
    tool(
      "desktop_windows",
      "Lista las ventanas abiertas en Windows (pid, proceso, título) para saber qué aplicación está activa.",
      "read",
      { type: "object", properties: {} },
      async () => desktopWindows() || "Sin ventanas visibles.",
    ),
  );

  add(
    tool(
      "desktop_click",
      "Hace clic en coordenadas (x,y) de la pantalla de Windows. Usa desktop_screenshot antes para ubicar el objetivo.",
      "exec",
      {
        type: "object",
        properties: {
          x: { type: "integer" },
          y: { type: "integer" },
          button: { type: "string", enum: ["left", "right"] },
          double: { type: "boolean" },
        },
        required: ["x", "y"],
      },
      async (args) => {
        desktopClick(args);
        return `Clic ${args.button === "right" ? "derecho" : "izquierdo"} en (${args.x}, ${args.y})${args.double ? " doble" : ""}.`;
      },
    ),
  );

  add(
    tool(
      "desktop_type",
      "Escribe texto en la ventana activa de Windows (portapapeles + Ctrl+V) y opcionalmente pulsa Enter.",
      "exec",
      {
        type: "object",
        properties: { text: { type: "string" }, enter: { type: "boolean" } },
        required: ["text"],
      },
      async ({ text, enter }) => {
        desktopType(text, Boolean(enter));
        return "Texto escrito en la ventana activa.";
      },
    ),
  );

  add(
    tool(
      "desktop_key",
      "Envía teclas a la ventana activa de Windows con sintaxis SendKeys (ej: ^s guardar, {ENTER}, {TAB}, %{F4} cerrar, ^c copiar).",
      "exec",
      {
        type: "object",
        properties: { keys: { type: "string" } },
        required: ["keys"],
      },
      async ({ keys }) => {
        desktopKey(keys);
        return `Teclas enviadas: ${keys}`;
      },
    ),
  );

  add(
    tool(
      "desktop_scroll",
      "Hace scroll del ratón en la pantalla de Windows (delta positivo arriba, negativo abajo; ej: 120 o -120).",
      "exec",
      {
        type: "object",
        properties: { delta: { type: "integer" } },
        required: ["delta"],
      },
      async ({ delta }) => {
        desktopScroll(delta);
        return `Scroll ${delta}.`;
      },
    ),
  );

  /* --------------------------- automejora ---------------------------- */

  add(
    tool(
      "profile_remember",
      "Guarda una preferencia estable del usuario en su perfil de trabajo (se inyecta siempre en el prompt).",
      "write",
      {
        type: "object",
        properties: {
          preference: { type: "string", description: "Preferencia concreta y duradera." },
        },
        required: ["preference"],
      },
      async ({ preference }) => {
        const text = String(preference ?? "").trim().slice(0, 500);
        if (!text) throw new Error("Preferencia vacía.");
        const exists = ctx.store.memorySearch(text.slice(0, 40), 10).some((m) => m.text === text);
        if (!exists) ctx.store.memoryAdd({ text, tags: "perfil", now: nowIso() });
        return "Preferencia guardada en el perfil del usuario.";
      },
    ),
  );

  add(
    tool(
      "skill_create",
      "Crea o actualiza una skill reutilizable (SKILL.md) con nombre, descripción y pasos. Queda disponible al instante.",
      "write",
      {
        type: "object",
        properties: {
          name: { type: "string" },
          description: { type: "string" },
          steps: { type: "string", description: "Procedimiento en markdown." },
        },
        required: ["name", "description", "steps"],
      },
      async ({ name, description, steps }) => {
        const slug = slugifySkill(name);
        const dir = ctx.config.skills?.dirs?.[0] ?? path.join(ctx.workspace, "skills");
        const file = path.join(dir, slug, "SKILL.md");
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(
          file,
          `---\nname: ${slug}\ndescription: ${String(description).replace(/\s+/g, " ").slice(0, 160)}\n---\n\n# ${name}\n\n${steps}\n`,
          "utf8",
        );
        if (Array.isArray(ctx.skills)) {
          ctx.skills.splice(0, ctx.skills.length, ...loadSkills(ctx.config.skills.dirs));
        }
        return `Skill "${slug}" creada y cargada.`;
      },
    ),
  );

  add(
    tool(
      "self_improve",
      "Analiza las conversaciones recientes y extrae/aplica mejoras: preferencias del usuario, lecciones, skills nuevas y herramientas útiles.",
      "exec",
      {
        type: "object",
        properties: { focus: { type: "string", description: "Área opcional a revisar." } },
      },
      async ({ focus }) => {
        const result = await analyzeRecent({
          config: ctx.config,
          store: ctx.store,
          provider: ctx.provider,
        });
        if (result.skipped) return result.skipped;
        if (!result.insights.length) return "No encontré mejoras nuevas esta vez.";
        const applied =
          ctx.config.evolve?.autoApply === false
            ? []
            : await autoApplyNew({
                config: ctx.config,
                store: ctx.store,
                skills: ctx.skills,
                insights: result.insights,
              });
        const lines = result.insights.map((i) => `- [${i.kind}] ${i.title} (${i.status})`);
        if (focus) lines.unshift(`Foco: ${focus}`);
        if (applied.length) lines.push(`Aplicados: ${applied.length}`);
        return lines.join("\n");
      },
    ),
  );

  add(
    tool(
      "self_code_review",
      "Revisa el propio código de Adria y propone mejoras pequeñas y seguras (se aplican con reemplazos exactos y tests).",
      "exec",
      {
        type: "object",
        properties: { focus: { type: "string", description: "Archivo o área a revisar." } },
      },
      async ({ focus }) => {
        const proposals = await proposeCodeImprovements({
          config: ctx.config,
          store: ctx.store,
          provider: ctx.provider,
          focus: focus ?? "",
        });
        if (!proposals.length) return "No encontré propuestas nuevas de código.";
        return proposals
          .map((p) => `#${p.id} ${p.title}\n${p.rationale}`)
          .join("\n\n")
          .concat("\n\nAplícalas con self_code_apply (id) o desde la pestaña Mejora.");
      },
    ),
  );

  add(
    tool(
      "self_code_apply",
      "Aplica una propuesta de código: hace backup, comprueba sintaxis, ejecuta tests y revierte si algo falla.",
      "exec",
      {
        type: "object",
        properties: { id: { type: "integer" } },
        required: ["id"],
      },
      async ({ id }) => {
        const result = applyCodeProposal({ config: ctx.config, store: ctx.store, id });
        if (!result.ok) return `No aplicada (revertida): ${result.error}`;
        return `Aplicada. Versión de código v${result.version}. Reinicia Adria para cargarla (pestaña Mejora o POST /v1/self/restart).`;
      },
    ),
  );

  add(
    tool(
      "plugin_list",
      "Lista el catálogo de plugins disponibles (skills y servidores MCP) y cuáles están instalados.",
      "read",
      { type: "object", properties: {} },
      async () => {
        const installed = installedIds(ctx.config, ctx.skills);
        return catalog()
          .map((p) => `- ${p.id} [${p.type}]${installed.has(p.id) ? " (instalado)" : ""} · ${p.name}: ${p.tagline}`)
          .join("\n");
      },
    ),
  );

  add(
    tool(
      "plugin_install",
      "Instala un plugin del catálogo por su id (skill o MCP). Para MCP con credenciales pasa env.",
      "write",
      {
        type: "object",
        properties: { id: { type: "string" }, env: { type: "object" } },
        required: ["id"],
      },
      async ({ id, env }) => {
        const result = installPlugin({
          config: ctx.config,
          store: ctx.store,
          skills: ctx.skills,
          id,
          env: env ?? {},
        });
        return result.message;
      },
    ),
  );

  /* ------------------------------ skills ----------------------------- */
  add(
    tool(
      "skill_list",
      "Lista las skills instaladas con su descripción.",
      "read",
      { type: "object", properties: {} },
      async () =>
        ctx.skills.length
          ? ctx.skills.map((s) => `- ${s.name}: ${s.description}`).join("\n")
          : "No hay skills instaladas.",
    ),
  );

  add(
    tool(
      "skill_load",
      "Carga el procedimiento completo de una skill por nombre.",
      "read",
      {
        type: "object",
        properties: { name: { type: "string" } },
        required: ["name"],
      },
      async ({ name }) => {
        const skill = ctx.skills.find(
          (s) => s.name.toLowerCase() === String(name).toLowerCase(),
        );
        if (!skill) {
          throw new Error(
            `Skill "${name}" no encontrada. Disponibles: ${ctx.skills.map((s) => s.name).join(", ") || "ninguna"}`,
          );
        }
        return `# Skill: ${skill.name}\n\n${skill.body}`;
      },
    ),
  );

  return tools;
}

/* ================================================================== */
/* Shell                                                              */
/* ================================================================== */

const SANDBOX_BLOCKED = [
  /\bformat\s+[a-z]:/i,
  /\bdiskpart\b/i,
  /\bbcdedit\b/i,
  /\bshutdown\b/i,
  /\brestart-computer\b/i,
  /\breg\s+(delete|add)\s+hk(lm|ey_local_machine|cu|cr)\b/i,
  /\btakeown\b/i,
  /\bicacls\b.*\/reset/i,
  /\bnet\s+user\b/i,
  /\bnet\s+localgroup\b/i,
  /\bwmic\b.*\bdelete\b/i,
  /\bsc\s+delete\b/i,
  /\bdel\s+\/s\s+\/q\s+[a-z]:\\?(\s|$)/i,
  /\brd\s+\/s\s+\/q\s+[a-z]:\\?(\s|$)/i,
  /remove-item\s+.*-recurse.*\b[a-z]:\\(\s|$|["'])/i,
  /\brm\s+-rf\s+\/(\s|$)/i,
  /\bmkfs\b/i,
  /\bdd\s+if=/i,
  /\bchmod\s+-R\s+777\s+\/(\s|$)/i,
  /:\(\)\s*\{\s*:\|:\s*&\s*\}\s*;:/,
];

const SAFE_ENV_NAMES = new Set([
  "path", "systemroot", "windir", "comspec", "pathext", "temp", "tmp", "userprofile",
  "homedrive", "homepath", "appdata", "localappdata", "programfiles", "programfiles(x86)",
  "programdata", "commonprogramfiles", "number_of_processors", "processor_architecture",
  "os", "username", "userdomain", "computername", "sessionname", "public", "psmodulepath",
  "lang", "lc_all", "term", "shell", "home", "xdg_runtime_dir",
]);

function sandboxEnvironment() {
  const env = { ADRIA: "1", ADRIA_SANDBOX: "1" };
  for (const [key, value] of Object.entries(process.env)) {
    if (SAFE_ENV_NAMES.has(key.toLowerCase())) env[key] = value;
  }
  return env;
}

/** ¿El comando intenta una acción destructiva bloqueada por el sandbox? */
export function sandboxCheck(command) {
  for (const pattern of SANDBOX_BLOCKED) {
    if (pattern.test(String(command))) return pattern.source;
  }
  return null;
}

export function runShell(command, { cwd, timeoutMs = 120_000, maxBytes = 200_000, sandbox = false }) {
  if (sandbox) {
    const blocked = sandboxCheck(command);
    if (blocked) {
      return Promise.resolve(
        `exit_code: 126\n--- bloqueado por el sandbox de Adria ---\n` +
          `El comando coincide con una operación destructiva no permitida (${blocked}).\n` +
          `Si de verdad lo necesitas, desactiva permissions.sandbox en adria.config.json.`,
      );
    }
  }
  return new Promise((resolve) => {
    const child = spawn(command, {
      cwd,
      shell: true,
      windowsHide: true,
      env: sandbox ? sandboxEnvironment() : { ...process.env, ADRIA: "1" },
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let bytes = 0;
    const push = (target, chunk) => {
      bytes += chunk.length;
      if (bytes > maxBytes * 4) return;
      return target + chunk.toString("utf8");
    };
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGKILL");
      } catch {
        /* ignore */
      }
    }, timeoutMs);

    child.stdout.on("data", (c) => {
      stdout = push(stdout, c);
    });
    child.stderr.on("data", (c) => {
      stderr = push(stderr, c);
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve(`Error ejecutando comando: ${error.message}`);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      const out = truncate(stdout, maxBytes);
      const err = truncate(stderr, Math.floor(maxBytes / 2));
      const parts = [`exit_code: ${code}${timedOut ? ` (timeout ${timeoutMs}ms)` : ""}`];
      if (out.trim()) parts.push(`--- stdout ---\n${out}`);
      if (err.trim()) parts.push(`--- stderr ---\n${err}`);
      resolve(parts.join("\n"));
    });
  });
}
