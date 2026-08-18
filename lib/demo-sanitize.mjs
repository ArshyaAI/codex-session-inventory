const ROOT_NAMES = [
  'agent-ops-control',
  'release-train',
  'telemetry-lab',
  'data-pipeline',
  'reliability-sprint',
  'design-system',
  'benchmark-suite',
  'customer-workflow',
];

const PARENT_ENTRY_KINDS = new Set(['cli', 'vscode', 'exec', 'app', 'realtime_voice']);
const SAFE_AGENT_ROLES = new Set([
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

function stableHash(value, seed = 2166136261) {
  let hash = seed;
  for (const character of String(value)) {
    hash ^= character.codePointAt(0);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function knownAgentRole(value) {
  const candidate = String(value || '').trim().toLowerCase();
  if (!candidate) return null;
  return SAFE_AGENT_ROLES.has(candidate) ? candidate : 'custom';
}

function safeSourceKind(value) {
  const candidate = String(value || '').trim().toLowerCase();
  if (PARENT_ENTRY_KINDS.has(candidate) || SAFE_AGENT_ROLES.has(candidate)) return candidate;
  return 'unknown';
}

function safeThreadSource(value) {
  return value === 'user' || value === 'subagent' ? value : 'unknown';
}

export function demoId(value) {
  if (!value) return null;
  const first = stableHash(value).toString(16).padStart(8, '0');
  const second = stableHash(value, 3339675911).toString(16).padStart(8, '0');
  return `demo-${first}${second}`;
}

export function sanitizeThreadForDemo(thread) {
  const hash = stableHash(thread.id);
  const role = knownAgentRole(thread.role || thread.sourceKind) || 'agent';
  const sanitizedRole = thread.role == null ? null : knownAgentRole(thread.role);
  const sequence = String((hash % 89) + 11).padStart(2, '0');
  const project = ROOT_NAMES[hash % ROOT_NAMES.length];
  const isAgent = Boolean(thread.parentId)
    || (thread.threadSource === 'subagent' && !PARENT_ENTRY_KINDS.has(thread.sourceKind));

  return {
    ...thread,
    id: demoId(thread.id),
    parentId: demoId(thread.parentId),
    label: isAgent ? `${role} thread ${sequence}` : `${project} · session ${sequence}`,
    role: sanitizedRole,
    nickname: isAgent ? `${role}-${sequence}` : null,
    agentPath: isAgent ? `demo/${role}-${sequence}` : null,
    threadSource: safeThreadSource(thread.threadSource),
    sourceKind: safeSourceKind(thread.sourceKind),
    cwd: `~/src/${project}`,
  };
}

export function sanitizePayloadForDemo(payload) {
  return {
    ...payload,
    demo: true,
    threads: payload.threads.map(sanitizeThreadForDemo),
  };
}
