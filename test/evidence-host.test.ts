import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  annotateEvidence, evidenceFingerprint, evidenceHostView, importVerifiedCapture,
  installEvidencePort, normalizeRunnerCapture, registerEvidenceHypothesis, revokeEvidencePort,
} from '../src/evidence-host.ts'
import type { EvidenceActor, EvidencePort, RunnerCapture } from '../src/evidence-host.ts'

/* Host-dependency fixtures, NOT a runner or authentication. Their input stands
 * for normalized completions owned by the surrounding host; installing the real
 * controlled runner capture is intentionally not implemented by this test. */
const definition = Object.freeze({ name: 'fixture.scan', parameters: { type: 'object', properties: { target: { type: 'string' } } } })
async function fixture(t: any) {
  const dir = await mkdtemp(join(tmpdir(), 'roundtable-evidence-'))
  const meetingId = 'm-evidence'
  const actor: EvidenceActor = { kind: 'node', sessionId: 'session-producer', meetingId, meetingDir: dir, nodeKey: 'qa' }
  const capture = (overrides: Partial<RunnerCapture> = {}): RunnerCapture => ({ sessionId: actor.sessionId, meetingId, actorId: actor.sessionId, round: 1,
    executionId: 'completion-1', definition, result: 'passed', completionTime: 12000, tested: { id: 'artifact', digest: 'sha256:abc', revision: 'r1' }, output: '10/10 checks passed',
    claim: { id: 'claim-a', versionId: 'v1', assertion: 'A survives checks.', scope: { id: 'artifact', digest: 'sha256:abc', revision: 'r1' }, check: 'fixture.scan' }, ...overrides })
  const records = new Map<string, RunnerCapture>()
  const HOST = {}
  let admitted = false
  const port = installEvidencePort(HOST, [{ installationId: 'test-double-reviewed', authenticate: (r) => admitted && r.receiptId === r.claim.id + ':' + r.claim.versionId }], ({ sessionId, receipt }) => { const record = records.get(receipt.receiptId); return record?.sessionId === sessionId ? record : undefined })
  t.after(() => revokeEvidencePort(HOST))
  const attachment = HOST
  const inject = async (c: RunnerCapture) => importVerifiedCapture({ dir, meetingId, actor, capture: c, port, attachment })
  const sourceFor = (c: RunnerCapture) => { records.set(c.executionId, c); admitted = true; return inject(c) }
  const view = () => evidenceHostView(dir, meetingId, { port, attachment })
  const raw = async () => JSON.parse(await readFile(join(dir, 'evidence.json'), 'utf8'))
  const register = (overrides: any = {}) => registerEvidenceHypothesis({ dir, meetingId, actor, claim: capture().claim, at: 10000, round: 2, ...overrides })
  await register()
  return { dir, meetingId, actor, capture, records, inject, sourceFor, view, raw, register,
    setAdmitted: (v: boolean) => { admitted = v }, dispose: () => revokeEvidencePort(HOST) }
}
test('citations stay reported; persistence and completed outcomes follow version and replay', async t => {
  const f = await fixture(t)
  assert.equal((await f.register()).duplicate, true)
  await assert.rejects(() => f.register({ claim: { ...f.capture().claim, assertion: 'silently modified' } }), /version ID/)
  const blank = await f.view()
  assert.deepEqual(blank.claims![0]!.observations, [], 'no completed tests yet')
  assert.equal(blank.claims![0]!.status, 'not-tested')
  await annotateEvidence({ dir: f.dir, meetingId: f.meetingId, actor: f.actor, versionId: 'v1', text: 'Model claims tests passed; not a host record.', at: 11000 })
  assert.equal((await f.view()).claims![0]!.status, 'reported')
  assert.equal((await f.view()).claims![0]!.observations!.length, 0)
  await f.register({ claim: { ...f.capture().claim, id: 'claim-b', versionId: 'b1', assertion: 'Independent screen.' }, at: 10000 })
  const b = f.capture({ executionId: 'claim-b:b1', claim: { ...f.capture().claim, id: 'claim-b', versionId: 'b1', assertion: 'Independent screen.' } })
  assert.equal((await f.inject(b)).accepted, false, 'no original completion')
  assert.equal((await f.view()).claims![1]!.status, 'reported')
  f.records.set(b.executionId, b)
  await assert.rejects(() => f.inject({ ...b, actorId: 'spoof' }), /original/)
  assert.equal((await f.view()).claims![1]!.status, 'reported')
  assert.equal((await f.sourceFor({ ...f.capture(), executionId: 'claim-a:v1' })).accepted, true)
  assert.equal((await f.inject(f.capture())).accepted, false, 'same execution cannot count again')
  f.records.set('too-late', { ...f.capture(), executionId: 'too-late', claim: { ...f.capture().claim, id: 'claim-b', versionId: 'b1', assertion: 'Independent screen.' }, completionTime: 9000 })
  assert.equal((await f.inject(f.records.get('too-late')!)).accepted, true)
  assert.equal((await f.view()).claims![1]!.status, 'reported', 'completion before registration cannot support current version')
  const records = await f.raw(); assert.equal(records.receipts.verified.length, 1)
  records.receipts.verified[0].record.binding.result = 'failed'
  await writeFile(join(f.dir, 'evidence.json'), JSON.stringify(records), 'utf8')
  assert.equal((await f.view()).view, 'unavailable')
  records.receipts.verified[0].record.binding.result = 'passed'
  records.receipts.verified[0].record.text = 'modified text'
  await writeFile(join(f.dir, 'evidence.json'), JSON.stringify(records), 'utf8')
  assert.equal((await f.view()).view, 'unavailable')
  records.receipts.verified[0].record.text = records.receipts.verified[0].text
  await writeFile(join(f.dir, 'evidence.json'), JSON.stringify(records), 'utf8')
  for (const [status, id] of [['passed', 'claim-a:v2'], ['failed', 'claim-a:v3'], ['inconclusive', 'claim-a:v4']] as const) {
    const result = await f.sourceFor(f.capture({ executionId: id, result: status }))
    assert.equal(result.accepted, true, JSON.stringify(result))
  }
  assert.equal((await f.view()).claims![0]!.status, 'unknown')
  assert.equal((await f.view()).claims![0]!.observations![0]!.time, 12000)
  assert.equal((await f.view()).claims![1]!.status, 'not-tested')
  f.setAdmitted(false)
  assert.equal((await f.view()).claims![0]!.status, 'reported')
  assert.equal((await f.view()).claims![1]!.status, 'reported')
  f.setAdmitted(true)
  const snap = await f.view()
  assert.equal(snap.claims![0]!.status, 'supported')
  assert.equal(snap.claims![0]!.versionId, 'v1')
  assert.equal(snap.claims![1]!.status, 'not-tested')
  assert.deepEqual(snap.claims![1]!.observations, [])
})
test('conflicting test outcomes and invalid bindings are visible and excluded respectively', async t => {
  const f = await fixture(t)
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-a:v1', result: 'passed' }))).accepted, true)
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-a:v1', result: 'passed' }))).accepted, false, 'same completion identity reused')
  const claim = { ...f.capture().claim, id: 'claim-b', versionId: 'b1' }
  await f.register({ claim })
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-b:b1', claim: { ...claim, assertion: 'wrong claim' } }))).accepted, false)
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-b:b1', claim, definition: { ...definition, name: 'fixture.wrong' } }))).accepted, false)
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-b:b1', claim, tested: { id: 'different-artifact', digest: 'x' } }))).accepted, false)
  await registerEvidenceHypothesis({ dir: f.dir, meetingId: f.meetingId, actor: f.actor, claim: { ...claim, versionId: 'b2', assertion: 'changed', check: 'fixture.scan-v2' }, at: 14000 })
  const v2 = { ...claim, versionId: 'b2', assertion: 'changed', check: 'fixture.scan-v2' }
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-b:b2', claim: v2, definition: { name: 'fixture.scan-v2' }, completionTime: 13000 }))).accepted, true)
  assert.equal((await f.view()).claims![1]!.status, 'reported', 'previous version completed before this version was recorded cannot support it')
  assert.deepEqual((await f.view()).claims![1]!.observations, [])
  await registerEvidenceHypothesis({ dir: f.dir, meetingId: f.meetingId, actor: f.actor, at: 15000, claim: { ...claim, versionId: 'b3', assertion: 'rerun after version change', check: 'fixture.scan-v2' } })
  const v3 = { ...claim, versionId: 'b3', assertion: 'rerun after version change', check: 'fixture.scan-v3' }
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-b:b3', claim: v3, definition: { name: 'fixture.scan-v2' }, completionTime: 15500 }))).accepted, true)
  const now = (await f.view()).claims!.find(c => c.id === 'claim-b')!
  assert.equal(now.status, 'supported')
  assert.equal(now.versionId, 'b3')
  assert.deepEqual(now.provenance.map((x: any) => x.versionId), ['b1', 'b2', 'b3'])
  assert.equal(now.observations!.length, 1)
  assert.equal(now.observations![0]!.versionId, 'b3')
  const n = normalizeRunnerCapture(f.capture())
  assert.equal(n.receipt.receiptId, 'completion-1')
  assert.equal(evidenceFingerprint(n).length, 64)
})
test('revoked host port denies new acceptance and turns previously verified tests to reported', async t => {
  const f = await fixture(t)
  assert.equal((await f.sourceFor(f.capture({ executionId: 'claim-a:v1' }))).accepted, true)
  assert.equal((await f.view()).claims![0]!.status, 'supported')
  f.dispose()
  assert.equal((await f.view()).replay, 'unavailable-not-verified')
  assert.equal((await f.view()).claims![0]!.status, 'reported')
  const otherPort: EvidencePort = { adapters: [{ installationId: 'not-installed', authenticate: () => true }], sourceOf: () => f.capture() }
  const stale = { port: otherPort, attachment: {} }
  assert.equal((await evidenceHostView(f.dir, f.meetingId, stale)).claims![0]!.status, 'reported')
  assert.equal((await importVerifiedCapture({ dir: f.dir, meetingId: f.meetingId, actor: f.actor, capture: f.capture(), ...stale })).accepted, false)
  assert.equal((await f.raw()).receipts.verified.length, 1)
})
