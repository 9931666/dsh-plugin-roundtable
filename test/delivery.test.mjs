import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile, readdir, mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  DELIVERY_STATUS_LABEL, authorizeDelivery, assignVerifier, cancelDelivery, checkExpr,
  createDelivery, deliveryCanPass, readDelivery, recordOutOfScope, recordVerification,
  renderDeliveryBrief, submitDelivery, summarizeDelivery, validateChanges, validateExpr,
  verifyDelivery,
} from '../src/delivery.ts'
import { readMeeting, writeMeeting } from '../src/state.ts'

const scope = {
  id: 'read-api', goal: '新增只读筛选 API，不修改写入协议',
  criteria: [{ id: 'contract', description: '仅 status=passed 的项进入结果', check: { kind: 'string', pattern: '^PASS' } }],
}
const changes = Object.freeze({ summary: '筛选实现及回归测试', files: ['src/read.ts', 'test/read.test.mjs'], tests: [{ command: 'node --test test/read.test.mjs', result: '5 passed', artifact: 'file:test.log' }] })
const meeting = {
  id: 'delivery', captainSessionId: 'captain-session', updatedAt: 1,
  nodes: [{ key: 'dev', id: 'dev-session', status: 'active' }, { key: 'qa', id: 'qa-session', status: 'active' }, { key: 'old', id: 'removed-session', status: 'removed' }],
  decisions: [{ id: 'd1', question: '授权这一轮？', options: ['批准本轮交付', '拒绝'], status: 'resolved', chosen: '批准本轮交付', ts: 1 }],
}

function fixture() {
  let record
  let tick = 2
  let journal = []
  const io = ({ grantRound, readRecord, writeRecord, ...input } = {}) => {
    const meetingFor = input.meeting ?? meeting
    return {
      stateRoot: 'mem', meetingId: 'delivery', meeting: structuredClone(meetingFor), now: () => tick++, actor: 'captain-session',
      ...(readRecord ? { readRecord } : { readRecord: async () => record === undefined ? undefined : structuredClone(record) }),
      ...(writeRecord ? { writeRecord } : { writeRecord: async (next) => { record = structuredClone(next) } }),
      ...input,
      readJournal: async () => structuredClone(journal), writeJournal: async (entry) => { journal.push(structuredClone(entry)) },
      decisionGrant: async ({ id, decisionId, round, choice, scope: grantedScope, changes: grantedChanges, at }) => {
        const decision = meetingFor.decisions.find((d) => d.id === decisionId)
        return decision && (grantRound ?? record?.submissions.length + 1) === round && choice === decision.chosen ? {
          id, round, scope: grantedScope, changes: grantedChanges, choice, at, decisionId, decisionAt: decision.ts, decisionOptions: [...decision.options],
          grantorActor: 'captain-session', grantedAt: decision.ts, grantedBy: 'user',
        } : null
      },
    }
  }
  return {
    get record() { return record }, set record(v) { record = v }, io,
    async start() {
      for (const action of [
        () => createDelivery({ ...io(), author: 'dev', verifier: 'qa', scope: structuredClone(scope), changes: structuredClone(changes) }),
        () => authorizeDelivery({ ...io(), id: 'a1', round: 1, scope: structuredClone(scope), changes: structuredClone(changes), decisionId: 'd1', choice: '批准本轮交付', at: 1 }),
        () => submitDelivery({ ...io(), actor: 'dev-session', changes: structuredClone(changes) }),
        () => assignVerifier({ ...io(), round: 1, verifier: 'qa' }),
      ]) {
        const before = structuredClone(record)
        const next = await action()
        assert.deepEqual(record, next)
        assert.notDeepEqual(record, before, 'successful mutating operation records a new state')
      }
      return record
    },
    review: (status = 'passed', observation = 'PASS 5') => recordVerification({ ...io(), actor: 'qa-session', verifier: 'qa', round: 1, status,
      breakdown: [{ criterionId: 'contract', status, observation, ...(status === 'out-of-scope' ? {} : { evidence: 'file:test.log' }) }] }),
    confirm: (report, options = {}) => verifyDelivery({ ...io(options), round: report.round, reportId: report.id, verifier: 'qa', actor: 'qa-session' }),
    closeOut: (report, options = {}) => recordOutOfScope({ ...io(options), round: report.round, reportId: report.id, verifier: 'qa', actor: 'qa-session' }),
  }
}
const sha = (x) => createHash('sha256').update(JSON.stringify(x)).digest('hex')

test('七种状态标签与缺省记录没有隐式通过', () => {
  assert.deepEqual(Object.keys(DELIVERY_STATUS_LABEL), ['not-started', 'in-progress', 'pending-verification', 'passed', 'failed', 'out-of-scope', 'cancelled'])
  assert.equal(summarizeDelivery(undefined).status, 'not-started')
  assert.equal(summarizeDelivery(undefined).label, '未开始')
  assert.match(renderDeliveryBrief(undefined), /不代表通过/)
})

test('改动摘要必须带结构化定位引用、测试命令/结果和合法提交', () => {
  assert.match(validateChanges({ summary: '只改了' }) ?? '', /引用/)
  assert.match(validateChanges({ ...changes, commit: 'not-a-hash' }) ?? '', /commit/)
  assert.match(validateChanges({ ...changes, tests: [{ command: '', result: 'ok' }] }) ?? '', /测试/)
  assert.match(validateChanges({ ...changes, paths: ['../secret'] }) ?? '', /引用/)
  assert.equal(validateChanges({ summary: '仅接口文档', paths: ['docs/API.md'] }), undefined)
  assert.equal(validateChanges({ summary: '提交', commit: 'abc1234' }), undefined)
})

test('表达式契约有结构检查与拒绝未知字段', () => {
  assert.equal(validateExpr(scope.criteria[0].check), undefined)
  assert.match(validateExpr({ kind: 'string', pattern: '(a+)+' }) ?? '', /回溯/)
  assert.match(validateExpr({ kind: 'object', properties: [] }) ?? '', /properties/)
  assert.match(validateExpr({ kind: 'string', maxLength: Number.NaN }) ?? '', /maxLength/)
  assert.match(validateExpr({ kind: 'string', maxLength: Infinity }) ?? '', /maxLength/)
  assert.match(validateExpr({ kind: 'string', maxLength: -1 }) ?? '', /maxLength/)
  assert.match(validateExpr({ kind: 'object', properties: { x: { kind: 'string', maxLength: Number.NaN } }, required: ['x'] }) ?? '', /maxLength/)
  assert.equal(checkExpr({ kind: 'string', pattern: '^PASS', maxLength: 5 }, 'PASS5').ok, true)
  assert.equal(checkExpr({ kind: 'string', minLength: 7 }, 'PASS').ok, false)
  assert.equal(checkExpr({ kind: 'string', maxLength: 4 }, 'PASS5').ok, false)
  assert.equal(checkExpr({ kind: 'string', pattern: '^PASS' }, 'PASS 5').ok, true)
  assert.equal(checkExpr({ kind: 'string', pattern: '^PASS' }, 'FAIL').ok, false)
  assert.equal(checkExpr({ kind: 'number', minimum: 1 }, Number.NaN).ok, false)
  assert.equal(checkExpr({ kind: 'number', maximum: 1 }, Infinity).ok, false)
  const object = { kind: 'object', properties: { count: { kind: 'number', integer: true, minimum: 1 }, tags: { kind: 'array', items: { kind: 'string' } } }, required: ['count'], additionalProperties: false }
  assert.equal(checkExpr(object, { count: 2, tags: ['a'] }).ok, true)
  assert.equal(checkExpr(object, { count: 1.5 }).ok, false)
  assert.equal(checkExpr(object, { count: 1, unknown: true }).ok, false)
  assert.equal(checkExpr(object, { count: 1, tags: ['a', 9] }).ok, false)
  assert.equal(checkExpr(object, { tags: ['a'] }).ok, false)
})

test('拒绝同一 key、大小写混同、非活跃与共享底层 session 的作者/验收者', async () => {
  for (const [author, verifier, match] of [['qa', 'QA', /different participant/], ['dev', 'old', /active/], ['captain', 'qa', /active experts/], ['dev', 'qa', /session-backed expert/], ['dev', 'developer', /session-backed expert/], ['dev', 'DEVELOPER', /session-backed expert/]]) {
    const m = structuredClone(meeting)
    m.nodes = [...m.nodes.filter((node) => node.key !== 'qa' && node.key !== 'developer' && node.key !== 'QA'), { key: 'qa', id: author === 'dev' && verifier === 'qa' ? 'dev-session' : 'qa-session', status: 'active' }]
    if (verifier === 'developer') m.nodes.push({ key: 'developer', id: 'dev-session', status: 'active' })
    if (verifier === 'DEVELOPER') m.nodes.push({ key: 'DEVELOPER', id: 'dev-session', status: 'active' })
    const readRecord = async () => undefined
    const writeRecord = async () => {}
    await assert.rejects(createDelivery({ ...fixture().io({ meeting: m, readRecord, writeRecord }), author, verifier, scope: structuredClone(scope), changes: structuredClone(changes) }), match)
  }
})

test('完整工作流：授权 → 提交 → 独立审核 → 确认通过 → 新一轮保留历史', async () => {
  const f = fixture()
  let record = await createDelivery({ ...f.io(), author: 'dev', verifier: 'qa', scope: structuredClone(scope), changes: structuredClone(changes) })
  assert.equal(record.status, 'not-started')
  const approval = { id: 'a1', round: 1, scope: structuredClone(scope), changes: structuredClone(changes), decisionId: 'd1', choice: '批准本轮交付', at: 1 }
  await assert.rejects(authorizeDelivery({ ...f.io(), ...approval, actor: 'dev-session' }), /only the meeting captain/)
  await assert.rejects(authorizeDelivery({ ...f.io(), ...approval, id: 'a1x', scope: { ...scope, id: 'write' } }), /declared scope and proposed changes/)
  await assert.rejects(authorizeDelivery({ ...f.io({ grantRound: 2 }), ...approval }), /resolved user choice/)
  await assert.rejects(authorizeDelivery({ ...f.io(), ...approval, choice: '拒绝' }), /resolved user decision/)
  for (const [field, newValue, reject] of [['scope', { ...scope, id: 'other' }, /declared scope/], ['round', 2, /next not-yet-submitted/], ['decisionId', 'unknown', /resolved user decision/], ['choice', '接受', /resolved user decision/], ['at', NaN, /grant timestamp/]]) {
    let called = false
    await assert.rejects(authorizeDelivery({ ...f.io(), ...approval, [field]: newValue, decisionGrant: async () => { called = true; throw Error('bad') } }), reject)
    assert.equal(called, false)
  }
  for (const field of ['scope', 'changes', 'choice', 'id', 'decisionId', 'at', 'decisionAt', 'round']) {
    const forged = typeof approval[field] === 'number' ? -8 : 'mismatch'
    await assert.rejects(authorizeDelivery({ ...f.io(), ...approval, decisionGrant: async (r) => ({ ...await f.io().decisionGrant(r), [field]: forged }) }), /decision grant does not match/)
  }
  await assert.rejects(authorizeDelivery({ ...f.io(), ...approval, decisionGrant: async () => null }), /decision grant does not match/)
  record = await authorizeDelivery({ ...f.io(), ...approval })
  await assert.rejects(authorizeDelivery({ ...f.io(), ...approval, id: 'a2' }), /already used/)
  await assert.rejects(submitDelivery({ ...f.io(), actor: 'qa-session', changes: structuredClone(changes) }), /named active author/)
  await assert.rejects(submitDelivery({ ...f.io(), actor: 'dev-session', changes: { ...changes, commit: 'abcdef1' } }), /fresh user authorization/)
  await assert.rejects(submitDelivery({ ...f.io(), round: 2, changes: structuredClone(changes) }), /fresh user authorization/)
  f.record = await submitDelivery({ ...f.io(), actor: 'dev-session', changes: structuredClone(changes) })
  const first = f.record
  assert.equal(first.status, 'pending-verification')
  await assert.rejects(submitDelivery({ ...f.io(), actor: 'dev-session', round: 1, changes: structuredClone(changes) }), /awaits independent verification/)
  record = structuredClone(first)
  await assert.rejects(assignVerifier({ ...f.io(), round: 1, verifier: 'qa', actor: 'dev-session' }), /only the meeting captain/)
  const assigned = await assignVerifier({ ...f.io(), round: 1, verifier: 'qa' })
  assert.equal(assigned.rounds[0].assignedVerifier, 'qa', 'captain assigns the independent verifier in the stored round')
  await assert.rejects(assignVerifier({ ...f.io(), round: 1, verifier: 'dev' }), /already assigned/)
  await assert.rejects(recordVerification({ ...f.io(), actor: 'qa-session', verifier: 'qa', round: 1, status: 'passed', breakdown: [{ criterionId: 'contract', observation: 'PASS', evidence: 'file:test.log', status: 'passed' }], selfReported: true }), /independent verifier/)
  await assert.rejects(recordVerification({ ...f.io(), actor: 'qa-session', verifier: 'qa', round: 1, status: 'passed', breakdown: [] }), /every scoped/)
  const review = await recordVerification({ ...f.io(), actor: 'qa-session', verifier: 'qa', round: 1, status: 'passed', breakdown: [{ criterionId: 'contract', status: 'passed', observation: 'PASS 5', evidence: 'file:test.log' }] })
  await assert.rejects(recordVerification({ ...f.io(), actor: 'qa-session', verifier: 'qa', round: 1, status: 'failed', breakdown: [{ criterionId: 'contract', observation: 'FAIL', status: 'failed' }] }), /not open for a new review/)
  await assert.rejects(recordVerification({ ...f.io({ actor: 'qa-session' }), round: 1, verifier: 'dev', status: 'failed', breakdown: [] }), /assigned this verifier/)
  assert.equal(first.status, 'pending-verification', '仅独立评审记录不自动变通过')
  assert.equal(deliveryCanPass(first), false)
  await assert.rejects(verifyDelivery({ ...f.io({ actor: 'qa-session' }), round: 1, reportId: review.id, verifier: 'dev' }), /assigned this verifier/)
  await assert.rejects(f.confirm(review, { actor: 'dev-session', meeting: { ...meeting, nodes: meeting.nodes.map((n) => n.key === 'qa' ? { ...n, id: 'dev-session' } : n) } }), /assigned this verifier/)
  await assert.rejects(f.confirm(review, { actor: 'dev-session' }), /only the assigned verifier/)
  await assert.rejects(f.confirm(review, { grantRound: 2 }), /lost the host authorization journal/)
  const evidence = await f.confirm(review, { actor: 'qa-session' })
  assert.equal(evidence.result, 'passed')
  assert.equal(evidence.reportId, review.id)
  assert.equal(deliveryCanPass(f.record), true)
  assert.equal(f.record.rounds[0].reviews[0].breakdown[0].observation, 'PASS 5')
  assert.equal(f.record.rounds[0].status, 'passed')
  await assert.rejects(f.confirm(review), /not pending confirmation/)
  const decision2 = { id: 'd2', question: '再改一轮？', options: ['批准本轮交付'], status: 'resolved', chosen: '批准本轮交付', ts: 1 }
  record.meeting.decisions.push(decision2)
  const io2 = () => f.io({ meeting: structuredClone(record.meeting), grantRound: 2, now: () => 200 })
  f.record = record
  const c2 = { summary: '仅适配上游改名', paths: ['docs/API.md'] }
  await assert.rejects(submitDelivery({ ...io2(), actor: 'dev-session', round: 2, changes: c2 }), /fresh user authorization/)
  const next = { ...meeting, decisions: [...meeting.decisions, { id: 'd2', question: '再改一轮？', options: ['批准本轮交付', '拒绝'], status: 'resolved', chosen: '批准本轮交付', ts: 1 }] }
  const nextIo = () => f.io({ meeting: structuredClone(next), grantRound: 2, now: () => 200 })
  record = await authorizeDelivery({ ...nextIo(), id: 'a2', round: 2, scope: structuredClone(scope), changes: c2, decisionId: 'd2', choice: '批准本轮交付', at: 100 })
  await assert.rejects(submitDelivery({ ...nextIo(), actor: 'dev-session', changes: c2 }), /exact new changes/)
  await assert.rejects(submitDelivery({ ...nextIo(), actor: 'dev-session', round: 3, changes: c2 }), /exact next round/)
  f.record = await submitDelivery({ ...nextIo(), actor: 'dev-session', round: 2, changes: c2 })
  assert.equal(f.record.status, 'pending-verification')
  assert.equal(f.record.rounds.length, 2)
  assert.equal(f.record.rounds[0].witness.result, 'passed')
  assert.equal(f.record.evidence.length, 1)
  await assert.rejects(f.confirm(review, { actor: 'qa-session' }), /not pending confirmation/)
  await assert.rejects(assignVerifier({ ...nextIo(), round: 1, verifier: 'qa' }), /not the current submitted round/)
  await assert.rejects(recordVerification({ ...nextIo(), actor: 'qa-session', verifier: 'qa', round: 1, status: 'passed', breakdown: [{ criterionId: 'contract', observation: 'PASS', status: 'passed', evidence: 'file:test.log' }] }), /not the current submitted round/)
  await assert.rejects(f.closeOut(review, { actor: 'qa-session' }), /not the current submitted round/)
  await assert.rejects(authorizeDelivery({ ...nextIo(), id: 'replay', round: 3, scope: structuredClone(scope), changes: c2, decisionId: 'd2', choice: '批准本轮交付', at: 100 }), /already used/)
  assert.equal(deliveryCanPass(f.record), false)
  // Confirm a failed second round before restoring or repurposing the old completed round.
  await assignVerifier({ ...nextIo(), round: 2, verifier: 'qa' })
  const second = await recordVerification({ ...nextIo(), actor: 'qa-session', verifier: 'qa', round: 2, status: 'failed', breakdown: [{ criterionId: 'contract', observation: '改名后契约不通过', status: 'failed', evidence: 'file:test.log' }] })
  await verifyDelivery({ ...nextIo(), actor: 'qa-session', verifier: 'qa', round: 2, reportId: second.id })
  assert.equal(f.record.status, 'failed')
  assert.equal(f.record.rounds.length, 2)
  assert.equal(deliveryCanPass(f.record), false)
  await assert.rejects(cancelDelivery({ ...nextIo(), round: 1, reason: '不重试' }), /stale cancellation round/)
})

test('无证据或单条未测不得通过；失败保留报告和历史', async () => {
  const f = fixture()
  let clock = 10
  const io = ({ actor = 'captain-session', grantRound, ...extra } = {}) => ({ ...f.io({ now: () => clock++, grantRound }), actor, ...extra })
  let record = await createDelivery({ ...io(), author: 'dev', verifier: 'qa', scope: structuredClone(scope), changes: structuredClone(changes) })
  record = await authorizeDelivery({ ...io(), id: 'a1', round: 1, scope: structuredClone(scope), changes: structuredClone(changes), decisionId: 'd1', choice: '批准本轮交付', at: 1 })
  record = await submitDelivery({ ...io(), actor: 'dev-session', changes: structuredClone(changes) })
  record = await assignVerifier({ ...io(), round: 1, verifier: 'qa' })
  const bad = (round, status = 'passed') => ({ round, verifier: 'qa', status, breakdown: [{ criterionId: 'contract', status: 'passed', observation: 'PASS 5', evidence: 'file:test.log' }] })
  await assert.rejects(recordVerification({ ...io({ actor: 'qa-session' }), ...bad(1), breakdown: [{ criterionId: 'contract', status: 'passed', observation: 'PASS 5' }] }), /observed and cited/)
  await assert.rejects(recordVerification({ ...io({ actor: 'qa-session' }), ...bad(1), breakdown: [{ criterionId: 'contract', status: 'passed', observation: 'FAIL 5', evidence: 'file:test.log' }] }), /missed passed evidence/)
  await assert.rejects(recordVerification({ ...io({ actor: 'qa-session' }), ...bad(1), breakdown: [{ criterionId: 'other', status: 'passed', observation: 'PASS 5', evidence: 'file:test.log' }] }), /each criterion once/)
  await assert.rejects(recordVerification({ ...io({ actor: 'qa-session' }), ...bad(1), breakdown: [{ criterionId: 'contract', status: 'untested', observation: '未测' }] }), /observed and cited/)
  await assert.rejects(recordVerification({ ...io({ actor: 'qa-session' }), ...bad(1), status: 'failed', breakdown: [] }), /every scoped/)
  const report = await recordVerification({ ...io({ actor: 'qa-session' }), ...bad(1, 'failed'), breakdown: [{ criterionId: 'contract', status: 'failed', observation: '只引用了作者自报，FAIL', evidence: 'file:test.log' }] })
  assert.equal(record.status, 'pending-verification', 'failure is effective only after verifier confirmation')
  const evidence = await verifyDelivery({ ...io({ actor: 'qa-session', grantRound: 1 }), round: 1, verifier: 'qa', reportId: report.id })
  assert.equal(evidence.result, 'failed')
  assert.equal(f.record.status, 'failed')
  assert.equal(f.record.rounds[0].reviews.length, 1)
  record = f.record
  assert.equal(deliveryCanPass(record), false)
})

test('真实 meeting.json 持久化、并发读取均保留历史', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-delivery-'))
  try {
    await writeMeeting(dir, meeting)
    const lock = await readMeeting(dir, 'delivery')
    const current = fixture().io({ meeting: lock })
    const { readRecord, writeRecord, now, readJournal, writeJournal, stateRoot, ...base } = current
    base.stateRoot = dir
    base.now = undefined
    await createDelivery({ ...base, author: 'dev', verifier: 'qa', scope: structuredClone(scope), changes: structuredClone(changes) })
    await authorizeDelivery({ ...base, id: 'a1', round: 1, scope: structuredClone(scope), changes: structuredClone(changes), decisionId: 'd1', choice: '批准本轮交付', at: 1 })
    await submitDelivery({ ...base, actor: 'dev-session', changes: structuredClone(changes) })
    await assignVerifier({ ...base, round: 1, verifier: 'qa' })
    const writes = await Promise.all([
      recordVerification({ ...base, actor: 'qa-session', verifier: 'qa', round: 1, status: 'failed', breakdown: [{ criterionId: 'contract', status: 'failed', observation: '未通过 FAIL' }] }),
      submitDelivery({ ...base, actor: 'dev-session', changes: structuredClone(changes) }),
    ].map((p) => p.catch((e) => e)))
    assert.equal(writes.filter((r) => r instanceof Error).length, 1)
    const disk = await readDelivery(dir, 'delivery')
    assert.equal(disk?.submissions.length, 1)
    assert.equal(disk?.rounds.length, 1)
    assert.equal(disk?.status, 'pending-verification')
    assert.equal(JSON.parse(await readFile(join(dir, 'delivery', 'delivery.json'), 'utf8')).schemaVersion, 1)
    assert.equal(disk.seq, 5)
    assert.deepEqual((await readdir(join(dir, 'delivery'))).sort(), ['delivery-journal.json', 'delivery.json', 'meeting.json'])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('取消保留未通过语义，损坏文件不覆盖', async () => {
  const f = fixture()
  await f.start()
  const report = await f.review('failed', 'FAIL 1')
  await assert.rejects(cancelDelivery({ ...f.io(), reason: '', round: 1 }), /cancellation reason/)
  const cancelled = await cancelDelivery({ ...f.io(), round: 1, reason: '用户取消' })
  assert.equal(cancelled.status, 'cancelled')
  assert.equal(deliveryCanPass(cancelled), false)
  await assert.rejects(f.confirm(report), /not pending confirmation/)
  await assert.rejects(f.closeOut(report), /not open for out-of-scope closure/)
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-delivery-corrupt-'))
  try {
    await writeMeeting(dir, meeting)
    await mkdir(join(dir, 'delivery'), { recursive: true })
    await writeFile(join(dir, 'delivery', 'delivery.json'), '{bad')
    await assert.rejects(readDelivery(dir, 'delivery'), /corrupt/)
    const disk = { ...f.io(), stateRoot: dir, readRecord: undefined, writeRecord: undefined, now: undefined }
    await assert.rejects(authorizeDelivery(disk), /corrupt/)
    assert.equal(await readFile(join(dir, 'delivery', 'delivery.json'), 'utf8'), '{bad')
    await writeFile(join(dir, 'delivery', 'delivery.json'), JSON.stringify({ ...f.record, schemaVersion: 2 }))
    await assert.rejects(readDelivery(dir, 'delivery'), /unsupported/)
    await assert.rejects(assignVerifier(disk), /unsupported/)
    assert.equal(JSON.parse(await readFile(join(dir, 'delivery', 'delivery.json'), 'utf8')).schemaVersion, 2)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test('范围外验证有独立报告并要求显式收尾，不吞掉作者升级', async () => {
  const f = fixture()
  await f.start()
  await assert.rejects(recordOutOfScope({ ...f.io({ actor: 'qa-session' }), round: 1, verifier: 'qa', reportId: 'no-report' }), /independent out-of-scope/)
  await assert.rejects(recordOutOfScope({ ...f.io({ actor: 'dev-session' }), round: 1, verifier: 'dev', reportId: 'no-report' }), /no independent out-of-scope/)
  await assert.rejects(verifyDelivery({ ...f.io({ actor: 'qa-session' }), round: 1, verifier: 'qa', reportId: 'no-report' }), /no independent review/)
  await assert.rejects(recordOutOfScope({ ...f.io({ actor: 'qa-session' }), round: 1, verifier: 'qa', reportId: 'no-report' }), /independent out-of-scope/)
  const report = await f.review('out-of-scope')
  await assert.rejects(f.confirm(report), /no independent review/)
  await assert.rejects(recordOutOfScope({ ...f.io({ actor: 'qa-session' }), round: 1, verifier: 'qa', reportId: 'other' }), /no independent out-of-scope/)
  assert.equal(f.record.status, 'pending-verification', 'out-of-scope stays advisory until closing')
  await assert.rejects(f.closeOut(report, { actor: 'dev-session' }), /assigned this verifier/)
  await assert.rejects(f.closeOut(report, { actor: 'qa-session', verifier: 'dev' }), /assigned this verifier/)
  await assert.rejects(f.confirm(report), /no independent review/)
  const closed = await f.closeOut(report)
  assert.equal(closed.id, report.id)
  assert.equal(f.record.rounds[0].status, 'out-of-scope')
  assert.equal(f.record.rounds[0].reviews[0].status, 'out-of-scope')
  assert.equal(f.record.rounds[0].witness, undefined, 'scope change is not a failed pass witness')
  assert.equal(f.record.authorizations.at(-1).round, 1, 'author cannot reuse the old scope approval in a new round')
  assert.equal(deliveryCanPass(f.record), false)
  await assert.rejects(f.closeOut(report), /not open for out-of-scope closure/)
  await assert.rejects(f.confirm(report), /not pending confirmation/)
})

test('在内存测试适配器中拒绝变更记录、旧决策、旧报告、篡改证据、串轮重放和重复提交', async () => {
  const f = fixture()
  await f.start()
  const report = await f.review('passed')
  await f.confirm(report)
  for (const change of [
    (x) => { x.status = 'pending-verification'; x.rounds[0].status = 'pending-verification' },
    (x) => { x.rounds[0].witness.observedAt++ },
    (x) => { x.rounds[0].reviews[0].status = 'failed' },
    (x) => { for (const s of x.scopeHistory) s.scope.criteria[0].check.pattern = '^FAIL' },
    (x) => { x.reviews.pop() },
    (x) => { x.rounds[0].reviews[0].breakdown[0].observation = 'FAIL' },
  ]) {
    const copy = structuredClone(f.record)
    change(copy)
    assert.equal(deliveryCanPass(copy), false)
  }
  assert.equal(deliveryCanPass(f.record), true, 'witnessed review and scope receipt verify in memory')
  assert.equal(deliveryCanPass({ ...f.record, status: 'cancelled' }), false)
  const oldPromise = f.confirm(report)
  await assert.rejects(oldPromise, /not pending confirmation/)
  const verified = await f.closeOut(report)
  assert.equal(verified.status, 'passed')
  assert.equal(f.record.status, 'passed')
})

test('批准被撤销后同一 decision 不能在新一轮重放；节点身份更新拒绝旧 assignment', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-delivery-grant-'))
  try {
    await writeMeeting(dir, { ...meeting, decisions: [{ ...meeting.decisions[0], id: 'd1' }] })
    const root = await readMeeting(dir, 'delivery')
    let tick = 10
    const live = (extra = {}) => {
      const adapter = fixture().io({ meeting: structuredClone(root), stateRoot: dir, grantRound: 1, decisionGrant: undefined })
      delete adapter.readRecord
      delete adapter.writeRecord
      delete adapter.now
      delete adapter.readJournal
      delete adapter.writeJournal
      adapter.decisionGrant = fixture().io({ meeting: structuredClone(root), grantRound: 1 }).decisionGrant
      return { ...adapter, ...extra }
    }
    const id = (key) => key
    const grant = await live().decisionGrant({ id: id('a1'), round: 1, decisionId: 'd1', choice: '批准本轮交付', scope, changes, at: 3 })
    const b = { ...live(), decisionGrant: async () => structuredClone(grant) }
    await createDelivery({ ...b, author: 'dev', verifier: 'qa', scope: structuredClone(scope), changes: structuredClone(changes) })
    await authorizeDelivery({ ...b, id: 'a1', round: 1, scope: structuredClone(scope), changes: structuredClone(changes), decisionId: 'd1', choice: '批准本轮交付', at: 3 })
    await cancelDelivery({ ...b, reason: '先不交付' })
    const retry = await live().decisionGrant({ id: id('a2'), round: 1, decisionId: 'd1', choice: '批准本轮交付', scope, changes, at: 3 })
    await assert.rejects(authorizeDelivery({ ...live(), id: id('a2'), round: 1, scope: structuredClone(scope), changes: structuredClone(changes), decisionId: 'd1', choice: '批准本轮交付', at: 3, decisionGrant: async () => retry }), /already used|authenticated host journal/)
  } finally { await rm(dir, { recursive: true, force: true }) }
})
