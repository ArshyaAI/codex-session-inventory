import test from 'node:test';
import assert from 'node:assert/strict';
import {
  aggregateThread,
  buildCsvExport,
  buildLineageLens,
  buildMarkdownExport,
  buildSessionIndex,
  filterSessionIndex,
  flattenThread,
  pathToRecord,
  rankContextUsage,
  selectDefaultRecord,
} from '../public/core.mjs';

function thread(id, parentId, tokens, updatedAt, extra = {}) {
  return {
    id,
    parentId,
    tokens,
    createdAt: updatedAt - 1,
    updatedAt,
    label: id,
    model: 'gpt-5.6-sol',
    reasoningEffort: 'high',
    role: parentId ? 'worker' : null,
    nickname: null,
    agentPath: null,
    cwd: '~/src/example',
    archived: false,
    edgeStatus: parentId ? 'completed' : null,
    threadSource: parentId ? 'subagent' : 'user',
    sourceKind: parentId ? 'worker' : 'cli',
    ...extra,
  };
}

test('builds and aggregates a nested recorded tree exactly once', () => {
  const root = thread('root', null, 100, 1);
  const child = thread('child', 'root', 40, 3);
  const grandchild = thread('grandchild', 'child', 10, 2);
  const index = buildSessionIndex([grandchild, root, child]);

  assert.deepEqual(index.roots.map((item) => item.id), ['root']);
  assert.deepEqual(index.membersByContext.get('root').map((item) => item.id).sort(), [
    'child', 'grandchild', 'root',
  ]);
  assert.deepEqual(index.aggregateByContext.get('root'), {
    tokens: 150,
    descendants: 2,
    latest: 3,
    records: 3,
  });
  assert.deepEqual(aggregateThread(root, index.children), { tokens: 150, agents: 2, latest: 3 });
  assert.deepEqual(flattenThread(root, index.children).map(({ id, depth }) => [id, depth]), [
    ['root', 0],
    ['child', 1],
    ['grandchild', 2],
  ]);
});

test('classifies unattached, resumed, agent-owned, and missing-parent contexts truthfully', () => {
  const root = thread('root', null, 1, 1);
  const guardian = thread('guardian', null, 2, 2, {
    threadSource: 'subagent', sourceKind: 'guardian',
  });
  const resumed = thread('resumed', null, 3, 3, {
    threadSource: 'subagent', sourceKind: 'vscode',
  });
  const agentRoot = thread('agent-root', null, 4, 4, {
    threadSource: 'subagent', sourceKind: 'worker',
  });
  const owned = thread('owned', 'agent-root', 5, 5);
  const dangling = thread('dangling', 'missing-parent', 6, 6);
  const index = buildSessionIndex([root, guardian, resumed, agentRoot, owned, dangling]);

  assert.deepEqual(index.roots.map((item) => item.id), ['agent-root', 'resumed', 'root']);
  assert.deepEqual(index.unattached.map((item) => [item.id, item.contextKind]), [
    ['dangling', 'missing-parent'],
    ['guardian', 'unattached'],
  ]);
  assert.deepEqual(pathToRecord(index, 'owned').labels, ['agent-root', 'owned']);
  assert.deepEqual(pathToRecord(index, 'dangling'), {
    available: true,
    kind: 'missing-parent',
    ids: ['dangling'],
    labels: ['dangling'],
  });
});

test('anchors a closed cycle once and keeps every record searchable without a fake path', () => {
  const a = thread('a', 'b', 10, 10, { label: 'Cycle A' });
  const b = thread('b', 'a', 20, 20, { label: 'Cycle B' });
  const child = thread('c', 'b', 30, 30, { label: 'Needle descendant' });
  const index = buildSessionIndex([child, b, a]);

  assert.equal(index.contexts.length, 1);
  assert.equal(index.contexts[0].id, 'a');
  assert.equal(index.contexts[0].contextKind, 'lineage-unavailable');
  assert.deepEqual(index.membersByContext.get('a').map((item) => item.id).sort(), ['a', 'b', 'c']);
  assert.deepEqual(index.aggregateByContext.get('a'), {
    tokens: 60,
    descendants: 2,
    latest: 30,
    records: 3,
  });

  const result = filterSessionIndex(index, { search: 'needle' });
  assert.equal(result.matchCount, 1);
  assert.deepEqual(result.rows[0].matches.map((item) => item.id), ['c']);
  assert.deepEqual(pathToRecord(index, 'c'), {
    available: false,
    kind: 'lineage-unavailable',
    ids: ['c'],
    labels: ['Needle descendant'],
  });
  assert.equal(buildLineageLens(index, 'a', 'c').available, false);
});

test('applies all discovery predicates to records while preserving whole-tree context metrics', () => {
  const root = thread('root', null, 100, 100, {
    label: 'Parent session', model: 'gpt-5.6-sol', reasoningEffort: 'high', cwd: '/work/one',
  });
  const first = thread('hidden-id-needle', 'root', 40, 200, {
    label: 'First descendant', model: 'gpt-5.6-luna', reasoningEffort: 'medium',
    role: 'explorer', archived: true, cwd: '/work/needle-project',
  });
  const second = thread('second', 'root', 20, 300, {
    label: 'Needle worker', model: 'gpt-5.6-luna', reasoningEffort: 'medium',
    role: 'worker', archived: false,
  });
  const index = buildSessionIndex([root, first, second]);
  const result = filterSessionIndex(index, {
    search: 'hidden-id-needle',
    cutoff: 150,
    model: 'gpt-5.6-luna',
    reasoning: 'medium',
    role: 'explorer',
    recordedState: 'archived',
  });

  assert.equal(result.matchCount, 1);
  assert.equal(result.rows.length, 1);
  assert.equal(result.rows[0].context.id, 'root');
  assert.equal(result.rows[0].contextMatched, false);
  assert.deepEqual(result.rows[0].descendantMatches.map((item) => item.id), ['hidden-id-needle']);
  assert.equal(result.rows[0].aggregate.tokens, 160);
  assert.equal(result.rows[0].aggregate.descendants, 2);
});

test('match counts are fresh for every query without rebuilding the immutable graph', () => {
  const index = buildSessionIndex([
    thread('root', null, 1, 1, { label: 'Root' }),
    thread('a', 'root', 1, 2, { label: 'Needle A' }),
    thread('b', 'root', 1, 3, { label: 'Needle B', archived: true }),
  ]);
  const allNeedles = filterSessionIndex(index, { search: 'needle', recordedState: 'all' });
  const unarchived = filterSessionIndex(index, { search: 'needle', recordedState: 'unarchived' });

  assert.equal(allNeedles.matchCount, 2);
  assert.equal(unarchived.matchCount, 1);
  assert.equal(index.aggregateByContext.get('root').records, 3);
});

test('default selection is newest matching record with lexical ID tie-breaker', () => {
  const index = buildSessionIndex([
    thread('root-z', null, 1, 100),
    thread('root-a', null, 1, 100),
    thread('older', null, 1, 99),
  ]);
  const result = filterSessionIndex(index, { recordedState: 'all' });
  assert.equal(selectDefaultRecord(result), 'root-a');
  assert.equal(selectDefaultRecord(filterSessionIndex(index, { search: 'none' })), null);
});

test('lineage lens caps direct branches and pins an out-of-top-five selected path', () => {
  const root = thread('root', null, 5, 1);
  const branches = [70, 60, 50, 40, 30, 20, 10].map((tokens, position) => thread(
    `branch-${position + 1}`,
    'root',
    tokens,
    position + 2,
  ));
  const nested = thread('nested', 'branch-7', 5, 20);
  const index = buildSessionIndex([root, ...branches, nested]);
  const lens = buildLineageLens(index, 'root', 'nested', 5);

  assert.equal(lens.available, true);
  assert.equal(lens.rows.length, 5);
  assert.deepEqual(lens.rows.map((row) => row.thread.id), [
    'branch-1', 'branch-2', 'branch-3', 'branch-4', 'branch-7',
  ]);
  assert.equal(lens.rows.at(-1).selected, true);
  assert.deepEqual(lens.selectedPath.labels, ['root', 'branch-7', 'nested']);
  assert.equal(lens.remainingDirect.count, 2);
  assert.equal(lens.nestedDescendants, 1);
});

test('Pareto groups reconcile dynamically and identify selected middle and tail records', () => {
  const root = thread('root', null, 10, 1);
  const children = Array.from({ length: 9 }, (_, index) => thread(
    `child-${String(index + 1).padStart(2, '0')}`,
    'root',
    10,
    index + 2,
  ));
  const index = buildSessionIndex([root, ...children]);
  const middle = rankContextUsage(index, 'root', 'child-07');
  const tail = rankContextUsage(index, 'root', 'child-09');

  assert.equal(middle.total, 100);
  assert.equal(middle.cutoffCount, 8);
  assert.equal(middle.topRows.length, 5);
  assert.deepEqual(middle.middleGroup, {
    startRank: 6,
    endRank: 8,
    count: 3,
    tokens: 30,
    percentage: 30,
    cumulativePercentage: 80,
  });
  assert.equal(middle.tailGroup.count, 2);
  assert.equal(middle.selected.group, 'middle');
  assert.equal(tail.selected.group, 'tail');
  assert.equal(middle.reconciled, true);
  assert.ok(middle.ranked.every((row, position) => position === 0
    || row.cumulativePercentage >= middle.ranked[position - 1].cumulativePercentage));
  assert.equal(
    middle.topRows.reduce((sum, row) => sum + row.tokens, 0)
      + middle.middleGroup.tokens
      + middle.tailGroup.tokens,
    middle.total,
  );
});

test('zero-token contexts expose no fake Pareto frontier', () => {
  const root = thread('root', null, 0, 1);
  const child = thread('child', 'root', 0, 2);
  const ranking = rankContextUsage(buildSessionIndex([root, child]), 'root', 'child');

  assert.equal(ranking.total, 0);
  assert.equal(ranking.cutoffCount, 0);
  assert.deepEqual(ranking.topRows, []);
  assert.equal(ranking.middleGroup, null);
  assert.equal(ranking.tailGroup, null);
  assert.equal(ranking.selected.group, 'zero');
  assert.equal(ranking.reconciled, true);
});

test('Markdown and CSV exports preserve filtered context scope and hidden IDs only in CSV', () => {
  const root = thread('private-root-id', null, 3, 1_700_000_000_000, {
    label: 'Root | title', reasoningEffort: 'max',
  });
  const child = thread('private-child-id', 'private-root-id', 2, 1_700_000_001_000);
  const excluded = thread('excluded-id', null, 1, 1_700_000_002_000, { label: 'Other' });
  const index = buildSessionIndex([root, child, excluded]);
  const result = filterSessionIndex(index, { search: 'Root | title' });
  const markdown = buildMarkdownExport(result);
  const csv = buildCsvExport(index, result);

  assert.match(markdown, /Root \\| title/);
  assert.doesNotMatch(markdown, /private-root-id/);
  assert.match(csv, /"private-root-id","private-child-id"/);
  assert.doesNotMatch(csv, /excluded-id/);
});

test('10k-record derived index preserves exact context membership and hidden-ID discovery', () => {
  const records = [];
  for (let rootNumber = 0; rootNumber < 2_500; rootNumber += 1) {
    const rootId = `root-${String(rootNumber).padStart(4, '0')}`;
    records.push(thread(rootId, null, rootNumber, rootNumber));
    for (let childNumber = 0; childNumber < 3; childNumber += 1) {
      records.push(thread(`${rootId}-child-${childNumber}`, rootId, childNumber, rootNumber + childNumber));
    }
  }

  const index = buildSessionIndex(records);
  assert.equal(index.threads.length, 10_000);
  assert.equal(index.contexts.length, 2_500);
  assert.equal(index.membersByContext.get('root-1729').length, 4);
  const result = filterSessionIndex(index, { search: 'root-1729-child-2' });
  assert.equal(result.matchCount, 1);
  assert.equal(result.rows[0].context.id, 'root-1729');
});
