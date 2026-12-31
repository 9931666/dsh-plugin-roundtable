/**
 * P0 信任闭环回归：权限、多选结算与有向路由都必须可验证。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { adjudicationRefusal, authorityOf } from '../src/authority.ts'
import { routeDenial, routeIdentityOf } from '../src/routing.ts'
import { settleDecisionCard, answerCoversClaim } from '../src/claim-verdict.ts'

const claim = (id, text, patch = {}) => ({
  id, utteranceId: 'u', by: 'reviewer', round: 1, text, kind: 'proposal', status: 'open', ts: 1, ...patch,
})

function meeting(patch = {}) {
  return {
    id: 'm', name: '测试会议', goal: '', mode: 'egalitarian', captainSessionId: 'cap',
    charter: '', nodes: [
      { id: 'a', key: 'alice', status: 'idle', joinedAt: 1 },
      { id: 'b', key: 'bob', status: 'idle', joinedAt: 1 },
    ],
    edges: [], decisions: [],
    budget: { maxRounds: 10, maxTokens: 1000, usedRounds: 0, usedTokens: 0 },
    round: 0, status: 'active', createdAt: 0, updatedAt: 0, ...patch,
  }
}

test('权限：只有主持人可以调用 adjudicate；专家被明确拒绝', () => {
  const m = meeting()
  assert.equal(adjudicationRefusal(m, 'cap', {}), undefined)
  assert.match(adjudicationRefusal(m, 'a', {}), /only the captain/)
  assert.equal(authorityOf(m, 'b')?.kind, 'node')
})

test('权限：工具调用不能再用 adjudged_by 自证“用户裁决”', () => {
  assert.match(adjudicationRefusal(meeting(), 'cap', { adjudged_by: 'user' }), /not accepted/)
  assert.match(adjudicationRefusal(meeting(), 'cap', { adjudged_by: 'captain' }), /not accepted/)
})

test('权限：非参与者被拒绝', () => {
  assert.match(adjudicationRefusal(meeting(), 'stranger', {}), /not a participant/)
})

test('路由：系统通道始终可用，不依赖画线', () => {
  const m = meeting()
  assert.equal(routeDenial(m, 'captain', 'alice'), undefined)
  assert.equal(routeDenial(m, 'alice', 'captain'), undefined)
  assert.equal(routeDenial(m, 'alice', 'aggregator'), undefined)
})

test('路由：显著失败 —— 无显式边的专家互发被拒', () => {
  assert.match(routeDenial(meeting(), 'alice', 'bob'), /no channel|没有从/i)
})

test('路由：forward 只允许 from→to，bidirectional 允许对答', () => {
  const fwd = meeting({ edges: [{ id: 'e1', from: 'alice', to: 'bob', direction: 'forward', createdAt: 1 }] })
  assert.equal(routeDenial(fwd, 'alice', 'bob'), undefined)
  assert.match(routeDenial(fwd, 'bob', 'alice'), /没有从|no channel/i)
  const bi = meeting({ edges: [{ id: 'e2', from: 'alice', to: 'bob', direction: 'bidirectional', createdAt: 1 }] })
  assert.equal(routeDenial(bi, 'alice', 'bob'), undefined)
  assert.equal(routeDenial(bi, 'bob', 'alice'), undefined)
})

test('路由：orchestrated 模式专家直达继续关闭，即使存在边', () => {
  const m = meeting({ mode: 'orchestrated', edges: [{ id: 'e1', from: 'alice', to: 'bob', direction: 'bidirectional', createdAt: 1 }] })
  assert.match(routeDenial(m, 'alice', 'bob'), /主持人中转|relay/)
})

test('身份解析：会话 id → 路由 key，removed 节点不算', () => {
  const m = meeting()
  assert.equal(routeIdentityOf(m, 'cap'), 'captain')
  assert.equal(routeIdentityOf(m, 'a'), 'alice')
  const removed = meeting({ nodes: [{ id: 'a', key: 'alice', status: 'removed', joinedAt: 1 }] })
  assert.equal(routeIdentityOf(removed, 'a'), undefined)
})

test('多选结算：同一张卡里的采纳与驳回分别写进各自主张', () => {
  const a = claim('R1#1', '缓存层应当拆成两级以降低回源压力')
  const b = claim('R1#2', '所有接口都应增加统一限流保护')
  const out = settleDecisionCard({
    answer: '采纳：缓存层应当拆成两级 · 驳回：所有接口都应增加统一限流保护',
    chosen: '采纳：缓存层应当拆成两级 · 驳回：所有接口都应增加统一限流保护',
    selected: ['采纳：缓存层应当拆成两级以降低回源压力', '驳回：所有接口都应增加统一限流保护'],
    claims: [a, b], claimIds: [a.id, b.id],
  })
  assert.deepEqual(out.map((v) => [v.claimId, v.status]), [['R1#1', 'accepted'], ['R1#2', 'rejected']])
  assert.ok(out.every((v) => v.adjudgedBy === 'user'))
})

test('多选结算：同一主张给了互相冲突的勾选 → 保持未裁决', () => {
  const a = claim('R1#1', '缓存层应当拆成两级以降低回源压力')
  const out = settleDecisionCard({
    answer: '采纳：缓存层应当拆成两级 · 驳回：缓存层应当拆成两级',
    chosen: '采纳：缓存层应当拆成两级 · 驳回：缓存层应当拆成两级',
    selected: ['采纳：缓存层应当拆成两级', '驳回：缓存层应当拆成两级'],
    claims: [a], claimIds: [a.id],
  })
  assert.equal(out.length, 0)
})

test('多选结算：没有指向任何主张的自由勾选不猜', () => {
  const a = claim('R1#1', '缓存层应当拆成两级以降低回源压力')
  const out = settleDecisionCard({
    answer: '采纳', chosen: '采纳', selected: ['采纳'], claims: [a], claimIds: [a.id],
  })
  assert.equal(out.length, 0)
})
