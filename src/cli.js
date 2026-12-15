import readline from "node:readline";
import { Agent } from "./agent.js";
import { LlmClient } from "./llm.js";
import { color } from "./util.js";

const HELP = `
Comandos:
  /help                 Muestra esta ayuda
  /new                  Nueva sesión
  /sessions             Lista sesiones guardadas
  /resume <id|#>        Reanuda una sesión
  /provider [nombre]    Ver o cambiar proveedor (deepseek, openai, ollama…)
  /model [nombre]       Ver o cambiar modelo
  /mode [modo]          readonly | ask | auto | full
  /skills               Lista skills
  /skill <nombre>       Muestra una skill
  /memory [texto]       Lista o busca en memoria
  /remember <texto>     Guarda un recuerdo
  /todo                 Ver tareas de la sesión
  /status               Estado actual
  /doctor               Diagnóstico de proveedores
  /clear                Limpia la pantalla
  /exit                 Salir
`;

function summarizeArgs(name, args) {
  if (name === "run_shell") return `$ ${args.command}`;
  if (args?.path) return String(args.path);
  if (args?.url) return String(args.url);
  if (args?.query) return String(args.query);
  if (name === "write_file") return `${args.path} (${String(args.content ?? "").length} chars)`;
  if (name === "todo_write") return `${args.items?.length ?? 0} tarea(s)`;
  const json = JSON.stringify(args ?? {});
  return json.length > 120 ? json.slice(0, 120) + "…" : json;
}

export async function startCli({ config, store, provider, mcp, skills, doctor }) {
  const rl = readline.createInterface({
    input: process.stdin,
    output: process.stdout,
    terminal: Boolean(process.stdin.isTTY),
  });
  const ask = (q) => new Promise((resolve) => rl.question(q, resolve));

  let providerName = provider;
  let modelOverride = null;
  let mode = config.permissions.mode;
  let sessionId = null;
  let agent = null;
  let busy = false;

  const askPermission = async ({ tool, args, risk }) => {
    const detail = summarizeArgs(tool, args);
    const answer = await ask(
      color.yellow(`\n⚠ ${tool} [${risk}] → ${detail}\n  ¿Permitir? (s/N) `),
    );
    return /^s|y|si|sí|yes$/i.test(answer.trim());
  };

  const makeAgent = (sid, history = null) => {
    const instance = new Agent({
      config,
      store,
      provider: providerName,
      sessionId: sid ?? undefined,
      mode,
      skills,
      mcpTools: mcp.tools,
      onEvent: renderEvent,
      approve: askPermission,
      history,
    });
    if (modelOverride) instance.llm.model = modelOverride;
    return instance;
  };

  const renderEvent = (event) => {
    switch (event.type) {
      case "thinking":
        process.stdout.write(color.dim(`  … pensando (paso ${event.step})\r`));
        break;
      case "tool_start":
        process.stdout.write(
          color.cyan(`\n  → ${event.name} `) + color.dim(summarizeArgs(event.name, event.args)) + "\n",
        );
        break;
      case "tool_end":
        process.stdout.write(
          (event.ok ? color.green("  ✓ ") : color.red("  ✗ ")) +
            color.dim(String(event.preview ?? "").replace(/\s+/g, " ").slice(0, 180)) +
            "\n",
        );
        break;
      case "tool_denied":
        process.stdout.write(color.yellow(`  ⊘ ${event.name} rechazado\n`));
        break;
      case "tool_approval":
        break;
      default:
        break;
    }
  };

  const banner = () => {
    console.log(color.bold(color.magenta("\n  ADRIA")) + color.dim(" · agente local"));
    console.log(
      color.dim(
        `  ${providerName}:${modelOverride ?? config.providers[providerName]?.model}` +
          ` · modo ${mode} · workspace ${config.workspace}`,
      ),
    );
    console.log(
      color.dim(
        `  ${skills.length} skill(s) · ${mcp.tools.size} tool(s) MCP · /help para comandos\n`,
      ),
    );
  };

  const runTurn = async (text) => {
    busy = true;
    try {
      if (!agent) agent = makeAgent(null);
      sessionId = agent.sessionId;
      const reply = await agent.send(text);
      console.log(color.bold(color.magenta("\nAdria: ")) + (reply || "(sin respuesta)") + "\n");
    } catch (error) {
      console.log(color.red(`\nError: ${error.message}\n`));
    } finally {
      busy = false;
    }
  };

  banner();

  // eslint-disable-next-line no-constant-condition
  while (true) {
    let line;
    try {
      line = await ask(color.cyan("adria> "));
    } catch {
      break;
    }
    const text = line.trim();
    if (!text) continue;

    if (!text.startsWith("/")) {
      await runTurn(text);
      continue;
    }

    const [command, ...rest] = text.split(/\s+/);
    const arg = rest.join(" ").trim();

    try {
      switch (command) {
        case "/exit":
        case "/quit":
          rl.close();
          return;
        case "/help":
          console.log(HELP);
          break;
        case "/new":
          agent = null;
          sessionId = null;
          console.log(color.green("Nueva sesión."));
          break;
        case "/clear":
          console.clear();
          banner();
          break;
        case "/sessions": {
          const rows = store.listSessions(20);
          if (!rows.length) {
            console.log(color.dim("No hay sesiones guardadas."));
            break;
          }
          rows.forEach((row, index) => {
            const marker = row.id === sessionId ? color.green("●") : " ";
            console.log(
              `${marker} ${index + 1}. ${row.id} · ${row.title ?? "(sin título)"} · ${row.message_count} msg · ${row.updated_at}`,
            );
          });
          break;
        }
        case "/resume": {
          if (!arg) {
            console.log(color.yellow("Uso: /resume <id|#>"));
            break;
          }
          const rows = store.listSessions(20);
          const byIndex = Number(arg);
          const target = Number.isInteger(byIndex) && byIndex > 0 ? rows[byIndex - 1]?.id : arg;
          if (!target || !store.getSession(target)) {
            console.log(color.red("Sesión no encontrada."));
            break;
          }
          agent = null;
          sessionId = target;
          agent = makeAgent(target);
          providerName = store.getSession(target).provider ?? providerName;
          modelOverride = store.getSession(target).model ?? modelOverride;
          console.log(color.green(`Sesión reanudada: ${target}`));
          break;
        }
        case "/provider": {
          if (!arg) {
            Object.keys(config.providers).forEach((name) => {
              console.log(`${name === providerName ? color.green("●") : " "} ${name} · ${config.providers[name].model}`);
            });
            break;
          }
          if (!config.providers[arg]) {
            console.log(color.red(`Proveedor desconocido: ${arg}`));
            break;
          }
          providerName = arg;
          modelOverride = null;
          agent = null;
          console.log(color.green(`Proveedor: ${providerName}`));
          break;
        }
        case "/model": {
          if (!arg) {
            console.log(`Modelo actual: ${modelOverride ?? config.providers[providerName]?.model}`);
            break;
          }
          modelOverride = arg;
          if (agent) agent.llm.model = arg;
          console.log(color.green(`Modelo: ${arg}`));
          break;
        }
        case "/mode": {
          const modes = ["readonly", "ask", "auto", "full"];
          if (!arg) {
            console.log(`Modo actual: ${mode}. Disponibles: ${modes.join(", ")}`);
            break;
          }
          if (!modes.includes(arg)) {
            console.log(color.red(`Modo inválido. Usa: ${modes.join(", ")}`));
            break;
          }
          mode = arg;
          if (agent) agent.mode = arg;
          console.log(color.green(`Modo: ${mode}`));
          break;
        }
        case "/skills": {
          if (!skills.length) console.log(color.dim("No hay skills."));
          skills.forEach((s) => console.log(`- ${color.bold(s.name)}: ${s.description}`));
          break;
        }
        case "/skill": {
          const skill = skills.find((s) => s.name.toLowerCase() === arg.toLowerCase());
          if (!skill) {
            console.log(color.red("Skill no encontrada."));
            break;
          }
          console.log(skill.body);
          break;
        }
        case "/memory": {
          const rows = arg ? store.memorySearch(arg, 10) : store.memoryList(20);
          if (!rows.length) console.log(color.dim("Memoria vacía."));
          rows.forEach((r) => console.log(`- [${r.id}] ${r.text}${r.tags ? ` (${r.tags})` : ""}`));
          break;
        }
        case "/remember": {
          if (!arg) {
            console.log(color.yellow("Uso: /remember <texto>"));
            break;
          }
          const id = store.memoryAdd({ text: arg, tags: null, now: new Date().toISOString() });
          console.log(color.green(`Guardado (id ${id}).`));
          break;
        }
        case "/todo": {
          if (!sessionId) {
            console.log(color.dim("Sin sesión activa."));
            break;
          }
          const items = store.todoList(sessionId);
          if (!items.length) console.log(color.dim("Sin tareas."));
          items.forEach((t) => console.log(`[${t.status}] ${t.text}`));
          break;
        }
        case "/status": {
          console.log(
            [
              `proveedor : ${providerName}`,
              `modelo    : ${modelOverride ?? config.providers[providerName]?.model}`,
              `modo      : ${mode}`,
              `sesión    : ${sessionId ?? "(nueva)"}`,
              `herramientas: ${agent ? agent.tools.size : "—"}`,
              `skills    : ${skills.length}`,
              `mcp       : ${mcp.tools.size}`,
            ].join("\n"),
          );
          break;
        }
        case "/doctor": {
          await doctor();
          break;
        }
        default:
          console.log(color.red(`Comando desconocido: ${command}. Usa /help.`));
      }
    } catch (error) {
      console.log(color.red(`Error: ${error.message}`));
    }
  }
}

/** Ejecuta un único turno sin REPL. */
export async function oneShot({ config, store, provider, mcp, skills, text, mode, approve }) {
  let approver = approve;
  let rl = null;
  if (!approver && process.stdin.isTTY && process.stdout.isTTY) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    const ask = (question) => new Promise((resolve) => rl.question(question, resolve));
    approver = async (info) => {
      const detail = summarizeArgs(info.tool, info.args);
      const answer = await ask(
        color.yellow(`\n⚠ ${info.tool} [${info.risk}] → ${detail}\n  ¿Permitir? (s/N) `),
      );
      return /^s|y|si|sí|yes$/i.test(answer.trim());
    };
  }
  const agent = new Agent({
    config,
    store,
    provider,
    mode: mode ?? config.permissions.mode,
    skills,
    mcpTools: mcp.tools,
    approve: approver ?? (async () => false),
    onEvent: (event) => {
      if (event.type === "tool_start") {
        process.stdout.write(color.dim(`→ ${event.name} ${summarizeArgs(event.name, event.args)}\n`));
      } else if (event.type === "tool_end") {
        process.stdout.write(
          (event.ok ? color.green("  ✓ ") : color.red("  ✗ ")) +
            color.dim(String(event.preview ?? "").replace(/\s+/g, " ").slice(0, 140)) +
            "\n",
        );
      }
    },
  });
  try {
    const reply = await agent.send(text);
    return { reply, sessionId: agent.sessionId, agent };
  } finally {
    rl?.close();
  }
}

export function describeClient(config, providerName) {
  const client = new LlmClient(config, providerName);
  return client.label;
}
