import test from 'node:test'
import assert from 'node:assert/strict'
import { BRIEF_EXCERPT_LIMIT, buildDecisionBrief, renderDecisionBrief } from '../src/decision-brief.ts'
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

test('分歧导航：未回应和已认定优先，原文位置可跳转且逐字来自同一转录', () => {
  const review = {
    meetingId: 'brief', reviewPass: 2, maxReviewPass: 3, history: [], schemaVersion: 2, status: 'ready',
    question: '选哪个？', plan: '方案 A', startedAt: 1, updatedAt: 5,
    viewpoints: [
      { id: 'u2#3', utteranceId: 'u2', nodeKey: 'alice', content: '多余的回滚要求', status: 'rejected', ts: 2, seq: 3, dimension: '风险' },
      { id: 'u2#2', utteranceId: 'u2', nodeKey: 'alice', content: '迁移成本不确定', quote: '另一条：成本？', status: 'endorsed', dimension: '成本', evidence: { kind: 'argument', text: '论证链' }, ts: 2, seq: 2 },
      { id: 'u2#1', utteranceId: 'u2', nodeKey: 'alice', content: '没有回滚预案', quote: '没有回滚预案', status: 'pending', dimension: '风险', ts: 2, seq: 1 },
      { id: 'u1#1', utteranceId: 'u1', nodeKey: 'alice', content: '成本更低', status: 'rejected', rejectReason: '未验证', ts: 1, seq: 1, dimension: '成本' },
    ],
  }
  const original = structuredClone({ claims, utterances, review })
  const filled = structuredClone(utterances)
  filled[0].content = '   \n[核心产出]\n- 采用方案 A\n- 需要增加缓存层'
  filled[1].content = '  \n  没有回滚预案\n另一条：成本？\n[证据] 论证链'
  const brief = buildDecisionBrief({ meeting: meeting(), claims, utterances: filled, review })
  assert.deepEqual(brief.dissent.map((v) => v.id), ['u2#2', 'u2#1', 'u1#1'])
  assert.deepEqual(brief.dissent.map((v) => v.status), ['endorsed', 'pending', 'rejected'])
  assert.deepEqual(brief.dissent.map((v) => v.reviewPass), [2, 2, 2])
  assert.deepEqual(brief.claimSources.map((c) => c.status), ['truncated', 'truncated', 'truncated'])
  assert.equal(brief.claimSources[0].id, 'S001')
  assert.equal(brief.sources[0].extraction, 'full-utterance')
  assert.equal(brief.dissent[0].reviewPass, 2)
  assert.equal(brief.dissent[1].quote, '没有回滚预案')
  for (const v of brief.dissent) {
    const referenced = brief.sources.find((s) => s.id === v.source)
    assert.ok(referenced)
    // 同一原文可复用编号；核对真实引用、完整来源与稳定导航，不靠按 recordId 猜。
    assert.equal(brief.sourceMap.filter((s) => s.sourceId === v.source).length, v.id === 'u2#3' ? 0 : 1)
    if (v.id !== 'u2#3') assert.equal(brief.sourceMap.find((s) => s.sourceId === v.source).recordId, v.id)
  }
  const byId = new Map(filled.map((u) => [u.id, u.content]))
  for (const s of brief.sources.filter((s) => s.missing === undefined)) {
    const target = brief.sourceMap.find((entry) => entry.sourceId === s.id)
    assert.ok(target)
    assert.equal(byId.get(target.utteranceId).slice(target.left, target.right), target.text)
    assert.equal(s.excerpt.text, target.text.slice(0, s.excerpt.text.length))
    assert.equal(target.truncated, s.excerpt.truncated)
  }
  // 展示可以裁切；跨行空格不能用 normalize 后的文本替换原文。
  assert.equal(brief.sourceMap.find((s) => s.recordId === 'u2#1').truncated, false)
  assert.equal(byId.get('u2').slice(brief.sourceMap.find((s) => s.sourceId === brief.dissent[1].source).left,
    brief.sourceMap.find((s) => s.sourceId === brief.dissent[1].source).right), '没有回滚预案')
  const md = renderDecisionBrief(brief)
  assert.ok(md.indexOf('迁移成本不确定') < md.indexOf('没有回滚预案'))
  const nav = md.slice(md.indexOf('## 分歧导航'), md.indexOf('## 下一步行动'))
  assert.ok(nav.indexOf('没有回滚预案') < nav.indexOf('成本更低'))
  assert.doesNotMatch(md, /多余的回滚要求/)
  assert.match(md, /\[未回应\][^\n]+S\d{3}/)
  assert.match(md, /没有回滚预案/)
  assert.deepEqual({ claims, utterances, review }, original)
})

test('缺失原话/未记录轮次不编造；无评审也明确说明并不等于无异议', () => {
  const without = buildDecisionBrief({ meeting: meeting(), claims, utterances })
  assert.equal(without.dissent.length, 0)
  assert.equal(without.review, undefined)
  assert.match(renderDecisionBrief(without), /没有评审记录不等于没有异议/)
  const missing = buildDecisionBrief({
    meeting: meeting(), claims: claims.slice(0, 1), utterances: [utterances[0]],
    review: { viewpoints: [{ id: 'ghost#1', utteranceId: 'ghost', nodeKey: 'alice', content: '不应被复制成原话', status: 'pending', dimension: '风险', ts: 1, seq: 1 }] },
  })
  assert.equal(missing.dissent[0].utteranceId, 'ghost')
  assert.equal(missing.dissent[0].reviewPass, undefined)
  assert.equal(missing.sources.find((s) => s.recordId === 'ghost#1').missing, 'utterance-not-found')
  assert.equal(missing.sources.find((s) => s.recordId === 'ghost#1').excerpt.text, '')
  assert.equal(missing.sourceMap.some((s) => s.utteranceId === 'ghost'), false)
  assert.match(renderDecisionBrief(missing), /评审轮次未记录/)
  const md = renderDecisionBrief(missing)
  assert.doesNotMatch(md, /> 不应被复制成原话/)
  assert.equal(missing.dissent[0].status, 'pending')
})

test('旧版布尔认定保持原值，缺失 v2 认定不伪称 pending', () => {
  const actual = { id: 'u2#1', utteranceId: 'u2', nodeKey: 'alice', content: '风险意见', dimension: '风险', ts: 2, seq: 1 }
  const withReview = (version, fields, patch = {}) => buildDecisionBrief({
    meeting: meeting(), claims: [], utterances: [], review: { schemaVersion: version, viewpoints: [{ ...actual, ...fields }], ...patch },
  })
  const v1No = withReview(1, { endorsed: false, status: undefined })
  const v1Yes = withReview(1, { endorsed: true })
  assert.deepEqual([v1No.dissent[0].status, v1No.dissent[0].endorsed], ['pending', false])
  assert.deepEqual([v1Yes.dissent[0].status, v1Yes.dissent[0].endorsed], ['endorsed', true])
  assert.doesNotMatch(renderDecisionBrief(v1Yes), /\[未回应\]/)
  assert.match(renderDecisionBrief(v1Yes), /\[已认定\]/)
  assert.match(renderDecisionBrief(v1No), /\*\*\[未回应\]\*\*/)
  assert.match(renderDecisionBrief(withReview(1, { endorsed: false }, { reviewPass: 1 })), /评审第 1 轮/)
  const absent = withReview(2, { status: undefined })
  assert.match(renderDecisionBrief(absent), /未记录认定/)
  assert.notEqual(absent.reviewViewpoints[0].endorsed, true)
  assert.equal(absent.dissent[0].endorsement, 'not-recorded')
  assert.notEqual(absent.dissent[0].status, 'endorsed')
})

test('长原文截断不超过 280 字符且代理对不破；CRLF、多行动作与证据可追溯', () => {
  const original = '开头说明。'.repeat(35) + `  保留《原话》 <img onerror=alert(1)>\r\n  ${'甲😀'.repeat(200)}\t尾段 ${'🌐=${"乙".repeat(100)}'}`
  const utterance = { id: 'long', nodeKey: 'captain', kind: 'speech', content: '前置说明\r\n' + original, round: 3, ts: 15 }
  const utterances = [
    utterance,
    { id: 'part', nodeKey: 'alice', kind: 'speech', content: '  \r\n  前缀\r\n' + original, round: 3, ts: 15 },
    { id: 'action', nodeKey: 'alice', kind: 'speech', content: '分析\r\n[下一步建议]\r\n- 负责人：alice\r\n  * 补充监控\r\n- '+ '后续 '.repeat(70), round: 4, ts: 16 },
    { id: 'card', nodeKey: 'alice', kind: 'speech', content: '[核心产出] 灰度请确认\r\n[证据]\r\n  - bench.md:12\r\n  人工压测记录', round: 4, ts: 16 },
  ]
  const review = { reviewPass: 3, schemaVersion: 2, viewpoints: [
    { id: 'long#0', utteranceId: 'long', nodeKey: 'alice', content: '对立意见\r\n第二行', quote: original.slice(175, 720), status: 'pending', dimension: '风险', ts: 15, seq: 0 },
    { id: 'part#0', utteranceId: 'part', nodeKey: 'alice', content: '第二行对照', status: 'pending', dimension: '风险', ts: 15, seq: 0 },
  ] }
  const snapshot = structuredClone({ claims: [], utterances, review })
  const brief = buildDecisionBrief({ meeting: meeting(), claims: [], utterances, review })
  const source = brief.sources.find((s) => s.recordId === 'long#0')
  assert.ok(source.excerpt.text.length <= 280)
  assert.equal(source.excerpt.truncated, true)
  assert.equal(source.quoteTruncated, true)
  const longTarget = brief.sourceMap.find((s) => s.sourceId === source.id)
  // 末尾额外写尾巴，确保源引文本身超过 280 字符且展示被截断。
  assert.equal(source.excerpt.text, original.slice(longTarget.left, longTarget.left + source.excerpt.text.length))
  assert.equal(longTarget.left, '前置说明\r\n'.length + 175)
  assert.equal(longTarget.right, '前置说明\r\n'.length + 720)
  assert.equal(brief.dissent.find((v) => v.id === 'long#0').sourceMismatch, undefined)
  assert.equal(brief.dissent.find((v) => v.id === 'part#0').sourceMismatch, undefined)
  assert.equal(brief.sources.find((s) => s.recordId === 'long#0').speakerMatches, false)
  assert.equal(brief.sources.find((s) => s.recordId === 'long#0').missing, undefined)
  assert.equal(brief.sourceMap.find((s) => s.sourceId === source.id).text, original.slice(175, 720))
  const partial = brief.sources.find((s) => s.recordId === 'part#0')
  assert.equal(partial.excerpt.text, original.slice(partial.excerpt.span.left, partial.excerpt.span.left + partial.excerpt.text.length))
  for (const target of brief.sourceMap) {
    const text = utterances.find((u) => u.id === target.utteranceId).content.slice(target.left, target.right)
    assert.equal(text, target.text)
    if (target.sourceId === source.id || target.sourceId === partial.id) {
      assert.equal(target.text, target.sourceId === source.id ? original.slice(175, 720) : original)
      const visible = target.sourceId === source.id ? source.excerpt : partial.excerpt
      assert.ok(visible.text.length <= BRIEF_EXCERPT_LIMIT)
      assert.equal(visible.truncated, true)
      assert.equal(visible.text, original.slice(0, visible.text.length))
    }
    // 不把正反代理孤项放入窄选区展示。
    assert.doesNotMatch(target.text.slice(0, partial.excerpt.text.length), /^[\uDC00-\uDFFF]|[\uD800-\uDBFF]$/u)
  }
  const actionSources = brief.sources.filter((s) => s.kind === 'action')
  assert.equal(actionSources.length, 3)
  assert.equal(actionSources[0].extraction, 'next-action')
  assert.equal(actionSources[0].excerpt.text, '')
  assert.equal(actionSources[0].missing, 'action-not-found')
  assert.equal(actionSources[1].excerpt.text, '补充监控')
  assert.equal(actionSources[1].missing, undefined)
  assert.ok(actionSources[2].excerpt.text.length <= BRIEF_EXCERPT_LIMIT)
  assert.equal(brief.evidenceOrigins[0].excerpt.text, '人工压测记录')
  assert.equal(brief.reviewViewpoints[0].content, '对立意见\n第二行')
  const md = renderDecisionBrief(brief)
  assert.match(md, /<img onerror=alert\(1\)>/)
  assert.doesNotMatch(md, /^> .*\r/m)
  assert.match(md, /— alice/)
  assert.match(md, /补充监控/)
  assert.match(md, /人工压测记录/)
  assert.match(md, /来源发言者为 captain，与记录的发言节点不同|发言节点不同/)
  assert.deepEqual({ claims: [], utterances, review }, snapshot)
})
