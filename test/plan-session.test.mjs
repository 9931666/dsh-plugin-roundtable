/**
 * 待确认会议草案服务（rc.21 M1）：
 * pending 读取/确认/修改/取消/中止/超时、plan_id 的 session+workspace 绑定与
 * 一次性消费、最终草案净化、KB 索引文件检测。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  PlanSessionService,
  finalizeMeetingDraft,
  kbHasIndex,
} from '../src/plan-session.ts'
import {
  defaultMeetingDefaults,
  meetingDefaultsFromAdvanced,
  sanitizeAdvancedSettings,
  sanitizeMeetingDefaults,
} from '../src/preferences.ts'

function makeDraft(overrides = {}) {
  return {
    name: '架构评审',
    goal: '在 A/B 两个方案里选一个',
    mode: 'orchestrated',
    maxRounds: 6,
    maxTokens: 120_000,
    kbPath: '',
    skills: ['pdf-fill'],
    skillDelivery: 'relay',
    experts: [{ key: 'reviewer', role: '审查', provider: 'zai', model: 'glm' }],
    advanced: sanitizeAdvancedSettings({}, defaultMeetingDefaults()),
    ...overrides,
  }
}

function makeInput(overrides = {}) {
  return {
    captainSessionId: 'session-a',
    workspace: 'C:/ws',
    draft: makeDraft(),
    revised: false,
    changes: [],
    availableSkills: [{ name: 'pdf-fill', description: '填表' }],
    inheritedRoute: { provider: 'deepseek', model: 'deepseek-chat' },
    ...overrides,
  }
}

test('Web 心跳：未 ping 前不算在线，TTL 内有效、过期后失效', () => {
  let at = 1000
  const service = new PlanSessionService({ now: () => at, webTtlMs: 50 })
  assert.equal(service.isWebClientAlive(), false)
  service.ping()
  assert.equal(service.isWebClientAlive(), true)
  at += 49
  assert.equal(service.isWebClientAlive(), true)
  at += 2
  assert.equal(service.isWebClientAlive(), false)
})

test('pending 草案可被浏览器读取，批准时采用左栏修改值并保留只读字段', async () => {
  const service = new PlanSessionService()
  const waiting = service.create(makeInput())
  const pending = service.listPending()
  assert.equal(pending.length, 1)
  const plan = pending[0]
  assert.equal(plan.captainSessionId, 'session-a')
  assert.equal(plan.workspace, 'C:/ws')
  assert.deepEqual(plan.availableSkills, [{ name: 'pdf-fill', description: '填表' }])
  assert.equal(plan.inheritedRoute.provider, 'deepseek')
  assert.equal(plan.draft.advanced.directionGate, true)
  assert.equal(plan.draft.advanced.kbGuard.smallFileBytes, 1_048_576)

  // 左栏改名/预算/高级开关；同时故意改右栏 goal 与中栏 experts，服务端必须忽略。
  const edited = makeDraft({
    name: '改过的名字',
    goal: '不该被采纳的目标',
    maxRounds: 9,
    maxTokens: 88_000,
    experts: [],
    advanced: { ...plan.draft.advanced, directionGate: false, tools: { enabled: true, selectedIds: ['weather'] } },
  })
  const answered = service.answer({
    planId: plan.planId,
    sessionId: 'session-a',
    workspace: 'C:/ws',
    action: 'approve',
    draft: edited,
  })
  assert.deepEqual(answered, { ok: true })
  const decision = await waiting
  assert.equal(decision.kind, 'approved')
  assert.equal(decision.planId, plan.planId)
  assert.equal(decision.draft.name, '改过的名字')
  assert.equal(decision.draft.maxRounds, 9)
  assert.equal(decision.draft.maxTokens, 88_000)
  assert.equal(decision.draft.advanced.directionGate, false)
  assert.equal(decision.draft.advanced.tools.enabled, true)
  // 右栏/中栏只读：以服务端 pending 草案为准。
  assert.equal(decision.draft.goal, '在 A/B 两个方案里选一个')
  assert.deepEqual(decision.draft.experts, makeDraft().experts)
  assert.equal(service.listPending().length, 0)
})

test('plan_id 绑定 captain session + workspace，并只能消费一次', async () => {
  const service = new PlanSessionService()
  const waiting = service.create(makeInput())
  const plan = service.listPending()[0]
  assert.equal(service.answer({
    planId: plan.planId,
    sessionId: 'session-a',
    workspace: 'C:/ws',
    action: 'approve',
  }).ok, true)
  await waiting

  const wrongSession = service.peekConfirmed(plan.planId, 'session-b', 'C:/ws')
  assert.equal(wrongSession.ok, false)
  assert.match(wrongSession.error, /does not belong/)
  const wrongWorkspace = service.peekConfirmed(plan.planId, 'session-a', 'D:/other')
  assert.equal(wrongWorkspace.ok, false)

  const first = service.consumeConfirmed(plan.planId, 'session-a', 'C:/ws')
  assert.equal(first.ok, true)
  assert.equal(first.plan.draft.name, '架构评审')
  const second = service.consumeConfirmed(plan.planId, 'session-a', 'C:/ws')
  assert.equal(second.ok, false)
  assert.match(second.error, /already used/)

  // 已消费的确认结果仍可作为“最近确认设置”只读展示。
  assert.equal(service.getRecentConfirmed()?.planId, plan.planId)
})

test('answer 的 session/workspace 不匹配时拒绝，且 pending 仍在', async () => {
  const service = new PlanSessionService()
  const waiting = service.create(makeInput())
  const plan = service.listPending()[0]
  const denied = service.answer({
    planId: plan.planId,
    sessionId: 'someone-else',
    workspace: 'C:/ws',
    action: 'approve',
  })
  assert.equal(denied.ok, false)
  assert.match(denied.error, /does not belong/)
  assert.equal(service.listPending().length, 1)
  service.answer({ planId: plan.planId, sessionId: 'session-a', workspace: 'C:/ws', action: 'cancel' })
  assert.equal((await waiting).kind, 'cancelled')
})

test('revise 必须带说明，返回用户修改后的草案并清掉 pending', async () => {
  const service = new PlanSessionService()
  const waiting = service.create(makeInput())
  const plan = service.listPending()[0]
  const emptyNote = service.answer({
    planId: plan.planId,
    sessionId: 'session-a',
    workspace: 'C:/ws',
    action: 'revise',
    note: '   ',
  })
  assert.equal(emptyNote.ok, false)
  assert.equal(service.listPending().length, 1, '提交失败不应吞掉 pending')

  const revised = service.answer({
    planId: plan.planId,
    sessionId: 'session-a',
    workspace: 'C:/ws',
    action: 'revise',
    note: '把 reviewer 换成 glm-5.2，预算降到 5 轮',
    draft: makeDraft({ maxRounds: 5 }),
  })
  assert.equal(revised.ok, true)
  const decision = await waiting
  assert.equal(decision.kind, 'revise')
  assert.equal(decision.note, '把 reviewer 换成 glm-5.2，预算降到 5 轮')
  assert.equal(decision.draft.maxRounds, 5)
  assert.equal(service.listPending().length, 0)
  assert.equal(service.getRecentConfirmed(), undefined)
})

test('取消与中止都会结束等待中的工具调用并清理 pending', async () => {
  const service = new PlanSessionService()
  const cancelledWait = service.create(makeInput())
  const first = service.listPending()[0]
  assert.equal(service.answer({
    planId: first.planId,
    sessionId: 'session-a',
    workspace: 'C:/ws',
    action: 'cancel',
  }).ok, true)
  const cancelled = await cancelledWait
  assert.equal(cancelled.kind, 'cancelled')
  assert.equal(service.listPending().length, 0)

  const controller = new AbortController()
  const abortedWait = service.create(makeInput(), controller.signal)
  assert.equal(service.listPending().length, 1)
  controller.abort()
  const aborted = await abortedWait
  assert.equal(aborted.kind, 'cancelled')
  assert.equal(aborted.note, 'aborted')
  assert.equal(service.listPending().length, 0)
})

test('超时：pending 等待者收到 unavailable，确认后的 plan_id 也会过期', async () => {
  const service = new PlanSessionService({ pendingTtlMs: 20, confirmedTtlMs: 20 })
  const expired = await service.create(makeInput())
  assert.equal(expired.kind, 'unavailable')
  assert.match(expired.note, /超时/)

  const waiting = service.create(makeInput())
  const plan = service.listPending()[0]
  assert.equal(service.answer({
    planId: plan.planId,
    sessionId: 'session-a',
    workspace: 'C:/ws',
    action: 'approve',
  }).ok, true)
  await waiting
  await new Promise((resolve) => setTimeout(resolve, 35))
  const late = service.peekConfirmed(plan.planId, 'session-a', 'C:/ws')
  assert.equal(late.ok, false)
  assert.match(late.error, /expired/)
})

test('dispose 让等待中的调用立刻结束，不悬挂 Promise', async () => {
  const service = new PlanSessionService()
  const waiting = service.create(makeInput())
  service.dispose()
  const decision = await waiting
  assert.equal(decision.kind, 'unavailable')
  assert.equal(service.listPending().length, 0)
})

test('finalizeMeetingDraft：名称为空/非法值回退与截断，只读字段不被覆盖', () => {
  const base = makeDraft()
  const emptyName = finalizeMeetingDraft(base, { name: '   ' })
  assert.equal(emptyName.ok, false)
  assert.match(emptyName.error, /name/)

  // revise 允许暂时空名（沿用 base 的名称）。
  const reviseEmpty = finalizeMeetingDraft(base, { name: '   ', maxRounds: 3 }, { requireName: false })
  assert.equal(reviseEmpty.ok, true)
  assert.equal(reviseEmpty.draft.name, base.name)
  assert.equal(reviseEmpty.draft.maxRounds, 3)

  const merged = finalizeMeetingDraft(base, {
    name: ' 新名字 ',
    mode: 'bogus',
    maxRounds: -4,
    maxTokens: 10,
    goal: '覆盖目标',
    experts: [],
    skills: ['a', 'a', '  ', 'b'],
    skillDelivery: 'bogus',
    advanced: {
      directionGate: false,
      kbGuard: { enabled: true, smallFileBytes: -1, defaultLimit: 0, trustedFolders: ['notes', '../secret', 'C:/root', 'notes'] },
      prompts: { enabled: true, answerFormat: 'concise' },
    },
  })
  assert.equal(merged.ok, true)
  assert.equal(merged.draft.name, '新名字')
  assert.equal(merged.draft.mode, base.mode, '非法 mode 回退基准')
  assert.equal(merged.draft.maxRounds, base.maxRounds, '非法回合数回退基准')
  assert.equal(merged.draft.maxTokens, base.maxTokens, '低于 1000 的额度回退基准')
  assert.equal(merged.draft.goal, base.goal, 'goal 只读')
  assert.deepEqual(merged.draft.experts, base.experts, 'experts 只读')
  assert.deepEqual(merged.draft.skills, ['a', 'b'])
  assert.equal(merged.draft.skillDelivery, base.skillDelivery)
  assert.equal(merged.draft.advanced.directionGate, false)
  assert.equal(merged.draft.advanced.kbGuard.smallFileBytes, 1_048_576, '负数回退默认阈值')
  assert.equal(merged.draft.advanced.kbGuard.defaultLimit, 0, '0 次上限是合法值')
  assert.deepEqual(merged.draft.advanced.kbGuard.trustedFolders, ['notes'])
  assert.equal(merged.draft.advanced.prompts.answerFormat, 'concise')
  assert.equal(merged.draft.advanced.prompts.enabled, true)
})

test('kbHasIndex 识别 AI-INDEX.md / INDEX.md / index.json，缺失时返回 false', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-kb-index-'))
  try {
    assert.equal(await kbHasIndex('', dir), false)
    assert.equal(await kbHasIndex(dir, dir), false)
    await writeFile(join(dir, 'AI-INDEX.md'), '# index', 'utf8')
    assert.equal(await kbHasIndex(dir, dir), true)
    await rm(join(dir, 'AI-INDEX.md'))
    await writeFile(join(dir, 'INDEX.md'), '# index', 'utf8')
    assert.equal(await kbHasIndex(dir, dir), true)
    await rm(join(dir, 'INDEX.md'))
    await writeFile(join(dir, 'index.json'), '{}', 'utf8')
    assert.equal(await kbHasIndex(dir, dir), true)
    await rm(join(dir, 'index.json'))
    await mkdir(join(dir, 'sub'))
    assert.equal(await kbHasIndex('sub', dir), false, '相对路径按 workspace 解析')
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

test('高级设置默认值与净化（shared with preferences）', () => {
  const defaults = defaultMeetingDefaults()
  assert.equal(defaults.tools.enabled, false)
  assert.deepEqual(defaults.tools.selectedIds, [])
  assert.equal(defaults.directionGate, true)
  assert.deepEqual(defaults.kbGuard, {
    enabled: false,
    smallFileBytes: 1_048_576,
    defaultLimit: 5,
    trustedFolders: [],
  })
  assert.equal(defaults.prompts.enabled, false)
  assert.equal(defaults.routing.enabled, false)
  assert.equal(defaults.redteamStyle, 'objective')
  assert.equal(defaults.kbReminder, true)
  assert.equal(defaults.feedbackEnabled, true)

  const advanced = sanitizeAdvancedSettings({
    tools: { enabled: true, selectedIds: ['a', 'a', ''], perExpert: { reviewer: ['a'], '': ['x'] } },
    kbGuard: { enabled: true, smallFileBytes: 10, defaultLimit: 2, trustedFolders: ['notes/'] },
  }, defaults)
  assert.equal(advanced.tools.enabled, true)
  assert.deepEqual(advanced.tools.selectedIds, ['a'])
  assert.deepEqual(advanced.tools.perExpert, { reviewer: ['a'] })
  assert.equal(advanced.kbGuard.smallFileBytes, 10)
  assert.deepEqual(advanced.kbGuard.trustedFolders, ['notes'])

  // 高级设置 → 全局默认形状再叠回 advanced：只保留会议无关字段。
  const md = meetingDefaultsFromAdvanced(advanced)
  assert.equal(md.tools.enabled, true)
  assert.deepEqual(md.tools.selectedIds, ['a'])
  assert.equal('perExpert' in md.tools, false)
  const merged = sanitizeMeetingDefaults({ directionGate: false }, md)
  assert.equal(merged.directionGate, false)
  assert.equal(merged.tools.enabled, true)
})
