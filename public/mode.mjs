export const VIEW_MODES = Object.freeze({
  LOCAL: 'local',
  SHARE_SAFE: 'share-safe',
  PUBLIC_SAMPLE: 'public-sample',
});

const MODE_COPY = Object.freeze({
  [VIEW_MODES.LOCAL]: Object.freeze({
    trustMode: 'LOCAL WORKSPACE · READ-ONLY',
    modeLabel: 'YOU ARE VIEWING',
    modeTitle: 'Local workspace',
    modeDetail: 'Read-only metadata from this Mac. Nothing is uploaded.',
    toggleLabel: 'Open share-safe view',
    headingNote: 'Use Share-safe view before sharing your screen or CSV.',
    privacyDetail: 'This loopback-only view reads session metadata, not JSONL conversation bodies. Nothing is uploaded.',
  }),
  [VIEW_MODES.SHARE_SAFE]: Object.freeze({
    trustMode: 'LOCAL WORKSPACE · SANITIZED',
    modeLabel: 'YOU ARE VIEWING',
    modeTitle: 'Share-safe view',
    modeDetail: 'Private identifiers and paths are replaced before this browser receives them.',
    toggleLabel: 'Exit share-safe view',
    headingNote: 'Lineage and workload stay useful; private identifiers do not leave the local server.',
    privacyDetail: 'IDs, labels, nicknames, paths, and custom role names are sanitized server-side before browser serialization.',
  }),
  [VIEW_MODES.PUBLIC_SAMPLE]: Object.freeze({
    trustMode: 'SAMPLE WORKSPACE · SYNTHETIC',
    modeLabel: 'YOU ARE VIEWING',
    modeTitle: 'Sample workspace',
    modeDetail: 'Synthetic records only. This browser cannot access your Codex history.',
    toggleLabel: null,
    headingNote: 'Explore a modeled 1,080-descendant tree, then install locally to inspect your own Codex state.',
    privacyDetail: 'This hosted sample contains synthetic metadata only and cannot access your computer. Local installs read metadata without opening JSONL conversation bodies.',
  }),
});

export function resolveViewMode({ modeMeta = 'local', search = '' } = {}) {
  if (modeMeta === 'public-sample' || modeMeta === 'static-demo') {
    return VIEW_MODES.PUBLIC_SAMPLE;
  }
  const params = search instanceof URLSearchParams ? search : new URLSearchParams(search);
  return params.get('share') === '1' || params.get('demo') === '1'
    ? VIEW_MODES.SHARE_SAFE
    : VIEW_MODES.LOCAL;
}

export function viewModeCopy(mode) {
  return MODE_COPY[mode] || MODE_COPY[VIEW_MODES.LOCAL];
}

export function resumeActionsAvailable(mode) {
  return mode === VIEW_MODES.LOCAL;
}

export function withShareSafeMode(href, enabled) {
  const url = new URL(href, 'http://127.0.0.1');
  url.searchParams.delete('demo');
  url.searchParams.delete('share');
  if (enabled) url.searchParams.set('share', '1');
  return `${url.pathname}${url.search}${url.hash}`;
}
