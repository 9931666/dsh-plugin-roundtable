/**
 * 专家节点的子代理契约测试：两套宿主 API 都要被真正走到。
 *
 * 0.2.1 起宿主收敛了子代理契约：`startContinuable` 与 per-child `persona` /
 * `toolFilter` 一起被移除，改为 `startActivation` + persona 并入首条 prompt。
 * 旧宿主（0.2.0 及更早）仍然接收独立字段。两条路径都不能只是"类型上通过"，
 * 所以这里各拉一次节点，把真正下发给宿主的 spec 抓回来断言。
 *
 * 用最小假 ctx：`spawnNode` 只碰 `subagents`、`tools.get` 与 `logger`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnNode, interruptNodeByParent } from '../src/members.ts'

/** 最小会议：一位专家、无连线，足够构造 persona。 */
function meeting() {
  return {
    schemaVersion: 2,
    id: 'demo',
    name: '架构评审',
    goal: '在 A/B 两个方案里选一个',
    mode: 'orchestrated',
    captainSessionId: 'session-1',
    charter: '',
    nodes: [{ key: 'researcher', role: '调研', status: 'idle', joinedAt: 1 }],
    edges: [],
    decisions: [],
    budget: { maxRounds: 6, maxTokens: 120_000, usedRounds: 0, usedTokens: 0 },
    round: 1,
    status: 'active',
    createdAt: 0,
    updatedAt: 0,
  }
}

function fakeCtx(subagents) {
  return {
    logger: { warn() {} },
    subagents,
    tools: { get: () => undefined },
  }
}

const CAPTAIN = {}
const CONFIG = { provider: 'spawn' }
const SIGNAL = new AbortController().signal

test('新宿主：走 startActivation，persona 并入首条 prompt，delivery=parent', async () => {
  const captured = {}
  const ctx = fakeCtx({
    getProvider: () => ({ prepareContinuable: () => {} }),
    list: () => ['spawn'],
    startActivation: async (spec) => {
      captured.spec = spec
      return { childId: 'child-1' }
    },
  })
  const m = meeting()
  const node = m.nodes[0]
  await spawnNode(ctx, CONFIG, m, node, CAPTAIN, '.roundtable', SIGNAL)

  assert.equal(node.id, 'child-1', 'childId 必须写回节点')
  assert.equal(captured.spec.delivery, 'parent', '结果要通知主持人（父代理）')
  assert.equal('persona' in captured.spec, false, '新宿主不再接收 persona 字段')
  assert.equal('toolFilter' in captured.spec, false, '新宿主不再接收 toolFilter 字段')

  const blocks = captured.spec.prompt
  assert.equal(blocks.length, 2, '首条 prompt = welcome + persona 两段')
  assert.equal(blocks[0].type, 'text')
  assert.equal(blocks[1].type, 'text')
  assert.ok(blocks[1].text.length > 0, 'persona 段不能为空')
  assert.ok(blocks[1].text.includes('researcher'), 'persona 段要带上该节点的身份')
})

test('旧宿主：走 startContinuable，persona/toolFilter 作为独立字段下发', async () => {
  const captured = {}
  const ctx = fakeCtx({
    getProvider: () => ({ prepareContinuable: () => {} }),
    list: () => ['spawn'],
    startContinuable: async (spec) => {
      captured.spec = spec
      return { childId: 'child-2' }
    },
  })
  const m = meeting()
  const node = m.nodes[0]
  await spawnNode(ctx, CONFIG, m, node, CAPTAIN, '.roundtable', SIGNAL)

  assert.equal(node.id, 'child-2')
  assert.equal(typeof captured.spec.request.persona, 'string', '旧宿主仍用独立 persona 字段')
  assert.ok('toolFilter' in captured.spec.request, '旧宿主仍用 toolFilter 硬限制')
  assert.equal(captured.spec.request.prompt.length, 1, '旧宿主 prompt 仍是单段 welcome')
})

test('两个入口都不存在时给出可诊断的错误，而不是静默失败', async () => {
  const ctx = fakeCtx({
    getProvider: () => ({ prepareContinuable: () => {} }),
    list: () => ['spawn'],
  })
  const m = meeting()
  await assert.rejects(
    () => spawnNode(ctx, CONFIG, m, m.nodes[0], CAPTAIN, '.roundtable', SIGNAL),
    /neither startActivation .* nor startContinuable/,
  )
})

/** 拉一个节点，返回真正下发给宿主的 persona 文本（新宿主路径）。 */
async function personaOf(nodePatch) {
  const captured = {}
  const ctx = fakeCtx({
    getProvider: () => ({ prepareContinuable: () => {} }),
    list: () => ['spawn'],
    startActivation: async (spec) => {
      captured.spec = spec
      return { childId: 'child-x' }
    },
  })
  const m = meeting()
  Object.assign(m.nodes[0], nodePatch)
  await spawnNode(ctx, CONFIG, m, m.nodes[0], CAPTAIN, '.roundtable', SIGNAL)
  return captured.spec.prompt[1].text
}

test('expertPrompt 进入 persona：形成「专家补充定位」段并带不可覆盖声明', async () => {
  const persona = await personaOf({ expertPrompt: '只盯密钥轮换与权限边界，不要泛泛谈架构' })
  assert.ok(persona.includes('专家补充定位'), 'persona 缺少补充定位段')
  assert.ok(persona.includes('只盯密钥轮换与权限边界，不要泛泛谈架构'), '补充定位正文没有进入 persona')
  assert.ok(
    persona.includes('只放宽专长，不放宽总纲红线/拍板边界，冲突以硬约束为准'),
    '补充定位段必须声明硬边界（否则提示词就成了绕过红线的后门）',
  )
})

test('expertPrompt 为空（缺省 / 空串 / 纯空白）时 persona 逐字不变，不多空行', async () => {
  const baseline = await personaOf({})
  const emptyString = await personaOf({ expertPrompt: '' })
  const whitespace = await personaOf({ expertPrompt: '   \n  ' })
  assert.equal(emptyString, baseline, '空串必须与缺省逐字一致')
  assert.equal(whitespace, baseline, '纯空白必须与缺省逐字一致')
  assert.ok(!baseline.includes('专家补充定位'), '没填提示词就不该出现该段')
})

// ---------------------------------------------------------------------------
// 0.3.0-rc.4 适配回归：provider 不再用 prepareContinuable()，而是 `continuable: true`。
// ---------------------------------------------------------------------------

test('0.3.0 宿主：provider 只声明 continuable:true（无 prepareContinuable）也能拉起节点', async () => {
  const captured = {}
  const ctx = fakeCtx({
    // 0.3.0-rc.4 的 spawn provider：只有 continuable = true，没有 prepareContinuable()
    getProvider: () => ({ continuable: true }),
    startActivation: async (spec) => {
      captured.spec = spec
      return { childId: 'child-030' }
    },
  })
  const m = meeting()
  const node = m.nodes[0]
  await spawnNode(ctx, CONFIG, m, node, CAPTAIN, '.roundtable', SIGNAL)
  assert.equal(node.id, 'child-030', '0.3.0 provider 必须能拉起节点（此前会被 prepareContinuable 检查误拒）')
  assert.equal(captured.spec.delivery, 'parent')
  assert.equal(captured.spec.prompt.length, 2, 'persona 仍并入首条 prompt 的第二段')
})

test('既没有 continuable:true 也没有 prepareContinuable：仍明确拒绝（不静默放行）', async () => {
  const ctx = fakeCtx({
    getProvider: () => ({}),
    startActivation: async () => ({ childId: 'x' }),
  })
  const m = meeting()
  await assert.rejects(
    () => spawnNode(ctx, CONFIG, m, m.nodes[0], CAPTAIN, '.roundtable', SIGNAL),
    /does not support continuable nodes/,
  )
})

test('错误信息里不再引用已移除的 ctx.subagents.list()（0.3.0 无此方法）', async () => {
  // list 故意不提供（0.3.0 SubagentRuntime 上已没有它）：若代码仍调用会抛 TypeError 而非目标错误。
  const ctx = fakeCtx({ getProvider: () => undefined })
  const m = meeting()
  await assert.rejects(
    () => spawnNode(ctx, CONFIG, m, m.nodes[0], CAPTAIN, '.roundtable', SIGNAL),
    /no subagent provider "spawn" is registered/,
  )
})

// ---------------------------------------------------------------------------
// 0.3.0：interruptByParent → interruptByUser（按用户授权）
// ---------------------------------------------------------------------------

test('0.3.0：interruptNodeByParent 优先走 interruptByUser，不调用已移除的 interruptByParent', () => {
  const called = []
  const ctx = fakeCtx({
    interruptByUser: (id) => { called.push(['user', id]); return { accepted: true } },
    interruptByParent: () => { called.push(['parent']); return undefined },
  })
  assert.equal(interruptNodeByParent(ctx, 'child-9', 'captain'), true)
  assert.deepEqual(called, [['user', 'child-9']], '必须走 interruptByUser，不能回落到旧方法')
})

test('0.3.0：interruptByUser 返回 accepted:false 时如实报 false', () => {
  const ctx = fakeCtx({ interruptByUser: () => ({ accepted: false }) })
  assert.equal(interruptNodeByParent(ctx, 'child-9', 'captain'), false)
})

test('旧宿主兜底：只有 interruptByParent 时仍可用', () => {
  const called = []
  const ctx = fakeCtx({
    interruptByParent: (id, pid, mode) => { called.push([id, pid, mode]); return undefined },
  })
  assert.equal(interruptNodeByParent(ctx, 'child-9', 'cap-1'), true)
  assert.deepEqual(called, [['child-9', 'cap-1', 'continuable']])
})

test('宿主两者都没有时返回 false；空 id 直接 false 不调用宿主', () => {
  const calls = []
  const ctx = fakeCtx({ interruptByUser: (id) => { calls.push(id); return { accepted: true } } })
  assert.equal(interruptNodeByParent(ctx, '', 'cap'), false)
  assert.equal(calls.length, 0, '空 id 不该触达宿主')
  assert.equal(interruptNodeByParent(fakeCtx({}), 'child-9', 'cap'), false)
})
