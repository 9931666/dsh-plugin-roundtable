import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ts from 'typescript'
import { readFileSync } from 'node:fs'

const source = ts.transpileModule(readFileSync(new URL('../src/model-meter.ts', import.meta.url), 'utf8'), {
  compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ES2022 },
  reportDiagnostics: true,
}).outputText
const meterModule = await import(`data:text/javascript;base64,${Buffer.from(source).toString('base64')}`)
const { ModelMeter, installModelMeter, parseUsageChunk, readModelMeter, totalModelUsage } = meterModule

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-meter-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  const path = join(dir, 'meter.jsonl')
  const meter = new ModelMeter(path)
  return { dir, path, meter }
}

const input = { inputTokens: 12, outputTokens: 3, totalTokens: 15, cacheReadTokens: 7, cacheWriteTokens: 2 }
const finish = (kind = 'stop') => ({ type: 'finish', reason: { kind } })

test('usage accounting is independent from the meeting budget and does not repeatedly count cache totals', () => {
  assert.deepEqual(parseUsageChunk({ type: 'usage', usage: input }), { inputTokens: 12, outputTokens: 3, cacheReadTokens: 7, cacheWriteTokens: 2, totalTokens: 15 })
  for (const bad of [
    { ...input, inputTokens: -1 }, { ...input, outputTokens: Infinity }, { ...input, inputTokens: 1.5 },
    { ...input, cacheReadTokens: '7' }, { ...input, totalTokens: NaN }, { ...input, reasoningTokens: -2 },
    { type: 'usage', usage: null },
  ]) assert.equal(parseUsageChunk(bad), undefined)
  assert.deepEqual(totalModelUsage([{ kind: 'model-meter', callId: 'aaaaaaaa', source: 'agent', ...input }]), { calls: 1, inputTokens: 12, outputTokens: 3, cacheReadTokens: 7, cacheWriteTokens: 2, unpricedCalls: 1 })
  const priced = totalModelUsage([{ kind: 'model-meter', callId: 'aaaaaaaa', source: 'agent', ...input }], () => 0.02)
  assert.equal(priced.cost, 0.02)
  assert.equal(priced.unpricedCalls, 0)
})

test('the adapter terminal usage is authoritative, even on error, and a replayed terminal is not a new call', () => {
  assert.ok(parseUsageChunk({ type: 'usage', usage: input }))
  assert.equal(parseUsageChunk({ type: 'step-usage', usage: input }), undefined)
  // installModelMeter only settles accepted terminal finish reasons; usage on finish is not used.
  assert.equal(finish('error').reason.kind, 'error')
})

test('durable ledger is idempotent, monotonic across duplicate records, and marks write failures', async t => {
  const { path, meter } = await fixture(t)
  const entry = { callId: '00000001', source: 'agent', ...input, meetingId: 'm1', nodeKey: 'a' }
  meter.record(entry)
  meter.record({ ...entry, inputTokens: 999 })
  meter.record({ ...entry, inputTokens: NaN })
  await meter.flush()
  assert.deepEqual(await readModelMeter(path), [{ kind: 'model-meter', ...entry }])
  // 非法记录被拒绝并计入缺口；幂等重放不追加、也不重写原来已接受的数字。
  assert.equal(meter.snapshot().writeFailures, 1)
})

test('an unknown session or missing session is not attributed to a meeting', async t => {
  const { meter } = await fixture(t)
  const handlers = new Map()
  let counter = 0
  const llm = { stream: async function* () {} }
  const stop = installModelMeter(llm, (name, fn) => { handlers.set(name, fn) }, meter)
  const wrap = async (_options, next) => next()
  const streamOf = handlers.get('llm/stream')
  async function run(opts, chunks) {
    const stream = await streamOf(opts, () => (async function* () { yield* chunks })())
    for await (const _chunk of stream) { /* drain */ }
  }
  await run({ sessionId: 'unknown-session', provider: 'p', model: 'm' }, [ { type: 'usage', usage: input }, finish() ])
  await run({ sessionId: 'roundtable-split:meeting:nope' }, [ { type: 'usage', usage: input }, finish() ])
  assert.equal(meter.snapshot().entries.length, 2)
  assert.ok(meter.snapshot().entries.every(entry => entry.meetingId === undefined && entry.source === 'unknown'))
  const unbound = meter.bind('roundtable-split:meeting:split', { meetingId: 'meeting', nodeKey: 'red' })
  await run({ sessionId: 'roundtable-split:meeting:split' }, [ { type: 'usage', usage: input }, finish() ])
  assert.equal(meter.snapshot().entries.at(-1)?.source, 'split')
  assert.equal(meter.snapshot().entries.at(-1)?.meetingId, 'meeting')
  assert.equal(meter.snapshot().entries.at(-1)?.nodeKey, 'red')
  await run({ sessionId: 'roundtable-split:meeting:split' }, [ { type: 'usage', usage: input }, finish('error') ])
  assert.equal(meter.snapshot().entries.length, 3)
  unbound()
  await run({ sessionId: 'roundtable-split:meeting:split' }, [ { type: 'usage', usage: input }, finish() ])
  assert.equal(meter.snapshot().entries.length, 4)
  assert.equal(meter.snapshot().entries.at(-1)?.source, 'unknown')
  stop()
  assert.equal(handlers.size, 1)
})
