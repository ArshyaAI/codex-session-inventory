import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import {
  buildSessionIndex,
  filterSessionIndex,
  rankContextUsage,
} from '../public/core.mjs';

const RECORD_COUNT = 10_000;
const LARGE_TREE_DESCENDANTS = 1_500;
const HEAP_BUDGET = 256 * 1024 * 1024;
const RSS_BUDGET = 384 * 1024 * 1024;

function record(id, parentId, tokens, updatedAt, extra = {}) {
  return {
    id,
    parentId,
    edgeStatus: parentId ? 'completed' : null,
    label: extra.label || id,
    model: extra.model || 'gpt-5.6-luna',
    reasoningEffort: extra.reasoningEffort || 'medium',
    role: extra.role ?? (parentId ? 'worker' : null),
    nickname: null,
    agentPath: null,
    cwd: `~/src/project-${updatedAt % 37}`,
    tokens,
    archived: Boolean(extra.archived),
    createdAt: updatedAt - 1,
    updatedAt,
    threadSource: parentId ? 'subagent' : 'user',
    sourceKind: parentId ? (extra.role || 'worker') : 'cli',
  };
}

function buildFixture() {
  const rows = [record('large-root', null, 5_000_000, 20_000, {
    label: 'Large delegation tree',
    model: 'gpt-5.6-sol',
    reasoningEffort: 'ultra',
  })];
  for (let index = 0; index < LARGE_TREE_DESCENDANTS; index += 1) {
    rows.push(record(
      `large-child-${String(index).padStart(4, '0')}`,
      'large-root',
      50_000 - (index % 40_000),
      20_001 + index,
      { role: index % 3 === 0 ? 'explorer' : index % 3 === 1 ? 'reviewer' : 'worker' },
    ));
  }
  for (let index = rows.length; index < RECORD_COUNT; index += 1) {
    rows.push(record(`root-${String(index).padStart(5, '0')}`, null, index * 3, index, {
      archived: index % 11 === 0,
      model: index % 4 === 0 ? 'gpt-5.6-terra' : 'gpt-5.6-luna',
      reasoningEffort: index % 5 === 0 ? 'high' : 'medium',
    }));
  }
  return rows;
}

function percentile(samples, fraction) {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.ceil(sorted.length * fraction) - 1)];
}

function summarize(samples) {
  return {
    runs: samples.length,
    p50Ms: Number(percentile(samples, 0.5).toFixed(2)),
    p95Ms: Number(percentile(samples, 0.95).toFixed(2)),
    maxMs: Number(Math.max(...samples).toFixed(2)),
  };
}

const fixture = buildFixture();
assert.equal(fixture.length, RECORD_COUNT);

const indexSamples = [];
let index = null;
for (let run = 0; run < 20; run += 1) {
  global.gc?.();
  const started = performance.now();
  index = buildSessionIndex(fixture);
  indexSamples.push(performance.now() - started);
}

assert.equal(index.threads.length, RECORD_COUNT);
assert.equal(index.contexts.length, RECORD_COUNT - LARGE_TREE_DESCENDANTS);
assert.equal(index.aggregateByContext.get('large-root').descendants, LARGE_TREE_DESCENDANTS);

const querySamples = [];
for (let run = 0; run < 100; run += 1) {
  const started = performance.now();
  const result = filterSessionIndex(index, {
    search: run % 4 === 0 ? `root-${String(8_000 + run).padStart(5, '0')}` : '',
    model: run % 4 === 1 ? 'gpt-5.6-luna' : 'all',
    reasoning: run % 4 === 2 ? 'high' : 'all',
    role: run % 4 === 3 ? 'reviewer' : 'all',
    recordedState: run % 3 === 0 ? 'unarchived' : 'all',
    sort: ['recent', 'tokens', 'descendants', 'title'][run % 4],
  });
  assert.ok(result.matchCount >= 0);
  querySamples.push(performance.now() - started);
}

const largeTreeSamples = [];
for (let run = 0; run < 20; run += 1) {
  const selectedId = `large-child-${String((run * 71) % LARGE_TREE_DESCENDANTS).padStart(4, '0')}`;
  const started = performance.now();
  const ranking = rankContextUsage(index, 'large-root', selectedId);
  largeTreeSamples.push(performance.now() - started);
  assert.equal(ranking.ranked.length, LARGE_TREE_DESCENDANTS + 1);
  assert.equal(ranking.reconciled, true);
  assert.notEqual(ranking.selected.group, 'missing');
}

global.gc?.();
const memory = process.memoryUsage();
assert.ok(memory.heapUsed <= HEAP_BUDGET, `heapUsed ${memory.heapUsed} exceeds ${HEAP_BUDGET}`);
assert.ok(memory.rss <= RSS_BUDGET, `rss ${memory.rss} exceeds ${RSS_BUDGET}`);

console.log(JSON.stringify({
  fixture: {
    records: RECORD_COUNT,
    contexts: index.contexts.length,
    largestTreeRecords: LARGE_TREE_DESCENDANTS + 1,
  },
  derivedIndex: summarize(indexSamples),
  discoveryScan: summarize(querySamples),
  largeTreePareto: summarize(largeTreeSamples),
  memory: {
    heapUsedMiB: Number((memory.heapUsed / 1024 / 1024).toFixed(2)),
    rssMiB: Number((memory.rss / 1024 / 1024).toFixed(2)),
    heapBudgetMiB: 256,
    rssBudgetMiB: 384,
  },
}, null, 2));
