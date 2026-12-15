#!/usr/bin/env node
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, PERMISSION_MODES, providerStatus, resolveProvider } from "./config.js";
import { openStore } from "./db.js";
import { loadSkills } from "./skills.js";
import { connectMcpServers } from "./mcp.js";
import { LlmClient } from "./llm.js";
import { oneShot, startCli } from "./cli.js";
import { startServer } from "./server.js";
import { createTelegramBot } from "./telegram.js";
import { getBrowser } from "./browser.js";
import { analyzeRecent, autoApplyNew } from "./evolve.js";
import { color } from "./util.js";

const VERSION = "1.0.0";

process.on("unhandledRejection", (reason) => {
  console.error("Error en segundo plano:", reason?.message ?? reason);
});
process.on("uncaughtException", (error) => {
  console.error("Error no controlado:", error?.message ?? error);
});

const BOOLEAN_FLAGS = new Set(["yes", "help", "h", "version", "v", "no-open"]);

function parseArgs(argv) {
  const args = { _: [], flags: {} };
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token.startsWith("--")) {
      const [key, inline] = token.slice(2).split("=");
      if (inline !== undefined) {
        args.flags[key] = inline;
      } else if (BOOLEAN_FLAGS.has(key)) {
        args.flags[key] = true;
      } else if (argv[i + 1] && !argv[i + 1].startsWith("--")) {
        args.flags[key] = argv[++i];
      } else {
        args.flags[key] = true;
      }
    } else {
      args._.push(token);
    }
  }
  return args;
}

function openAppWindow(url, profileDir) {
  const isWin = process.platform === "win32";
  const isMac = process.platform === "darwin";
  const candidates = isWin
    ? [
        path.join(process.env["ProgramFiles(x86)"] ?? "", "Microsoft/Edge/Application/msedge.exe"),
        path.join(process.env.ProgramFiles ?? "", "Microsoft/Edge/Application/msedge.exe"),
        path.join(process.env.ProgramFiles ?? "", "Google/Chrome/Application/chrome.exe"),
        path.join(process.env.LOCALAPPDATA ?? "", "Google/Chrome/Application/chrome.exe"),
      ]
    : [];

  const args = [
    `--app=${url}`,
    "--window-size=1500,940",
    "--disable-extensions",
    "--no-first-run",
    "--no-default-browser-check",
    "--no-service-autorun",
    "--disable-features=Translate,MediaRouter",
    `--user-data-dir=${profileDir}`,
  ];

  if (isWin) {
    for (const exe of candidates) {
      try {
        if (!exe || !fs.existsSync(exe)) continue;
        const child = spawn(exe, args, { detached: true, stdio: "ignore" });
        child.unref();
        return true;
      } catch {
        /* siguiente */
      }
    }
  }

  const opener = isMac ? "open" : isWin ? "cmd" : "xdg-open";
  const openerArgs = isMac
    ? ["-a", "Google Chrome", "--args", ...args]
    : isWin
      ? ["/c", "start", "", url]
      : [url];
  try {
    const child = spawn(opener, openerArgs, { detached: true, stdio: "ignore" });
    child.unref();
    return true;
  } catch {
    return false;
  }
}

function printHelp() {
  console.log(`
${color.bold("ADRIA")} ${color.dim("· agente de IA local")} v${VERSION}

Uso:
  adria                       Abre el REPL interactivo
  adria app                   Abre la app de escritorio (ventana local)
  adria "tu pregunta"         Ejecuta un solo turno
  adria serve                 Inicia la API + UI (sin abrir ventana)
  adria doctor                Diagnóstico de configuración y proveedores
  adria sessions              Lista sesiones guardadas
  adria skills                Lista skills instaladas

Opciones:
  --provider <nombre>         deepseek | openai | ollama | openrouter
  --model <nombre>            Sobrescribe el modelo
  --mode <modo>               ${PERMISSION_MODES.join(" | ")}
  --session <id>              Reanuda una sesión
  --yes                       Aprueba automáticamente acciones (equivale a --mode full)
  --help, -h                  Esta ayuda
  --version, -v               Versión
`);
}

async function doctor(config, skills, mcp) {
  console.log(color.bold("\nDiagnóstico de Adria\n"));
  console.log(`workspace : ${config.workspace}`);
  console.log(`config    : ${config.configLoaded ? config.configPath : "(defaults, sin archivo)"}`);
  console.log(`base datos: ${config.dbPath}`);
  console.log(`skills    : ${skills.length}`);
  console.log(`MCP tools : ${mcp.tools.size}`);
  if (mcp.errors.length) {
    for (const error of mcp.errors) console.log(color.red(`  MCP ${error.name}: ${error.error}`));
  }

  console.log(color.bold("\nProveedores"));
  for (const row of providerStatus(config)) {
    const prefix = row.isDefault ? color.green("●") : " ";
    const auth = row.auth === "ok" ? color.green("clave ok") : color.yellow(row.auth);
    console.log(`${prefix} ${row.name.padEnd(12)} ${String(row.model).padEnd(32)} ${auth}`);
  }

  console.log(color.bold("\nConectividad"));
  await Promise.all(
    providerStatus(config)
      .filter((row) => row.auth === "ok" || row.auth === "sin-clave" || row.auth === "cli" || row.auth === "acp")
      .map(async (row) => {
        const client = new LlmClient(config, row.name);
        const result = await client.ping();
        if (result.ok) {
          console.log(
            color.green(`  ✓ ${row.name}`) +
              color.dim(` ${result.latencyMs}ms${result.modelCount ? ` · ${result.modelCount} modelos` : ""}`),
          );
        } else {
          console.log(color.red(`  ✗ ${row.name}`) + color.dim(` ${result.error}`));
        }
      }),
  );
  console.log("");
}

function ensureProviderReady(config, name) {
  const provider = resolveProvider(config, name);
  if (!provider.apiKey && provider.apiKeyEnv) {
    throw new Error(
      `Falta ${provider.apiKeyEnv} para el proveedor "${name}".\n` +
        `Añádela a ${path.join(config.workspace, ".env")} o ejecuta: adria doctor`,
    );
  }
  return provider;
}

async function main() {
  const argv = parseArgs(process.argv.slice(2));
  if (argv.flags.help || argv.flags.h || argv._[0] === "help") {
    printHelp();
    return;
  }
  if (argv.flags.version || argv.flags.v) {
    console.log(VERSION);
    return;
  }

  const config = loadConfig({ root: process.cwd() });
  const store = openStore(config.dbPath);
  const skills = loadSkills(config.skills.dirs);
  const mcp = await connectMcpServers(config, {
    log: (message) => console.log(color.dim(`  ${message}`)),
  });

  const provider = argv.flags.provider ?? config.defaultProvider;
  const mode = argv.flags.yes ? "full" : argv.flags.mode ?? config.permissions.mode;
  if (!PERMISSION_MODES.includes(mode)) {
    throw new Error(`Modo inválido: ${mode}. Usa: ${PERMISSION_MODES.join(", ")}`);
  }
  if (argv.flags.model) {
    if (!config.providers[provider]) throw new Error(`Proveedor desconocido: ${provider}`);
    config.providers[provider].model = argv.flags.model;
  }

  const shutdown = () => {
    mcp.clients.forEach((client) => client.close());
    store.close();
    getBrowser(config).shutdown().catch(() => {});
  };

  try {
    const [command, ...rest] = argv._;

    if (command === "doctor") {
      await doctor(config, skills, mcp);
      shutdown();
      return;
    }

    if (command === "skills") {
      if (!skills.length) console.log("No hay skills instaladas.");
      skills.forEach((s) => console.log(`- ${color.bold(s.name)}: ${s.description}`));
      shutdown();
      return;
    }

    if (command === "sessions") {
      const rows = store.listSessions(30);
      if (!rows.length) console.log("No hay sesiones guardadas.");
      rows.forEach((row) =>
        console.log(`${row.id} · ${row.title ?? "(sin título)"} · ${row.message_count} msg · ${row.updated_at}`),
      );
      shutdown();
      return;
    }

    if (command === "evolve") {
      ensureProviderReady(config, provider);
      const result = await analyzeRecent({ config, store, provider });
      if (result.skipped) {
        console.log(result.skipped);
      } else if (!result.insights.length) {
        console.log("Sin mejoras nuevas.");
      } else {
        if (config.evolve?.autoApply !== false) {
          await autoApplyNew({ config, store, skills, insights: result.insights });
        }
        for (const insight of result.insights) {
          const status = store.insightGet(insight.id)?.status ?? insight.status;
          console.log(color.green(`+ [${insight.kind}] ${insight.title}`) + color.dim(` (${status})`));
        }
      }
      shutdown();
      return;
    }

    if (command === "telegram") {
      const token = process.env[config.telegram.tokenEnv] ?? config.telegram.token;
      if (!token) {
        console.log(`
${color.bold("Adria en Telegram")}

1. Abre @BotFather en Telegram y elige /newbot.
2. Copia el token y pégalo en D:\\ADRIA\\.env:
   TELEGRAM_ADRIA_TOKEN=123456:ABC...
3. Escribe una vez a tu bot nuevo.
4. Ejecuta: ${color.cyan("node src/index.js telegram")}
   (el bot te dirá tu chat id; agrégalo como ADRIA_TELEGRAM_CHAT_ID)

No uses el token del bot de OpenCode si ese servicio sigue activo:
dos procesos no pueden hacer long polling del mismo bot.
`);
        shutdown();
        return;
      }
      ensureProviderReady(config, provider);
      const bot = await createTelegramBot({
        config,
        store,
        provider,
        mcp,
        skills,
        token,
        chatIds: config.telegram.chatIds,
        log: (message) => console.log(color.dim(`  ${message}`)),
      });
      console.log(`\n  Adria en Telegram: @${bot.username}`);
      console.log("  Ctrl+C para detener.\n");
      process.on("SIGINT", () => {
        bot.stop();
        shutdown();
        process.exit(0);
      });
      return;
    }

    if (command === "serve" || command === "app" || command === "desktop") {
      ensureProviderReady(config, provider);
      const host = config.server.host === "0.0.0.0" ? "127.0.0.1" : config.server.host;
      const url = `http://${host}:${config.server.port}`;

      let bot = null;
      if (config.telegram.enabled) {
        const telegramToken = process.env[config.telegram.tokenEnv] ?? config.telegram.token;
        if (telegramToken) {
          try {
            bot = await createTelegramBot({
              config,
              store,
              provider,
              mcp,
              skills,
              token: telegramToken,
              chatIds: config.telegram.chatIds,
              log: (message) => console.log(color.dim(`  ${message}`)),
            });
          } catch (error) {
            console.log(color.yellow(`  Telegram no arrancó: ${error.message}`));
          }
        }
      }

      const notifyExternal =
        bot && config.telegram.notify ? (text) => bot.notify(text) : null;

      if (command !== "serve") {
        const profileDir = path.join(config.dataDir, "app-profile");
        fs.mkdirSync(profileDir, { recursive: true });
        try {
          const health = await fetch(`${url}/health`, { signal: AbortSignal.timeout(900) });
          if (health.ok) {
            console.log(`Adria ya está en marcha. Abriendo ventana en ${url}`);
            openAppWindow(url, profileDir);
            bot?.stop();
            shutdown();
            return;
          }
        } catch {
          /* no hay servidor: arrancamos uno */
        }
        const started = startServer({ config, store, provider, mcp, skills, notifyExternal });
        openAppWindow(started.url, profileDir);
      } else {
        startServer({ config, store, provider, mcp, skills, notifyExternal });
      }

      process.on("SIGINT", () => {
        bot?.stop();
        shutdown();
        process.exit(0);
      });
      return;
    }

    if (command === "run" && rest.length) {
      ensureProviderReady(config, provider);
      const result = await oneShot({
        config,
        store,
        provider,
        mcp,
        skills,
        mode,
        text: rest.join(" "),
      });
      console.log(result.reply);
      shutdown();
      return;
    }

    if (command) {
      // Texto libre = one-shot.
      ensureProviderReady(config, provider);
      const text = argv._.join(" ");
      const result = await oneShot({ config, store, provider, mcp, skills, mode, text });
      console.log(result.reply);
      shutdown();
      return;
    }

    ensureProviderReady(config, provider);
    await startCli({
      config,
      store,
      provider,
      mcp,
      skills,
      doctor: () => doctor(config, skills, mcp),
    });
    shutdown();
  } catch (error) {
    shutdown();
    console.error(color.red(`\nError: ${error.message}\n`));
    process.exitCode = 1;
  }
}

main();
