import {
  buildCsvExport,
  buildLineageLens,
  buildMarkdownExport,
  buildSessionIndex,
  chooseDiscoveryTarget,
  filterSessionIndex,
  pathToRecord,
  rankContextUsage,
  selectDefaultRecord,
} from './core.mjs';
import {
  VIEW_MODES,
  resolveViewMode,
  resumeActionsAvailable,
  viewModeCopy,
  withShareSafeMode,
} from './mode.mjs';

const MODE_META = document.querySelector('meta[name="codex-session-mode"]')?.content || 'local';
const query = new URLSearchParams(window.location.search);
const VIEW_MODE = resolveViewMode({ modeMeta: MODE_META, search: query });
const PUBLIC_SAMPLE = VIEW_MODE === VIEW_MODES.PUBLIC_SAMPLE;
const SHARE_SAFE = VIEW_MODE === VIEW_MODES.SHARE_SAFE;
const MODE_COPY = viewModeCopy(VIEW_MODE);
const PAGE_SIZE = 100;
const DEFAULT_FILTERS = Object.freeze({
  window: PUBLIC_SAMPLE ? 'all' : 'month',
  model: 'all',
  recordedState: PUBLIC_SAMPLE ? 'all' : 'unarchived',
  sort: 'recent',
  reasoning: 'all',
  role: 'all',
});

const initialPreferences = {
  window: ['day', 'week', 'month', 'all'].includes(query.get('window'))
    ? query.get('window') : DEFAULT_FILTERS.window,
  model: query.get('model') || DEFAULT_FILTERS.model,
  recordedState: ['unarchived', 'archived', 'all'].includes(query.get('state'))
    ? query.get('state') : DEFAULT_FILTERS.recordedState,
  sort: ['recent', 'tokens', 'descendants', 'title'].includes(query.get('sort'))
    ? query.get('sort') : DEFAULT_FILTERS.sort,
};

const state = {
  snapshot: null,
  index: null,
  result: null,
  eventSource: null,
  serverSessionId: null,
  revision: 0,
  connectionState: 'loading',
  connectionLabel: 'LOADING LOCAL SNAPSHOT',
  lastSuccessfulAt: null,
  selectedId: null,
  selectionMismatch: false,
  expandedMatches: new Set(),
  page: 1,
  lensOpen: false,
  renderFrame: null,
  pendingResultAnnouncement: false,
  announceTimer: null,
  viewMode: VIEW_MODE,
  shareSafe: SHARE_SAFE,
  publicSample: PUBLIC_SAMPLE,
  mobileView: 'list',
  optionsInitialized: false,
};

const elements = Object.fromEntries([
  'connection', 'connection-label', 'schema-label', 'snapshot-time', 'trust-mode',
  'mode-card', 'mode-label', 'mode-title', 'mode-detail',
  'toggle-share-safe', 'install-link', 'source-link', 'heading-note',
  'filters', 'search', 'window', 'model', 'recorded-state', 'sort', 'reasoning', 'role',
  'advanced-filters', 'advanced-count', 'clear-filters', 'stat-contexts', 'stat-records',
  'stat-descendants', 'stat-frontier', 'stat-frontier-note', 'lineage-flag', 'workspace',
  'lens-scrim', 'lineage-lens', 'lineage-title', 'lineage-content', 'close-lens',
  'inventory-region', 'results-summary', 'inventory-title', 'result-context-count',
  'result-record-count', 'copy-markdown', 'download-csv', 'session-list', 'empty-state',
  'empty-clear', 'empty-all-states', 'system-state', 'system-state-code',
  'system-state-title', 'system-state-detail', 'pagination', 'previous-page', 'next-page',
  'page-label', 'selected-region', 'back-to-results', 'selected-title',
  'selected-breadcrumb', 'selected-badges', 'open-lens', 'copy-id', 'copy-resume',
  'selected-metrics', 'pareto-region', 'copy-fallback', 'copy-fallback-value',
  'close-copy-fallback', 'live-region', 'privacy-boundary',
].map((id) => [id.replaceAll('-', '_'), document.getElementById(id)]));

const wholeNumber = new Intl.NumberFormat('en-CH');
const compactNumber = new Intl.NumberFormat('en', {
  notation: 'compact',
  maximumFractionDigits: 2,
});
const percentNumber = new Intl.NumberFormat('en', { maximumFractionDigits: 1 });
const relativeTimeFormat = new Intl.RelativeTimeFormat('en', { numeric: 'auto' });
const absoluteDate = new Intl.DateTimeFormat('en-CH', {
  dateStyle: 'medium',
  timeStyle: 'medium',
});

function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

function encodedId(value) {
  return encodeURIComponent(String(value));
}

function decodedId(value) {
  try { return decodeURIComponent(value); } catch { return ''; }
}

function formatTokens(value) {
  return value < 10_000 ? wholeNumber.format(value) : compactNumber.format(value);
}

function exactTokens(value) {
  return wholeNumber.format(value);
}

function formatPercent(value) {
  return `${percentNumber.format(value)}%`;
}

function relativeTime(timestamp) {
  const seconds = Math.round((timestamp - Date.now()) / 1_000);
  const units = [
    ['year', 31_536_000],
    ['month', 2_592_000],
    ['day', 86_400],
    ['hour', 3_600],
    ['minute', 60],
  ];
  for (const [unit, size] of units) {
    if (Math.abs(seconds) >= size) return relativeTimeFormat.format(Math.round(seconds / size), unit);
  }
  return relativeTimeFormat.format(seconds, 'second');
}

function modelLabel(thread) {
  return [thread.model || 'unknown', thread.reasoningEffort].filter(Boolean).join(' · ');
}

function contextKindLabel(kind) {
  if (kind === 'missing-parent') return 'Missing-parent lineage';
  if (kind === 'lineage-unavailable') return 'Lineage unavailable';
  if (kind === 'unattached') return 'Unattached record';
  return null;
}

function announce(message) {
  clearTimeout(state.announceTimer);
  elements.live_region.textContent = '';
  state.announceTimer = setTimeout(() => {
    elements.live_region.textContent = message;
  }, 20);
}

function timeCutoff() {
  const days = { day: 1, week: 7, month: 30 }[elements.window.value];
  return days ? Date.now() - days * 86_400_000 : 0;
}

function activeFilters() {
  return {
    search: elements.search.value,
    cutoff: timeCutoff(),
    model: elements.model.value,
    reasoning: elements.reasoning.value,
    role: elements.role.value,
    recordedState: elements.recorded_state.value,
    sort: elements.sort.value,
  };
}

function hasDiscoveryConstraints() {
  const filters = activeFilters();
  return Boolean(filters.search.trim())
    || filters.cutoff > 0
    || filters.model !== 'all'
    || filters.reasoning !== 'all'
    || filters.role !== 'all'
    || filters.recordedState !== 'all';
}

function currentContextId() {
  if (!state.index || !state.selectedId) return null;
  return state.index.contextIdByThread.get(state.selectedId) || null;
}

function currentContext() {
  const contextId = currentContextId();
  return contextId ? state.index.contextById.get(contextId) : null;
}

function selectedIsMatch() {
  const contextId = currentContextId();
  if (!contextId || !state.result) return false;
  return (state.result.matchesByContext.get(contextId) || [])
    .some((thread) => thread.id === state.selectedId);
}

function actionsAllowed() {
  return Boolean(state.snapshot) && state.connectionState !== 'unsupported-schema';
}

function resumeActionsAllowed() {
  return actionsAllowed() && resumeActionsAvailable(state.viewMode);
}

function refillSelect(select, values, allLabel, preferred = select.value) {
  const normalized = [...new Set(values.filter(Boolean))].sort((left, right) => left.localeCompare(right));
  select.replaceChildren();
  const all = document.createElement('option');
  all.value = 'all';
  all.textContent = allLabel;
  select.append(all);
  for (const value of normalized) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = value;
    select.append(option);
  }
  select.value = normalized.includes(preferred) ? preferred : 'all';
}

function refreshFilterOptions() {
  const preferredModel = state.optionsInitialized ? elements.model.value : initialPreferences.model;
  refillSelect(elements.model, state.index.threads.map((thread) => thread.model), 'All models', preferredModel);
  refillSelect(
    elements.reasoning,
    state.index.threads.map((thread) => thread.reasoningEffort),
    'All reasoning levels',
  );
  refillSelect(elements.role, state.index.threads.map((thread) => thread.role), 'All roles');
  state.optionsInitialized = true;
}

function refreshResults() {
  if (!state.index) {
    state.result = null;
    return;
  }
  state.result = filterSessionIndex(state.index, activeFilters());
  const pageCount = Math.max(1, Math.ceil(state.result.rows.length / PAGE_SIZE));
  state.page = Math.min(Math.max(1, state.page), pageCount);
  state.selectionMismatch = Boolean(state.selectedId) && !selectedIsMatch();
}

function locateSelectedPage() {
  const contextId = currentContextId();
  if (!contextId || !state.result) return;
  const position = state.result.rows.findIndex((row) => row.context.id === contextId);
  if (position >= 0) state.page = Math.floor(position / PAGE_SIZE) + 1;
}

function applySnapshot(payload, { initial = false } = {}) {
  if (!payload || !Array.isArray(payload.threads)
    || typeof payload.serverSessionId !== 'string'
    || !Number.isSafeInteger(payload.revision)) {
    throw new Error('Malformed local snapshot payload');
  }
  if (state.snapshot
    && payload.serverSessionId === state.serverSessionId
    && payload.revision <= state.revision) {
    return false;
  }

  const previousId = state.selectedId;
  const previousContextId = currentContextId();
  const previousIndex = state.index;
  state.snapshot = payload;
  state.serverSessionId = payload.serverSessionId;
  state.revision = payload.revision;
  state.connectionState = payload.streamState || 'connected';
  state.connectionLabel = state.connectionState === 'connected'
    ? 'SNAPSHOT STREAM CONNECTED' : state.connectionLabel;
  state.lastSuccessfulAt = payload.lastSuccessfulAt || payload.generatedAt;
  state.index = buildSessionIndex(payload.threads);
  refreshFilterOptions();
  refreshResults();

  let focusAfterDeletion = false;
  let announcement = '';
  if (previousId && state.index.byId.has(previousId)) {
    state.selectedId = previousId;
    const nextContextId = currentContextId();
    state.selectionMismatch = !selectedIsMatch();
    if (previousContextId && nextContextId !== previousContextId) {
      announcement = `Selected session moved to recorded context ${currentContext()?.label || 'unknown'}.`;
    } else if (state.selectionMismatch) {
      announcement = 'Selected session no longer matches the active filters.';
    }
  } else if (previousId) {
    state.selectedId = null;
    state.selectionMismatch = false;
    state.lensOpen = false;
    state.mobileView = 'list';
    focusAfterDeletion = true;
    announcement = 'Selected session is no longer recorded.';
  } else if (initial || !previousIndex) {
    state.selectedId = selectDefaultRecord(state.result);
    state.selectionMismatch = false;
    state.lensOpen = Boolean(state.selectedId);
    locateSelectedPage();
    announcement = `Snapshot loaded: ${wholeNumber.format(payload.count)} session records.`;
  }

  renderAll();
  if (announcement) announce(announcement);
  if (focusAfterDeletion) requestAnimationFrame(() => elements.results_summary.focus());
  return true;
}

function statusCopy(status) {
  if (status === 'connected') return 'SNAPSHOT STREAM CONNECTED';
  if (status === 'reconnecting-locked') return 'RECONNECTING · READ LOCKED';
  if (status === 'reconnecting-unavailable') return 'RECONNECTING · DATABASE UNAVAILABLE';
  if (status === 'unsupported-schema') return 'UNSUPPORTED CODEX STATE SCHEMA';
  return 'LOADING LOCAL SNAPSHOT';
}

function setConnectionStatus(payload) {
  const previous = state.connectionState;
  state.connectionState = payload.state || 'reconnecting-unavailable';
  state.connectionLabel = payload.label || statusCopy(state.connectionState);
  state.lastSuccessfulAt = payload.lastSuccessfulAt || state.lastSuccessfulAt;
  renderConnection();
  renderActionAvailability();
  if (previous !== state.connectionState) {
    if (state.connectionState === 'connected' && previous !== 'loading') {
      announce('Local snapshot stream reconnected.');
    } else if (state.connectionState === 'unsupported-schema') {
      announce('Codex state schema is unsupported. Copy and export actions are disabled.');
    } else if (state.connectionState.startsWith('reconnecting')) {
      announce('Snapshot stream reconnecting. The last complete snapshot remains visible.');
    }
  }
}

function renderConnection() {
  const status = state.connectionState;
  const visualState = status === 'connected' ? 'connected'
    : status === 'unsupported-schema' ? 'error'
      : status.startsWith('reconnecting') ? 'warning' : 'loading';
  elements.connection.dataset.state = visualState;
  elements.trust_mode.textContent = MODE_COPY.trustMode;
  elements.connection_label.textContent = state.connectionLabel || statusCopy(status);

  if (state.publicSample) {
    elements.connection_label.textContent = state.snapshot ? 'SAMPLE DATA READY' : 'LOADING SAMPLE DATA';
  }

  if (state.snapshot) {
    elements.snapshot_time.dateTime = new Date(state.snapshot.generatedAt).toISOString();
    elements.snapshot_time.textContent = `SNAPSHOT ${absoluteDate.format(state.snapshot.generatedAt)}`;
    elements.schema_label.textContent = state.publicSample
      ? 'MODELED FIXTURE'
      : status === 'unsupported-schema'
        ? 'LAST SNAPSHOT COMPATIBLE · CURRENT SCHEMA REJECTED'
        : 'SCHEMA COMPATIBLE';
  } else {
    elements.snapshot_time.removeAttribute('datetime');
    elements.snapshot_time.textContent = 'NO COMPLETE SNAPSHOT';
    elements.schema_label.textContent = status === 'unsupported-schema'
      ? 'SCHEMA INCOMPATIBLE' : 'SCHEMA CHECK PENDING';
  }
}

function renderStats() {
  const result = state.result;
  elements.stat_contexts.textContent = result ? wholeNumber.format(result.rows.length) : '—';
  elements.stat_records.textContent = result
    ? `${wholeNumber.format(result.matchCount)} matching session records`
    : 'Waiting for a compatible snapshot';

  const contextId = currentContextId();
  const aggregate = contextId ? state.index.aggregateByContext.get(contextId) : null;
  const ranking = contextId ? rankContextUsage(state.index, contextId, state.selectedId) : null;
  elements.stat_descendants.textContent = aggregate ? wholeNumber.format(aggregate.descendants) : '—';
  if (ranking) {
    elements.stat_frontier.textContent = wholeNumber.format(ranking.cutoffCount);
    elements.stat_frontier_note.textContent = ranking.zeroTotal
      ? 'No raw tokens recorded in selected tree'
      : `of ${wholeNumber.format(ranking.ranked.length)} recorded threads`;
  } else {
    elements.stat_frontier.textContent = '—';
    elements.stat_frontier_note.textContent = 'Select a recorded context';
  }

  if (state.index) {
    const exceptions = state.index.contexts.filter((context) =>
      ['missing-parent', 'lineage-unavailable'].includes(context.contextKind));
    elements.lineage_flag.textContent = exceptions.length > 0
      ? `${wholeNumber.format(exceptions.length)} LINEAGE EXCEPTIONS`
      : 'LINEAGE COMPLETE';
    elements.lineage_flag.classList.toggle('is-warning', exceptions.length > 0);
  } else {
    elements.lineage_flag.textContent = 'LINEAGE UNKNOWN';
    elements.lineage_flag.classList.add('is-warning');
  }
}

function badge(label, tone = '') {
  return `<span class="badge${tone ? ` badge-${tone}` : ''}">${escapeHtml(label)}</span>`;
}

function matchListMarkup(row, listId) {
  const expanded = state.expandedMatches.has(row.context.id);
  if (row.matches.length <= 1) return '';
  const options = row.matches.map((thread) => {
    const isSelected = thread.id === state.selectedId;
    return `
      <button class="match-option" type="button" role="option"
        aria-selected="${isSelected}" data-action="select-match" data-id="${encodedId(thread.id)}">
        <span>${escapeHtml(thread.label)}</span>
        <small>${escapeHtml(modelLabel(thread))} · ${thread.archived ? 'Archived' : 'Unarchived'} · ${formatTokens(thread.tokens)} raw</small>
      </button>`;
  }).join('');
  return `
    <div id="${listId}" class="match-list" role="listbox" aria-label="Matching records in ${escapeHtml(row.context.label)}" ${expanded ? '' : 'hidden'}>
      ${options}
    </div>`;
}

function sessionRowMarkup(row, position) {
  const { context, aggregate, matches, descendantMatches } = row;
  const target = chooseDiscoveryTarget(row, state.selectedId, currentContextId());
  const selectedContext = currentContextId() === context.id;
  const targetThread = state.index.byId.get(target) || context;
  const listId = `match-list-${state.page}-${position}`;
  const expanded = state.expandedMatches.has(context.id);
  const exception = contextKindLabel(context.contextKind);
  const badges = [
    exception ? badge(exception, 'warning') : '',
    elements.recorded_state.value === 'all' && context.archived ? badge('Archived') : '',
  ].join('');
  const descendantCopy = descendantMatches.length > 0
    ? `<span class="match-preview"><strong>${escapeHtml(targetThread.label)}</strong><small>${wholeNumber.format(descendantMatches.length)} descendant match${descendantMatches.length === 1 ? '' : 'es'}${targetThread.archived !== context.archived ? ` · ${targetThread.archived ? 'Archived' : 'Unarchived'}` : ''}</small></span>`
    : '';
  const matchToggle = matches.length > 1
    ? `<button class="match-toggle" type="button" data-action="toggle-matches" data-context="${encodedId(context.id)}" aria-controls="${listId}" aria-expanded="${expanded}">${wholeNumber.format(matches.length)} matching records</button>`
    : '';
  const actionText = state.publicSample ? 'Local only' : state.shareSafe ? 'ID hidden' : 'Copy resume';
  const actionLabel = state.publicSample
    ? `Resume is available after local install for ${targetThread.label}`
    : state.shareSafe
      ? `Resume is disabled because ${targetThread.label} has a sanitized session ID`
      : `Copy resume command for ${targetThread.label}`;

  return `
    <div class="session-row-wrap${selectedContext ? ' is-selected' : ''}" role="rowgroup">
      <div class="session-row" role="row" aria-selected="${selectedContext}">
        <div class="session-cell" role="cell">
          <button class="session-select" type="button" data-action="select-record" data-id="${encodedId(target)}" ${selectedContext ? 'aria-current="true"' : ''}>
            <span class="row-marker" aria-hidden="true"></span>
            <span class="session-title">
              <strong>${escapeHtml(context.label)}</strong>
              <span class="row-badges">${badges}</span>
              <small class="mobile-row-meta">${escapeHtml(modelLabel(context))} · ${wholeNumber.format(aggregate.descendants)} descendants</small>
              ${descendantCopy}
            </span>
          </button>
          ${matchToggle}
        </div>
        <time class="updated-cell" role="cell" datetime="${new Date(aggregate.latest).toISOString()}" title="${escapeHtml(absoluteDate.format(aggregate.latest))}">${escapeHtml(relativeTime(aggregate.latest))}</time>
        <span class="model-cell" role="cell" title="${escapeHtml(modelLabel(context))}">${escapeHtml(modelLabel(context))}</span>
        <span class="descendants-cell numeric" role="cell">${wholeNumber.format(aggregate.descendants)}</span>
        <span class="root-tokens-cell numeric" role="cell" title="${exactTokens(context.tokens)} raw tokens">${formatTokens(context.tokens)}</span>
        <span class="subtree-tokens-cell numeric emphasis" role="cell" title="${exactTokens(aggregate.tokens)} raw tokens">${formatTokens(aggregate.tokens)}</span>
        <button class="row-copy" type="button" role="cell" data-action="copy-resume" data-id="${encodedId(target)}" ${resumeActionsAllowed() ? '' : 'disabled'} aria-label="${escapeHtml(actionLabel)}">${actionText}</button>
      </div>
      ${matchListMarkup(row, listId)}
    </div>`;
}

function renderInventory() {
  const hasSnapshot = Boolean(state.snapshot && state.result);
  elements.session_list.setAttribute('aria-busy', String(!hasSnapshot));
  elements.session_list.innerHTML = '';
  elements.system_state.hidden = hasSnapshot;
  elements.empty_state.hidden = true;
  elements.pagination.hidden = true;

  if (!hasSnapshot) {
    elements.system_state_code.textContent = state.connectionState === 'unsupported-schema'
      ? 'UNSUPPORTED CODEX STATE SCHEMA' : 'LOCAL SNAPSHOT UNAVAILABLE';
    elements.system_state_title.textContent = state.connectionState === 'loading'
      ? 'Loading local Codex state' : 'No complete snapshot is available';
    elements.system_state_detail.textContent = state.connectionState === 'unsupported-schema'
      ? 'The database schema did not match the validated read-only contract. No partial data or actions are exposed.'
      : 'The local read-only database has not produced a complete compatible snapshot.';
    elements.result_context_count.textContent = '0';
    elements.result_record_count.textContent = '0 matching session records';
    return;
  }

  const rows = state.result.rows;
  elements.result_context_count.textContent = wholeNumber.format(rows.length);
  elements.result_record_count.textContent = `${wholeNumber.format(state.result.matchCount)} matching session records`;
  if (rows.length === 0) {
    elements.empty_state.hidden = false;
    const heading = elements.empty_state.querySelector('h3');
    const detail = elements.empty_state.querySelector('p:not(.state-code)');
    if (state.snapshot.count === 0) {
      heading.textContent = 'No Codex sessions are recorded in this database.';
      detail.textContent = 'The compatible snapshot is empty; this is different from an active-runtime signal.';
    } else {
      heading.textContent = 'No sessions match these filters.';
      detail.textContent = 'Search covers every compatible root and subagent record, including hidden full IDs.';
    }
    return;
  }

  const start = (state.page - 1) * PAGE_SIZE;
  const visible = rows.slice(start, start + PAGE_SIZE);
  elements.session_list.innerHTML = visible
    .map((row, position) => sessionRowMarkup(row, position))
    .join('');
  const pageCount = Math.ceil(rows.length / PAGE_SIZE);
  elements.pagination.hidden = pageCount <= 1;
  elements.page_label.textContent = `Page ${wholeNumber.format(state.page)} of ${wholeNumber.format(pageCount)} · ${wholeNumber.format(start + 1)}–${wholeNumber.format(Math.min(start + PAGE_SIZE, rows.length))}`;
  elements.previous_page.disabled = state.page <= 1;
  elements.next_page.disabled = state.page >= pageCount;
}

function selectedBadgesMarkup(selected, context) {
  const labels = [];
  if (state.selectionMismatch) labels.push(badge('No longer matches filters', 'warning'));
  if (selected.archived) labels.push(badge('Archived'));
  const kind = contextKindLabel(context.contextKind);
  if (kind) labels.push(badge(kind, 'warning'));
  if (hasDiscoveryConstraints()) labels.push(badge('Metrics: whole recorded tree'));
  return labels.join('');
}

function selectedSubline(ranking, group) {
  if (ranking.selected?.group !== group || !ranking.selected.row) return '';
  const thread = ranking.selected.row;
  return `
    <div class="selected-match-subline">
      <span>Selected match</span>
      <strong>${escapeHtml(thread.label)}</strong>
      <small>rank ${wholeNumber.format(thread.rank)} · ${formatTokens(thread.tokens)} raw · ${formatPercent(thread.percentage)}</small>
    </div>`;
}

function rankRowMarkup(thread, selectedId) {
  const selected = thread.id === selectedId;
  return `
    <div class="pareto-row${selected ? ' is-selected' : ''}" role="row" aria-selected="${selected}">
      <span class="pareto-rank" role="cell">${wholeNumber.format(thread.rank)}</span>
      <span class="pareto-thread" role="cell"><strong>${escapeHtml(thread.label)}</strong><small>${escapeHtml(thread.role || thread.sourceKind || 'record')} · depth ${wholeNumber.format(thread.depth)}</small></span>
      <span class="pareto-tokens numeric" role="cell" title="${exactTokens(thread.tokens)} raw tokens">${formatTokens(thread.tokens)}</span>
      <span class="pareto-share" role="cell"><progress max="100" value="${Math.min(100, thread.percentage)}" aria-hidden="true"></progress><em>${formatPercent(thread.percentage)}</em></span>
      <span class="pareto-cumulative numeric" role="cell">${formatPercent(thread.cumulativePercentage)}</span>
    </div>`;
}

function groupRowMarkup(group, type, ranking) {
  if (!group) return '';
  const isSelected = ranking.selected?.group === type;
  const title = type === 'middle'
    ? `Grouped middle · ranks ${wholeNumber.format(group.startRank)}–${wholeNumber.format(group.endRank)}`
    : `Long tail · ranks ${wholeNumber.format(group.startRank)}–${wholeNumber.format(group.endRank)}`;
  const note = type === 'middle' ? 'to the 80% frontier' : 'after the 80% frontier';
  return `
    <div class="pareto-row pareto-group${isSelected ? ' is-selected' : ''}" role="row" aria-selected="${isSelected}">
      <span class="pareto-rank" role="cell">${wholeNumber.format(group.startRank)}–${wholeNumber.format(group.endRank)}</span>
      <span class="pareto-thread" role="cell"><strong>${escapeHtml(title)}</strong><small>${wholeNumber.format(group.count)} threads · ${note}</small>${selectedSubline(ranking, type)}</span>
      <span class="pareto-tokens numeric" role="cell" title="${exactTokens(group.tokens)} raw tokens">${formatTokens(group.tokens)}</span>
      <span class="pareto-share" role="cell"><progress max="100" value="${Math.min(100, group.percentage)}" aria-hidden="true"></progress><em>${formatPercent(group.percentage)}</em></span>
      <span class="pareto-cumulative numeric" role="cell">${formatPercent(group.cumulativePercentage)}</span>
    </div>`;
}

function renderPareto(context, ranking) {
  if (!ranking.reconciled) {
    elements.pareto_region.innerHTML = `
      <div class="pareto-error" role="alert">
        <p class="state-code">ARITHMETIC CHECK FAILED</p>
        <h3>Workload totals did not reconcile.</h3>
        <p>The concentration view is suppressed instead of showing plausible but false percentages.</p>
      </div>`;
    return;
  }
  if (ranking.zeroTotal) {
    elements.pareto_region.innerHTML = `
      <div class="pareto-heading"><div><p class="section-index">PARETO DRILLDOWN</p><h3>Raw workload concentration</h3></div></div>
      <div class="pareto-empty"><p class="state-code">ZERO RAW TOKENS</p><h3>No workload frontier exists.</h3><p>${wholeNumber.format(ranking.ranked.length)} recorded thread${ranking.ranked.length === 1 ? '' : 's'} remain inspectable, but every raw-token value is zero.</p></div>`;
    return;
  }

  const rows = ranking.topRows.map((thread) => rankRowMarkup(thread, state.selectedId)).join('');
  const middle = groupRowMarkup(ranking.middleGroup, 'middle', ranking);
  const tail = groupRowMarkup(ranking.tailGroup, 'tail', ranking);
  elements.pareto_region.innerHTML = `
    <div class="pareto-heading">
      <div><p class="section-index">PARETO DRILLDOWN</p><h3>Raw workload concentration</h3></div>
      <p><strong>${wholeNumber.format(ranking.cutoffCount)}</strong> of ${wholeNumber.format(ranking.ranked.length)} threads reach 80%</p>
    </div>
    <div class="pareto-table" role="table" aria-label="Raw token workload in ${escapeHtml(context.label)}">
      <div class="pareto-columns" role="row"><span role="columnheader">Rank</span><span role="columnheader">Thread / role</span><span role="columnheader">Raw tokens</span><span role="columnheader">Share</span><span role="columnheader">Cumulative</span></div>
      <div role="rowgroup">${rows}${middle}${tail}</div>
    </div>
    <p class="scope-note">Each recorded thread contributes exactly once. Percentages use the whole recorded tree as their denominator.</p>`;
}

function renderSelected() {
  const selected = state.selectedId ? state.index?.byId.get(state.selectedId) : null;
  const context = currentContext();
  if (!selected || !context) {
    elements.selected_region.hidden = true;
    state.mobileView = 'list';
    document.body.dataset.view = 'list';
    renderLineage();
    return;
  }

  const contextId = context.id;
  const aggregate = state.index.aggregateByContext.get(contextId);
  const path = pathToRecord(state.index, selected.id);
  const ranking = rankContextUsage(state.index, contextId, selected.id);
  elements.selected_region.hidden = false;
  elements.selected_title.textContent = context.label;
  elements.selected_badges.innerHTML = selectedBadgesMarkup(selected, context);
  elements.selected_breadcrumb.innerHTML = path.available
    ? path.labels.map((label, index) => `<span${index === path.labels.length - 1 ? ' aria-current="page"' : ''}>${escapeHtml(label)}</span>`).join('<i aria-hidden="true">›</i>')
    : `<span aria-current="page">${escapeHtml(selected.label)}</span><small>Recorded lineage path unavailable</small>`;
  elements.selected_metrics.innerHTML = `
    <article><span>Subtree raw</span><strong title="${exactTokens(aggregate.tokens)} raw tokens">${formatTokens(aggregate.tokens)}</strong><small>whole recorded tree</small></article>
    <article><span>Root own raw</span><strong title="${exactTokens(context.tokens)} raw tokens">${formatTokens(context.tokens)}</strong><small>${aggregate.tokens > 0 ? formatPercent((context.tokens / aggregate.tokens) * 100) : '0%'} of subtree</small></article>
    <article><span>Descendants</span><strong>${wholeNumber.format(aggregate.descendants)}</strong><small>${wholeNumber.format(aggregate.records)} total threads</small></article>
    <article><span>Threads to 80%</span><strong>${wholeNumber.format(ranking.cutoffCount)}</strong><small>${ranking.zeroTotal ? 'no frontier' : `of ${wholeNumber.format(ranking.ranked.length)}`}</small></article>`;
  elements.open_lens.setAttribute('aria-expanded', String(state.lensOpen));
  elements.copy_id.disabled = !resumeActionsAllowed();
  elements.copy_resume.disabled = !resumeActionsAllowed();
  renderPareto(context, ranking);
  renderLineage();
  document.body.dataset.view = state.mobileView;
}

function renderLineage() {
  const context = currentContext();
  const shouldOpen = Boolean(state.lensOpen && context && state.selectedId);
  elements.lineage_lens.hidden = !shouldOpen;
  elements.lens_scrim.hidden = !shouldOpen;
  elements.workspace.dataset.lens = shouldOpen ? 'open' : 'closed';
  elements.open_lens?.setAttribute('aria-expanded', String(shouldOpen));
  if (!shouldOpen) return;

  const lens = buildLineageLens(state.index, context.id, state.selectedId, 5);
  elements.lineage_title.textContent = context.label;
  const path = lens.selectedPath;
  const breadcrumb = path.available
    ? path.labels.map((label, index) => `<span${index === path.labels.length - 1 ? ' aria-current="page"' : ''}>${escapeHtml(label)}</span>`).join('<i aria-hidden="true">›</i>')
    : `<span>${escapeHtml(state.index.byId.get(state.selectedId)?.label || context.label)}</span>`;

  if (!lens.available) {
    elements.lineage_content.innerHTML = `
      <div class="lens-summary"><strong>${wholeNumber.format(lens.aggregate?.descendants || 0)}</strong><span>descendants · whole recorded tree</span></div>
      <div class="lens-path">${breadcrumb}</div>
      <div class="lens-unavailable"><p class="state-code">LINEAGE UNAVAILABLE</p><p>This closed recorded component has no trustworthy root-to-child breadcrumb. Every record remains searchable and counted exactly once.</p></div>`;
    return;
  }

  const branchRows = lens.rows.map(({ thread, stats, percentage, selected }) => `
    <button class="branch-row${selected ? ' is-selected' : ''}" type="button" data-action="select-lineage" data-id="${encodedId(thread.id)}" ${selected ? 'aria-current="true"' : ''}>
      <span class="branch-title"><strong>${escapeHtml(thread.label)}</strong><small>${wholeNumber.format(stats.descendants)} descendants · ${formatTokens(stats.tokens)} raw</small></span>
      <span class="branch-share"><progress max="100" value="${Math.min(100, percentage)}" aria-hidden="true"></progress><em>${formatPercent(percentage)}</em></span>
    </button>`).join('');
  const remainingShare = lens.aggregate.tokens > 0
    ? (lens.remainingDirect.tokens / lens.aggregate.tokens) * 100 : 0;
  elements.lineage_content.innerHTML = `
    <div class="lens-summary"><strong>${wholeNumber.format(lens.aggregate.descendants)}</strong><span>descendants · whole recorded tree</span></div>
    <div class="lens-path">${breadcrumb}</div>
    <div class="branch-list" aria-label="Highest raw-workload direct branches">
      ${branchRows || '<p class="lens-empty">No recorded direct subagent branches.</p>'}
    </div>
    ${lens.remainingDirect.count > 0 ? `<div class="lens-rollup"><span>${wholeNumber.format(lens.remainingDirect.count)} remaining direct branches</span><strong>${formatTokens(lens.remainingDirect.tokens)} · ${formatPercent(remainingShare)}</strong></div>` : ''}
    ${lens.nestedDescendants > 0 ? `<div class="lens-rollup"><span>Nested descendants within branches</span><strong>${wholeNumber.format(lens.nestedDescendants)}</strong></div>` : ''}`;
}

function renderAdvancedCount() {
  const count = Number(elements.reasoning.value !== 'all') + Number(elements.role.value !== 'all');
  elements.advanced_count.textContent = `${count} active`;
  elements.advanced_count.classList.toggle('is-active', count > 0);
}

function renderActionAvailability() {
  const allowed = actionsAllowed();
  elements.copy_markdown.disabled = !allowed || !state.result;
  elements.download_csv.disabled = !allowed || !state.result;
  const resumeAllowed = resumeActionsAllowed();
  elements.copy_id.disabled = !resumeAllowed || !state.selectedId;
  elements.copy_resume.disabled = !resumeAllowed || !state.selectedId;
  for (const button of document.querySelectorAll('.row-copy')) button.disabled = !resumeAllowed;
}

function renderAll() {
  renderConnection();
  renderStats();
  renderInventory();
  renderSelected();
  renderAdvancedCount();
  renderActionAvailability();
}

function updateSafeQuery() {
  const url = new URL(window.location.href);
  const pairs = [
    ['window', elements.window.value, DEFAULT_FILTERS.window],
    ['model', elements.model.value, DEFAULT_FILTERS.model],
    ['state', elements.recorded_state.value, DEFAULT_FILTERS.recordedState],
    ['sort', elements.sort.value, DEFAULT_FILTERS.sort],
  ];
  for (const [key, value, defaultValue] of pairs) {
    if (value === defaultValue) url.searchParams.delete(key);
    else url.searchParams.set(key, value);
  }
  // Search text, selected IDs, reasoning, and role intentionally never enter browser history.
  window.history.replaceState(null, '', `${url.pathname}${url.search}`);
}

function scheduleFilterRender({ announceResult = true, updateUrl = false } = {}) {
  state.page = 1;
  state.pendingResultAnnouncement ||= announceResult;
  if (updateUrl) updateSafeQuery();
  if (state.renderFrame != null) return;
  state.renderFrame = requestAnimationFrame(() => {
    state.renderFrame = null;
    refreshResults();
    renderAll();
    if (state.pendingResultAnnouncement && state.result) {
      announce(`${wholeNumber.format(state.result.rows.length)} matching contexts, ${wholeNumber.format(state.result.matchCount)} matching session records.`);
    }
    state.pendingResultAnnouncement = false;
  });
}

function selectRecord(id, { focusDetail = true } = {}) {
  if (!state.index?.byId.has(id)) return;
  state.selectedId = id;
  state.selectionMismatch = !selectedIsMatch();
  state.lensOpen = true;
  if (window.matchMedia('(max-width: 767px)').matches) state.mobileView = 'detail';
  renderAll();
  const selected = state.index.byId.get(id);
  announce(`Selected ${selected.label}.`);
  if (focusDetail) requestAnimationFrame(() => elements.selected_region.focus({ preventScroll: false }));
}

function openLens({ focus = true } = {}) {
  if (!state.selectedId) return;
  state.lensOpen = true;
  renderLineage();
  if (focus) requestAnimationFrame(() => elements.close_lens.focus());
}

function closeLens({ returnFocus = true } = {}) {
  state.lensOpen = false;
  renderLineage();
  if (returnFocus && !elements.selected_region.hidden) elements.open_lens.focus();
}

async function copyText(value, successMessage) {
  try {
    if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
    await navigator.clipboard.writeText(value);
    announce(successMessage);
    return true;
  } catch {
    elements.copy_fallback_value.value = value;
    elements.copy_fallback.hidden = false;
    requestAnimationFrame(() => {
      elements.copy_fallback_value.focus();
      elements.copy_fallback_value.select();
    });
    announce('Copy failed — select and copy manually.');
    return false;
  }
}

async function copyResume(id) {
  if (!resumeActionsAllowed() || !state.index?.byId.has(id)) return;
  await copyText(`codex resume ${id}`, 'Resume command copied.');
}

async function copySelectedId() {
  if (!resumeActionsAllowed() || !state.selectedId) return;
  await copyText(state.selectedId, 'Session ID copied.');
}

async function copyMarkdown() {
  if (!actionsAllowed() || !state.result) return;
  const timestamp = new Date(state.snapshot.generatedAt).toISOString();
  const body = `Snapshot: ${timestamp}\n\n${buildMarkdownExport(state.result)}`;
  await copyText(body, 'Markdown copied.');
}

function csvWithSnapshot() {
  const timestamp = new Date(state.snapshot.generatedAt).toISOString();
  const lines = buildCsvExport(state.index, state.result).split('\n');
  return [
    `snapshot_at,${lines[0]}`,
    ...lines.slice(1).map((line) => `"${timestamp}",${line}`),
  ].join('\n');
}

function downloadCsv() {
  if (!actionsAllowed() || !state.result) return;
  try {
    const blobUrl = URL.createObjectURL(new Blob([csvWithSnapshot()], { type: 'text/csv;charset=utf-8' }));
    const link = document.createElement('a');
    link.href = blobUrl;
    link.download = `codex-session-inventory-${new Date(state.snapshot.generatedAt).toISOString().slice(0, 10)}.csv`;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(blobUrl), 0);
    announce('CSV downloaded.');
  } catch {
    announce('CSV export failed.');
  }
}

function clearFilters() {
  elements.search.value = '';
  elements.window.value = DEFAULT_FILTERS.window;
  elements.model.value = 'all';
  elements.recorded_state.value = DEFAULT_FILTERS.recordedState;
  elements.sort.value = DEFAULT_FILTERS.sort;
  elements.reasoning.value = 'all';
  elements.role.value = 'all';
  elements.advanced_filters.open = false;
  scheduleFilterRender({ updateUrl: true });
}

function dataUrl(pathname) {
  const url = new URL(pathname, window.location.origin);
  if (state.shareSafe) url.searchParams.set('share', '1');
  return `${url.pathname}${url.search}`;
}

function connectEvents() {
  state.eventSource?.close();
  const source = new EventSource(dataUrl('/api/events'));
  state.eventSource = source;
  source.addEventListener('snapshot-replace', (event) => {
    try { applySnapshot(JSON.parse(event.data)); }
    catch (error) {
      console.error(error);
      setConnectionStatus({ state: 'reconnecting-unavailable', label: 'RECONNECTING · INVALID SNAPSHOT' });
    }
  });
  source.addEventListener('status', (event) => {
    try { setConnectionStatus(JSON.parse(event.data)); } catch {}
  });
  source.addEventListener('unsupported-schema', (event) => {
    try { setConnectionStatus(JSON.parse(event.data)); }
    catch { setConnectionStatus({ state: 'unsupported-schema' }); }
  });
  source.addEventListener('error', () => {
    if (state.connectionState !== 'unsupported-schema') {
      setConnectionStatus({ state: 'reconnecting-unavailable', label: 'RECONNECTING · SNAPSHOT STREAM' });
    }
  });
}

async function initialize() {
  document.body.dataset.mode = state.viewMode;
  elements.mode_label.textContent = MODE_COPY.modeLabel;
  elements.mode_title.textContent = MODE_COPY.modeTitle;
  elements.mode_detail.textContent = MODE_COPY.modeDetail;
  elements.heading_note.textContent = MODE_COPY.headingNote;
  elements.privacy_boundary.innerHTML = `<strong>Privacy boundary.</strong> ${MODE_COPY.privacyDetail}`;
  elements.toggle_share_safe.hidden = state.publicSample;
  elements.toggle_share_safe.setAttribute('aria-pressed', String(state.shareSafe));
  elements.toggle_share_safe.textContent = MODE_COPY.toggleLabel || '';
  elements.install_link.hidden = !state.publicSample;
  elements.source_link.hidden = !state.publicSample;
  if (!state.publicSample && query.get('demo') === '1') {
    window.history.replaceState(null, '', withShareSafeMode(window.location.href, true));
  }
  if (state.publicSample) {
    elements.copy_id.textContent = 'Session ID · local install';
    elements.copy_resume.textContent = 'Resume · local install';
  } else if (state.shareSafe) {
    elements.copy_id.textContent = 'Session ID · hidden';
    elements.copy_resume.textContent = 'Resume · hidden';
  }
  elements.window.value = initialPreferences.window;
  elements.recorded_state.value = initialPreferences.recordedState;
  elements.sort.value = initialPreferences.sort;
  renderConnection();
  try {
    const response = await fetch(state.publicSample ? '/sample-snapshot.json' : dataUrl('/api/snapshot'));
    if (!response.ok) throw new Error(`Snapshot request failed with ${response.status}`);
    applySnapshot(await response.json(), { initial: true });
  } catch (error) {
    console.error(error);
    state.connectionState = 'reconnecting-unavailable';
    state.connectionLabel = state.publicSample ? 'SAMPLE DATA UNAVAILABLE' : 'LOCAL SNAPSHOT UNAVAILABLE';
    renderAll();
  }
  if (!state.publicSample) connectEvents();
}

elements.filters.addEventListener('submit', (event) => event.preventDefault());
elements.search.addEventListener('input', () => scheduleFilterRender());
for (const control of [elements.window, elements.model, elements.recorded_state, elements.sort]) {
  control.addEventListener('change', () => scheduleFilterRender({ updateUrl: true }));
}
for (const control of [elements.reasoning, elements.role]) {
  control.addEventListener('change', () => scheduleFilterRender());
}
elements.clear_filters.addEventListener('click', clearFilters);
elements.empty_clear.addEventListener('click', clearFilters);
elements.empty_all_states.addEventListener('click', () => {
  elements.recorded_state.value = 'all';
  scheduleFilterRender({ updateUrl: true });
});

elements.session_list.addEventListener('click', async (event) => {
  const action = event.target.closest('[data-action]');
  if (!action) return;
  const id = decodedId(action.dataset.id || '');
  if (action.dataset.action === 'select-record' || action.dataset.action === 'select-match') {
    selectRecord(id);
  } else if (action.dataset.action === 'copy-resume') {
    await copyResume(id);
  } else if (action.dataset.action === 'toggle-matches') {
    const contextId = decodedId(action.dataset.context || '');
    if (state.expandedMatches.has(contextId)) state.expandedMatches.delete(contextId);
    else state.expandedMatches.add(contextId);
    renderInventory();
    requestAnimationFrame(() => {
      [...elements.session_list.querySelectorAll('[data-action="toggle-matches"]')]
        .find((button) => decodedId(button.dataset.context) === contextId)?.focus();
    });
  }
});

elements.session_list.addEventListener('keydown', (event) => {
  const option = event.target.closest('.match-option');
  if (!option || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const options = [...option.closest('.match-list').querySelectorAll('.match-option')];
  const current = options.indexOf(option);
  let next = current;
  if (event.key === 'ArrowDown') next = Math.min(options.length - 1, current + 1);
  if (event.key === 'ArrowUp') next = Math.max(0, current - 1);
  if (event.key === 'Home') next = 0;
  if (event.key === 'End') next = options.length - 1;
  event.preventDefault();
  options[next].focus();
});

elements.lineage_content.addEventListener('click', (event) => {
  const action = event.target.closest('[data-action="select-lineage"]');
  if (action) selectRecord(decodedId(action.dataset.id));
});
elements.open_lens.addEventListener('click', () => openLens());
elements.close_lens.addEventListener('click', () => closeLens());
elements.lens_scrim.addEventListener('click', () => closeLens());
elements.copy_id.addEventListener('click', copySelectedId);
elements.copy_resume.addEventListener('click', () => copyResume(state.selectedId));
elements.copy_markdown.addEventListener('click', copyMarkdown);
elements.download_csv.addEventListener('click', downloadCsv);
elements.previous_page.addEventListener('click', () => {
  state.page = Math.max(1, state.page - 1);
  renderInventory();
  elements.results_summary.focus();
});
elements.next_page.addEventListener('click', () => {
  state.page += 1;
  renderInventory();
  elements.results_summary.focus();
});
elements.back_to_results.addEventListener('click', () => {
  state.mobileView = 'list';
  document.body.dataset.view = 'list';
  const selectedButton = elements.session_list.querySelector('[aria-current="true"]');
  (selectedButton || elements.results_summary).focus();
});
elements.close_copy_fallback.addEventListener('click', () => {
  elements.copy_fallback.hidden = true;
  elements.copy_resume.focus();
});
elements.toggle_share_safe.addEventListener('click', () => {
  if (state.publicSample) return;
  window.location.assign(withShareSafeMode(window.location.href, !state.shareSafe));
});

document.addEventListener('keydown', (event) => {
  const editable = event.target.matches('input, textarea, select, [contenteditable="true"]');
  if (event.key === '/' && !editable && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    elements.search.focus();
  }
  if (event.key === 'Escape' && !elements.copy_fallback.hidden) {
    elements.copy_fallback.hidden = true;
    elements.copy_resume.focus();
  } else if (event.key === 'Escape' && state.lensOpen
    && window.matchMedia('(max-width: 1199px)').matches) {
    closeLens();
  }
});

elements.selected_region.addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() !== 'r' || event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.target.closest('button, input, textarea, select, a')) return;
  event.preventDefault();
  copyResume(state.selectedId);
});

window.addEventListener('beforeunload', () => state.eventSource?.close());

initialize();
