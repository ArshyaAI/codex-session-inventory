import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseDiscoveryTarget } from '../public/core.mjs';

// Regression: ISSUE-002 — same-tree discovery rows targeted a stale selection
// Found by /qa on 2026-08-18
// Report: .gstack/qa-reports/qa-report-127-0-0-1-2026-08-18.md

function row({ contextMatched = false, matches = [] } = {}) {
  return {
    context: { id: 'root' },
    contextMatched,
    matches: matches.map((id) => ({ id })),
  };
}

test('targets the current match when a stale selection belongs to the same context', () => {
  const discovery = row({ matches: ['new-child'] });
  assert.equal(chooseDiscoveryTarget(discovery, 'old-child', 'root'), 'new-child');
});

test('preserves a selected record only while it remains among the current matches', () => {
  const discovery = row({ matches: ['newest-child', 'selected-child'] });
  assert.equal(chooseDiscoveryTarget(discovery, 'selected-child', 'root'), 'selected-child');
});

test('targets a matching context root before its matching descendants', () => {
  const discovery = row({ contextMatched: true, matches: ['root', 'child'] });
  assert.equal(chooseDiscoveryTarget(discovery, null, null), 'root');
});

test('falls back to the context only when a result has no record match', () => {
  assert.equal(chooseDiscoveryTarget(row(), 'missing', 'another-root'), 'root');
});
