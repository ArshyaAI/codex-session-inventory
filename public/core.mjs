const AGENT_KINDS = new Set([
  'subagent',
  'explorer',
  'reviewer',
  'worker',
  'default',
  'monitor',
  'fast_worker',
  'guardian',
  'goal_scout',
  'goal_worker',
  'goal_judge',
]);

const PARENT_ENTRY_KINDS = new Set(['cli', 'vscode', 'exec', 'app', 'realtime_voice']);

function lexicalId(left, right) {
  return String(left.id).localeCompare(String(right.id));
}

function byUpdatedThenId(left, right) {
  return (right.updatedAt - left.updatedAt) || lexicalId(left, right);
}

function searchableText(thread) {
  return [
    thread.label,
    thread.id,
    thread.model,
    thread.reasoningEffort,
    thread.role,
    thread.nickname,
    thread.agentPath,
    thread.cwd,
    thread.sourceKind,
  ].filter(Boolean).join('\u0000').toLocaleLowerCase('en');
}

export function isAgentLike(thread) {
  if (thread.parentId) return true;
  if (PARENT_ENTRY_KINDS.has(thread.sourceKind)) return false;
  return thread.threadSource === 'subagent' || AGENT_KINDS.has(thread.sourceKind);
}

export function flattenThread(root, children) {
  const rows = [];
  const visited = new Set();

  function visit(thread, depth) {
    if (!thread || visited.has(thread.id)) return;
    visited.add(thread.id);
    rows.push({ ...thread, depth });
    for (const child of children.get(thread.id) || []) visit(child, depth + 1);
  }

  visit(root, 0);
  return rows;
}

export function aggregateThread(root, children) {
  const rows = flattenThread(root, children);
  return {
    tokens: rows.reduce((sum, thread) => sum + thread.tokens, 0),
    agents: Math.max(0, rows.length - 1),
    latest: rows.reduce((latest, thread) => Math.max(latest, thread.updatedAt), root.updatedAt),
  };
}

function resolveContexts(threads, byId, children) {
  const contextIdByThread = new Map();
  const contextKindById = new Map();

  for (const start of threads) {
    if (contextIdByThread.has(start.id)) continue;

    const path = [];
    const positions = new Map();
    let currentId = start.id;
    let contextId = null;

    while (true) {
      if (contextIdByThread.has(currentId)) {
        contextId = contextIdByThread.get(currentId);
        break;
      }

      if (positions.has(currentId)) {
        const cycle = path.slice(positions.get(currentId));
        contextId = [...cycle].sort((left, right) => left.localeCompare(right))[0];
        contextKindById.set(contextId, 'lineage-unavailable');
        for (const id of cycle) contextIdByThread.set(id, contextId);
        break;
      }

      const current = byId.get(currentId);
      positions.set(currentId, path.length);
      path.push(currentId);

      if (!current.parentId) {
        contextId = current.id;
        const kind = isAgentLike(current) && !(children.get(current.id)?.length)
          ? 'unattached'
          : 'root';
        contextKindById.set(contextId, kind);
        break;
      }

      if (!byId.has(current.parentId)) {
        contextId = current.id;
        contextKindById.set(contextId, 'missing-parent');
        break;
      }

      currentId = current.parentId;
    }

    for (const id of path) {
      if (!contextIdByThread.has(id)) contextIdByThread.set(id, contextId);
    }
  }

  return { contextIdByThread, contextKindById };
}

export function buildSessionIndex(threads) {
  const orderedThreads = [...threads].sort(byUpdatedThenId);
  const byId = new Map(orderedThreads.map((thread) => [thread.id, thread]));
  const children = new Map();

  for (const thread of orderedThreads) {
    if (!thread.parentId) continue;
    const siblings = children.get(thread.parentId) || [];
    siblings.push(thread);
    children.set(thread.parentId, siblings);
  }
  for (const siblings of children.values()) siblings.sort(byUpdatedThenId);

  const { contextIdByThread, contextKindById } = resolveContexts(orderedThreads, byId, children);
  const membersByContext = new Map();
  const searchTextById = new Map();

  for (const thread of orderedThreads) {
    const contextId = contextIdByThread.get(thread.id);
    const members = membersByContext.get(contextId) || [];
    members.push(thread);
    membersByContext.set(contextId, members);
    searchTextById.set(thread.id, searchableText(thread));
  }

  const aggregateByContext = new Map();
  const contexts = [...membersByContext.keys()].map((contextId) => {
    const context = byId.get(contextId);
    const members = membersByContext.get(contextId).sort(byUpdatedThenId);
    const aggregate = {
      tokens: members.reduce((sum, thread) => sum + thread.tokens, 0),
      descendants: Math.max(0, members.length - 1),
      latest: members.reduce((latest, thread) => Math.max(latest, thread.updatedAt), context.updatedAt),
      records: members.length,
    };
    aggregateByContext.set(contextId, aggregate);
    return {
      ...context,
      contextKind: contextKindById.get(contextId) || 'root',
    };
  }).sort(byUpdatedThenId);

  const contextById = new Map(contexts.map((context) => [context.id, context]));

  return {
    threads: orderedThreads,
    byId,
    children,
    contexts,
    contextById,
    contextIdByThread,
    contextKindById,
    membersByContext,
    aggregateByContext,
    searchTextById,
    roots: contexts.filter((context) => context.contextKind === 'root'),
    unattached: contexts.filter((context) => context.contextKind !== 'root'),
  };
}

// Backward-compatible name for callers that only need the graph primitives.
export const buildThreadIndex = buildSessionIndex;

function matchesRecord(thread, index, filters) {
  const search = String(filters.search || '').trim().toLocaleLowerCase('en');
  const cutoff = Number(filters.cutoff) || 0;
  if (thread.updatedAt < cutoff) return false;
  if (filters.model && filters.model !== 'all' && thread.model !== filters.model) return false;
  if (filters.reasoning && filters.reasoning !== 'all' && thread.reasoningEffort !== filters.reasoning) return false;
  if (filters.role && filters.role !== 'all' && thread.role !== filters.role) return false;
  if (filters.recordedState === 'archived' && !thread.archived) return false;
  if (filters.recordedState === 'unarchived' && thread.archived) return false;
  if (search && !index.searchTextById.get(thread.id).includes(search)) return false;
  return true;
}

export function filterSessionIndex(index, filters = {}) {
  const matchesByContext = new Map();

  for (const thread of index.threads) {
    if (!matchesRecord(thread, index, filters)) continue;
    const contextId = index.contextIdByThread.get(thread.id);
    const matches = matchesByContext.get(contextId) || [];
    matches.push(thread);
    matchesByContext.set(contextId, matches);
  }

  const rows = [...matchesByContext].map(([contextId, matches]) => {
    matches.sort(byUpdatedThenId);
    const context = index.contextById.get(contextId);
    const aggregate = index.aggregateByContext.get(contextId);
    return {
      context,
      aggregate,
      matches,
      contextMatched: matches.some((thread) => thread.id === contextId),
      descendantMatches: matches.filter((thread) => thread.id !== contextId),
      matchedLatest: matches.reduce((latest, thread) => Math.max(latest, thread.updatedAt), 0),
    };
  });

  const sort = filters.sort || 'recent';
  rows.sort((left, right) => {
    if (sort === 'tokens') return (right.aggregate.tokens - left.aggregate.tokens) || lexicalId(left.context, right.context);
    if (sort === 'descendants') return (right.aggregate.descendants - left.aggregate.descendants) || lexicalId(left.context, right.context);
    if (sort === 'title') return left.context.label.localeCompare(right.context.label) || lexicalId(left.context, right.context);
    return (right.matchedLatest - left.matchedLatest) || lexicalId(left.context, right.context);
  });

  return { rows, matchesByContext, matchCount: [...matchesByContext.values()].reduce((sum, matches) => sum + matches.length, 0) };
}

export function selectDefaultRecord(result) {
  let selected = null;
  for (const matches of result.matchesByContext.values()) {
    for (const thread of matches) {
      if (!selected || thread.updatedAt > selected.updatedAt || (thread.updatedAt === selected.updatedAt && thread.id < selected.id)) {
        selected = thread;
      }
    }
  }
  return selected?.id ?? null;
}

export function chooseDiscoveryTarget(row, selectedId = null, selectedContextId = null) {
  const selectedStillMatches = selectedContextId === row.context.id
    && row.matches.some((thread) => thread.id === selectedId);
  if (selectedStillMatches) return selectedId;
  if (row.contextMatched) return row.context.id;
  return row.matches[0]?.id ?? row.context.id;
}

export function pathToRecord(index, recordId) {
  const record = index.byId.get(recordId);
  if (!record) return { available: false, kind: 'missing', ids: [], labels: [] };
  const contextId = index.contextIdByThread.get(recordId);
  const kind = index.contextKindById.get(contextId) || 'root';
  if (kind === 'lineage-unavailable') {
    return { available: false, kind, ids: [record.id], labels: [record.label] };
  }

  const reversed = [];
  const visited = new Set();
  let current = record;
  while (current && !visited.has(current.id)) {
    visited.add(current.id);
    reversed.push(current);
    if (current.id === contextId) break;
    current = index.byId.get(current.parentId);
  }
  reversed.reverse();
  const reachedContext = reversed[0]?.id === contextId;
  return {
    available: reachedContext,
    kind,
    ids: reversed.map((thread) => thread.id),
    labels: reversed.map((thread) => thread.label),
  };
}

function subtreeStats(index, startId, contextId) {
  const visited = new Set();
  let tokens = 0;
  let latest = 0;

  function visit(id) {
    if (visited.has(id) || index.contextIdByThread.get(id) !== contextId) return;
    const thread = index.byId.get(id);
    if (!thread) return;
    visited.add(id);
    tokens += thread.tokens;
    latest = Math.max(latest, thread.updatedAt);
    for (const child of index.children.get(id) || []) visit(child.id);
  }

  visit(startId);
  return { tokens, records: visited.size, descendants: Math.max(0, visited.size - 1), latest };
}

export function buildLineageLens(index, contextId, selectedId = contextId, limit = 5) {
  const context = index.contextById.get(contextId);
  const aggregate = index.aggregateByContext.get(contextId);
  const kind = index.contextKindById.get(contextId) || 'root';
  const path = pathToRecord(index, selectedId);

  if (!context || !aggregate || kind === 'lineage-unavailable') {
    return {
      available: false,
      kind,
      context,
      aggregate,
      rows: [],
      selectedPath: path,
      remainingDirect: { count: 0, tokens: 0 },
      nestedDescendants: Math.max(0, (aggregate?.descendants || 0)),
    };
  }

  const direct = (index.children.get(contextId) || [])
    .filter((thread) => index.contextIdByThread.get(thread.id) === contextId)
    .map((thread) => ({ thread, stats: subtreeStats(index, thread.id, contextId) }))
    .sort((left, right) => (right.stats.tokens - left.stats.tokens) || byUpdatedThenId(left.thread, right.thread));

  const selectedBranchId = path.ids.length > 1 ? path.ids[1] : null;
  const selectedBranch = direct.find((entry) => entry.thread.id === selectedBranchId);
  const rows = direct.slice(0, limit);
  if (selectedBranch && !rows.some((entry) => entry.thread.id === selectedBranch.thread.id)) {
    if (rows.length === limit) rows[limit - 1] = selectedBranch;
    else rows.push(selectedBranch);
  }

  const shown = new Set(rows.map((entry) => entry.thread.id));
  const remaining = direct.filter((entry) => !shown.has(entry.thread.id));

  return {
    available: true,
    kind,
    context,
    aggregate,
    rows: rows.map((entry) => ({
      ...entry,
      selected: entry.thread.id === selectedBranchId,
      percentage: aggregate.tokens > 0 ? (entry.stats.tokens / aggregate.tokens) * 100 : 0,
    })),
    selectedPath: path,
    remainingDirect: {
      count: remaining.length,
      tokens: remaining.reduce((sum, entry) => sum + entry.stats.tokens, 0),
    },
    nestedDescendants: Math.max(0, aggregate.descendants - direct.length),
  };
}

function rankRows(rows, threshold = 0.8, selectedId = null) {
  const ranked = [...rows].sort((left, right) => (right.tokens - left.tokens) || lexicalId(left, right));
  const total = ranked.reduce((sum, thread) => sum + thread.tokens, 0);

  if (total === 0) {
    return {
      total,
      ranked: ranked.map((thread, index) => ({
        ...thread,
        rank: index + 1,
        percentage: 0,
        cumulativePercentage: 0,
      })),
      cutoffCount: 0,
      topRows: [],
      middleGroup: null,
      tailGroup: null,
      selected: selectedId ? { id: selectedId, group: 'zero', row: null } : null,
      reconciled: true,
      zeroTotal: true,
    };
  }

  let cumulative = 0;
  let cutoffCount = 0;
  const enriched = ranked.map((thread, index) => {
    cumulative += thread.tokens;
    const percentage = (thread.tokens / total) * 100;
    const cumulativePercentage = (cumulative / total) * 100;
    if (cutoffCount === 0 && cumulativePercentage >= threshold * 100) cutoffCount = index + 1;
    return { ...thread, rank: index + 1, percentage, cumulativePercentage };
  });
  if (cutoffCount === 0) cutoffCount = enriched.length;

  const topEnd = Math.min(5, cutoffCount);
  const topRows = enriched.slice(0, topEnd);
  const middleRows = cutoffCount > 5 ? enriched.slice(5, cutoffCount) : [];
  const tailRows = enriched.slice(cutoffCount);

  const group = (items, startRank, endRank) => items.length === 0 ? null : {
    startRank,
    endRank,
    count: items.length,
    tokens: items.reduce((sum, thread) => sum + thread.tokens, 0),
    percentage: (items.reduce((sum, thread) => sum + thread.tokens, 0) / total) * 100,
    cumulativePercentage: items.at(-1).cumulativePercentage,
  };

  const middleGroup = group(middleRows, 6, cutoffCount);
  const tailGroup = group(tailRows, cutoffCount + 1, enriched.length);
  const countedTokens = topRows.reduce((sum, thread) => sum + thread.tokens, 0)
    + (middleGroup?.tokens || 0)
    + (tailGroup?.tokens || 0);
  const countedRecords = topRows.length + (middleGroup?.count || 0) + (tailGroup?.count || 0);
  const monotonic = enriched.every((thread, index) => index === 0
    || thread.cumulativePercentage >= enriched[index - 1].cumulativePercentage);
  const reconciled = countedTokens === total && countedRecords === enriched.length && monotonic;

  const selectedRow = selectedId ? enriched.find((thread) => thread.id === selectedId) : null;
  let selected = null;
  if (selectedId) {
    const rank = selectedRow?.rank || null;
    const selectedGroup = !rank ? 'missing' : rank <= topEnd ? 'top' : rank <= cutoffCount ? 'middle' : 'tail';
    selected = { id: selectedId, group: selectedGroup, row: selectedRow || null };
  }

  return {
    total,
    ranked: enriched,
    cutoffCount,
    topRows,
    middleGroup,
    tailGroup,
    selected,
    reconciled,
    zeroTotal: false,
  };
}

export function rankThreadUsage(root, children, threshold = 0.8) {
  return rankRows(flattenThread(root, children), threshold, root.id);
}

export function rankContextUsage(index, contextId, selectedId = contextId, threshold = 0.8) {
  const context = index.contextById.get(contextId);
  if (!context) return rankRows([], threshold, selectedId);
  return rankRows(flattenThread(context, index.children), threshold, selectedId);
}

function markdownCell(value) {
  return String(value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ');
}

function csvCell(value) {
  return `"${String(value ?? '').replaceAll('"', '""')}"`;
}

export function buildMarkdownExport(result) {
  const lines = [
    '| Session | Model · reasoning | Descendants | Root own raw | Subtree raw | DB updated |',
    '|---|---|---:|---:|---:|---|',
  ];
  for (const { context, aggregate } of result.rows) {
    const model = [context.model, context.reasoningEffort].filter(Boolean).join(' · ');
    lines.push(`| ${markdownCell(context.label)} | ${markdownCell(model)} | ${aggregate.descendants} | ${context.tokens} | ${aggregate.tokens} | ${new Date(aggregate.latest).toISOString()} |`);
  }
  return lines.join('\n');
}

export function buildCsvExport(index, result) {
  const headers = [
    'context_id', 'thread_id', 'parent_thread_id', 'context_kind', 'label', 'model',
    'reasoning_effort', 'role', 'recorded_state', 'raw_tokens', 'updated_at',
  ];
  const rows = [];
  for (const { context } of result.rows) {
    for (const thread of index.membersByContext.get(context.id) || []) {
      rows.push([
        context.id,
        thread.id,
        thread.parentId,
        context.contextKind,
        thread.label,
        thread.model,
        thread.reasoningEffort,
        thread.role,
        thread.archived ? 'archived' : 'unarchived',
        thread.tokens,
        new Date(thread.updatedAt).toISOString(),
      ].map(csvCell).join(','));
    }
  }
  return [headers.join(','), ...rows].join('\n');
}
