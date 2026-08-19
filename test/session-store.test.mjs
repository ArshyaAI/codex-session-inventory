import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  DatabaseUnavailableError,
  SessionStore,
  UnsupportedSchemaError,
} from '../lib/session-store.mjs';
import { createSessionServer } from '../server.mjs';

const THREAD_SCHEMA = `
  CREATE TABLE threads (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    source TEXT NOT NULL,
    cwd TEXT NOT NULL,
    tokens_used INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    name TEXT,
    agent_nickname TEXT,
    model TEXT,
    reasoning_effort TEXT,
    agent_role TEXT,
    agent_path TEXT,
    thread_source TEXT,
    created_at_ms INTEGER,
    updated_at_ms INTEGER
  )
`;

const EDGE_SCHEMA = `
  CREATE TABLE thread_spawn_edges (
    parent_thread_id TEXT NOT NULL,
    child_thread_id TEXT PRIMARY KEY NOT NULL,
    status TEXT NOT NULL
  )
`;

function fixture(t, { threadSchema = THREAD_SCHEMA, edgeSchema = EDGE_SCHEMA } = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'codex-session-live-'));
  const path = join(directory, 'state.sqlite');
  const writer = new DatabaseSync(path);
  writer.exec(`${threadSchema}; ${edgeSchema};`);
  t.after(() => {
    try { writer.close(); } catch {}
    rmSync(directory, { recursive: true, force: true });
  });
  return { directory, path, writer };
}

function insertThread(writer, {
  id,
  title = id,
  source = '{"cli":{}}',
  cwd = '/tmp/example',
  tokens = 0,
  archived = 0,
  createdAt = 100,
  updatedAt = 200,
  name = null,
  nickname = null,
  model = 'gpt-5.6-sol',
  reasoning = 'high',
  role = null,
  agentPath = null,
  threadSource = 'user',
  createdAtMs = null,
  updatedAtMs = null,
}) {
  writer.prepare(`
    INSERT INTO threads (
      id, title, source, cwd, tokens_used, archived, created_at, updated_at,
      name, agent_nickname, model, reasoning_effort, agent_role, agent_path,
      thread_source, created_at_ms, updated_at_ms
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    id, title, source, cwd, tokens, archived, createdAt, updatedAt,
    name, nickname, model, reasoning, role, agentPath, threadSource,
    createdAtMs, updatedAtMs,
  );
}

function insertEdge(writer, parentId, childId, status = 'completed') {
  writer.prepare(`
    INSERT INTO thread_spawn_edges (parent_thread_id, child_thread_id, status)
    VALUES (?, ?, ?)
  `).run(parentId, childId, status);
}

test('accepts the verified PK/nullability nuance and normalizes a complete snapshot', (t) => {
  const { path, writer } = fixture(t);
  insertThread(writer, {
    id: 'root',
    title: '',
    name: 'Root session',
    tokens: 12,
    createdAt: 10,
    updatedAt: 20,
    createdAtMs: 10_123,
    updatedAtMs: 20_456,
  });
  insertThread(writer, {
    id: 'child',
    source: '{"subagent":{"thread_spawn":{"agent_role":"explorer"}}}',
    tokens: 7,
    archived: 1,
    role: 'explorer',
    threadSource: 'subagent',
  });
  insertEdge(writer, 'root', 'child', 'running');

  const store = new SessionStore(path);
  t.after(() => store.close());
  const snapshot = store.snapshot();

  assert.equal(snapshot.count, 2);
  assert.equal(Number.isInteger(snapshot.dataVersion), true);
  assert.equal(Number.isSafeInteger(snapshot.generatedAt), true);
  assert.deepEqual(snapshot.threads.find((row) => row.id === 'root'), {
    id: 'root',
    parentId: null,
    edgeStatus: null,
    label: 'Root session',
    model: 'gpt-5.6-sol',
    reasoningEffort: 'high',
    role: null,
    nickname: null,
    agentPath: null,
    threadSource: 'user',
    sourceKind: 'cli',
    cwd: '/tmp/example',
    tokens: 12,
    archived: false,
    createdAt: 10_123,
    updatedAt: 20_456,
  });
  assert.deepEqual(snapshot.threads.find((row) => row.id === 'child'), {
    id: 'child',
    parentId: 'root',
    edgeStatus: 'running',
    label: 'child',
    model: 'gpt-5.6-sol',
    reasoningEffort: 'high',
    role: 'explorer',
    nickname: null,
    agentPath: null,
    threadSource: 'subagent',
    sourceKind: 'explorer',
    cwd: '/tmp/example',
    tokens: 7,
    archived: true,
    createdAt: 100_000,
    updatedAt: 200_000,
  });
});

test('fails closed when a required schema column is absent', (t) => {
  const incompatible = THREAD_SCHEMA.replace('    model TEXT,\n', '');
  const { path } = fixture(t, { threadSchema: incompatible });
  assert.throws(
    () => new SessionStore(path),
    (error) => error instanceof UnsupportedSchemaError
      && /missing threads\.model/.test(error.message)
      && !error.message.includes('/tmp/example'),
  );
});

test('fails closed on changed affinity and edge primary-key identity', (t) => {
  const wrongAffinity = THREAD_SCHEMA.replace('tokens_used INTEGER', 'tokens_used TEXT');
  const first = fixture(t, { threadSchema: wrongAffinity });
  assert.throws(
    () => new SessionStore(first.path),
    (error) => error instanceof UnsupportedSchemaError
      && /threads\.tokens_used has TEXT affinity/.test(error.message),
  );

  const wrongEdge = EDGE_SCHEMA.replace('child_thread_id TEXT PRIMARY KEY NOT NULL', 'child_thread_id TEXT NOT NULL');
  const second = fixture(t, { edgeSchema: wrongEdge });
  assert.throws(
    () => new SessionStore(second.path),
    (error) => error instanceof UnsupportedSchemaError
      && /primary-key identity changed/.test(error.message),
  );
});

test('rejects invalid values without leaking their private content', (t) => {
  const { path, writer } = fixture(t);
  insertThread(writer, { id: 'private-id', title: 'Never leak this title', tokens: -1 });
  const store = new SessionStore(path);
  t.after(() => store.close());

  assert.throws(
    () => store.snapshot(),
    (error) => error instanceof UnsupportedSchemaError
      && /threads\.tokens_used must contain a safe integer/.test(error.message)
      && !error.message.includes('Never leak this title'),
  );
});

test('rejects archived values outside the exact 0/1 domain', (t) => {
  const { path, writer } = fixture(t);
  insertThread(writer, { id: 'invalid-archived', archived: 2 });
  const store = new SessionStore(path);
  t.after(() => store.close());
  assert.throws(
    () => store.snapshot(),
    (error) => error instanceof UnsupportedSchemaError
      && /threads\.archived must contain a safe integer from 0 to 1/.test(error.message),
  );
});

test('normalizes a missing database path as an unavailable startup error', () => {
  assert.throws(
    () => new SessionStore(join(tmpdir(), 'codex-session-live-definitely-missing', 'state.sqlite')),
    (error) => error instanceof DatabaseUnavailableError
      && error.causeCode === 'path missing or unreadable'
      && error.exitCode === 2,
  );
});

test('data_version observes same-timestamp writes, edge-only reparenting, and deletion', (t) => {
  const { path, writer } = fixture(t);
  insertThread(writer, { id: 'root-a', tokens: 10, updatedAt: 500 });
  insertThread(writer, { id: 'root-b', tokens: 20, updatedAt: 500 });
  insertThread(writer, { id: 'child', tokens: 5, updatedAt: 500 });
  insertEdge(writer, 'root-a', 'child');

  const store = new SessionStore(path);
  t.after(() => store.close());
  const initial = store.snapshot();
  assert.equal(initial.threads.find((row) => row.id === 'child').parentId, 'root-a');
  assert.equal(store.refreshIfChanged(), null);

  writer.prepare('UPDATE threads SET tokens_used = ? WHERE id = ?').run(99, 'child');
  const sameTimestamp = store.refreshIfChanged();
  assert.equal(sameTimestamp.threads.find((row) => row.id === 'child').tokens, 99);
  assert.equal(sameTimestamp.threads.find((row) => row.id === 'child').updatedAt, 500_000);

  writer.prepare('UPDATE thread_spawn_edges SET parent_thread_id = ? WHERE child_thread_id = ?')
    .run('root-b', 'child');
  const reparented = store.refreshIfChanged();
  assert.equal(reparented.threads.find((row) => row.id === 'child').parentId, 'root-b');

  writer.prepare('DELETE FROM thread_spawn_edges WHERE child_thread_id = ?').run('child');
  writer.prepare('DELETE FROM threads WHERE id = ?').run('child');
  const deleted = store.refreshIfChanged();
  assert.equal(deleted.count, 2);
  assert.equal(deleted.threads.some((row) => row.id === 'child'), false);
});

function fakeSnapshot(id, tokens = 1) {
  return {
    generatedAt: Date.now(),
    dataVersion: tokens,
    count: 1,
    threads: [{
      id,
      parentId: null,
      edgeStatus: null,
      label: id,
      model: 'gpt-5.6-sol',
      reasoningEffort: 'high',
      role: null,
      nickname: null,
      agentPath: null,
      threadSource: 'user',
      sourceKind: 'cli',
      cwd: '/tmp/example',
      tokens,
      archived: false,
      createdAt: 100,
      updatedAt: 200,
    }],
  };
}

async function appUrl(app, pathname) {
  const address = app.address();
  return `http://${address.address}:${address.port}${pathname}`;
}

async function readSseEvent(response, eventName, signal, timeoutMs = 2_000) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  const timeout = setTimeout(() => signal.abort(), timeoutMs);
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) throw new Error(`SSE ended before ${eventName}`);
      buffer += decoder.decode(value, { stream: true });
      const blocks = buffer.split('\n\n');
      buffer = blocks.pop();
      for (const block of blocks) {
        if (!block.includes(`event: ${eventName}`)) continue;
        const data = block.split('\n')
          .filter((line) => line.startsWith('data: '))
          .map((line) => line.slice(6))
          .join('\n');
        return { block, data: JSON.parse(data) };
      }
    }
  } finally {
    clearTimeout(timeout);
    await reader.cancel().catch(() => {});
  }
}

test('startup schema failure occurs before the HTTP listener binds', async (t) => {
  const incompatible = THREAD_SCHEMA.replace('    model TEXT,\n', '');
  const { path } = fixture(t, { threadSchema: incompatible });
  const app = createSessionServer({ dbPath: path, port: 0 });
  t.after(() => app.close());

  await assert.rejects(app.start(), UnsupportedSchemaError);
  assert.equal(app.server.listening, false);
});

test('HTTP snapshot and every SSE subscription begin with one complete replacement', async (t) => {
  const { path, writer } = fixture(t);
  insertThread(writer, { id: 'root', tokens: 42 });
  const app = createSessionServer({
    dbPath: path,
    port: 0,
    pollMs: 60_000,
    serverSessionId: 'test-server-session',
  });
  await app.start();
  t.after(() => app.close());

  const snapshotResponse = await fetch(await appUrl(app, '/api/snapshot'));
  const snapshot = await snapshotResponse.json();
  assert.equal(snapshotResponse.status, 200);
  assert.equal(snapshot.serverSessionId, 'test-server-session');
  assert.equal(snapshot.revision, 1);
  assert.equal(snapshot.threads[0].id, 'root');

  const controller = new AbortController();
  const eventResponse = await fetch(await appUrl(app, '/api/events'), {
    signal: controller.signal,
  });
  const event = await readSseEvent(eventResponse, 'snapshot-replace', controller);
  controller.abort();
  assert.match(event.block, /id: test-server-session:1/);
  assert.equal(event.data.revision, 1);
  assert.equal(event.data.threads[0].id, 'root');
});

test('share-safe HTTP and SSE routes sanitize before serialization while preserving the legacy alias', async (t) => {
  const { path, writer } = fixture(t);
  insertThread(writer, {
    id: 'private-root-id',
    title: 'Private customer title',
    cwd: '/Users/private/customer',
    tokens: 42,
  });
  const app = createSessionServer({
    dbPath: path,
    port: 0,
    pollMs: 60_000,
    serverSessionId: 'share-safe-test',
  });
  await app.start();
  t.after(() => app.close());

  const shareSafe = await (await fetch(await appUrl(app, '/api/snapshot?share=1'))).json();
  assert.equal(shareSafe.demo, true);
  assert.notEqual(shareSafe.threads[0].id, 'private-root-id');
  assert.notEqual(shareSafe.threads[0].label, 'Private customer title');
  assert.notEqual(shareSafe.threads[0].cwd, '/Users/private/customer');

  const legacy = await (await fetch(await appUrl(app, '/api/snapshot?demo=1'))).json();
  assert.deepEqual(legacy.threads, shareSafe.threads);

  const controller = new AbortController();
  const eventResponse = await fetch(await appUrl(app, '/api/events?share=1'), {
    signal: controller.signal,
  });
  const event = await readSseEvent(eventResponse, 'snapshot-replace', controller);
  controller.abort();
  assert.deepEqual(event.data.threads, shareSafe.threads);
});

test('runtime read failure retains the last snapshot and reconnects by full replacement', async (t) => {
  let opens = 0;
  const stores = [
    {
      snapshot: () => fakeSnapshot('before', 1),
      refreshIfChanged: () => { throw new DatabaseUnavailableError('read locked'); },
      close() {},
    },
    {
      snapshot: () => fakeSnapshot('after', 2),
      refreshIfChanged: () => null,
      close() {},
    },
  ];
  const app = createSessionServer({
    dbPath: '/unused-in-fake',
    port: 0,
    pollMs: 60_000,
    serverSessionId: 'reconnect-test',
    storeFactory: () => stores[opens++],
  });
  await app.start();
  t.after(() => app.close());

  assert.equal(app.pollNow(), false);
  assert.equal(app.getState().state, 'reconnecting-locked');
  assert.equal(app.getState().revision, 1);
  const retained = await (await fetch(await appUrl(app, '/api/snapshot'))).json();
  assert.equal(retained.threads[0].id, 'before');
  assert.equal(retained.streamState, 'reconnecting-locked');

  assert.equal(app.pollNow(), true);
  assert.equal(app.getState().state, 'connected');
  assert.equal(app.getState().revision, 2);
  const recovered = await (await fetch(await appUrl(app, '/api/snapshot'))).json();
  assert.equal(recovered.threads[0].id, 'after');
  assert.equal(recovered.serverSessionId, 'reconnect-test');
});

test('runtime schema incompatibility is terminal while retaining the last compatible snapshot', async (t) => {
  let refreshCalls = 0;
  const app = createSessionServer({
    dbPath: '/unused-in-fake',
    port: 0,
    pollMs: 60_000,
    storeFactory: () => ({
      snapshot: () => fakeSnapshot('compatible'),
      refreshIfChanged: () => {
        refreshCalls += 1;
        throw new UnsupportedSchemaError('fixture changed');
      },
      close() {},
    }),
  });
  await app.start();
  t.after(() => app.close());

  assert.equal(app.pollNow(), false);
  assert.equal(app.getState().state, 'unsupported-schema');
  assert.equal(app.getState().terminal, true);
  assert.equal(app.pollNow(), false);
  assert.equal(refreshCalls, 1);
  const retained = await (await fetch(await appUrl(app, '/api/snapshot'))).json();
  assert.equal(retained.threads[0].id, 'compatible');
  assert.equal(retained.streamState, 'unsupported-schema');
});
