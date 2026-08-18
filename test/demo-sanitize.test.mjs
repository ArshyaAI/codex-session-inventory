import test from 'node:test';
import assert from 'node:assert/strict';
import { demoId, sanitizePayloadForDemo, sanitizeThreadForDemo } from '../lib/demo-sanitize.mjs';

test('demo sanitization preserves hierarchy and metrics while removing private metadata', () => {
  const privateParent = {
    id: 'private-parent-id', parentId: null, label: 'Secret Client', nickname: null,
    agentPath: null, cwd: '/Users/person/src/secret-client', role: null, sourceKind: 'cli',
    threadSource: 'user', tokens: 123,
  };
  const privateChild = {
    id: 'private-child-id', parentId: privateParent.id, label: 'Investigate private incident',
    nickname: 'Private nickname', agentPath: '/root/private-task', cwd: privateParent.cwd,
    role: 'explorer', sourceKind: 'explorer', threadSource: 'subagent', tokens: 45,
  };
  const payload = sanitizePayloadForDemo({ threads: [privateParent, privateChild], watermark: 7 });
  const serialized = JSON.stringify(payload);

  assert.equal(payload.demo, true);
  assert.equal(payload.threads[1].parentId, payload.threads[0].id);
  assert.equal(payload.threads[1].tokens, 45);
  assert.ok(!serialized.includes('Secret Client'));
  assert.ok(!serialized.includes('secret-client'));
  assert.ok(!serialized.includes('private-task'));
});

test('demo ids and labels are deterministic', () => {
  const thread = { id: 'same-id', parentId: null, label: 'private', cwd: '/private', sourceKind: 'cli', tokens: 1 };
  assert.equal(demoId('same-id'), demoId('same-id'));
  assert.match(demoId('same-id'), /^demo-[0-9a-f]{16}$/);
  assert.deepEqual(sanitizeThreadForDemo(thread), sanitizeThreadForDemo(thread));
});

test('demo ids stay unique across a dashboard-sized fixture', () => {
  const ids = Array.from({ length: 10_000 }, (_, index) => demoId(`private-thread-${index}`));
  assert.equal(new Set(ids).size, ids.length);
});
