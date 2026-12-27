/**
 * Trusted-host delivery contract and sign-off (v1); not wired to RPC or tools.
 * Trust assumptions: docs/DELIVERY-CONTRACT.md. There is no OS isolation, tool authentication, or proof of cited results.
 */
import { join, resolve } from 'node:path'
import { readFile, lstat, mkdir } from 'node:fs/promises'
import { randomUUID, createHash } from 'node:crypto'
import { meetingDirOf, readMeeting, withMeetingLock, writeTextAtomic } from './state.ts'
import { authorityOf } from './authority.ts'
import type { Meeting } from './types.ts'
import { CAPTAIN_KEY } from './types.ts'
import { DELIVERY_SCHEMA_VERSION } from './delivery-types.ts'
import type {
  DeliveryApproval, DeliveryAssignment, DeliveryAuthorization, DeliveryControls, DeliveryCreate, DeliveryDecisionGrant,
  DeliveryEvidence, DeliveryExpr, DeliveryRecord, DeliveryReview, DeliveryReviewInput, DeliveryScope, DeliveryStatus,
  DeliverySubmission, DeliveryChange, DeliveryRound, DeliveryWitness, DeliveryCancel,
} from './delivery-types.ts'
export type * from './delivery-types.ts'
export { DELIVERY_SCHEMA_VERSION } from './delivery-types.ts'

export const DELIVERY_STATUS_LABEL: Readonly<Record<DeliveryStatus, string>> = {
  'not-started': '未开始', 'in-progress': '进行中', 'pending-verification': '待验证',
  'passed': '通过', 'failed': '未通过', 'out-of-scope': '范围外验证', 'cancelled': '取消',
}

type LiveControls = DeliveryControls & { meeting: Meeting }

function canonical(value: unknown): string {
  if (value instanceof RegExp) throw new Error('roundtable_delivery: regular expressions are not signable state')
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const out: string[] = []
    for (const [k, v] of Object.entries(value).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      if (v !== undefined) out.push(`${JSON.stringify(k)}:${canonical(v)}`)
    }
    return `{${out.join(',')}}`
  }
  return JSON.stringify(value)
}
/** JSON-domain equality: an absent optional field and an undefined field carry the same payload. */
function same(a: unknown, b: unknown): boolean {
  const left = jsonFacts(a), right = jsonFacts(b)
  return left !== null && right !== null && canonical(left) === canonical(right)
}
/** Interoperability with structuredClone fixtures: a root omitted field is JSON null, not a claim change. */
function withoutNullOmitted(value: unknown, template: unknown): unknown {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return value
  if (template === null || typeof template !== 'object' || Array.isArray(template)) return value
  const out: Record<string, unknown> = {}
  for (const [key, v] of Object.entries(value)) {
    if (!(key in template) && v === null) continue
    Object.defineProperty(out, key, { value: withoutNullOmitted(v, (template as Record<string, unknown>)[key]), enumerable: true, writable: true, configurable: true })
  }
  return out
}
function jsonFacts(value: unknown): unknown {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return value
  if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0) ? value : null
  if (Array.isArray(value)) {
    const out: unknown[] = []
    for (const v of value) { const x = jsonFacts(v); if (x === null) return null; out.push(x) }
    return out
  }
  if (typeof value === 'object' && value !== null && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)) {
    const out: Record<string, unknown> = {}
    for (const k of Reflect.ownKeys(value)) {
      if (typeof k !== 'string' || k === '__proto__') return null
      const x = jsonFacts(Object.getOwnPropertyDescriptor(value, k)?.value)
      if (x !== null) Object.defineProperty(out, k, { value: x, enumerable: true, writable: true, configurable: true })
    }
    return out
  }
  return null
}
function clone<T>(value: T): T {
  const v = jsonFacts(value)
  if (v === null) throw new Error('roundtable_delivery: only JSON values are supported')
  return JSON.parse(JSON.stringify(v)) as T
}
const hash = (value: string | object): string => createHash('sha256').update(canonical(clone(value))).digest('hex')
const normalKey = (key: string): string => key.trim().toLowerCase()
const strings = (value: unknown): boolean => Array.isArray(value) && value.every((v) => typeof v === 'string')
const nonempty = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && !/[\r\n\0]/.test(value)
const noAbsolute = (ref: string): boolean => !ref.split(/[\\/]/).some((part) => part === '..' || part === '') // conservative; no traversal in stored evidence refs

/** Session identity comes from the host, not an alias supplied in the payload. */
function memberFor(meeting: Meeting, actor: string): { key: string; actor: string } | undefined {
  if (!nonempty(actor)) return undefined
  const who = authorityOf(meeting, actor)
  if (!who) return undefined
  if (who.kind === 'captain') {
    return meeting.captainSessionId === actor && normalKey(CAPTAIN_KEY) !== '' ? { key: CAPTAIN_KEY, actor } : undefined
  }
  if (who.key.trim() === '' || normalKey(who.key) === CAPTAIN_KEY) return undefined
  const nodes = meeting.nodes.filter((n) => n.status !== 'removed' && normalKey(n.key) === normalKey(who.key))
  const node = nodes[0]
  return nodes.length === 1 && !!node && nonempty(node.id) && node.id === actor && who.kind === 'node'
    ? { key: node.key, actor } : undefined
}
const authorityIs = (meeting: Meeting, key: string, actor: string): boolean => {
  const member = memberFor(meeting, actor)
  return !!member && member.key === key
}
function assertCaptain(meeting: Meeting, actor: string, purpose: string): void {
  if (memberFor(meeting, actor)?.key !== CAPTAIN_KEY) throw new Error(`roundtable_delivery: only the meeting captain may ${purpose}`)
}
function assertSeparate(meeting: Meeting, author: string, verifier: string): void {
  const a = normalKey(author), v = normalKey(verifier)
  if (a === '' || v === '' || a === v) throw new Error('roundtable_delivery: verifier must be a different participant from the author')
  if (a === CAPTAIN_KEY || v === CAPTAIN_KEY) throw new Error('roundtable_delivery: author and verifier must be active experts, not the captain')
  const nodes = meeting.nodes.filter((n) => n.status !== 'removed')
  const at = nodes.find((n) => normalKey(n.key) === a), vt = nodes.find((n) => normalKey(n.key) === v)
  if (!at || !vt || !nonempty(at.id) || !nonempty(vt.id)) throw new Error('roundtable_delivery: author and verifier must be active session-backed experts')
  if (authorityOf(meeting, at.id)?.key !== at.key) throw new Error('roundtable_delivery: author must be an active, unique session-backed expert')
  if (authorityOf(meeting, vt.id)?.key !== vt.key) throw new Error('roundtable_delivery: verifier must be an active, unique session-backed expert')
  if (at.id === vt.id) throw new Error('roundtable_delivery: verifier shares the author’s underlying agent session')
  // One alias cannot be claimed by both roles; authorityOf resolves session id to the first unique node.
  // Duplicate active aliases already fail memberFor(). Underlying session sharing beyond identical id cannot be inferred from Meeting.
}

/** Syntax/size guard, not a general ReDoS analyzer. The host must enforce time limits. */
export function validateExpr(expr: unknown, depth = 0): string | undefined {
  if (!Number.isSafeInteger(depth) || depth < 0 || depth > 24) return '契约表达式嵌套过深'
  if (expr === null || typeof expr !== 'object' || Array.isArray(expr)) return '契约必须是表达式对象'
  const e = expr as Record<string, unknown>
  if (e.kind === 'string') {
    if (e.minLength !== undefined && (typeof e.minLength !== 'number' || !Number.isSafeInteger(e.minLength) || e.minLength < 0)) return 'minLength 无效'
    const min = typeof e.minLength === 'number' ? e.minLength : 0
    if (e.maxLength !== undefined && (typeof e.maxLength !== 'number' || !Number.isSafeInteger(e.maxLength) || e.maxLength < min)) return 'maxLength 无效'
    if (e.pattern !== undefined && (typeof e.pattern !== 'string' || e.pattern.length > 200)) return 'pattern 无效'
    if (typeof e.pattern === 'string' && /\\[1-9]|\(\?[=!<]|\[[^\]]*[+*{][^\]]*\]|\((?:[^\\()]|\\.)*[+*{](?:[^\\()]|\\.)*\)[+*{]/.test(e.pattern)) return 'pattern 不允许回溯或不安全构造'
    try { new RegExp(e.pattern ?? '') } catch { return 'pattern 无法解析' }
  } else if (e.kind === 'number') {
    for (const key of ['minimum', 'maximum'] as const) if (e[key] !== undefined && (typeof e[key] !== 'number' || !Number.isFinite(e[key]))) return `${key} 无效`
    if (typeof e.minimum === 'number' && typeof e.maximum === 'number' && e.minimum > e.maximum) return '数值上下界颠倒'
    if (e.integer !== undefined && typeof e.integer !== 'boolean') return 'integer 无效'
  } else if (e.kind === 'boolean') {
    if (e.const !== undefined && typeof e.const !== 'boolean') return 'const 无效'
  } else if (e.kind === 'literal') {
    if (e.value !== null && !['string', 'number', 'boolean'].includes(typeof e.value)) return 'literal 无效'
    if (typeof e.value === 'number' && (!Number.isFinite(e.value) || Object.is(e.value, -0))) return 'literal 无效'
  } else if (e.kind === 'object') {
    if (e.properties === null || typeof e.properties !== 'object' || Array.isArray(e.properties) || Object.keys(e.properties).length > 128) return 'object properties 无效'
    if (e.required !== undefined && (!strings(e.required) || new Set(e.required).size !== (e.required as string[]).length || !(e.required as string[]).every((id) => Object.hasOwn(e.properties as object, id)))) return 'object required 无效'
    if (e.additionalProperties !== undefined && typeof e.additionalProperties !== 'boolean') return 'additionalProperties 无效'
    for (const child of Object.values(e.properties)) { const err = validateExpr(child, depth + 1); if (err) return err }
  } else if (e.kind === 'array') {
    for (const key of ['minItems', 'maxItems'] as const) if (e[key] !== undefined && (typeof e[key] !== 'number' || !Number.isSafeInteger(e[key]) || e[key] < 0)) return `${key} 无效`
    if (typeof e.minItems === 'number' && typeof e.maxItems === 'number' && e.minItems > e.maxItems) return '数组上下界颠倒'
    const err = validateExpr(e.items, depth + 1); if (err) return err
  } else return '未知契约 kind'
  return undefined
}

/** Finite predicate evaluation; not a proof or code execution. */
export function checkExpr(expr: DeliveryExpr, value: unknown): { ok: boolean; reason?: string } {
  const invalid = validateExpr(expr)
  if (invalid) return { ok: false, reason: invalid }
  if (expr.kind === 'string') {
    if (typeof value !== 'string') return { ok: false, reason: '不是字符串' }
    if (expr.minLength !== undefined && value.length < expr.minLength) return { ok: false, reason: '字符串过短' }
    if (expr.maxLength !== undefined && value.length > expr.maxLength) return { ok: false, reason: '字符串过长' }
    if (expr.pattern !== undefined && !new RegExp(expr.pattern).test(value)) return { ok: false, reason: '不符合 pattern' }
  } else if (expr.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value) || Object.is(value, -0)) return { ok: false, reason: '不是有限数字' }
    if (expr.integer && !Number.isSafeInteger(value)) return { ok: false, reason: '不是安全整数' }
    if (expr.minimum !== undefined && value < expr.minimum) return { ok: false, reason: '低于下限' }
    if (expr.maximum !== undefined && value > expr.maximum) return { ok: false, reason: '高于上限' }
  } else if (expr.kind === 'boolean') {
    if (typeof value !== 'boolean' || (expr.const !== undefined && value !== expr.const)) return { ok: false, reason: '布尔值不符' }
  } else if (expr.kind === 'literal') {
    if (!Object.is(value, expr.value)) return { ok: false, reason: '与固定值不符' }
  } else if (expr.kind === 'object') {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return { ok: false, reason: '不是对象' }
    const actual = value as Record<string, unknown>
    if (expr.additionalProperties === false && Object.keys(actual).some((k) => !Object.hasOwn(expr.properties, k))) return { ok: false, reason: '包含额外字段' }
    for (const key of expr.required ?? []) if (!Object.hasOwn(actual, key) || actual[key] === undefined) return { ok: false, reason: `${key} 缺失` }
    for (const [key, child] of Object.entries(expr.properties)) {
      if (!Object.hasOwn(actual, key) || actual[key] === undefined) continue
      const r = checkExpr(child, actual[key]); if (!r.ok) return { ok: false, reason: `${key}: ${r.reason}` }
    }
  } else {
    if (!Array.isArray(value)) return { ok: false, reason: '不是数组' }
    if (expr.minItems !== undefined && value.length < expr.minItems) return { ok: false, reason: '条目不足' }
    if (expr.maxItems !== undefined && value.length > expr.maxItems) return { ok: false, reason: '条目过多' }
    for (const item of value) { const r = checkExpr(expr.items, item); if (!r.ok) return r }
  }
  return { ok: true }
}

/** A citation is not verified content; no host reads or runs anything named by the reference. */
function evidenceRef(ref: unknown): ref is string {
  return nonempty(ref) && ref.length <= 2048 && noAbsolute(ref) &&
    (/^https?:\/\/[^\s]+$/i.test(ref) || /^(file|path|test|trace|artifact|doc|evidence):[^\s]+$/.test(ref) || ((/^[A-Za-z0-9_.-]+$/.test(ref) || /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.\/ -]+$/.test(ref)) && /[\\/:.]/.test(ref)))
}

export function validateChanges(changes: DeliveryChange): string | undefined {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes) || typeof changes.summary !== 'string' || changes.summary.trim() === '') return '改动摘要必须说明改了什么'
  try { canonical(changes) } catch { return '改动引用须是可序列化的 JSON' }
  const { files = [], paths = [], tests = [] } = changes
  if (!Array.isArray(files) || !Array.isArray(paths) || !Array.isArray(tests)) return '改动引用须为数组'
  if (!files.every((p) => evidenceRef(p) && /[\\/:.]/.test(p)) || !paths.every(evidenceRef)) return '改动需引用可定位的文件/路径/提交/测试'
  if (!tests.every((t) => t && typeof t === 'object' && nonempty(t.command) && nonempty(t.result) && (t.artifact === undefined || evidenceRef(t.artifact)))) return '测试引用需有命令与结果，artifact 若有须可定位'
  if (changes.commit !== undefined && (typeof changes.commit !== 'string' || !/^[a-f0-9]{7,40}$/i.test(changes.commit.trim()))) return 'commit 应为 7–40 位十六进制哈希'
  if (files.length + paths.length + (changes.commit ? 1 : 0) + tests.length === 0) return '改动摘要至少须引用一处文件、路径、测试或提交'
  return undefined
}

function emptyRecord(meeting: Meeting): DeliveryRecord {
  return { schemaVersion: DELIVERY_SCHEMA_VERSION, meetingRevision: meeting.updatedAt, seq: 0, meetingId: meeting.id, createdAt: 0, updatedAt: 0,
    status: 'not-started', changes: { summary: '' }, submissions: [], rounds: [], reviews: [], evidence: [], authorizations: [], assignments: [], journals: [], cancellations: [] }
}
function isRecordShape(raw: unknown, meetingId: string): raw is DeliveryRecord {
  const r = raw as Partial<DeliveryRecord> | null
  return !!r && typeof r === 'object' && !Array.isArray(r) && r.schemaVersion === DELIVERY_SCHEMA_VERSION && r.meetingId === meetingId &&
    Number.isSafeInteger(r.seq) && r.seq! >= 0 && Number.isSafeInteger(r.createdAt) && Number.isSafeInteger(r.updatedAt) && r.createdAt! >= 0 && r.updatedAt! >= r.createdAt! &&
    typeof r.status === 'string' && Object.hasOwn(DELIVERY_STATUS_LABEL, r.status) &&
    [r.submissions, r.rounds, r.reviews, r.evidence, r.authorizations, r.assignments, r.journals, r.cancellations].every(Array.isArray) &&
    !!r.changes && typeof r.changes.summary === 'string' && r.rounds!.every((x) => !!x && typeof x === 'object' && Array.isArray(x.history) && x.history.every((h) => h && typeof h === 'object' && typeof h.at === 'number' && typeof h.status === 'string' && typeof h.round === 'number' && typeof h.by === 'string')) && (r.seq! > 0 || r.status === 'not-started')
}
/** Refuse corrupt/future records. Unknown schema versions are never overwritten. */
export async function readDelivery(stateRoot: string, meetingId: string): Promise<DeliveryRecord | undefined> {
  let raw: unknown
  try {
    const text = await readFile(join(meetingDirOf(stateRoot, meetingId), 'delivery.json'), 'utf8')
    try { raw = JSON.parse(text) } catch { throw new Error('roundtable_delivery: delivery.json is corrupt') }
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw e
  }
  if (!isRecordShape(raw, meetingId)) throw new Error('roundtable_delivery: delivery.json has an unsupported or damaged shape')
  return raw
}

type Journal = { operation: 'grant' | 'revoke'; decisionId: string; at: number }
async function readJournal(controls: LiveControls): Promise<Journal[]> {
  if (controls.readJournal) {
    return validateJournal(await controls.readJournal())
  }
  const file = join(meetingDirOf(controls.stateRoot, controls.meetingId), 'delivery-journal.json')
  try {
    const rows: unknown = JSON.parse(await readFile(file, 'utf8'))
    if (!Array.isArray(rows) || !rows.every((r) => !!r && typeof r === 'object' && (r.operation === 'grant' || r.operation === 'revoke') && nonempty(r.decisionId) && Number.isSafeInteger(r.at) && r.at >= 0))
      throw new Error('roundtable_delivery: invalid host authorization journal')
    return rows
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return []
    if (e instanceof SyntaxError) throw new Error('roundtable_delivery: invalid host authorization journal')
    throw e
  }
}
async function writeJournal(controls: LiveControls, entry: Journal): Promise<void> {
  if (controls.writeJournal) {
    await controls.writeJournal(entry)
    return
  }
  const file = join(meetingDirOf(controls.stateRoot, controls.meetingId), 'delivery-journal.json')
  await writeTextAtomic(file, JSON.stringify([...(await readJournal(controls)), entry], null, 2))
}
async function hasLiveJournal(controls: LiveControls, record: DeliveryRecord, id: string, at: number): Promise<boolean> {
  const rows = await readJournal(controls)
  // One host grant per decision, bound to the exact recorded deadline; revocation closes that decision id.
  const grants = rows.filter((r) => r.operation === 'grant' && r.decisionId === id)
  const revoke = rows.find((r) => r.operation === 'revoke' && r.decisionId === id)
  return !revoke && grants.length === 1 && grants[0]!.at === at
}

/** Resolve the exact real journal grant once and bind all receipt fields to it, not to whichever record looks newest. */
async function authorizeReplay(controls: LiveControls, record: DeliveryRecord, submission: DeliverySubmission) {
  const { round } = record
  const r = currentRound(record), at = (controls.now ?? Date.now)()
  const choices = record.authorizations.filter((a) => a.round === round && a.submissionId === submission.id)
  const decision = choices[0] && controls.meeting.decisions.find((d) => d.id === choices[0]!.decisionId)
  const auth = choices.length === 1 && choices[0]!.state === 'spent' && choices[0]!.choice === '批准本轮交付' ? choices[0] : undefined
  const current = record.submissions.at(-1)
  if (!r || !auth || !decision || !Object.hasOwn(decision, 'status') || decision.status !== 'resolved' || decision.chosen !== auth.choice || !same(decision.options, auth.decisionOptions)
    || !nonempty(auth.id) || !nonempty(auth.decisionId) || !same(auth.scope, record.scope) || !same(auth.changes, submission.changes)
    || !Number.isSafeInteger(decision.ts) || decision.ts <= 0 || auth.decisionAt !== decision.ts || auth.grantedBy !== 'user'
    || auth.grantorActor !== controls.meeting.captainSessionId || !Number.isSafeInteger(auth.grantedAt) || auth.grantedAt < decision.ts
    || auth.at < auth.grantedAt || auth.at > at || record.journals.some((j) => j.id === auth.id || j.at === auth.at)
    || !current || current.id !== r.submissionId || current.round !== r.round || current.author !== record.author
    || current.authorActor !== submission.authorActor || !nonempty(current.authorActor) || !same(current.changes, auth.changes)
    || !authorityIs(controls.meeting, current.author, current.authorActor)
    || r.status !== 'pending-verification' || record.status !== 'pending-verification' || r.witness || r.cancellation
    || !Number.isSafeInteger(current.at) || current.at > at) return undefined
  const rows = await readJournal(controls), grants = rows.filter((x) => x.operation === 'grant' && x.decisionId === auth.decisionId)
  if (rows.some((x) => x.operation === 'revoke' && x.decisionId === auth.decisionId) || grants.length !== 1 || grants[0]!.at !== auth.at) return undefined
  return auth
}

function grantFor(controls: LiveControls, record: DeliveryRecord): DeliveryAuthorization | undefined {
  const r = currentRound(record), submission = record.submissions.at(-1)
  const auth = record.authorizations.at(-1)
  if (!r || !submission || auth?.submissionId !== r.submissionId || !nonempty(auth.id) || !nonempty(auth.decisionId) || auth.state !== 'spent'
    || !same(auth.scope, record.scope) || !same(auth.changes, submission.changes) || !nonempty(auth.choice)
    || record.authorizations.filter((x) => x.id === auth.id || x.at === auth.at || x.decisionId === auth.decisionId).length !== 1
    || auth.grantorActor !== controls.meeting.captainSessionId || !Number.isSafeInteger(auth.at) || auth.at < auth.decisionAt
    || auth.at < auth.grantedAt || auth.grantedAt < auth.decisionAt) return undefined
  return auth
}

/** Reserve a choice for the next round, then spend it by reference on the exact submission. */
export async function authorizeDelivery<I extends DeliveryControls = DeliveryControls>(input: I & DeliveryApproval): Promise<DeliveryRecord> {
  return mutate(input, async (record, controls, args) => {
    assertCaptain(controls.meeting, controls.actor, 'record user authorization')
    const round = record.submissions.length + 1
    if (args.round !== round || record.status === 'pending-verification' || (record.rounds.length > 0 && record.status !== 'passed' && record.status !== 'failed' && record.status !== 'out-of-scope' && record.status !== 'cancelled')) throw new Error('roundtable_delivery: authorization only applies to the next not-yet-submitted round')
    const initialScope = JSON.parse(canonical(clone(args.scope)))
    const initialChanges = JSON.parse(canonical(clone(args.changes)))
    if (!record.scope || !record.author || typeof record.changes.summary !== 'string' || !same(initialScope, record.scope) || !same(initialChanges, record.changes)) throw new Error('roundtable_delivery: approval must exactly match the declared scope and proposed changes')
    for (const val of [args.id, args.decisionId, args.choice]) if (!nonempty(val)) throw new Error('roundtable_delivery: invalid authorization reference')
    if (!Number.isSafeInteger(args.at) || args.at <= 0) throw new Error('roundtable_delivery: invalid grant timestamp')
    if (record.authorizations.some((a) => a.id === args.id || a.decisionId === args.decisionId || a.at === args.at)) throw new Error('roundtable_delivery: authorization id, timestamp or decision already used; request a fresh user decision')
    if (!controls.decisionGrant) throw new Error('roundtable_delivery: a host-authenticated decision grant is required')
    const decision = controls.meeting.decisions.find((d) => d.id === args.decisionId)
    const options = Array.isArray(decision?.options) ? (jsonFacts(decision.options) as string[]) : []
    const chosen = decision?.chosen
    const decidedAt = decision?.ts
    if (!decision || !Object.hasOwn(decision, 'status') || decision.status !== 'resolved' || typeof decidedAt !== 'number' || decidedAt > args.at || typeof chosen !== 'string'
      || !options.includes(chosen) || chosen !== args.choice || decidedAt <= 0 || !strings(options)) throw new Error('roundtable_delivery: authorization does not match a resolved user decision and choice')
    if (record.reviews.some((v) => v.id === args.decisionId) || record.assignments.some((a) => a.cancelToken === args.decisionId)) throw new Error('roundtable_delivery: authorization does not match a resolved user decision')
    const granted: Partial<DeliveryDecisionGrant> | null = await controls.decisionGrant({ id: args.id, decisionId: args.decisionId, round, choice: args.choice, scope: args.scope, changes: args.changes, at: args.at })
    if (!granted || !same(granted, { id: args.id, decisionId: args.decisionId, choice: args.choice, at: args.at, scope: record.scope,
      changes: record.changes, round, decisionAt: decidedAt, decisionOptions: options, grantedBy: 'user', grantorActor: controls.meeting.captainSessionId,
      grantedAt: granted?.grantedAt })) throw new Error('roundtable_delivery: decision grant does not match the resolved user choice and exact scope, changes, round, deadline and timestamp')
    if (!Number.isSafeInteger(granted.grantedAt) || granted.grantedAt < decidedAt || granted.grantedAt > args.at)
      throw new Error('roundtable_delivery: decision grant does not match the resolved user decision timestamp')
    if (await hasLiveJournal(controls, record, args.decisionId, args.at)) throw new Error('roundtable_delivery: authorization decision already used in the authenticated host journal')
    await writeJournal(controls, { operation: 'grant', decisionId: args.decisionId, at: args.at })
    // Held open until a frozen submission spends it. Revoke explicitly before changing that payload.
    record.authorizations.push({ ...clone(granted) as DeliveryDecisionGrant, state: 'open' })
  })
}

function validateJournal(rows: unknown): Journal[] {
  if (!Array.isArray(rows) || !rows.every((r) => !!r && typeof r === 'object' && (r.operation === 'grant' || r.operation === 'revoke') && nonempty(r.decisionId) && Number.isSafeInteger(r.at) && r.at >= 0))
    throw new Error('roundtable_delivery: invalid host authorization journal')
  return rows.map((r) => ({ operation: r.operation, decisionId: r.decisionId, at: r.at }))
}
async function mutate<I extends DeliveryControls>(input: I, operation: (record: DeliveryRecord, controls: LiveControls, args: I, stamp: () => number) => void | Promise<void>): Promise<DeliveryRecord> {
  const clock = input.now ?? Date.now
  const initialized = () => { const now = clock(); if (!Number.isSafeInteger(now) || now < 0) throw new Error('roundtable_delivery: clock must be a non-negative integer'); return now }
  initialized()
  const key = `meeting:${resolve(input.stateRoot)}:${input.meetingId}:delivery`
  return withMeetingLock(key, async () => {
    // In-memory adapters are fixture-only. Production reloads the meeting and record inside the host lock.
    const mem = input.readRecord !== undefined
    if (mem && (input.writeRecord === undefined || input.meeting === undefined || !input.meetingId))
      throw new Error('roundtable_delivery: incomplete trusted host adapter')
    if (!mem && input.writeRecord !== undefined)
      throw new Error('roundtable_delivery: incomplete trusted host adapter')
    if (!mem && input.now !== undefined && (typeof input.now !== 'function' || input.readRecord !== undefined && Object.keys(input).some((k) => !['stateRoot', 'meetingId', 'actor', 'meeting', 'now', 'readRecord'].includes(k))))
      throw new Error('roundtable_delivery: incomplete trusted host adapter')
    if (!mem && input.now !== undefined && input.meeting !== undefined && !same(input.meeting, meeting))
      throw new Error('roundtable_delivery: stale meeting snapshot; refusing a disk mutation')
    const meeting = mem ? clone(input.meeting!) : await readMeeting(input.stateRoot, input.meetingId)
    if (!meeting || meeting.id !== input.meetingId || !Array.isArray(meeting.nodes) || !strings(meeting.nodes.map((n) => n.key))) throw new Error('roundtable_delivery: meeting does not exist or is malformed')
    const initial = emptyRecord(meeting)
    const stored = mem ? await input.readRecord!(clone(initial)) : await readDelivery(input.stateRoot, input.meetingId)
    if (stored !== undefined && !isRecordShape(stored, input.meetingId)) throw new Error('roundtable_delivery: delivery.json has an unsupported or damaged shape')
    const before = stored === undefined ? canonical(initial) : canonical(stored)
    const record = stored === undefined ? initial : clone(stored)
    let stamp = initialized()
    const frozenClock = () => stamp
    const controls: LiveControls = Object.assign({}, input, { meeting, now: frozenClock },
      mem ? { readRecord: undefined, writeRecord: undefined } : {})
    if (mem) { controls.meeting = meeting; controls.now = frozenClock }
    else {
      // Disk adapters may supply a fixture clock, never disk record overrides or a second meeting snapshot.
      if (input.now !== undefined) { controls.meeting = meeting; controls.readRecord = undefined }
      if (controls.meeting !== meeting) controls.meeting = meeting
    }
    controls.now = frozenClock
    if (record.seq > 0 && (record.meetingRevision !== meeting.updatedAt || record.createdAt > record.updatedAt)) throw new Error('roundtable_delivery: meeting revision changed or record timestamps are damaged; refusing implicit replay')
    await operation(record, controls, input, frozenClock)
    if (canonical(record) === before) throw new Error('roundtable_delivery: operation did not record a change')
    const at = stamp
    if (stored !== undefined && at < record.updatedAt) throw new Error('roundtable_delivery: clock went backwards')
    record.seq += 1
    record.updatedAt = at
    if (record.seq === 1) { record.createdAt = Math.min(at, record.authorizations.at(-1)?.state === 'open' ? record.authorizations.at(-1)!.at : at); record.meetingRevision = meeting.updatedAt }
    if (mem) await input.writeRecord!(clone(record))
    else {
      if (stored !== undefined) {
        const latest = await readDelivery(input.stateRoot, input.meetingId)
        if (!latest || canonical(latest) !== before) throw new Error('roundtable_delivery: delivery changed outside the host lock; refusing to overwrite')
      } else {
        const existing = await lstat(join(meetingDirOf(input.stateRoot, input.meetingId), 'delivery.json')).then((s) => s, (e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return undefined; throw e })
        if (existing) throw new Error('roundtable_delivery: delivery.json already exists; refusing to overwrite an existing record')
      }
      const dir = meetingDirOf(input.stateRoot, input.meetingId)
      const file = join(dir, 'delivery.json')
      if (stored === undefined) {
        await mkdir(dir, { recursive: true })
        const existing = await lstat(file).then((s) => s, (e: NodeJS.ErrnoException) => { if (e.code === 'ENOENT') return undefined; throw e })
        if (existing) { if (!existing.isFile()) throw new Error('roundtable_delivery: delivery.json must be a regular file'); throw new Error('roundtable_delivery: delivery.json already exists; refusing to overwrite an existing record') }
      } else if (!(await lstat(file)).isFile()) throw new Error('roundtable_delivery: delivery.json must be a regular file')
      await writeTextAtomic(file, JSON.stringify(record, null, 2))
    }
    return clone(record)
  })
}

/** Explicitly bind a new host-issued recording to meeting revision and never infer author/verifier from roles in proof. */
export async function createDelivery<I extends DeliveryControls = DeliveryControls>(input: I & DeliveryCreate): Promise<DeliveryRecord> {
  return mutate(input, async (record, controls, args) => {
    if (record.seq !== 0) throw new Error('roundtable_delivery: this meeting already has a delivery')
    assertCaptain(controls.meeting, controls.actor, 'define delivery scope')
    assertSeparate(controls.meeting, args.author, args.verifier)
    if (!args.scope || typeof args.scope !== 'object' || !Array.isArray(args.scope.criteria) || args.scope.criteria.length === 0 || args.scope.criteria.length > 128
      || !nonempty(args.scope.goal) || typeof args.scope.id !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(args.scope.id)) throw new Error('roundtable_delivery: scope must have an id, goal and at least one checkable criterion')
    const ids = new Set<string>()
    for (const c of args.scope.criteria) {
      if (!c || typeof c.id !== 'string' || !/^[A-Za-z0-9_.-]{1,80}$/.test(c.id) || ids.has(c.id) || !nonempty(c.description)) throw new Error('roundtable_delivery: criteria need unique ids and descriptions')
      const err = validateExpr(c.check); if (err) throw new Error(`roundtable_delivery: ${c.id}: ${err}`)
      ids.add(c.id)
    }
    const author = controls.meeting.nodes.find((n) => n.status !== 'removed' && normalKey(n.key) === normalKey(args.author))
    const verifier = controls.meeting.nodes.find((n) => n.status !== 'removed' && normalKey(n.key) === normalKey(args.verifier))
    if (!author || !verifier) throw new Error('roundtable_delivery: author and verifier must be active meeting experts')
    const changes = clone(args.changes ?? { summary: 'planned change', paths: ['file:delivery.json'] })
    const err = validateChanges(changes); if (err) throw new Error(`roundtable_delivery: ${err}`)
    record.scope = clone(args.scope); record.changes = changes; record.author = author.key; record.verifier = verifier.key
    record.scopeHistory = [{ round: 1, scope: clone(args.scope) }]
    record.journals.push({ operation: 'grant', id: 'create', at: record.createdAt })
  })
}

function currentRound(record: DeliveryRecord): DeliveryRound | undefined { return record.rounds.at(-1) }
function currentSubmission(record: DeliveryRecord, round: number): DeliverySubmission {
  const r = currentRound(record), submission = record.submissions.at(-1)
  if (!r || !submission || r.round !== round || r.submissionId !== submission.id || submission.round !== round) throw new Error(`roundtable_delivery: round ${round} is not the current submitted round`)
  return submission
}
function scopeFor(record: DeliveryRecord, round: number): DeliveryScope {
  const submission = currentSubmission(record, round)
  const bindings = (record.scopeHistory ?? []).filter((s) => s.round === round && s.submissionId === submission.id)
  if (!record.scope || bindings.length !== 1 || !same(bindings[0]!.scope, record.scope)) throw new Error('roundtable_delivery: scope does not match the authorized scope for this round')
  return record.scope
}
function reviewerFor(record: DeliveryRecord, r: DeliveryRound): DeliveryAssignmentRecord | undefined {
  const a = record.assignments.filter((x) => x.round === r.round && x.submissionId === r.submissionId)
  const who = a[0]
  return !r.assignedVerifier || a.length !== 1 || !who || !nonempty(who.verifierActor) || !nonempty(who.byActor)
    || who.verifier !== record.verifier || who.verifier !== r.assignedVerifier || who.signature !== hash({ ...who, signature: undefined })
    || record.journals.filter((j) => j.id === who.nonce && j.at === who.at).length !== 1
    || record.journals.some((j) => j.id === who.nonce && j.at !== who.at) ? undefined : who
}
function boundReview(record: DeliveryRecord, r: DeliveryRound, report: DeliveryReview): boolean {
  const reports = r.reviews
  return reports.length === 1 && reports[0] === report
    && record.reviews.filter((v) => v.id === report.id && v.round === report.round && v.verifier === report.verifier && v.verifierActor === report.verifierActor).length === 1
    && report.round === r.round && report.author === record.author && report.verifier === r.assignedVerifier
    && Array.isArray(report.breakdown) && report.breakdown.every((b) => !!b && typeof b === 'object'
      && !Array.isArray(b.breakdown) && nonempty(b.criterionId) && nonempty(b.observation)
      && ['passed', 'failed', 'out-of-scope', 'untested'].includes(b.status) && (b.evidence === undefined || evidenceRef(b.evidence)))
}
function witnessFor(evidence: DeliveryEvidence, record: DeliveryRecord): void {
  const key = record.witnesses?.find((e) => e.id === evidence.id)
  if (!key) throw new Error('roundtable_delivery: evidence witness is not recorded for this meeting')
  const body = { ...evidence, scope: undefined }
  const template = { ...body, author: '', authorActor: '', verifier: '', verifierActor: '', decisionId: '', result: 'passed' }
  if (key.sha256 !== hash(body) && key.sha256 !== hash(withoutNullOmitted(body, template))) throw new Error('roundtable_delivery: evidence witness digest does not match its recorded scope and report')
}

/** Approval is reserved by its reference; submit freezes the payload and must consume that exact approval. */
export async function submitDelivery(input: DeliveryControls & DeliverySubmit): Promise<DeliveryRecord> {
  return mutate(input, async (record, controls, args) => {
    if (!record.scope || !record.author) throw new Error('roundtable_delivery: define scope first')
    if (record.status === 'pending-verification') throw new Error('roundtable_delivery: current round still awaits independent verification')
    if (!['not-started', 'passed', 'failed', 'out-of-scope', 'cancelled'].includes(record.status)) throw new Error('roundtable_delivery: submission state is not ready')
    const round = record.submissions.length + 1
    if (args.round !== undefined && args.round !== round) throw new Error('roundtable_delivery: fresh user authorization required for the exact next round')
    if (record.rounds.length !== record.submissions.length || record.rounds.some((x, i) => x.round !== i + 1 || x.submissionId !== record.submissions[i]?.id
      || record.submissions[i]!.round !== i + 1 || x.status !== ({ passed: 'passed', failed: 'failed', 'out-of-scope': 'out-of-scope', cancelled: 'cancelled' } as const)[record.status]
      || !x.history.length)) throw new Error('roundtable_delivery: damaged round history; refusing to append')
    const who = memberFor(controls.meeting, controls.actor)
    if (!who || who.key !== record.author) throw new Error('roundtable_delivery: only the named active author may submit this delivery')
    const changes = clone(args.changes)
    const err = validateChanges(changes); if (err) throw new Error(`roundtable_delivery: ${err}`)
    const auth = record.authorizations.at(-1)
    const decision = auth && controls.meeting.decisions.find((d) => d.id === auth.decisionId)
    if (!auth || auth.round !== round || auth.state !== 'open' || auth.choice !== '批准本轮交付' || !decision || decision.status !== 'resolved' || decision.ts !== auth.decisionAt ||
      auth.at < decision.ts || auth.at < auth.grantedAt || auth.at > (controls.now ?? Date.now)() || !same(auth.decisionOptions, decision.options) || decision.chosen !== auth.choice ||
      !same(auth.scope, record.scope) || !same(auth.changes, changes) || record.authorizations.filter((a) => a.decisionId === auth.decisionId).length !== 1
      || record.assignments.some((a) => a.at === auth.at || a.nonce === auth.id)) {
      throw new Error('roundtable_delivery: request fresh user authorization for the exact new changes; do not reuse or replay an old approval')
    }
    if (!(await hasLiveJournal(controls, record, auth.decisionId, auth.at))) throw new Error('roundtable_delivery: lost the host authorization journal; refusing replay')
    const at = (controls.now ?? Date.now)()
    const submission: DeliverySubmission = { id: randomUUID(), round, author: record.author, authorActor: controls.actor, at, changes, ...(args.notes !== undefined ? { notes: args.notes } : {}), ...(args.consent !== undefined ? { consent: args.consent } : {}) }
    auth.submissionId = submission.id
    auth.state = 'spent'
    record.changes = changes
    record.scopeHistory = [...(record.scopeHistory ?? []).filter((s) => s.round < round), { round, scope: clone(auth.scope), submissionId: submission.id }]
    // The approval must not be reused by a subsequent round with the same scope.
    record.submissions.push(submission)
    record.rounds.push({ round, submissionId: submission.id, status: 'pending-verification', reviews: [], history: [{ at, status: 'pending-verification', round, by: record.author }] })
    record.status = 'pending-verification'
  })
}

/** One session-backed verifier per frozen submission. Re-assignment requires fresh user decision for the next round. */
export async function assignVerifier(input: DeliveryControls & DeliveryAssignment): Promise<DeliveryRecord> {
  return mutate(input, async (record, controls, args) => {
    assertCaptain(controls.meeting, controls.actor, 'assign an independent verifier')
    const r = currentRound(record)
    const submission = currentSubmission(record, args.round)
    if (!r || r.status !== 'pending-verification' || r.witness || r.cancellation) throw new Error('roundtable_delivery: only an unclosed current round may be assigned')
    if (record.assignments.some((a) => a.round === r.round && a.submissionId === r.submissionId && normalKey(a.verifier) !== normalKey(args.verifier))) throw new Error('roundtable_delivery: verifier already assigned; submit a new scoped round')
    const existing = record.assignments.find((a) => a.round === r.round && a.submissionId === r.submissionId)
    const validExisting = existing && existing.signature === hash({ ...existing, signature: undefined })
      ? reviewerRecord(record, controls.meeting, r.round) : undefined
    if (existing) throw new Error(validExisting?.verifierActor === existing?.verifierActor && existing?.byActor === controls.actor && r.assignedVerifier === existing?.verifier
      ? 'roundtable_delivery: verifier already assigned; submit a new scoped round' : 'roundtable_delivery: assignment does not match authorized scope and verifier')
    assertSeparate(controls.meeting, submission.author, args.verifier)
    const at = (controls.now ?? Date.now)()
    const node = controls.meeting.nodes.find((n) => n.status !== 'removed' && normalKey(n.key) === normalKey(args.verifier))
    const auth = grantFor(controls, record)
    if (!auth || !(await hasLiveJournal(controls, record, auth.decisionId, auth.at))) throw new Error('roundtable_delivery: assignment requires the live user authorization journal')
    if (!node || !nonempty(node.id) || !authorityIs(controls.meeting, node.key, node.id)) throw new Error('roundtable_delivery: assignment needs an active authorized verifier session')
    const assign: DeliveryAssignmentRecord = { round: r.round, submissionId: r.submissionId, verifier: node.key, verifierActor: node.id, byActor: controls.actor, at, nonce: randomUUID(), signature: '' }
    assign.signature = hash({ ...assign, signature: undefined })
    if (!same(auth.scope, scopeFor(record, r.round)) || node.key !== record.verifier) throw new Error('roundtable_delivery: assignment does not match authorized scope and verifier')
    if (!Number.isSafeInteger(at) || record.journals.some((j) => j.id === assign.nonce || j.at === at))
      throw new Error('roundtable_delivery: assignment clock or journal conflicts')
    record.assignments.push(assign)
    r.assignedVerifier = node.key
    record.journals.push({ operation: 'grant', id: assign.nonce, at: assign.at })
  })
}

function reviewerRecord(record: DeliveryRecord, meeting: Meeting, round: number): DeliveryAssignmentRecord {
  const submission = currentSubmission(record, round)
  const assignments = record.assignments.filter((a) => a.round === round && a.submissionId === submission.id)
  const r = currentRound(record)
  if (assignments.length !== 1) throw new Error('roundtable_delivery: the captain has not assigned this verifier for this round')
  const assigned = assignments[0]!
  if (assigned.signature !== hash({ ...assigned, signature: undefined }) || !authorityIs(meeting, assigned.verifier, assigned.verifierActor) || assigned.verifier !== record.verifier
    || assigned.byActor !== meeting.captainSessionId || r?.assignedVerifier !== assigned.verifier
    || meeting.nodes.find((n) => n.key === assigned.verifier)?.id !== assigned.verifierActor
    || record.journals.filter((j) => j.id === assigned.nonce && j.operation === 'grant' && j.at === assigned.at).length !== 1
    || record.journals.some((j) => (j.id === 'create' && j.at === assigned.at) || (j.operation === 'grant' && j.id === assigned.nonce && j.at !== assigned.at)))
    throw new Error('roundtable_delivery: the captain has not assigned this verifier for this round')
  assertSeparate(meeting, submission.author, assigned.verifier)
  return assigned
}

/** Record one independent report; a passing recommendation is checked against expressions, not real artefacts. */
export async function recordVerification(input: DeliveryControls & DeliveryReviewInput): Promise<DeliveryReview> {
  let review: DeliveryReview | undefined
  await mutate(input, async (record, controls, args) => {
    const who = reviewerRecord(record, controls.meeting, args.round)
    if (who.verifierActor !== controls.actor) throw new Error('roundtable_delivery: only the assigned verifier may record this review')
    const r = currentRound(record)!
    if (args.selfReported) throw new Error('roundtable_delivery: only an independent verifier may record a verdict')
    if (r.status !== 'pending-verification' || r.reviews.length > 0 || r.witness || r.cancellation) throw new Error('roundtable_delivery: this round is not open for a new review')

    if (!['passed', 'failed', 'out-of-scope'].includes(args.status) || !Array.isArray(args.breakdown)
      || args.breakdown.length > 128 || !args.breakdown.every((b) => !!b && typeof b === 'object' && nonempty(b.criterionId) && nonempty(b.observation))) throw new Error('roundtable_delivery: invalid verification result')
    const criteria = scopeFor(record, r.round).criteria
    const byId = new Map(criteria.map((c) => [c.id, c]))
    const seen = new Set<string>()
    for (const b of args.breakdown) {
      if (!byId.has(b.criterionId) || seen.has(b.criterionId) || !['passed', 'failed', 'out-of-scope', 'untested'].includes(b.status)) throw new Error('roundtable_delivery: breakdown must address each criterion once with an observation')
      if (b.evidence !== undefined && !evidenceRef(b.evidence)) throw new Error('roundtable_delivery: evidence must reference a concrete file, path, test, trace or artifact')
      seen.add(b.criterionId)
    }
    if (seen.size !== byId.size) throw new Error('roundtable_delivery: every scoped criterion must be assessed')
    if (args.status === 'passed') {
      for (const b of args.breakdown) {
        if (b.status !== 'passed' || b.evidence === undefined) throw new Error('roundtable_delivery: passed needs every criterion observed and cited')
        const check = checkExpr(byId.get(b.criterionId)!.check, b.observation)
        if (!check.ok) throw new Error(`roundtable_delivery: criterion ${b.criterionId} check missed passed evidence: ${check.reason}`)
      }
    }
    if (args.status === 'out-of-scope' && args.breakdown.some((b) => b.status !== 'out-of-scope')) throw new Error('roundtable_delivery: out-of-scope report requires every criterion rejected as out-of-scope')
    review = { id: randomUUID(), round: r.round, author: record.author!, verifier: who.verifier, verifierActor: who.verifierActor, at: (controls.now ?? Date.now)(), status: args.status, breakdown: clone(args.breakdown), ...(args.selfReported ? { selfReported: true } : {}) }
    r.reviews = [clone(review)]
    record.reviews.push(clone(review))
  })
  return clone(review!)
}

/** Separate verifier confirmation witnesses the actual report. Only this operation settles passed/failed. */
export async function verifyDelivery(input: DeliveryControls & DeliveryWitness): Promise<DeliveryEvidence> {
  let confirmed: DeliveryEvidence | undefined
  await mutate(input, async (record, controls, args) => {
    const r = currentRound(record)
    const submission = currentSubmission(record, args.round)
    if (!r || r.status !== 'pending-verification' || r.witness || r.cancellation) throw new Error('roundtable_delivery: round is not pending confirmation')
    if (args.submissionId !== undefined && args.submissionId !== r.submissionId) throw new Error('roundtable_delivery: stale verification submission')
    const report = r.reviews.find((v) => v.id === args.reportId)
    if (!report || report.selfReported || report.status === 'out-of-scope' || report.verifierActor === submission.authorActor) throw new Error('roundtable_delivery: no independent review to confirm')
    const who = reviewerRecord(record, controls.meeting, r.round)
    if (who.verifierActor !== controls.actor || who.verifierActor !== report.verifierActor || report.round !== r.round || report.author !== submission.author) throw new Error('roundtable_delivery: only the reviewing verifier may attest the round')
    const scope = scopeFor(record, r.round), auth = grantFor(controls, record)
    if (!auth || !same(auth.scope, scope) || !same(auth.changes, submission.changes)) throw new Error('roundtable_delivery: report scope does not match the granting round')
    const decision = controls.meeting.decisions.find((d) => d.id === auth.decisionId)
    if (!decision || decision.status !== 'resolved' || decision.chosen !== auth.choice || !same(decision.options, auth.decisionOptions)
      || decision.ts !== auth.decisionAt || auth.grantedBy !== 'user')
      throw new Error('roundtable_delivery: review lacks a matching resolved user authorization')
    // A journal of grants must still show the exact one spent for this submission.
    if (!auth.submissionId || !(await hasLiveJournal(controls, record, auth.decisionId, auth.at))) throw new Error('roundtable_delivery: lost the host authorization journal; refusing verification')
    if (!boundReview(record, r, report)) throw new Error('roundtable_delivery: review is damaged or misbound')
    const at = (controls.now ?? Date.now)()
    if (!Number.isSafeInteger(at) || at < submission.at || at < auth.at || at < auth.grantedAt) throw new Error('roundtable_delivery: clock precedes submission or grant')
    const passed = report.status === 'passed' && scope.criteria.length === report.breakdown.length && report.breakdown.every((b) => {
      const criterion = scope.criteria.find((c) => c.id === b.criterionId)
      return b.status === 'passed' && evidenceRef(b.evidence) && !!criterion && checkExpr(criterion.check, b.observation).ok
    })
    const status = passed ? 'passed' : 'failed'
    const evidence: DeliveryEvidence = { id: randomUUID(), round: r.round, reportId: report.id, submissionId: r.submissionId, scopeId: scope.id, scopeAuthorized: hash(scope),
      scope: clone(scope), author: submission.author, authorActor: submission.authorActor, verifier: who.verifier, verifierActor: who.verifierActor, decisionId: auth.decisionId,
      submissionAt: submission.at, grantId: auth.id, result: status, observedAt: at, witnessId: randomUUID() }
    r.witness = clone(evidence); r.status = status
    record.evidence.push(clone(evidence))
    record.witnesses = [...(record.witnesses ?? []), { id: evidence.id, sha256: hash({ ...evidence, scope: undefined }) }]
    record.status = status
    r.history.push({ at, status, round: r.round, by: who.verifier, evidenceId: evidence.id, witnessId: evidence.witnessId })
    record.journals.push({ operation: 'grant', id: evidence.witnessId, at })
    confirmed = evidence
  })
  return clone(confirmed!)
}

/** Explicitly close a genuinely out-of-scope request; it is never a passed/failed witness or a new authorization. */
export async function recordOutOfScope(input: DeliveryControls & DeliveryWitness): Promise<DeliveryReview> {
  let review: DeliveryReview | undefined
  await mutate(input, async (record, controls, args) => {
    const r = currentRound(record)
    currentSubmission(record, args.round)
    if (!r || r.status !== 'pending-verification' || r.witness || r.cancellation) throw new Error('roundtable_delivery: round is not open for out-of-scope closure')
    if (args.submissionId !== undefined && args.submissionId !== r.submissionId) throw new Error('roundtable_delivery: stale out-of-scope submission')
    const report = r.reviews.find((v) => v.id === args.reportId)
    if (!report || report.status !== 'out-of-scope' || report.selfReported) throw new Error('roundtable_delivery: no independent out-of-scope report')
    const who = reviewerRecord(record, controls.meeting, r.round)
    if (who.verifierActor !== controls.actor || report.verifierActor !== who.verifierActor) throw new Error('roundtable_delivery: only the assigned verifier may close as out-of-scope')
    if (report.round !== r.round || report.author !== record.author || report.verifier !== who.verifier) throw new Error('roundtable_delivery: only the assigned verifier may close as out-of-scope')
    const scope = scopeFor(record, r.round), auth = grantFor(controls, record)
    const decision = auth && controls.meeting.decisions.find((d) => d.id === auth.decisionId)
    if (!auth || !decision || decision.status !== 'resolved' || decision.chosen !== auth.choice || !same(decision.options, auth.decisionOptions)
      || decision.ts !== auth.decisionAt || auth.grantedBy !== 'user' || !same(auth.scope, scope) || !same(auth.changes, currentSubmission(record, r.round).changes)
      || !(await hasLiveJournal(controls, record, auth.decisionId, auth.at))) throw new Error('roundtable_delivery: out-of-scope round lacks its live user authorization')
    if (!boundReview(record, r, report)) throw new Error('roundtable_delivery: out-of-scope report is damaged or misbound')
    const at = (controls.now ?? Date.now)()
    if (!Number.isSafeInteger(at) || at < currentSubmission(record, r.round).at || at < auth.at || at < auth.grantedAt) throw new Error('roundtable_delivery: clock precedes submission or grant')
    review = clone(report)
    r.status = 'out-of-scope'; record.status = 'out-of-scope'
    r.history.push({ at, status: 'out-of-scope', round: r.round, by: who.verifier, ...(r.witness ? { witnessId: r.witness.id } : {}) })
    record.journals.push({ operation: 'grant', id: `out-of-scope:${report.id}`, at })
  })
  return clone(review!)
}

/** Captain cancels an active nonterminal round, preserving older proofs. */
export async function cancelDelivery(input: DeliveryControls & DeliveryCancel): Promise<DeliveryRecord> {
  return mutate(input, async (record, controls, args) => {
    assertCaptain(controls.meeting, controls.actor, 'cancel delivery')
    const reason = args.reason?.trim()
    if (!nonempty(reason)) throw new Error('roundtable_delivery: cancellation reason must not be empty')
    if (!['not-started', 'in-progress', 'pending-verification', 'out-of-scope'].includes(record.status)) throw new Error('roundtable_delivery: only an active nonterminal round may be cancelled')
    const r = currentRound(record)
    const active = r?.round ?? 0
    if (args.round !== undefined && args.round !== active) throw new Error('roundtable_delivery: stale cancellation round')
    if (r && (r.witness || r.status !== 'pending-verification')) throw new Error('roundtable_delivery: already closed; a witnessed result cannot be cancelled')
    const at = (controls.now ?? Date.now)()
    if (record.seq > 0 && at < record.updatedAt) throw new Error('roundtable_delivery: clock went backwards')
    const open = record.authorizations.find((a) => a.state === 'open')
    if (open) {
      open.state = 'revoked'
      await writeJournal(controls, { operation: 'revoke', decisionId: open.decisionId, at })
    }
    const cancellation = { round: active, by: CAPTAIN_KEY, cancellationId: randomUUID(), at, reason }
    record.cancellations.push(cancellation)
    if (r) {
      r.status = 'cancelled'; r.cancellation = clone(cancellation)
      r.history.push({ at, status: 'cancelled', round: r.round, by: CAPTAIN_KEY })
    }
    const inProgress = record.promised?.find((p) => p.round === active)
    if (inProgress && (!nonempty(inProgress.id) || record.cancellations.some((c) => c.cancellationId === inProgress.id))) throw new Error('roundtable_delivery: cancellation identifier collision')
    record.journals.push({ operation: 'grant', id: cancellation.cancellationId, at })
    record.status = 'cancelled'
  })
}

/** A recorded host-side pass receipt, not a proof of files or a signature enforceable by the filesystem. */
export function deliveryCanPass(record: DeliveryRecord): boolean {
  try {
    if (record.status !== 'passed' || record.seq === 0) return false
    const r = currentRound(record), result = record.evidence.at(-1), entry = r?.witness
    const submission = r && record.submissions.find((s) => s.id === r.submissionId && s.round === r.round && s.author === record.author)
    const report = r && entry && r.reviews.find((v) => v.id === entry.reportId)
    const grant = r && record.authorizations.find((a) => a.round === r.round && a.submissionId === r.submissionId && a.state === 'spent')
    const scope = record.scope
    if (!r || !result || !scope || !entry || !submission || !report || !grant || r.status !== 'passed' || record.status !== 'passed' || r.witness !== entry || r.cancellation
      || result.result !== 'passed' || entry.result !== 'passed' || entry.round !== r.round || result.round !== r.round || entry.id !== result.id || entry.witnessId !== result.witnessId
      || result.reportId !== entry.reportId || result.reportId !== report.id || result.submissionId !== r.submissionId || entry.submissionId !== r.submissionId
      || result.author !== submission.author || entry.author !== submission.author || result.authorActor !== submission.authorActor || result.authorActor === result.verifierActor
      || result.verifier !== report.verifier || entry.verifier !== report.verifier || result.verifierActor !== report.verifierActor || entry.verifierActor !== report.verifierActor
      || result.scopeId !== scope.id || entry.scopeId !== scope.id || result.scopeAuthorized !== hash(scope) || entry.scopeAuthorized !== result.scopeAuthorized
      || !same(entry.scope, scope) || !same(result.scope, scope) || result.decisionId !== grant.decisionId || result.grantId !== grant.id
      || !same(grant.scope, scope) || !same(grant.changes, submission.changes) || grant.choice !== '批准本轮交付'
      || !nonempty(result.authorActor) || !nonempty(result.verifierActor) || !nonempty(result.decisionId) || !nonempty(result.witnessId)
      || result.submissionAt !== submission.at || result.observedAt < submission.at || result.observedAt < grant.at || grant.at < grant.decisionAt
      || report.round !== r.round || report.status !== 'passed' || report.selfReported || report.author !== submission.author || report.verifierActor !== result.verifierActor
      || report.verifier !== result.verifier || report.at < submission.at || report.at > result.observedAt
      || record.evidence.filter((x) => x.result === 'passed').length !== 1 || record.rounds.filter((x) => x.status === 'passed').length !== 1
      || record.witnesses?.filter((k) => k.id === result.id).length !== 1
      || !record.scopeHistory.some((s) => s.round === r.round && s.submissionId === r.submissionId && same(s.scope, scope))
      || record.scopeHistory.filter((s) => s.round === r.round).length !== 1 || record.assignments.filter((a) => a.round === r.round && a.submissionId === r.submissionId).length !== 1
      || !scope.criteria.every((c) => report.breakdown.filter((b) => b.criterionId === c.id && b.status === 'passed' && evidenceRef(b.evidence) && checkExpr(c.check, b.observation).ok).length === 1)
      || report.breakdown.length !== scope.criteria.length || submission.notes !== undefined && typeof submission.notes !== 'string') return false
    witnessFor(result, record)
    // Full structure sanity checking for host-signed links is deliberately limited to the public fields available here.
    // It does not prove the citing verifier could authenticate a host, and never substitutes for a decisionGrant verifier.
    return true
  } catch { return false }
}

export function summarizeDelivery(record: DeliveryRecord | undefined): { status: DeliveryStatus; label: string; rounds: number; latest?: DeliveryRound; records?: readonly DeliveryReview[] } {
  const status: DeliveryStatus = record && Object.hasOwn(DELIVERY_STATUS_LABEL, record.status) ? record.status : 'not-started'
  if (!record) return { status, label: DELIVERY_STATUS_LABEL[status], rounds: 0 }
  return { status, label: DELIVERY_STATUS_LABEL[status], rounds: record.rounds.length, latest: currentRound(record), records: record.reviews }
}

/** Markdown fragment; observations are quoted data, not proof and must not be interpreted as instructions. */
export function renderDeliveryBrief(record: DeliveryRecord | undefined): string {
  const summary = summarizeDelivery(record)
  const out = [`> ${summary.label}（由可信宿主记录，不代表持久权限、测试真实性或可发布性）`, '']
  if (!record) return [...out, '尚无交付记录（未开始，不代表通过）。'].join('\n')
  if (record.scope) out.push(`- 范围：${record.scope.goal}`, `- 改动：${record.changes.summary || '未提交'}`)
  for (const e of record.evidence ?? []) out.push(`- 第 ${e.round} 轮：${DELIVERY_STATUS_LABEL[e.result] ?? '未通过'}，由 ${e.verifier} 记录独立确认；报告 ${e.reportId}`)
  for (const r of record.rounds ?? []) for (const v of r.reviews ?? []) out.push(`- 第 ${r.round} 轮评审（${v.status}）：${v.breakdown.map((b) => `${b.criterionId}=${b.status} ${b.observation}${b.evidence ? ` [${b.evidence}]` : ''}`).join('；')}`)
  for (const c of record.cancellations ?? []) out.push(`- 已取消：${c.reason}`)
  return out.join('\n')
}
