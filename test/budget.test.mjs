/**
 * budget.ts 纯函数测试（R3/A6）：token 估算单调性与熔断边界。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { assertUsable, beginActivity, beginRound, budgetExceeded, estimateTokens, markMuted, MeetingEndedError, MeetingMutedError } from '../src/budget.ts'

/** 最小可用 Meeting 工厂（只填被测逻辑需要的字段）。 */
function meeting(overrides = {}) {
  return {
    id: 'm1',
    name: '测试会议',
    goal: '',
    mode: 'orchestrated',
    captainSessionId: 'captain-1',
    charter: '',
    nodes: [],
    edges: [],
    decisions: [],
    budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 0, usedTokens: 0 },
    round: 0,
    status: 'active',
    createdAt: 0,
    updatedAt: 0,
    ...overrides,
  }
}

test('estimateTokens：空串为 0', () => {
  assert.equal(estimateTokens(''), 0)
})

test('estimateTokens：随文本增长单调不减', () => {
  const samples = ['', 'a', 'ab', 'abc', 'abcd', 'abcd e', '你好', '你好世界', 'hello 世界']
  let previous = -1
  for (const sample of samples) {
    const value = estimateTokens(sample)
    assert.ok(value >= previous, `estimateTokens(${JSON.stringify(sample)}) = ${value} 小于前一个样本 ${previous}`)
    previous = value
  }
})

test('estimateTokens：空白字符不计入', () => {
  assert.equal(estimateTokens('   \n\t  '), 0)
})

test('estimateTokens：非 ASCII 每字符按 0.6，ASCII 非空白按 0.3，向上取整', () => {
  assert.equal(estimateTokens('αβ😀'), 2)
  assert.equal(estimateTokens('a1'), estimateTokens('a1β'))
  assert.ok(estimateTokens('汉字') > estimateTokens('ab'))
})

test('熔断边界：活动回合设 N 就能记录 N 条，第 N+1 条被拦', () => {
  assert.equal(budgetExceeded(meeting({ budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 3, usedTokens: 0 } })), 'rounds')
  assert.equal(budgetExceeded(meeting({ budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 2, usedTokens: 0 } })), undefined)
})

test('熔断边界：token 恰好等于上限即算超限', () => {
  assert.equal(budgetExceeded(meeting({ budget: { maxRounds: 9, maxTokens: 100, usedRounds: 0, usedTokens: 100 } })), 'tokens')
  assert.equal(budgetExceeded(meeting({ budget: { maxRounds: 9, maxTokens: 100, usedRounds: 0, usedTokens: 99 } })), undefined)
})

test('熔断：两条轴同时超限时优先报轮数', () => {
  const both = meeting({ round: 5, budget: { maxRounds: 3, maxTokens: 10, usedRounds: 5, usedTokens: 99 } })
  assert.equal(budgetExceeded(both), 'rounds')
})

test('assertUsable：未超限时不抛错、且绝不改动状态', () => {
  const fresh = meeting()
  assertUsable(fresh)
  assert.equal(fresh.status, 'active')
})

test('assertUsable：超限时抛 MeetingMutedError，但绝不偷偷改状态', () => {
  const over = meeting({ round: 4, budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 3, usedTokens: 0 } })
  assert.throws(() => assertUsable(over), MeetingMutedError)
  // 旧实现会在这里把 status 改成 muted 再抛，导致"状态改了却没落盘"。
  assert.equal(over.status, 'active')
})

test('assertUsable：已 muted 且仍超限时继续抛（不会静默放行）', () => {
  const muted = meeting({ round: 4, status: 'muted', budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 3, usedTokens: 0 } })
  assert.throws(() => assertUsable(muted), MeetingMutedError)
})

test('assertUsable：ended / archived 一律抛 MeetingEndedError', () => {
  for (const status of ['ended', 'archived']) {
    assert.throws(() => assertUsable(meeting({ status })), MeetingEndedError, `status=${status} 应被拒绝`)
  }
})

test('P1 回归：闭麦后解围路径仍可通过（allowMuted）', () => {
  const stuck = meeting({ round: 4, status: 'active', budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 3, usedTokens: 0 } })
  // 常规写操作：被拦。
  assert.throws(() => assertUsable(stuck), MeetingMutedError)
  // 解围路径（set_budget / close / export / actions_clear）：放行。
  assert.doesNotThrow(() => assertUsable(stuck, { allowMuted: true }))
})

test('P1 回归：allowMuted 不是万能钥匙，已结束的会议一律拒绝', () => {
  for (const status of ['ended', 'archived']) {
    assert.throws(
      () => assertUsable(meeting({ status }), { allowMuted: true }),
      MeetingEndedError,
      `status=${status} 即便走解围路径也必须拒绝`,
    )
  }
})

test('markMuted：只在 active 且超限时置位，并报告需要写盘', () => {
  const over = meeting({ round: 4, budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 3, usedTokens: 0 } })
  assert.equal(markMuted(over), true, '首次闭麦应返回 true（调用方须写盘）')
  assert.equal(over.status, 'muted')
  assert.equal(markMuted(over), false, '已是 muted，无需重复写盘')
})

test('markMuted：未超限 / 已结束的会议都不置位', () => {
  const healthy = meeting()
  assert.equal(markMuted(healthy), false)
  assert.equal(healthy.status, 'active')
  assert.equal(markMuted(meeting({ status: 'ended' })), false)
  assert.equal(markMuted(meeting({ round: 9, status: 'ended', budget: { maxRounds: 3, maxTokens: 10, usedRounds: 9, usedTokens: 99 } })), false)
})

test('回合计数按活动：主持人和专家每条发言/消息都计 1 回合', () => {
  const live = meeting({ budget: { maxRounds: 3, maxTokens: 1000, usedRounds: 0, usedTokens: 0 } })
  for (const expected of [1, 2]) {
    beginActivity(live)
    assertUsable(live)
    assert.equal(live.budget.usedRounds, expected)
    assert.equal(live.round, 0, '活动计数不改变主持人开启的讨论轮次编号')
  }
  beginActivity(live)
  assert.throws(() => assertUsable(live), MeetingMutedError, '第 N+1 条活动前必须被拦')
  assert.equal(budgetExceeded(live), 'rounds')
})

test('beginRound 只推进讨论轮次，不再承担额度计数', () => {
  const live = meeting()
  assert.equal(beginRound(live), 1)
  assert.equal(live.round, 1)
  assert.equal(live.budget.usedRounds, 0)
})

test('旧口径回归：maxRounds=N 时第 N 条写入后 in-memory 恰好触顶；第 N 条之前仍可写', () => {
  const live = meeting({ budget: { maxRounds: 2, maxTokens: 1000, usedRounds: 0, usedTokens: 0 } })
  beginActivity(live)
  assertUsable(live)
  beginActivity(live)
  assert.equal(budgetExceeded(live), 'rounds')
  assert.equal(live.round, 0)
  assert.equal(live.budget.usedRounds, 2)
})
