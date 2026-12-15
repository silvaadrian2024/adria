# Adria

Agente de IA local, multi-proveedor y **sin dependencias**, construido sobre la
misma arquitectura que Muse Code, OpenBot y Grok CLI: *loop de agente +
herramientas + permisos + sesiones + skills + MCP + subagentes*.

Corre con **Node 24** usando solo módulos nativos (`node:sqlite`, `node:http`,
`node:child_process`). No hay `npm install`, no hay build y no hay telemetría.

---

## Índice

- [Qué sabe hacer](#qué-sabe-hacer)
- [Requisitos](#requisitos)
- [Inicio rápido](#inicio-rápido)
- [Comandos](#comandos)
- [Configuración](#configuración)
- [Proveedores](#proveedores)
- [Permisos](#permisos)
- [Herramientas](#herramientas)
- [Skills](#skills)
- [MCP](#mcp)
- [Subagentes](#subagentes)
- [API HTTP](#api-http)
- [Memoria y sesiones](#memoria-y-sesiones)
- [Operación 24/7 en Windows](#operación-247-en-windows)
- [Seguridad](#seguridad)
- [Arquitectura](#arquitectura)
- [Comparación con Muse / OpenBot / Grok](#comparación-con-muse--openbot--grok)
- [Pruebas](#pruebas)

---

## Qué sabe hacer

- Conversar y **ejecutar tareas reales**: leer/escribir archivos, buscar,
  ejecutar comandos, descargar URLs.
- **Workspace de código**: editor con resaltado, pestañas, quick-open y paleta
  de comandos al estilo OpenCode.
- **Agenda personal** con recordatorios y notificaciones.
- **Redes sociales**: borradores, programación y seguimiento (sin publicar sin
  tu aprobación).
- **Personas**: Adria, Nova (investigación), Forge (código) y Pulse
  (agenda/redes), cada una con su avatar e icono.
- **Telegram**: habla con Adria desde el móvil, con aprobaciones por botones.
- **Navegador automático (CDP)**: navega, lee, hace clic real, escribe,
  captura pantallas y maneja pestañas como OpenBot.
- **Publicación real**: Facebook, Instagram, WhatsApp, X o webhook con tus
  credenciales; sin ellas, borradores y avisos.
- **Android/PWA**: instala la app en el teléfono y conéctala por Tailscale.
- **Sesiones persistentes** en SQLite: retoma cualquier conversación.
- **Memoria a largo plazo** que se inyecta automáticamente en el prompt.
- **Permisos por modo** (`readonly`, `ask`, `auto`, `full`) para que nada
  destructivo ocurra sin control.
- **Skills**: procedimientos reutilizables en `SKILL.md`, cargables bajo demanda.
- **MCP**: conecta servidores Model Context Protocol por stdio y expone sus
  herramientas al modelo.
- **Subagentes**: delega subtareas con contexto aislado (`task`).
- **Multi-proveedor**: DeepSeek, OpenAI, OpenRouter, Ollama o cualquier API
  compatible con OpenAI.
- **API HTTP + SSE** para usarlo desde el móvil, otra app o Tailscale.
- **Sin dependencias**: auditable y ligero.

---

## Requisitos

- Node.js **>= 22.5** (recomendado 24, que incluye `node:sqlite` estable).
- Una clave de API de un proveedor, o Ollama local.

Comprueba la versión:

```powershell
node -v
```

---

## Inicio rápido

```powershell
cd D:\ADRIA

# 1) Configura tu clave (una vez)
Copy-Item .env.example .env
notepad .env          # pega DEEPSEEK_API_KEY=...

# 2) Diagnóstico
node src/index.js doctor

# 3) Elige cómo usarlo
node src/index.js app             # app de escritorio (ventana propia)
node src/index.js                 # REPL en terminal
node src/index.js "una tarea"     # un solo turno
node src/index.js serve           # solo API + UI en el navegador
```

También hay dos accesos directos **Adria** y **Adria Terminal** en el escritorio
(`scripts\create-shortcut.ps1`). *Adria* arranca el servidor oculto y abre la
ventana tipo app; *Adria Terminal* abre una consola con el agente interactivo.
Para detener el servidor: `powershell -File scripts\stop.ps1`.

> Si ya usaste el proyecto `agente-cerebro-legacy`, Adria reutiliza
> `DEEPSEEK_API_KEY` de su `.env` (solo lee claves de credenciales; nunca las
> imprime ni las copia).

### Usarlo como comando global

Añade `D:\ADRIA\scripts` al `PATH` del usuario y podrás escribir `adria` desde
cualquier carpeta:

```powershell
[Environment]::SetEnvironmentVariable(
  "Path",
  [Environment]::GetEnvironmentVariable("Path", "User") + ";D:\ADRIA\scripts",
  "User")
```

Al ejecutarlo desde otra carpeta, esa carpeta pasa a ser el `workspace`. Para
tener credenciales globales, crea `%USERPROFILE%\.adria\.env` con tus claves.

---

## Comandos

```
adria                       REPL interactivo
adria app                   App de escritorio (ventana propia)
adria "tu pregunta"         un solo turno
adria serve                 API + UI (sin abrir ventana)
adria telegram              Bot de Telegram de Adria
adria doctor                diagnóstico de config y proveedores
adria sessions              lista sesiones
adria skills                lista skills

Opciones:
  --provider <nombre>       deepseek | openai | ollama | openrouter
  --model <nombre>          sobrescribe el modelo
  --mode <modo>             readonly | ask | auto | full
  --session <id>            reanuda una sesión
  --yes                     equivale a --mode full
```

Dentro del REPL:

| Comando | Acción |
| --- | --- |
| `/help` | Ayuda |
| `/new` | Sesión nueva |
| `/sessions` `/resume <id\|#>` | Ver / retomar sesiones |
| `/provider [nombre]` `/model [nombre]` | Cambiar proveedor/modelo |
| `/mode [modo]` | Cambiar permisos en caliente |
| `/skills` `/skill <nombre>` | Ver skills |
| `/memory [texto]` `/remember <texto>` | Consultar / guardar memoria |
| `/todo` | Tareas de la sesión |
| `/status` `/doctor` `/clear` `/exit` | Estado y utilidades |

---

## Configuración

Adria funciona con valores por defecto. Para personalizar:

```powershell
Copy-Item adria.config.example.json adria.config.json
```

Claves principales:

| Clave | Descripción |
| --- | --- |
| `workspace` | Raíz donde el agente puede operar. |
| `defaultProvider` | Proveedor inicial. |
| `providers` | Mapa de proveedores (URL, modelo, variable de clave). |
| `permissions.mode` | `readonly` / `ask` / `auto` / `full`. |
| `permissions.allowOutsideWorkspace` | Permitir rutas fuera del workspace. |
| `limits.maxSteps` | Máximo de iteraciones del loop por turno. |
| `limits.maxHistory` | Mensajes que se conservan en contexto. |
| `server` | `host`, `port`, `token`. |
| `skills.dirs` | Carpetas de skills. |
| `mcp.servers` | Servidores MCP por stdio. |
| `memory` | Activar/inyectar memoria. |

Variables de entorno útiles: `ADRIA_PROVIDER`, `ADRIA_MODEL`, `ADRIA_PORT`,
`ADRIA_HOST`, `ADRIA_TOKEN`.

---

## Proveedores

Todos usan el protocolo compatible con OpenAI, así que cambiar de cerebro es
una línea de configuración.

| Proveedor | Base URL | Variable |
| --- | --- | --- |
| `deepseek` | `https://api.deepseek.com/v1` | `DEEPSEEK_API_KEY` |
| `openai` | `https://api.openai.com/v1` | `OPENAI_API_KEY` |
| `openrouter` | `https://openrouter.ai/api/v1` | `OPENROUTER_API_KEY` |
| `ollama` | `http://127.0.0.1:11434/v1` | *(sin clave)* |

Para añadir otro compatible (Groq, LM Studio, vLLM…), agrega un bloque en
`providers` con `baseUrl`, `model` y `apiKeyEnv`.

---

## Permisos

| Riesgo \ Modo | `readonly` | `ask` | `auto` | `full` |
| --- | --- | --- | --- | --- |
| `read` | ✅ | ✅ | ✅ | ✅ |
| `write` | ⛔ | ❓ | ✅ | ✅ |
| `exec` | ⛔ | ❓ | ❓ | ✅ |
| `net` | ⛔ | ❓ | ❓ | ✅ |

- ✅ permitido · ❓ pide confirmación · ⛔ bloqueado
- En la API HTTP no hay humano: lo que requiera confirmación se **deniega**.
- Recomendado: `ask` para trabajo diario, `auto` para tareas de código,
  `full` solo en entornos desechables.

---

## Herramientas

| Herramienta | Riesgo | Uso |
| --- | --- | --- |
| `read_file` | read | Leer con números de línea |
| `write_file` | write | Crear/reemplazar archivo |
| `edit_file` | write | Reemplazo exacto (falla si es ambiguo) |
| `list_dir` | read | Listar carpeta |
| `glob` | read | Buscar por patrón |
| `grep` | read | Buscar texto/regex |
| `run_shell` | exec | Comando con timeout |
| `fetch_url` | net | Descargar URL |
| `memory_save` / `memory_search` | write/read | Memoria durable |
| `todo_write` | write | Plan de tareas |
| `skill_list` / `skill_load` | read | Cargar skills |
| `task` | exec | Lanzar subagente |
| `mcp__<servidor>__<tool>` | exec | Herramientas MCP |

---

## Skills

Una skill es una carpeta con `SKILL.md`:

```
skills/
  revision-codigo/
    SKILL.md
```

```markdown
---
name: revision-codigo
description: Revisa código buscando bugs y seguridad.
---

# Pasos
1. ...
```

Adria muestra el índice en el prompt y el modelo carga el cuerpo con
`skill_load` cuando lo necesita. Añade tus propias carpetas en `skills.dirs`.

---

## MCP

Ejemplo con el servidor de sistema de archivos:

```json
{
  "mcp": {
    "servers": {
      "fs": {
        "command": "npx",
        "args": ["-y", "@modelcontextprotocol/server-filesystem", "D:\\ADRIA"]
      }
    }
  }
}
```

Al arrancar, Adria hace `initialize → tools/list` y expone cada tool como
`mcp__fs__<nombre>`. Si un servidor falla, se avisa y el resto sigue.

---

## Subagentes

El modelo puede llamar `task` con una instrucción autocontenida. Adria crea un
agente hijo con contexto limpio, sus propias herramientas y sin memoria de la
conversación padre; devuelve solo el resultado. Así se evita llenar el contexto
principal con exploraciones largas.

---

## App de escritorio

`adria app` (o el acceso directo del escritorio) abre una **ventana propia**
—sin barra de navegador— con un workspace tipo OpenBot:

- **Agentes**: lista de sesiones con historial; crea, retoma y elimina.
- **Chat**: timeline en vivo con tarjetas de herramientas plegables y
  **aprobaciones con botones** (Permitir / Rechazar).
- **Inspector**: explorador y editor de archivos, tareas, memoria, skills y
  ajustes.
- **Terminal**: ejecuta comandos en el workspace desde la propia app.
- **Selector de cerebro**: proveedor, modelo y modo de permisos en caliente.

La ventana es Chromium en modo `--app` (Edge o Chrome). El servidor escucha solo
en `127.0.0.1` y exige un token local que se guarda en `data/.ui-token`.

Para abrirla sin acceso directo:

```powershell
node src/index.js app
```

---

## Workspace de código

El botón `</>` del rail abre un editor tipo OpenCode:

- Árbol de archivos con carpetas expandibles.
- Pestañas múltiples, indicador de cambios sin guardar (`Ctrl+S`).
- Resaltado de sintaxis para JS/TS/JSON/HTML/CSS/MD/Python/PowerShell/SQL…
- `Ctrl+P` búsqueda rápida de archivos; `Ctrl+Shift+P` paleta de comandos.
- Estado de git (rama y cambios), si el workspace es un repo.
- **Preguntar a Adria**: envía el archivo o la selección al chat.
- Los diffs de `write_file`/`edit_file` se muestran en la tarjeta de la
  herramienta y en la aprobación.

Comandos de la paleta: nueva conversación, exportar chat a Markdown, terminal,
agenda, redes, memoria, skills y ajustes.

---

## Personas

Cada agente nuevo elige una persona con identidad e icono propios:

| Persona | Especialidad |
| --- | --- |
| **Adria** | Asistente general, coordina a las demás. |
| **Nova** | Investigación y análisis con verificación. |
| **Forge** | Código, tests y decisiones técnicas. |
| **Pulse** | Agenda personal y redes sociales. |

El avatar de Adria es vectorial (`public/avatar.svg` → `avatar.png`); los iconos
de personas se definen en `src/personas.js` y en la UI. Puedes añadir nuevas
personas editando ese archivo (id, nombre, color, icono SVG y prompt).

---

## Agenda y redes

**Agenda** (`/agenda`): eventos con notas, recordatorios y notificaciones.
El agente puede crearlos con `agenda_add`, consultarlos con `agenda_list` y
cerrarlos con `agenda_done`. Los recordatorios se envían a la app (y a Telegram
si está activo).

**Redes** (`/redes`): borradores y publicaciones programadas para Instagram,
Facebook, X, TikTok, LinkedIn, YouTube y WhatsApp. El agente usa `social_draft`
y `social_list`.

> Importante: Adria **no publica automáticamente** en las redes. Programa,
> redacta y te avisa; tú publicas y luego marcas «Ya publicado». Integrar las
> APIs oficiales requiere credenciales de cada plataforma.

---

## Android (PWA)

La misma UI es una PWA instalable:

1. En la PC, deja Adria corriendo (`adria serve`).
2. Exponla en tu tailnet:
   `tailscale serve --bg --yes --https=8443 http://127.0.0.1:4141`
3. En el teléfono abre `https://TU-MAQUINA.tailXXXX.ts.net:8443`.
4. Menú del navegador → **Añadir a pantalla de inicio**.

Queda con icono propio, pantalla completa y service worker (shell offline). La
app funcionará mientras el servidor esté encendido y Tailscale conectado.

### APK nativa

También hay una **APK WebView firmada**: `dist/Adria.apk` (20 KB, Android 7+),
con la URL de Tailscale precargada. Se compila sin Gradle usando solo Android
SDK + JDK:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\build-apk.ps1
```

El proyecto Android está en `android/` (Java + WebView, configuración de URL
en el primer arranque, botón atrás y tema oscuro). La APK se puede enviar por
Telegram o copiar al teléfono e instalar permitiendo «apps desconocidas».

---

## Telegram

Adria puede vivir en tu Telegram con su **propio bot**, aprobaciones por botones
y comandos:

1. En Telegram, abre **@BotFather** → `/newbot` → elige nombre y usuario.
2. Copia el token y pégalo en `D:\ADRIA\.env`:
   ```
   TELEGRAM_ADRIA_TOKEN=123456:ABC...
   ```
3. Escribe una vez a tu bot nuevo (cualquier mensaje).
4. Arranca:
   ```powershell
   node src/index.js telegram
   ```
   La consola muestra `Código de emparejamiento: 123456`.
5. Envía al bot `/pair 123456`. Queda autorizado y guardado en
   `data/telegram-chats.json` (no hace falta tocar `.env` otra vez).

Comandos: `/new [persona]`, `/sessions`, `/resume`, `/mode`, `/status`,
`/agenda`, `/redes`, `/cancel`, `/help`. Las acciones sensibles llegan como
botones **Permitir / Rechazar**.

> No uses el token de otro bot que ya esté haciendo long polling: Telegram solo
> permite un consumidor por bot. Para tener Adria en un bot existente, detén ese
> servicio primero.

---

## Navegador automático

Adria controla Edge/Chrome por **Chrome DevTools Protocol** (sin dependencias).
El agente lo usa con estas herramientas:

| Herramienta | Qué hace |
| --- | --- |
| `browser_navigate` | Abre una URL y devuelve título, URL y texto. |
| `browser_snapshot` | Lista elementos interactivos numerados `[ref]`. |
| `browser_click` | Clic real (mouse CDP) por ref, selector o texto. |
| `browser_type` | Escribe en un campo y opcionalmente pulsa Enter. |
| `browser_scroll` | Desplaza o va al inicio/final. |
| `browser_screenshot` | Guarda una captura en `browser-shots/`. |
| `browser_read` | Lee el texto visible. |
| `browser_eval` | Ejecuta JS en la página (pide permiso). |
| `browser_tabs` | Lista, abre, activa y cierra pestañas. |
| `browser_back` / `browser_close` | Historial y cerrar pestaña. |

Configuración (`adria.config.json`):

```json
{ "browser": { "enabled": true, "headless": true, "executable": null } }
```

Pon `headless: false` para ver la ventana del navegador mientras trabaja.

---

## Publicación real en redes

Sin credenciales, Adria solo redacta y programa. Para publicar de verdad añade
las cuentas en `adria.config.json`:

```json
{
  "social": {
    "accounts": {
      "facebook": { "pageId": "…", "accessToken": "…" },
      "instagram": { "igUserId": "…", "accessToken": "…" },
      "whatsapp": { "phoneNumberId": "…", "to": "52…", "accessToken": "…" },
      "x": { "apiKey": "…", "apiSecret": "…", "accessToken": "…", "accessTokenSecret": "…" },
      "webhook": { "url": "https://tu-servidor/hook", "secret": "opcional" }
    }
  }
}
```

- **Facebook**: publica en el muro de la página.
- **Instagram**: requiere `media` con URL pública de imagen.
- **WhatsApp**: envía el texto al número indicado vía Cloud API.
- **X**: firma OAuth 1.0a con `node:crypto`.
- **Webhook**: cualquier canal no soportado se envía como JSON.

Desde la UI usa **Publicar**; el agente usa `social_publish` (con aprobación).
TikTok/LinkedIn/YouTube pueden publicar a través de un webhook propio o de un
servicio de automatización.

---

## API HTTP

```powershell
node src/index.js serve
```

| Método | Ruta | Descripción |
| --- | --- | --- |
| GET | `/health` | Estado |
| GET | `/v1/info` | Proveedor, modelo, skills, tools MCP |
| POST | `/v1/chat` | `{message, sessionId?, mode?, provider?}` |
| POST | `/v1/chat/stream` | Igual, respuesta SSE |
| GET | `/v1/sessions` | Sesiones |
| GET | `/v1/sessions/:id` | Mensajes y todos |
| DELETE | `/v1/sessions/:id` | Borrar sesión |
| GET | `/v1/memory?q=` | Buscar memoria |
| POST | `/v1/memory` | `{text, tags?}` |
| GET | `/v1/skills` | Skills |

Ejemplo:

```powershell
$tok = Get-Content .\data\.ui-token -Raw
curl.exe -X POST http://127.0.0.1:4141/v1/chat `
  -H "content-type: application/json" `
  -H "x-adria-token: $tok" `
  -d '{\"message\":\"hola\"}'
```

Todas las rutas `/v1/*` requieren el token (`x-adria-token` o
`Authorization: Bearer`). También puedes fijarlo tú con `ADRIA_TOKEN=secreto`.

---

## Memoria y sesiones

- Base de datos: `data/adria.db` (SQLite, WAL).
- Tablas: `sessions`, `messages`, `events`, `memory`, `todos`.
- La memoria se busca con el texto del usuario y se inyecta (top 4 por defecto).
- `adria sessions` y `/sessions` muestran el historial.

---

## Operación 24/7 en Windows

### Opción A — tarea programada (sin sesión iniciada)

```powershell
# Consola elevada
powershell -ExecutionPolicy Bypass -File .\scripts\install-task.ps1
```

### Opción B — PM2

```powershell
npm i -g pm2
pm2 start src/index.js --name adria -- serve
pm2 save
pm2-startup install
```

### Exponerlo en tu tailnet

```powershell
tailscale serve --bg --yes --https=8443 http://127.0.0.1:4141
```

No ejecutes `tailscale serve reset` si compartes el puerto 443 con otros
servicios.

---

## Seguridad

- La API escucha en `127.0.0.1` por defecto.
- Usa `ADRIA_TOKEN` si la expones fuera de localhost.
- El agente solo opera dentro de `workspace` salvo que lo autorices.
- Las claves viven en `.env` (ignorado por git) y nunca se imprimen.
- `ask`/`auto` evitan ejecuciones silenciosas; la API deniega lo riesgoso.
- Revisa los comandos de `run_shell` antes de aprobarlos.

---

## Arquitectura

```
                 ┌───────────────┐
   App / navegador│  public/ UI   │
   CLI / REPL ───▶│               │
   HTTP / SSE ───▶│    Agent      │──▶ LLM (OpenAI-compatible)
                 │  (loop)       │
                 └──────┬────────┘
                        │ tools
      ┌─────────────────┼──────────────────┐
      ▼                 ▼                  ▼
  filesystem        shell/red           MCP (stdio)
      │                 │                  │
      └──────────┬──────┴──────────────────┘
                 ▼
          Permisos (read/write/exec/net)
                 ▼
        SQLite: sesiones · mensajes · memoria · todos
```

---

## Comparación con Muse / OpenBot / Grok

Análisis completo con evidencia en [`docs/ANALISIS-AGENTES.md`](docs/ANALISIS-AGENTES.md).

| Capacidad | Muse (MSP) | OpenBot | Grok CLI | Adria |
| --- | --- | --- | --- | --- |
| Loop con herramientas | ✅ | ✅ | ✅ | ✅ |
| Permisos/aprobaciones | ✅ | ✅ | ✅ | ✅ |
| Sesiones persistentes | ✅ (lease) | ✅ | ✅ | ✅ |
| Skills | — | ✅ | ✅ | ✅ |
| MCP | — | ✅ | ✅ | ✅ (stdio) |
| Subagentes | — | ✅ | ✅ | ✅ |
| Multi-proveedor | — | ✅ | ✅ | ✅ |
| GUI de escritorio | — | ✅ | — | ✅ (app local) |
| Terminal PTY / navegador | — | ✅ | — | terminal de comandos |
| API HTTP | SDK | local | ACP | ✅ |
| Cero dependencias | ✅ | — | — | ✅ |

Adria toma el **protocolo conceptual** de Muse (turnos, aprobaciones, eventos),
la **ergonomía** de Grok (AGENTS.md, skills, subagentes) y la **orquestación**
de OpenBot (permisos, MCP, sesiones), sin arrastrar una app Electron de 184 MB.

---

## Pruebas

```powershell
node --test
```

Cubren permisos, rutas seguras, glob, SQLite, skills, el ciclo completo de
herramientas y el bloqueo en modo `readonly`.

---

## Solución de problemas

| Síntoma | Causa probable | Solución |
| --- | --- | --- |
| `Falta DEEPSEEK_API_KEY` | No hay `.env` | Copia `.env.example` y pon la clave |
| `HTTP 401` | Clave inválida | `adria doctor` |
| `ECONNREFUSED` con Ollama | Ollama apagado | `ollama serve` |
| El agente no edita | Modo `readonly` | `/mode ask` |
| Puerto ocupado | Otro proceso en 4141 | `ADRIA_PORT=4150` |
| MCP no carga | `npx`/comando ausente | Revisa `adria doctor` |
