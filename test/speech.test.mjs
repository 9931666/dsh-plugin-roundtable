/**
 * 「思考路径」解析护栏。
 *
 * 核心担心的两件事：
 *   1. **漏掉推理**：实话说，"结论有了、推理被吞掉"正是这次要修的缺陷，
 *      所以必须断言正文能被取出来，哪怕发言没按格式写；
 *   2. **吃掉结论**：正文用"排除法"算出来，容易连同结论一起删，
 *      所以每条都要断言 `core` 完整。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { hasReasoning, parseSpeech } from '../src/client/speech.ts'

test('标准格式：四段各归各位', () => {
  const parts = parseSpeech([
    '[当前状态] 读完了代码',
    '我看了下缓存层，回源确实没做保护。',
    '而且鉴权中间件挂在了错误的路由组上。',
    '[核心产出] 缓存层应当拆成两级',
    '[下一步建议] 压测',
  ].join('\n'))

  assert.equal(parts.status, '读完了代码')
  assert.match(parts.reasoning, /回源确实没做保护/u)
  assert.match(parts.reasoning, /挂在了错误的路由组/u)
  assert.equal(parts.core, '缓存层应当拆成两级')
  assert.equal(parts.next, '压测')
})

test('推理里不含结论段（排除法不能连结论一起删掉）', () => {
  const parts = parseSpeech('[当前状态] x\n推理A\n推理B\n[核心产出] 结论C\n[下一步建议] D')
  assert.equal(parts.reasoning.includes('结论C'), false)
  assert.equal(parts.reasoning.includes('推理A'), true)
  assert.equal(parts.core, '结论C')
})

test('没有 [当前状态]：正文仍在，不因缺一个标记而丢推理', () => {
  const parts = parseSpeech('直接说理由一。\n理由二。\n[核心产出] 结论')
  assert.equal(parts.status, '')
  assert.match(parts.reasoning, /理由一/u)
  assert.match(parts.reasoning, /理由二/u)
  assert.equal(parts.core, '结论')
})

test('完全没有标记：整段都是正文，结论为空（不伪造结论）', () => {
  const parts = parseSpeech('就是说，这个方案我觉得不太行。')
  assert.equal(parts.reasoning, '就是说，这个方案我觉得不太行。')
  assert.equal(parts.core, '')
})

test('空内容不炸', () => {
  const parts = parseSpeech('')
  assert.deepEqual(parts, { status: '', reasoning: '', core: '', next: '' })
})

test('多行结论完整保留（结论段内可以换行，不能被截断）', () => {
  const parts = parseSpeech('推理\n[核心产出]\n- 缓存拆两级\n- 接口加鉴权\n[下一步建议] x')
  assert.match(parts.core, /缓存拆两级/u)
  assert.match(parts.core, /接口加鉴权/u)
})

test('hasReasoning：有正文就为真，无正文为假', () => {
  assert.equal(hasReasoning(parseSpeech('推理过程在这里\n[核心产出] 结论')), true)
  assert.equal(hasReasoning(parseSpeech('[核心产出] 只有结论')), false)
  // 只有空白也不该算"有推理"
  assert.equal(hasReasoning(parseSpeech('   \n  \n[核心产出] 结论')), false)
})
