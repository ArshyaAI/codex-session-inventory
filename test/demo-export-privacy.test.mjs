import test from 'node:test';
import assert from 'node:assert/strict';
import { sanitizePayloadForDemo } from '../lib/demo-sanitize.mjs';
import {
  buildCsvExport,
  buildMarkdownExport,
  buildSessionIndex,
  filterSessionIndex,
} from '../public/core.mjs';

function privateThread(id, parentId, extra = {}) {
  return {
    id,
    parentId,
    edgeStatus: parentId ? 'completed' : null,
    label: 'Project Marzipan confidential',
    model: 'gpt-5.6-sol',
    reasoningEffort: 'high',
    role: parentId ? 'private-marzipan-reviewer' : null,
    nickname: 'Marzipan nickname',
    agentPath: '/root/project-marzipan/private-lane',
    cwd: '/Users/secret-client/src/project-marzipan',
    tokens: 42,
    archived: false,
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_001_000,
    threadSource: parentId ? 'subagent' : 'user',
    sourceKind: parentId ? 'private-marzipan-reviewer' : 'cli',
    ...extra,
  };
}

test('demo snapshot and both exports remove private identifiers, paths, labels, and custom roles', () => {
  const raw = {
    generatedAt: 1_700_000_002_000,
    dataVersion: 7,
    count: 2,
    threads: [
      privateThread('private-marzipan-root-id', null),
      privateThread('private-marzipan-child-id', 'private-marzipan-root-id'),
    ],
  };

  const demo = sanitizePayloadForDemo(raw);
  const index = buildSessionIndex(demo.threads);
  const result = filterSessionIndex(index, { recordedState: 'all' });
  const markdown = buildMarkdownExport(result);
  const csv = buildCsvExport(index, result);
  const output = [JSON.stringify(demo), markdown, csv].join('\n');

  for (const secret of [
    'private-marzipan',
    'Project Marzipan',
    'Marzipan nickname',
    '/Users/secret-client',
    '/root/project-marzipan',
  ]) {
    assert.doesNotMatch(output, new RegExp(secret.replaceAll('/', '\\/'), 'i'));
  }

  assert.equal(demo.threads[1].parentId, demo.threads[0].id);
  assert.equal(demo.threads[1].role, 'custom');
  assert.equal(demo.threads[1].sourceKind, 'unknown');
  assert.match(demo.threads[0].id, /^demo-[0-9a-f]{16}$/);
  assert.match(demo.threads[1].id, /^demo-[0-9a-f]{16}$/);
  assert.match(csv, /"demo-[0-9a-f]{16}"/);
});
