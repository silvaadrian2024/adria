# Análisis de agentes: Muse, OpenBot y Grok

Documento de ingeniería inversa que fundamenta el diseño de **Adria**.
Todo lo marcado como *observado* proviene de artefactos instalados en este
equipo; lo marcado como *diseño* es decisión propia.

---

## 1. Método y evidencia

| Artefacto | SHA-256 | Evidencia REA |
| --- | --- | --- |
| `OpenBot/resources/app.asar` (184 MB) | `874bffd155f0f638bf953e94dac7f4d832f81962a29551eada6d019c75e6a90d` | `ev_1e72a82a1d6e7afe5dde20fa74013017aded4937d68b2bb302da5b19599dc1af` |
| Análisis JS de entrada (`out/main/start.js`, `agent-database-host.js`) | mismo asar | `ev_628d55e5ec813777ee6842ba733216651fd80d2a7a2ff57079d800653deb56be` |
| `@muse-code/sdk` 1.4.12 | extraído del asar | inventario asar |

Herramientas usadas: REA (`open_binary`, `inspect_artifact`,
`analyze_javascript_application`), lectura del índice ASAR y del bundle
`out/main/index.js`, y documentación instalada de Grok en `~/.grok`.

**Límites del método**

- El asar se analizó por inventario completo (8.042 archivos) y por selección
  de fuentes; las relaciones a través de los 7.277 archivos no seleccionados
  quedan desconocidas.
- El bundle `index.js` (24 MB) se inspeccionó por búsqueda de cadenas; no se
  ejecutó la aplicación.
- Muse **no está instalado** como aplicación independiente: se encontró como
  dependencia `@muse-code/sdk` dentro de OpenBot.
- No se observó comportamiento en tiempo de ejecución; todo es estático.

---

## 2. OpenBot 0.88.0

**Qué es (observado):** workspace de escritorio multi-agente, Electron.

- `package.json`: `"description": "A local-first multi-agent desktop workspace
  for Codex, Claude, and Grok."`, autor Norbert Bodziony, licencia
  PolyForm-Noncommercial.
- Punto de entrada `out/main/start.js`; núcleo en `out/main/index.js`.
- Dependencias clave: `@anthropic-ai/claude-agent-sdk`,
  `@agentclientprotocol/sdk`, `@modelcontextprotocol/sdk`, `@muse-code/sdk`,
  `@lydell/node-pty`, `electron-updater`, `koffi`, `imapflow`.

**Capacidades observadas** (conteo de apariciones en el bundle):

| Término | Apariciones |
| --- | --- |
| `acp` | 907 |
| `permission` | 1.033 |
| `skills` | 1.018 |
| `subagent` | 788 |
| `mcpServers` | 263 |
| `muse` | 236 |
| `checkpoint` | 51 |
| `worktree` | 10 |
| `sandbox` | 140 |

**Arquitectura inferida:** Electron main orquesta "providers" externos. Cada
proveedor se resuelve como CLI nativa (`resolveNativeCli("muse", …)`,
`codex`, `claude`, `grok`) y se conecta por ACP/MSP. La app aporta la capa de
producto: UI, terminal PTY, navegador, base de datos de agentes, permisos,
skills, subagentes, checkpoints y worktrees.

**Lección para Adria:** separar el *harness* (UI, sesiones, permisos) del
*cerebro* (CLI/SDK del modelo). El proveedor es reemplazable.

---

## 3. Muse Code — protocolo MSP

**Qué es (observado):** `@muse-code/sdk` 1.4.12, "TypeScript SDK for the Muse
Session Protocol (MSP): connect to a Muse Code session, drive turns, and fold
the event stream. Zero runtime dependencies."

**Contrato del protocolo (observado en `dist/src`):**

- Transporte: proceso hijo `muse serve` por **stdio**, mensajes **NDJSON**
  (una línea = un JSON-RPC).
- Handshake: `initialize` → validación de *schema fingerprint* →
  notificación `initialized`.
- Turnos: `turn/start` con `sendUserTurn`; el cliente consume un stream de
  `item/delta` y `item/completed` ("fold").
- Aprobaciones: `approval/request` con `approvalId`, `availableChoices` y
  respuesta `approval/decide` idempotente.
- Ciclo de vida: sesión con **lease** (exit code 4 = `leaseUnavailable`),
  códigos de salida tipificados (`2` uso, `3` config, `4` lease, `5` superficie
  no disponible).
- Cierre ordenado: EOF → ventana de drenaje (30 s) → SIGTERM → 2 s → SIGKILL.

**Lección para Adria:** modelar el turno como una secuencia de eventos
(`thinking → tool → final`) y hacer explícita la aprobación de herramientas.
Adria implementa ese ciclo en proceso, sin RPC, pero con la misma semántica.

---

## 4. Grok CLI

**Qué es (observado en `~/.grok`):** harness de terminal ("A terminal-based AI
coding assistant and agentic harness") con TUI, modo headless y **Agent Client
Protocol**.

**Superficie de producto observada** (guía instalada y estructura):

- `AGENTS.md` como reglas por proyecto.
- **Skills** en `SKILL.md` (`~/.grok/skills`).
- **Agent Profiles** y **Subagentes** con roles/personas
  (`~/.grok/bundled/{agents,personas,roles,workflows}`).
- **Plugins**, **hooks**, **MCP servers** (globales y por proyecto).
- **Memoria** persistente, **sandbox**, **plan mode**, **background tasks**.
- Sesiones nombradas, dashboard, monitoreo de uso, status line.
- Modelos personalizados (BYOK, Ollama, endpoints OpenAI).

**Lección para Adria:** la ergonomía importa: `AGENTS.md` + skills + subagentes
+ memoria son lo que convierte un chatbot en un agente útil. Adria adopta esos
cuatro, más MCP.

---

## 5. Patrón común

Los tres coinciden en el mismo esqueleto:

1. **Loop** percibir → decidir → actuar → observar.
2. **Herramientas** con esquema JSON y nivel de riesgo.
3. **Permisos** consultivos o automáticos según modo.
4. **Sesiones** persistentes con historial y reanudación.
5. **Contexto** enriquecido: reglas del proyecto, skills, memoria.
6. **Extensiones**: MCP y subagentes para no inflar el contexto principal.

---

## 6. Qué implementa Adria

| Pieza | Inspiración | Implementación |
| --- | --- | --- |
| Loop con tool-calling | los tres | `src/agent.js` |
| Eventos de turno | MSP de Muse | `thinking/tool_start/tool_end/final` |
| Aprobaciones | Muse + OpenBot | `permissionDecision()` + callback `approve` |
| Sesiones | OpenBot/Grok | SQLite `src/db.js` |
| Skills | Grok | `skills/<nombre>/SKILL.md` |
| AGENTS.md | Grok | inyectado en el system prompt |
| MCP stdio | OpenBot/Grok | `src/mcp.js` (JSON-RPC por línea) |
| Subagentes | OpenBot/Grok | herramienta `task`, contexto aislado |
| Multi-proveedor | OpenBot | cliente único compatible OpenAI |
| API | — | `node:http` + SSE |
| Cero dependencias | Muse SDK | solo módulos nativos |

**Diferencias deliberadas**

- Sin Electron: la app de escritorio usa Chromium en modo `--app` sobre un
  servidor local; no hay bundle de 184 MB ni `npm install`.
- Sin sandbox del SO: el control es por permisos y confinamiento de rutas.
- Sin ACP/MSP servidor: Adria es el harness, no un proveedor para otros.
- Sin navegador automatizado ni PTY interactivo (por ahora); la app incluye un
  terminal de comandos y un explorador/editor de archivos.

---

## 6.5 Automatización de navegador en OpenBot (REA)

Evidencia adicional: `ev_cf25bdb9946882956fa7d2124acdf2b0c823356c52c4f8f7eff624f7da559d28`
(`out/preload/browserPage.cjs`, 11.358 bytes, 1.705 nodos AST) y conteo de
cadenas del bundle `out/main/index.js`.

**Observado**

- El preload de páginas aplica parches de *stealth*: reemplaza
  `chrome.loadTimes/csi/app`, falsea el renderer WebGL cuando es SwiftShader
  (`getParameter`, vendor `37445` / renderer `37446`), rechaza diálogos de
  passkey (mac/linux), silencia `window.print` y la app badge, y enmascara
  `Function.prototype.toString` para que parezca código nativo.
- El bundle principal usa **CDP** de forma intensiva: `CDP` (130 apariciones),
  `Input.dispatchMouseEvent` (21), `Runtime.evaluate` (22),
  `setWindowOpenHandler` (17).
- Vocabulario de acciones/eventos del navegador: `navigate`, `click`, `dblclick`,
  `evaluate`, `scroll`, `screenshot`, `snapshot`, `browser_tab`; eventos
  `tab_closed`, `stale_snapshot`, `screenshot_out_file`, `return_snapshot`.

**Inferido**

- OpenBot incrusta un Chromium real (Electron) y lo controla por CDP por
  pestaña; el modelo trabaja con *snapshots* de elementos y refs, y las capturas
  se guardan como archivos del workspace. Los parches de fingerprint buscan que
  la página no detecte automatización.

**Cómo lo implementa Adria (`src/browser.js`)**

- Lanza Edge/Chrome con `--remote-debugging-port` y perfil propio en
  `data/browser-profile` (headless o visible).
- Habla CDP por WebSocket nativo de Node 24 (sin dependencias).
- Herramientas: `browser_navigate`, `browser_snapshot` (refs numeradas),
  `browser_click` (mouse real por CDP), `browser_type`, `browser_scroll`,
  `browser_screenshot`, `browser_read`, `browser_eval`, `browser_tabs`,
  `browser_back`, `browser_close`.
- Diferencias deliberadas: no falsifica fingerprints ni oculta automatización;
  el navegador corre como proceso externo, no incrustado en la UI.

---

## 7. Preguntas abiertas

- ¿Qué tools expone exactamente cada provider de OpenBot en runtime? Solo se
  observó la superficie estática del bundle.
- ¿Qué algoritmo de compactación de contexto usa OpenBot? No se recuperó.
- El fingerprint de esquema de Muse no se verificó contra un host vivo.
- El comportamiento de Grok con MCP remoto (HTTP/SSE) no se inspeccionó; Adria
  solo implementa stdio.

Estas incógnitas no bloquean a Adria: su diseño no depende de ellas.

---

## 8. Reproducir

```powershell
# Inventario del asar (REA)
open_binary  C:\Users\silva\AppData\Local\Programs\OpenBot\resources\app.asar
inspect_artifact detail=summary

# Análisis de fuentes seleccionadas
analyze_javascript_application input_path=<asar> `
  source_paths=["out/main/start.js","out/main/agent-database-host.js"] detail=summary

# SDK de Muse (extraído)
Get-ChildItem $env:TEMP\muse_sdk -Recurse -Filter *.js

# Documentación de Grok
Get-Content "$env:USERPROFILE\.grok\README.md"
```
