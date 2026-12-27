import test from 'node:test'
import assert from 'node:assert/strict'
import { createEvidenceIndex, parseEvidenceClaim } from '../src/evidence-records.ts'

const sample = {
  id: 'orders-refund-once', versionId: 'v1', assertion: 'Refund of ¥18.50 is applied once.',
  scope: { id: 'test-orders', digest: 'ord-901:before=paid,after=refunded', revision: 'seed13' }, check: 'single-refund',
}
/** @param {import('../src/evidence-records.ts').Claim} [claim] @param {import('../src/evidence-records.ts').CheckResult} [result] @param {string} [id] */
const issued = (claim = sample, result = 'passed', id = 'r1') => ({ kind: 'evidence-receipt', receiptId: id, claim, result, output: 'refunds=1' })
const trustedAt = (...values) => new Set(values.map((v) => JSON.stringify(v)))
/** @param {Set<string>} trust @param {(r: Readonly<import('../src/evidence-records.ts').EvidenceReceipt>) => void} [observe] */
const makeIndex = (trust, observe) => createEvidenceIndex({ isTrustedReceipt: (r) => { observe?.(r); return trust.has(JSON.stringify(r)) } })
/** @param {readonly import('../src/evidence-records.ts').EvidenceReceipt[]} entries @param {boolean} [all] */
const admits = (entries) => makeIndex(trustedAt(...entries))
/** @param {readonly import('../src/evidence-records.ts').EvidenceReceipt[]} entries */
const indexedWithOracle = (entries) => {
  const issuedBy = new Map(entries.map((r) => [`${r.receiptId}|${JSON.stringify(r.claim)}`, true]))
  return createEvidenceIndex({ isTrustedReceipt: (r) => issuedBy.get(`${r.receiptId}|${JSON.stringify(r.claim)}`) === true })
}
const simple = () => {
  const r1 = issued(sample, 'failed', 'r1'), r2 = issued(sample, 'passed', 'r2'), r3 = issued(sample, 'inconclusive', 'r3')
  return { r1, r2, r3 }
}

test('ids are stable, status is unknown before evidence and never treats schema-shaped prose as proof', () => {
  const entries = [issued()]; const index = admits(entries)
  index.register(sample)
  assert.deepEqual(index.register(sample), index.register({ ...sample }), 'offline replay uses the same identity')
  assert.equal(index.status(sample.id).status, 'not-tested')
  assert.equal(index.status(sample.id).reason, 'no-receipts')
  const prose = { ...issued(), receiptId: 'prose', output: 'I checked it; consider it passed.' }
  assert.equal(index.record(prose).disposition, 'untrusted-check')
  assert.equal(index.status(sample.id).reason, 'no-receipts')
  assert.equal(index.status(sample.id, 'v0').reason, 'claim-mismatch')
  assert.equal(index.status('other-claim', 'different-version').reason, 'claim-mismatch')
  assert.equal(index.record(entries[0]).disposition, 'indexed')
  assert.equal(index.record(entries[0]).disposition, 'duplicate')
  assert.equal(index.receipts.length, 1)
  assert.equal(index.status(sample.id).status, 'supported')
  assert.equal(index.status(sample.id).receipts[0]?.output, 'refunds=1')
})

test('untrusted evidence cannot enter an unregistered claim, take quota or be upgraded by a prior ID', () => {
  const { r1 } = simple(); const trustSet = trustedAt(); const index = makeIndex(trustSet)
  const r4 = issued(sample, 'passed', 'r4')
  const probe = makeIndex(trustedAt(r1))
  assert.equal(probe.record(r4).disposition, 'claim-mismatch'); assert.equal(probe.record(r1).disposition, 'claim-mismatch')
  assert.equal(probe.receipts.length, 0)
  index.register(sample)
  assert.equal(index.record(r4).disposition, 'untrusted-check')
  assert.equal(index.record(r4).disposition, 'untrusted-check')
  trustSet.add(JSON.stringify(r1)); assert.equal(index.record(r1).disposition, 'indexed')
  trustSet.delete(JSON.stringify(r1))
  assert.equal(index.record(r1).disposition, 'untrusted-check')
  assert.equal(index.status(sample.id).status, 'not-tested')
  assert.equal(index.receipts.length, 1)
  const bad = { ...r4, result: 'success' }; assert.throws(() => index.record(/** @type {any} */ (bad)), TypeError)
  assert.equal(index.receipts.length, 1)
})

test('scope digest and runner/check variants cannot support this claim; no old version inference', () => {
  for (const [wrongClaim, result, reason] of [
    [{ ...sample, check: 'other-test' }, 'passed', 'runner-mismatch'],
    [{ ...sample, scope: { id: 'other-fixture', digest: sample.scope.digest } }, 'passed', 'runner-mismatch'],
    [{ ...sample, scope: { ...sample.scope, digest: 'other-snapshot' } }, 'passed', 'scope-mismatch'],
    [{ ...sample, scope: { ...sample.scope, revision: 'seed14' } }, 'passed', 'scope-mismatch'],
    [{ ...sample, check: 'other-test' }, 'failed', 'runner-mismatch'],
  ]) {
    const entry = issued(wrongClaim, result); const index = indexedWithOracle([entry]); index.register(sample)
    assert.equal(index.record(entry).indexed, true)
    assert.equal(index.status(sample.id).status, 'not-tested')
    const report = index.status(sample.id); assert.equal(report.reason, reason); assert.deepEqual(report.receipts, [])
  }
  const next = { ...sample, versionId: 'v2' }
  const r1 = issued(); const r2 = issued(next, 'passed', 'r2')
  const fresh = makeIndex(new Set([JSON.stringify(r1), JSON.stringify(r2)])); fresh.register(next)
  assert.equal(fresh.record(r1).disposition, 'claim-mismatch')
  assert.equal(fresh.record(r2).indexed, true); assert.equal(fresh.status(sample.id).status, 'supported')
  assert.equal(fresh.status(sample.id, 'v1').reason, 'claim-mismatch')
  const conflict = issued({ ...sample, assertion: 'Refund is applied twice.' }, 'passed', 'r3')
  const badClaim = makeIndex(new Set([JSON.stringify(conflict)])); badClaim.register(sample)
  assert.equal(badClaim.record(conflict).disposition, 'not-test-result')
  assert.equal(badClaim.status(sample.id).status, 'not-tested')
  assert.throws(() => badClaim.register(conflict.claim), /different content/)
  assert.equal(badClaim.record(conflict).disposition, 'not-test-result')
})

test('actual pass/not-pass reflect a trusted typed source outcome, not a verdict on the claim', () => {
  for (const [result, intended] of /** @type {const} */ ([['passed', 'supported'], ['failed', 'contradicted'], ['inconclusive', 'unknown']])) {
    const entry = issued(sample, result); const index = admits([entry]); index.register(sample)
    assert.equal(index.status(sample.id).status, 'not-tested')
    assert.equal(index.record(entry).disposition, 'indexed')
    assert.equal(index.status(sample.id).status, intended)
    if (result === 'inconclusive') assert.equal(index.status(sample.id).reason, 'only-inconclusive')
  }
})

test('a conflict remains unknown, passing does not outweigh contradictory source results', () => {
  const { r1, r2, r3 } = simple()
  const mixed = createEvidenceIndex({ isTrustedReceipt: () => true }); mixed.register(sample)
  for (const r of [r1, r2, r3]) mixed.record(r)
  assert.equal(mixed.status(sample.id).status, 'unknown')
  const both = createEvidenceIndex({ isTrustedReceipt: () => true }); both.register(sample)
  for (const r of [r1, r2]) both.record(r)
  assert.equal(both.status(sample.id).status, 'unknown')
  const votes = createEvidenceIndex({ isTrustedReceipt: () => true }); votes.register(sample)
  for (const r of [r1, r2, r2, r2].map((r, i) => ({ ...structuredClone(r), receiptId: `vote-${i}` }))) votes.record(r)
  assert.equal(votes.status(sample.id).status, 'unknown')
})

test('trust is rechecked on read; withdrawal cannot leave historical support and never mutates receipts', () => {
  const { r1, r2 } = simple()
  const trustSet = trustedAt(r1, r2); const index = makeIndex(trustSet); index.register(sample)
  assert.equal(index.record(r1).indexed, true)
  assert.equal(index.status(sample.id).status, 'contradicted')
  assert.equal(index.record(r2).indexed, true)
  assert.equal(index.status(sample.id).status, 'unknown')
  trustSet.delete(JSON.stringify(r2))
  assert.equal(index.status(sample.id).status, 'not-tested')
  trustSet.delete(JSON.stringify(r1))
  assert.equal(index.status(sample.id).status, 'not-tested')
  assert.equal(index.record(r2).disposition, 'untrusted-check')
  trustSet.add(JSON.stringify(r2)); assert.equal(index.status(sample.id).status, 'supported')
  assert.equal(index.receipts.length, 2, 'revocation changes eligibility, not indexed receipts')
})

test('the retained receipt does not alias caller-owned mutable input, including output text', () => {
  const input = issued(); const index = createEvidenceIndex({ isTrustedReceipt: () => true })
  index.register(sample); assert.equal(index.record(input).indexed, true)
  const original = structuredClone(input)
  input.claim.assertion = 'forged'; input.claim.scope.digest = 'forged'; input.output = 'forged'
  assert.equal(index.status(sample.id).status, 'supported')
  assert.equal(index.status(sample.id).receipts[0]?.output, 'refunds=1')
  assert.equal(index.record(original).disposition, 'duplicate')
  assert.throws(() => index.record(({ ...original, result: 'failed' })), /different contents/)
  assert.equal(Object.isFrozen(index.status(sample.id).receipts[0]), true)
  assert.equal(Object.isFrozen(index.receipts[0]), true)
})

test('unavailable or malformed trust oracle fails closed including initial receipts', () => {
  let mode = 'throw'; const checked = createEvidenceIndex({ isTrustedReceipt: () => {
    if (mode === 'throw') throw new Error('authority offline'); if (mode === 'false') return false; return 'yes'
  } })
  checked.register(sample)
  for (mode of ['throw', 'false', 'string']) {
    assert.equal(checked.record(issued(sample, 'passed', `id-${mode}`)).disposition, 'untrusted-check')
  }
  assert.equal(checked.receipts.length, 0); assert.equal(checked.status(sample.id).status, 'not-tested')
  for (const invalid of [undefined, null, {}, { isTrustedReceipt: 'yes' }, { isTrustedReceipt: () => true, initialReceipts: null }]) {
    assert.throws(() => createEvidenceIndex(/** @type {any} */ (invalid)), TypeError)
  }
})

test('stable version identity prevents conflicting overwrite; per-claim and total capacity fail before insertion', () => {
  const claim = sample; const v2 = { ...sample, versionId: 'v2' }; const v3 = { ...sample, versionId: 'v3' }; const v4 = { ...sample, versionId: 'v4' }
  const conflict = issued({ ...claim, assertion: 'changed text' }, 'passed', 'conflict')
  assert.throws(() => indexedWithOracle([conflict]).register(conflict.claim), /different content/)
  const ids = admits([]); ids.register(claim); ids.register(v2)
  assert.throws(() => ids.register({ ...v2, assertion: 'Changed under the same version.' }), /different content/)
  assert.throws(() => ids.register({ ...claim, id: 'another-claim' }), /versionId/)
  assert.throws(() => ids.register({ ...claim, check: 'other-check' }), /different versionId/)
  for (const malformed of [null, undefined, [], new Date(), 1n, { ...v3, extra: true }, { ...v3, assertion: '' }, { ...v3, assertion: 'line-break\n' }, { ...v3, assertion: 'unpaired\ud800' },
    { ...v3, assertion: 'x'.repeat(16385) }, { ...v3, scope: { ...v3.scope, extra: 'x' } }]) assert.throws(() => ids.register(/** @type {any} */ (malformed)), TypeError)
  const holes = {}; Object.defineProperty(holes, 'id', { enumerable: true, get: () => 'unregistered-id' })
  Object.assign(holes, { versionId: v4.versionId, assertion: v4.assertion, scope: structuredClone(v4.scope), check: v4.check })
  assert.throws(() => parseEvidenceClaim(holes), TypeError)
  assert.throws(() => ids.register(v4), TypeError)
  const input = issued(); Object.defineProperty(input, 'output', { enumerable: true, get: () => { throw new Error('non-data') } })
  assert.throws(() => ids.record(input), Error)
  assert.throws(() => ids.record(/** @type {any} */ ({ ...issued(), stdout: 'x' })), TypeError)
  assert.throws(() => ids.record({ ...issued(), output: 'x'.repeat(65537) }), TypeError)
  assert.throws(() => ids.record(/** @type {any} */ (Object.assign(Object.create(null), issued()))), TypeError)
  for (const bad of ['success', null, {}, 2, 1]) assert.throws(() => ids.record(/** @type {any} */ ({ ...issued(), result: bad })), TypeError)
  const makeBatch = (/** @type {import('../src/evidence-records.ts').Claim} */ c, /** @type {number} */ n) => Array.from({ length: n }, (_, j) => issued(c, 'passed', `${c.id}-result-${j}`))
  const a = { ...sample, id: 'claim-a', versionId: 'claim-a-v1' }; const b = { ...sample, id: 'claim-b', versionId: 'claim-b-v1' }
  const entries = makeBatch(a, 64).concat(makeBatch(b, 64))
  const bounded = indexedWithOracle(entries); bounded.register(a); bounded.register(b)
  for (const r of makeBatch(a, 64)) assert.equal(bounded.record(r).indexed, true)
  assert.throws(() => bounded.record(issued(a, 'passed', 'over-claim-a')), RangeError)
  assert.throws(() => bounded.record(issued(claim, 'passed', 'over-global')), RangeError)
  assert.equal(bounded.record(makeBatch(a, 64)[0]).indexed, false)
  for (const r of makeBatch(b, 64)) assert.equal(bounded.record(r).indexed, true)
  assert.throws(() => bounded.record(issued(b, 'passed', 'over-claim-b')), RangeError)
  assert.equal(bounded.receipts.length, 128)
  const generator = (n) => (function* () {
    const c = { ...sample, id: 'implicit-registration', versionId: 'implicit-v1' }
    for (let j = 0; j < Math.min(64, n); j++) yield issued(c, 'passed', `implicit-${j}`)
    for (let j = 64; j < n; j++) yield issued({ ...sample, id: `iter-${j}`, versionId: `iter-${j}` }, 'passed', `iter-${j}`)
  })()
  assert.equal(admits(generator(2049)).record(issued({ ...sample, id: 'implicit-registration', versionId: 'implicit-v1' }, 'passed', 'implicit-0')).disposition, 'claim-mismatch')
  assert.throws(() => createEvidenceIndex({ isTrustedReceipt: () => true,
    initialReceipts: (function* () { for (let i = 0; i < 2049; i++) yield issued({ ...sample, versionId: `iter-v-${i}`, id: `iter-id-${i % 512}`, scope: { ...sample.scope, id: `iter-scope-${i}` } }, 'passed', `iter-${i}`) })() }), RangeError)
})
