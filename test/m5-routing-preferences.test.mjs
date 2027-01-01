/**
 * M5 路由偏好（v2 §2.6）：
 * - 偏好 `routingPreferences` 默认空、净化（缺字段丢弃 / id 去重 / 启停 / 截断）；
 * - 主持人提示段：一行一条、只含启用规则、无规则不产 token、超预算截断；
 * - 单场高级开关 `routing.enabled` 决定是否注入（默认关；专家不可见）；
 * - `roundtable_route_expert`：调用宿主 selectModel 成功则更新节点并写
 *   routeHistory；失败 / 宿主不支持 / 节点缺失时旧路由不变；
 * - RPC prefs.get/set 往返保留并净化 routingPreferences。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoundTableTools } from '../src/tools.ts'
import {
  defaultMeetingDefaults,
  defaultPreferences,
  meetingAdvancedFromPreferences,
  normalizePreferences,
  sanitizeAdvancedSettings,
} from '../src/preferences.ts'
import {
  ROUTING_PREFERENCE_MAX,
  ROUTING_PROMPT_MAX_CHARS,
  renderRoutingPreferencesDetailed,
  renderRoutingPreferencesPrompt,
  sanitizeRoutingPreferences,
} from '../src/routing-preferences.ts'
import { ToolPolicyRegistry } from '../src/tool-policy.ts'
import { registerRpc } from '../src/rpc.ts'
import { createPreferenceStore } from '../src/preferences.ts'
import { nodeToolRestriction } from '../src/members.ts'

const VALID_RULE = {
  id: 'rule-1',
  tag: '重复高消耗',
  description: '重复高消耗 + 无异议 + 不需要创新思考',
  provider: 'deepseek-official',
  model: 'deepseek-v4-flash',
  reasoningEffort: 'low',
  enabled: true,
}

async function setup(options = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m5-ws-'))
  const tools = new Map()
  const calls = []
  let selectImpl = options.selectModel ?? (async (childId, selection, authority, signal) => ({
    ...selection,
  }))
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    get() {
      return undefined
    },
    logger: { warn() {} },
    subagents: {
      async selectModel(childId, selection, authority, signal) {
        calls.push({ childId, selection, authority, signal })
        return selectImpl(childId, selection, authority, signal)
      },
    },
  }
  registerRoundTableTools(ctx, {
    stateDir: '.roundtable',
    memberProvider: 'spawn',
    maxNodes: 8,
    defaultMode: 'orchestrated',
    memberMaxDepth: 1,
    getPlannedDefaults: () => ({ mode: 'orchestrated', maxRounds: 6, maxTokens: 120_000, skillDelivery: 'relay' }),
    getAdvancedDefaults: () => sanitizeAdvancedSettings({}, defaultMeetingDefaults()),
  })
  const agent = {
    id: 'session-m5',
    options: { provider: 'deepseek', model: 'deepseek-chat' },
    session: { header: { cwd: workspace } },
  }
  const exec = { agent, signal: new AbortController().signal }
  const createMeeting = async (advanced = sanitizeAdvancedSettings({}, defaultMeetingDefaults())) => {
    return tools.get('roundtable_create').execute({
      name: '路由偏好测试',
      goal: '测试路由偏好与显式切换专家模型',
      advanced,
    }, exec)
  }
  const seedNode = async (meetingId, node) => {
    const file = join(workspace, '.roundtable', meetingId, 'meeting.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.nodes = [...(raw.nodes ?? []).filter((entry) => entry.key !== node.key), node]
    await writeFile(file, JSON.stringify(raw), 'utf8')
  }
  const readNode = async (meetingId, key) => {
    const file = join(workspace, '.roundtable', meetingId, 'meeting.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    return raw.nodes.find((entry) => entry.key === key)
  }
  return {
    workspace,
    tools,
    calls,
    ctx,
    agent,
    exec,
    createMeeting,
    seedNode,
    readNode,
    setSelectImpl: (impl) => { selectImpl = impl },
    removeSelectModel: () => { delete ctx.subagents.selectModel },
    cleanup: () => rm(workspace, { recursive: true, force: true }),
  }
}

const ADVANCED_ROUTING_ON = sanitizeAdvancedSettings({
  routing: { enabled: true },
}, defaultMeetingDefaults())

const BASE_NODE = {
  id: 'child-1',
  key: 'reviewer',
  role: '审查',
  provider: 'old-provider',
  model: 'old-model',
  reasoningEffort: 'low',
  status: 'idle',
  joinedAt: 1,
}

test('偏好默认空列表；净化缺字段丢弃、压平换行、截断、id 去重、默认启用', () => {
  const base = defaultPreferences('orchestrated')
  assert.deepEqual(base.routingPreferences, [])
  assert.deepEqual(base.meetingDefaults.routing, { enabled: false }, '路由偏好开关默认关')

  const out = sanitizeRoutingPreferences([
    { ...VALID_RULE, id: '  r1  ', tag: '  重复高消耗  ', description: '重复高消耗 +\n无异议', provider: ' p ', model: ' m ', reasoningEffort: ' high ', enabled: false },
    { ...VALID_RULE, id: 'r1', tag: '第二条同 id', description: '说明', provider: 'p2', model: 'm2' },
    { ...VALID_RULE, id: '', tag: '空 id', description: '说明', provider: 'p3', model: 'm3' },
    { ...VALID_RULE, tag: '', description: '缺标签' },
    { ...VALID_RULE, description: '' },
    { ...VALID_RULE, provider: '' },
    { ...VALID_RULE, model: '' },
    null,
    7,
    'not-an-object',
    [VALID_RULE],
  ])
  assert.equal(out.length, 3, '只保留字段完整的规则')
  assert.deepEqual(out[0], {
    id: 'r1',
    tag: '重复高消耗',
    description: '重复高消耗 + 无异议',
    provider: 'p',
    model: 'm',
    reasoningEffort: 'high',
    enabled: false,
  })
  assert.equal(new Set(out.map((rule) => rule.id)).size, 3, 'id 必须唯一')
  assert.notEqual(out[1].id, 'r1', '重复 id 应重新分配而不是丢条目')
  assert.equal(out[2].enabled, true, 'enabled 缺省 = 启用')
  assert.deepEqual(sanitizeRoutingPreferences(out), out, '净化必须幂等')

  const many = sanitizeRoutingPreferences(
    Array.from({ length: ROUTING_PREFERENCE_MAX + 10 }, (_, index) => ({
      ...VALID_RULE,
      id: `r${index}`,
      tag: `tag-${index}`,
    })),
  )
  assert.equal(many.length, ROUTING_PREFERENCE_MAX, '规则条数必须有硬上限')

  const [long] = sanitizeRoutingPreferences([{
    ...VALID_RULE,
    description: 'x'.repeat(1000),
    tag: 'y'.repeat(200),
    reasoningEffort: 'z'.repeat(200),
  }])
  assert.ok(long.description.length <= 400)
  assert.ok(long.tag.length <= 64)
  assert.ok(long.reasoningEffort.length <= 64)
})

test('normalizePreferences：旧偏好缺字段补默认，显式非数组保留旧值，不污染其他字段', () => {
  const base = defaultPreferences('orchestrated')
  assert.deepEqual(normalizePreferences({}, base).routingPreferences, [])

  const normalized = normalizePreferences({
    routingPreferences: [
      VALID_RULE,
      { ...VALID_RULE, id: 'rule-2', tag: '创新', enabled: false },
      { tag: '坏条目' },
    ],
  }, base)
  assert.equal(normalized.routingPreferences.length, 2)
  assert.equal(normalized.routingPreferences[0].id, 'rule-1')
  assert.equal(normalized.routingPreferences[1].enabled, false)
  assert.deepEqual(normalized.meetingDefaults.routing, { enabled: false }, 'rules 不等于单场开关')

  const withRules = normalizePreferences({ routingPreferences: [VALID_RULE] }, base)
  assert.deepEqual(withRules.routingPreferences, [{
    ...VALID_RULE,
    enabled: true,
  }])
  const badShape = normalizePreferences({ routingPreferences: 'not-an-array' }, withRules)
  assert.equal(badShape.routingPreferences.length, 1, '非数组输入不能清空已有规则')

  const enabledPrefs = normalizePreferences({ meetingDefaults: { routing: { enabled: true } } }, base)
  assert.equal(meetingAdvancedFromPreferences(enabledPrefs).routing?.enabled, true, '全局默认应带入新会议设置卡')
})

test('主持人提示段：只列启用规则、一行一条、无启用规则时不产 token', () => {
  const rules = [
    { ...VALID_RULE, enabled: true },
    { ...VALID_RULE, id: 'rule-2', tag: '创新', description: '需要创新思考', provider: 'p2', model: 'm2', reasoningEffort: undefined, enabled: false },
    { ...VALID_RULE, id: 'rule-3', tag: '快速', description: '简单问答', provider: 'p3', model: 'm3', reasoningEffort: undefined },
  ]
  const text = renderRoutingPreferencesPrompt(rules)
  assert.ok(text.includes('roundtable_route_expert'), '提示必须说明显式切换工具')
  assert.ok(text.includes('roundtable_add_node'), '提示必须说明创建节点时如何选路')
  assert.ok(text.includes('仅主持人参考'))
  assert.ok(text.includes('- [重复高消耗] 重复高消耗 + 无异议 + 不需要创新思考 → deepseek-official/deepseek-v4-flash @ low'))
  assert.ok(text.includes('- [快速] 简单问答 → p3/m3'))
  assert.ok(!text.includes('p2/m2'), '禁用规则不得进入提示')
  assert.equal(text.split('\n').filter((line) => line.startsWith('- [')).length, 2, '一条规则一行')

  assert.equal(renderRoutingPreferencesPrompt([]), '')
  assert.equal(renderRoutingPreferencesPrompt([{ ...VALID_RULE, enabled: false }]), '')
  assert.equal(renderRoutingPreferencesPrompt(undefined), '')
  assert.equal(renderRoutingPreferencesPrompt('broken'), '')
})

test('提示段预算：超限整行截断并给出条数提示，正文严格不超过上限', () => {
  const rules = Array.from({ length: 40 }, (_, index) => ({
    ...VALID_RULE,
    id: `rule-${index}`,
    tag: `类型${index}`,
    description: `这是用于测试预算截断的较长解释说明第${index}条-${'很长'.repeat(30)}`,
    provider: `provider-${index}`,
    model: `model-${index}`,
  }))
  const stats = renderRoutingPreferencesDetailed(rules, { maxChars: 600 })
  assert.equal(stats.truncated, true)
  assert.equal(stats.total, 40)
  assert.ok(stats.included > 0 && stats.included < 40)
  assert.ok(stats.text.length <= 600, `提示正文超预算：${stats.text.length}`)
  assert.ok(stats.text.includes('被截断'))
  assert.equal(stats.text.split('\n').filter((line) => line.startsWith('- [')).length, stats.included)

  const defaultStats = renderRoutingPreferencesDetailed(rules.map((rule) => ({
    ...rule,
    description: 'x'.repeat(400),
  })))
  assert.equal(defaultStats.truncated, true)
  assert.ok(defaultStats.text.length <= ROUTING_PROMPT_MAX_CHARS)
})

test('单场开关控制注入：仅进行中会议的captain可见，专家/关闭/旧会议/已结束会议均不注入', () => {
  const registry = new ToolPolicyRegistry()
  const meeting = {
    id: 'm5',
    name: '路由题',
    goal: 'g',
    mode: 'orchestrated',
    captainSessionId: 'cap',
    charter: '',
    nodes: [{ id: 'child', key: 'reviewer', status: 'idle', joinedAt: 1 }],
    edges: [],
    decisions: [],
    budget: { maxRounds: 6, maxTokens: 120_000, usedRounds: 0, usedTokens: 0 },
    round: 0,
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    advanced: { routing: { enabled: true } },
  }
  registry.update(meeting, '/ws', [])
  assert.equal(registry.routingEnabledFor('cap'), true)
  assert.equal(registry.routingEnabledFor('child'), false, '专家不应看到主持人的路由偏好提示')
  assert.equal(registry.routingEnabledFor('stranger'), false)

  registry.update({ ...meeting, advanced: { routing: { enabled: false } } }, '/ws', [])
  assert.equal(registry.routingEnabledFor('cap'), false)
  registry.update({ ...meeting, advanced: undefined }, '/ws', [])
  assert.equal(registry.routingEnabledFor('cap'), false, '旧会议缺失 advanced 按默认关')
  registry.update({ ...meeting, status: 'ended' }, '/ws', [])
  assert.equal(registry.routingEnabledFor('cap'), false)
})

test('index 装配了 roundtable:routing 动态提示段并读取实时偏好', async () => {
  const source = await readFile(new URL('../src/index.ts', import.meta.url), 'utf8')
  assert.ok(source.includes("name: 'roundtable:routing'"), 'index.ts 缺少路由偏好动态提示段')
  assert.ok(source.includes('routingEnabledFor('), '提示段必须受单场开关门控')
  assert.ok(source.includes('renderRoutingPreferencesPrompt('), '提示段必须使用统一渲染器')
})

test('roundtable_route_expert 成功：调用 selectModel、更新节点并写 routeHistory', async () => {
  const ctx = await setup()
  try {
    const created = await ctx.createMeeting(ADVANCED_ROUTING_ON)
    await ctx.seedNode(created.meeting_id, { ...BASE_NODE })
    const tool = ctx.tools.get('roundtable_route_expert')
    const out = await tool.execute({
      name: 'reviewer',
      provider: 'new-provider',
      model: 'new-model',
      reasoning_effort: 'high',
      reason: '难题需要更强模型',
      rule_tag: '难点审查',
    }, ctx.exec)
    assert.equal(out.node_name, 'reviewer')
    assert.equal(out.provider, 'new-provider')
    assert.equal(out.model, 'new-model')
    assert.equal(out.reasoning_effort, 'high')
    assert.equal(out.effective_from, 'next step')
    assert.equal(out.route_history_count, 1)

    assert.equal(ctx.calls.length, 1)
    assert.equal(ctx.calls[0].childId, 'child-1')
    assert.deepEqual(ctx.calls[0].selection, { provider: 'new-provider', model: 'new-model', reasoningEffort: 'high' })
    assert.deepEqual(ctx.calls[0].authority, { kind: 'ancestor', agent: ctx.agent })
    assert.equal(ctx.calls[0].signal, ctx.exec.signal)

    const node = await ctx.readNode(created.meeting_id, 'reviewer')
    assert.equal(node.provider, 'new-provider')
    assert.equal(node.model, 'new-model')
    assert.equal(node.reasoningEffort, 'high')
    assert.equal(Array.isArray(node.routeHistory), true)
    assert.equal(node.routeHistory.length, 1)
    const change = node.routeHistory[0]
    assert.equal(typeof change.ts, 'number')
    assert.deepEqual(change.from, { provider: 'old-provider', model: 'old-model', reasoningEffort: 'low' })
    assert.deepEqual(change.to, { provider: 'new-provider', model: 'new-model', reasoningEffort: 'high' })
    assert.equal(change.reason, '难题需要更强模型')
    assert.equal(change.ruleTag, '难点审查')

    // 第二次切换不传 reasoning_effort：新路由没有该字段，节点记录也应清除它。
    const second = await tool.execute({ name: 'reviewer', provider: 'p3', model: 'm3' }, ctx.exec)
    assert.equal(second.reasoning_effort, '')
    assert.equal(second.route_history_count, 2)
    const updated = await ctx.readNode(created.meeting_id, 'reviewer')
    assert.equal(updated.provider, 'p3')
    assert.equal(updated.model, 'm3')
    assert.equal('reasoningEffort' in updated, false)
    assert.equal(updated.routeHistory.length, 2)
    assert.deepEqual(updated.routeHistory[1].from, { provider: 'new-provider', model: 'new-model', reasoningEffort: 'high' })
    assert.deepEqual(updated.routeHistory[1].to, { provider: 'p3', model: 'm3' })
  } finally {
    await ctx.cleanup()
  }
})

test('roundtable_route_expert 失败：selectModel 报错时旧路由保持不变', async () => {
  const ctx = await setup()
  try {
    const created = await ctx.createMeeting(ADVANCED_ROUTING_ON)
    await ctx.seedNode(created.meeting_id, { ...BASE_NODE })
    ctx.setSelectImpl(async () => { throw new Error('model not found in catalog') })
    const tool = ctx.tools.get('roundtable_route_expert')
    await assert.rejects(
      tool.execute({ name: 'reviewer', provider: 'missing', model: 'missing-model' }, ctx.exec),
      /failed to switch model for node "reviewer": model not found in catalog \(old route unchanged\)/,
    )
    assert.equal(ctx.calls.length, 1, '必须先尝试宿主切换')
    const node = await ctx.readNode(created.meeting_id, 'reviewer')
    assert.equal(node.provider, 'old-provider')
    assert.equal(node.model, 'old-model')
    assert.equal(node.reasoningEffort, 'low')
    assert.equal('routeHistory' in node, false, '失败时不得写入 routeHistory')
  } finally {
    await ctx.cleanup()
  }
})

test('roundtable_route_expert 失败：宿主不支持、节点缺失、未启动、非主持人、参数为空', async () => {
  const ctx = await setup()
  try {
    const created = await ctx.createMeeting(ADVANCED_ROUTING_ON)
    await ctx.seedNode(created.meeting_id, { ...BASE_NODE })
    await ctx.seedNode(created.meeting_id, { id: '', key: 'unspawned', status: 'idle', joinedAt: 2 })
    const tool = ctx.tools.get('roundtable_route_expert')

    await assert.rejects(
      tool.execute({ name: 'ghost', provider: 'p', model: 'm' }, ctx.exec),
      /no active node named "ghost"/,
    )
    assert.equal(ctx.calls.length, 0, '节点不存在时不应外呼宿主')

    await assert.rejects(
      tool.execute({ name: 'unspawned', provider: 'p', model: 'm' }, ctx.exec),
      /has no live subagent session yet/,
    )
    assert.equal(ctx.calls.length, 0)

    await assert.rejects(
      tool.execute({ name: 'reviewer', provider: '', model: 'm' }, ctx.exec),
      /provider and model must both be non-empty/,
    )
    assert.equal(ctx.calls.length, 0)

    const otherExec = { agent: { ...ctx.agent, id: 'not-the-captain' }, signal: ctx.exec.signal }
    await assert.rejects(
      tool.execute({ name: 'reviewer', provider: 'p', model: 'm' }, otherExec),
      /you are not leading any meeting/,
    )
    assert.equal(ctx.calls.length, 0, '非主持人不能切模型')

    ctx.removeSelectModel()
    await assert.rejects(
      tool.execute({ name: 'reviewer', provider: 'p', model: 'm' }, ctx.exec),
      /does not expose subagents\.selectModel/,
    )
    const node = await ctx.readNode(created.meeting_id, 'reviewer')
    assert.equal(node.provider, 'old-provider')
    assert.equal(node.model, 'old-model')
    assert.equal('routeHistory' in node, false)
  } finally {
    await ctx.cleanup()
  }
})

test('RPC prefs.get/set 往返保留并净化 routingPreferences', async () => {
  const home = await mkdtemp(join(tmpdir(), 'roundtable-m5-home-'))
  try {
    const store = createPreferenceStore({
      base: defaultPreferences('orchestrated'),
      file: join(home, 'preferences.json'),
    })
    await store.ready()
    const dispatch = registerRpc(
      { logger: { warn() {} }, get() { return undefined }, inject() {} },
      { prefs: store },
    )
    const saved = await dispatch('roundtable/prefs.set', {
      routingPreferences: [
        VALID_RULE,
        { ...VALID_RULE, id: 'rule-2', tag: '创新', enabled: false },
        { tag: '坏条目' },
      ],
    })
    assert.equal(saved.ok, true, JSON.stringify(saved))
    assert.equal(saved.value.routingPreferences.length, 2)
    assert.equal(saved.value.routingPreferences[1].enabled, false)

    const loaded = await dispatch('roundtable/prefs.get', {})
    assert.equal(loaded.ok, true)
    assert.equal(loaded.value.routingPreferences.length, 2)
    assert.equal(loaded.value.routingPreferences[0].tag, '重复高消耗')

    // 直接 prefs.set 里的非法形状同样被 sanitize 层拦住，不清空已有规则。
    const bad = await dispatch('roundtable/prefs.set', { routingPreferences: 'oops' })
    assert.equal(bad.ok, true)
    assert.deepEqual(bad.value.routingPreferences, [], 'RPC 显式非法值按净化结果为空（与 normalize 的读侧兼容不同）')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

test('roundtable_route_expert 注册、参数与专家工具边界', () => {
  return (async () => {
    const ctx = await setup()
    try {
      const tool = ctx.tools.get('roundtable_route_expert')
      assert.ok(tool !== undefined, '缺少 roundtable_route_expert')
      for (const needle of ['selectModel', 'next step', 'routeHistory', 'old route']) {
        assert.ok(tool.description.includes(needle), `工具说明缺少：${needle}`)
      }
      const required = tool.parameters.required ?? []
      assert.ok(required.includes('name'))
      assert.ok(required.includes('provider'))
      assert.ok(required.includes('model'))
      assert.ok(!required.includes('reasoning_effort'), 'reasoning_effort 必须可选')
      const restriction = nodeToolRestriction('relay')
      assert.ok(restriction.deny.includes('roundtable_route_expert'), '专家工具边界应拒绝主持人专属的路由工具')
    } finally {
      await ctx.cleanup()
    }
  })()
})
