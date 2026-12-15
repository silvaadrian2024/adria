import { DatabaseSync } from "node:sqlite";
import { ensureDir } from "./util.js";
import path from "node:path";

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS sessions (
  id          TEXT PRIMARY KEY,
  title       TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  provider    TEXT,
  model       TEXT,
  cwd         TEXT,
  persona     TEXT NOT NULL DEFAULT 'adria',
  prompt_tokens     INTEGER NOT NULL DEFAULT 0,
  completion_tokens INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS messages (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id   TEXT NOT NULL,
  role         TEXT NOT NULL,
  content      TEXT,
  tool_calls   TEXT,
  tool_call_id TEXT,
  name         TEXT,
  attachments  TEXT,
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, id);

CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  type       TEXT NOT NULL,
  data       TEXT,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_session ON events(session_id, id);

CREATE TABLE IF NOT EXISTS memory (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  text       TEXT NOT NULL,
  tags       TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS todos (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT NOT NULL,
  text       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_todos_session ON todos(session_id);
`;

const SCHEMA_V2 = `
CREATE TABLE IF NOT EXISTS agenda (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  notes      TEXT,
  start_at   TEXT NOT NULL,
  end_at     TEXT,
  kind       TEXT NOT NULL DEFAULT 'evento',
  status     TEXT NOT NULL DEFAULT 'pendiente',
  remind_at  TEXT,
  reminded   INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_agenda_start ON agenda(start_at);

CREATE TABLE IF NOT EXISTS social_posts (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  channel      TEXT NOT NULL,
  content      TEXT NOT NULL,
  media        TEXT,
  scheduled_at TEXT,
  status       TEXT NOT NULL DEFAULT 'borrador',
  notified     INTEGER NOT NULL DEFAULT 0,
  created_at   TEXT NOT NULL,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_social_status ON social_posts(status, scheduled_at);

CREATE TABLE IF NOT EXISTS team_agents (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  name         TEXT NOT NULL,
  role         TEXT,
  instructions TEXT,
  persona      TEXT NOT NULL DEFAULT 'adria',
  created_at   TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channels (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL UNIQUE,
  topic      TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS channel_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  channel_id INTEGER NOT NULL,
  sender     TEXT NOT NULL,
  content    TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_channel_messages ON channel_messages(channel_id, id);
CREATE TABLE IF NOT EXISTS workflows (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  steps      TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS workflow_runs (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  workflow_id INTEGER,
  status      TEXT NOT NULL,
  result      TEXT,
  created_at  TEXT NOT NULL,
  finished_at TEXT
);
CREATE TABLE IF NOT EXISTS insights (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL,
  title      TEXT NOT NULL,
  content    TEXT,
  status     TEXT NOT NULL DEFAULT 'nuevo',
  created_at TEXT NOT NULL,
  applied_at TEXT
);
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
CREATE TABLE IF NOT EXISTS code_proposals (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  title      TEXT NOT NULL,
  rationale  TEXT,
  changes    TEXT,
  status     TEXT NOT NULL DEFAULT 'propuesto',
  result     TEXT,
  created_at TEXT NOT NULL,
  applied_at TEXT
);
CREATE TABLE IF NOT EXISTS installed_plugins (
  id           TEXT PRIMARY KEY,
  installed_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  name       TEXT NOT NULL,
  role       TEXT NOT NULL DEFAULT 'invitado',
  token      TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS audit_log (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id TEXT,
  actor      TEXT,
  tool       TEXT NOT NULL,
  risk       TEXT,
  ok         INTEGER NOT NULL DEFAULT 1,
  summary    TEXT,
  created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS checkpoints (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  session_id  TEXT,
  path        TEXT NOT NULL,
  backup_path TEXT,
  existed     INTEGER NOT NULL DEFAULT 1,
  bytes       INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
`;

export class Store {
  constructor(dbPath) {
    ensureDir(path.dirname(dbPath));
    this.db = new DatabaseSync(dbPath);
    this.db.exec(SCHEMA);
    this.db.exec(SCHEMA_V2);
    // Migración para bases de datos creadas antes de las métricas de uso.
    for (const column of ["prompt_tokens", "completion_tokens"]) {
      try {
        this.db.exec(`ALTER TABLE sessions ADD COLUMN ${column} INTEGER NOT NULL DEFAULT 0`);
      } catch {
        /* ya existe */
      }
    }
    try {
      this.db.exec(`ALTER TABLE sessions ADD COLUMN persona TEXT NOT NULL DEFAULT 'adria'`);
    } catch {
      /* ya existe */
    }
    try {
      this.db.exec(`ALTER TABLE messages ADD COLUMN attachments TEXT`);
    } catch {
      /* ya existe */
    }
    try {
      this.db.exec(`ALTER TABLE workflows ADD COLUMN trigger TEXT`);
    } catch {
      /* ya existe */
    }
    this.db
      .prepare(`INSERT OR IGNORE INTO channels (name, topic, created_at) VALUES (?, ?, ?)`)
      .run("general", "Canal general del equipo", new Date().toISOString());
    this.dbPath = dbPath;
    this._stmts = new Map();
  }

  #s(sql) {
    let stmt = this._stmts.get(sql);
    if (!stmt) {
      stmt = this.db.prepare(sql);
      this._stmts.set(sql, stmt);
    }
    return stmt;
  }

  close() {
    try {
      this.db.close();
    } catch {
      /* ignore */
    }
  }

  /* ---------------------------- sesiones ---------------------------- */

  createSession({ id, title, provider, model, cwd, persona, now }) {
    this.#s(
      `INSERT INTO sessions (id, title, created_at, updated_at, provider, model, cwd, persona)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, title ?? null, now, now, provider ?? null, model ?? null, cwd ?? null, persona ?? "adria");
    return this.getSession(id);
  }

  getSession(id) {
    return this.#s(`SELECT * FROM sessions WHERE id = ?`).get(id) ?? null;
  }

  touchSession(id, { title, provider, model, now } = {}) {
    const current = this.getSession(id);
    if (!current) return null;
    this.#s(
      `UPDATE sessions
         SET updated_at = ?, title = COALESCE(?, title),
             provider = COALESCE(?, provider), model = COALESCE(?, model)
       WHERE id = ?`,
    ).run(now, title ?? null, provider ?? null, model ?? null, id);
    return this.getSession(id);
  }

  listSessions(limit = 30) {
    return this.#s(
      `SELECT s.*, (SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id) AS message_count
         FROM sessions s ORDER BY updated_at DESC LIMIT ?`,
    ).all(limit);
  }

  deleteSession(id) {
    this.#s(`DELETE FROM messages WHERE session_id = ?`).run(id);
    this.#s(`DELETE FROM todos WHERE session_id = ?`).run(id);
    this.#s(`DELETE FROM sessions WHERE id = ?`).run(id);
  }

  /* ---------------------------- mensajes ---------------------------- */

  addMessage({ sessionId, role, content, tool_calls, tool_call_id, name, attachments, now }) {
    const result = this.#s(
      `INSERT INTO messages (session_id, role, content, tool_calls, tool_call_id, name, attachments, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      sessionId,
      role,
      content ?? null,
      tool_calls ? JSON.stringify(tool_calls) : null,
      tool_call_id ?? null,
      name ?? null,
      attachments ? JSON.stringify(attachments) : null,
      now,
    );
    return Number(result.lastInsertRowid);
  }

  getMessages(sessionId, limit = 500) {
    return this.#s(
      `SELECT * FROM messages WHERE session_id = ? ORDER BY id ASC LIMIT ?`,
    ).all(sessionId, limit);
  }

  /* ----------------------------- eventos ---------------------------- */

  addEvent({ sessionId, type, data, now }) {
    this.#s(
      `INSERT INTO events (session_id, type, data, created_at) VALUES (?, ?, ?, ?)`,
    ).run(sessionId ?? null, type, data ? JSON.stringify(data) : null, now);
  }

  addUsage(sessionId, promptTokens, completionTokens) {
    this.#s(
      `UPDATE sessions
          SET prompt_tokens = prompt_tokens + ?,
              completion_tokens = completion_tokens + ?
        WHERE id = ?`,
    ).run(promptTokens ?? 0, completionTokens ?? 0, sessionId);
  }

  /* ----------------------------- memoria ---------------------------- */

  memoryAdd({ text, tags, now }) {
    const result = this.#s(
      `INSERT INTO memory (text, tags, created_at) VALUES (?, ?, ?)`,
    ).run(text, tags ?? null, now);
    return Number(result.lastInsertRowid);
  }

  memorySearch(query, limit = 5) {
    const q = String(query ?? "").trim();
    if (!q) {
      return this.#s(`SELECT * FROM memory ORDER BY id DESC LIMIT ?`).all(limit);
    }
    const like = `%${q}%`;
    return this.#s(
      `SELECT * FROM memory WHERE text LIKE ? OR tags LIKE ? ORDER BY id DESC LIMIT ?`,
    ).all(like, like, limit);
  }

  memoryList(limit = 50) {
    return this.#s(`SELECT * FROM memory ORDER BY id DESC LIMIT ?`).all(limit);
  }

  memoryDelete(id) {
    this.#s(`DELETE FROM memory WHERE id = ?`).run(id);
  }

  /* ------------------------------ todos ----------------------------- */

  todoReplace(sessionId, items, now) {
    this.#s(`DELETE FROM todos WHERE session_id = ?`).run(sessionId);
    const stmt = this.#s(
      `INSERT INTO todos (session_id, text, status, created_at) VALUES (?, ?, ?, ?)`,
    );
    for (const item of items) stmt.run(sessionId, item.text, item.status ?? "pending", now);
  }

  todoList(sessionId) {
    return this.#s(`SELECT * FROM todos WHERE session_id = ? ORDER BY id ASC`).all(sessionId);
  }

  /* ----------------------------- agenda ----------------------------- */

  agendaAdd({ title, notes, start_at, end_at, kind, remind_at, now }) {
    const result = this.#s(
      `INSERT INTO agenda (title, notes, start_at, end_at, kind, status, remind_at, created_at)
       VALUES (?, ?, ?, ?, ?, 'pendiente', ?, ?)`,
    ).run(title, notes ?? null, start_at, end_at ?? null, kind ?? "evento", remind_at ?? null, now);
    return this.agendaGet(Number(result.lastInsertRowid));
  }

  agendaGet(id) {
    return this.#s(`SELECT * FROM agenda WHERE id = ?`).get(id) ?? null;
  }

  agendaList({ from, to, limit = 100 } = {}) {
    if (from && to) {
      return this.#s(
        `SELECT * FROM agenda WHERE start_at >= ? AND start_at <= ? ORDER BY start_at ASC LIMIT ?`,
      ).all(from, to, limit);
    }
    return this.#s(`SELECT * FROM agenda ORDER BY start_at ASC LIMIT ?`).all(limit);
  }

  agendaUpdate(id, fields) {
    const current = this.agendaGet(id);
    if (!current) return null;
    const next = { ...current, ...fields };
    this.#s(
      `UPDATE agenda SET title = ?, notes = ?, start_at = ?, end_at = ?, kind = ?,
              status = ?, remind_at = ?, reminded = ?
        WHERE id = ?`,
    ).run(
      next.title,
      next.notes,
      next.start_at,
      next.end_at,
      next.kind,
      next.status,
      next.remind_at,
      Number(next.reminded ?? 0),
      id,
    );
    return this.agendaGet(id);
  }

  agendaDelete(id) {
    this.#s(`DELETE FROM agenda WHERE id = ?`).run(id);
  }

  agendaDueReminders(now) {
    const rows = this.#s(
      `SELECT * FROM agenda
        WHERE status = 'pendiente' AND reminded = 0 AND remind_at IS NOT NULL AND remind_at <= ?
        ORDER BY remind_at ASC LIMIT 20`,
    ).all(now);
    for (const row of rows) {
      this.#s(`UPDATE agenda SET reminded = 1 WHERE id = ?`).run(row.id);
    }
    return rows;
  }

  /* ------------------------------ redes ----------------------------- */

  socialAdd({ channel, content, media, scheduled_at, status, now }) {
    const result = this.#s(
      `INSERT INTO social_posts (channel, content, media, scheduled_at, status, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(channel, content, media ?? null, scheduled_at ?? null, status ?? "borrador", now);
    return this.socialGet(Number(result.lastInsertRowid));
  }

  socialGet(id) {
    return this.#s(`SELECT * FROM social_posts WHERE id = ?`).get(id) ?? null;
  }

  socialList({ status, limit = 100 } = {}) {
    if (status) {
      return this.#s(
        `SELECT * FROM social_posts WHERE status = ? ORDER BY COALESCE(scheduled_at, created_at) ASC LIMIT ?`,
      ).all(status, limit);
    }
    return this.#s(
      `SELECT * FROM social_posts ORDER BY COALESCE(scheduled_at, created_at) ASC LIMIT ?`,
    ).all(limit);
  }

  socialUpdate(id, fields) {
    const current = this.socialGet(id);
    if (!current) return null;
    const next = { ...current, ...fields };
    this.#s(
      `UPDATE social_posts SET channel = ?, content = ?, media = ?, scheduled_at = ?,
              status = ?, notified = ?, published_at = ?
        WHERE id = ?`,
    ).run(
      next.channel,
      next.content,
      next.media,
      next.scheduled_at,
      next.status,
      Number(next.notified ?? 0),
      next.published_at,
      id,
    );
    return this.socialGet(id);
  }

  socialDelete(id) {
    this.#s(`DELETE FROM social_posts WHERE id = ?`).run(id);
  }

  socialDue(now) {
    const rows = this.#s(
      `SELECT * FROM social_posts
        WHERE status = 'programado' AND notified = 0 AND scheduled_at IS NOT NULL AND scheduled_at <= ?
        ORDER BY scheduled_at ASC LIMIT 20`,
    ).all(now);
    for (const row of rows) {
      this.#s(`UPDATE social_posts SET notified = 1 WHERE id = ?`).run(row.id);
    }
    return rows;
  }

  /* ------------------------------ equipo ---------------------------- */

  teamAgents() {
    return this.#s(`SELECT * FROM team_agents ORDER BY id`).all();
  }

  teamAgentByName(name) {
    return this.#s(`SELECT * FROM team_agents WHERE lower(name) = lower(?)`).get(name) ?? null;
  }

  teamAgentAdd({ name, role, instructions, persona, now }) {
    const result = this.#s(
      `INSERT INTO team_agents (name, role, instructions, persona, created_at) VALUES (?, ?, ?, ?, ?)`,
    ).run(name, role ?? null, instructions ?? null, persona ?? "adria", now);
    return Number(result.lastInsertRowid);
  }

  teamAgentDelete(id) {
    this.#s(`DELETE FROM team_agents WHERE id = ?`).run(id);
  }

  channels() {
    return this.#s(
      `SELECT c.*, (SELECT COUNT(*) FROM channel_messages m WHERE m.channel_id = c.id) AS message_count
         FROM channels c ORDER BY c.id`,
    ).all();
  }

  channelGet(id) {
    return this.#s(`SELECT * FROM channels WHERE id = ?`).get(id) ?? null;
  }

  channelEnsure(name) {
    let channel = this.#s(`SELECT * FROM channels WHERE lower(name) = lower(?)`).get(name);
    if (!channel) {
      const result = this.#s(
        `INSERT INTO channels (name, topic, created_at) VALUES (?, ?, ?)`,
      ).run(name, null, new Date().toISOString());
      channel = this.channelGet(Number(result.lastInsertRowid));
    }
    return channel;
  }

  channelAdd(name, topic, now) {
    const result = this.#s(
      `INSERT INTO channels (name, topic, created_at) VALUES (?, ?, ?)`,
    ).run(name, topic ?? null, now);
    return this.channelGet(Number(result.lastInsertRowid));
  }

  channelMessageAdd({ channelId, sender, content, now }) {
    const result = this.#s(
      `INSERT INTO channel_messages (channel_id, sender, content, created_at) VALUES (?, ?, ?, ?)`,
    ).run(channelId, sender, content, now);
    return Number(result.lastInsertRowid);
  }

  channelMessages(channelId, limit = 100) {
    return this.#s(
      `SELECT * FROM channel_messages WHERE channel_id = ? ORDER BY id DESC LIMIT ?`,
    )
      .all(channelId, limit)
      .reverse();
  }

  /* ---------------------------- workflows --------------------------- */

  workflows() {
    return this.#s(`SELECT * FROM workflows ORDER BY id`).all();
  }

  workflowGet(id) {
    return this.#s(`SELECT * FROM workflows WHERE id = ?`).get(id) ?? null;
  }

  workflowByName(name) {
    return this.#s(`SELECT * FROM workflows WHERE lower(name) = lower(?)`).get(name) ?? null;
  }

  workflowAdd(name, steps, now) {
    const result = this.#s(
      `INSERT INTO workflows (name, steps, created_at) VALUES (?, ?, ?)`,
    ).run(name, JSON.stringify(steps), now);
    return this.workflowGet(Number(result.lastInsertRowid));
  }

  workflowDelete(id) {
    this.#s(`DELETE FROM workflows WHERE id = ?`).run(id);
  }

  workflowUpdate(id, fields) {
    const current = this.workflowGet(id);
    if (!current) return null;
    const next = { ...current, ...fields };
    const steps = typeof next.steps === "string" ? next.steps : JSON.stringify(next.steps ?? []);
    const trigger = next.trigger
      ? typeof next.trigger === "string"
        ? next.trigger
        : JSON.stringify(next.trigger)
      : null;
    this.#s(`UPDATE workflows SET name = ?, steps = ?, trigger = ? WHERE id = ?`).run(
      next.name,
      steps,
      trigger,
      id,
    );
    return this.workflowGet(id);
  }

  workflowLastRun(workflowId) {
    return (
      this.#s(`SELECT * FROM workflow_runs WHERE workflow_id = ? ORDER BY id DESC LIMIT 1`).get(
        workflowId,
      ) ?? null
    );
  }

  workflowRunStart(workflowId, now) {
    const result = this.#s(
      `INSERT INTO workflow_runs (workflow_id, status, created_at) VALUES (?, 'ejecutando', ?)`,
    ).run(workflowId, now);
    return Number(result.lastInsertRowid);
  }

  workflowRunFinish(id, status, result, now) {
    this.#s(
      `UPDATE workflow_runs SET status = ?, result = ?, finished_at = ? WHERE id = ?`,
    ).run(status, JSON.stringify(result), now, id);
  }

  workflowRuns(limit = 20) {
    return this.#s(`SELECT * FROM workflow_runs ORDER BY id DESC LIMIT ?`).all(limit);
  }

  /* --------------------------- evolución ---------------------------- */

  insightAdd({ kind, title, content, now }) {
    const result = this.#s(
      `INSERT INTO insights (kind, title, content, created_at) VALUES (?, ?, ?, ?)`,
    ).run(kind, title, content ?? null, now);
    return Number(result.lastInsertRowid);
  }

  insightGet(id) {
    return this.#s(`SELECT * FROM insights WHERE id = ?`).get(id) ?? null;
  }

  insightByTitle(title) {
    return this.#s(`SELECT * FROM insights WHERE lower(title) = lower(?)`).get(title) ?? null;
  }

  insights(limit = 60) {
    return this.#s(`SELECT * FROM insights ORDER BY id DESC LIMIT ?`).all(limit);
  }

  insightSetStatus(id, status, appliedAt = null) {
    this.#s(`UPDATE insights SET status = ?, applied_at = COALESCE(?, applied_at) WHERE id = ?`).run(
      status,
      appliedAt,
      id,
    );
    return this.insightGet(id);
  }

  metaGet(key) {
    return this.#s(`SELECT value FROM meta WHERE key = ?`).get(key)?.value ?? null;
  }

  metaSet(key, value) {
    this.#s(
      `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    ).run(key, String(value));
  }

  /* ------------------------ propuestas de código -------------------- */

  codeProposalAdd({ title, rationale, changes, now }) {
    const result = this.#s(
      `INSERT INTO code_proposals (title, rationale, changes, created_at) VALUES (?, ?, ?, ?)`,
    ).run(title, rationale ?? null, changes, now);
    return Number(result.lastInsertRowid);
  }

  codeProposalGet(id) {
    return this.#s(`SELECT * FROM code_proposals WHERE id = ?`).get(id) ?? null;
  }

  codeProposalByTitle(title) {
    return this.#s(`SELECT * FROM code_proposals WHERE lower(title) = lower(?)`).get(title) ?? null;
  }

  codeProposals(limit = 20) {
    return this.#s(`SELECT * FROM code_proposals ORDER BY id DESC LIMIT ?`).all(limit);
  }

  codeProposalSetStatus(id, status, result = null, appliedAt = null) {
    this.#s(
      `UPDATE code_proposals SET status = ?, result = ?, applied_at = COALESCE(?, applied_at) WHERE id = ?`,
    ).run(status, result, appliedAt, id);
    return this.codeProposalGet(id);
  }

  pluginMarkInstalled(id, now) {
    this.#s(
      `INSERT INTO installed_plugins (id, installed_at) VALUES (?, ?)
       ON CONFLICT(id) DO UPDATE SET installed_at = excluded.installed_at`,
    ).run(id, now);
  }

  pluginMarkRemoved(id) {
    this.#s(`DELETE FROM installed_plugins WHERE id = ?`).run(id);
  }

  pluginsInstalled() {
    return this.#s(`SELECT * FROM installed_plugins`).all();
  }

  /* ---------------------------- miembros ---------------------------- */

  memberAdd({ name, role, token, now }) {
    const result = this.#s(
      `INSERT INTO members (name, role, token, created_at) VALUES (?, ?, ?, ?)`,
    ).run(name, role ?? "invitado", token, now);
    return this.memberGet(Number(result.lastInsertRowid));
  }

  memberGet(id) {
    return this.#s(`SELECT * FROM members WHERE id = ?`).get(id) ?? null;
  }

  memberByToken(token) {
    if (!token) return null;
    return this.#s(`SELECT * FROM members WHERE token = ?`).get(token) ?? null;
  }

  memberList() {
    return this.#s(`SELECT * FROM members ORDER BY id`).all();
  }

  memberDelete(id) {
    this.#s(`DELETE FROM members WHERE id = ?`).run(id);
  }

  /* ----------------------- auditoría y checkpoints ------------------ */

  auditAdd({ sessionId, actor, tool, risk, ok, summary, now }) {
    this.#s(
      `INSERT INTO audit_log (session_id, actor, tool, risk, ok, summary, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    ).run(sessionId ?? null, actor ?? null, tool, risk ?? null, ok ? 1 : 0, summary ?? null, now);
  }

  auditList(limit = 100) {
    return this.#s(`SELECT * FROM audit_log ORDER BY id DESC LIMIT ?`).all(limit);
  }

  checkpointAdd({ sessionId, path: filePath, backupPath, existed, bytes, now }) {
    const result = this.#s(
      `INSERT INTO checkpoints (session_id, path, backup_path, existed, bytes, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
    ).run(sessionId ?? null, filePath, backupPath ?? null, existed ? 1 : 0, bytes ?? 0, now);
    return Number(result.lastInsertRowid);
  }

  checkpointGet(id) {
    return this.#s(`SELECT * FROM checkpoints WHERE id = ?`).get(id) ?? null;
  }

  checkpointList(limit = 50) {
    return this.#s(`SELECT * FROM checkpoints ORDER BY id DESC LIMIT ?`).all(limit);
  }
}

export function openStore(dbPath) {
  return new Store(dbPath);
}
