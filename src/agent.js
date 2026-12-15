import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { LlmClient, parseToolArguments } from "./llm.js";
import { buildTools } from "./tools.js";
import { skillIndexPrompt } from "./skills.js";
import { personaPrompt } from "./personas.js";
import { unifiedDiff } from "./diff.js";
import { extractDocument } from "./docs.js";
import { makeCheckpoint } from "./checkpoints.js";
import { nowIso, readText, resolveInWorkspace, truncate, uid } from "./util.js";

const MAX_SUBAGENT_DEPTH = 2;
const MAX_DIFF_CHARS = 8000;

/** Diff legible de lo que haría una herramienta de escritura. */
function buildToolDiff(name, args, workspace) {
  if (name !== "write_file" && name !== "edit_file") return null;
  try {
    const abs = resolveInWorkspace(workspace, args.path, { allowOutside: true });
    const before = fs.existsSync(abs) ? fs.readFileSync(abs, "utf8") : "";
    let after;
    if (name === "write_file") {
      after = String(args.content ?? "");
    } else {
      const old = String(args.old ?? "");
      const replacement = String(args.new ?? "");
      const first = before.indexOf(old);
      if (first < 0) return null;
      after = before.slice(0, first) + replacement + before.slice(first + old.length);
    }
    const diff = unifiedDiff(before, after);
    return diff ? truncate(diff, MAX_DIFF_CHARS) : null;
  } catch {
    return null;
  }
}

/* ================================================================== */
/* Permisos                                                           */
/* ================================================================== */

/**
 * readonly : solo lectura.
 * ask      : lectura libre; escritura/ejecución piden aprobación.
 * auto     : lectura y escritura libres; ejecución/red piden aprobación.
 * full     : todo permitido sin preguntar salvo bloqueo explícito.
 */
export function permissionDecision(mode, risk) {
  if (mode === "readonly") return risk === "read" ? "allow" : "deny";
  if (mode === "full") return "allow";
  if (mode === "auto") return risk === "read" || risk === "write" ? "allow" : "ask";
  return risk === "read" ? "allow" : "ask";
}

/* ================================================================== */
/* Prompt del sistema                                                 */
/* ================================================================== */

function buildSystemPrompt({ config, mode, providerLabel, skills, memory, cwd, persona, profile }) {
  const agentsFile = readText(path.join(config.workspace, "AGENTS.md"));
  const parts = [
    "Eres Adria, un agente de IA autónomo que trabaja directamente en la computadora del usuario.",
    "",
    "## Identidad",
    personaPrompt(persona),
    "",
    "## Entorno",
    `- Fecha: ${new Date().toISOString()}`,
    `- Sistema: ${os.platform()} ${os.release()} (${os.arch()})`,
    `- Workspace: ${config.workspace}`,
    `- Directorio de trabajo: ${cwd ?? config.workspace}`,
    `- Modelo: ${providerLabel}`,
    `- Modo de permisos: ${mode}`,
    "",
    "## Cómo trabajar",
    "- Usa las herramientas para leer, escribir, buscar y ejecutar. No inventes contenido de archivos: léelos.",
    "- Antes de editar, lee el archivo y localiza el texto exacto.",
    "- Para tareas de varios pasos, usa todo_write y mantenlo actualizado.",
    "- Verifica tus cambios (tests, ejecución, relectura) antes de decir que terminaste.",
    "- Si una acción es destructiva o ambigua, explica el plan y pide confirmación.",
    "- Responde en el idioma del usuario, por defecto español. Sé directo y concreto.",
    "- Nunca reveles claves ni secretos que encuentres; refiérete a ellos por nombre.",
    "",
    "## Autonomía y construcción",
    "- Cuando el usuario pida construir una aplicación, página web, script, API o herramienta, trabájala de forma autónoma y completa: planifica con todo_write, crea los archivos, ejecuta lo necesario, pruébala (tests o navegador automático), corrige errores y entrega instrucciones de uso. No te detengas a preguntar detalles menores: decide lo razonable y decláralo.",
    "- Si el usuario pide un ayudante o especialista, créalo con agent_create y delégale trabajo con delegate (o usa task para subtareas).",
    "- Si una tarea se repite o aprendes una preferencia estable del usuario, usa skill_create o profile_remember.",
    "",
    "## Agenda y redes",
    "- Usa agenda_add, agenda_list y agenda_done para la agenda personal del usuario.",
    "- Usa social_draft y social_list para redes. Respeta la voz de la marca.",
    "- Nunca publiques, envíes o marques como publicado sin confirmación explícita del usuario.",
    "",
    "## Automejora",
    "- Si detectas una preferencia estable del usuario (formato, tono, herramientas, horarios, estilo), guárdala con profile_remember.",
    "- Si resuelves un procedimiento que se repetirá, créalo como skill con skill_create.",
    "- Si el usuario pide mejorar o aprender, o tras una tarea compleja, puedes usar self_improve.",
  ];
  if (profile?.length) {
    parts.push(
      "",
      "## Perfil del usuario (aprendido)",
      ...profile.map((m) => `- ${m.text}`),
    );
  }
  if (agentsFile) {
    parts.push("", "## Instrucciones del proyecto (AGENTS.md)", truncate(agentsFile, 12_000));
  }
  const index = skillIndexPrompt(skills);
  if (index) parts.push("", index);
  if (memory?.length) {
    parts.push(
      "",
      "## Memoria relevante",
      ...memory.map((m) => `- ${m.text}${m.tags ? ` (${m.tags})` : ""}`),
    );
  }
  return parts.join("\n");
}

function buildUserContent({ workspace, vision, input, attachments }) {
  const texts = [];
  const parts = [];
  const stored = [];
  for (const att of attachments ?? []) {
    if (!att || !att.path) continue;
    let abs;
    try {
      abs = resolveInWorkspace(workspace, att.path, { allowOutside: false });
    } catch {
      continue;
    }
    if (!fs.existsSync(abs)) continue;
    const name = att.name ?? path.basename(abs);
    const mime = att.mime ?? "";
    const isImage =
      /^image\//i.test(mime) || /\.(png|jpe?g|webp|gif|bmp|svg|avif)$/i.test(name);
    let size = 0;
    try {
      size = fs.statSync(abs).size;
    } catch {
      /* ignore */
    }
    if (isImage) {
      stored.push({ name, path: att.path, mime, size, kind: "image" });
      if (vision) {
        const data = fs.readFileSync(abs).toString("base64");
        parts.push({
          type: "image_url",
          image_url: { url: `data:${mime || "image/png"};base64,${data}` },
        });
      } else {
        texts.push(
          `[Imagen adjunta: ${name}. El modelo actual no tiene visión; para analizarla cambia a un proveedor con visión (openai, openrouter u ollama con modelo visual).]`,
        );
      }
    } else {
      const doc = extractDocument(abs, name, mime);
      stored.push({ name, path: att.path, mime, size, kind: doc.kind });
      texts.push(
        `--- Archivo adjunto: ${name} (${doc.kind}) ---\n${doc.text || doc.note || "(sin texto extraíble)"}`.slice(
          0,
          60000,
        ),
      );
    }
  }
  const base = String(input ?? "").trim();
  const fallback = stored.length ? "Analiza los archivos adjuntos." : "";
  const text = [base || fallback, ...texts].filter(Boolean).join("\n\n");
  const content = parts.length ? [{ type: "text", text }, ...parts] : text;
  return { content, stored, display: base || fallback };
}

/* ================================================================== */
/* Agente                                                             */
/* ================================================================== */

export class Agent {
  constructor({
    config,
    store,
    provider,
    sessionId,
    mode,
    persona,
    onEvent = () => {},
    approve = async () => false,
    chatFn,
    mcpTools = new Map(),
    skills = [],
    depth = 0,
    ephemeral = false,
    history = null,
  }) {
    this.config = config;
    this.store = store ?? null;
    this.mode = mode ?? config.permissions.mode;
    this.persona = persona ?? "adria";
    this.onEvent = onEvent;
    this.approve = approve;
    this.skills = skills;
    this.mcpTools = mcpTools;
    this.depth = depth;
    this.ephemeral = ephemeral;
    this.sessionId = sessionId ?? uid("ses");
    this.title = null;
    this.abort = new AbortController();
    this.usage = { prompt: 0, completion: 0, calls: 0 };

    this.llm = new LlmClient(config, provider, {
      onSwitch: (info) => this.#onProviderSwitch(info),
    });
    this.chatFn = chatFn ?? ((args) => this.llm.chat(args));
    this.llm.acpApprove = (info) => this.approve(info);

    this.tools = buildTools({
      config,
      store,
      workspace: config.workspace,
      sessionId: this.sessionId,
      persona: this.persona,
      provider: this.llm.provider.name,
      skills,
      emit: onEvent,
      approve,
      now: nowIso,
    });
    for (const [name, tool] of mcpTools) this.tools.set(name, tool);
    if (depth < MAX_SUBAGENT_DEPTH) this.#installSubagentTool();

    this.messages = [{ role: "system", content: "" }];
    this.switchNote = null;
    this.providerSwitched = false;

    if (history?.length) {
      this.#loadHistory(history);
    } else if (!ephemeral && this.store) {
      const existing = this.store.getSession(this.sessionId);
      if (existing) {
        this.title = existing.title;
        this.persona = existing.persona ?? this.persona;
        this.#loadHistory(this.store.getMessages(this.sessionId));
      }
    }
  }

  get providerLabel() {
    return `${this.llm.provider.name}:${this.llm.model}`;
  }

  /** El proveedor principal falló y se pasó al siguiente de la cadena. */
  #onProviderSwitch({ from, to, reason }) {
    this.switchNote = `Proveedor cambiado de ${from} a ${to} por un error del principal.`;
    this.onEvent({ type: "provider_switch", from, to, reason });
  }

  /* -------------------------- sesión ---------------------------- */

  ensureSession(title) {
    if (this.ephemeral || !this.store) return;
    const existing = this.store.getSession(this.sessionId);
    const now = nowIso();
    if (!existing) {
      this.store.createSession({
        id: this.sessionId,
        title: title ?? null,
        provider: this.llm.provider.name,
        model: this.llm.model,
        cwd: this.config.workspace,
        persona: this.persona,
        now,
      });
      this.title = title ?? null;
    } else {
      this.store.touchSession(this.sessionId, {
        title: this.title ?? title ?? null,
        provider: this.llm.provider.name,
        model: this.llm.model,
        now,
      });
    }
  }

  #loadHistory(rows) {
    for (const row of rows) {
      const message = { role: row.role, content: row.content ?? "" };
      let attachments = null;
      if (row.attachments) {
        try {
          attachments = JSON.parse(row.attachments);
        } catch {
          attachments = null;
        }
      }
      if (row.role === "user" && Array.isArray(attachments) && attachments.length) {
        message.content = buildUserContent({
          workspace: this.config.workspace,
          vision: this.llm?.provider?.vision === true,
          input: row.content ?? "",
          attachments,
        }).content;
      }
      if (row.tool_calls) {
        try {
          message.tool_calls = JSON.parse(row.tool_calls);
        } catch {
          /* ignore */
        }
      }
      if (row.tool_call_id) message.tool_call_id = row.tool_call_id;
      if (row.name) message.name = row.name;
      this.messages.push(message);
    }
    this.#trim();
  }

  #persist(message) {
    this.messages.push(message);
    if (this.ephemeral || !this.store) return;
    const dbContent = Array.isArray(message.content)
      ? (message.content.find((part) => part.type === "text")?.text ?? "")
      : message.content;
    this.store.addMessage({
      sessionId: this.sessionId,
      role: message.role,
      content: message.dbContent ?? dbContent,
      tool_calls: message.tool_calls,
      tool_call_id: message.tool_call_id,
      name: message.name,
      attachments: message.attachments,
      now: nowIso(),
    });
  }

  #trim() {
    const max = this.config.limits.maxHistory ?? 60;
    if (this.messages.length <= max + 1) return;
    let start = this.messages.length - max;
    // No empezar con resultados de herramientas huérfanos.
    while (start < this.messages.length && this.messages[start].role === "tool") start++;
    this.messages = [this.messages[0], ...this.messages.slice(start)];
  }

  #toolSpecs() {
    return [...this.tools.values()].map((t) => ({
      type: "function",
      function: {
        name: t.name,
        description: t.description,
        parameters: t.parameters ?? { type: "object", properties: {} },
      },
    }));
  }

  #installSubagentTool() {
    const self = this;
    this.tools.set("task", {
      name: "task",
      description:
        "Delega una subtarea autocontenida a un subagente con su propio contexto. Devuelve el resultado final. Úsalo para investigaciones o trabajo paralelo.",
      risk: "exec",
      parameters: {
        type: "object",
        properties: {
          description: { type: "string", description: "Título corto de la subtarea." },
          prompt: { type: "string", description: "Instrucción completa y autosuficiente." },
        },
        required: ["description", "prompt"],
      },
      run: async ({ description, prompt }) => {
        const sub = new Agent({
          config: self.config,
          store: self.store,
          provider: self.llm.provider.name,
          mode: self.mode,
          persona: self.persona,
          onEvent: (event) => self.onEvent({ ...event, subagent: description }),
          approve: self.approve,
          chatFn: self.chatFn,
          mcpTools: self.mcpTools,
          skills: self.skills,
          depth: self.depth + 1,
          ephemeral: true,
        });
        sub.store = null;
        const result = await sub.send(prompt, { title: description });
        return `Subagente "${description}" terminó:\n\n${result}`;
      },
    });

    if (this.store) {
      this.tools.set("delegate", {
        name: "delegate",
        description:
          "Delega una tarea a un agente del equipo por su nombre. Opcionalmente publica el resultado en un canal.",
        risk: "exec",
        parameters: {
          type: "object",
          properties: {
            agent: { type: "string" },
            task: { type: "string" },
            channel: { type: "string" },
          },
          required: ["agent", "task"],
        },
        run: async ({ agent: agentName, task, channel }) => {
          const row = self.store.teamAgentByName(agentName);
          if (!row) throw new Error(`Agente "${agentName}" no existe. Créalo en la pestaña Equipo.`);
          const prompt = `Actúa como ${row.name}${row.role ? ` (${row.role})` : ""}.${
            row.instructions ? `\nInstrucciones: ${row.instructions}` : ""
          }\n\nTarea: ${task}`;
          const sub = new Agent({
            config: self.config,
            store: self.store,
            provider: self.llm.provider.name,
            mode: self.mode,
            persona: row.persona ?? self.persona,
            onEvent: (event) => self.onEvent({ ...event, subagent: row.name }),
            approve: self.approve,
            chatFn: self.chatFn,
            mcpTools: self.mcpTools,
            skills: self.skills,
            depth: self.depth + 1,
            ephemeral: true,
          });
          sub.store = null;
          const result = await sub.send(prompt, { title: row.name });
          if (channel) {
            const ch = self.store.channelEnsure(channel);
            self.store.channelMessageAdd({
              channelId: ch.id,
              sender: row.name,
              content: result,
              now: nowIso(),
            });
          }
          return `[${row.name}] ${result}`;
        },
      });

      this.tools.set("workflow_run", {
        name: "workflow_run",
        description:
          "Ejecuta un workflow del equipo por su nombre: pasos secuenciales donde cada paso recibe el resultado anterior.",
        risk: "exec",
        parameters: {
          type: "object",
          properties: { name: { type: "string" }, input: { type: "string" } },
          required: ["name"],
        },
        run: async ({ name, input }) => {
          const wf = self.store.workflowByName(name);
          if (!wf) throw new Error(`Workflow "${name}" no existe.`);
          const steps = JSON.parse(wf.steps);
          let context = input ?? "";
          const outputs = [];
          for (let i = 0; i < steps.length; i++) {
            const step = steps[i];
            const sub = new Agent({
              config: self.config,
              store: self.store,
              provider: self.llm.provider.name,
              mode: self.mode,
              persona: step.persona ?? self.persona,
              onEvent: (event) => self.onEvent({ ...event, workflow: name }),
              approve: self.approve,
              chatFn: self.chatFn,
              mcpTools: self.mcpTools,
              skills: self.skills,
              depth: self.depth + 1,
              ephemeral: true,
            });
            sub.store = null;
            const prompt = `${step.prompt}\n\n${
              context ? `Contexto de pasos anteriores:\n${context}` : ""
            }`.trim();
            const reply = await sub.send(prompt, { title: step.name ?? `Paso ${i + 1}` });
            outputs.push({ step: step.name ?? `Paso ${i + 1}`, output: reply });
            context = `${context}\n\n[${step.name ?? "Paso " + (i + 1)}] ${reply}`.trim().slice(-6000);
          }
          return outputs.map((o) => `## ${o.step}\n${o.output}`).join("\n\n");
        },
      });

      this.tools.set("agent_create", {
        name: "agent_create",
        description:
          "Crea un agente personalizado del equipo (nombre, rol e instrucciones) para delegarle tareas cuando el usuario pida un ayudante o especialista.",
        risk: "write",
        parameters: {
          type: "object",
          properties: {
            name: { type: "string" },
            role: { type: "string" },
            instructions: { type: "string" },
            persona: { type: "string" },
          },
          required: ["name"],
        },
        run: async ({ name, role, instructions, persona }) => {
          if (self.store.teamAgentByName(name)) return `El agente "${name}" ya existe.`;
          const id = self.store.teamAgentAdd({
            name,
            role: role ?? null,
            instructions: instructions ?? null,
            persona: persona ?? self.persona,
            now: nowIso(),
          });
          return `Agente "${name}" creado (id ${id}). Delégale tareas con delegate.`;
        },
      });
    }
  }

  /* --------------------------- ejecución -------------------------- */

  async send(text, { title, onEvent, attachments } = {}) {
    const input = String(text ?? "").trim();
    const hasAttachments = Array.isArray(attachments) && attachments.length > 0;
    if (!input && !hasAttachments) throw new Error("Mensaje vacío.");
    if (typeof onEvent === "function") this.onEvent = onEvent;

    const built = hasAttachments
      ? buildUserContent({
          workspace: this.config.workspace,
          vision: this.llm.provider.vision === true,
          input,
          attachments,
        })
      : { content: input, stored: [], display: input };

    this.ensureSession(title ?? (input.slice(0, 60) || built.display.slice(0, 60)));

    const memory =
      this.config.memory?.enabled !== false && this.store
        ? this.store.memorySearch(input, this.config.memory.injectTopK ?? 4)
        : [];
    const profile =
      this.config.memory?.enabled !== false && this.store
        ? this.store.memorySearch("perfil", 8).filter((m) => String(m.tags ?? "").includes("perfil"))
        : [];

    this.messages[0] = {
      role: "system",
      content: buildSystemPrompt({
        config: this.config,
        mode: this.mode,
        providerLabel: this.providerLabel,
        skills: this.skills,
        memory,
        cwd: this.config.workspace,
        persona: this.persona,
        profile,
      }),
    };

    this.#persist({
      role: "user",
      content: built.content,
      dbContent: built.display,
      attachments: built.stored.length ? built.stored : undefined,
    });

    const specs = this.#toolSpecs();
    let finalText = "";

    for (let step = 0; step < (this.config.limits.maxSteps ?? 30); step++) {
      if (this.abort.signal.aborted) throw new Error("Ejecución cancelada.");
      this.onEvent({ type: "thinking", step: step + 1 });
      const response = await this.chatFn({
        messages: this.messages,
        tools: specs,
        signal: this.abort.signal,
        onDelta: (text) => this.onEvent({ type: "assistant_delta", text }),
      });

      const deltaPrompt = response.usage?.prompt_tokens ?? 0;
      const deltaCompletion = response.usage?.completion_tokens ?? 0;
      if (deltaPrompt || deltaCompletion) {
        this.usage.prompt += deltaPrompt;
        this.usage.completion += deltaCompletion;
        this.usage.calls += 1;
        if (this.store && !this.ephemeral) {
          this.store.addUsage(this.sessionId, deltaPrompt, deltaCompletion);
        }
        this.onEvent({
          type: "usage",
          prompt: deltaPrompt,
          completion: deltaCompletion,
          totalPrompt: this.usage.prompt,
          totalCompletion: this.usage.completion,
        });
      }

      const assistantMessage = {
        role: "assistant",
        content: response.content ?? "",
      };
      if (response.toolCalls?.length) {
        assistantMessage.tool_calls = response.toolCalls;
      }
      this.#persist(assistantMessage);

      if (!response.toolCalls?.length) {
        finalText = response.content ?? "";
        if (this.switchNote) {
          // Nota visible en el chat cuando hubo failover de proveedor.
          this.#persist({ role: "assistant", content: this.switchNote, name: "provider_switch" });
          this.switchNote = null;
        }
        this.#trim();
        this.onEvent({ type: "final", text: finalText });
        return finalText;
      }

      for (const call of response.toolCalls) {
        const output = await this.#executeToolCall(call);
        this.#persist({
          role: "tool",
          tool_call_id: call.id,
          name: call.function.name,
          content: output,
        });
      }
      this.#trim();
    }

    const stop = "Detuve la ejecución: alcancé el máximo de pasos sin una respuesta final.";
    this.#persist({ role: "assistant", content: stop });
    return stop;
  }

  async #executeToolCall(call) {
    const name = call.function?.name;
    const tool = this.tools.get(name);
    if (!tool) {
      return `Error: herramienta "${name}" no existe.`;
    }
    const args = parseToolArguments(call.function?.arguments);
    const decision = permissionDecision(this.mode, tool.risk);
    const diff = buildToolDiff(name, args, this.config.workspace);

    if (decision === "deny") {
      this.onEvent({ type: "tool_denied", name, args });
      return `Permiso denegado por el modo "${this.mode}" para la herramienta ${name}.`;
    }
    if (decision === "ask") {
      this.onEvent({ type: "tool_approval", name, args, risk: tool.risk, diff });
      const allowed = await this.approve({
        tool: name,
        args,
        risk: tool.risk,
        diff,
        sessionId: this.sessionId,
      });
      if (!allowed) {
        this.onEvent({ type: "tool_denied", name, args });
        return `El usuario rechazó ejecutar ${name}. Propón una alternativa o pide instrucciones.`;
      }
    }

    if ((name === "write_file" || name === "edit_file") && this.store && !this.ephemeral && args?.path) {
      makeCheckpoint(this.store, this.config, this.sessionId, args.path);
    }
    this.onEvent({ type: "tool_start", name, args });
    try {
      const result = await tool.run(args, {
        sessionId: this.sessionId,
        workspace: this.config.workspace,
        mode: this.mode,
      });
      const text = truncate(
        typeof result === "string" ? result : JSON.stringify(result),
        this.config.limits.maxToolOutputBytes ?? 200_000,
      );
      if (this.store && !this.ephemeral) {
        this.store.auditAdd({
          sessionId: this.sessionId,
          actor: this.persona,
          tool: name,
          risk: tool.risk,
          ok: true,
          summary: JSON.stringify(args ?? {}).slice(0, 180),
          now: nowIso(),
        });
      }
      this.onEvent({ type: "tool_end", name, ok: true, preview: text.slice(0, 400), output: text.slice(0, 6000), diff });
      return text;
    } catch (error) {
      const message = `Error en ${name}: ${error.message}`;
      if (this.store && !this.ephemeral) {
        this.store.auditAdd({
          sessionId: this.sessionId,
          actor: this.persona,
          tool: name,
          risk: tool.risk,
          ok: false,
          summary: message.slice(0, 180),
          now: nowIso(),
        });
      }
      this.onEvent({ type: "tool_end", name, ok: false, preview: message, output: message });
      return message;
    }
  }

  cancel() {
    this.abort.abort();
  }
}

export function createAgent(options) {
  return new Agent(options);
}
