# Brechas de Adria frente a OpenBot

Documento para que otro agente construya lo que falta. Cada punto dice **qué falta**,
**por qué importa**, **dónde tocar** y **criterio de aceptación**. No inventes: lee el
código antes de cambiar nada.

Referencia: https://openbot.run/es · repo https://github.com/nightly-labs/openbot

## Estado actual de Adria (verificado en código)

- `src/llm.js`: un solo proveedor por sesión, cliente compatible OpenAI, reintentos.
- `src/config.js`: proveedores `deepseek`, `openai`, `ollama`, `openrouter`. Sin failover.
- `src/agent.js`: loop con herramientas, permisos (`readonly|ask|auto|full`), subagente
  `task` efímero (profundidad máx. 2), sin equipo persistente.
- `src/db.js`: SQLite con `sessions`, `messages`, `events`, `memory`, `todos`, `agenda`,
  `social_posts`. Sin tablas de agentes, canales, workflows ni rutinas.
- `src/server.js`: API HTTP + SSE + PTY + agenda/redes; un `setInterval` de 30 s que
  dispara recordatorios y publicaciones programadas (solo mientras el servidor corre).
- `src/telegram.js`: canal Telegram con aprobaciones.
- `src/personas.js`: 4 personas (Adria, Nova, Forge, Pulse) como presets de prompt.
- `src/tools.js`: fs, shell, red, memoria, todos, agenda, redes, navegador, skills.
- `tests/adria.test.js`: pruebas con `node --test`. `npm test` debe seguir en verde.

---

## Prioridad 1 — Multi-proveedor con failover

**Qué falta**: poder definir una cadena de proveedores de respaldo y que el agente
cambie solo cuando el principal falla o agota cuota, conservando sesión y contexto.

**Dónde**:
- `src/config.js`: añadir `providers.<name>.fallback: ["openai", "ollama"]` o
  `defaultProviderChain: ["deepseek", "openrouter", "ollama"]`.
- `src/llm.js`: `LlmClient` debe aceptar una lista de proveedores y reintentar con el
  siguiente ante `429`, `401/403` por cuota, `5xx` o error de red. Emitir evento
  `provider_switch` con `{from, to, reason}`.
- `src/agent.js`: al cambiar, actualizar `this.llm` y registrar el cambio en el
  historial como nota de sistema visible en el chat.
- `src/server.js`: exponer el cambio por SSE y en `/v1/info`.

**Aceptación**:
- Con `DEEPSEEK_API_KEY` inválida y `OPENROUTER_API_KEY` válida, una sesión responde
  usando el respaldo y el chat muestra "cambiado a openrouter".
- `npm test` incluye una prueba con un proveedor falso que devuelve 429 y verifica el
  salto al siguiente.

---

## Prioridad 2 — Equipo de agentes persistente

**Qué falta**: agentes con nombre, instrucciones y workspace propio que sobreviven
reinicios, se envían mensajes y comparten archivos. Hoy solo hay `task` efímero.

**Dónde**:
- `src/db.js`: tablas nuevas
  - `agents (id, name, persona, instructions, workspace, provider, model, created_at, updated_at)`
  - `agent_messages (id, from_agent, to_agent, channel, content, created_at, read_at)`
  - `channels (id, name, created_at)` y `channel_members (channel_id, agent_id)`
- `src/agent.js`: cargar instrucciones del agente desde la tabla; añadir herramienta
  `send_message` (a otro agente o canal) y `list_agents`.
- `src/server.js`: endpoints `/v1/agents` (CRUD), `/v1/channels`, `/v1/channels/:id/messages`.
- `public/`: vista de equipo y canales.

**Aceptación**:
- Crear dos agentes, enviar un mensaje de A a B, reiniciar el servidor y el mensaje
  sigue ahí; B lo ve al arrancar.
- Un agente puede delegar una tarea a otro y recibir la respuesta sin bloquear el chat
  principal.

---

## Prioridad 3 — Rutinas programadas (cron interno)

**Qué falta**: tareas que se ejecutan solas (ej. "informe matinal cada día a las 8:00")
aunque nadie escriba. Hoy el único temporizador es el de recordatorios de agenda y
solo vive mientras el servidor está arriba.

**Dónde**:
- `src/db.js`: tabla `routines (id, name, schedule_cron, prompt, agent_id, enabled, last_run_at, next_run_at, created_at)`.
- Nuevo `src/scheduler.js`: parser cron mínimo (5 campos, sin dependencias), cálculo de
  `next_run_at`, ejecución con `Agent.send`, registro en `events`.
- `src/index.js`: arrancar el scheduler en `serve`/`app`/`telegram`.
- `src/server.js`: `/v1/routines` CRUD y ejecución manual.
- `src/tools.js`: herramientas `routine_add`, `routine_list`, `routine_toggle`.

**Aceptación**:
- Una rutina `*/1 * * * *` se ejecuta cada minuto y deja un evento en `events`.
- Al reiniciar, `next_run_at` se recalcula y no se duplica la ejecución.
- `npm test` prueba el parser cron con casos límite (domingo, día 31, etc.).

---

## Prioridad 4 — Flujos de trabajo con aprobaciones

**Qué falta**: secuencias de pasos (agente → modelo → aprobación → siguiente paso)
reutilizables. Hoy hay permisos por herramienta, pero no workflows.

**Dónde**:
- `src/db.js`: `workflows (id, name, definition_json, created_at)` y
  `workflow_runs (id, workflow_id, status, state_json, started_at, finished_at)`.
- Nuevo `src/workflows.js`: ejecutor de pasos `agent`, `tool`, `approval`, `condition`.
- `src/server.js`: `/v1/workflows`, `/v1/workflows/:id/run`, y reutilizar el sistema de
  aprobaciones existente (`/v1/approvals/`).
- `public/`: editor simple de pasos.

**Aceptación**:
- Un workflow de 3 pasos con una aprobación intermedia se detiene, espera aprobación y
  continúa; el estado queda en `workflow_runs`.
- Si se rechaza la aprobación, el run termina como `rejected` sin ejecutar el resto.

---

## Prioridad 5 — Modo multijugador (personas + agentes en canales)

**Qué falta**: que varias personas (y agentes) compartan canales y proyectos.

**Dónde**:
- `src/db.js`: `users (id, name, token_hash, created_at)`, `channel_members` con
  `member_type` (`user`|`agent`).
- `src/server.js`: autenticación por token por usuario (hoy hay un solo `server.token`),
  autorización por canal.
- `public/`: selector de usuario y canales.

**Aceptación**:
- Dos usuarios con tokens distintos ven el mismo canal y sus mensajes.
- Un usuario sin membresía recibe 403.

---

## Prioridad 6 — Marketplace de skills/plugins

**Qué falta**: instalar skills desde un catálogo, no solo desde `./skills`.

**Dónde**:
- `src/skills.js`: soporte para instalar desde URL o carpeta, con validación de
  `SKILL.md` y lista de permitidos.
- `src/server.js`: `/v1/skills/install`, `/v1/skills/remove`, `/v1/skills/search`.
- `docs/`: formato de un paquete de skill.

**Aceptación**:
- Instalar una skill desde una URL de prueba y verla en `skill_list`.
- Rechazar paquetes sin `SKILL.md` o con rutas `..`.

---

## Prioridad 7 — Apps móviles y extensión de navegador

**Qué falta**: apps nativas iOS/Android y extensión Chrome como las de OpenBot.

**Estado**: ya existe `android/` (WebView + `scripts/build-apk.ps1`) y `public/` (PWA).
Falta:
- Publicar la PWA con manifest e iconos correctos y conexión al servidor por token.
- Extensión Chrome mínima (manifest v3) que abra el chat de Adria en un panel lateral.
- Documentar en `README.md` cómo emparejar el móvil con el servidor.

**Aceptación**:
- La PWA instala en Android y se conecta a `http://<ip>:4141` con token.
- La extensión carga en Chrome sin errores y muestra el chat.

---

## Prioridad 8 — Proveedores adicionales (ACP y locales)

**Qué falta**: además de OpenAI-compatible, hablar con agentes ACP (Goose, Qwen Code)
y con Ollama/LM Studio de forma explícita (hoy Ollama ya funciona como OpenAI-compatible).

**Dónde**:
- `src/llm.js`: adaptador `type: "acp"` que lance el agente por stdio.
- `src/config.js`: ejemplos de proveedores `gemini`, `grok`, `cursor`, `cline`.
- `src/index.js`: `adria doctor` debe mostrar el tipo de proveedor.

**Aceptación**:
- Un proveedor `type: "acp"` configurado responde a un chat mínimo.
- `adria doctor` lista todos los proveedores con su tipo y estado de clave.

---

## Reglas para quien construya

1. Leer el archivo antes de editarlo; cambios mínimos y con el estilo existente.
2. Cero dependencias npm: solo `node:*`.
3. Toda herramienta nueva declara `risk` (`read`, `write`, `exec`, `net`).
4. Acciones destructivas pasan por el motor de permisos.
5. `npm test` en verde antes de dar por terminado.
6. Documentar cambios de comportamiento en `README.md`.
7. Funcionar en Windows y Linux.
8. Nunca escribir secretos en el repo.

## Orden sugerido

1 → 2 → 3 → 4 → 5 → 6 → 7 → 8. Las tres primeras son las que más se notan frente a
OpenBot y no dependen de interfaz.
