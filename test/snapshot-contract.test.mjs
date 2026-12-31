/**
 * 快照 → 界面 的数据契约：`kind` 与 `full` 必须真的穿过边界。
 *
 * ## 为什么单独守这一条
 *
 * 这个缺陷**两次以不同面目出现过**：
 *   1. 第一次：快照压根没传 `kind`，于是「代理思考」在界面上和普通发言混在一起；
 *   2. 第二次：传了 `full`，但用 `compactText` 把换行压平成了空格，
 *      解析器按行工作 → 展开区一片空白。
 *
 * 两次都是"类型上看着没问题、运行时是空的"。所以这里不看类型，只看真实产出的快照。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectMeetingSnapshots } from '../src/snapshot.ts'
import { appendUtterance, writeMeeting } from '../src/state.ts'
import { hasReasoning, parseSpeech } from '../src/client/speech.ts'

/** 最小 ctx 替身：只读路径都返回"不可测"，不影响 recent 的构造。 */
const CTX = { agents: { get: () => undefined }, get: () => undefined }

async function withMeeting(build) {
  const root = await mkdtemp(join(tmpdir(), 'rt-contract-'))
  const stateRoot = join(root, '.roundtable')
  await mkdir(join(stateRoot, 'm1'), { recursive: true })
  await writeMeeting(stateRoot, {
    schemaVersion: 2, id: 'm1', name: 'contract', goal: 'g', mode: 'orchestrated',
    captainSessionId: 'cap-1', charter: '', nodes: [], edges: [], decisions: [],
    budget: { maxRounds: 5, maxTokens: 1000, usedRounds: 1, usedTokens: 10 },
    round: 1, status: 'active', createdAt: 1, updatedAt: 2,
  })
  try {
    await build(stateRoot)
    const [snapshot] = await collectMeetingSnapshots(CTX, [{ workspace: 'w', stateRoot }], 'cap-1')
    return snapshot
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

const SPEECH = [
  '[当前状态] 读完了代码',
  '我看了下缓存层，回源确实没做保护。',
  '[核心产出] 缓存层应当拆成两级',
  '[下一步建议] 压测',
].join('\n')

test('快照 recent 带出 kind：代理思考与普通发言可区分', async () => {
  const snapshot = await withMeeting(async (stateRoot) => {
    await appendUtterance(stateRoot, 'm1', { id: 'u1', nodeKey: 'r', kind: 'speech', content: SPEECH, round: 1, ts: 5 })
    await appendUtterance(stateRoot, 'm1', { id: 'u2', nodeKey: 'r', kind: 'proxy-thinking', content: '代理思考正文', round: 1, ts: 6 })
  })
  const byId = new Map(snapshot.recent.map((row) => [row.id, row]))
  assert.equal(byId.get('u1')?.kind, 'speech')
  assert.equal(byId.get('u2')?.kind, 'proxy-thinking')
})

test('快照 recent 的 full 保留换行：界面能解析出推理（回归：曾被压平成空格）', async () => {
  const snapshot = await withMeeting(async (stateRoot) => {
    await appendUtterance(stateRoot, 'm1', { id: 'u1', nodeKey: 'r', kind: 'speech', content: SPEECH, round: 1, ts: 5 })
  })
  const row = snapshot.recent[0]
  assert.ok(row.full.includes('\n'), 'full 必须保留换行，否则按行解析一行都认不出')
  const parts = parseSpeech(row.full)
  assert.match(parts.reasoning, /回源确实没做保护/u)
  assert.equal(parts.core, '缓存层应当拆成两级')
  assert.equal(hasReasoning(parts), true)
})

test('text 仍是压缩后的一行（行内摘要不能被撑成多行）', async () => {
  const snapshot = await withMeeting(async (stateRoot) => {
    await appendUtterance(stateRoot, 'm1', { id: 'u1', nodeKey: 'r', kind: 'speech', content: SPEECH, round: 1, ts: 5 })
  })
  const row = snapshot.recent[0]
  assert.equal(row.text.includes('\n'), false)
  assert.match(row.text, /缓存层应当拆成两级/u)
})

test('快照的 messages 也带 kind（流线动画据此区分脉动类型）', async () => {
  const snapshot = await withMeeting(async (stateRoot) => {
    await appendUtterance(stateRoot, 'm1', { id: 'u1', nodeKey: 'r', kind: 'proxy-thinking', content: 'x', round: 1, ts: 5, to: 'captain' })
  })
  assert.equal(snapshot.messages[0]?.kind, 'proxy-thinking')
})
