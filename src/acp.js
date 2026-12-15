import { spawn } from "node:child_process";
import fs from "node:fs/promises";

/**
 * Cliente ACP (Agent Client Protocol) mínimo sobre stdio/JSON-RPC.
 * Permite sesiones nativas con agentes como `opencode acp` o `grok agent stdio`.
 */
export class AcpClient {
  constructor({ command, args = [], cwd, env = {}, shell = false }) {
    this.command = command;
    this.args = args;
    this.cwd = cwd;
    this.env = env;
    this.shell = shell;
    this.proc = null;
    this.nextId = 1;
    this.pending = new Map();
    this.buffer = "";
    this.sessionId = null;
    this.onDelta = null;
    this.approve = null;
    this.stderr = "";
    this.started = null;
  }

  start() {
    if (!this.started) this.started = this.#start();
    return this.started;
  }

  async #start() {
    this.proc = spawn(this.command, this.args, {
      cwd: this.cwd,
      env: { ...process.env, ...this.env },
      shell: this.shell,
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    this.proc.stdout.setEncoding("utf8");
    this.proc.stderr.setEncoding("utf8");
    this.proc.stdout.on("data", (chunk) => this.#onData(chunk));
    this.proc.stderr.on("data", (chunk) => {
      this.stderr = (this.stderr + chunk).slice(-4000);
    });
    this.proc.on("exit", (code) => {
      const tail = this.stderr.trim().slice(-300);
      for (const [, pending] of this.pending) {
        pending.reject(new Error(`ACP terminó (código ${code}). ${tail}`));
      }
      this.pending.clear();
    });
    this.proc.on("error", (error) => {
      for (const [, pending] of this.pending) pending.reject(error);
      this.pending.clear();
    });
    process.once("exit", () => {
      try {
        if (this.proc && this.proc.exitCode === null) this.proc.kill();
      } catch {
        /* ignore */
      }
    });

    await this.request(
      "initialize",
      {
        protocolVersion: 1,
        clientCapabilities: { fs: { readTextFile: true, writeTextFile: true } },
        clientInfo: { name: "adria", version: "1.0.0" },
      },
      60000,
    );
    const session = await this.request("session/new", { cwd: this.cwd, mcpServers: [] }, 60000);
    this.sessionId = session.sessionId;
    return { sessionId: this.sessionId };
  }

  #send(message) {
    if (!this.proc?.stdin?.writable) throw new Error("ACP: stdin cerrado.");
    this.proc.stdin.write(JSON.stringify(message) + "\n");
  }

  request(method, params, timeoutMs = 120000) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Timeout ACP en ${method}.`));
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
      try {
        this.#send({ jsonrpc: "2.0", id, method, params });
      } catch (error) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(error);
      }
    });
  }

  notify(method, params) {
    try {
      this.#send({ jsonrpc: "2.0", method, params });
    } catch {
      /* ignore */
    }
  }

  #respond(id, result, error) {
    try {
      this.#send(error ? { jsonrpc: "2.0", id, error } : { jsonrpc: "2.0", id, result });
    } catch {
      /* ignore */
    }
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
      if (message.id != null && message.method) {
        this.#handleRequest(message);
      } else if (message.id != null && this.pending.has(message.id)) {
        const pending = this.pending.get(message.id);
        this.pending.delete(message.id);
        if (message.error) pending.reject(new Error(message.error.message ?? JSON.stringify(message.error)));
        else pending.resolve(message.result);
      } else if (message.method) {
        this.#handleNotification(message);
      }
    }
  }

  #handleNotification(message) {
    if (message.method !== "session/update") return;
    const update = message.params?.update ?? message.params ?? {};
    const type = update.sessionUpdate ?? update.type;
    if (type === "agent_message_chunk" || type === "agent_message") {
      const content = update.content ?? update;
      const text =
        typeof content === "string"
          ? content
          : Array.isArray(content)
            ? content.map((part) => part.text ?? "").join("")
            : content?.text ?? "";
      if (text) this.onDelta?.(text);
    }
  }

  async #handleRequest(message) {
    const { id, method, params } = message;
    try {
      if (method === "session/request_permission") {
        const options = params?.options ?? [];
        const allow = options.find(
          (option) => /allow/i.test(option.kind ?? option.optionId ?? "") || /allow|permit|approve|yes/i.test(option.name ?? ""),
        );
        const reject = options.find(
          (option) => /reject/i.test(option.kind ?? option.optionId ?? "") || /reject|deny|no/i.test(option.name ?? ""),
        );
        const ok = this.approve
          ? await this.approve({
              tool: params?.toolCall?.title ?? "ACP",
              args: { toolCall: params?.toolCall?.title ?? "" },
              risk: "exec",
            })
          : false;
        const chosen = ok ? allow ?? options[0] : reject ?? options[options.length - 1];
        this.#respond(id, {
          outcome: { outcome: "selected", optionId: chosen?.optionId ?? (ok ? "allow" : "reject") },
        });
        return;
      }
      if (method === "fs/read_text_file") {
        const content = await fs.readFile(params.path, "utf8");
        this.#respond(id, { content });
        return;
      }
      if (method === "fs/write_text_file") {
        await fs.writeFile(params.path, params.content, "utf8");
        this.#respond(id, {});
        return;
      }
      this.#respond(id, null, { code: -32601, message: `Método no soportado: ${method}` });
    } catch (error) {
      this.#respond(id, null, { code: -32000, message: error.message });
    }
  }

  async prompt(text, { onDelta, approve, timeoutMs = 300000 } = {}) {
    await this.start();
    this.onDelta = onDelta ?? null;
    if (approve) this.approve = approve;
    const result = await this.request(
      "session/prompt",
      { sessionId: this.sessionId, prompt: [{ type: "text", text }] },
      timeoutMs,
    );
    this.onDelta = null;
    return result;
  }

  close() {
    try {
      this.proc?.kill();
    } catch {
      /* ignore */
    }
    this.proc = null;
    this.started = null;
    this.sessionId = null;
    this.onDelta = null;
  }
}

export function promptFromMessages(messages) {
  const last = [...messages].reverse().find((message) => message.role === "user");
  if (!last) return "";
  if (typeof last.content === "string") return last.content;
  if (Array.isArray(last.content)) {
    return last.content
      .filter((part) => part.type === "text")
      .map((part) => part.text ?? "")
      .join("\n");
  }
  return String(last.content ?? "");
}
