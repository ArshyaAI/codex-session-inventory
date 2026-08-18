import test from 'node:test';
import assert from 'node:assert/strict';
import { createPublicDemoSnapshot } from '../lib/public-demo-fixture.mjs';
import { buildSessionIndex, rankContextUsage } from '../public/core.mjs';

test('public fixture reproduces the published scale with synthetic, reconciled data', () => {
  const payload = createPublicDemoSnapshot({ generatedAt: 1_700_000_000_000 });
  const index = buildSessionIndex(payload.threads);
  const contextId = 'demo-public-observability-root';
  const aggregate = index.aggregateByContext.get(contextId);
  const ranking = rankContextUsage(index, contextId);
  const serialized = JSON.stringify(payload);

  assert.equal(payload.synthetic, true);
  assert.equal(payload.count, 1_780);
  assert.equal(index.contexts.length, 700);
  assert.equal(aggregate.descendants, 1_080);
  assert.equal(ranking.ranked.length, 1_081);
  assert.equal(ranking.cutoffCount, 95);
  assert.equal(ranking.reconciled, true);
  assert.ok(ranking.ranked[94].cumulativePercentage >= 80);
  assert.ok(ranking.ranked[93].cumulativePercentage < 80);

  for (const forbidden of ['/Users/', '/root/', '@', 'gmail', 'private-', 'session-id']) {
    assert.doesNotMatch(serialized, new RegExp(forbidden.replaceAll('/', '\\/'), 'i'));
  }
});
