/**
 * M1 端到端（工具层）最小流程：
 * roundtable_plan_meeting 走 Web 待确认草案 → 浏览器提交左栏修改 →
 * 工具返回 approved + plan_id → roundtable_create(plan_id) 使用确认值建会。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoundTableTools } from '../src/tools.ts'
import { PlanSessionService } from '../src/plan-session.ts'
import { defaultMeetingDefaults, sanitizeAdvancedSettings } from '../src/preferences.ts'

function setup() {
  const tools = new Map()
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    get() { return undefined },
  }
  const plans = new PlanSessionService()
  registerRoundTableTools(ctx, {
    stateDir: '.roundtable',
    memberProvider: 'spawn',
    maxNodes: 8,
    defaultMode: 'orchestrated',
    memberMaxDepth: 1,
    plans,
    getPlannedDefaults: () => ({ mode: 'orchestrated', maxRounds: 6, maxTokens: 120_000, skillDelivery: 'relay' }),
    getAdvancedDefaults: () => sanitizeAdvancedSettings({}, defaultMeetingDefaults()),
  })
  return { tools, plans }
}

async function waitForPending(plans) {
  for (let attempt = 0; attempt < 50; attempt += 1) {
    const pending = plans.listPending()
    if (pending.length > 0) return pending[0]
    await new Promise((resolve) => setTimeout(resolve, 2))
  }
  throw new Error('plan_meeting 没有创建 pending 草案')
}

test('Web 设置卡 → approved + plan_id → roundtable_create 使用确认值', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m1-flow-'))
  try {
    const { tools, plans } = setup()
    const planTool = tools.get('roundtable_plan_meeting')
    const createTool = tools.get('roundtable_create')
    const agent = {
      id: 'session-a',
      options: { provider: 'deepseek', model: 'deepseek-chat' },
      session: { header: { cwd: workspace } },
    }
    const signal = new AbortController().signal

    // Web 客户端心跳 → 工具走待确认草案而不是 userQuestions。
    plans.ping()
    const waiting = planTool.execute({
      name: '架构评审',
      goal: '在 A/B 两个方案里选一个',
      mode: 'orchestrated',
      max_rounds: 6,
      max_tokens: 120_000,
      experts: [{ key: 'reviewer', role: '审查', provider: 'zai', model: 'glm' }],
      changes: [],
    }, { agent, signal })
    const pending = await waitForPending(plans)
    assert.equal(pending.draft.name, '架构评审')
    assert.equal(pending.draft.advanced.directionGate, true)

    // 浏览器批准时改左栏；右栏 goal 与中栏 experts 保持服务端草案。
    const answer = plans.answer({
      planId: pending.planId,
      sessionId: 'session-a',
      workspace,
      action: 'approve',
      draft: {
        ...pending.draft,
        name: '改过的会议',
        goal: '恶意覆盖目标',
        mode: 'egalitarian',
        maxRounds: 4,
        maxTokens: 66_000,
        experts: [],
        advanced: { ...pending.draft.advanced, directionGate: false },
      },
    })
    assert.equal(answer.ok, true)
    const approved = await waiting
    assert.equal(approved.decision, 'approved')
    assert.match(approved.plan_id, /^plan-/)
    assert.equal(approved.name, '改过的会议')
    assert.equal(approved.mode, 'egalitarian')
    assert.equal(approved.max_rounds, 4)
    assert.equal(approved.max_tokens, 66_000)
    assert.equal(approved.goal, '在 A/B 两个方案里选一个')
    assert.equal(approved.experts.length, 1)
    assert.equal(approved.advanced.directionGate, false)

    // plan_id 已带确认值：真实宿主里 name/goal 不再是必填（参数 schema 不再
    // required），所以这里只传 plan_id 也必须能创建。
    const required = createTool.parameters.required ?? []
    assert.ok(!required.includes('name') && !required.includes('goal'), '带 plan_id 时不应强制重复 name/goal 等参数')
    const created = await createTool.execute({ plan_id: approved.plan_id }, { agent, signal })
    assert.equal(created.meeting_name, '改过的会议')
    assert.equal(created.mode, 'egalitarian')
    assert.equal(created.max_rounds, 4)
    assert.equal(created.max_tokens, 66_000)

    const meetingDir = join(workspace, '.roundtable', created.meeting_id)
    const onDisk = JSON.parse(await readFile(join(meetingDir, 'meeting.json'), 'utf8'))
    assert.equal(onDisk.goal, '在 A/B 两个方案里选一个')
    assert.equal(onDisk.advanced.directionGate, false)
    assert.equal(onDisk.advanced.kbGuard.smallFileBytes, 1_048_576)
    assert.equal(onDisk.schemaVersion, 3)

    // plan_id 只能消费一次。
    await assert.rejects(
      createTool.execute({ plan_id: approved.plan_id }, { agent, signal }),
      /already used|not found|expired/,
    )
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('无 Web 心跳时 plan_meeting 回退 userQuestions（服务缺失返回 unavailable）', async () => {
  const { tools } = setup()
  const planTool = tools.get('roundtable_plan_meeting')
  const agent = {
    id: 'session-b',
    options: { provider: 'deepseek', model: 'deepseek-chat' },
    session: { header: { cwd: tmpdir() } },
  }
  const out = await planTool.execute({
    name: '回退测试',
    goal: '目标',
    experts: [],
  }, { agent, signal: new AbortController().signal })
  assert.equal(out.decision, 'unavailable')
  assert.equal(out.plan_id, '')
  assert.match(out.user_note, /userQuestions service is not mounted/)
  assert.equal(typeof out.advanced, 'object')
})
