/**
 * 持久证据注释与宿主机接入边界。本模块不代表真实工具执行器已经安装。
 *
 * - `registerEvidenceHypothesis` 仅保存有来源的不变主张版本。
 * - `annotateEvidence` 只保存引用；它不会使 `status` 从 `reported` 改变。
 * - `normalizeRunnerCapture` / `importVerifiedCapture` 是给受控工具 wrappers 的接点。
 *   可信数据必须来自宿主机在执行管线中捕获的规范化完成记录；模型工具
 *   不可直接暴露此导入函数或模型输入中的 passed=true。
 * - `EvidencePort` 必须由已审阅的 host 适配器注入；没有安装、撤回安装或
 *   重放失败时，既往数据既不丢失也不呈现为已认证。
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createEvidenceIndex, parseEvidenceClaim } from './evidence-records.ts'
import type { Claim, EvidenceReceipt, EvidenceStatusReport } from './evidence-records.ts'
import { writeTextAtomic, withMeetingLock } from './state.ts'

/** 仅此模块可写入；重置 meeting 目录时也应删除。 */
export const EVIDENCE_FILE = 'evidence.json'
const TOTAL = 512
const VERSIONS = 64
const EVENTS = 1024
const MAX_BYTES = 3 * 1024 * 1024
const COMMON = ['sessionId', 'meetingId', 'actorId', 'executionId', 'round', 'definition', 'claim', 'result', 'completionTime', 'tested', 'output'] as const
const plain = (x: unknown): x is Record<string, any> => x !== null && typeof x === 'object' && !Array.isArray(x)
const validId = (x: unknown, max = 512): x is string => typeof x === 'string' && x.trim() !== '' && x.length <= max && !/[\u0000-\u001f\u007f\uD800-\uDFFF]/.test(x)
const time = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= 8.64e15
const exactKeys = (x: object, allowed: readonly string[], present: readonly string[]): boolean => {
  const k = Object.keys(x)
  return k.every(t => allowed.includes(t)) && present.every(t => Object.hasOwn(x, t))
}
const sameJSON = (a: unknown, b: unknown): boolean => serializeJSON(a, 0, true) === serializeJSON(b, 0, true)
function serializeJSON(x: unknown, depth = 0, anyObject = false): string {
  if (depth > 64) throw new TypeError('evidence: nested value')
  if (x === null || typeof x === 'string' || typeof x === 'boolean') return JSON.stringify(x)
  if (typeof x === 'number') { if (!Number.isFinite(x)) throw new TypeError('evidence: non-finite number'); return Object.is(x, -0) ? '0' : String(x) }
  if (Array.isArray(x)) return `[${x.map(v => serializeJSON(v, depth + 1, true)).join(',')}]`
  if (!plain(x) || (!anyObject && Object.getPrototypeOf(x) !== Object.prototype && Object.getPrototypeOf(x) !== null)) throw new TypeError('evidence: JSON data required')
  for (const key of Object.keys(x)) { const d = Object.getOwnPropertyDescriptor(x, key); if (!d || !d.enumerable || !('value' in d)) throw new TypeError('evidence: accessor rejected') }
  return `{${Object.keys(x).sort().map(k => `${JSON.stringify(k)}:${serializeJSON(x[k], depth + 1, anyObject)}`).join(',')}}`
}
/** 用于有界数据的幂等键，不是凭证或签名。 */
export function evidenceFingerprint(x: unknown): string { return createHash('sha256').update(serializeJSON(x, 0, true)).digest('hex') }

/** 仅由核心管线从实际执行取得，不由模型工具命令参数传入。 */
export interface RunnerCapture {
  readonly sessionId: string
  readonly meetingId: string
  readonly actorId: string
  readonly round: number
  /** Host 为该次唯一规范化 completion 分配的 opaque token。 */
  readonly executionId: string
  /** 这次执行实际解析／运行的 ToolDefinition（或可信快照）。 */
  readonly definition: Readonly<{ name: string; description?: string; parameters?: unknown }>
  readonly claim: Claim
  readonly result: 'passed' | 'failed' | 'inconclusive'
  readonly completionTime: number
  /** 被实际检验的产物，存在时须与 claim.scope 对应。 */
  readonly tested?: Readonly<{ id: string; digest: string; revision?: string }>
  /** 从宿主机实际 completion 提取的规范化证据输出。 */
  readonly output?: string
}
export type EvidenceBinding = Omit<RunnerCapture, 'actorId' | 'round' | 'executionId'> & { readonly captureId: string }
/** 已审阅 host adapter 必须验证生产会话、作者和写盘权限。它必须活在真实 host 进程。 */
export interface ReviewedEvidenceAdapter {
  readonly installationId: string
  authenticate(receipt: EvidenceReceipt, binding: EvidenceBinding): boolean
}
/** 含身份与认证的 port 实例。认证端不得从模型输入建档。 */
export interface EvidencePort {
  readonly adapters: readonly ReviewedEvidenceAdapter[]
  /** 返回该项的 host 捕获的原始规范化 completion，不是 receipt 的复制。 */
  sourceOf(capture: Readonly<{ sessionId: string; receipt: EvidenceReceipt }>): RunnerCapture | undefined
}
type AttachmentSlot = { closed: boolean; current?: EvidencePort }
const livePorts = new WeakMap<object, AttachmentSlot>()
/**
 * 真实 host 启动／扩展激活时调用一次。传入的 attachment 是 host 持有、
 * 非模型可见的生命周期句柄；适配器必须是审阅代码捕获的对象。返回 port
 * 只给管线代码使用。重新加载时先 revoke 它再建立新实例。
 */
export function installEvidencePort(attachment: object, adapters: readonly ReviewedEvidenceAdapter[], sourceOf: EvidencePort['sourceOf']): EvidencePort {
  if (!attachment || typeof attachment !== 'object' || livePorts.has(attachment) || !Array.isArray(adapters) || adapters.length < 1 || typeof sourceOf !== 'function') throw new TypeError('evidence: host attachment and reviewed adapter collection required')
  if (adapters.some(a => !a || typeof a !== 'object' || !validId(a.installationId) || typeof a.authenticate !== 'function') || new Set(adapters.map(a => a.installationId)).size !== adapters.length) throw new TypeError('evidence: distinct named adapters required')
  const port: EvidencePort = Object.freeze({ adapters: Object.freeze([...adapters]), sourceOf })
  livePorts.set(attachment, { closed: false, current: port })
  return port
}
/** 幂等关闭端口实例；不删除已存记录，此后不再获得活跃认证。 */
export function revokeEvidencePort(attachment: object): void {
  const slot = livePorts.get(attachment)
  if (slot) { slot.closed = true; delete slot.current }
}
function isLive(attachment: unknown, port: EvidencePort): boolean {
  if (!attachment || typeof attachment !== 'object') return false
  const slot = livePorts.get(attachment)
  return !!slot && !slot.closed && slot.current === port
}

export type EvidenceActor = Readonly<{ kind: 'captain' | 'node'; sessionId: string; meetingId: string; meetingDir: string; nodeKey?: string }>
function actorShape(a: unknown): a is EvidenceActor {
  return plain(a) && (a.kind === 'captain' || a.kind === 'node') && validId(a.sessionId) && validId(a.meetingId) && validId(a.meetingDir) &&
    (a.kind === 'captain' ? a.nodeKey === undefined && exactKeys(a, ['kind', 'sessionId', 'meetingId', 'meetingDir'], ['kind', 'sessionId', 'meetingId', 'meetingDir']) : validId(a.nodeKey))
}
/** 调用方依据真正的会话到 meeting 映射，不用模型输入的 actor。 */
export async function locateEvidenceActor(sessionId: string, meeting: Readonly<{ id: string; meetingDir: string; captainSessionId: string; nodes: readonly Readonly<{ id?: string; key: string; status?: string }>[] }>): Promise<EvidenceActor | undefined> {
  if (!validId(sessionId) || !validId(meeting?.id) || !validId(meeting.meetingDir)) return undefined
  if (meeting.captainSessionId === sessionId) return { kind: 'captain', sessionId, meetingId: meeting.id, meetingDir: meeting.meetingDir }
  const node = meeting.nodes.find(n => n.id === sessionId && n.status !== 'removed')
  return node && validId(node.key) ? { kind: 'node', sessionId, meetingId: meeting.id, meetingDir: meeting.meetingDir, nodeKey: node.key } : undefined
}

interface Provenance { readonly at: number; readonly round: number; readonly sender: string; readonly role: 'captain' | 'node'; readonly nodeKey?: string; readonly sessionId: string }
interface StoredVersion { readonly claim: Claim; readonly by: Provenance }
interface Testing { readonly captureId: string; readonly text: string; readonly binding: EvidenceBinding; readonly definition: EvidenceBinding['definition']; readonly installationId: string; readonly at: number; readonly authenticated: true }
interface SourceEntry { readonly kind: 'verified'; readonly text: string; readonly record: Testing }
type Citation = { readonly id: string; readonly text: string; readonly versionId: string; readonly citedReceiptId?: string; readonly at: number }
type Event = { kind: 'capture-rejected' | 'citation' | 'verification-lapsed'; at: number; text: string; id?: string }
interface Journal { schema: 1; meetingId: string; claims: { id: string; versions: StoredVersion[] }[]; receipts: { verified: SourceEntry[]; annotations: Citation[] }; events: Event[] }
const blank = (id: string): Journal => ({ schema: 1, meetingId: id, claims: [], receipts: { verified: [], annotations: [] }, events: [] })
const keyLock = (dir: string, id: string): string => `evidence-host:${JSON.stringify([dir, id])}`
const meetingDir = (dir: string, meetingId: string, actor: EvidenceActor): boolean => validId(dir) && validId(meetingId) && actorShape(actor) && actor.meetingId === meetingId && actor.meetingDir === dir
const senderOf = (actor: EvidenceActor): string => actor.kind === 'captain' ? 'captain' : actor.nodeKey!

function testValid(x: unknown): x is Testing {
  if (!plain(x) || !exactKeys(x, ['captureId', 'text', 'binding', 'definition', 'installationId', 'at', 'authenticated'], ['captureId', 'text', 'binding', 'definition', 'installationId', 'at', 'authenticated']) || !validId(x.captureId) || !validId(x.text, 8000) || !validId(x.installationId) || !time(x.at) || x.authenticated !== true) return false
  const b = x.binding
  return plain(b) && exactKeys(b, ['sessionId', 'meetingId', 'captureId', 'definition', 'claim', 'result', 'completionTime', 'tested', 'output'], ['captureId', 'sessionId', 'meetingId', 'claim', 'result', 'completionTime', 'definition']) &&
    testCaptureShape(b as EvidenceBinding) && plain(x.definition) && sameJSON(x.definition, b.definition)
}
function stringOrUndefined(x: unknown, limit: number, nonempty = false): boolean { return x === undefined || typeof x === 'string' && (nonempty ? x.trim().length > 0 : true) && x.length <= limit && !/[\uD800-\uDFFF]/.test(x) }
function testCaptureShape(b: EvidenceBinding): boolean {
  if (!validId(b.captureId) || !validId(b.sessionId) || !validId(b.meetingId) || !['passed', 'failed', 'inconclusive'].includes(b.result) || !time(b.completionTime) || !stringOrUndefined(b.output, 65536) || !plain(b.definition) || !exactKeys(b.definition, ['name', 'description', 'parameters'], ['name']) || !validId(b.definition.name) || !stringOrUndefined(b.definition.description, 16384)) return false
  if (b.tested !== undefined && (!plain(b.tested) || !exactKeys(b.tested, ['id', 'digest', 'revision'], ['id', 'digest']) || !validId(b.tested.id) || !validId(b.tested.digest, 4096) || !stringOrUndefined(b.tested.revision, 4096, true))) return false
  try {
    const parsed = parseEvidenceClaim(b.claim)
    const isDeep = (a: unknown, c: unknown): boolean => Array.isArray(a) ? Array.isArray(c) && a.length === c.length && a.every((v, i) => isDeep(v, c[i])) : a && typeof a === 'object' ? !!c && typeof c === 'object' && !Array.isArray(c) && Object.keys(a).length === Object.keys(c).length && Object.entries(a).every(([k, v]) => Object.hasOwn(c, k) && isDeep(v, (c as Record<string, unknown>)[k])) : a === c
    return isDeep(b.claim, parsed)
  } catch { return false }
}
function versionValid(x: unknown): x is StoredVersion {
  if (!plain(x) || !exactKeys(x, ['claim', 'by'], ['claim', 'by'])) return false
  const p = x.by
  if (!plain(p) || !exactKeys(p, ['at', 'round', 'sender', 'role', 'nodeKey', 'sessionId'], ['at', 'sender', 'role', 'sessionId']) || !time(p.at) || !Number.isSafeInteger(p.round) || p.round < 0 || !validId(p.sender) || !validId(p.sessionId) || (p.role !== 'captain' && p.role !== 'node') || (p.role === 'node' && !validId(p.nodeKey))) return false
  try { parseEvidenceClaim(x.claim); return true } catch { return false }
}
function projectReceipt(b: EvidenceBinding): EvidenceReceipt {
  return { kind: 'evidence-receipt', receiptId: b.captureId, claim: parseEvidenceClaim(b.claim), result: b.result, ...(b.output === undefined ? {} : { output: b.output }) }
}
function readFail(error: unknown): string | undefined { return (error as any)?.code === 'ENOENT' ? undefined : '存储文件不可读或校验失败：未验证其内容' }
async function readJournal(dir: string, id: string): Promise<{ journal?: Journal; error?: string }> {
  let raw: string
  try { raw = await readFile(join(dir, EVIDENCE_FILE), 'utf8') } catch (e) { const error = readFail(e); return error ? { error } : { journal: blank(id) } }
  if (raw.length > MAX_BYTES) return { error: '存储文件超过大小限制' }
  try {
    const j = JSON.parse(raw)
    if (!plain(j) || !exactKeys(j, ['schema', 'meetingId', 'claims', 'receipts', 'events'], ['schema', 'meetingId', 'claims', 'receipts', 'events']) || j.schema !== 1 || j.meetingId !== id || !Array.isArray(j.claims) || !Array.isArray(j.events) || !plain(j.receipts) || !exactKeys(j.receipts, ['verified', 'annotations'], ['verified', 'annotations']) || !Array.isArray(j.receipts.verified) || !Array.isArray(j.receipts.annotations)) return { error: '存储文件结构错误' }
    if (j.claims.reduce((n: number, c: any) => n + c.versions.length, 0) + j.receipts.verified.length + j.receipts.annotations.length > TOTAL || j.events.length > EVENTS) return { error: '存储文件超出配额' }
    const versions = new Set<string>()
    for (const c of j.claims as any[]) {
      if (!plain(c) || !exactKeys(c, ['id', 'versions'], ['id', 'versions']) || !validId(c.id) || !Array.isArray(c.versions) || c.versions.length === 0 || c.versions.length > VERSIONS) return { error: '主张分组无效' }
      for (const v of c.versions) if (!versionValid(v) || v.claim.id !== c.id || versions.has(v.claim.versionId)) return { error: '版本记录无效' }; else versions.add(v.claim.versionId)
    }
    const ids = new Set<string>()
    for (const s of j.receipts.verified) if (!plain(s) || !exactKeys(s, ['kind', 'text', 'record'], ['kind', 'text', 'record']) || s.kind !== 'verified' || !validId(s.text, 8000) || !testValid(s.record) || ids.has(s.record.captureId)) return { error: '检查记录无效' }; else ids.add(s.record.captureId)
    for (const s of j.receipts.annotations) if (!plain(s) || !exactKeys(s, ['id', 'text', 'versionId', 'citedReceiptId', 'at'], ['id', 'text', 'versionId', 'at']) || !validId(s.id) || !validId(s.text, 8000) || !validId(s.versionId) || !versions.has(s.versionId) || s.citedReceiptId !== undefined && !validId(s.citedReceiptId) || !time(s.at) || !stringOrUndefined(s.text, 8000)) return { error: '引用无效' }
    for (const e of j.events) if (!plain(e) || !exactKeys(e, ['kind', 'at', 'text', 'id'], ['kind', 'at', 'text']) || !['capture-rejected', 'citation', 'verification-lapsed'].includes(e.kind) || !time(e.at) || !validId(e.text, 4096) || !stringOrUndefined(e.id, 512, true)) return { error: '事件记录无效' }
    return { journal: j as Journal }
  } catch { return { error: '存储文件不是有效 JSON 证据' } }
}
async function writeJournal(dir: string, j: Journal): Promise<void> {
  await mkdir(dir, { recursive: true })
  await writeTextAtomic(join(dir, EVIDENCE_FILE), JSON.stringify(j, null, 2))
}
async function mutate(dir: string, meetingId: string, actor: EvidenceActor, op: (j: Journal) => void): Promise<void> {
  await withMeetingLock(keyLock(dir, meetingId), async () => {
    const { journal: j, error } = await readJournal(dir, meetingId); if (!j) throw new Error(`evidence: ${error}`)
    op(j); await writeJournal(dir, j)
  })
}
const count = (j: Journal): number => j.claims.reduce((n, c) => n + c.versions.length, 0) + j.receipts.verified.length + j.receipts.annotations.length

/** 登记不可变名称的假设版本。任何语义或运行器变更必须给新 versionId，也需独立 claim ID 表示 scope 改变。 */
export async function registerEvidenceHypothesis(input: Readonly<{ dir: string; meetingId: string; actor: EvidenceActor; claim: Claim; at?: number; round?: number }>): Promise<{ claim: Claim; duplicate: boolean }> {
  const { dir, meetingId, actor, at = Date.now(), round = 0 } = input
  const claim = parseEvidenceClaim(input.claim)
  if (!meetingDir(dir, meetingId, actor) || !time(at) || !Number.isSafeInteger(round) || round < 0) throw new TypeError('evidence: invalid host context')
  let duplicate = false
  await mutate(dir, meetingId, actor, j => {
    const old = j.claims.flatMap(c => c.versions).find(v => v.claim.versionId === claim.versionId)
    if (old) { if (!sameJSON(old.claim, claim)) throw new Error('evidence: version ID already used for modified claim'); duplicate = true; return }
    const group = j.claims.find(c => c.id === claim.id)
    if (count(j) >= TOTAL || group && group.versions.length >= VERSIONS) throw new Error('evidence: quota reached')
    if (group && !group.versions.every(v => v.claim.check === claim.check && sameJSON(v.claim.scope, claim.scope))) throw new Error('evidence: scope or runner change requires a new claim id')
    const { sessionId, nodeKey } = actor
    const by: Provenance = { at, round, sender: senderOf(actor), sessionId, role: actor.kind, ...(nodeKey === undefined ? {} : { nodeKey }) }
    if (group) group.versions.push({ claim, by }); else j.claims.push({ id: claim.id, versions: [{ claim, by }] })
  })
  return { claim, duplicate }
}

/** 引用仅保存到显式版本，不影响状态；用户可看到原文和来源。 */
export async function annotateEvidence(input: Readonly<{ dir: string; meetingId: string; actor: EvidenceActor; versionId: string; text: string; receiptId?: string; at?: number }>): Promise<{ id: string; duplicate: boolean; status: 'citation' }> {
  const { dir, meetingId, actor, versionId, text, receiptId, at = Date.now() } = input
  if (!validId(versionId) || !validId(text, 8000) || !stringOrUndefined(text, 8000) || receiptId !== undefined && !validId(receiptId) || !time(at)) throw new TypeError('evidence: invalid annotation')
  const id = evidenceFingerprint({ meetingId, versionId, text, receiptId })
  if (!meetingDir(dir, meetingId, actor)) throw new TypeError('evidence: invalid host context')
  let duplicate = false
  await mutate(dir, meetingId, actor, j => {
    if (!j.claims.some(c => c.versions.some(v => v.claim.versionId === versionId))) throw new Error('evidence: unknown claim version')
    if (j.receipts.annotations.some(s => s.id === id)) { duplicate = true; return }
    if (count(j) >= TOTAL || j.events.length >= EVENTS) throw new Error('evidence: quota reached')
    j.receipts.annotations.push({ id, text, versionId, ...(receiptId === undefined ? {} : { citedReceiptId: receiptId }), at })
    j.events.push({ kind: 'citation', at, text: id, ...(receiptId === undefined ? {} : { id: receiptId }) })
  })
  return { id, duplicate, status: 'citation' }
}

/** 验证并深复制受控 host capturer 的输出；不把引用当 receipt。 */
export function normalizeRunnerCapture(capture: RunnerCapture): Readonly<{ claim: Claim; binding: EvidenceBinding; receipt: EvidenceReceipt; definition: EvidenceBinding['definition'] }> {
  if (!plain(capture) || !exactKeys(capture, COMMON, COMMON.filter(k => k !== 'tested' && k !== 'output')) || !validId(capture.sessionId) || !validId(capture.meetingId) || !validId(capture.actorId) || !Number.isSafeInteger(capture.round) || capture.round < 0 || capture.tested !== undefined && !plain(capture.tested)) throw new TypeError('evidence: malformed captured record')
  const claim = parseEvidenceClaim(capture.claim)
  const binding: EvidenceBinding = { captureId: capture.executionId, sessionId: capture.sessionId, meetingId: capture.meetingId, claim, result: capture.result, completionTime: capture.completionTime,
    definition: { name: capture.definition.name, ...(capture.definition.description === undefined ? {} : { description: capture.definition.description }), ...(capture.definition.parameters === undefined ? {} : { parameters: capture.definition.parameters }) },
    ...(capture.tested === undefined ? {} : { tested: { id: capture.tested.id, digest: capture.tested.digest, ...(capture.tested.revision === undefined ? {} : { revision: capture.tested.revision }) } }), ...(capture.output === undefined ? {} : { output: capture.output }) }
  if (!testCaptureShape(binding)) throw new TypeError('evidence: malformed captured result')
  return { claim, binding, receipt: projectReceipt(binding), definition: { ...binding.definition } }
}

/** 仅真实 host 可调用：捕获须由内部工具执行管线产生，并发导入亦幂等；重复工具 invocation/伪造 hash 不独立。 */
export async function importVerifiedCapture(input: Readonly<{ dir: string; meetingId: string; actor: EvidenceActor; capture: RunnerCapture; port: EvidencePort; attachment: object; at?: number }>): Promise<{ accepted: boolean; reason: string }> {
  const { dir, meetingId, actor, capture, port, attachment, at = Date.now() } = input
  if (!meetingDir(dir, meetingId, actor) || !time(at) || !plain(port)) throw new TypeError('evidence: invalid host context')
  let answer: { accepted: boolean; reason: string } = { accepted: false, reason: 'not confirmed' }
  await mutate(dir, meetingId, actor, j => {
    const normalized = normalizeRunnerCapture(capture); const b = normalized.binding; const claim = normalized.claim
    const refuse = (kind: Event['kind'], info: string): void => {
      if (j.events.length >= EVENTS) throw new Error('evidence: quota reached')
      j.events.push({ kind, at, text: info, ...(validId(b.captureId) ? { id: b.captureId } : {}) }); answer = { accepted: false, reason: info }
    }
    if (b.meetingId !== meetingId || b.sessionId !== actor.sessionId || capture.actorId !== actor.sessionId) return refuse('capture-rejected', 'meeting/session identity mismatch')
    const current = j.claims.find(c => c.id === claim.id)?.versions.at(-1)
    if (!current || !sameJSON(current.claim, claim) || current.by.sessionId !== actor.sessionId || current.by.role !== actor.kind || current.by.sender !== senderOf(actor) || claim.check !== b.definition.name) return refuse('capture-rejected', 'capture does not bind current registered version, runner, and sender')
    if (b.tested && b.tested.id !== claim.scope.id) return refuse('capture-rejected', 'tested artifact id does not match claim scope')
    if (j.receipts.verified.some(s => s.record.captureId === b.captureId)) return refuse('capture-rejected', 'duplicate completion is not an independent test')
    if (!isLive(attachment, port)) return refuse('capture-rejected', 'no live reviewed host adapter')
    let original: RunnerCapture | undefined
    try { original = port.sourceOf({ sessionId: actor.sessionId, receipt: projectReceipt(b) }) } catch { original = undefined }
    if (!plain(original)) return refuse('capture-rejected', 'host did not supply original normalized completion')
    try {
    if (!validId(original.actorId) || original.actorId !== actor.sessionId || original.sessionId !== actor.sessionId || original.meetingId !== meetingId || !Number.isSafeInteger(original.round) || original.round < 0 || !sameJSON(normalizeRunnerCapture(original).binding, b)) return refuse('capture-rejected', 'capture differs from host original normalized completion')
    } catch { return refuse('capture-rejected', 'host original is malformed') }
    let admitted = false; let audited = ''
    try {
      const raw = port.sourceOf({ sessionId: actor.sessionId, receipt: projectReceipt(b) })
      if (plain(raw) && raw.executionId === b.captureId) {
        for (const a of port.adapters) if (a.authenticate(projectReceipt(b), b) === true) { admitted = true; audited = a.installationId; break }
      }
    } catch { admitted = false }
    if (!isLive(attachment, port) || !admitted) return refuse('capture-rejected', 'no live reviewed authenticator confirmed this capture')
    if (count(j) >= TOTAL) return refuse('capture-rejected', 'journal quota reached')
    j.receipts.verified.push({ kind: 'verified', text: `${senderOf(actor)} @ ${claim.versionId}: ${b.definition.name} ${b.result}`, record: { captureId: b.captureId, text: `${senderOf(actor)} @ ${claim.versionId}: ${b.definition.name} ${b.result}`, binding: b, definition: normalized.definition, installationId: audited, at, authenticated: true } })
    answer = { accepted: true, reason: 'reviewed capture bound to current version' }
  })
  return answer
}

/** 从原数据与 port 实时重证并导出；不兼容／未认证不会删除磁盘记录。 */
export async function evidenceHostView(dir: string, meetingId: string, replay?: { port: EvidencePort; attachment: object }): Promise<{ schema: 1; meetingId: string; view: 'snapshot' | 'unavailable'; unavailable?: true; claims: { id: string; versionId: string; assertion: string; scope: Claim['scope']; check: string; status: string; reason?: string; provenance: Record<string, unknown>[]; observations?: Record<string, unknown>[] }[]; annotations: Citation[]; events: Event[]; replay: 'reviewed host replay' | 'unavailable-not-verified'; explanation: string }> {
  const { journal: j, error } = await readJournal(dir, meetingId)
  const explanation = 'reported 仅代表主张；not-tested 表示没有当前版本的受验检查；supported/contradicted 是已认证的 reported outcomes；unknown 涵盖证据冲突/inconclusive/待补。actual test time = completionTime；验证成功只说明受控执行身份/内容绑定，不证明主张事实为真或判官独立。'
  if (!j) return { schema: 1, meetingId, view: 'unavailable', unavailable: true, claims: [], annotations: [], events: [], replay: 'unavailable-not-verified', explanation: `${error}; ${explanation}` }
  const auth = replay?.attachment; const port = replay?.port; const active = plain(port) && isLive(auth, port)
  const admitted = new Map<string, Testing>(); const lapsed: Testing[] = []
  for (const s of j.receipts.verified) {
    const record = s.record; const b = record.binding; const originalId = record.captureId
    let ok = false; let rawCapture: RunnerCapture | undefined
    if (active) try {
      rawCapture = port.sourceOf({ sessionId: b.sessionId, receipt: projectReceipt(b) })
      const same = plain(rawCapture) && rawCapture.sessionId === b.sessionId && rawCapture.meetingId === meetingId && rawCapture.actorId === b.sessionId && Number.isSafeInteger(rawCapture.round) && rawCapture.round >= 0 && rawCapture.executionId === b.captureId && sameJSON(normalizeRunnerCapture(rawCapture).binding, b)
      const claim = parseEvidenceClaim(b.claim)
      const history = j.claims.find(c => c.id === claim.id)?.versions
      const exactVersion = history?.find(v => v.claim.versionId === claim.versionId)
      // 捕获的 completionTime 必须晚于/等于已登记版本时间。它仍仅在当前版本匹配时支持它。
      const registered = !!exactVersion && sameJSON(exactVersion.claim, claim) && exactVersion.by.sessionId === b.sessionId
      const atTime = history?.filter(v => v.by.at <= b.completionTime).at(-1)
      ok = !!same && registered && atTime?.claim.versionId === claim.versionId && b.definition.name === claim.check && port.adapters.some(a => { try { return a.authenticate(projectReceipt(b), b) === true } catch { return false } })
    } catch { ok = false }
    if (ok) admitted.set(originalId, record); else lapsed.push(record)
  }
  const projection = (c: { readonly id: string; readonly versions: readonly StoredVersion[] }): { claim: Claim; status: EvidenceStatusReport; label: string; reason?: string } => {
    const current = c.versions.at(-1)!.claim
    const index = createEvidenceIndex({ isTrustedReceipt: r => {
      const b = admitted.get(r.receiptId)?.binding
      return !!b && r.claim.id === current.id && r.claim.versionId === current.versionId && sameJSON(projectReceipt(b), r)
    } })
    index.register(current)
    for (const record of admitted.values()) try { index.record(projectReceipt(record.binding)) } catch { /* mismatch is not a status input */ }
    const status = index.status(current.id, current.versionId)
    const reason = 'reason' in status ? status.reason : undefined
    const label = status.status === 'supported' ? 'supported' : status.status === 'contradicted' ? 'contradicted' : status.status === 'unknown' ? 'unknown' : reason === 'no-receipts' ? (lapsed.length || j.events.some(e => e.kind === 'capture-rejected') ? 'reported' : 'not-tested') : 'reported'
    return { claim: current, status, label, reason: label === 'reported' ? '当前版本没有匹配的已认证检查，仅有历史报告或未认证观察' : reason }
  }
  const claims = j.claims.map(c => {
    const p = projection(c)
    return { id: c.id, versionId: p.claim.versionId, assertion: p.claim.assertion, scope: p.claim.scope, check: p.claim.check, status: p.label, reason: p.reason,
      provenance: c.versions.map(v => ({ versionId: v.claim.versionId, recordedAt: v.by.at, round: v.by.round, sender: v.by.sender, sessionId: v.by.sessionId })),
      observations: p.status.receipts.map(r => { const rec = admitted.get(r.receiptId)!; const b = rec.binding; return { status: r.result, time: b.completionTime, versionId: b.claim.versionId, captureId: r.receiptId, sender: b.sessionId, check: b.definition.name, scope: b.claim.scope, tested: b.tested, output: b.output } })
    }
  })
  // 历史重放失败的事件不落盘；带时戳与 captureId 的未认证快照供用户排查。
  const events = [...j.events, ...lapsed.flatMap(r => [{ kind: 'verification-lapsed' as const, at: r.at, text: 'replay did not authenticate original recorded completion; excluded from status', id: r.captureId }])]
  return { schema: 1, meetingId, view: 'snapshot', claims, annotations: j.receipts.annotations, events, replay: active ? 'reviewed host replay' : 'unavailable-not-verified', explanation }
}
