/**
 * M3 方向决策开关（v2 §2.3）：
 * - 全局偏好默认开，单场快照可覆盖；缺失 advanced 的旧会议按默认开；
 * - 关闭时硬拒 scope=direction（默认），不写待处理决策、不询问用户；
 * - scope=review 是强制人工审批，不受该开关影响；
 * - 主持人 usage 与工具说明写明边界和 scope 约定。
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
import { usageSectionText } from '../src/prompt.ts'
import { readMeeting } from '../src/state.ts'

function advancedWithGate(directionGate) {
  return sanitizeAdvancedSettings({ directionGate }, defaultMeetingDefaults())
}

async function setup() {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m3-ws-'))
  const tools = new Map()
  const asked = []
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    get(name) {
      if (name !== 'userQuestions') return undefined
      return {
        async ask(request) {
          asked.push(request)
          const id = request.questions[0]?.id
          return { answers: [{ id, selected: ['同意'] }] }
        },
      }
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
    id: 'session-m3',
    options: { provider: 'deepseek', model: 'deepseek-chat' },
    session: { header: { cwd: workspace } },
  }
  const exec = { agent, signal: new AbortController().signal }
  const createMeeting = async (advanced = advancedWithGate(true)) => {
    const createTool = tools.get('roundtable_create')
    return createTool.execute({ name: '方向开关测试', goal: '在会议目标与预算内推进', advanced }, exec)
  }
  return {
    workspace,
    tools,
    asked,
    exec,
    createMeeting,
    cleanup: () => rm(workspace, { recursive: true, force: true }),
  }
}

async function readDecisions(ctx, meetingId) {
  const raw = JSON.parse(await readFile(join(ctx.workspace, '.roundtable', meetingId, 'meeting.json'), 'utf8'))
  return raw.decisions ?? []
}

test('偏好默认开；保存为默认可关闭，单场可覆盖，脏值回到默认', () => {
  const base = defaultPreferences('orchestrated')
  assert.equal(base.meetingDefaults.directionGate, true)
  const off = normalizePreferences({ meetingDefaults: { directionGate: false } }, base)
  assert.equal(off.meetingDefaults.directionGate, false)
  assert.equal(meetingAdvancedFromPreferences(off).directionGate, false, '全局默认应带入新会议设置卡')

  const single = meetingAdvancedFromPreferences(base)
  assert.equal(single.directionGate, true)
  assert.equal(sanitizeAdvancedSettings({ ...single, directionGate: false }, defaultMeetingDefaults()).directionGate, false)

  const bad = normalizePreferences({ meetingDefaults: { directionGate: 'false' } }, base)
  assert.equal(bad.meetingDefaults.directionGate, true, '非布尔值不能关闭方向开关')
})

test('关闭方向开关：默认与显式 direction 均被拒，不记录决策也不询问用户', async () => {
  const ctx = await setup()
  try {
    const created = await ctx.createMeeting(advancedWithGate(false))
    const request = ctx.tools.get('roundtable_request_decision')
    const before = await readDecisions(ctx, created.meeting_id)
    assert.equal(before.length, 0)

    await assert.rejects(
      request.execute({ question: '方案 A 还是 B？' }, ctx.exec),
      /direction decision gate is off/,
    )
    await assert.rejects(
      request.execute({ question: '方案 A 还是 B？', scope: 'direction' }, ctx.exec),
      /decide within the meeting goal and budget and proceed/,
    )
    await assert.rejects(
      request.execute({ question: '方案 A 还是 B？', scope: 'bypass' }, ctx.exec),
      /scope.*(?:must be|one of).*direction.*review/,
    )
    assert.equal(ctx.asked.length, 0, '被拦的方向请示不能弹用户问题')
    assert.equal((await readDecisions(ctx, created.meeting_id)).length, 0, '被拦的请示不能留下 pending 决策')
  } finally {
    await ctx.cleanup()
  }
})

test('关闭方向开关时 scope=review 仍可询问并结算，且记录 scope', async () => {
  const ctx = await setup()
  try {
    const created = await ctx.createMeeting(advancedWithGate(false))
    const request = ctx.tools.get('roundtable_request_decision')
    const out = await request.execute({
      question: '是否启动针锋相对评审？',
      options: ['同意', '拒绝'],
      scope: 'review',
    }, ctx.exec)
    assert.equal(out.chosen, '同意')
    assert.equal(ctx.asked.length, 1, '强制人工审批必须真正询问用户')
    const decisions = await readDecisions(ctx, created.meeting_id)
    assert.equal(decisions.length, 1)
    assert.equal(decisions[0].scope, 'review')
    assert.equal(decisions[0].status, 'resolved')
    assert.equal(decisions[0].chosen, '同意')
  } finally {
    await ctx.cleanup()
  }
})

test('开启方向开关（默认）时 direction 正常询问；旧会议缺失 advanced 也按开启处理', async () => {
  const ctx = await setup()
  try {
    const created = await ctx.createMeeting(advancedWithGate(true))
    const request = ctx.tools.get('roundtable_request_decision')
    const out = await request.execute({ question: '采用方案 A 还是 B？', options: ['A', 'B'] }, ctx.exec)
    assert.equal(out.chosen, '同意')
    const decisions = await readDecisions(ctx, created.meeting_id)
    assert.equal(decisions.length, 1)
    assert.equal(decisions[0].scope, 'direction', '缺省 scope 应归一为 direction 并留痕')

    // 模拟 M1/M2 之前创建的旧会议：清空可选字段 advanced。
    const file = join(ctx.workspace, '.roundtable', created.meeting_id, 'meeting.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    delete raw.advanced
    raw.decisions = []
    await writeFile(file, JSON.stringify(raw), 'utf8')
    const old = await request.execute({ question: '旧会议的普通方向问题' }, ctx.exec)
    assert.equal(old.chosen, '同意')
    assert.equal(ctx.asked.length, 2)
    const oldDecisions = await readDecisions(ctx, created.meeting_id)
    assert.equal(oldDecisions.length, 1)
    assert.equal(oldDecisions[0].scope, 'direction')
  } finally {
    await ctx.cleanup()
  }
})

test('提示词与工具说明包含方向边界、关闭时自主推进及 scope=review 例外', async () => {
  const ctx = await setup()
  try {
    const usage = usageSectionText()
    assert.ok(usage.includes('direction gate is off'))
    assert.ok(usage.includes('decide within the goal/budget and proceed'))
    assert.ok(usage.includes('roundtable_request_decision(scope="review")'))

    const tool = ctx.tools.get('roundtable_request_decision')
    for (const needle of [
      'work path', 'budget/goal', 'roster/topology', 'KB scope', 'conclusion',
      'ordinary factual Q&A and formatting confirmations are not critical',
      'scope="review" is only for mandatory human approvals',
    ]) {
      assert.ok(tool.description.includes(needle), `工具说明缺少方向边界：${needle}`)
    }
    assert.deepEqual(tool.parameters.properties.scope.enum, ['direction', 'review'])
    assert.equal(tool.parameters.properties.scope.required, undefined, 'scope 必须可选，缺省为 direction')
  } finally {
    await ctx.cleanup()
  }
})

test('旧决策缺失 scope 保持缺失；非法 scope 读时清理，不补写业务字段', async () => {
  const ctx = await setup()
  try {
    const created = await ctx.createMeeting(advancedWithGate(false))
    const file = join(ctx.workspace, '.roundtable', created.meeting_id, 'meeting.json')
    const raw = JSON.parse(await readFile(file, 'utf8'))
    raw.decisions = [
      { id: 'legacy', question: '旧决策', options: [], chosen: '已定', status: 'resolved', ts: 1 },
      { id: 'dirty', question: '脏值', options: [], status: 'resolved', chosen: '已定', ts: 2, scope: 'bypass' },
    ]
    await writeFile(file, JSON.stringify(raw), 'utf8')
    const loaded = await readMeeting(join(ctx.workspace, '.roundtable'), created.meeting_id)
    assert.equal(loaded.decisions.length, 2)
    assert.equal('scope' in loaded.decisions[0], false, '旧记录缺 scope 时不得凭空补写')
    assert.equal('scope' in loaded.decisions[1], false, '非法 scope 读取时清理')
    assert.equal(loaded.decisions[0].chosen, '已定')
    assert.equal(loaded.decisions[1].chosen, '已定')
  } finally {
    await ctx.cleanup()
  }
})
