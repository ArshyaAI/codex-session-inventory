const ROLES = ['explorer', 'worker', 'reviewer', 'default'];
const MODELS = ['gpt-5.6-luna', 'gpt-5.6-luna', 'gpt-5.6-terra', 'gpt-5.6-sol'];

function record({
  id,
  parentId = null,
  label,
  model,
  reasoningEffort,
  role = null,
  cwd,
  tokens,
  archived = false,
  updatedAt,
}) {
  return {
    id,
    parentId,
    edgeStatus: parentId ? 'completed' : null,
    label,
    model,
    reasoningEffort,
    role,
    nickname: role ? `${role}-demo` : null,
    agentPath: role ? `demo/${role}` : null,
    cwd,
    tokens,
    archived,
    createdAt: updatedAt - 60_000,
    updatedAt,
    threadSource: parentId ? 'subagent' : 'user',
    sourceKind: parentId ? role : 'cli',
  };
}

export function createPublicDemoSnapshot({ generatedAt = Date.now() } = {}) {
  const threads = [];
  const rootId = 'demo-public-observability-root';
  const cwd = '~/src/agent-observability';

  threads.push(record({
    id: rootId,
    label: 'agent-observability · session 42',
    model: 'gpt-5.6-sol',
    reasoningEffort: 'ultra',
    cwd,
    tokens: 3_130_000_000,
    updatedAt: generatedAt - 1_000,
  }));

  for (let index = 0; index < 1_080; index += 1) {
    const role = ROLES[index % ROLES.length];
    const isNested = index >= 900;
    const parentId = isNested
      ? `demo-public-agent-${String(index % 20).padStart(4, '0')}`
      : rootId;
    const highConcentrationToken = 2_400_000_000
      - Math.round((1_200_000_000 * Math.min(index, 93)) / 93);
    const tokens = index < 94 ? highConcentrationToken : 43_000_000;
    threads.push(record({
      id: `demo-public-agent-${String(index).padStart(4, '0')}`,
      parentId,
      label: `${role} thread ${String(index + 1).padStart(4, '0')}`,
      model: MODELS[index % MODELS.length],
      reasoningEffort: role === 'reviewer' ? 'high' : 'medium',
      role,
      cwd,
      tokens,
      updatedAt: generatedAt - 2_000 - index,
    }));
  }

  for (let index = 1; index < 700; index += 1) {
    const project = ['release-train', 'telemetry-lab', 'reliability-sprint', 'data-pipeline'][index % 4];
    threads.push(record({
      id: `demo-public-root-${String(index).padStart(4, '0')}`,
      label: `${project} · session ${String((index % 89) + 11).padStart(2, '0')}`,
      model: MODELS[index % MODELS.length],
      reasoningEffort: index % 5 === 0 ? 'high' : 'medium',
      cwd: `~/src/${project}`,
      tokens: 1_000_000 + ((index * 7919) % 49_000_000),
      archived: index % 23 === 0,
      updatedAt: generatedAt - 3_600_000 - index * 60_000,
    }));
  }

  return {
    generatedAt,
    dataVersion: 1,
    count: threads.length,
    threads,
    serverSessionId: 'public-demo-v1',
    revision: 1,
    pollMs: 0,
    demo: true,
    synthetic: true,
    streamState: 'connected',
    lastSuccessfulAt: generatedAt,
  };
}
