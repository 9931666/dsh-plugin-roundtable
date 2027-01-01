/**
 * 工具库策略/guard（rc.21 M2）：主持人共享、逐专家覆盖、工作区过滤、提示词
 * 只列选中工具、guard 在会议外/未选中/禁用工具库时拒绝。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { normalizeToolManifest } from '../src/tool-library.ts'
import {
  ToolPolicyRegistry,
  allowedToolIdsFor,
  buildToolsPrompt,
  createToolGuard,
  summarizeParameters,
} from '../src/tool-policy.ts'

function manifest(id, overrides = {}) {
  const result = normalizeToolManifest({
    schemaVersion: 1,
    id,
    name: id,
    description: `${id} 工具`,
    command: ['node', 'adapter.mjs'],
    parameters: { type: 'object', properties: { q: { type: 'string', description: '查询词' } }, required: ['q'] },
    risk: 'read',
    ...overrides,
  })
  assert.equal(result.ok, true)
  return result.manifest
}

const MANIFESTS = [
  manifest('weather', { description: '天气查询', risk: 'network' }),
  manifest('search', { description: '搜索资料' }),
  manifest('secret', { description: '写文件', risk: 'write' }),
]

function makeMeeting(overrides = {}) {
  return {
    id: 'm1',
    name: '测试会议',
    goal: '目标',
    mode: 'orchestrated',
    captainSessionId: 'cap',
    charter: '',
    nodes: [
      { id: 'child-1', key: 'reviewer', status: 'idle', joinedAt: 1 },
      { id: 'child-2', key: 'plain', status: 'ready', joinedAt: 2 },
    ],
    edges: [],
    decisions: [],
    budget: { maxRounds: 10, maxTokens: 1000, usedRounds: 0, usedTokens: 0 },
    round: 0,
    status: 'active',
    advanced: {
      tools: {
        enabled: true,
        selectedIds: ['weather', 'search'],
        perExpert: { reviewer: ['search'], plain: [] },
      },
    },
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

test('allowedToolIdsFor：主持人/逐专家覆盖/空覆盖继承规则', () => {
  const meeting = makeMeeting()
  assert.deepEqual(allowedToolIdsFor(meeting, { isCaptain: true }, MANIFESTS), ['weather', 'search'])
  assert.deepEqual(allowedToolIdsFor(meeting, { isCaptain: false, nodeKey: 'reviewer' }, MANIFESTS), ['search'])
  assert.deepEqual(allowedToolIdsFor(meeting, { isCaptain: false, nodeKey: 'plain' }, MANIFESTS), [])
  // 没写覆盖的专家继承共享集合。
  assert.deepEqual(allowedToolIdsFor(meeting, { isCaptain: false, nodeKey: 'other' }, MANIFESTS), ['weather', 'search'])
  // 工作区过滤：workspaces 不含当前工作区时该工具不可用。
  const scoped = [manifest('weather', { workspaces: ['C:/ws-a'] }), manifest('search')]
  assert.deepEqual(
    allowedToolIdsFor({ ...meeting, advanced: { tools: { enabled: true, selectedIds: ['weather', 'search'] } } }, { isCaptain: true }, scoped, 'C:/ws-b'),
    ['search'],
  )
})

test('buildToolsPrompt：只列选中工具、含参数摘要，禁用时为空', () => {
  const meeting = makeMeeting()
  const captain = buildToolsPrompt(meeting, { isCaptain: true }, MANIFESTS, 'C:/ws')
  assert.match(captain, /weather/)
  assert.match(captain, /search/)
  assert.ok(!captain.includes('`secret`'), '未选中的工具不能进入提示词')
  assert.match(captain, /q:string（必填）/)
  assert.match(captain, /天气查询/)

  const reviewer = buildToolsPrompt(meeting, { isCaptain: false, nodeKey: 'reviewer' }, MANIFESTS, 'C:/ws')
  assert.match(reviewer, /search/)
  assert.ok(!reviewer.includes('`weather`'), '逐专家覆盖后 reviewer 不应看到共享的 weather')

  assert.equal(buildToolsPrompt(meeting, { isCaptain: false, nodeKey: 'plain' }, MANIFESTS, 'C:/ws'), '')
  const disabled = makeMeeting({ advanced: { tools: { enabled: false, selectedIds: ['weather'] } } })
  assert.equal(buildToolsPrompt(disabled, { isCaptain: true }, MANIFESTS), '')
})

test('summarizeParameters：数组/枚举/缺省属性与超过 6 项', () => {
  assert.equal(summarizeParameters({ type: 'object' }), '无参数')
  assert.equal(
    summarizeParameters({ type: 'object', properties: { a: { type: 'string' }, b: { type: 'integer' } }, required: ['a'] }),
    'a:string（必填）、b:integer',
  )
  const many = { type: 'object', properties: Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`p${i}`, { type: 'string' }])) }
  assert.match(summarizeParameters(many), /另有 2 项/)
})

test('ToolPolicyRegistry：actor 映射、主持人动态提示、结束会议后移除', () => {
  const registry = new ToolPolicyRegistry()
  registry.update(makeMeeting(), 'C:/ws', MANIFESTS)
  assert.equal(registry.actorOf('cap')?.actor.isCaptain, true)
  assert.equal(registry.actorOf('child-1')?.actor.nodeKey, 'reviewer')
  assert.ok(registry.actorOf('cap')?.actor.allowed.has('weather'))
  assert.ok(registry.actorOf('child-1')?.actor.allowed.has('search'))
  assert.ok(!registry.actorOf('child-1')?.actor.allowed.has('weather'))
  assert.match(registry.promptFor('cap'), /weather/)
  assert.match(registry.promptFor('child-1'), /search/)
  assert.equal(registry.promptFor('unknown'), '')

  registry.update(makeMeeting({ status: 'ended' }), 'C:/ws', MANIFESTS)
  assert.equal(registry.actorOf('cap'), undefined)
  assert.equal(registry.promptFor('cap'), '')
})

test('createToolGuard：只拦 roundtable_tool_call；未选中/会议外/禁用全部拒绝', () => {
  const registry = new ToolPolicyRegistry()
  registry.update(makeMeeting(), 'C:/ws', MANIFESTS)
  const guard = createToolGuard(registry)
  const call = (name, args, agent) => guard({ callId: 'c', rootCallId: 'c', token: 't', name, arguments: args, agent, signal: new AbortController().signal })

  assert.equal(call('roundtable_status', {}, { id: 'cap' }), undefined, '非 roundtable_tool_call 工具不归本 guard 管')
  assert.match(String(call('roundtable_tool_call', { name: 'weather' }, undefined)), /requires a calling agent/)
  assert.match(String(call('roundtable_tool_call', { name: 'weather' }, { id: 'outsider' })), /only available to participants/)
  assert.equal(call('roundtable_tool_call', { name: 'weather' }, { id: 'cap' }), undefined)
  assert.match(String(call('roundtable_tool_call', { name: 'secret' }, { id: 'cap' })), /not selected/)
  assert.match(String(call('roundtable_tool_call', { name: 'search' }, { id: 'child-2' })), /not enabled for this expert/)
  assert.match(String(call('roundtable_tool_call', { name: '' }, { id: 'cap' })), /non-empty tool name/)

  const disabled = new ToolPolicyRegistry()
  disabled.update(makeMeeting({ advanced: { tools: { enabled: false, selectedIds: ['weather'] } } }), 'C:/ws', MANIFESTS)
  assert.match(String(createToolGuard(disabled)({ callId: 'c', rootCallId: 'c', token: 't', name: 'roundtable_tool_call', arguments: { name: 'weather' }, agent: { id: 'cap' }, signal: new AbortController().signal })), /disabled for this meeting/)
})
