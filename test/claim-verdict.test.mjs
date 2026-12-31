/**
 * 裁决语义护栏。
 *
 * 这组断言守的核心只有一条：**机器不许替人做决定**。
 * 读不懂就不猜（返回 undefined），部分回应不许升级成全部裁决。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { answerCoversClaim, guessVerdict, settleDecisionCard } from '../src/claim-verdict.ts'

const claim = (patch = {}) => ({
  id: 'R2[reviewer]#1',
  utteranceId: 'u2',
  by: 'reviewer',
  round: 2,
  text: '缓存层应当拆成两级，否则回源压力过大',
  kind: 'proposal',
  status: 'open',
  ts: 1,
  ...patch,
})

test('判定：否定词优先于肯定词（"不采纳"里也有"采纳"）', () => {
  assert.equal(guessVerdict('不采纳这个方案').status, 'rejected')
  assert.equal(guessVerdict('驳回').status, 'rejected')
  assert.equal(guessVerdict('采纳').status, 'accepted')
  assert.equal(guessVerdict('搁置，以后再议').status, 'parked')
})

test('判定：读不懂就返回 undefined，绝不默认采纳', () => {
  assert.equal(guessVerdict('嗯……'), undefined)
  assert.equal(guessVerdict(''), undefined)
  assert.equal(guessVerdict('我觉得这个还可以再看看'), undefined)
})

test('判定命中词要能回显（让人看出机器为什么这么记）', () => {
  const guess = guessVerdict('这条驳回')
  assert.equal(guess.matched, '驳回')
})

test('覆盖判断：回答里出现主张 id → 命中', () => {
  assert.equal(answerCoversClaim('R2[reviewer]#1 先放着', undefined, claim(), []), true)
})

test('覆盖判断：选项文案引用了主张开头 → 命中（选项常带后缀，按前缀比）', () => {
  assert.equal(answerCoversClaim('采纳', '缓存层应当拆成两级：走方案 A', claim(), []), true)
})

test('覆盖判断：单选卡只有一条主张 → 命中；多选卡不自动命中', () => {
  assert.equal(answerCoversClaim('采纳', undefined, claim(), ['R2[reviewer]#1']), true)
  assert.equal(answerCoversClaim('采纳', undefined, claim(), ['R2[reviewer]#1', 'R2[perf]#1']), false)
})

test('结算：只结用户真的回应过的那条，其余保持 open', () => {
  const a = claim({ id: 'a#1' })
  const b = claim({ id: 'b#1', text: '接口缺少鉴权校验' })
  const out = settleDecisionCard({
    answer: 'a#1 采纳',
    chosen: '采纳',
    claims: [a, b],
    claimIds: ['a#1', 'b#1'],
  })
  assert.equal(out.length, 1)
  assert.equal(out[0].claimId, 'a#1')
  assert.equal(out[0].status, 'accepted')
  assert.equal(out[0].adjudgedBy, 'user')
})

test('结算：已裁决过的主张不会被二次覆盖（账本只前进）', () => {
  const out = settleDecisionCard({
    answer: 'a#1 采纳',
    chosen: '采纳',
    claims: [claim({ id: 'a#1', status: 'rejected' })],
    claimIds: ['a#1'],
  })
  assert.equal(out.length, 0)
})

test('结算：读不懂的回答一条都不结（宁可留白，不可编造）', () => {
  const out = settleDecisionCard({
    answer: 'a#1 嗯……再看看',
    chosen: 'a#1 嗯……再看看',
    claims: [claim({ id: 'a#1' })],
    claimIds: ['a#1'],
  })
  assert.equal(out.length, 0)
})

test('结算：裁决者恒为 user —— 用户拍的板不能记成主持人', () => {
  const out = settleDecisionCard({
    answer: 'a#1 采纳',
    chosen: 'a#1 采纳',
    claims: [claim({ id: 'a#1' })],
    claimIds: ['a#1'],
  })
  assert.equal(out[0].adjudgedBy, 'user')
})
