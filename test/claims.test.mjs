/**
 * 决策账本的拆分与渲染护栏。
 *
 * 账本的全部价值建立在两条之上，所以两条各有一组断言：
 *   1. **不会编造** —— 没有 `[核心产出]` 就一条都不产；
 *   2. **不会漏** —— 有 `[核心产出]` 就一定拆出可裁决的条目。
 *
 * 另外守一条排版意图：**未裁决排在最前**。这不是审美，是让缺口出现在第一屏。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  CLAIM_TEXT_LIMIT,
  CLAIMS_PER_UTTERANCE,
  clampClaimText,
  classifyClaim,
  coreSectionOf,
  deriveClaims,
  isSubstantiveClaim,
  renderClaimLedger,
  splitClaimTexts,
  summarizeTally,
  tallyClaims,
} from '../src/claims.ts'

const utterance = (content, patch = {}) => ({
  id: 'u1',
  nodeKey: 'reviewer',
  round: 1,
  content,
  ts: 1000,
  ...patch,
})

test('没有 [核心产出] 段：一条主张都不产（宁可少，不可编）', () => {
  assert.equal(coreSectionOf('[当前状态] 我看完了代码'), undefined)
  assert.deepEqual(deriveClaims(utterance('[当前状态] 我看完了代码\n[下一步建议] 继续')), [])
})

test('[核心产出] 段被正确截取，止于下一个段标记', () => {
  const core = coreSectionOf('[当前状态] 读完了\n[核心产出]\n- 缓存应当两级\n[下一步建议] 压测')
  assert.equal(core, '- 缓存应当两级')
})

test('列表型核心产出：每个列表项一条主张，前缀被剥掉', () => {
  const claims = deriveClaims(utterance(
    '[核心产出]\n- 缓存应当拆成两级，否则回源压力过大\n* 接口缺少鉴权校验，存在越权风险\n1. 建议先压测再上线，避免未知风险',
  ))
  assert.equal(claims.length, 3)
  assert.equal(claims[0].text, '缓存应当拆成两级，否则回源压力过大')
  assert.equal(claims[1].text, '接口缺少鉴权校验，存在越权风险')
  assert.equal(claims[2].text, '建议先压测再上线，避免未知风险')
})

test('主张 id 与来源发言绑定：`{utteranceId}#{n}`，可反查原文', () => {
  const claims = deriveClaims(utterance(
    '[核心产出]\n- 缓存层应当拆成两级\n- 接口必须增加鉴权',
    { id: 'u-abc' },
  ))
  assert.deepEqual(claims.map((claim) => claim.id), ['u-abc#1', 'u-abc#2'])
  assert.ok(claims.every((claim) => claim.utteranceId === 'u-abc'))
})

test('散文型核心产出：按句拆，不按列表拆（两种策略不混用）', () => {
  const claims = deriveClaims(utterance(
    '[核心产出] 缓存层应当拆成两级。接口缺少鉴权校验。上线前必须补齐压测。',
  ))
  assert.equal(claims.length, 3)
  assert.equal(claims[1].text, '接口缺少鉴权校验')
})

test('纯客套与过程叙述被丢弃，但包含关键词的真实结论不会被误杀', () => {
  // 纯噪声（"收到，我明白了" 走的是"少于 6 字"这条，不是正则命中）
  assert.equal(isSubstantiveClaim('好的'), false)
  assert.equal(isSubstantiveClaim('收到，我明白了'), false)
  assert.equal(isSubstantiveClaim('我先看一下相关代码'), false)
  assert.equal(isSubstantiveClaim('已完成'), false)
  assert.equal(isSubstantiveClaim('暂无'), false)
  // 结论里出现"已确认"这类词，整条匹配不能误杀它
  assert.equal(isSubstantiveClaim('已确认的瓶颈是 N+1 查询导致回源放大'), true)
})

test('太短的条目不算主张（避免连接词残留进账本）', () => {
  assert.equal(isSubstantiveClaim('然后'), false)
  assert.equal(isSubstantiveClaim('接口增加鉴权'), true)
})

test('主张文本被压成一行并截断到上限', () => {
  assert.equal(clampClaimText('  多行\n内容  '), '多行 内容')
  const long = '测'.repeat(CLAIM_TEXT_LIMIT + 50)
  const clamped = clampClaimText(long)
  assert.equal(clamped.length, CLAIM_TEXT_LIMIT)
  assert.ok(clamped.endsWith('…'))
})

test('一次发言的主张数有上限，防止刷屏撑爆账本', () => {
  const many = Array.from({ length: 20 }, (_, i) => `- 第 ${i} 条足够长的主张内容用来测试上限`).join('\n')
  const claims = deriveClaims(utterance(`[核心产出]\n${many}`))
  assert.equal(claims.length, CLAIMS_PER_UTTERANCE)
})

test('重复主张被去重：同一句话换个标点不该记两条', () => {
  const claims = deriveClaims(utterance(
    '[核心产出]\n- 缓存必须拆成两级才够\n- 缓存必须拆成两级才够。',
  ))
  assert.equal(claims.length, 1)
})

test('归类：疑问句 → question，风险词 → risk，其余 → proposal', () => {
  assert.equal(classifyClaim('要不要现在就拆两级缓存'), 'question')
  assert.equal(classifyClaim('是否需要压测'), 'question')
  assert.equal(classifyClaim('接口缺少鉴权校验，存在越权风险'), 'risk')
  assert.equal(classifyClaim('缓存应当拆成两级'), 'proposal')
})

test('新主张一律 open（未裁决），不预先给任何去向', () => {
  const claims = deriveClaims(utterance('[核心产出]\n- 缓存应当拆成两级，否则回源压力过大'))
  assert.equal(claims[0].status, 'open')
  assert.equal(claims[0].adjudgedBy, undefined)
  assert.equal(claims[0].adjudgedAt, undefined)
})

test('统计：open 单独计数，open 与 parked 不合并', () => {
  const base = { utteranceId: 'u', by: 'x', round: 1, text: 't', kind: 'proposal', ts: 0 }
  const tally = tallyClaims([
    { ...base, id: 'a', status: 'open' },
    { ...base, id: 'b', status: 'accepted' },
    { ...base, id: 'c', status: 'parked' },
    { ...base, id: 'd', status: 'open' },
  ])
  assert.deepEqual(tally, { total: 4, open: 2, accepted: 1, rejected: 0, parked: 1 })
})

test('一句话总结把「未裁决」显式说出来；全部有去向时也如实说', () => {
  assert.match(summarizeTally({ total: 3, open: 0, accepted: 2, rejected: 1, parked: 0 }), /全部有去向/u)
  assert.match(summarizeTally({ total: 3, open: 1, accepted: 1, rejected: 1, parked: 0 }), /1 条未裁决/u)
  assert.match(summarizeTally({ total: 0, open: 0, accepted: 0, rejected: 0, parked: 0 }), /账本为空/u)
})

test('账本表格：未裁决排在最前，且空账本给出明确说明', () => {
  const base = { utteranceId: 'u', by: 'x', round: 1, kind: 'proposal', ts: 0 }
  const md = renderClaimLedger([
    { ...base, id: 'R3[a]#1', round: 3, text: '已采纳的主张', status: 'accepted', adjudgedBy: 'user', reason: '选 A' },
    { ...base, id: 'R1[b]#1', round: 1, text: '没人管的主张', status: 'open' },
  ])
  const lines = md.split('\n')
  const firstDataRow = lines.find((line) => line.startsWith('| R'))
  assert.match(firstDataRow, /R1\[b\]#1/u, '未裁决必须排第一行')
  assert.match(md, /仍有 1 条主张\*\*没有任何去向\*\*/u)
})

test('表格里的 `|` 被转义，不会把 Markdown 表格撑坏', () => {
  const md = renderClaimLedger([{
    id: 'a#1',
    utteranceId: 'a',
    by: 'x',
    round: 1,
    text: '缓存|鉴权|压测 三件事',
    kind: 'proposal',
    status: 'open',
    ts: 0,
  }])
  assert.match(md, /缓存\\\|鉴权\\\|压测/u)
})

test('空账本不是空白：明确说「没有登记」而不是渲染一张空表', () => {
  assert.match(renderClaimLedger([]), /没有登记任何主张/u)
})
