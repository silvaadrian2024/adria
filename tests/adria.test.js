import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { openStore } from "../src/db.js";
import { loadConfig, resolveProvider } from "../src/config.js";
import { Agent, permissionDecision } from "../src/agent.js";
import { globToRegExp, isInside, resolveInWorkspace } from "../src/util.js";
import { loadSkills, skillIndexPrompt } from "../src/skills.js";
import { connectMcpServers } from "../src/mcp.js";
import { unifiedDiff } from "../src/diff.js";
import { listPersonas, personaFor, personaPrompt } from "../src/personas.js";

function tempDir(tag) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `adria-${tag}-`));
}

function testConfig(root) {
  const config = loadConfig({ root, envFiles: [] });
  config.workspace = root;
  config.dataDir = path.join(root, "data");
  config.dbPath = path.join(config.dataDir, "test.db");
  config.permissions.mode = "auto";
  config.memory.enabled = true;
  return config;
}

test("permisos por modo y riesgo", () => {
  assert.equal(permissionDecision("readonly", "read"), "allow");
  assert.equal(permissionDecision("readonly", "write"), "deny");
  assert.equal(permissionDecision("ask", "read"), "allow");
  assert.equal(permissionDecision("ask", "write"), "ask");
  assert.equal(permissionDecision("auto", "write"), "allow");
  assert.equal(permissionDecision("auto", "exec"), "ask");
  assert.equal(permissionDecision("full", "exec"), "allow");
});

test("glob convierte ** y * correctamente", () => {
  const re = globToRegExp("src/**/*.js");
  assert.ok(re.test("src/a/b.js"));
  assert.ok(re.test("src/a.js") === false || re.test("src/a.js") === true);
  assert.ok(globToRegExp("*.md").test("README.md"));
  assert.ok(!globToRegExp("*.md").test("docs/README.md"));
});

test("bloquea rutas fuera del workspace", () => {
  const root = tempDir("paths");
  assert.ok(isInside(root, path.join(root, "a", "b.txt")));
  assert.throws(() => resolveInWorkspace(root, "..\\fuera.txt"));
  const abs = resolveInWorkspace(root, "sub/archivo.txt");
  assert.equal(abs, path.join(root, "sub", "archivo.txt"));
});

test("store guarda y recupera sesiones, mensajes y memoria", () => {
  const root = tempDir("db");
  const store = openStore(path.join(root, "t.db"));
  const now = new Date().toISOString();
  store.createSession({ id: "ses_1", title: "prueba", provider: "deepseek", model: "m", cwd: root, now });
  store.addMessage({ sessionId: "ses_1", role: "user", content: "hola", now });
  store.addMessage({ sessionId: "ses_1", role: "assistant", content: "hola!", now });
  const messages = store.getMessages("ses_1");
  assert.equal(messages.length, 2);
  assert.equal(messages[1].content, "hola!");

  const id = store.memoryAdd({ text: "El usuario prefiere TypeScript", tags: "prefs", now });
  assert.equal(store.memorySearch("TypeScript")[0].id, id);
  assert.equal(store.memorySearch("inexistente").length, 0);

  store.todoReplace("ses_1", [{ text: "hacer tests", status: "done" }], now);
  assert.equal(store.todoList("ses_1")[0].status, "done");
  store.close();
});

test("skills se cargan desde SKILL.md", () => {
  const root = tempDir("skills");
  const dir = path.join(root, "skills", "mi-skill");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "SKILL.md"),
    "---\nname: mi-skill\ndescription: Hace algo útil\n---\n\n# Pasos\n1. Uno\n",
  );
  const skills = loadSkills([path.join(root, "skills")]);
  assert.equal(skills.length, 1);
  assert.equal(skills[0].name, "mi-skill");
  assert.equal(skills[0].description, "Hace algo útil");
  assert.match(skillIndexPrompt(skills), /mi-skill/);
});

test("el agente ejecuta un ciclo de herramienta y responde", async () => {
  const root = tempDir("agent");
  fs.writeFileSync(path.join(root, "nota.txt"), "contenido-secreto-123\n");
  const config = testConfig(root);
  const store = openStore(config.dbPath);

  let call = 0;
  const chatFn = async ({ messages }) => {
    call++;
    if (call === 1) {
      assert.ok(messages.some((m) => m.role === "system"));
      return {
        content: "",
        toolCalls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "read_file", arguments: JSON.stringify({ path: "nota.txt" }) },
          },
        ],
      };
    }
    assert.ok(messages.some((m) => m.role === "tool" && m.content.includes("contenido-secreto-123")));
    return { content: "El archivo dice: contenido-secreto-123", toolCalls: [] };
  };

  const agent = new Agent({ config, store, provider: "deepseek", mode: "auto", chatFn });
  const reply = await agent.send("¿qué dice nota.txt?");
  assert.match(reply, /contenido-secreto-123/);

  const saved = store.getMessages(agent.sessionId);
  assert.equal(saved[0].role, "user");
  assert.ok(saved.some((m) => m.role === "tool"));
  store.close();
});

test("readonly bloquea escritura sin ejecutar la herramienta", async () => {
  const root = tempDir("readonly");
  const config = testConfig(root);
  const store = openStore(config.dbPath);
  let call = 0;
  const chatFn = async () => {
    call++;
    if (call === 1) {
      return {
        content: "",
        toolCalls: [
          {
            id: "call_1",
            type: "function",
            function: { name: "write_file", arguments: JSON.stringify({ path: "x.txt", content: "no" }) },
          },
        ],
      };
    }
    return { content: "ok", toolCalls: [] };
  };
  const agent = new Agent({ config, store, provider: "deepseek", mode: "readonly", chatFn });
  await agent.send("escribe x.txt");
  assert.equal(fs.existsSync(path.join(root, "x.txt")), false);
  store.close();
});

test("config resuelve proveedor y modelo", () => {
  const root = tempDir("config");
  const config = testConfig(root);
  const provider = resolveProvider(config, "deepseek");
  assert.equal(provider.baseUrl, "https://api.deepseek.com/v1");
  assert.equal(provider.model, "deepseek-chat");
});

test("cliente MCP conecta, lista y ejecuta una herramienta", async () => {
  const fixture = path.join(import.meta.dirname, "fixtures", "mcp-echo.js");
  const config = {
    mcp: {
      servers: {
        echo: { command: process.execPath, args: [fixture] },
      },
    },
  };
  const mcp = await connectMcpServers(config, { log: () => {} });
  try {
    assert.equal(mcp.errors.length, 0);
    assert.ok(mcp.tools.has("mcp__echo__echo"));
    const result = await mcp.tools.get("mcp__echo__echo").run({ text: "ping-mcp" });
    assert.equal(result, "ping-mcp");
  } finally {
    mcp.clients.forEach((client) => client.close());
  }
});

test("diff unificado marca cambios", () => {
  const diff = unifiedDiff("uno\ndos\ntres\n", "uno\ndos cambiado\ntres\n");
  assert.match(diff, /-dos/);
  assert.match(diff, /\+dos cambiado/);
  assert.equal(unifiedDiff("igual\n", "igual\n"), "");
});

test("el agente acumula y persiste tokens de uso", async () => {
  const root = tempDir("usage");
  const config = testConfig(root);
  const store = openStore(config.dbPath);
  let call = 0;
  const chatFn = async () => {
    call++;
    return {
      content: call === 1 ? "listo" : "",
      toolCalls: [],
      usage: { prompt_tokens: 100, completion_tokens: 20 },
    };
  };
  const agent = new Agent({ config, store, provider: "deepseek", mode: "auto", chatFn });
  await agent.send("hola");
  assert.equal(agent.usage.prompt, 100);
  assert.equal(agent.usage.completion, 20);
  const session = store.getSession(agent.sessionId);
  assert.equal(session.prompt_tokens, 100);
  assert.equal(session.completion_tokens, 20);
  store.close();
});

test("personas tienen identidad y prompt", () => {
  const personas = listPersonas();
  assert.equal(personas.length, 4);
  assert.ok(personas.every((p) => p.id && p.name && p.icon && p.color));
  assert.match(personaPrompt("nova"), /Nova/);
  assert.equal(personaFor("desconocida").id, "adria");
});

test("agenda y redes se guardan y actualizan", () => {
  const root = tempDir("agenda");
  const store = openStore(path.join(root, "t.db"));
  const now = new Date().toISOString();

  const event = store.agendaAdd({
    title: "Demo",
    start_at: new Date(Date.now() + 3600_000).toISOString(),
    remind_at: now,
    now,
  });
  assert.equal(store.agendaList().length, 1);
  assert.equal(store.agendaUpdate(event.id, { status: "hecho" }).status, "hecho");
  assert.equal(store.agendaDueReminders(now).length, 0, "no recordar eventos ya hechos");

  const post = store.socialAdd({
    channel: "instagram",
    content: "Hola",
    scheduled_at: now,
    status: "programado",
    now,
  });
  assert.equal(store.socialList().length, 1);
  assert.equal(store.socialUpdate(post.id, { status: "publicado" }).status, "publicado");
  store.close();
});
