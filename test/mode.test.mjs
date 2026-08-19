import test from 'node:test';
import assert from 'node:assert/strict';
import {
  VIEW_MODES,
  resolveViewMode,
  resumeActionsAvailable,
  viewModeCopy,
  withShareSafeMode,
} from '../public/mode.mjs';

test('hosted sample mode takes precedence over URL parameters', () => {
  assert.equal(
    resolveViewMode({ modeMeta: 'public-sample', search: '?share=1' }),
    VIEW_MODES.PUBLIC_SAMPLE,
  );
  assert.equal(
    resolveViewMode({ modeMeta: 'static-demo', search: '' }),
    VIEW_MODES.PUBLIC_SAMPLE,
  );
});

test('local mode recognizes the canonical share-safe parameter and legacy alias', () => {
  assert.equal(resolveViewMode({ search: '' }), VIEW_MODES.LOCAL);
  assert.equal(resolveViewMode({ search: '?share=1' }), VIEW_MODES.SHARE_SAFE);
  assert.equal(resolveViewMode({ search: '?demo=1' }), VIEW_MODES.SHARE_SAFE);
});

test('share-safe URL canonicalization preserves unrelated filters', () => {
  const enabled = withShareSafeMode(
    'http://127.0.0.1:4317/?demo=1&window=all#inventory',
    true,
  );
  assert.equal(enabled, '/?window=all&share=1#inventory');
  assert.equal(
    withShareSafeMode(`http://127.0.0.1:4317${enabled}`, false),
    '/?window=all#inventory',
  );
});

test('each user-facing mode has distinct copy without the retired label', () => {
  const copy = Object.values(VIEW_MODES).map(viewModeCopy);
  assert.deepEqual(copy.map((mode) => mode.modeTitle), [
    'Local workspace',
    'Share-safe view',
    'Sample workspace',
  ]);
  assert.equal(JSON.stringify(copy).toLowerCase().includes('demo-safe'), false);
});

test('resume actions are truthful only for unsanitized local identifiers', () => {
  assert.equal(resumeActionsAvailable(VIEW_MODES.LOCAL), true);
  assert.equal(resumeActionsAvailable(VIEW_MODES.SHARE_SAFE), false);
  assert.equal(resumeActionsAvailable(VIEW_MODES.PUBLIC_SAMPLE), false);
});
