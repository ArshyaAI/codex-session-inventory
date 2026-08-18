import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const DEFAULT_DB_PATH = join(homedir(), '.codex', 'state_5.sqlite');

const THREAD_SELECT = `
  SELECT
    id,
    title,
    source,
    cwd,
    tokens_used,
    archived,
    created_at,
    updated_at,
    name,
    agent_nickname,
    model,
    reasoning_effort,
    agent_role,
    agent_path,
    thread_source,
    created_at_ms,
    updated_at_ms
  FROM threads
  ORDER BY COALESCE(updated_at_ms, updated_at * 1000) DESC, id ASC
`;

const EDGE_SELECT = `
  SELECT parent_thread_id, child_thread_id, status
  FROM thread_spawn_edges
  ORDER BY child_thread_id ASC
`;

const THREAD_COLUMNS = {
  id: { affinity: 'TEXT', pk: 1 },
  title: { affinity: 'TEXT', notnull: 1 },
  source: { affinity: 'TEXT', notnull: 1 },
  cwd: { affinity: 'TEXT', notnull: 1 },
  tokens_used: { affinity: 'INTEGER', notnull: 1 },
  archived: { affinity: 'INTEGER', notnull: 1 },
  created_at: { affinity: 'INTEGER', notnull: 1 },
  updated_at: { affinity: 'INTEGER', notnull: 1 },
  name: { affinity: 'TEXT', notnull: 0 },
  agent_nickname: { affinity: 'TEXT', notnull: 0 },
  model: { affinity: 'TEXT', notnull: 0 },
  reasoning_effort: { affinity: 'TEXT', notnull: 0 },
  agent_role: { affinity: 'TEXT', notnull: 0 },
  agent_path: { affinity: 'TEXT', notnull: 0 },
  thread_source: { affinity: 'TEXT', notnull: 0 },
  created_at_ms: { affinity: 'INTEGER', notnull: 0 },
  updated_at_ms: { affinity: 'INTEGER', notnull: 0 },
};

const EDGE_COLUMNS = {
  parent_thread_id: { affinity: 'TEXT', notnull: 1 },
  child_thread_id: { affinity: 'TEXT', notnull: 1, pk: 1 },
  status: { affinity: 'TEXT', notnull: 1 },
};

const PARENT_ENTRY_KINDS = ['cli', 'vscode', 'exec', 'app', 'realtime_voice'];

export class UnsupportedSchemaError extends Error {
  constructor(detail) {
    super(`Unsupported Codex state schema: ${detail}. Expected Codex 0.147.x state_5.sqlite; no data was served.`);
    this.name = 'UnsupportedSchemaError';
    this.exitCode = 1;
  }
}

export class DatabaseUnavailableError extends Error {
  constructor(cause, originalError = null) {
    super(`Codex state database unavailable: ${cause}. Nothing was served.`);
    this.name = 'DatabaseUnavailableError';
    this.exitCode = 2;
    this.causeCode = cause;
    if (originalError) this.originalError = originalError;
  }
}

function sqliteAffinity(declaredType) {
  const type = String(declaredType || '').toUpperCase();
  if (type.includes('INT')) return 'INTEGER';
  if (type.includes('CHAR') || type.includes('CLOB') || type.includes('TEXT')) return 'TEXT';
  if (!type || type.includes('BLOB')) return 'BLOB';
  if (type.includes('REAL') || type.includes('FLOA') || type.includes('DOUB')) return 'REAL';
  return 'NUMERIC';
}

function normalizeUnavailableCause(error) {
  const code = String(error?.code || error?.errcode || '').toUpperCase();
  const message = String(error?.message || '').toLowerCase();
  if (code.includes('BUSY') || message.includes('busy')) return 'read locked';
  if (code.includes('LOCKED') || message.includes('locked')) return 'read locked';
  if (code.includes('CANTOPEN') || message.includes('cannot open') || message.includes('unable to open')) {
    return 'path missing or unreadable';
  }
  if (code.includes('IOERR') || message.includes('disk i/o')) return 'I/O error';
  if (code.includes('READONLY') || message.includes('permission')) return 'path unreadable';
  return 'read failure';
}

function asDatabaseError(error) {
  if (error instanceof UnsupportedSchemaError || error instanceof DatabaseUnavailableError) return error;
  return new DatabaseUnavailableError(normalizeUnavailableCause(error), error);
}

function cleanText(value, maxLength = 180) {
  if (value == null) return '';
  return String(value).replace(/\s+/g, ' ').trim().slice(0, maxLength);
}

function requireText(value, field, { allowEmpty = false } = {}) {
  if (typeof value !== 'string') throw new UnsupportedSchemaError(`${field} must contain text`);
  if (!allowEmpty && value.length === 0) throw new UnsupportedSchemaError(`${field} must not be empty`);
  return value;
}

function optionalText(value, field) {
  if (value == null) return null;
  if (typeof value !== 'string') throw new UnsupportedSchemaError(`${field} must contain text or NULL`);
  return value;
}

function requireInteger(value, field, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new UnsupportedSchemaError(`${field} must contain a safe integer from ${min} to ${max}`);
  }
  return value;
}

function optionalInteger(value, field, options = {}) {
  if (value == null) return null;
  return requireInteger(value, field, options);
}

function sourceKind(source) {
  try {
    const parsed = JSON.parse(source);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return 'unknown';
    for (const kind of PARENT_ENTRY_KINDS) {
      if (Object.hasOwn(parsed, kind)) return kind;
    }
    if (parsed.subagent && typeof parsed.subagent === 'object') {
      return cleanText(
        parsed.subagent.thread_spawn?.agent_role
          ?? parsed.subagent.other
          ?? 'subagent',
        48,
      ) || 'subagent';
    }
    return 'unknown';
  } catch {
    return cleanText(source, 48) || 'unknown';
  }
}

function validateTable(db, tableName, expectedColumns) {
  const rows = db.prepare(`PRAGMA table_info(${tableName})`).all();
  if (rows.length === 0) throw new UnsupportedSchemaError(`missing ${tableName} table`);
  const byName = new Map(rows.map((row) => [row.name, row]));

  for (const [columnName, expected] of Object.entries(expectedColumns)) {
    const actual = byName.get(columnName);
    const field = `${tableName}.${columnName}`;
    if (!actual) throw new UnsupportedSchemaError(`missing ${field}`);
    const affinity = sqliteAffinity(actual.type);
    if (affinity !== expected.affinity) {
      throw new UnsupportedSchemaError(`${field} has ${affinity} affinity; expected ${expected.affinity}`);
    }
    if (expected.pk != null && Number(actual.pk) !== expected.pk) {
      throw new UnsupportedSchemaError(`${field} primary-key identity changed`);
    }
    if (expected.notnull != null && Number(actual.notnull) !== expected.notnull) {
      throw new UnsupportedSchemaError(`${field} nullability changed`);
    }
  }
}

function normalizeThreadRow(row, edge) {
  const id = requireText(row.id, 'threads.id');
  const title = requireText(row.title, 'threads.title', { allowEmpty: true });
  const source = requireText(row.source, 'threads.source', { allowEmpty: true });
  const cwd = requireText(row.cwd, 'threads.cwd', { allowEmpty: true });
  const tokens = requireInteger(row.tokens_used, 'threads.tokens_used');
  const archived = requireInteger(row.archived, 'threads.archived', { min: 0, max: 1 });
  const createdSeconds = requireInteger(row.created_at, 'threads.created_at', {
    max: Math.floor(Number.MAX_SAFE_INTEGER / 1000),
  });
  const updatedSeconds = requireInteger(row.updated_at, 'threads.updated_at', {
    max: Math.floor(Number.MAX_SAFE_INTEGER / 1000),
  });
  const createdMilliseconds = optionalInteger(row.created_at_ms, 'threads.created_at_ms');
  const updatedMilliseconds = optionalInteger(row.updated_at_ms, 'threads.updated_at_ms');
  const name = optionalText(row.name, 'threads.name');
  const nickname = optionalText(row.agent_nickname, 'threads.agent_nickname');
  const model = optionalText(row.model, 'threads.model');
  const reasoningEffort = optionalText(row.reasoning_effort, 'threads.reasoning_effort');
  const role = optionalText(row.agent_role, 'threads.agent_role');
  const agentPath = optionalText(row.agent_path, 'threads.agent_path');
  const threadSource = optionalText(row.thread_source, 'threads.thread_source');

  return {
    id,
    parentId: edge?.parentId ?? null,
    edgeStatus: edge?.status ?? null,
    label: cleanText(name) || cleanText(nickname) || cleanText(title) || id.slice(0, 12),
    model: cleanText(model, 80) || 'unknown',
    reasoningEffort: cleanText(reasoningEffort, 32) || null,
    role: cleanText(role, 48) || null,
    nickname: cleanText(nickname, 80) || null,
    agentPath: cleanText(agentPath, 180) || null,
    threadSource: cleanText(threadSource, 32) || null,
    sourceKind: sourceKind(source),
    cwd: cleanText(cwd, 240) || null,
    tokens,
    archived: archived === 1,
    createdAt: createdMilliseconds ?? createdSeconds * 1000,
    updatedAt: updatedMilliseconds ?? updatedSeconds * 1000,
  };
}

function normalizeEdges(rows) {
  const byChild = new Map();
  for (const row of rows) {
    const parentId = requireText(row.parent_thread_id, 'thread_spawn_edges.parent_thread_id');
    const childId = requireText(row.child_thread_id, 'thread_spawn_edges.child_thread_id');
    const status = requireText(row.status, 'thread_spawn_edges.status', { allowEmpty: true });
    byChild.set(childId, { parentId, status: cleanText(status, 48) || null });
  }
  return byChild;
}

export class SessionStore {
  constructor(dbPath = DEFAULT_DB_PATH) {
    this.dbPath = dbPath;
    this.db = null;
    this.lastDataVersion = null;

    try {
      this.#open();
    } catch (error) {
      this.close();
      throw asDatabaseError(error);
    }
  }

  #open() {
    if (!existsSync(this.dbPath)) {
      throw new DatabaseUnavailableError('path missing or unreadable');
    }
    this.db = new DatabaseSync(this.dbPath, { readOnly: true });
    this.db.exec('PRAGMA query_only = ON; PRAGMA trusted_schema = OFF; PRAGMA busy_timeout = 250');
    validateTable(this.db, 'threads', THREAD_COLUMNS);
    validateTable(this.db, 'thread_spawn_edges', EDGE_COLUMNS);
    this.threadStatement = this.db.prepare(THREAD_SELECT);
    this.edgeStatement = this.db.prepare(EDGE_SELECT);
    this.dataVersionStatement = this.db.prepare('PRAGMA data_version');
  }

  #dataVersion() {
    const row = this.dataVersionStatement.get();
    return Number(Object.values(row)[0]);
  }

  #readTransaction() {
    this.db.exec('BEGIN');
    try {
      const threadRows = this.threadStatement.all();
      const edgeRows = this.edgeStatement.all();
      this.db.exec('COMMIT');
      return { threadRows, edgeRows };
    } catch (error) {
      try {
        if (this.db?.isTransaction) this.db.exec('ROLLBACK');
      } catch {
        // The original read error is more useful and is normalized by the caller.
      }
      throw error;
    }
  }

  #readCompleteSnapshot() {
    let lastRead = null;
    let lastBaseline = this.#dataVersion();

    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = this.#dataVersion();
      const rows = this.#readTransaction();
      const after = this.#dataVersion();
      lastRead = rows;
      lastBaseline = before;
      if (before === after) return { ...rows, dataVersion: after };
    }

    // Continuous writes can prevent a stable pair. Returning one complete read
    // with its earlier baseline is safe: the next poll observes the newer
    // data_version and refreshes again. It never marks a hybrid read as current.
    return { ...lastRead, dataVersion: lastBaseline };
  }

  snapshot() {
    try {
      const { threadRows, edgeRows, dataVersion } = this.#readCompleteSnapshot();
      const edges = normalizeEdges(edgeRows);
      const threads = threadRows.map((row) => normalizeThreadRow(row, edges.get(row.id)));
      this.lastDataVersion = dataVersion;
      return {
        generatedAt: Date.now(),
        dataVersion,
        count: threads.length,
        threads,
      };
    } catch (error) {
      throw asDatabaseError(error);
    }
  }

  refreshIfChanged() {
    try {
      const current = this.#dataVersion();
      if (current === this.lastDataVersion) return null;
      return this.snapshot();
    } catch (error) {
      throw asDatabaseError(error);
    }
  }

  close() {
    if (!this.db?.isOpen) return;
    try {
      this.db.close();
    } catch {
      // Close is best-effort on a failed read handle.
    }
  }
}

export { DEFAULT_DB_PATH };
