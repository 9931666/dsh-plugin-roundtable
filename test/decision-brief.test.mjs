import test from 'node:test'
import assert from 'node:assert/strict'
import { buildDecisionBrief, renderDecisionBrief } from '../src/decision-brief.ts'
import { collectEvidenceCards, parseEvidenceCard } from '../src/evidence-card.ts'

function meeting(patch = {}) {
  return {
    id: 'brief', name: '架构评审', goal: '在 A/B 两个方案里选一个', mode: 'orchestrated',
    captainSessionId: 'cap', charter: '', nodes: [{ id: 'a', key: 'alice', status: 'idle', joinedAt: 1 }], edges: [],
    decisions: [{ id: 'd1', question: '选哪个？', options: ['A', 'B'], chosen: 'A', status: 'resolved', ts: 1 }],
    budget: { maxRounds: 6, maxTokens: 120000, usedRounds: 3, usedTokens: 1200 },
    round: 1, status: 'ended', createdAt: 0, updatedAt: 0, ...patch,
  }
}

const claims = [
  { id: 'u1#1', utteranceId: 'u1', by: 'alice', round: 1, text: '采用方案 A', kind: 'proposal', status: 'accepted', adjudgedBy: 'captain', reason: '成本更低', ts: 1 },
  { id: 'u1#2', utteranceId: 'u1', by: 'alice', round: 1, text: '需要增加缓存层', kind: 'proposal', status: 'open', ts: 1 },
  { id: 'u2#1', utteranceId: 'u2', by: 'alice', round: 1, text: '全量迁移', kind: 'proposal', status: 'rejected', adjudgedBy: 'user', reason: '驳回：风险过大', ts: 1 },
]

const utterances = [
  { id: 'u1', nodeKey: 'alice', kind: 'speech', content: '[当前状态] 分析\n[核心产出]\n- 采用方案 A\n[下一步建议]\n- 负责人：alice，先做压测\n- 给出灰度发布标准', round: 1, ts: 1 },
  { id: 'u2', nodeKey: 'alice', kind: 'speech', content: '另一条', round: 1, ts: 2 },
]

test('决策收口报告：已采纳、未决、已驳回分组并保留依据', () => {
  const brief = buildDecisionBrief({ meeting: meeting(), claims, utterances })
  assert.equal(brief.decided.length, 1)
  assert.equal(brief.decided[0].text, '采用方案 A')
  assert.equal(brief.decided[0].reason, '成本更低')
  assert.equal(brief.open.length, 1)
  assert.equal(brief.rejected[0].status, 'rejected')
  const md = renderDecisionBrief(brief)
  assert.match(md, /# 决策收口报告 · 架构评审/)
  assert.match(md, /采用方案 A/)
  assert.match(md, /未裁决|未决/)
  assert.match(md, /全量迁移/)
  assert.match(md, /下一步行动/)
  assert.match(md, /负责人：alice/)
  assert.match(md, /不是真实花费/)
})

test('决策收口报告：没有主张时明确说尚未形成结论，不假装有决定', () => {
  const brief = buildDecisionBrief({ meeting: meeting({ decisions: [] }), claims: [], utterances: [] })
  const md = renderDecisionBrief(brief)
  assert.match(md, /没有已采纳的主张/)
  assert.match(md, /账本为空/)
  assert.match(md, /没有 \[下一步建议\]/)
})

test('决策收口报告：保留未决提醒与评审异议', () => {
  const review = {
    viewpoints: [{ id: 'v1', utteranceId: 'u1', nodeKey: 'alice', content: '缺少回滚预案', status: 'endorsed', dimension: '风险', evidence: { kind: 'argument', text: '论证链' }, ts: 1, seq: 1 }],
  }
  const brief = buildDecisionBrief({ meeting: meeting(), claims, utterances, review })
  assert.equal(brief.dissent.length, 1)
  const md = renderDecisionBrief(brief)
  assert.match(md, /缺少回滚预案/)
  assert.match(md, /论证链/)
  assert.match(md, /还有 1 条主张未裁决/)
})

test('证据卡：只认显式 [证据]/[假设]/[反证]，不从正文猜', () => {
  const card = parseEvidenceCard('[当前状态] 查过代码\n[核心产出] 缓存失效有竞态\n[证据] src/cache.ts:42 读后写非原子\n[假设] 并发 > 1\n[反证] 如果写入是原子的则可推翻', 'u1')
  assert.equal(card.claim, '缓存失效有竞态')
  assert.match(card.evidence, /src\/cache\.ts:42/)
  assert.deepEqual(card.assumptions, ['并发 > 1'])
  assert.deepEqual(card.falsifiers, ['如果写入是原子的则可推翻'])
  assert.equal(card.missingEvidence, false)
  assert.equal(card.utteranceId, 'u1')
})

test('证据卡：只有核心产出没有证据时标记 missingEvidence', () => {
  const card = parseEvidenceCard('[核心产出] 应该用方案 A', 'u2')
  assert.equal(card.missingEvidence, true)
  assert.equal(card.evidence, '')
})

test('证据卡：自动捕获不是正式发言，不拼装成证据卡', () => {
  const cards = collectEvidenceCards([
    { id: 'u1', kind: 'auto-capture', content: '[核心产出] 噪声 [证据] 伪证' },
    { id: 'u2', kind: 'speech', content: '[核心产出] 正式结论 [证据] file.ts:1' },
  ])
  assert.equal(cards.length, 1)
  assert.equal(cards[0].utteranceId, 'u2')
})

test('决策收口报告带出证据卡与可推翻条件，不把自述当证据', () => {
  const brief = buildDecisionBrief({
    meeting: meeting({ decisions: [] }),
    claims: [claims[0]],
    utterances: [{ id: 'u1', nodeKey: 'alice', kind: 'speech', content: '[核心产出] 采用方案 A [证据] bench.md:12 压测数据 [假设] 流量不变 [反证] 流量翻倍', round: 1, ts: 1 }],
  })
  assert.equal(brief.evidenceCards.length, 1)
  const md = renderDecisionBrief(brief)
  assert.match(md, /## 证据卡/)
  assert.match(md, /bench\.md:12/)
  assert.match(md, /假设：流量不变/)
  assert.match(md, /可推翻条件：流量翻倍/)
})
