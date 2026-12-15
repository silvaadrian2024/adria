# Prompt para el agente que construye Adria

Copia todo lo que está entre las líneas `---` y `---` y pásaselo a tu agente.

---

Eres un ingeniero de software trabajando en el repositorio **Adria** (agente de IA local
en JavaScript ESM para Node 24+, sin dependencias npm). Tu tarea es implementar las
brechas que faltan frente a OpenBot, en el orden indicado.

## Reglas del proyecto (obligatorias)

1. Antes de tocar un archivo, léelo completo.
2. Cero dependencias npm: usa solo módulos `node:*`.
3. No hay paso de build: se ejecuta con `node src/index.js`.
4. Todo cambio debe funcionar en Windows y Linux.
5. Nunca escribas secretos en el repo; las claves van en `.env` (ignorado).
6. Toda herramienta nueva declara `risk` correctamente: `read`, `write`, `exec` o `net`.
7. Cualquier acción destructiva pasa por el motor de permisos (`src/agent.js`,
   `permissionDecision`).
8. Mantén el estilo existente: ESM, nombres en inglés, mensajes al usuario en español.
9. Ejecuta `npm test` antes de dar por terminado un cambio; debe quedar en verde.
10. Documenta cambios de comportamiento en `README.md`.

## Estructura relevante

- `src/index.js` — entrada y comandos (`serve`, `app`, `telegram`, `doctor`, `sessions`, `skills`).
- `src/config.js` — configuración y proveedores (`DEFAULTS`, `loadConfig`, `resolveProvider`).
- `src/llm.js` — cliente compatible OpenAI (`LlmClient`, reintentos, `chat`, `ping`).
- `src/agent.js` — loop del agente, permisos, subagente `task`.
- `src/tools.js` — herramientas (fs, shell, red, memoria, todos, agenda, redes, navegador, skills).
- `src/db.js` — SQLite (`sessions`, `messages`, `events`, `memory`, `todos`, `agenda`, `social_posts`).
- `src/server.js` — API HTTP + SSE + PTY + agenda/redes; `setInterval` de 30 s para recordatorios.
- `src/telegram.js` — canal Telegram con aprobaciones.
- `src/personas.js` — personas Adria, Nova, Forge, Pulse.
- `src/skills.js` — cargador de `SKILL.md`.
- `src/mcp.js` — cliente MCP por stdio.
- `public/` — PWA de escritorio.
- `android/` — APK WebView.
- `tests/adria.test.js` — pruebas con `node --test`.

## Tareas (en este orden)

### Tarea 1 — Multi-proveedor con failover

- En `src/config.js`: añade `providers.<name>.fallback` (array de nombres) o
  `defaultProviderChain` (array). Mantén compatibilidad con la config actual.
- En `src/llm.js`: `LlmClient` debe aceptar una lista de proveedores y reintentar con el
  siguiente ante `429`, `401/403` por cuota, `5xx` o error de red. Emite un evento
  `provider_switch` con `{from, to, reason}`.
- En `src/agent.js`: al cambiar, actualiza `this.llm` y registra el cambio en el historial
  como nota de sistema visible en el chat.
- En `src/server.js`: expón el cambio por SSE y en `/v1/info`.

**Aceptación**: con `DEEPSEEK_API_KEY` inválida y `OPENROUTER_API_KEY` válida, una sesión
responde usando el respaldo y el chat muestra "cambiado a openrouter". Añade una prueba
con un proveedor falso que devuelve 429 y verifica el salto.

### Tarea 2 — Equipo de agentes persistente

- En `src/db.js`: tablas
  - `agents (id, name, persona, instructions, workspace, provider, model, created_at, updated_at)`
  - `agent_messages (id, from_agent, to_agent, channel, content, created_at, read_at)`
  - `channels (id, name, created_at)` y `channel_members (channel_id, agent_id)`
- En `src/agent.js`: carga instrucciones del agente desde la tabla; añade herramientas
  `send_message` (a otro agente o canal) y `list_agents`.
- En `src/server.js`: endpoints `/v1/agents` (CRUD), `/v1/channels`,
  `/v1/channels/:id/messages`.
- En `public/`: vista de equipo y canales.

**Aceptación**: crear dos agentes, enviar un mensaje de A a B, reiniciar el servidor y el
mensaje sigue ahí; B lo ve al arrancar. Un agente puede delegar una tarea a otro y recibir
la respuesta sin bloquear el chat principal.

### Tarea 3 — Rutinas programadas (cron interno)

- En `src/db.js`: tabla
  `routines (id, name, schedule_cron, prompt, agent_id, enabled, last_run_at, next_run_at, created_at)`.
- Nuevo `src/scheduler.js`: parser cron mínimo (5 campos, sin dependencias), cálculo de
  `next_run_at`, ejecución con `Agent.send`, registro en `events`.
- En `src/index.js`: arranca el scheduler en `serve`/`app`/`telegram`.
- En `src/server.js`: `/v1/routines` CRUD y ejecución manual.
- En `src/tools.js`: herramientas `routine_add`, `routine_list`, `routine_toggle`.

**Aceptación**: una rutina `*/1 * * * *` se ejecuta cada minuto y deja un evento en
`events`. Al reiniciar, `next_run_at` se recalcula y no se duplica la ejecución. Prueba el
parser cron con casos límite (domingo, día 31, etc.).

### Tarea 4 — Flujos de trabajo con aprobaciones

- En `src/db.js`: `workflows (id, name, definition_json, created_at)` y
  `workflow_runs (id, workflow_id, status, state_json, started_at, finished_at)`.
- Nuevo `src/workflows.js`: ejecutor de pasos `agent`, `tool`, `approval`, `condition`.
- En `src/server.js`: `/v1/workflows`, `/v1/workflows/:id/run`, reutilizando el sistema de
  aprobaciones existente (`/v1/approvals/`).
- En `public/`: editor simple de pasos.

**Aceptación**: un workflow de 3 pasos con una aprobación intermedia se detiene, espera
aprobación y continúa; el estado queda en `workflow_runs`. Si se rechaza la aprobación, el
run termina como `rejected` sin ejecutar el resto.

### Tarea 5 — Modo multijugador

- En `src/db.js`: `users (id, name, token_hash, created_at)`, `channel_members` con
  `member_type` (`user`|`agent`).
- En `src/server.js`: autenticación por token por usuario (hoy hay un solo `server.token`),
  autorización por canal.
- En `public/`: selector de usuario y canales.

**Aceptación**: dos usuarios con tokens distintos ven el mismo canal y sus mensajes. Un
usuario sin membresía recibe 403.

### Tarea 6 — Marketplace de skills

- En `src/skills.js`: instalar desde URL o carpeta, con validación de `SKILL.md` y lista de
  permitidos.
- En `src/server.js`: `/v1/skills/install`, `/v1/skills/remove`, `/v1/skills/search`.
- En `docs/`: formato de un paquete de skill.

**Aceptación**: instalar una skill desde una URL de prueba y verla en `skill_list`.
Rechazar paquetes sin `SKILL.md` o con rutas `..`.

### Tarea 7 — Apps móviles y extensión de navegador

- Publica la PWA con manifest e iconos correctos y conexión al servidor por token.
- Extensión Chrome mínima (manifest v3) que abra el chat de Adria en un panel lateral.
- Documenta en `README.md` cómo emparejar el móvil con el servidor.

**Aceptación**: la PWA instala en Android y se conecta a `http://<ip>:4141` con token. La
extensión carga en Chrome sin errores y muestra el chat.

### Tarea 8 — Proveedores adicionales (ACP y locales)

- En `src/llm.js`: adaptador `type: "acp"` que lance el agente por stdio.
- En `src/config.js`: ejemplos de proveedores `gemini`, `grok`, `cursor`, `cline`.
- En `src/index.js`: `adria doctor` debe mostrar el tipo de proveedor.

**Aceptación**: un proveedor `type: "acp"` configurado responde a un chat mínimo.
`adria doctor` lista todos los proveedores con su tipo y estado de clave.

## Entrega

Al terminar cada tarea:
1. Resume los archivos tocados y por qué.
2. Indica cómo probarlo manualmente.
3. Confirma que `npm test` pasa.
4. Si algo queda pendiente o ambiguo, dilo explícitamente.

No avances a la siguiente tarea sin que la anterior pase sus pruebas.

---
