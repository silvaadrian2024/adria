import { providerChain, resolveProvider } from "./config.js";
import { safeJson } from "./util.js";
import { commandAvailable, runCliProvider } from "./cli-provider.js";
import { AcpClient, promptFromMessages } from "./acp.js";

const RETRY_STATUS = new Set([408, 409, 425, 429, 500, 502, 503, 504]);
// Estados que indican que el proveedor no puede atender (cuota, clave, caída).
const FAILOVER_STATUS = new Set([401, 402, 403, 404, 429, 500, 502, 503, 504]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** ¿Tiene sentido intentar el siguiente proveedor de la cadena? */
function shouldFailover(error) {
  if (!error) return false;
  if (error.name === "AbortError") return false;
  if (error.status && FAILOVER_STATUS.has(error.status)) return true;
  return ["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ECONNRESET", "ETIMEDOUT"].includes(error.code);
}

/**
 * Cliente para cualquier API compatible con OpenAI:
 * DeepSeek, OpenAI, OpenRouter, Groq, Ollama (/v1), LM Studio, vLLM, etc.
 * Si el proveedor principal falla, puede saltar al siguiente de la cadena.
 */
export class LlmClient {
  constructor(config, providerName, { onSwitch = null } = {}) {
    this.config = config;
    this.providerName = providerName;
    this.provider = resolveProvider(config, providerName);
    this.model = this.provider.model;
    this.onSwitch = onSwitch;
    this.stats = { calls: 0, promptTokens: 0, completionTokens: 0 };
  }

  get label() {
    return `${this.provider.name}:${this.model}`;
  }

  /** Cambia el proveedor activo (usado por el failover y por el servidor). */
  useProvider(name) {
    this.providerName = name;
    this.provider = resolveProvider(this.config, name);
    this.model = this.provider.model;
    return this.provider;
  }

  /** Lista de proveedores a intentar, empezando por el activo. */
  #chain() {
    return providerChain(this.config, this.providerName);
  }

  async #headers() {
    const headers = {
      "content-type": "application/json",
      ...this.provider.headers,
    };
    if (this.provider.apiKey) headers.authorization = `Bearer ${this.provider.apiKey}`;
    return headers;
  }

  async #fetch(pathname, { method = "GET", body, signal } = {}) {
    const url = `${this.provider.baseUrl}${pathname}`;
    let lastError;
    for (let attempt = 0; attempt <= 2; attempt++) {
      if (attempt > 0) await sleep(600 * attempt * attempt);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 180_000);
      const onAbort = () => controller.abort();
      if (signal) {
        if (signal.aborted) controller.abort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }
      try {
        const response = await fetch(url, {
          method,
          headers: await this.#headers(),
          body: body ? JSON.stringify(body) : undefined,
          signal: controller.signal,
        });
        if (!response.ok) {
          const text = await response.text().catch(() => "");
          lastError = new Error(
            `HTTP ${response.status} en ${this.provider.name} (${url})\n${text.slice(0, 2000)}`,
          );
          lastError.status = response.status;
          if (RETRY_STATUS.has(response.status) && attempt < 2) {
            const retryAfter = Number(response.headers.get("retry-after"));
            if (Number.isFinite(retryAfter) && retryAfter > 0) await sleep(retryAfter * 1000);
            continue;
          }
          throw lastError;
        }
        return response;
      } catch (error) {
        lastError = error;
        if (error.name === "AbortError") {
          lastError = new Error(`Tiempo de espera agotado llamando a ${url}`);
          if (signal?.aborted) throw new Error("Ejecución cancelada por el usuario.");
        }
        const retryable =
          error.name === "AbortError" ||
          error.code === "ECONNREFUSED" ||
          error.code === "ENOTFOUND" ||
          error.code === "EAI_AGAIN" ||
          error.code === "ECONNRESET";
        if (!retryable || attempt >= 2) throw lastError;
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
      }
    }
    throw lastError;
  }

  /**
   * Envía una conversación y devuelve el mensaje del asistente normalizado.
   * @returns {Promise<{content:string, toolCalls:Array, raw:object, usage:object}>}
   */
  async chat({ messages, tools, temperature, maxTokens, signal, onDelta }) {
    const chain = this.#chain();
    let lastError;
    for (let index = 0; index < chain.length; index++) {
      const name = chain[index];
      if (index > 0) {
        const previous = this.providerName;
        this.useProvider(name);
        this.onSwitch?.({ from: previous, to: name, reason: lastError?.message ?? "" });
      }
      try {
        return await this.#chatOnce({ messages, tools, temperature, maxTokens, signal, onDelta });
      } catch (error) {
        lastError = error;
        if (signal?.aborted) throw error;
        if (!shouldFailover(error) || index === chain.length - 1) throw error;
      }
    }
    throw lastError;
  }

  async #chatAcp({ messages, onDelta, signal }) {
    const key = `${this.provider.name}:${this.provider.command}`;
    if (!this.acp || this.acpKey !== key) {
      this.acp?.close();
      this.acp = new AcpClient({
        command: this.provider.command,
        args: this.provider.args ?? [],
        cwd: this.config.workspace,
        env: this.provider.env ?? {},
        shell: this.provider.shell === true,
      });
      this.acpKey = key;
    }
    const acp = this.acp;
    if (signal) {
      signal.addEventListener(
        "abort",
        () => {
          try {
            acp.notify("session/cancel", { sessionId: acp.sessionId });
          } catch {
            /* ignore */
          }
        },
        { once: true },
      );
    }
    let content = "";
    const result = await acp.prompt(promptFromMessages(messages), {
      onDelta: (chunk) => {
        content += chunk;
        onDelta?.(chunk);
      },
      approve: (info) =>
        this.acpApprove ? this.acpApprove(info) : Promise.resolve(false),
    });
    this.stats.calls++;
    return {
      content,
      toolCalls: [],
      usage: {},
      raw: { acp: true, stopReason: result?.stopReason },
      finishReason: result?.stopReason ?? "stop",
    };
  }

  async #chatStream({ messages, tools, temperature, maxTokens, signal, onDelta }) {
    const body = {
      model: this.model,
      messages,
      temperature: temperature ?? this.provider.temperature ?? this.config.limits.temperature,
      max_tokens: maxTokens ?? this.provider.maxTokens ?? this.config.limits.maxTokens,
      stream: true,
    };
    if (tools && tools.length) {
      body.tools = tools;
      body.tool_choice = "auto";
    }
    const response = await this.#fetch("/chat/completions", { method: "POST", body, signal });
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let content = "";
    let usage = {};
    let finishReason = "stop";
    const toolMap = new Map();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let index;
      while ((index = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, index).trim();
        buffer = buffer.slice(index + 1);
        if (!line.startsWith("data:")) continue;
        const payload = line.slice(5).trim();
        if (!payload || payload === "[DONE]") continue;
        let chunk;
        try {
          chunk = JSON.parse(payload);
        } catch {
          continue;
        }
        if (chunk.usage) usage = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta ?? {};
        if (typeof delta.content === "string" && delta.content) {
          content += delta.content;
          onDelta(delta.content);
        }
        for (const call of delta.tool_calls ?? []) {
          const position = call.index ?? 0;
          const current = toolMap.get(position) ?? {
            id: call.id ?? `call_${Date.now()}_${position}`,
            type: "function",
            function: { name: "", arguments: "" },
          };
          if (call.id) current.id = call.id;
          if (call.function?.name) current.function.name += call.function.name;
          if (call.function?.arguments) current.function.arguments += call.function.arguments;
          toolMap.set(position, current);
        }
      }
    }
    const toolCalls = [...toolMap.entries()]
      .sort((a, b) => a[0] - b[0])
      .map(([, call]) => call)
      .filter((call) => call.function.name);
    this.stats.calls++;
    this.stats.promptTokens += usage?.prompt_tokens ?? 0;
    this.stats.completionTokens += usage?.completion_tokens ?? 0;
    return { content, toolCalls, usage, raw: { stream: true }, finishReason };
  }

  async #chatOnce({ messages, tools, temperature, maxTokens, signal, onDelta }) {
    if (this.provider.type === "cli") {
      const result = await runCliProvider({
        provider: this.provider,
        messages,
        cwd: this.config.workspace,
        timeoutMs: this.config.limits?.cliTimeoutMs ?? 300000,
        signal,
      });
      this.stats.calls++;
      return { ...result, raw: { cli: true }, finishReason: "stop" };
    }
    if (this.provider.type === "acp") {
      return this.#chatAcp({ messages, onDelta, signal });
    }
    if (typeof onDelta === "function" && this.config.stream !== false) {
      try {
        return await this.#chatStream({ messages, tools, temperature, maxTokens, signal, onDelta });
      } catch (error) {
        if (![400, 404, 422].includes(error.status)) throw error;
      }
    }
    const body = {
      model: this.model,
      messages,
      temperature: temperature ?? this.provider.temperature ?? this.config.limits.temperature,
      max_tokens: maxTokens ?? this.provider.maxTokens ?? this.config.limits.maxTokens,
      stream: false,
    };
    if (tools && tools.length) {
      body.tools = tools;
      body.tool_choice = "auto";
    }

    const response = await this.#fetch("/chat/completions", { method: "POST", body, signal });
    const data = await response.json();
    if (!data || !Array.isArray(data.choices) || data.choices.length === 0) {
      throw new Error(`Respuesta sin choices de ${this.provider.name}: ${JSON.stringify(data).slice(0, 1000)}`);
    }
    const message = data.choices[0].message ?? {};
    const toolCalls = (message.tool_calls ?? []).map((call, index) => ({
      id: call.id ?? `call_${Date.now()}_${index}`,
      type: "function",
      function: {
        name: call.function?.name,
        arguments:
          typeof call.function?.arguments === "string"
            ? call.function.arguments
            : JSON.stringify(call.function?.arguments ?? {}),
      },
    }));

    this.stats.calls++;
    this.stats.promptTokens += data.usage?.prompt_tokens ?? 0;
    this.stats.completionTokens += data.usage?.completion_tokens ?? 0;

    return {
      content: message.content ?? "",
      toolCalls,
      usage: data.usage ?? {},
      raw: message,
      finishReason: data.choices[0].finish_reason,
    };
  }

  /** Comprobación ligera para `adria doctor`. */
  async ping() {
    if (this.provider.type === "cli") {
      return commandAvailable(this.provider.command)
        ? { ok: true, latencyMs: 0, models: [this.provider.command], modelCount: 1 }
        : { ok: false, error: `Comando no encontrado: ${this.provider.command}` };
    }
    const started = Date.now();
    const active = this.providerName;
    try {
      const response = await this.#fetch("/models");
      const data = await response.json().catch(() => ({}));
      const models = (data.data ?? []).map((m) => m.id).filter(Boolean);
      return {
        ok: true,
        latencyMs: Date.now() - started,
        models: models.slice(0, 8),
        modelCount: models.length,
      };
    } catch (error) {
      // Algunos proveedores no exponen /models: probamos un chat mínimo.
      if (error.status === 404 || error.status === 405) {
        try {
          // Ping directo al proveedor activo: no queremos que el failover
          // haga que un proveedor caído parezca sano.
          await this.#chatOnce({
            messages: [{ role: "user", content: "Responde solo: ok" }],
            maxTokens: 5,
          });
          return { ok: true, latencyMs: Date.now() - started, models: [], modelCount: 0 };
        } catch (chatError) {
          return { ok: false, error: chatError.message };
        } finally {
          this.useProvider(active);
        }
      }
      return { ok: false, error: error.message };
    }
  }
}

export function parseToolArguments(raw) {
  if (raw == null) return {};
  if (typeof raw === "object") return raw;
  const parsed = safeJson(raw, null);
  if (parsed && typeof parsed === "object") return parsed;
  return { __raw: String(raw) };
}
