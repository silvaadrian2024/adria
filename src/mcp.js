import { spawn } from "node:child_process";
import path from "node:path";

function quoteForShell(arg) {
  const text = String(arg);
  if (!/[\s"&|<>^]/.test(text)) return text;
  return `"${text.replace(/"/g, '\\"')}"`;
}

/**
 * Cliente MCP mínimo sobre stdio (JSON-RPC 2.0, mensajes por línea).
 * Compatible con la mayoría de servidores MCP locales.
 */
export class McpServer {
  constructor(name, spec) {
    this.name = name;
    this.spec = spec;
    this.child = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = "";
    this.stderr = "";
    this.tools = [];
  }

  async start() {
    const { command, args = [], env = {}, cwd } = this.spec;
    if (!command) throw new Error(`mcp.servers.${this.name}: falta "command".`);
    // En Windows, los lanzadores (.cmd/.bat) y comandos sin ruta (npx, uvx…)
    // necesitan shell. Un ejecutable absoluto (.exe) se lanza directo para no
    // romper rutas con espacios.
    const isWin = process.platform === "win32";
    const needsShell =
      this.spec.shell === true ||
      (isWin && !/[\\/]/.test(command) && !command.toLowerCase().endsWith(".exe"));
    const finalArgs = needsShell ? args.map((arg) => quoteForShell(arg)) : args;
    this.child = spawn(command, finalArgs, {
      cwd: cwd ? path.resolve(cwd) : process.cwd(),
      env: { ...process.env, ...env },
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
      shell: needsShell,
    });

    this.child.stdout.setEncoding("utf8");
    this.child.stderr.setEncoding("utf8");
    this.child.stdout.on("data", (chunk) => this.#onData(chunk));
    this.child.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    this.child.on("exit", (code) => {
      for (const [, pending] of this.pending) {
        pending.reject(new Error(`Servidor MCP "${this.name}" terminó (exit ${code}).`));
      }
      this.pending.clear();
    });
    this.child.on("error", (error) => {
      for (const [, pending] of this.pending) pending.reject(error);
      this.pending.clear();
    });

    await this.request("initialize", {
      protocolVersion: "2024-11-05",
      capabilities: {},
      clientInfo: { name: "adria", version: "1.0.0" },
    });
    this.notify("notifications/initialized", {});
    const listed = await this.request("tools/list", {});
    this.tools = listed?.tools ?? [];
    return this.tools;
  }

  #onData(chunk) {
    this.buffer += chunk;
    let index;
    while ((index = this.buffer.indexOf("\n")) >= 0) {
      const line = this.buffer.slice(0, index).trim();
      this.buffer = this.buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      if (message.id != null && this.pending.has(message.id)) {
        const { resolve, reject } = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) reject(new Error(message.error.message ?? JSON.stringify(message.error)));
        else resolve(message.result);
      }
    }
  }

  request(method, params, timeoutMs = 30_000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout MCP "${this.name}" en ${method}.`));
      }, timeoutMs);
      this.pending.set(id, {
        resolve: (value) => {
          clearTimeout(timer);
          resolve(value);
        },
        reject: (error) => {
          clearTimeout(timer);
          reject(error);
        },
      });
      this.#write({ jsonrpc: "2.0", id, method, params });
    });
  }

  notify(method, params) {
    this.#write({ jsonrpc: "2.0", method, params });
  }

  #write(message) {
    if (!this.child?.stdin?.writable) return;
    this.child.stdin.write(JSON.stringify(message) + "\n");
  }

  async callTool(name, args) {
    return this.request("tools/call", { name, arguments: args ?? {} }, 120_000);
  }

  close() {
    try {
      this.child?.kill();
    } catch {
      /* ignore */
    }
  }
}

/**
 * Conecta todos los servidores configurados y convierte sus tools al formato
 * del agente. Los fallos individuales no detienen el arranque.
 */
export async function connectMcpServers(config, { log = () => {} } = {}) {
  const servers = config.mcp?.servers ?? {};
  const clients = [];
  const tools = new Map();
  const errors = [];

  await Promise.all(
    Object.entries(servers).map(async ([name, spec]) => {
      if (spec?.enabled === false) return;
      const server = new McpServer(name, spec);
      try {
        const list = await server.start();
        clients.push(server);
        for (const t of list) {
          const toolName = `mcp__${name}__${t.name}`.replace(/[^a-zA-Z0-9_]/g, "_");
          tools.set(toolName, {
            name: toolName,
            description: `[MCP ${name}] ${t.description ?? t.name}`,
            risk: "exec",
            parameters: t.inputSchema ?? { type: "object", properties: {} },
            run: async (args) => {
              const result = await server.callTool(t.name, args);
              const parts = (result?.content ?? []).map((c) =>
                c.type === "text" ? c.text : `[${c.type}]`,
              );
              return parts.join("\n") || JSON.stringify(result);
            },
          });
        }
        log(`MCP "${name}": ${list.length} herramienta(s).`);
      } catch (error) {
        errors.push({ name, error: error.message });
        server.close();
        log(`MCP "${name}" no disponible: ${error.message}`);
      }
    }),
  );

  return { clients, tools, errors };
}
