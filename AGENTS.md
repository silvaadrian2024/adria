# AGENTS.md — reglas del proyecto Adria

Este repositorio contiene **Adria**, un agente de IA local escrito en JavaScript
ESM para Node 24+, sin dependencias externas.

## Principios

- **Cero dependencias npm.** Usa solo módulos nativos (`node:*`).
- **No hay paso de build.** Se ejecuta directo con `node src/index.js`.
- Todo cambio debe funcionar en Windows y Linux.
- Nunca escribas secretos en el repo. Las claves van en `.env` (ignorado).

## Estructura

```
src/index.js     entrada y comandos
src/cli.js       REPL interactivo y modo one-shot
src/config.js    configuración y proveedores
src/llm.js       cliente compatible OpenAI
src/agent.js     loop del agente, permisos y subagentes
src/tools.js     herramientas (fs, shell, red, memoria, todos, skills)
src/mcp.js       cliente MCP por stdio
src/db.js        SQLite (sesiones, mensajes, memoria)
src/skills.js    cargador de SKILL.md
src/personas.js  Adria, Nova, Forge, Pulse (identidad + prompts)
src/diff.js      diff unificado sin dependencias
src/browser.js   navegador automático por CDP (Edge/Chrome)
src/publish.js   publicación real en redes (Meta, WhatsApp, X, webhook)
src/telegram.js  canal de Telegram (long polling + aprobaciones)
src/server.js    API HTTP + SSE + PTY + agenda/redes
public/          app de escritorio PWA (HTML/CSS/JS, sin dependencias)
android/         APK nativa (WebView, Java) + scripts/build-apk.ps1
scripts/         lanzadores, tarea programada y build de APK
dist/            Adria.apk firmada
```

## Reglas de trabajo

1. Antes de tocar un archivo, léelo.
2. Mantén el estilo existente: ESM, nombres en inglés, mensajes al usuario en español.
3. Si añades una herramienta, declara `risk` correctamente (`read`, `write`, `exec`, `net`).
4. Cualquier acción destructiva debe pasar por el motor de permisos.
5. Ejecuta `npm test` antes de dar por terminado un cambio.
6. Documenta cambios de comportamiento en `README.md`.
