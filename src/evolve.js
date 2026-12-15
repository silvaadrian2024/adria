import fs from "node:fs";
import path from "node:path";
import { LlmClient } from "./llm.js";
import { loadSkills } from "./skills.js";
import { nowIso } from "./util.js";

function parseInsight(insight) {
  try {
    return JSON.parse(insight.content || "{}");
  } catch {
    return { description: insight.content || "", body: insight.content || "" };
  }
}

export function slugifySkill(text) {
  return (
    String(text)
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "skill"
  );
}

/**
 * Revisa las conversaciones recientes con el LLM y extrae mejoras:
 * preferencias del usuario, lecciones, skills y herramientas útiles.
 */
export async function analyzeRecent({ config, store, provider, limit = 120 }) {
  const rows = store.db
    .prepare(
      `SELECT role, name, content, created_at FROM messages
        WHERE content IS NOT NULL AND length(content) > 12
          AND role IN ('user','assistant')
        ORDER BY id DESC LIMIT ?`,
    )
    .all(limit)
    .reverse();
  if (rows.length < 4) {
    return { insights: [], skipped: "Aún no hay suficientes conversaciones para aprender." };
  }
  const transcript = rows
    .map((r) => `[${r.role}${r.name ? `:${r.name}` : ""}] ${String(r.content).slice(0, 700)}`)
    .join("\n")
    .slice(-14000);
  const existing = store
    .insights(80)
    .map((i) => i.title)
    .join("; ");
  const llm = new LlmClient(config, provider);
  const prompt = `Analiza esta transcripción reciente entre el usuario y Adria y extrae mejoras útiles para adaptarte a su forma de trabajar.

Devuelve SOLO JSON válido con esta forma:
{"insights":[{"kind":"preference|lesson|skill|tool","title":"título corto","description":"por qué es útil","body":"contenido o pasos en markdown"}]}

Reglas:
- Máximo 5 insights, concretos y accionables. No repitas estos títulos existentes: ${existing || "(ninguno)"}.
- preference: preferencias estables del usuario (idioma, formato, tono, herramientas, horarios, estilo de trabajo).
- lesson: errores o correcciones que conviene recordar.
- skill: procedimiento repetible que merece una skill (body = pasos markdown).
- tool: herramienta, comando, API o MCP que ayudaría o que se detectó disponible (body = cómo usarla).

Transcripción:
${transcript}`;

  const response = await llm.chat({
    messages: [
      {
        role: "system",
        content: "Eres un analista de procesos. Extraes mejoras accionables y respondes únicamente JSON válido.",
      },
      { role: "user", content: prompt },
    ],
    temperature: 0.2,
    maxTokens: 2200,
  });
  const raw = response.content || "";
  const match = raw.match(/\{[\s\S]*\}/);
  let parsed = { insights: [] };
  try {
    parsed = JSON.parse(match ? match[0] : raw);
  } catch {
    parsed = { insights: [] };
  }
  const saved = [];
  for (const item of (parsed.insights || []).slice(0, 5)) {
    if (!item?.title || !item?.kind) continue;
    const kind = ["preference", "lesson", "skill", "tool"].includes(item.kind) ? item.kind : "lesson";
    const title = String(item.title).slice(0, 120);
    if (store.insightByTitle(title)) continue;
    const id = store.insightAdd({
      kind,
      title,
      content: JSON.stringify({
        description: String(item.description ?? "").slice(0, 600),
        body: String(item.body ?? "").slice(0, 4000),
      }),
      now: nowIso(),
    });
    saved.push(store.insightGet(id));
  }
  store.metaSet("last_evolve", nowIso());
  return { insights: saved, analyzed: rows.length };
}

/** Aplica un insight: preferencias/lecciones → memoria; skills/tools → SKILL.md. */
export function applyInsight({ config, store, skills }, id) {
  const insight = store.insightGet(id);
  if (!insight) throw new Error("Insight no encontrado.");
  const data = parseInsight(insight);
  let applied;

  if (insight.kind === "preference" || insight.kind === "lesson") {
    const text = `${insight.title}: ${data.description || data.body || ""}`.trim().slice(0, 1000);
    const exists = store.memorySearch(insight.title, 5).some((m) => m.text === text);
    if (!exists) {
      store.memoryAdd({
        text,
        tags: insight.kind === "preference" ? "perfil" : "leccion",
        now: nowIso(),
      });
    }
    applied = insight.kind === "preference" ? "Guardado en tu perfil." : "Guardado como lección.";
  } else {
    const slug = slugifySkill(insight.title);
    const dir = config.skills?.dirs?.[0] ?? path.join(config.workspace, "skills");
    const file = path.join(dir, slug, "SKILL.md");
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const description = String(data.description || insight.title).replace(/\s+/g, " ").slice(0, 160);
    const body = [
      "---",
      `name: ${slug}`,
      `description: ${description}`,
      "---",
      "",
      `# ${insight.title}`,
      "",
      data.body || data.description || "",
      "",
    ].join("\n");
    fs.writeFileSync(file, body, "utf8");
    if (Array.isArray(skills)) {
      skills.splice(0, skills.length, ...loadSkills(config.skills.dirs));
    }
    applied = `Skill creada: ${slug}`;
  }
  return { applied, insight: store.insightSetStatus(id, "aplicado", nowIso()) };
}

export async function autoApplyNew({ config, store, skills, insights }) {
  const results = [];
  for (const insight of insights) {
    if (insight.status !== "nuevo") continue;
    try {
      results.push({ id: insight.id, ...applyInsight({ config, store, skills }, insight.id) });
    } catch (error) {
      results.push({ id: insight.id, error: error.message });
    }
  }
  return results;
}
