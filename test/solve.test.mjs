// Run without an installed DSH runtime: node --test test/solve.test.mjs
import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createHash } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PureSolveEngine, SolveError, compactStatus, createSolveEngine, SOLVE_SCHEMA_VERSION } from '../src/solve.ts'

const a = (key, model = 'same', provider = 'same') => ({ key, provider, model })
const judge = (key = 'reviewer') => a(key, 'judge-model', 'other-provider')
const questionCriteria = [{ id: 'question', text: '题目可独立求解', verify: 'check' }]
const rules = (extra = {}) => ({
  question: '从 x+y=7、xy=10 求 x', criteria: questionCriteria,
  constraints: [{ id: 'c', text: '只依据公开材料' }], materials: [{ id: 'm', text: 'x+y=7\nxy=10', public: true }], ...extra,
})
const rubric = (withCheck = true) => [{ id: 'r', criterionId: 'question', text: '核对所答结果', weight: 2,
  ...(withCheck ? { check: { description: '答案符合题目明确要求', minScore: 2 } } : {}),
}]
const evidence = [{ id: 'math', text: '题面中的乘积', source: { materialId: 'm', quote: 'xy=10', line: 2 } }]
const evaluatorEvidence = [{ id: 'etrace', text: '独立核对题面', source: { materialId: 'm', quote: 'xy=10', line: 2 } }]
function verify(version = 'check') {
  return info => ({
    id: info.checker.id, version: info.checker.version, text: info.checker.text, author: info.checker.author,
    subject: info.checker.subject, run: input => {
      assert.equal(typeof input, 'string')
      if (version === 'bad') return { status: 'fail', detail: 'counterexample observed' }
      if (version === 'unknown') return 'checker result needs proof'
      return { status: input === '2' ? 'pass' : input.includes('2') ? 'fail' : 'unknown',
        detail: `核对评分版本 ${version}；实际输出去标识`, observed: true, reproduced: true }
    },
  })
}
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex') }
async function rejects(promise, code) {
  await assert.rejects(promise, cause => cause instanceof SolveError && (typeof code === 'string' ? cause.code === code : code.test(cause.code)))
}
async function fixture(extra = {}) {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-solve-'))
  const runtime = { workspace, meetingId: 'meeting-a', stateDir: 'state', now: () => 42, ...extra }
  const engine = createSolveEngine(runtime)
  return { workspace, runtime, engine, path: join(workspace, 'state', 'meeting-a', 'solve.json'),
    reopen: (runtimeOverride = {}) => new PureSolveEngine({ workspace, meetingId: runtime.meetingId, stateDir: runtime.stateDir, ...runtimeOverride }),
    done: () => rm(workspace, { recursive: true, force: true }) }
}
const checker = (withCheck = true) => ({ id: 'checker-one', version: 'v1', text: '核对明确结果', author: judge('separate-checker'),
  subject: 'answer', ...(withCheck ? { run: (input) => input === '2' ? { status: 'pass', detail: '题面可解', observed: true, reproduced: true }
    : { status: 'fail', detail: '不符合要求', observed: true, reproduced: true } } : {}),
})
async function stage(engine, { slots = ['one'], withCheck = true, seal = true, lock = true } = {}) {
  await engine.defineRules(rules({ criteria: withCheck ? questionCriteria : [{ id: 'question', text: '可证明确有解', verify: 'evidence' }] }))
  await engine.claimRound({ number: 1 })
  if (seal) for (const [i, slot] of slots.entries()) {
    await engine.submitAnswer({ round: 1, slot, output: '2', evidence: [{ id: `e-${slot}`, text: `answer ${i}`, ...evidence[0] }], author: a(`author-${slot}`, `model-${i}`) })
  } else await Promise.all(slots.map((slot, i) => engine.submitAnswer({ round: 1, slot, output: '2', evidence: [{ id: `e-${slot}`, text: `answer ${i}`, ...evidence[0] }],
    author: a(`author-${slot}`, `model-${i}`) })))
  if (seal) await engine.sealRound(1)
  if (seal && lock) await engine.lockEvaluation({ round: 1, rubric: rubric(withCheck), evaluator: judge(), checker: checker(withCheck) })
}

test('rules/answers are immutable once frozen, and a replay cannot overwrite or append a lock in that slot', async () => {
  const f = await fixture(); try {
    await f.engine.defineRules(rules())
    await f.engine.claimRound({ number: 1 })
    await rejects(f.engine.defineRules(rules()), 'RULES_ALREADY_LOCKED')
    await rejects(f.engine.defineRules({ ...rules(), question: 'modified' }), 'RULES_ALREADY_LOCKED')
    const input = { round: 1, slot: 'a', output: '2', author: a('a'), evidence }
    const initial = await f.engine.submitAnswer(input)
    await rejects(f.engine.submitAnswer({ ...input, output: '5' }), 'SLOT_ALREADY_SUBMITTED')
    await rejects(f.engine.submitAnswer({ ...input, author: undefined }), 'SLOT_ALREADY_SUBMITTED')
    await rejects(f.engine.execute('submit', { ...input, slot: 'bad', author: undefined }), 'INVALID_AUTHOR')
    assert.deepEqual((await f.engine.getState()).answers['1:a'][0].output, '2')
    await f.engine.submit(input)
    assert.deepEqual((await f.engine.getState()).answers, initial.answers)
    assert.deepEqual((await f.engine.getState()).budget, initial.budget)
    await f.engine.sealRound(1)
    const frozen = await f.engine.getState()
    await f.engine.sealRound(1)
    assert.deepEqual((await f.engine.getState()).rounds, frozen.rounds)
    await rejects(f.engine.submitAnswer({ round: 1, slot: 'a', output: '5', author: a('a') }), 'ROUND_SEALED')
    await rejects(f.engine.submitAnswer({ round: 1, slot: 'b', output: '5', author: a('b') }), 'ROUND_SEALED')
    await f.engine.claimRound({ number: 2 }); await f.engine.submitAnswer({ round: 2, slot: 'a', output: '5', author: a('a') })
    assert.equal((await f.engine.getState()).answers['1:a'][0].output, '2')
    assert.equal((await f.engine.getState()).answers['2:a'][0].output, '5')
    await rejects(f.engine.submitAnswer({ round: 1, slot: 'c', output: 'late', author: a('c') }), 'ROUND_SEALED')
  } finally { await f.done() }
})

test('public solve packet contains no answers/verdicts; the host binds an independent checker by exact lock identity', async () => {
  const f = await fixture(); try {
    await stage(f.engine, { lock: false, seal: false, slots: ['one', 'two'] })
    assert.equal((await f.engine.sealRound(1)).rounds[0].seal.hashes.two.length, 64)
    const s = await f.engine.getState()
    const harness = f.reopen({ bindCheck: verify() })
    await harness.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })
    const st = await harness.getState()
    const a1 = st.answers['1:one'][0], a2 = st.answers['1:two'][0]
    const { packetSha256: hash1, ...p1 } = a1.authorPacket
    const { packetSha256: hash2, ...p2 } = a2.authorPacket
    assert.equal(hash1, digest(p1)); assert.equal(hash2, digest(p2)); assert.notEqual(hash1, hash2)
    assert.deepEqual(p1.publicTask, p2.publicTask)
    const packet = JSON.stringify(a1.authorPacket)
    assert.doesNotMatch(packet, /author-one|reviewer|pre-check|未锁定|checker-one|rubric|authorization/)
    assert.equal(a1.output, s.answers['1:one'][0].output)
    // No rules or verdict change from constructing a host binding.
    assert.deepEqual(st.rules, s.rules); assert.deepEqual(st.evaluations, s.evaluations)
    assert.equal(st.evaluators.length, 1); assert.equal(st.evaluators[0].rubricHash, st.evaluators[0].rubricHash)
    const other = f.reopen({ checkers: { 'not-the-lock-hash': verify()(st.evaluators[0]) } })
    await rejects(other.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'other' }), 'MISSING_CHECKER')
  } finally { await f.done() }
})

test('a pure check can return unknown/error/unverified without becoming a recommendation', async () => {
  for (const [i, verdict] of [
    { status: 'unknown', detail: '证据不足', observed: false, reproduced: false },
    { status: 'error', detail: '校验出错', observed: true, reproduced: true },
    { status: 'pass', detail: '尚未实际复现', observed: false, reproduced: true },
    { status: 'pass', detail: '未观察到', observed: true, reproduced: false },
  ].entries()) {
    const f = await fixture(); try {
      await stage(f.engine, { lock: false })
      await f.engine.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })
      const actual = f.reopen({ bindCheck: info => ({ id: info.checker.id, version: info.checker.version, text: info.checker.text,
        author: info.checker.author, subject: info.checker.subject, run: () => verdict }) })
      const state = await actual.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: `run-${i}` })
      assert.equal(state.evaluations[0].checks[0].status, verdict.status)
      assert.equal(state.evaluations[0].checks[0].observed, verdict.observed)
      assert.equal((await actual.getResolution(1)).state, 'unresolved')
      await rejects(actual.resolve({ round: 1, slot: 'one', reason: 'promote unknown' }), 'UNSUPPORTED_RECOMMENDATION')
    } finally { await f.done() }
  }
})

test('a verified check needs a nonempty per-answer run reference, and a caller callback cannot spoof metadata after lock', async () => {
  const f = await fixture(); try {
    await stage(f.engine, { lock: false })
    await f.engine.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })
    const harness = f.reopen({ bindCheck: verify() })
    await rejects(harness.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge() }), 'INVALID_INPUT')
    await rejects(harness.recordEvaluation({ round: 1, slot: 'one', evaluationId: 2 }), 'INVALID_RUBRIC')
    await rejects(f.reopen({ bindCheck: verify() }).recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: '/other/path' }), 'INVALID_INPUT')
    await rejects(f.reopen({ bindCheck: info => ({ ...verify()(info), version: 'v2' }) }).recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'x' }), 'INTEGRITY')
    await rejects(f.reopen({ bindCheck: info => ({ ...verify()(info), run: async () => '2' }) }).recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'x' }), 'INVALID_CHECKER')
    await harness.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'rerun-1' })
    await harness.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'rerun-1' })
    const st = await harness.getState()
    assert.equal(st.evaluations.length, 1)
    assert.equal(st.evaluations[0].fingerprint, st.evaluations[0].h.fingerprint)
    void 0
    assert.deepEqual((await harness.getResolution(1)).recommended.evidence.sort(), ['check:r', 'e-one'])
    assert.equal((await harness.getResolution(1)).recommended.answerHash, (await harness.getState()).rounds[0].seal.hashes.one)
    assert.equal((await harness.getResolution(1)).recommended.evaluationHash, st.evaluations[0].hash)
  } finally { await f.done() }
})

test('an audit challenge targets one answer; even a passing vote for another cannot select it or change any verdict', async () => {
  const f = await fixture(); try {
    await stage(f.engine, { slots: ['one', 'two', 'three'], lock: false })
    await f.engine.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })
    const harness = f.reopen({ bindCheck: verify() })
    for (const slot of ['one', 'two', 'three']) await harness.recordEvaluation({ round: 1, slot, evaluationId: 1, evaluator: judge(), runId: `rerun-${slot}` })
    assert.equal((await harness.getResolution(1)).state, 'unresolved', 'three passing answers are a choice, not a majority vote')
    await harness.resolve({ round: 1, slot: 'one', evaluator: judge(), reason: 'explicit captain recorded first claim for audit test' })
    await rejects(harness.audit({ round: 1, slot: 'one', challenges: [{ kind: 'counterexample', text: '反例', evidence }], evaluator: a('author-one', 'model-0') }), 'CONFLICT_OF_INTEREST')
    await rejects(harness.audit({ round: 1, slot: 'two', challenges: [{ kind: 'dispute', text: '跨slot引用的反例', evidence, challengeId: 41 }] }), 'UNKNOWN_CHALLENGE')
    await rejects(harness.audit({ round: 1, slot: 'two', disposition: 'withdraw', reason: '无目标', challenges: [{ kind: 'dispute', text: '错误归属', evidence }] }), 'INVALID_AUDIT')
    await rejects(harness.audit({ round: 1, slot: 'three', disposition: 'unverified', challenges: [] }), 'MISSING_EVIDENCE')
    await rejects(harness.audit({ round: 1, slot: 'one', challenges: [{ kind: 'counterexample', text: '假引文', evidence: [{ id: 'fake', text: 'no', source: { materialId: 'm', quote: 'made-up' } }] }] }), 'INVALID_EVIDENCE')
    const before = await harness.getState()
    await harness.audit({ round: 1, slot: 'one', challenges: [{ kind: 'counterexample', text: '存在反驳题面特定答案的观测', evidence }] })
    const audited = await harness.getState()
    const p = await harness.getResolution(1)
    assert.equal(p.state, 'unresolved'); assert.equal(audited.resolution.state, 'unresolved')
    assert.equal(p.unresolved[0].slot, 'one'); assert.equal(p.unresolved[0].challengeId, audited.audits[0].challenges[0].id)
    assert.deepEqual(audited.evaluations, before.evaluations)
    await rejects(harness.resolve({ round: 1, slot: 'two', evaluator: judge(), reason: '多数票另选' }), 'UNSUPPORTED_RECOMMENDATION')
    await rejects(harness.resolve({ round: 1, reason: '无证据偏好' }), 'UNSUPPORTED_RECOMMENDATION')
    // A later truthful but unrelated evaluation does not erase the conflict:
    // if a checker still passes, the latest event is an unresolved audit.
    await harness.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'rerun-after-audit' })
    assert.equal((await harness.getResolution(1)).state, 'unresolved', 'evaluation cannot silently resolve an independent audit')
    const review = await harness.getState()
    assert.equal(review.resolution.state, 'unresolved')
  } finally { await f.done() }
})

test('a new independent post-seal evaluation can supersede a stale verdict and restore the evidence candidate', async () => {
  const f = await fixture(); try {
    await stage(f.engine, { lock: false })
    await f.engine.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge('before'), checker: checker() })
    await f.reopen({ bindCheck: verify() }).recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge('before'), runId: 'first-run' })
    const stale = f.reopen({ bindCheck: verify('bad') })
    await stale.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge('after'), checker: checker() })
    await stale.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge('after'), runId: 'old-judge-run' })
    assert.equal((await stale.getResolution(1)).state, 'unresolved')
    await stale.resolve({ round: 1, evaluator: judge('after'), reason: '必须保留仍有争议的旧结果' })
    const revised = f.reopen({ bindCheck: verify('new') })
    await revised.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge('review'), runId: 'review-run' })
    assert.equal((await revised.getResolution(1)).state, 'recommended', 'a fresh immutable record supports the recommendation')
    assert.equal((await revised.getState()).resolution.state, 'unresolved', 'until the independent review is explicitly recorded')
    await revised.resolve({ round: 1, slot: 'one', evaluator: judge('review'), reason: '独立复核确认材料未变、题面前提成立' })
    assert.equal((await revised.getState()).resolution.state, 'recommended')
    assert.equal((await revised.getState()).evaluations.length, 3, 'all previous scores retained')
  } finally { await f.done() }
})

test('withdrawing a challenge keeps its old record; restoring requires an independent re-review', async () => {
  const f = await fixture(); try {
    const harness = f.reopen({ bindCheck: verify() }); await stage(harness)
    await harness.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'first-run' })
    await harness.resolve({ round: 1, slot: 'one', reason: '初始证据通过' })
    await harness.audit({ round: 1, slot: 'one', challenges: [{ kind: 'dispute', text: '检查遗漏情形', evidence }] })
    const c = (await harness.getState()).audits[0].challenges[0].id
    assert.equal((await harness.getResolution(1)).unresolved[0].challengeId, c)
    await rejects(harness.resolve({ round: 1, slot: 'one', evaluator: judge(), reason: '无独立复核撤回' }), 'INDEPENDENT_REVIEW_REQUIRED')
    await rejects(harness.resolve({ round: 1, slot: 'one', reason: '主持人跳过复核' }), 'INDEPENDENT_REVIEW_REQUIRED')
    await rejects(harness.resolve({ round: 1, slot: 'one', evaluator: judge(), authority: 'user', decisionRef: 'no-card', reason: '用户未签发' }), 'MISSING_AUTHORITY')
    const held = await harness.resolve({ round: 1, slot: 'one', evaluator: judge(), reason: '待审计撤回' })
    assert.equal(held.resolution.state, 'unresolved')
    await harness.audit({ round: 1, slot: 'one', disposition: 'withdraw', reason: '审计方撤回错误争议',
      challenges: [{ kind: 'dispute', challengeId: c, text: '撤回原争议', evidence }] })
    assert.equal((await harness.getResolution(1)).state, 'recommended')
    assert.equal((await harness.getState()).resolution.state, 'unresolved', 'withdrawal alone does not settle the saved result')
    await harness.resolve({ round: 1, slot: 'one', evaluator: judge(), reason: '独立复核确认撤回成立' })
    assert.equal((await harness.getState()).resolution.state, 'recommended')
    assert.equal((await harness.getState()).resolutions.length, 3)
  } finally { await f.done() }
})

test('multiple valid options are unresolved; an evidence criterion needs a traced evaluator, not a statement or model self-report', async () => {
  const f = await fixture(); try {
    await rejects(f.engine.defineRules({ ...rules(), criteria: [] }), 'INVALID_RULES')
    await rejects(f.engine.defineRules(rules({ materials: [{ id: 'm', text: 'secret', public: false }] })), 'PRIVATE_MATERIAL')
    await stage(f.engine, { slots: ['one', 'two'], lock: false })
    await f.engine.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })
    const h = f.reopen({ bindCheck: verify() })
    for (const slot of ['one', 'two']) await h.recordEvaluation({ round: 1, slot, evaluationId: 1, evaluator: judge(), runId: `rerun-${slot}` })
    assert.equal((await h.getResolution(1)).state, 'unresolved')
    assert.match((await h.getResolution(1)).reason, /Multiple/)
    const aux = await fixture(); try {
      await stage(aux.engine, { withCheck: false, lock: false })
      await aux.engine.lockEvaluation({ round: 1, rubric: rubric(false), evaluator: judge(), checker: checker(false) })
      const reviewed = aux.reopen({ bindCheck: info => ({ id: info.checker.id, version: info.checker.version, text: info.checker.text,
        author: info.checker.author, subject: info.checker.subject }) })
      await reviewed.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), results: [{ criterionId: 'question', met: true, score: 2 }] })
      // A passing result text alone is insufficient; need evaluator trace.
      assert.equal((await reviewed.getResolution(1)).state, 'unresolved')
      await reviewed.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), text: '论证链：两者和为7', evidence: evaluatorEvidence, results: [{ criterionId: 'question', met: true, score: 2 }] })
      assert.equal((await reviewed.getResolution(1)).recommended.slot, 'one')
      await reviewed.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), text: '有未知项', evidence: evaluatorEvidence, results: [{ criterionId: 'question', met: true, unknown: true }] })
      assert.equal((await reviewed.getResolution(1)).state, 'unresolved')
    } finally { await aux.done() }
  } finally { await f.done() }
})

test('answer authors cannot grade their own answer or a shared-route checker; roles remain independently recorded', async () => {
  const f = await fixture(); try {
    await stage(f.engine, { lock: false, seal: false, slots: ['one', 'other'] })
    await f.engine.sealRound(1)
    await f.engine.claimRound({ number: 2 })
    await f.engine.submitAnswer({ round: 2, slot: 'other', output: '2', author: a('other', 'm', 'p'), evidence })
    await f.engine.sealRound(1); await f.engine.sealRound(2)
    await rejects(f.engine.lockEvaluation({ round: 2, evaluator: a('author-one'), rubric: rubric(), checker: checker() }), 'CONFLICT_OF_INTEREST')
    await rejects(f.engine.lockEvaluation({ round: 2, evaluator: judge(), rubric: rubric(), checker: { ...checker(), author: a('other') } }), 'CONFLICT_OF_INTEREST')
    await rejects(f.engine.lockEvaluation({ round: 2, evaluator: judge(), rubric: rubric(), checker: { ...checker(), author: a('r', 'm', 'p') } }), 'CONFLICT_OF_INTEREST')
    await rejects(f.engine.lockEvaluation({ round: 2, rubric: rubric(), checker: checker() }), 'INVALID_AUTHOR')
    await rejects(f.engine.lockEvaluation({ round: 2, evaluator: judge(), rubric: rubric(), checker: { ...checker(), subject: 'question' } }), 'INVALID_RUBRIC')
    await f.engine.lockEvaluation({ round: 2, evaluator: judge(), rubric: rubric(), checker: checker() })
    await rejects(f.engine.recordEvaluation({ round: 2, slot: 'other', evaluationId: 1, evaluator: a('other'), runId: 'x' }), 'CONFLICT_OF_INTEREST')
  } finally { await f.done() }
})

test('JSON actions persist only to solve.json, serialize competing outputs, and never record a model-claimed user verdict', async () => {
  const f = await fixture(); try {
    assert.equal((await f.engine.execute('define-rules', rules())).ok, true)
    assert.equal((await f.engine.execute('define-rules', rules())).code, 'RULES_ALREADY_LOCKED')
    assert.equal((await f.engine.execute('claim-round', { number: 1 })).ok, true)
    const writes = await Promise.all(['first', 'second'].map(output => f.engine.execute('submit', { round: 1, slot: 'one', output, author: a(output) })))
    assert.equal(writes.filter(x => x.ok).length, 1)
    assert.equal(writes.filter(x => x.code === 'SLOT_ALREADY_SUBMITTED').length, 1)
    assert.equal((await f.engine.execute('seal-round', { round: 1 })).ok, true)
    assert.equal((await f.engine.execute('lock-evaluation', { round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })).code, 'MISSING_CHECKER')
    assert.equal((await f.engine.execute('resolve', { round: 1, authority: 'user', reason: 'self claim' })).code, 'MISSING_AUTHORITY')
    const saved = JSON.parse(await readFile(f.path, 'utf8'))
    assert.equal(saved.schemaVersion, SOLVE_SCHEMA_VERSION)
    assert.equal(saved.rules.hash, digest(Object.fromEntries(Object.entries(saved.rules).filter(([k]) => k !== 'hash' && k !== 'lockedAt'))))
    assert.ok(saved.answers['1:one'][0].authorPacket.publicTask)
    assert.ok(!JSON.stringify(saved).includes('=>'), 'no callback code is persisted')
    const status = await f.engine.execute('status')
    assert.equal(status.ok, true)
    assert.ok(status.nextSteps.length > 0)
    assert.ok(!JSON.stringify(status.summary).includes('first'))
    assert.ok(saved.budget.authorInputChars > 0)
  } finally { await f.done() }
})

test('tampering with seals, packets, rubric mirror or corrupt JSON is rejected and never repaired by a later write', async () => {
  const f = await fixture(); try {
    await stage(f.engine)
    const original = await readFile(f.path, 'utf8')
    const originalState = JSON.parse(original)
    for (const [name, mutate] of [
      ['answer', s => s.answers['1:one'][0].output = '5'],
      ['round', s => s.rounds[0].seal.hashes.one = '0'.repeat(64)],
      ['packet', s => s.answers['1:one'][0].authorPacket.publicTask.question = 'different'],
      ['rules', s => s.rules.question = 'different'],
      ['checker', s => s.evaluators[0].checker.version = 'v2'],
    ]) {
      const clone = structuredClone(originalState); mutate(clone)
      await writeFile(f.path, JSON.stringify(clone))
      await rejects(f.engine.getState(), 'INTEGRITY')
      await rejects(f.engine.defineRules(rules()), 'INTEGRITY')
      assert.deepEqual(JSON.parse(await readFile(f.path, 'utf8')), clone, `${name} evidence must stay untouched on refusal`)
    }
    await f.engine.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'rerun-1' })
    const evaluated = JSON.parse(await readFile(f.path, 'utf8'))
    const e = evaluated.evaluations[0]
    e.results = [{ criterionId: 'question', met: true }]
    await writeFile(f.path, JSON.stringify(evaluated))
    await rejects(f.engine.getState(), 'INTEGRITY')
    await writeFile(f.path, '{broken JSON')
    await rejects(f.engine.getState(), 'INTEGRITY')
    assert.equal(await readFile(f.path, 'utf8'), '{broken JSON')
  } finally { await f.done() }
})

test('restart rereads traceable evidence without saving callbacks; a future independent review can produce a new verdict', async () => {
  const f = await fixture(); try {
    await stage(f.engine, { lock: false })
    const sealed = await f.engine.getState()
    const runtime = f.reopen({ bindCheck: () => undefined })
    await rejects(runtime.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() }), 'MISSING_CHECKER')
    assert.equal((await runtime.getState()).evaluators.length, 0)
    const { run: _notSerializable, ...pending } = checker()
    await runtime.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: pending })
    assert.equal((await runtime.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })).evaluators.length, 1)
    const h = f.reopen({ bindCheck: verify() })
    await h.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'after-restart' })
    assert.equal((await h.getResolution(1)).recommended.slot, 'one')
    const after = await h.getState()
    assert.equal(after.evaluations.length, 1)
    const raw = await readFile(f.path, 'utf8'); assert.ok(!raw.includes('=>'))
    const readOnly = f.reopen({ bindCheck: () => undefined })
    assert.equal((await readOnly.getState()).evaluations.length, 1)
    assert.equal((await readOnly.getResolution(1)).state, 'unresolved', 'restart has no checker guarantee until re-bound and reviewed')
  } finally { await f.done() }
})

test('real user authority needs host verification; a captain recommendation never impersonates the user', async () => {
  const f = await fixture({ verifyAuthority: async ref => ref === 'decision-card-7' }); try {
    await f.engine.defineRules(rules({ decisionRef: 'decision-card-7' })); await f.engine.claimRound({ number: 1 })
    await f.engine.submitAnswer({ round: 1, slot: 'one', output: '2', author: a('author-one'), evidence: evidence.map((e, i) => ({ ...e, id: `u${i}` })) })
    await f.engine.sealRound(1)
    const check = f.reopen({ bindCheck: verify() })
    await check.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() })
    await check.recordEvaluation({ round: 1, slot: 'one', evaluationId: 1, evaluator: judge(), runId: 'run-for-real-decision' })
    await rejects(f.engine.giveAuthority({ round: 1, authority: 'user', decisionRef: 'tool-fabricated' }), 'MISSING_AUTHORITY')
    const c = await f.engine.resolve({ round: 1, authority: 'user', decisionRef: 'tool-fabricated', reason: '仅建议，不改写真实用户裁决' })
    assert.equal(c.resolution.authority, 'captain'); assert.equal(c.resolution.userDecision, undefined)
    const u = await f.engine.giveAuthority({ round: 1, authority: 'user', decisionRef: 'decision-card-7' })
    assert.equal(u.resolution.authority, 'user')
    assert.deepEqual(u.resolution.userDecision, { decisionRef: 'decision-card-7' })
    await rejects(f.engine.execute('resolve', { round: 1, authority: 'user', decisionRef: 'decision-card-7', reason: '冒充用户' }), 'MISSING_AUTHORITY')
    assert.equal((await f.engine.getState()).resolution.authority, 'user')
  } finally { await f.done() }
})

test('finite local stop limits ledger operations and is explicitly re-armable; there are no actual provider cost claims', async () => {
  let time = 100
  const f = await fixture({ now: () => time }); try {
    await f.engine.setBudget({ maxCalls: 2, maxInputChars: 5000 })
    await f.engine.defineRules(rules()); await f.engine.claimRound({ number: 1 }); await f.engine.sealRound(1)
    await rejects(f.engine.claimRound({ number: 2 }), 'BUDGET_EXHAUSTED')
    await f.engine.setBudget({ maxCalls: 4, maxElapsedMs: 100 })
    await f.engine.sealRound(1)
    assert.equal((await f.engine.getState()).budget.calls, 3)
    await rejects(f.engine.setBudget({ exhausted: true, maxCalls: 3 }), 'INVALID_INPUT')
    await f.engine.setBudget({ exhausted: true, maxCalls: 4 })
    await rejects(f.engine.lockEvaluation({ round: 1, rubric: rubric(), evaluator: judge(), checker: checker() }), 'BUDGET_EXHAUSTED')
    await f.engine.setBudget({ exhausted: false, maxCalls: 5, maxElapsedMs: 100 })
    time += 125
    await rejects(f.engine.claimRound({ number: 2 }), 'BUDGET_EXHAUSTED')
    await f.engine.setBudget({ maxCalls: 5, maxElapsedMs: 100 })
    assert.equal((await f.engine.claimRound({ number: 2 })).budget.calls, 5)
    const compact = compactStatus(await f.engine.getState())
    assert.equal(compact.budget.calls, 5); assert.equal(compact.budget.exhausted, undefined)
    assert.equal('output' in compact.rounds[0], false)
    await rejects(f.engine.setBudget({ exhausted: false, maxCalls: 5, maxInputChars: 1 }), 'INVALID_INPUT')
  } finally { await f.done() }
})
