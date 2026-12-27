/**
 * Independent solving is a standalone, captain-owned JSON ledger, not an agent
 * launcher or a wired RoundTable tool. It records frozen public prompts,
 * separately sealed answers, rubric checks and disputes. No shell commands or
 * model arguments are executed; a trusted host registers a checker explicitly.
 *
 * Trust boundary: this module records identifications, content digests, source
 * quotes and local serialized writes. Those are provenance checks, NOT proof
 * of provider-side non-disclosure, independent execution, honesty or real user
 * authority. Never pass this privileged handle to an expert; the host must
 * keep answers isolated until sealing and verify user cards, real runs and
 * trusted checker closures itself. Its lock is process-local. Scoring records
 * are only deterministic projections over records the host supplies.
 */
import { createHash } from 'node:crypto'
import { mkdir, readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { meetingDirOf, sanitizeKey, stateRootOf, withMeetingLock, writeTextAtomic } from './state.ts'

export const SOLVE_SCHEMA_VERSION = 1 as const
export type SolveAuthority = 'captain' | 'user'
export interface SolveRuntime {
  workspace: string
  meetingId: string
  stateDir?: string
  now?: () => number
  /**
   * Host-managed capabilities, never serialized and never obtained from model args:
   * `verifyAuthority(ref)` returns true only for a real decision-card/user answer
   * actually bound to this meeting; `checkers[hash]` resolves a pre-registered
   * trusted pure checker for a frozen rubric.
   */
  verifyAuthority?: (decisionRef: string) => boolean | Promise<boolean>
  /** Trusted host preparation: return the exact in-memory runner for this
   * frozen rubric identity, never from a model argument. */
  bindCheck?: (arbiter: {
    readonly meetingId: string; readonly round: number; readonly rubricHash: string; readonly rulesHash: string
    readonly rubricDigest: string; readonly rubric: readonly SolveRubricItem[]; readonly checker: SolveCheckerSnapshot
  }) => SolveCheckVerifier | undefined
  /** Trusted host identity record for a sealed answer and its checker closure. */
  resolveExecution?: (answer: {
    readonly meetingId: string; readonly round: number; readonly slot: string
    readonly answerHash: string; readonly author?: SolveAuthor
  }) => { readonly author?: SolveAuthor; readonly execution?: { invocationId: string; messageSource: string; parentSessionId?: string; artifacts?: readonly string[] } } | undefined
  checkers?: Record<string, {
    readonly id: string
    readonly version: string
    readonly text: string
    readonly author?: SolveRoleIdentity
    readonly rubricHash: string
    readonly subject?: 'question' | 'answer'
    readonly checkers?: readonly SolveCheckVerifier[]
    /** Sync: one frozen answer, one criterion at a time. No ledger/context. */
    readonly run?: (input: string, criterionId: string) => SolveCheckVerdict | string
  }>
}
export interface SolveAuthor { key: string; provider?: string; model?: string; route?: string }
export interface SolveRoleIdentity extends SolveAuthor { executionInvocationId?: string; parentSessionId?: string }
export interface SolveConstraint { id: string; text: string }
export interface SolveCriterion extends SolveConstraint { verify: 'check' | 'evidence'; weight?: number }
export interface SolveMaterial {
  id: string
  /** Read-only input explicitly intended to be shared in plaintext. */
  text: string
  public: true
}
export interface DefineRulesInput {
  question: string
  criteria: SolveCriterion[]
  constraints?: SolveConstraint[]
  materials?: SolveMaterial[]
  /** Opaque host reference to an actual user instruction/decision, if needed. */
  decisionRef?: string
}
export interface ClaimRoundInput { number: number; task?: string }
export interface SolveSource { materialId: string; quote: string; line?: number }
export interface SolveEvidence { id: string; text: string; source?: SolveSource; runId?: string }
export interface SubmitAnswerInput {
  round: number
  slot: string
  output: string
  evidence?: SolveEvidence[]
  unknowns?: string[]
  /** Captain-recorded provenance, not the model's self-report. */
  author?: SolveAuthor
  /** Optional host invocation identifiers for independence/routing audit. */
  execution?: { invocationId?: string; parentSessionId?: string; messageSource?: string; artifacts?: readonly string[] }
}
export interface SolveCheckVerdict {
  status: 'pass' | 'fail' | 'unknown' | 'error'
  detail: string
  /** Flags from the registered checker; a pass still requires trusted host run records. */
  observed?: boolean
  reproduced?: boolean
}
export interface SolveCheckRule { description: string; minScore?: number }
export interface SolveRubricItem extends SolveConstraint { criterionId: string; weight: number; check?: SolveCheckRule }
export interface SolveCheckerSnapshot {
  id: string
  version: string
  text: string
  author?: SolveRoleIdentity
  subject: 'question' | 'answer'
  rulesHash: string
  checkers?: SolveNestedChecker[]
}
export interface SolveNestedChecker extends SolveCheckVerifier { readonly id: string; readonly version: string; readonly text: string; readonly author: SolveRoleIdentity }
export interface SolveRubricRecord {
  id: number
  round: number
  at: number
  rulesHash: string
  rubric: SolveRubricItem[]
  rubricHash: string
  checker: SolveCheckerSnapshot
  evaluator?: SolveRoleIdentity
}
export interface SolveChecker {
  id: string
  version: string
  text: string
  author?: SolveRoleIdentity
  /** `question` checks the public task (answer-independent); `answer` checks one answer. */
  subject?: 'question' | 'answer'
  checkers?: SolveChecker[]
  run?: (input: string, criterionId: string) => SolveCheckVerdict | string
}
export interface LockEvaluationInput {
  round: number
  rubric: SolveRubricItem[]
  checker: SolveChecker
  /** The different author/role responsible for this evaluation. */
  evaluator?: SolveRoleIdentity
  /** Caller confirms an existing rubric snapshot was read before locking it. */
  reference?: { text: string; sha256: string } | { evaluationId: number }
}
export interface SolveCriterionResult {
  criterionId: string
  /** Only evidence-type results can be adjudicated without a runnable check. */
  met?: boolean
  score?: number
  unknown?: boolean
  /** Collector's trace passed through the evaluator; quotes checked on read. */
  evidence?: SolveEvidence[]
  /** Host-stamped after the evaluator actually reviewed these open audits. */
  reviewedAuditIds?: number[]
}
export interface EvaluateAnswerInput {
  round: number
  slot: string
  evaluationId: number
  /** Supplied by an independent evaluator; a result text for evidence criteria. */
  results?: SolveCriterionResult[]
  /** Separate evidence collected by the checker/evaluator. */
  evidence?: SolveEvidence[]
  /** Open audit ids actually reviewed by this independent evaluator. */
  reviewedAuditIds?: number[]
  evaluator?: SolveRoleIdentity
  /** Host-recorded independent evaluator identity, not a model argument. */
  resolutionReview?: SolveRoleIdentity
  /** Host-trusted checker capture, used only to repair a previously missing runner. */
  checker?: SolveChecker
  text?: string
  runId?: string
}
export interface SolveAuditInput {
  round: number
  slot: string
  challenges?: {
    kind: 'counterexample' | 'dispute'
    id?: string
    text: string
    /** Targeted prior challenge ID (same round and slot only). */
    challengeId?: number
    evidence: SolveEvidence[]
  }[]
  /** Withdrawing requires a target; no implicit majority. */
  disposition?: 'unverified' | 'withdraw' | 'revise-pending'
  reason?: string
  evaluator?: SolveRoleIdentity
}
export interface MakeResolutionInput {
  round: number
  slot?: string
  authority?: SolveAuthority
  decisionRef?: string
  evaluator?: SolveRoleIdentity
  reason: string
}
export interface UnresolvedConflict { round: number; slot: string; auditId: number; challengeId: number; reason: string }
export interface SolveRecommendation {
  slot: string
  evaluationId: number
  evaluationHash: string
  rubricHash: string
  answerHash: string
  evidence: string[]
}
export interface SolveResolution {
  id: number
  round: number
  roundHash: string
  at: number
  state: 'recommended' | 'unresolved'
  /** Stored resolutions are explicit captain/user acts; projections are captain-side. */
  authority: SolveAuthority
  reason: string
  recommended?: SolveRecommendation
  unresolved: UnresolvedConflict[]
  satisfied: { id: string; score: number }[]
  /** Same actual routes combined; is NOT a count of independent thinkers or votes. */
  independentRoutes: string[]
  /** User identity only if authenticated by the host binding. */
  userDecision?: { decisionRef: string }
  reviewedBy?: SolveRoleIdentity
  recheckOf?: number
}
export interface SolveBudget {
  calls: number
  inputChars: number
  authorInputChars: number
  /** Logical operations in this ledger, not provider usage or billing. */
  limit?: { maxCalls?: number; maxInputChars?: number }
  exhausted?: boolean
  maxElapsedMs?: number
  startedAt?: number
}
export interface SolveBudgetLimit { maxCalls?: number; maxInputChars?: number; maxElapsedMs?: number; exhausted?: boolean }
export interface SolveState {
  schemaVersion: typeof SOLVE_SCHEMA_VERSION
  meetingId: string
  rules?: DefineRulesInput & { lockedAt: number; hash: string }
  ruleHistory: (DefineRulesInput & { hash: string; lockedAt: number })[]
  rounds: SolveRound[]
  answers: Record<string, SolveAnswer[]>
  evaluators: SolveRubricRecord[]
  evaluations: SolveEvaluation[]
  audits: SolveAudit[]
  resolution: SolveResolution
  resolutions: SolveResolution[]
  budget: SolveBudget
  updatedAt: number
}
export interface SolveRound extends ClaimRoundInput {
  createdAt: number
  sealedAt?: number
  rulesHash?: string
  seal?: { rulesHash: string; hashes: Record<string, string> }
  /** Sealed answer fingerprints plus path/rules/judge bindings, not a vote count. */
  roundHash?: string
}
export interface SolveAnswer {
  id: number
  round: number
  slot: string
  output: string
  evidence: SolveEvidence[]
  unknowns: string[]
  author?: SolveAuthor
  authorPacket: { slot: string; publicTask: PublicSolveTask }
  authorPacketHash: string
  execution?: { invocationId?: string; parentSessionId?: string; messageSource?: string; artifacts?: string[] }
  submittedAt: number
  locks?: string[]
  sealedAt?: number
}
export interface PublicSolveTask {
  question: string
  criteria: SolveCriterion[]
  constraints: SolveConstraint[]
  materials: SolveMaterial[]
  ruleHash: string
}
export interface SolveExecution { invocationId?: string; parentSessionId?: string; messageSource?: string; artifacts?: string[] }
export interface AuthorPacket {
  slot: string
  publicTask: PublicSolveTask
  /** Content-addressed public input a separate host runner can hand its guest. */
  packetSha256: string
}
export interface SolveCheckVerifier {
  readonly id: string
  readonly version: string
  readonly text: string
  readonly author?: SolveRoleIdentity
  readonly subject?: 'question' | 'answer'
  readonly checkers?: readonly SolveCheckVerifier[]
  readonly run?: (input: string, criterionId: string) => SolveCheckVerdict | string
}
export interface SolveEvaluation {
  id: number
  round: number
  slot: string
  evaluationId: number
  roundHash: string
  reviewedAuditIds?: number[]
  answerHash: string
  rulesHash: string
  rubricHash: string
  inputHash: string
  at: number
  results?: SolveCriterionResult[]
  evidence?: SolveEvidence[]
  text?: string
  runId?: string
  evaluator?: SolveRoleIdentity
  resolutionReview?: SolveRoleIdentity
  rubric?: { checklist: SolveRubricItem[]; checker: SolveCheckerSnapshot }
  checks?: SolveCheckRecord[]
  hash: string
}
export interface SolveCheckRecord extends SolveCheckVerdict { itemId: string; criterionId: string }
export interface SolveAudit {
  id: number
  round: number
  slot: string
  roundHash: string
  at: number
  disposition: 'unverified' | 'withdraw' | 'revise-pending'
  reason?: string
  evaluator?: SolveRoleIdentity
  challenges: { id: number; kind: 'counterexample' | 'dispute'; text: string; evidence: SolveEvidence[]; challengeId?: number }[]
  hash: string
}
export class SolveError extends Error {
  readonly code: string
  constructor(code: string, message: string) {
    super(message)
    this.code = code
    this.name = 'SolveError'
  }
}
type Data = Record<string, unknown>
const hasOwn = (s: SolveState, name: string): boolean => Object.prototype.hasOwnProperty.call(s.answers, name)
const answerAt = (s: SolveState, round: number, slot: string): SolveAnswer | undefined => {
  const name = key(round, slot)
  return s.answers[name]?.[0]
}
const error = (code: string, message: string): never => { throw new SolveError(code, message) }
const obj = (v: unknown, field: string): Data => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v)) ? v as Data : error('INVALID_INPUT', `${field} must be an object`)
const txt = (v: unknown, field: string): string => typeof v === 'string' && v.trim() !== '' ? v : error('INVALID_INPUT', `${field} must be non-empty text`)
const optTxt = (v: unknown, field: string): string | undefined => v === undefined ? undefined : txt(v, field)
const arr = <T = unknown>(v: unknown, field: string, optional = false): T[] => {
  if (v === undefined && optional) return []
  if (!Array.isArray(v)) return error('INVALID_INPUT', `${field} must be an array`)
  return v as T[]
}
const clone = <T>(v: T): T => structuredClone(v)
const optionals = (v: object): Data => Object.fromEntries(Object.entries(v).filter(([, item]) => item !== undefined))
const canonical = (v: unknown): unknown => Array.isArray(v) ? v.map(canonical)
  : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v as Data).sort().map(k => [k, canonical((v as Data)[k])]))
    : v
const hashText = (s: string): string => createHash('sha256').update(s, 'utf8').digest('hex')
const hash = (v: unknown): string => hashText(JSON.stringify(canonical(v === undefined ? null : v)))
const slotOf = (slot: unknown): string => {
  txt(slot, 'slot')
  return /[\\/\x00-\x1f]|\.\./.test(slot as string) || slot === 'user' ? error('INVALID_INPUT', 'invalid slot key') : slot as string
}
const key = (round: number, slot: string): string => `${round}:${slot}`
const unique = (values: string[], field: string): void => {
  if (new Set(values).size !== values.length) error('DUPLICATE_ID', `${field} contains duplicate ids`)
}
const routeKey = (a?: SolveAuthor): string => a === undefined ? 'local:unattested'
  : `${a.route ?? a.provider ?? 'local'}:${a.model ?? 'unattested'}:${a.key}`
const answerPayload = (a: SolveAnswer): string => String(a.slot)
function authorOf(v: unknown, optional = false): SolveAuthor | undefined {
  if (v === undefined && optional) return undefined
  const a = obj(v, 'author')
  const record: SolveAuthor = { key: txt(a.key, 'author.key') }
  if (record.key === 'user' || record.key === 'captain') error('INVALID_AUTHOR', 'user/captain are authority roles, not expert identities')
  for (const field of ['provider', 'model', 'route'] as const) {
    if (a[field] !== undefined) record[field] = txt(a[field], `author.${field}`)
  }
  return record
}
function authorJSON(v: unknown, field: string, optional = true): SolveAuthor | undefined {
  if (v === undefined && optional) return undefined
  const a = obj(v, field)
  const record: SolveAuthor = { key: txt(a.key, `${field}.key`) }
  if (record.key === 'user' || record.key === 'captain') error('INVALID_AUTHOR', `${field} cannot impersonate user/captain`)
  for (const prop of ['provider', 'model', 'route'] as const) if (a[prop] !== undefined) record[prop] = txt(a[prop], `${field}.${prop}`)
  return record
}
function evList(v: unknown, field: string, optional = false): SolveEvidence[] {
  const entries = arr(v, field, optional)
  if (entries.length === 0) error('MISSING_EVIDENCE', `${field} requires traceable evidence`)
  const out: SolveEvidence[] = []
  for (const raw of entries) {
    const e = obj(raw, `${field}[]`)
    const one: SolveEvidence = { id: txt(e.id, `${field}.id`), text: txt(e.text, `${field}.text`) }
    if (e.source !== undefined) {
      const s = obj(e.source, `${field}.source`)
      one.source = { materialId: txt(s.materialId, 'source.materialId'), quote: txt(s.quote, 'source.quote') }
      if (s.line !== undefined) {
        if (!Number.isInteger(s.line) || (s.line as number) < 1) error('INVALID_EVIDENCE', 'source.line must be a positive integer')
        one.source.line = s.line as number
      }
    }
    if (e.runId !== undefined) one.runId = txt(e.runId, `${field}.runId`)
    out.push(one)
  }
  unique(out.map(e => e.id), field)
  return out
}
function optRunId(v: unknown, field = 'runId'): string | undefined {
  const runId = optTxt(v, field)
  if (runId !== undefined && (runId.trim() === '.' || runId.trim() === '..' || /[\\/\x00-\x1f]|^(?:[a-z]:|\/)/i.test(runId)))
    error('INVALID_INPUT', `${field} must be a relative invocation identifier, not a path`)
  return runId
}
const checkerRun = (v: unknown, field = 'checker.run'): ((input: string, criterionId: string) => SolveCheckVerdict | string) | undefined =>
  v === undefined ? undefined : typeof v === 'function' ? v as (input: string, criterionId: string) => SolveCheckVerdict | string
    : error('INVALID_CHECKER', `${field} must be a pure synchronous callback from trusted host code`)
function roleIdentity(value: unknown, field: string, optional: true): SolveRoleIdentity | undefined
function roleIdentity(value: unknown, field: string, optional?: false): SolveRoleIdentity
function roleIdentity(v: unknown, field: string, optional = false): SolveRoleIdentity | undefined {
  if (v === undefined && optional) return undefined
  const out: SolveRoleIdentity = authorJSON(v, field)!
  const raw = obj(v, field)
  for (const prop of ['executionInvocationId', 'parentSessionId'] as const) out[prop] = optRunId(raw[prop], `${field}.${prop}`)
  return out
}
const same = (left: unknown, right: unknown): boolean => hash(left) === hash(right)
// The rubric snapshot excludes the runner. Public registrations must be keyed
// by that rubric hash, and their recorded metadata must still match the lock.
type SolveRegisteredChecker = {
  id: string; version: string; text: string; author?: SolveRoleIdentity; rulesHash?: string; subject?: SolveChecker['subject']; checkers?: readonly SolveCheckVerifier[]
  rubricHash?: string; run?: (input: string, criterionId: string) => SolveCheckVerdict | string
}
function reply(ok: boolean, s?: SolveState, detail?: string): object {
  return { ok, ...(s ? { state: s } : {}), ...(detail ? { message: detail } : {}) }
}

/**
 * Captain-side engine. Public methods take plain JSON-like arguments. Do not
 * expose this handle to a model or execute resolve/giveAuthority on their say.
 * `execute(action, args)` is the minimal dispatcher for host tool adapters.
 */
export class PureSolveEngine {
  readonly directory: string
  readonly file: string
  private readonly bindings = new Map<string, SolveRegisteredChecker>()
  private readonly checkers: NonNullable<SolveRuntime['checkers']>
  private readonly lockedSnapshots = new Map<string, SolveCheckerSnapshot>()
  private readonly workspace: string
  private readonly current: SolveState | undefined
  private readonly now: () => number
  private reviewerStamps = new Set<string>()

  readonly runtime: SolveRuntime
  constructor(runtime: SolveRuntime) {
    this.runtime = runtime
    for (const [id, value] of Object.entries(runtime.checkers ?? {})) {
      const entry = obj(value, 'trusted checker registration')
      if (entry.rubricHash !== undefined && entry.rubricHash !== id) error('INVALID_CHECKER', 'trusted checker registration must be keyed by its exact rubric hash')
      checkerRun(entry.run)
    }
    this.workspace = resolve(txt(runtime.workspace, 'workspace'))
    this.meetingId = sanitizeKey(txt(runtime.meetingId, 'meetingId'))
    this.directory = meetingDirOf(stateRootOf(this.workspace, runtime.stateDir ?? '.roundtable'), this.meetingId)
    this.file = join(this.directory, 'solve.json')
    this.now = runtime.now ?? Date.now
    this.checkers = runtime.checkers ?? {}
  }
  /** Alias to the meeting-scoped file path; no external state is read. */
  get filePath(): string { return this.file }
  /** Persisted meeting id (sanitized); pass it when linking other records. */
  readonly meetingId: string

  async execute(action: string, rawArgs: unknown = {}): Promise<object> {
    const a = obj(rawArgs, 'args')
    const actionError = (e: unknown): unknown => {
      if (e instanceof SolveError) return e
      throw e
    }
    try {
      if (action === 'define-rules' || action === 'submit' || action === 'lock-evaluation' || action === 'evaluate' || action === 'audit' || action === 'resolve') {
        const allowed: Record<string, readonly string[]> = {
          'define-rules': ['question', 'criteria', 'constraints', 'materials', 'decisionRef'],
          submit: ['round', 'slot', 'output', 'evidence', 'unknowns', 'author', 'execution'],
          'lock-evaluation': ['round', 'rubric', 'checker', 'evaluator', 'reference'],
          evaluate: ['round', 'slot', 'evaluationId', 'results', 'evidence', 'text', 'runId', 'evaluator', 'reviewedAuditIds', 'resolutionReview'],
          audit: ['round', 'slot', 'challenges', 'disposition', 'reason', 'evaluator'],
          resolve: ['round', 'slot', 'authority', 'decisionRef', 'evaluator', 'reason'],
        }
        if (!Object.keys(a).every(k => allowed[action]!.includes(k))) return error('INVALID_INPUT', 'JSON action contains fields outside the model-facing interface')
      }
      let state: SolveState | undefined
      switch (action) {
        case 'claim-round': state = await this.claimRound({ number: Number(a.number), ...a } as ClaimRoundInput); break
        case 'define-rules': state = await this.defineRules(a as unknown as DefineRulesInput); break
        case 'claim-round': state = await this.claimRound(a as unknown as ClaimRoundInput); break
        case 'submit': state = await this.submitAnswer(a as unknown as SubmitAnswerInput); break
        case 'seal-round': state = await this.sealRound(Number(a.round)); break
        case 'lock-evaluation': state = await this.lockEvaluation({
          ...a, round: Number(a.round),
          rubric: arr(a.rubric, 'rubric', true).map(x => {
            const r = obj(x, 'rubric[]')
            return { ...r, check: r.check === undefined ? undefined : obj(r.check, 'rubric.check') } as unknown as SolveRubricItem
          }),
          checker: { ...obj(a.checker, 'checker') } as unknown as SolveChecker,
          evaluator: roleIdentity(a.evaluator, 'evaluator', true),
        } as unknown as LockEvaluationInput); break
        case 'evaluate': state = await this.recordEvaluation({
          ...a, round: Number(a.round), evaluationId: Number(a.evaluationId),
          evaluator: roleIdentity(a.evaluator, 'evaluator', true), resolutionReview: roleIdentity(a.resolutionReview, 'resolutionReview', true),
        } as unknown as EvaluateAnswerInput); break
        case 'audit': state = await this.audit({ ...a, round: Number(a.round), evaluator: roleIdentity(a.evaluator, 'evaluator', true) } as unknown as SolveAuditInput); break
        case 'resolve':
          if (a.authority === 'user') return error('MISSING_AUTHORITY', 'A JSON action cannot claim user authority. The host must settle a real decision card through giveAuthority.')
          state = await this.resolve({ ...a, round: Number(a.round), evaluator: roleIdentity(a.evaluator, 'evaluator', true), authority: 'captain' } as unknown as MakeResolutionInput); break
        case 'bind-checker':
          // Hosts use the typed bindChecker() method; snapshots/callback wires
          // are not part of an expert-accessible JSON dispatch surface.
          return error('PRIVILEGED_ACTION', 'Use the captain-side bindChecker method for a host-verified frozen rubric')
        case 'set-budget': state = await this.setBudget(a as unknown as SolveBudgetLimit); break
        case 'status': {
          const s = await this.getState()
          return { ok: true, file: this.file, phase: phase(s), resolution: await this.getResolution(s.rounds.length ? s.rounds.at(-1)!.number : 0), nextSteps: await this.nextSteps(), summary: compactStatus(s) }
        }
        default: return error('UNKNOWN_ACTION', `unknown solving action: ${action}`)
      }
      return reply(true, state, phase(state))
    } catch (e) {
      if (e instanceof SolveError) return { ok: false, code: e.code, message: e.message }
      throw actionError(e)
    }
  }
  /** Captain-side user gate, separate from model-accessible JSON actions. */
  async giveAuthority(input: { round: number; authority: SolveAuthority; decisionRef: string }): Promise<SolveState> {
    const a = obj(input, 'authority request')
    const ref = txt(a.decisionRef, 'decisionRef')
    let failure: unknown
    try { await this.mutate({ ...a }, async s => this.verifyAuthority(ref, s)) }
    catch (e) { if (!(e instanceof SolveError) || e.code !== 'MISSING_AUTHORITY') throw e; failure = e }
    if (failure) {
      await this.resolve({ round: Number(a.round), authority: 'captain', reason: '用户裁决未通过宿主验证，保留主持人未决记录', evaluator: { key: 'host-evaluator', model: 'host', provider: 'host' } })
      throw failure
    }
    return this.settledAuthority({
      round: Number(a.round), authority: a.authority === 'user' ? 'user' : error('INVALID_INPUT', 'only user authority may be recorded by the host'),
      decisionRef: ref,
      reason: 'User decision on the host-authenticated card; recommendation remains evidence-supported.',
    }, ref)
  }
  async getState(): Promise<SolveState> { return clone(await this.serial(async () => this.read())) }
  /** Privileged host record: never exposed by the model JSON actions. */
  async bindChecker(round: number, evaluationId: number, snapshot: unknown): Promise<SolveState> {
    const input = obj(snapshot, 'rubric snapshot') as unknown as SolveRubricRecord
    return this.bindCheckerImpl(String(round), evaluationId, input)
  }
  /** Return the latest authoritative state or, before recording it, a projection. */
  async getResolution(round = this.currentRound()): Promise<SolveResolution> {
    const s = await this.getState()
    if (round === 0) return s.resolution
    const r = this.findRound(s, round)
    const current = s.resolutions.at(-1)
    return current?.round === round && current.roundHash === r.roundHash && s.rules?.hash === r.rulesHash
      ? current : this.project(s, r)
  }
  currentRound(): number { return this._current() }
  setCurrentRound(round: number): void {
    if (this._current() !== 0) return error('INVALID_INPUT', 'a host may pin only the current review round once, before completing it')
    if (!Number.isInteger(round) || round < 1) error('INVALID_INPUT', 'round must be a positive integer')
    // A host may pin this handle to the round the user reviewed, but must not
    // reuse this handle for automatic edits/review. To revise, start a new round.
    this.pinnedRound = round
  }
  private _current(): number { return this.pinnedRound ?? 0 }
  private pinnedRound?: number

  async nextSteps(): Promise<string[]> {
    const s = await this.getState()
    const exhausted = s.budget.exhausted === true
      || (s.budget.maxElapsedMs !== undefined && this.now() - (s.budget.startedAt ?? 0) > s.budget.maxElapsedMs)
      || (s.budget.limit?.maxCalls !== undefined && s.budget.calls + 1 > s.budget.limit.maxCalls)
    if (exhausted) return ['暂停新的独立评审或求解调用。主持人明确调整成本/步骤范围后，再调用 set-budget；不自动启动新账单。']
    if (s.rules === undefined) return ['明确题目、约束、可验收标准与可公开资料，再调用 defineRules 锁定标准；不清晰时先问用户。']
    const r = s.rounds.at(-1)
    if (!r) return ['由主持人公开共享同一题面、资料、验收标准，再 claimRound({number: 1})。']
    if (r.seal === undefined) {
      const slots = s.answers ? Object.keys(s.answers).filter(k => k.startsWith(`${r.number}:`)).map(k => k.split(':')[1]) : []
      return [
        '由受信任宿主把同一公开题面发到各隔离slot，不发送其他答案、评价或私聊；此模块只记录身份，不验证跨进程隔离。',
        `通过 submitAnswer 记录独立输出、依据、unknown 和 captain 身份；已收集slot=${slots.join(', ') || '（尚无）'}。`,
        `全部独立收集后由主持人 sealRound(${r.number})；封盘后原slot不可改、不可重试；后续只能 claimRound(${r.number + 1}) 重新独立求解。`,
      ]
    }
    if (s.evaluations.length === 0) {
      const pending = s.evaluators.some(e => e.round === r.number && e.rulesHash === r.rulesHash)
      return [
        pending ? '已有标准快照但未绑定评分器：由受信任宿主注册/绑定该冻结快照的纯 checker。' : '由独立评测者读并锁定标准；评分器必须由信任宿主注册在该 rubricHash 下。',
        `评分/复现结果回来后通过 recordEvaluation({round:${r.number}, slot, evaluationId, …}) 绑定答案指纹；可运行check仅允许可信同步纯函数，不能执行模型提供的命令。`,
      ]
    }
    const resolution = await this.getResolution(r.number)
    if (resolution.state === 'unresolved') return [
      `当前无证据支持的唯一推荐：${resolution.reason}。`,
      '存在反例/缺证时由独立审计者核对，保留异议；修复后仅新资格轮/新答案轮 + 独立重评，不用多数票改分。',
      '由主持人记录未决/需用户裁决，不自动修改业务代码。',
    ]
    if (s.resolution.round !== r.number || s.resolution.state !== 'recommended') return [
      `就证据支持的唯一通过方案 slot=${resolution.recommended!.slot} 形成推荐；由主持人 resolve({round:${r.number}, slot, reason})，用户拍板只由授权入口 giveAuthority。`,
    ]
    return ['当前证据与评审已给出推荐；若提出新反例/异议，调用 audit 固定争议并转独立重评，不改写历史评分或自动换票。']
  }
  async defineRules(input: DefineRulesInput): Promise<SolveState> {
    const q = txt(input.question, 'question')
    const criteria = arr<unknown>(input.criteria, 'criteria')
    if (criteria.length === 0) error('INVALID_RULES', 'explicit acceptance criteria are required')
    // JSON roundtrip rejects functions, symbols, getters and executable data.
    let clean: DefineRulesInput
    try { clean = obj(JSON.parse(JSON.stringify(input)), 'rules') as unknown as DefineRulesInput }
    catch { return error('INVALID_INPUT', 'rules must be JSON-serializable data') }
    clean.question = q
    clean.criteria = criteria.map((v, i) => {
      const c = obj(v, `criteria[${i}]`)
      const id = txt(c.id, 'criterion.id'); const text = txt(c.text, 'criterion.text')
      if (c.verify !== 'check' && c.verify !== 'evidence') error('INVALID_RULES', 'criterion.verify must be check or evidence')
      if (c.weight !== undefined && (typeof c.weight !== 'number' || !Number.isFinite(c.weight) || c.weight <= 0)) error('INVALID_RULES', 'weight must be a positive finite number')
      return { id, text, verify: c.verify as SolveCriterion['verify'], ...(c.weight !== undefined ? { weight: c.weight as number } : {}) }
    })
    const constraints = arr<unknown>(input.constraints, 'constraints', true).map((v, i) => {
      const c = obj(v, `constraints[${i}]`); return { id: txt(c.id, 'constraint.id'), text: txt(c.text, 'constraint.text') }
    })
    unique([...clean.criteria.map(c => c.id), ...constraints.map(c => c.id)], 'criteria/constraints')
    const materials = arr<unknown>(input.materials, 'materials', true).map((v, i) => {
      const m = obj(v, `materials[${i}]`)
      if (m.public !== true) error('PRIVATE_MATERIAL', 'share only explicitly public plaintext materials')
      return { id: txt(m.id, 'material.id'), text: txt(m.text, 'material.text'), public: true }
    })
    clean.constraints = constraints as unknown as SolveConstraint[]
    clean.materials = materials as unknown as SolveMaterial[]
    unique(clean.materials.map(m => m.id), 'materials')
    clean.decisionRef = optTxt(clean.decisionRef, 'decisionRef')
    const ruleInput: DefineRulesInput = { ...clean, constraints: clean.constraints ?? [], materials: clean.materials ?? [] }
    return this.mutate({ ...ruleInput }, async s => {
      if (s.rules !== undefined) return error('RULES_ALREADY_LOCKED', 'Rules are immutable. Start a separate meeting for another question.')
      if (clean.decisionRef !== undefined) await this.verifyAuthority(clean.decisionRef, s)
      const hashOfRules = hash(ruleInput)
      s.rules = { ...ruleInput, lockedAt: this.now(), hash: hashOfRules }
      s.ruleHistory.push(clone(s.rules))
    })
  }
  async setRules(input: DefineRulesInput): Promise<SolveState> { return this.defineRules(input) }
  async claimRound(input: ClaimRoundInput): Promise<SolveState> {
    const number = input.number
    const task = optTxt(input.task, 'task')
    if (!Number.isInteger(number) || number < 1) error('INVALID_INPUT', 'round must be a positive integer')
    return this.mutate({ number, ...(task !== undefined ? { task } : {}) }, s => {
      this.rules(s)
      if (s.rounds.some(r => r.number >= number)) error('ROUND_ALREADY_CLAIMED', 'Use only the next round number; never reopen sealed/attempted rounds')
      if (s.rounds.some(r => r.number === number - 1 && r.seal === undefined)) error('ROUND_OPEN', 'Seal the previous round before claiming this independent round')
      s.rounds.push({ number, ...(task !== undefined ? { task } : {}), createdAt: this.now() })
    })
  }
  async submitAnswer(input: SubmitAnswerInput): Promise<SolveState> {
    const round = input.round
    const slot = slotOf(input.slot)
    const output = txt(input.output, 'output')
    const evidence = evList(input.evidence, 'evidence', true)
    const unknowns = arr<unknown>(input.unknowns, 'unknowns', true).map((v, i) => txt(v, `unknowns[${i}]`))
    const execution = input.execution === undefined ? undefined : { ...clone(obj(input.execution, 'execution')) }
    const anotherAuthor = Object.keys(input.author ?? {}).some(k => !['key', 'provider', 'model', 'route'].includes(k))
    const canonicalAuthor = input.author === undefined || anotherAuthor ? undefined : roleIdentity(input.author, 'author', true)
    const fields = ['invocationId', 'parentSessionId', 'messageSource'] as const
    for (const field of fields) if (execution && execution[field] !== undefined) execution[field] = optTxt(execution[field], `execution.${field}`)
    if (execution?.artifacts !== undefined) execution.artifacts = arr(execution.artifacts, 'execution.artifacts').map((v, i) => txt(v, `execution.artifacts[${i}]`))
    return this.mutate({ round, slot, output }, s =>
    {
      const r = this.findRound(s, round)
      if (r.seal !== undefined) error('ROUND_SEALED', 'The answer was sealed; cannot overwrite or retry that slot. Claim a fresh round for revisions.')
      if (r.seal !== undefined) error('ROUND_SEALED', 'The answer was sealed; cannot overwrite or retry that slot. Claim a fresh round for revisions.')
      const existing = s.answers[key(r.number, slot)]?.[0]
      if (existing !== undefined) {
        const sameInput = existing.output === output && same(existing.evidence, evidence) && same(existing.unknowns, unknowns)
          && same(existing.execution ?? null, execution ?? null) && same(existing.author, canonicalAuthor)
        if (!sameInput) error('SLOT_ALREADY_SUBMITTED', 'This round/slot already holds a different answer; claim a fresh round to revise it')
        return // Only a true write-through replay is a no-op.
      }
      for (const e of evidence) this.checkQuote(s, e)
      const publicTask = this.publicTask(s)
      const packetSha256 = hash({ slot, publicTask })
      const authorPacket: AuthorPacket = { slot, publicTask, packetSha256 }
      const authorHash = packetSha256
      let author = canonicalAuthor
      if (this.runtime.resolveExecution) {
        const resolved = obj(this.runtime.resolveExecution({ meetingId: this.meetingId, round: r.number, slot, answerHash: authorHash, ...(author ? { author } : {}) }), 'trusted execution binding')
        const recordedAuthor = roleIdentity(resolved.author, 'answer.author', true)
        if (!recordedAuthor || (author && !same(author, recordedAuthor))) error('INVALID_AUTHOR', 'answer author differs from the host execution binding')
        author = recordedAuthor
        const hostExecution = obj(resolved.execution, 'trusted execution binding.execution')
        const actual: SolveExecution = { invocationId: txt(hostExecution.invocationId, 'execution.invocationId'),
          messageSource: txt(hostExecution.messageSource, 'execution.messageSource'),
          ...(hostExecution.parentSessionId !== undefined ? { parentSessionId: txt(hostExecution.parentSessionId, 'execution.parentSessionId') } : {}) }
        if (execution && !same(execution, actual)) error('INVALID_INPUT', 'execution differs from the host execution binding')
        if (Array.isArray(hostExecution.artifacts)) {
          actual.artifacts = arr<string>(hostExecution.artifacts, 'execution.artifacts', true).map((v, i) => txt(v, `execution.artifacts[${i}]`))
        }
        if (hostExecution.parentSessionId !== undefined && actual.parentSessionId === actual.invocationId) error('CONFLICT_OF_INTEREST', 'answer invocation cannot be its own parent')
        s.answers[key(r.number, slot)] = [{ id: 1, round: r.number, slot, output, evidence, unknowns, author, authorPacket, authorPacketHash: authorHash,
          execution: actual, submittedAt: this.now() }]
        s.budget.authorInputChars += JSON.stringify(publicTask).length
        return
      }
      if (execution?.parentSessionId !== undefined && execution.parentSessionId === execution.invocationId) error('CONFLICT_OF_INTEREST', 'answer invocation cannot be its own parent')
      const answer: SolveAnswer = { id: 1, round: r.number, slot, output, evidence, unknowns,
        ...(author ? { author } : {}), ...(execution ? { execution } : {}), authorPacket, authorPacketHash: packetSha256, submittedAt: this.now() }
      s.answers[key(r.number, slot)] = [answer]
      s.budget.authorInputChars += JSON.stringify(publicTask).length
    })
  }
  async submit(input: SubmitAnswerInput): Promise<SolveState> { return this.submitAnswer(input) }
  async sealRound(round: number): Promise<SolveState> {
    return this.mutate({ round }, s => {
      const r = this.findRound(s, round)
      const rules = this.rules(s)
      if (r.rulesHash !== undefined && r.rulesHash !== rules.hash) error('INTEGRITY', 'round was sealed under another rules version')
      if (r.seal !== undefined) return
      const entries = Object.entries(s.answers).filter(([k]) => k.startsWith(`${r.number}:`)).sort(([l], [rr]) => l.localeCompare(rr))
      const hashes: Record<string, string> = {}
      for (const [, [a]] of entries) { if (a) { a.sealedAt = this.now(); hashes[a.slot] = hash(a) } }
      const rulesHash = rules.hash
      r.sealedAt = this.now(); r.rulesHash = rulesHash; r.seal = { rulesHash, hashes }
      r.roundHash = hash({ round: r.number, task: r.task ?? null, rulesHash, answers: hashes })
    })
  }
  async lockEvaluation(input: LockEvaluationInput): Promise<SolveState> {
    return this.mutate(input as unknown as Data, async s => {
      const r = this.findRound(s, input.round)
      const rules = this.rules(s)
      const rubric = arr<SolveRubricItem>(JSON.parse(JSON.stringify(input.rubric)), 'rubric').map(raw => {
        const item = obj(raw, 'rubric[]')
        const check = item.check === undefined ? undefined : obj(item.check, 'rubric.check')
        return { id: item.id, text: item.text, criterionId: item.criterionId, weight: item.weight,
        ...(check ? { check: { description: check.description, ...(check.minScore !== undefined ? { minScore: check.minScore } : {}) } } : {}) } as SolveRubricItem
      })
      const checker = this.checker(input.checker, rules.hash)
      const run = input.checker.run
      if (run !== undefined) checker.snapshot = { ...checker.snapshot, run } as SolveCheckerSnapshot
      const evaluator = roleIdentity(input.evaluator, 'evaluator', true)
      const ids = new Set(rules.criteria.map(c => c.id))
      if (rubric.length === 0) error('INVALID_RUBRIC', 'at least one rubric item is required')
      unique(rubric.map(item => item.id), 'rubric')
      for (const item of rubric) {
        const id = txt(item.id, 'rubric.id'); const criterionId = txt(item.criterionId, 'rubric.criterionId')
        txt(item.text, 'rubric.text')
        if (!ids.has(criterionId)) error('UNKNOWN_CRITERION', `rubric ${id} cites an unknown criterion`)
        const criterion = rules.criteria.find(c => c.id === criterionId)!
        if (typeof item.weight !== 'number' || !Number.isFinite(item.weight) || item.weight <= 0) error('INVALID_RUBRIC', 'rubric weights must be positive and finite')
        if (item.check !== undefined) {
          if (criterion.verify !== 'check') error('INVALID_RUBRIC', 'only check-type criteria can have executable check rules')
          const c = obj(item.check, 'rubric.check')
          txt(c.description, 'rubric.check.description')
          if (c.minScore !== undefined && (typeof c.minScore !== 'number' || !Number.isFinite(c.minScore))) error('INVALID_RUBRIC', 'minScore must be finite')
        }
      }
      for (const criterion of rules.criteria) {
        const own = rubric.filter(x => x.criterionId === criterion.id)
        if (own.length === 0) error('INVALID_RUBRIC', `criterion ${criterion.id} needs a rubric`)
        if (criterion.verify === 'check' && (own.length !== 1 || own[0]!.check === undefined || own[0]!.weight !== (criterion.weight ?? own[0]!.weight))) {
          error('INVALID_RUBRIC', `check criterion ${criterion.id} requires exactly one matching fixed check and weight`)
        }
        if (criterion.verify === 'check' && own[0]!.check!.minScore !== undefined && Math.abs(own[0]!.check!.minScore!) > own[0]!.weight) {
          error('INVALID_RUBRIC', 'a check threshold cannot exceed its criterion weight')
        }
        if (criterion.verify === 'evidence' && (own.length !== 1 || own[0]!.check !== undefined || own[0]!.weight !== (criterion.weight ?? own[0]!.weight))) {
          error('INVALID_RUBRIC', `evidence criterion ${criterion.id} requires one matching evidence weight without executable check`)
        }
      }
      if (input.reference !== undefined) {
        const ref = obj(input.reference, 'reference')
        if (ref.text !== undefined) {
          const text = txt(ref.text, 'reference.text')
          if (txt(ref.sha256, 'reference.sha256') !== hashText(text)) error('INVALID_RUBRIC', 'reference text hash differs from the rubric read')
          const previous = await this.read(s)
          const mirror = previous.evaluators.find(e => e.round === r.number && e.rulesHash === rules.hash && e.checker.id === checker.snapshot.id && e.checker.version === checker.snapshot.version
            && e.checker.text === text && this.mirror(e) === text)
          if (!mirror) error('INVALID_RUBRIC', 'reference text must match a locked rubric snapshot for this round and rules')
        } else if (ref.evaluationId !== undefined) {
          if (s.evaluations.length < 1 || s.evaluations.at(-1)!.id !== ref.evaluationId || s.evaluations.at(-1)!.round !== r.number) {
            error('INVALID_RUBRIC', 'reference must name the most recent locked evaluation of this same round')
          }
          const last = s.evaluations.at(-1)!
          if (last.rulesHash !== rules.hash || !s.evaluators.some(e => e.id === last.evaluationId && e.round === r.number && e.rubricHash === last.rubricHash)) {
            error('INVALID_RUBRIC', 'referenced evaluation does not belong to a locked rubric of this round and rules')
          }
        } else error('INVALID_RUBRIC', 'reference must supply text+sha256 or evaluationId')
      }
      const { run: _ephemeralRun, ...checkerMeta } = checker.snapshot as SolveCheckerSnapshot & { run?: unknown }
      const existingRubric = s.evaluators.find(e => e.rubricHash === hash({ round: r.number, rulesHash: rules.hash, rubric, checker: checkerMeta }))
      this.assertIndependent(r, evaluator ?? existingRubric?.evaluator, existingRubric?.checker ?? checkerMeta, s)
      const rubricHash = hash({ round: r.number, rulesHash: rules.hash, rubric, checker: checkerMeta })
      if (existingRubric) {
        this.assertIndependent(r, evaluator ?? existingRubric.evaluator, existingRubric.checker, s)
        return
      }
      if (checker.subject === 'answer' && r.seal === undefined) error('ROUND_OPEN', 'seal the round before reading/locking an answer-based judge')
      const record: SolveRubricRecord = { id: s.evaluators.length + 1, round: r.number, at: this.now(), rulesHash: rules.hash,
        rubric, rubricHash, checker: checkerMeta, ...(evaluator ? { evaluator } : {}) }
      let func: SolveRegisteredChecker
      if (run !== undefined) {
        if (!evaluator) error('INVALID_AUTHOR', 'captain must record an independent evaluator for a callable checker')
        const captured = { ...record.checker, rulesHash: rules.hash, rubricHash: record.rubricHash, run } as SolveRegisteredChecker
        this.lockedSnapshots.set(record.rubricHash, record.checker)
        this.assertBinding(captured, record)
        func = this.registered(captured, record)
      } else {
        this.registry(s, record)
        func = this.assertBindable(r, record, true, s)
      }
      s.evaluators.push(record)
      this.bindings.set(rubricHash, func)
    })
  }
  async lockScore(input: LockEvaluationInput): Promise<SolveState> { return this.lockEvaluation(input) }
  async recordEvaluation(input: EvaluateAnswerInput): Promise<SolveState> {
    return this.mutate(input as unknown as Data, async s => {
      const r = this.findRound(s, input.round)
      const rules = this.rules(s)
      const slot = slotOf(input.slot)
      if (!r.seal || !r.roundHash) return error('ROUND_OPEN', 'seal answers before evaluation')
      const sealedHash: string = r.seal.hashes[slot] ?? error('ANSWER_UNAVAILABLE', 'slot was not sealed')
      const roundHash: string = r.roundHash
    const answer = s.answers[key(r.number, slot)]?.[0] ?? error('ANSWER_UNAVAILABLE', 'no sealed answer for this slot')
      const locked = s.evaluators.find(e => e.id === input.evaluationId) ?? error('INVALID_RUBRIC', 'must reference a rubric locked for this round/rules')
      if (locked.round !== r.number || locked.rulesHash !== rules.hash) error('INVALID_RUBRIC', 'must reference a rubric locked for this round/rules')
      if (hash(answer) !== sealedHash) error('INTEGRITY', 'answer does not match the sealed round')
      const evaluator = roleIdentity(input.evaluator, 'evaluator', true)
      this.assertIndependent(r, evaluator, locked.checker, s)
      if (input.results !== undefined) arr<SolveCriterionResult>(input.results, 'results').forEach(result => {
        const verdict = obj(result, 'results[]')
        if (verdict.evidence !== undefined) evList(verdict.evidence, 'results[].evidence')
        if (verdict.score !== undefined && !Number.isFinite(verdict.score)) error('INVALID_INPUT', 'result score must be finite')
      })
      const rawResults = input.results === undefined ? undefined : arr<SolveCriterionResult>(input.results, 'results')
      const inputDraft = { results: rawResults, text: optTxt(input.text, 'text'), runId: optRunId(input.runId), evaluator }
      const reviewedAuditIds: number[] | undefined = input.reviewedAuditIds === undefined ? undefined : [...new Set(arr<unknown>(input.reviewedAuditIds, 'reviewedAuditIds').map((x, i): number => {
        if (typeof x !== 'number' || !Number.isInteger(x) || x < 1) error('INVALID_INPUT', `reviewedAuditIds[${i}] must be a positive audit id`)
        return x as number
      }))].sort((l, rr): number => l - rr)
      if (reviewedAuditIds?.some(id => !s.audits.some(a => a.id === id && a.round === r.number && a.slot === slot && a.roundHash === roundHash && a.disposition !== 'withdraw' && a.challenges.some(c => c.id > 0))))
        error('UNKNOWN_AUDIT', 'a review may only name an actual open audit for this sealed round/slot')
      for (const id of reviewedAuditIds ?? []) {
        if (s.audits.find(a => a.id === id)!.disposition === 'withdraw') error('INVALID_INPUT', 'withdrawal is not a reviewed dispute')
      }
      const resolutionReview = roleIdentity(input.resolutionReview, 'resolutionReview', true)
      if (resolutionReview) {
        if (resolutionReview.key === 'host-evaluator') error('INVALID_AUTHOR', 'use the host record identity, not a placeholder')
        if (resolutionReview.key !== evaluator?.key) error('INVALID_AUTHOR', 'resolution review identity must match the invocation that was evaluated')
        if (reviewedAuditIds === undefined) error('INVALID_INPUT', 'independent review must name the audit ids it actually reviewed')
        this.assertIndependent(r, resolutionReview, locked.checker, s)
      }
      const inputHash = hash(inputDraft)
      const answerHash = sealedHash
      const binding = { round: r.number, slot, rulesHash: rules.hash, roundHash, answerHash, rubricHash: locked.rubricHash, evaluationId: locked.id, inputHash }
      // Re-evaluation is append-only. The same exact result isn't counted twice.
      if (s.evaluations.some(e => e.round === r.number && e.rulesHash === rules.hash && e.slot === slot && e.roundHash === roundHash && e.answerHash === answerHash
        && e.rubricHash === locked.rubricHash && e.evaluationId === locked.id && same(e.runId, inputDraft.runId) && same(e.text, inputDraft.text)
        && same(e.results, inputDraft.results) && same(e.evidence, input.evidence)
        && same(e.reviewedAuditIds, reviewedAuditIds) && same(e.resolutionReview, resolutionReview))) return
      const checks = this.runChecker(r, slot, answer, locked, s)
      const record: SolveEvaluation = { id: s.evaluations.length + 1, ...binding, at: this.now(), ...(inputDraft.results ? { results: inputDraft.results } : {}),
        ...(input.evidence !== undefined ? { evidence: clone(evList(input.evidence, 'evidence')) } : {}), ...(inputDraft.text !== undefined ? { text: inputDraft.text } : {}),
        ...(evaluator ? { evaluator } : {}), ...(inputDraft.runId !== undefined ? { runId: inputDraft.runId } : {}), ...(checks ? { checks } : {}),
        ...(reviewedAuditIds !== undefined ? { reviewedAuditIds } : {}), ...(resolutionReview ? { resolutionReview } : {}),
        hash: '' }
      for (const ev of [...(record.evidence ?? []), ...(record.results ?? []).flatMap(x => x.evidence ?? [])])
        if (ev.source) this.checkSource(s, ev.source)
      const { hash: _unsealed, ...evaluationContent } = record
      record.hash = hash(evaluationContent)
      s.evaluations.push(record)
    })
  }
  async evaluate(input: EvaluateAnswerInput): Promise<SolveState> { return this.recordEvaluation(input) }
  async evaluateAnswer(input: EvaluateAnswerInput): Promise<SolveState> { return this.recordEvaluation(input) }
  async audit(input: SolveAuditInput): Promise<SolveState> {
    return this.mutate(input as unknown as Data, s => {
      const r = this.findRound(s, input.round); const slot = slotOf(input.slot)
      if (r.seal === undefined || r.roundHash === undefined) return error('ROUND_OPEN', 'audit only a sealed answer, never an open slot')
      const sealedHash = r.seal.hashes[slot] ?? error('ANSWER_UNAVAILABLE', 'audit targets an absent answer in this round/slot')
      const roundHash = r.roundHash
      const answer = s.answers[key(r.number, slot)]?.[0] ?? error('ANSWER_UNAVAILABLE', 'audit targets an absent answer in this round/slot')
      if (sealedHash !== hash(answer)) error('ANSWER_UNAVAILABLE', 'audit targets an unverified sealed answer')
      const disposition = input.disposition ?? 'unverified'
      if (disposition !== 'unverified' && disposition !== 'withdraw' && disposition !== 'revise-pending') error('INVALID_INPUT', 'invalid audit disposition')
      if (disposition !== 'unverified') txt(input.reason, 'reason')
      const old = s.audits.filter(a => a.round === r.number && a.slot === slot).flatMap(a => a.challenges.slice().reverse())
      const raw = arr(input.challenges, 'challenges', true)
      if (raw.length === 0 && disposition !== 'withdraw') error('MISSING_EVIDENCE', 'provide an explicit challenge; silence is not verification')
      if (disposition === 'withdraw' && raw.length === 0) error('MISSING_EVIDENCE', 'withdraw must name the exact challenge it resolves')
      const evaluator = roleIdentity(input.evaluator, 'evaluator', true)
      if (evaluator?.key === answer.author?.key) error('CONFLICT_OF_INTEREST', 'answer author cannot settle the challenge against self')
      for (const [, [other]] of Object.entries(s.answers).filter(([k]) => k.startsWith(`${r.number}:`))) {
        if (other && evaluator?.key === other.slot) error('CONFLICT_OF_INTEREST', 'an answer slot cannot audit its own answer')
      }
      const challenges: SolveAudit['challenges'] = []
      const challengeIds = s.audits.flatMap(a => a.challenges.map(c => c.id))
      let nextId = challengeIds.reduce((max, id) => Math.max(max, id + 1), 1)
      for (const entry of raw) {
        const e = obj(entry, 'challenge')
        if (e.kind !== 'counterexample' && e.kind !== 'dispute') error('INVALID_INPUT', 'challenge kind must be dispute or counterexample')
        const text = txt(e.text, 'challenge.text')
        if (nextId > Number.MAX_SAFE_INTEGER) error('INVALID_AUDIT', 'no numeric challenge id is available')
        const evidence = evList(e.evidence, 'challenge.evidence')
        for (const item of evidence) this.checkQuote(s, item)
        let challengeId: number | undefined
        if (e.challengeId !== undefined) {
          if (typeof e.challengeId !== 'number' || !Number.isInteger(e.challengeId) || e.challengeId < 1 || !old.some(c => c.id === e.challengeId)) error('UNKNOWN_CHALLENGE', 'reference only an actual challenge of this exact round/slot')
          challengeId = e.challengeId as number
        }
        if (disposition === 'withdraw' && challengeId === undefined) error('INVALID_AUDIT', 'withdraw must target an existing same-round/slot challenge')
        challenges.push({ id: nextId++, kind: e.kind as SolveAudit['challenges'][number]['kind'], text, evidence, ...(challengeId !== undefined ? { challengeId } : {}) })
      }
      const { hash: _, ...content } = { id: s.audits.length + 1, round: r.number, slot, roundHash, at: this.now(), disposition,
        ...(input.reason !== undefined ? { reason: txt(input.reason, 'reason') } : {}), ...(evaluator ? { evaluator } : {}), challenges, hash: '' }
      this.checkAuditDisposition(s, content, answer)
      const record: SolveAudit = { ...content, hash: hash(content) }
      s.audits.push(record)
      // Flags a prior recommended decision for re-review WITHOUT promoting a
      // different candidate. A disagreement does not toggle any evaluation.
      if (disposition === 'unverified' || disposition === 'revise-pending') {
        const last = s.resolutions.at(-1)
        if (last && last.round === r.number && last.roundHash === r.roundHash && last.state === 'recommended') {
          last.state = 'unresolved'; last.recommended = undefined; last.unresolved.push({ round: r.number, slot, auditId: record.id, challengeId: challenges[0]!.id, reason: 'New audit requires independent re-review; no automatic score or recommendation change' })
        }
      }
    })
  }
  async resolve(input: MakeResolutionInput): Promise<SolveState> {
    if (input.authority === 'user') return this.settledAuthority(input)
    return this.mutate({ ...input }, async s => this.applyResolution(s, input))
  }
  /** Private gate: only a host-side method can reach the user-authority branch. */
  private async settledAuthority(input: MakeResolutionInput, suppliedRef?: string): Promise<SolveState> {
    const ref = txt(input.decisionRef, 'decisionRef')
    return this.mutate(input as unknown as Data, async s => {
      const r = this.findRound(s, input.round); const reason = txt(input.reason, 'reason')
      const rules = this.rules(s)
      const authority = input.authority ?? 'captain'
      if (authority !== 'captain' && authority !== 'user') error('INVALID_INPUT', 'authority must be captain or user')
      const evaluator = authorJSON(input.evaluator, 'evaluator')
      if (authority !== 'user') error('INVALID_INPUT', 'only user authority may be recorded by the host')
      if (authority === 'user') {
        await this.verifyAuthority(ref, s)
      }
      await this.applyResolution(s, { ...input, authority, decisionRef: ref, reason }, suppliedRef)
    })
  }
  private async applyResolution(s: SolveState, input: MakeResolutionInput, verifiedDecision?: string): Promise<void> {
    const r = this.findRound(s, input.round); const reason = txt(input.reason, 'reason')
    const authority = input.authority ?? 'captain'
    if (authority !== 'captain' && authority !== 'user') error('INVALID_INPUT', 'authority must be captain or user')
    const evaluator = roleIdentity(input.evaluator, 'evaluator', true)
    let userDecision: SolveResolution['userDecision']
    if (authority === 'user') {
      const ref = txt(verifiedDecision, 'decisionRef')
      if (verifiedDecision !== ref) error('MISSING_AUTHORITY', 'user authority must come through host verification')
      userDecision = { decisionRef: ref }
    } else if (input.decisionRef !== undefined) error('INVALID_INPUT', 'captain must not cite a user decision reference')
    const previous = s.resolutions.filter(x => x.round === r.number).at(-1)
    const projection = this.project(s, r)
    if (evaluator !== undefined) {
      const locked = s.evaluators.find(e => e.round === r.number && e.rubricHash === projection.recommended?.rubricHash)
        ?? s.evaluators.filter(e => e.round === r.number).at(-1)
      if (locked) this.assertIndependent(r, evaluator, locked.checker, s)
    }
    if (projection.state === 'unresolved' && input.slot !== undefined) {
      const claimed = slotOf(input.slot)
      if (!s.evaluations.some(e => e.slot === claimed && e.round === r.number)) error('ANSWER_UNAVAILABLE', 'the chosen slot has no evaluated answer')
      if (!projection.unresolved.some(x => x.slot === claimed) && previous?.recommended?.slot !== claimed)
        error('UNSUPPORTED_RECOMMENDATION', 'cannot promote a candidate with no unresolved evidence for it')
    }
    const reviewedAs = evaluator?.key ?? input.evaluator?.key
    const previousReview = previous?.reviewedBy?.key
    if (previous && authority === 'captain') {
      if (reviewedAs === undefined || previousReview === reviewedAs) error('INDEPENDENT_REVIEW_REQUIRED', 'a new recorded independent evaluator is required to recheck an earlier resolution')
      if (reviewedAs === previous.reviewedBy?.executionInvocationId) error('CONFLICT_OF_INTEREST', 'retry under a renamed evaluator requires a fresh recorded execution')
    }
    if (projection.state === 'recommended' && previous?.recommended && (previous.roundHash !== projection.roundHash
      || previous.recommended.slot !== projection.recommended!.slot || previous.recommended.answerHash !== projection.recommended!.answerHash
      || previous.recommended.rubricHash !== projection.recommended!.rubricHash || previous.recommended.evaluationId !== projection.recommended!.evaluationId)) {
      error('UNSUPPORTED_RECOMMENDATION', 'a changed candidate or rubric requires a fresh round; do not re-label a prior recommendation')
    }
    const slot = input.slot === undefined ? previous?.recommended?.slot
      : projection.state === 'recommended' ? (slotOf(input.slot) === projection.recommended!.slot ? input.slot : error('UNSUPPORTED_RECOMMENDATION', 'only the unique evidence-supported candidate can be recommended'))
        : previous?.recommended?.slot !== undefined && slotOf(input.slot) !== previous.recommended.slot ? error('UNSUPPORTED_RECOMMENDATION', 'cannot silently drop or override a previously disputed candidate') : slotOf(input.slot)
    if (authority === 'captain') {
      if (projection.state === 'recommended' && !s.evaluations.some(e => e.round === r.number && e.slot === projection.recommended!.slot && e.id === projection.recommended!.evaluationId && e.hash === projection.recommended!.evaluationHash))
        error('INTEGRITY', 'projection refers to a missing evaluation')
      if (projection.state === 'unresolved' && slot !== undefined) {
        if (!s.evaluations.some(e => e.slot === slot && e.round === r.number)) error('ANSWER_UNAVAILABLE', 'the chosen slot has no evaluated answer')
        if (previous?.recommended?.slot !== slot) error('UNSUPPORTED_RECOMMENDATION', 'an unresolved round cannot be overridden by naming another winner')
      }
    } else if (projection.state === 'unresolved' && slot !== undefined) {
      if (!s.evaluations.some(e => e.slot === slot && e.round === r.number)) error('ANSWER_UNAVAILABLE', 'the chosen slot has no evaluated answer')
    }
    const decisionHash = hash({ projection: projection.roundHash, state: projection.state, slot, evaluator: input.evaluator ?? null, evidence: projection.satisfied })
    if (previous) {
      if (previous.state === 'recommended') error('RESOLUTION_ALREADY_LOCKED', 'previous recommendation is immutable; new evidence requires independent re-review')
      if (projection.state === 'unresolved' && previous.state === 'unresolved' && decisionHash === hash({ projection: previous.roundHash, state: previous.state, slot,
        evaluator: previous.reviewedBy ?? null, evidence: previous.satisfied })) {
        if (authority === 'user' && previous.authority === 'captain' && projection.unresolved.length === 1
          && (slot === undefined || slot === projection.unresolved[0]!.slot)) {
          const prior = s.resolutions.pop()!
          const resolution: SolveResolution = { ...prior, id: s.resolutions.length + 1, at: this.now(), authority,
            ...(userDecision ? { userDecision } : {}), reason,
            ...(previous.id > 0 ? { recheckOf: previous.id } : {}),
            ...(slot !== undefined ? { unresolved: projection.unresolved, recommended: { ...projection.recommended!, slot } } : {}) }
          s.resolutions.push(resolution); s.resolution = clone(resolution)
        }
        return
      }
    }
      const settledUser = userDecision && projection.state === 'recommended' ? userDecision : undefined
      const resolution: SolveResolution = { id: s.resolutions.length + 1, at: this.now(), state: projection.state, round: r.number,
      roundHash: projection.roundHash, authority, reason, unresolved: clone(projection.unresolved), satisfied: clone(projection.satisfied),
      independentRoutes: clone(projection.independentRoutes), ...(projection.recommended ? { recommended: clone(projection.recommended) } : {}),
      ...(settledUser ? { userDecision: settledUser } : {}), ...(evaluator ? { reviewedBy: evaluator } : {}),
      ...(previous ? { recheckOf: previous.id } : {}) }
      s.resolutions.push(resolution); s.resolution = clone(resolution)
  }
  private checkAuditDisposition(s: SolveState, audit: Pick<SolveAudit, 'round' | 'roundHash' | 'slot' | 'disposition' | 'challenges'>, answer: SolveAnswer): void {
    if (audit.challenges.length === 0) error('INVALID_INPUT', 'audit must provide a challenge')
    const known = (s.audits.includes(audit as SolveAudit) ? s.audits.filter(x => x.id < (audit as SolveAudit).id) : s.audits)
      .filter(x => x.round === audit.round && x.slot === audit.slot).flatMap(x => x.challenges)
    if (audit.roundHash !== hash({ round: audit.round, task: s.rounds.find(r => r.number === audit.round)?.task ?? null,
      rulesHash: s.rounds.find(r => r.number === audit.round)?.rulesHash,
      answers: s.rounds.find(r => r.number === audit.round)?.seal?.hashes }) || !answer.sealedAt) error('INTEGRITY', 'audit does not match its sealed answer')
    for (const item of audit.challenges) {
      if (item.challengeId !== undefined && !known.some(x => x.id === item.challengeId)) error('UNKNOWN_CHALLENGE', 'challengeId targets another record')
      if (audit.disposition === 'withdraw') {
        if (item.challengeId === undefined) error('INVALID_AUDIT', 'withdrawal must target the original challenge id')
        if (known.some(x => x.id === item.challengeId && x.challengeId === item.challengeId)) error('INVALID_AUDIT', 'withdrawal must target a challenge, not a withdrawal')
      }
    }
  }
  async makeResolution(input: MakeResolutionInput): Promise<SolveState> { return this.resolve(input) }
  async setBudget(input: SolveBudgetLimit): Promise<SolveState> {
    return this.serial(async () => {
      const s = await this.read() as SolveState
      if (input.maxElapsedMs !== undefined && input.exhausted === undefined && s.budget.limit?.maxCalls !== undefined && input.maxCalls === undefined) {
      return error('INVALID_INPUT', 'explicit exhausted state required when changing limits')
    }
    if (input.exhausted !== undefined && typeof input.exhausted !== 'boolean') error('INVALID_INPUT', 'exhausted must be boolean')
      const maxCalls = input.maxCalls ?? s.budget.limit?.maxCalls
      const maxInputChars = input.maxInputChars ?? s.budget.limit?.maxInputChars
      if (maxCalls !== undefined && (!Number.isInteger(maxCalls) || maxCalls < s.budget.calls)) error('INVALID_INPUT', 'maxCalls must be an integer at least the recorded calls')
      if (maxInputChars !== undefined && (!Number.isInteger(maxInputChars) || maxInputChars < s.budget.inputChars)) error('INVALID_INPUT', 'maxInputChars cannot be below recorded input')
      const maxElapsedMs = input.maxElapsedMs ?? s.budget.maxElapsedMs
      if (maxElapsedMs !== undefined && (!Number.isFinite(maxElapsedMs) || maxElapsedMs <= 0)) error('INVALID_INPUT', 'maxElapsedMs must be positive and finite')
      s.budget.limit = { ...(maxCalls !== undefined ? { maxCalls } : {}), ...(maxInputChars !== undefined ? { maxInputChars } : {}) }
      s.budget.exhausted = input.exhausted ?? false
      s.budget.startedAt = this.now()
      s.budget.maxElapsedMs = maxElapsedMs
      return this.persist(s)
    })
  }
  /** Cancellation by host clock or operation count; true requires explicit re-arm. */
  stopBudget(): void { void this.execute('set-budget', { exhausted: true }) }

  private project(s: SolveState, r: SolveRound): SolveResolution {
    const base = this.unresolved(r.number, r.roundHash ?? '', 'Not yet verified with evidence', 'captain')
    if (s.rules === undefined || r.seal === undefined || r.roundHash === undefined || r.seal.rulesHash !== r.rulesHash) return base
    const earlier = s.resolutions.filter(x => x.round <= r.number)
    const confirmed = s.resolutions.filter(x => x.round === r.number).at(-1)
    // Replaying a host-prepared candidate after a restart is not a new run.
    // A stored pass requires the host to bind the matching checker again.
    const audits = s.audits.filter(a => a.round === r.number && a.roundHash === r.roundHash)
    const unresolved: UnresolvedConflict[] = []
    const passed: { slot: string; el: SolveEvaluation; satisfied: { id: string; score: number }[] }[] = []
    const active = (a: SolveAudit, id: number): boolean => !audits.some(x => x.id > a.id && x.disposition === 'withdraw'
      && x.challenges.some(w => w.challengeId === id))
    const held = (el: SolveEvaluation): UnresolvedConflict[] => {
      const linked = audits.filter(x => x.slot === el.slot && x.disposition !== 'withdraw'
        && (!el.reviewedAuditIds || !el.reviewedAuditIds.includes(x.id)))
      const rows: UnresolvedConflict[] = []
      for (const audit of linked) for (const challenge of audit.challenges) if (active(audit, challenge.id)) rows.push({
        round: r.number, slot: el.slot, auditId: audit.id, challengeId: challenge.id, reason: audit.reason ?? 'Unresolved challenge (not a vote)' })
      return rows
    }
    const queries = s.evaluations.filter(e => e.round === r.number && e.roundHash === r.roundHash)
    if (this.runtime.bindCheck === undefined && Object.keys(this.runtime.checkers ?? {}).length === 0) {
      for (const el of queries) for (const row of held(el)) if (!unresolved.some(x => x.slot === row.slot && x.auditId === row.auditId && x.challengeId === row.challengeId)) unresolved.push(row)
      return { ...base, ...(confirmed?.independentRoutes ? { independentRoutes: confirmed.independentRoutes } : {}), reason: 'Host checker is not bound; recorded scores are not a fresh pass after replay or restart' }
    }
    const assess = (e: SolveEvaluation, hosted: boolean): { ok: boolean; satisfied: { id: string; score: number }[] } => {
      const locked = s.evaluators.find(x => x.id === e.evaluationId)
      const answer = s.answers[key(r.number, e.slot)]?.[0]
      if (!hosted) return { ok: false, satisfied: [] }
      if (held(e)) return { ok: false, satisfied: [] }
      if (!locked || !answer || !r.seal?.hashes[e.slot] || r.seal.hashes[e.slot] !== hash(answer) || locked.round !== r.number
        || locked.rulesHash !== r.rulesHash || locked.rubricHash !== e.rubricHash || locked.id !== e.evaluationId || e.answerHash !== hash(answer)
        || e.rulesHash !== locked.rulesHash || e.answerHash !== r.seal.hashes[e.slot]) {
        return { ok: false, satisfied: [] }
      }
      const { rubric, checker } = locked
      // Independent audit gate also applies to checks. A passing conclusion
      // does not resolve an open dispute unless a later evaluator explicitly reviews it.
      const existingReview = e.reviewedAuditIds !== undefined && e.results === undefined && e.text === undefined && e.evidence === undefined && e.checks === undefined
    if (e.reviewedAuditIds !== undefined && !existingReview) return { ok: false, satisfied: [] }
    if (e.reviewedAuditIds?.some(id => !audits.some(x => x.id === id && x.slot === e.slot && x.disposition !== 'withdraw')) || e.evaluator?.key === 'host-evaluator') return { ok: false, satisfied: [] }
      const reviewer = authorJSON(e.resolutionReview, 'resolutionReview') ?? roleIdentity(e.evaluator, 'evaluator', true)
    if (reviewer) {
      for (const [, [other]] of Object.entries(s.answers).filter(([k]) => k.startsWith(`${r.number}:`))) {
        if (other && other.author) this.assertAnswerRole(reviewer, other, 'resolution reviewer')
      }
    }
      if (e.resolutionReview && (!existingReview || !reviewer || !same(e.resolutionReview, e.evaluator))) return { ok: false, satisfied: [] }
      if (existingReview && (e.resolutionReview === undefined || reviewer === undefined || !same(reviewer, e.evaluator)))
        return { ok: false, satisfied: [] }
      if (reviewer && earlier.some(x => x.reviewedBy !== undefined && (
        x.reviewedBy.executionInvocationId === (reviewer.executionInvocationId ?? reviewer.parentInvocationId) ||
        x.reviewedBy.key === reviewer.parentInvocationId))) return { ok: false, satisfied: [] }
      if (s.rules === undefined) return { ok: false, satisfied: [] }
      const rules = s.ruleHistory.find(v => v.hash === locked.rulesHash)
      if (!rules || locked.rulesHash !== hash(rules) || !locked.rubric.every(item => rules.criteria.some(c => c.id === item.criterionId && c.text === item.text
        && c.verify === (item.check ? 'check' : 'evidence') && item.weight === (c.weight ?? item.weight)))) {
        return { ok: false, satisfied: [] }
      }
      const subject = checker.subject
      if (subject !== 'question' && subject !== 'answer') error('INTEGRITY', 'unsupported checker subject')
      const satisfied: { id: string; score: number }[] = []
      let ok = true
      for (const criterion of rules.criteria.filter(c => locked.rubric.some(item => item.criterionId === c.id))) {
        const items = locked.rubric.filter(item => item.criterionId === criterion.id)
        if (criterion.verify === 'check') {
          const item = items[0]
          const tests = (e.checks ?? []).filter(c => c.criterionId === criterion.id && c.itemId === item?.id)
          if (!item?.check || tests.length !== 1 || e.runId === undefined
            || ((!hosted || answer.execution?.invocationId === undefined) && !(checker.checkers?.length) && subject === 'answer')
            || tests[0]!.itemId !== item.id || tests[0]!.status !== 'pass' || tests[0]!.reproduced !== true || tests[0]!.observed !== true
            || typeof tests[0]!.detail !== 'string' || tests[0]!.detail.trim() === '') { ok = false; continue }
          if (item.check.minScore !== undefined && !(item.weight >= item.check.minScore)) { ok = false; continue }
          satisfied.push({ id: item.id, score: item.weight })
        } else {
            for (const item of items) {
              const found = e.results?.filter(x => x.criterionId === criterion.id) ?? []
              const r0 = found[0]
              if (found.length !== 1 || r0?.met !== true || r0.unknown === true || r0.score === undefined
                || !Number.isFinite(r0.score) || r0.score < (criterion.weight ?? item.weight)
                || !e.evaluator || !e.runId || !e.text || e.checks !== undefined) { ok = false; continue }
              const sources = [...new Set([...(e.evidence ?? []), ...(r0.evidence ?? [])].map(x => JSON.stringify(x)))]
              if (!sources.length) { ok = false; continue }
            satisfied.push({ id: item.id, score: r0.score })
          }
        }
      }
      const after = audits.filter(x => x.slot === e.slot && x.id > (e.reviewedAuditIds?.at(-1) ?? 0)
        && x.disposition !== 'withdraw' && x.challenges.some(c => active(x, c.id)))
      if (after.length || !ok || satisfied.length !== locked.rubric.length) return { ok: false, satisfied: [] }
      return { ok: true, satisfied }
    }
    for (const el of queries) {
      const status = assess(el, Boolean(this.bindings.has(el.rubricHash)))
      if (status.ok) passed.push({ slot: el.slot, el, ...status })
      else for (const row of held(el)) if (!unresolved.some(x => x.slot === row.slot && x.auditId === row.auditId && x.challengeId === row.challengeId)) unresolved.push(row)
    }
    const routes = confirmed?.independentRoutes ?? [...new Set(Object.values(s.answers).flat().filter(a => a.round === r.number).map(a => a.author?.route ?? routeKey(a.author)))]
    return { ...base, independentRoutes: routes.sort(), unresolved, ...(passed.length === 1 ? {
      state: 'recommended' as const, satisfied: passed[0]!.satisfied, reason: 'Sole candidate supported by independent traces and checks; not a majority vote',
      recommended: { slot: passed[0]!.slot, evaluationId: passed[0]!.el.evaluationId, evaluationHash: passed[0]!.el.hash,
        rubricHash: passed[0]!.el.rubricHash, answerHash: passed[0]!.el.answerHash,
        evidence: [...new Set([...(passed[0]!.el.evidence ?? []).map(x => x.id), ...this.checksOf(passed[0]!.el).filter(c => c.status === 'pass').map(x => `check:${x.itemId}`)])] },
    } : { reason: passed.length > 1 ? 'Multiple evidence-supported passing options; no plurality tiebreak' : unresolved.length ? 'Disputed or incomplete evidence; unresolved rather than a majority vote' : 'No verified independently evaluated passing candidate' }) }
  }
  private checkerSnapshot(input: unknown, rulesHash: string): SolveCheckerSnapshot {
    const c = obj(input, 'checker')
    const checkerAuthor = roleIdentity(c.author, 'checker.author', true)
    const raw = arr<unknown>(c.checkers, 'checker.checkers', true)
    const children = raw.length ? arr<SolveChecker>(raw, 'checker.checkers') : undefined
    return { id: txt(c.id, 'checker.id'), version: txt(c.version, 'checker.version'), text: txt(c.text, 'checker.text'),
      subject: c.subject as 'question' | 'answer', ...(checkerAuthor ? { author: checkerAuthor } : {}), rulesHash,
      ...(children ? { checkers: children as unknown as SolveCheckerSnapshot['checkers'] } : {}) }
  }
  private checker(input: SolveChecker, rulesHash: string): { snapshot: SolveCheckerSnapshot; subject: 'question' | 'answer' } {
    const c = obj(input, 'checker')
    const subject = c.subject === undefined ? 'answer' : c.subject
    if (subject !== 'question' && subject !== 'answer') error('INVALID_CHECKER', 'checker subject must be question or answer')
    const run = checkerRun(c.run)
    const checkerAuthor = roleIdentity(c.author, 'checker.author', true)
    for (const nested of arr<unknown>(c.checkers, 'checker.checkers', true)) {
      const n = obj(nested, 'checker.checkers[]')
      if (!Object.keys(n).every(k => ['id', 'version', 'text', 'author', 'subject'].includes(k))) error('INVALID_CHECKER', 'nested checker snapshot may contain metadata only, no code')
      const nestedAuthor = authorJSON(n.author, 'checker.checkers[].author')
      if (!txt(n.id, 'checker.checkers[].id') || !txt(n.version, 'checker.checkers[].version') || !txt(n.text, 'checker.checkers[].text')
        || !nestedAuthor || (n.subject !== undefined && n.subject !== 'question' && n.subject !== 'answer'))
        error('INVALID_CHECKER', 'nested checker needs a complete metadata snapshot and its own recorded identity')
    }
    const snapshot: SolveCheckerSnapshot = { id: txt(c.id, 'checker.id'), version: txt(c.version, 'checker.version'), text: txt(c.text, 'checker.text'),
      subject: subject as 'question' | 'answer', ...(checkerAuthor ? { author: checkerAuthor } : {}), rulesHash }
    return { snapshot, subject: snapshot.subject }
  }
  private async bindCheckerImpl(round: string, evaluationId: unknown, snapshot: SolveRubricRecord): Promise<SolveState> {
    const key = txt(round, 'round')
    if (typeof evaluationId !== 'number' || !Number.isInteger(evaluationId) || evaluationId < 1) error('INVALID_CHECKER', 'bind-checker needs a numeric rubric lock id')
    const supplied = clone(snapshot)
    return this.serial(async () => {
      const s = await this.read()
      const locked = s.evaluators.find(e => e.id === evaluationId && String(e.round) === key && same(e, supplied))
        ?? error('MISSING_CHECKER', 'Host can bind only an exact locked rubric snapshot for this round')
      const rules = this.rules(s)
      const r = this.findRound(s, locked.round)
      if (locked.rulesHash !== rules.hash) error('INTEGRITY', 'Round/rules do not match the frozen rubric')
      const registered = this.assertBindable(r, locked, true, s)
      const func = this.registered(registered, locked)
      if (func.run !== undefined) {
        const checks = locked.rubric.filter(item => item.check !== undefined)
        if (checks.length) this.rulesFor(r, s)
        for (const item of checks) {
          if (!item.check) error('INTEGRITY', 'locked check rule is missing')
          const criterion = rules.criteria.find(c => c.id === item.criterionId)!
          if (locked.checker.subject === 'question' && criterion.id !== 'question') error('INVALID_CHECKER', 'question checks may only evaluate the question criterion')
          const subject = locked.checker.subject === 'question' ? JSON.stringify(this.publicTask(s)) : undefined
          if (subject !== undefined) this.runCheck(func.run, subject, item.criterionId)
        }
      }
      this.bindings.set(locked.rubricHash, func)
      return clone(s)
    })
  }
  private mirror(locked: SolveRubricRecord): string {
    return [
      `round=${locked.round} rulesHash=${locked.rulesHash} rubricHash=${locked.rubricHash}`,
      ...locked.rubric.map(item => JSON.stringify(item)),
    ].join('\n')
  }
  private registry(s: SolveState, locked: SolveRubricRecord): SolveRegisteredChecker | undefined {
    const key = locked.rubricHash
    const captured = this.bindings.get(key)
    if (captured) return captured
    if (this.lockedSnapshots.has(key)) {
      const prior = this.runtime.bindCheck === undefined && this.runtime.checkers?.[key]
        ? this.registrySnapshot(s, locked, this.runtime.checkers[key])
        : undefined
      if (prior) { this.assertIndependent(this.findRound(s, locked.round), locked.evaluator, prior, s); return prior }
      return undefined
    }
    return this.registrySnapshot(s, locked, this.runtime.checkers?.[key])
  }
  private registrySnapshot(s: SolveState, locked: SolveRubricRecord, existing: unknown): SolveRegisteredChecker | undefined {
    const key = locked.rubricHash
    if (existing) {
      const resolved = obj(existing, 'trusted checker registration')
      if (resolved.rubricHash !== undefined && resolved.rubricHash !== key) error('INVALID_CHECKER', 'registered checker does not name its frozen rubric')
      const prior = this.lockedSnapshots.get(key)
      if (prior) this.assertIndependent(this.findRound(s, locked.round), locked.evaluator, prior, s)
      const func: SolveRegisteredChecker = { id: txt(resolved.id, 'checker.id'), version: txt(resolved.version, 'checker.version'),
        text: txt(resolved.text, 'checker.text'), author: roleIdentity(resolved.author, 'checker.author', true),
        subject: (resolved.subject ?? 'answer') as SolveChecker['subject'], rubricHash: resolved.rubricHash as string | undefined ?? key,
        checkers: resolved.checkers as readonly SolveCheckVerifier[] | undefined, run: checkerRun(resolved.run) }
      this.assertBinding(func, locked)
      return func
    }
    const prior = this.lockedSnapshots.get(key)
    if (prior) {
      const cache = prior as SolveRegisteredChecker
      this.assertBinding(cache, locked)
      // Preserve this engine's captured closure. A fresh engine must call its
      // own host preparation/registration boundary, never borrow a callback
      // initialized by another instance (including a callback that throws).
      if (cache.run !== undefined) return cache
    }
    if (this.runtime.bindCheck === undefined) return undefined
    const func = this.runtime.bindCheck({
      meetingId: this.meetingId, round: locked.round, rubricHash: locked.rubricHash, rulesHash: locked.rulesHash, rubric: locked.rubric,
      rubricDigest: hash({ round: locked.round, rulesHash: locked.rulesHash, rubric: locked.rubric }),
      checker: locked.checker,
    })
    if (!func) return error('MISSING_CHECKER', 'No trusted checker bound to this exact frozen rubric')
    this.assertBinding(func, locked)
    this.bindings.set(key, func)
    return func
  }
  private assertBinding(func: SolveCheckVerifier, locked: SolveRubricRecord): void {
    const c = obj(func, 'trusted checker')
    const expected: SolveCheckerSnapshot = locked.checker
    if (!same(c, func) || c.id !== expected.id || c.version !== expected.version || c.text !== expected.text
      || (c.subject ?? 'answer') !== expected.subject || !same(roleIdentity(c.author, 'checker.author', true), expected.author ?? null))
      error('INTEGRITY', 'checker metadata differs from the locked snapshot')
    if (func.checkers !== undefined && func.checkers !== c.checkers) error('INTEGRITY', 'checker children changed after capture')
    const author = roleIdentity(c.author, 'checker.author', true)
    const nested = arr<unknown>(c.checkers, 'checker.checkers', true)
    if (nested.length !== (expected.checkers ?? []).length) error('INVALID_CHECKER', 'nested checker snapshot differs after lock')
    for (const [index, value] of nested.entries()) {
      const name = obj(value, 'nested checker')
      const recorded = expected.checkers![index]!
      for (const prop of Object.keys(name)) if (!['id', 'version', 'text', 'author', 'subject', 'run', 'checkers'].includes(prop))
        error('INVALID_CHECKER', 'nested checker contains fields outside its registered interface')
      const nestedAuthor = roleIdentity(name.author, 'nested checker.author', true)
      const nestedChildren = arr<unknown>(name.checkers, 'nested.checkers', true)
      if (txt(name.id, 'nested.id') !== recorded.id || txt(name.version, 'nested.version') !== recorded.version || txt(name.text, 'nested.text') !== recorded.text
        || name.subject !== recorded.subject || !same(nestedAuthor ?? null, recorded.author ?? null) || nestedChildren.length !== (recorded.checkers ?? []).length)
        error('INVALID_CHECKER', 'nested checker snapshot changed after lock')
      for (const [i, child] of nestedChildren.entries()) if (!same(child, recorded.checkers?.[i])) error('INVALID_CHECKER', 'nested checker component changed after lock')
      checkerRun(name.run, 'nested checker.run')
      this.assertIndependentRoles(name, expected.author!)
    }
    checkerRun(c.run)
  }
  private assertBindable(r: SolveRound, locked: SolveRubricRecord, requireHook: boolean, s: SolveState): SolveRegisteredChecker {
    const snapshot = locked.checker
    const rulesHash = locked.rulesHash
    const expected = { id: snapshot.id, version: snapshot.version, text: snapshot.text, subject: snapshot.subject, rulesHash,
      ...(snapshot.author !== undefined ? { author: snapshot.author } : {}),
      ...(snapshot.checkers !== undefined ? { checkers: snapshot.checkers } : {}) }
    if (locked.round !== r.number || !same(snapshot, expected)
      || !same(locked.rubricHash, hash({ round: locked.round, rulesHash, rubric: locked.rubric, checker: snapshot })))
      error('INTEGRITY', 'Rubric is not the exact frozen object')
    this.assertIndependent(r, locked.evaluator, snapshot, s)
    const func = this.registry(s, locked) ?? error('MISSING_CHECKER', 'Trusted host must bind/register the frozen checker')
    this.lockedSnapshots.set(locked.rubricHash, { id: snapshot.id, version: snapshot.version, text: snapshot.text,
      author: snapshot.author, subject: snapshot.subject, rulesHash,
      ...(snapshot.checkers ? { checkers: snapshot.checkers as unknown as SolveChecker[] } : {}) } as SolveCheckerSnapshot)
    return func
  }
  private resolveBinding(rulesHash: string, locked: SolveRubricRecord, s: SolveState): SolveRegisteredChecker {
    if (locked.rulesHash !== rulesHash) error('INTEGRITY', 'Rubric is not bound to this round/rules')
    return this.registered(this.bindings.get(locked.rubricHash) ?? this.registry(s, locked)
      ?? error('MISSING_CHECKER', 'No trusted checker bound to this exact frozen rubric')
      , locked)
  }
  private registered(func: SolveRegisteredChecker, locked: SolveRubricRecord): SolveRegisteredChecker {
    const depth = (f: SolveRegisteredChecker): number => 1 + (f.checkers ?? []).reduce((n, child) => {
      const nested = child as SolveRegisteredChecker
      return Math.max(n, 1 + (nested.checkers ?? []).reduce((m, item) => Math.max(m, (item as SolveRegisteredChecker).run ? depth(item as SolveRegisteredChecker) : 0), 0))
    }, 0)
    if (depth(func ?? error('MISSING_CHECKER', 'No trusted checker bound to this frozen rubric')) > 32) error('INVALID_CHECKER', 'nested checker depth is capped at 32')
    this.assertBinding(func, locked)
    return func
  }
  private runCheck(run: (input: string, criterionId: string) => SolveCheckVerdict | string, input: string, criterionId: string): SolveCheckVerdict {
    let verdict: unknown
    try { verdict = run(input, criterionId) }
    catch (e) { return { status: 'error', observed: false, reproduced: false, detail: e instanceof Error ? e.message || 'checker threw' : String(e) || 'checker threw' } }
    if (verdict !== null && typeof verdict === 'object' && typeof (verdict as { then?: unknown }).then === 'function')
      error('INVALID_CHECKER', 'checker.run must be synchronous and pure; async callbacks are not run')
    if (typeof verdict === 'string') return { status: 'unknown', detail: verdict.trim() || 'checker result needs proof' }
    if (verdict === null || typeof verdict !== 'object' || Array.isArray(verdict)) return { status: 'error', observed: false, reproduced: false, detail: 'checker returned an invalid verdict' }
    const v = obj(verdict, 'checker result')
    const detail: unknown = v.detail
    if (!['pass', 'fail', 'unknown', 'error'].includes(v.status as string) || typeof detail !== 'string' || !detail.trim())
      error('INVALID_CHECKER', 'checker must return non-empty pass/fail/unknown/error with detail')
    if ((v.observed !== undefined && typeof v.observed !== 'boolean') || (v.reproduced !== undefined && typeof v.reproduced !== 'boolean'))
      error('INVALID_CHECKER', 'checker verdict flags must be booleans')
    return { status: v.status as SolveCheckVerdict['status'], detail: detail as string,
      observed: v.observed === true, reproduced: v.reproduced === true }
  }
  private runChecker(r: SolveRound, slot: string, answer: SolveAnswer, locked: SolveRubricRecord, s: SolveState): SolveCheckRecord[] | undefined {
    const subject = String(locked.checker.subject ?? 'answer')
    const rules = this.rulesFor(r, s)
    const func = this.bindings.get(locked.rubricHash) ?? this.resolveBinding(rules.hash, locked, s)
    const tests = locked.rubric.filter(item => item.check !== undefined)
    const children = locked.checker.checkers ?? []
    if (tests.length === 0 && children.length === 0) return undefined
    if (subject === 'question' && children.length > 0) error('INVALID_CHECKER', 'question children must be registered as answer-independent checks')
      const checks: SolveCheckRecord[] = this.registeredChecks(locked)
    for (const item of tests) {
      if (subject === 'question' && item.criterionId !== 'question') error('INVALID_CHECKER', 'question checks may only evaluate the question criterion')
      const input = subject === 'question' ? JSON.stringify(this.publicTask(s)) : JSON.stringify({ slot, answerHash: r.seal!.hashes[slot], invocationId: answer.execution?.invocationId, output: answer.output })
      const verdict = func.run === undefined
        ? { status: 'unknown' as const, detail: 'Locked check has no trusted runner; cannot claim a fresh pass', observed: false, reproduced: false }
        : this.runCheck(func.run, input, item.criterionId)
      const parts = checks.map((c, i) => ({ record: c, index: i }))
      const index = parts.findIndex(p => p.record.itemId === item.id)
      if (index < 0) checks.push({ itemId: item.id, criterionId: item.criterionId, ...verdict })
      else checks[index] = { itemId: item.id, criterionId: item.criterionId, ...verdict }
    }
    return checks
  }
  private registeredChecks(locked: SolveRubricRecord): SolveCheckRecord[] {
    return (locked.checker.checkers ?? []).map((nested, index) => ({ itemId: 'nested:' + (index + 1), criterionId: nested.id,
      status: 'unknown' as const, detail: 'Registered child verified, but a standalone observed pass is not established' }))
  }
  private rules(s: SolveState): DefineRulesInput & { lockedAt: number; hash: string } {
    return s.rules ?? error('NO_RULES', 'rules not defined')
  }
  private rulesFor(r: SolveRound, s: SolveState): DefineRulesInput & { lockedAt: number; hash: string } {
    const rules = this.rules(s)
    if (!r.rulesHash || r.rulesHash !== rules.hash || !r.seal || r.seal.rulesHash !== rules.hash)
      error('INTEGRITY', 'round rules are not the active frozen rules')
    return rules
  }
  private checksOf(e: SolveEvaluation): SolveCheckRecord[] {
    return e.checks ?? []
  }
  private unresolved(round: number, roundHash: string, reason: string, authority: SolveAuthority): SolveResolution {
    return { id: 0, round, roundHash, at: this.now(), state: 'unresolved', authority, reason, unresolved: [], satisfied: [], independentRoutes: [] }
  }
  private answerPublic(a: SolveAnswer, slot: string, s: SolveState): Omit<SolveAnswer, 'sealedAt'> {
    const publicTask = this.publicTask(s)
    const authorPacket: AuthorPacket = { slot, publicTask, packetSha256: hash({ slot, publicTask }) }
    return { id: 1, round: a.round, slot, output: a.output, evidence: a.evidence, unknowns: a.unknowns,
      ...(a.author !== undefined ? { author: a.author } : {}), ...(a.execution !== undefined ? { execution: a.execution } : {}),
      authorPacket, authorPacketHash: authorPacket.packetSha256, submittedAt: a.submittedAt }
  }
  private resolveHistory(res: SolveResolution, s: SolveState): SolveResolution {
    if (res.id === 0) return this.unresolved(res.round, res.roundHash, res.reason, res.authority)
    const r = this.findRound(s, res.round)
    const previous = s.resolutions.filter(x => x.round === r.number && x.id < res.id).at(-1)
    const { id, at: _at, authority: _auth, recheckOf: _recheck, reviewedBy: _review, userDecision, ...projection } = res
    return { ...projection, id, at: res.at, authority: _auth,
      ...(res.reviewedBy ? { reviewedBy: roleIdentity(res.reviewedBy, 'reviewedBy', true) } : {}), ...(previous ? { recheckOf: previous.id } : {}) }
  }
  private assertIndependent(r: SolveRound, evaluator: SolveAuthor | undefined, checker: SolveCheckerSnapshot | null, s: SolveState): void {
    if (evaluator !== undefined && evaluator.key === 'host-evaluator') error('INVALID_AUTHOR', 'use a different host evaluator key')
    const entries = Object.entries(s.answers).filter(([k]) => k.startsWith(`${r.number}:`))
    const record = checker?.author ?? error('INVALID_AUTHOR', 'checker needs its own recorded identity')
    for (const nested of checker?.checkers ?? []) this.assertIndependentRoles(nested, record)
    for (const [, [answer]] of entries) {
      if (!answer) continue
      if (!evaluator || !answer.author || !checker?.author) error('INVALID_AUTHOR', 'captain must record author and independent evaluator/checker identities')
      const evaluateKey = evaluator!.key
      const authorKey = answer.author!.key
      if (hash(answer) !== r.seal?.hashes[answer.slot]) error('INTEGRITY', 'answer seal mismatch')
      if (evaluateKey === authorKey) error('CONFLICT_OF_INTEREST', 'answer author cannot evaluate their own answer')
      this.assertAnswerRole(record, answer, 'checker')
      for (const nested of checker?.checkers ?? []) this.assertAnswerRole(nested, answer, 'nested checker')
      for (const [header, authority] of entries) {
        if (header !== key(r.number, answer.slot) && authority[0]?.slot === evaluateKey) error('CONFLICT_OF_INTEREST', 'answer slot cannot evaluate another slot')
      }
      // Same explicit execution invocations are NOT independent records, even
      // with a new evaluator name. Missing execution is only an untested claim.
      const invocation = answer.execution?.invocationId
      if (invocation !== undefined && invocation === (evaluator as SolveRoleIdentity).executionInvocationId) error('CONFLICT_OF_INTEREST', 'same verified execution as answer')
      const ancestor = (evaluator as SolveRoleIdentity).parentSessionId
      if (ancestor !== undefined && (ancestor === invocation || ancestor === answer.execution?.parentSessionId
        || (answer.execution?.artifacts as string[] | undefined)?.includes(ancestor))) error('CONFLICT_OF_INTEREST', 'evaluator shares an execution/session lineage with answer')
    }
  }
  private assertIndependentRoles(nested: unknown, checkerAuthor: SolveRoleIdentity): void {
    const n = obj(nested, 'nested checker')
    const author = roleIdentity(n.author, 'nested checker.author', true)
    if (!author) error('INVALID_AUTHOR', 'nested checker needs its own recorded identity')
    if (author.key === checkerAuthor.key || same(author, checkerAuthor)) error('CONFLICT_OF_INTEREST', 'separate nested checker from checker author')
    if (!same(author, checkerAuthor)) error('INVALID_AUTHOR', 'nested checker needs its own verified route')
    if (author.key === '') error('INVALID_AUTHOR', 'nested checker needs a nonempty identity')
  }
  private assertAnswerRole(role: SolveRoleIdentity, answer: SolveAnswer, label: string): void {
    if (role.key === answer.author?.key || same(role, answer.author)) error('CONFLICT_OF_INTEREST', `${label} is not independent of the answer author`)
    if (role.parentSessionId !== undefined && (role.parentSessionId === answer.execution?.invocationId || role.parentSessionId === answer.execution?.parentSessionId
      || (answer.execution?.artifacts as string[] | undefined)?.includes(role.parentSessionId))) error('CONFLICT_OF_INTEREST', `${label} shares a recorded execution/session lineage with answer`)
    if (role.executionInvocationId !== undefined && role.executionInvocationId === (answer.execution?.invocationId ?? answer.slot))
      error('CONFLICT_OF_INTEREST', `${label} shares a recorded execution with answer`)
  }
  private findRound(s: SolveState, round: number): SolveRound {
    if (!s.rules || !Number.isInteger(round) || round < 1) error('UNKNOWN_ROUND', 'Claim a positive numeric round after defining rules')
    const r = s.rounds.find(r => r.number === round)
    if (!r) return error('UNKNOWN_ROUND', `round ${round} is not claimed`)
    return r
  }
  private publicTask(s: SolveState | undefined): PublicSolveTask {
    if (!s) return error('NO_RULES', 'rules not defined')
    const { question, criteria, constraints, materials } = this.rules(s)
    const pub = { question, criteria, constraints: constraints ?? [], materials: materials ?? [] }
    return { ...pub, ruleHash: this.rules(s).hash }
  }
  private checkQuote(s: SolveState, evidence: SolveEvidence): void {
    if (!evidence.source) return
    this.checkSource(s, evidence.source)
  }
  private checkSource(s: SolveState, source: SolveSource): void {
    const m = s.rules!.materials?.find(x => x.id === source.materialId)
    if (!m || !m.text.includes(source.quote)) return error('INVALID_EVIDENCE', 'evidence quote does not occur in the shared material')
      if (source.line !== undefined && !m.text.split(/\r?\n/)[source.line - 1]?.includes(source.quote)) error('INVALID_EVIDENCE', 'evidence source line does not contain the quote')
  }
  private requireAuthority(_ref: string): void { if (!this.runtime.verifyAuthority) error('MISSING_AUTHORITY', 'no trusted host decision-card authority binding') }
  private async verifyAuthority(ref: string, s: SolveState): Promise<void> {
    this.requireAuthority(ref)
    if (s.rules?.decisionRef !== undefined && ref !== s.rules.decisionRef) error('MISSING_AUTHORITY', 'not the referenced user decision')
    let valid: unknown
    try { valid = await this.runtime.verifyAuthority!(ref) } catch { error('MISSING_AUTHORITY', 'host could not verify the referenced user decision') }
    if (valid !== true) error('MISSING_AUTHORITY', 'host did not verify the referenced user decision')
  }
  private serial<T>(fn: () => Promise<T>): Promise<T> {
    return withMeetingLock(`solve:${resolve(this.file).toLowerCase()}`, async () => {
      // Do not process a pending AsyncLocalStorage context as a different
      // engine token when a second call arrives on another engine to this file.
      return await fn()
    })
  }
  private async mutate(input: Data, fn: (s: SolveState) => Promise<SolveState | boolean | void>): Promise<SolveState> {
    return this.serial(async () => {
      const s = await this.read()
      if (s.budget.exhausted) error('BUDGET_EXHAUSTED', 'Solving paused after budget/cost stop; host must explicitly adjust budget')
      if (s.budget.maxElapsedMs !== undefined && this.now() - (s.budget.startedAt ?? 0) > s.budget.maxElapsedMs) {
        error('BUDGET_EXHAUSTED', 'Local elapsed-time cap reached; host must explicitly adjust budget')
      }
      if (s.budget.limit?.maxCalls !== undefined && s.budget.calls + 1 > s.budget.limit.maxCalls) error('BUDGET_EXHAUSTED', 'Local operation count cap reached; not a provider bill')
      const textSize = Object.entries(input).reduce((n, [, v]) => n + (typeof v === 'string' ? v.length : 0), 0)
      const draft = clone(s)
      if (s.budget.limit?.maxInputChars !== undefined && s.budget.inputChars + textSize > s.budget.limit.maxInputChars) error('BUDGET_EXHAUSTED', 'Local input-character cap reached; not model token usage')
      if (s.budget.limit?.maxCalls !== undefined && draft.budget.calls + 1 >= s.budget.limit.maxCalls) draft.budget.exhausted = true
      draft.budget.calls += 1; draft.budget.inputChars += textSize
      draft.budget.exhausted = false
      if (await fn(draft) === false) return clone(s)
      return this.persist(draft)
    })
  }
  private async persist(s: SolveState): Promise<SolveState> {
    s.updatedAt = this.now()
    await mkdir(this.directory, { recursive: true })
    await writeTextAtomic(this.file, JSON.stringify(s, null, 2))
    return clone(s)
  }
  private async read(acceptDamage = false): Promise<SolveState> {
    let raw: string
    try { raw = await readFile(this.file, 'utf8') } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e
      return { schemaVersion: SOLVE_SCHEMA_VERSION, meetingId: this.meetingId, ruleHistory: [], rounds: [], answers: {}, evaluators: [], evaluations: [], audits: [], resolutions: [],
        resolution: this.unresolved(0, '', 'No solving round yet', 'captain'), budget: { calls: 0, inputChars: 0, authorInputChars: 0 }, updatedAt: 0 }
    }
    let parsed: unknown
    try { parsed = JSON.parse(raw) } catch { return error('INTEGRITY', 'solve.json is malformed; refusing to overwrite evidence') }
    const s = obj(parsed, 'solve.json') as unknown as SolveState
    if (s.schemaVersion !== SOLVE_SCHEMA_VERSION || s.meetingId !== this.meetingId || !Array.isArray(s.rounds) || !Array.isArray(s.evaluations) || !Array.isArray(s.audits) || !obj(s.answers, 'answers') || !obj(s.resolution, 'resolution')) return error('INTEGRITY', 'solve.json schema/meeting mismatch')
    // Recheck hashes rather than trusting unvalidated hand edits. A warning
    // here is not cryptographic authentication of untrusted host code.
    if (s.rules !== undefined) {
      const rulesHash = s.rules.hash
      const { hash: h, lockedAt: _, ...rest } = s.rules
      if (!s.rules.lockedAt || h !== hash({ ...rest, constraints: rest.constraints ?? [], materials: rest.materials ?? [] }) ) error('INTEGRITY', 'rules hash differs from locked standard')
      for (const m of s.rules.materials ?? []) if (!m.text || m.public !== true) error('INTEGRITY', 'non-public/missing shared material')
    }
    if (!Array.isArray(s.evaluators)) error('INTEGRITY', 'evaluators are missing')
    for (const e of s.evaluators) {
      const { rubric, checker, ...meta } = clone(e) as unknown as SolveRubricRecord
      if (meta.at === undefined || checker?.rulesHash !== e.rulesHash || e.rulesHash !== s.rules?.hash
        || !e.rubricHash || e.rubricHash !== hash({ round: e.round, rulesHash: e.rulesHash, rubric, checker })
        || !same(checker, this.checker(checker as unknown as SolveChecker, e.rulesHash).snapshot) || e.id !== s.evaluators.indexOf(e) + 1
        || (e.evaluator !== undefined && !same(roleIdentity(e.evaluator, 'evaluator', true), e.evaluator))) error('INTEGRITY', 'locked rubric snapshot differs')
      if (!same(e.rubric, [...e.rubric.filter(x => x.criterionId === 'question'), ...e.rubric.filter(x => x.criterionId !== 'question')])) {
        error('INTEGRITY', 'rubric snapshot has an unexpected criterion/subscore binding')
      }
    }
    if (s.rules !== undefined && (s.ruleHistory.length === 0 || !s.ruleHistory.some(v => same(v, s.rules)))) {
      error('INTEGRITY', 'locked rules have no matching ruleHistory record')
    }
    for (const r of s.rounds) if (r.roundHash !== undefined) {
      const seal: NonNullable<SolveRound['seal']> | undefined = r.seal
      if (!seal || !s.rules || r.rulesHash !== seal.rulesHash || !s.ruleHistory.some(v => v.hash === r.rulesHash)
        || r.roundHash !== hash({ round: r.number, task: r.task ?? null, rulesHash: r.rulesHash, answers: seal.hashes })) return error('INTEGRITY', 'round seal binding mismatch')
      if (!same(seal.hashes, Object.fromEntries(Object.entries(seal.hashes).sort(([l], [rr]) => l.localeCompare(rr))))) error('INTEGRITY', 'sealed slot order differs')
      for (const [slot, h] of Object.entries(seal.hashes)) {
        const a = s.answers[key(r.number, slot)]?.[0]
        if (!a?.authorPacket || !a.sealedAt || hash(a) !== h) return error('INTEGRITY', 'sealed answer changed')
        const { packetSha256, ...pub } = a.authorPacket as unknown as AuthorPacket
        if (packetSha256 !== hash(pub)) error('INTEGRITY', 'author packet hash differs from its public contents')
        const exactPacket: AuthorPacket = { slot, publicTask: this.publicTask(s), packetSha256: hash({ slot, publicTask: this.publicTask(s) }) }
        if (!same(a.authorPacket, exactPacket) || a.authorPacketHash !== packetSha256)
          error('INTEGRITY', 'answer packet differs from the exact sealed task/answer binding')
        if ((a.evidence.length === 0) !== (a.authorPacket.publicTask.criteria.length === 0)
          || (a.authorPacket.publicTask.criteria.some(c => c.verify === 'evidence') && a.evidence.length === 0)) error('INTEGRITY', 'answer evidence inventory is missing')
        const expectedProjection = JSON.parse(JSON.stringify(a)) as SolveAnswer
        delete expectedProjection.sealedAt
        if (!same(expectedProjection, { ...this.answerPublic(a, answerPayload(a), s), authorPacket: exactPacket })) error('INTEGRITY', 'sealed answer contains an unhashed field')
        for (const ev of a.evidence) if (ev.source) this.checkSource(s, ev.source)
      }
    }
    for (const [slotKey, answers] of Object.entries(s.answers)) {
      for (const a of answers) {
        if (!slotKey.startsWith(`${a.round}:`) || a.slot !== slotOf(slotKey.split(':')[1])) error('INTEGRITY', 'answer key/slot mismatch')
        if (a.author !== undefined && !same(a.author, authorOf(a.author))) error('INTEGRITY', 'answer has an invalid author record')
        for (const field of ['invocationId', 'parentSessionId', 'messageSource'] as const) if (a.execution?.[field] !== undefined) optRunId(a.execution[field], `execution.${field}`)
        const pub = this.answerPublic(a, answerPayload(a), s)
        if (a.sealedAt === undefined && (!same(answers, [pub]) || pub.authorPacket.packetSha256 !== pub.authorPacketHash)) error('INTEGRITY', 'open answer does not match its packet')
      }
    }
    for (const e of s.evaluations) {
      const { hash: recordedHash, ...evaluation } = e
      if (!recordedHash || hash(evaluation) !== recordedHash) error('INTEGRITY', 'evaluation hash differs from its binding')
      if (!s.rules || e.rulesHash !== s.rules.hash || optRunId(e.runId) !== e.runId || e.id !== s.evaluations.indexOf(e) + 1)
        error('INTEGRITY', 'evaluation has no valid per-answer run metadata')
      const answer = s.answers[key(e.round, e.slot)]?.[0]
      if (!answer || e.slot !== slotOf(e.slot) || e.answerHash !== hash(answer)) error('INTEGRITY', 'evaluation answer fingerprint differs')
      const round = s.rounds.find(v => v.number === e.round)
      const locked = s.evaluators.find(x => x.id === e.evaluationId && x.round === e.round && x.rulesHash === e.rulesHash && x.rubricHash === e.rubricHash)
      if (!locked || e.roundHash !== hash({ round: e.round, task: s.rounds.find(r => r.number === e.round)?.task ?? null, rulesHash: e.rulesHash, answers: s.rounds.find(r => r.number === e.round)?.seal?.hashes })
        || (!acceptDamage && e.inputHash !== hash({ results: e.results, evidence: e.evidence, text: e.text, runId: e.runId, evaluator: e.evaluator })))
        error('INTEGRITY', 'evaluation is not bound to its locked rubric/round/input')
      if (e.evaluator !== undefined && !same(e.evaluator, authorJSON(e.evaluator, 'evaluator'))) error('INTEGRITY', 'evaluation has an invalid evaluator identity')
      if (locked && locked.checker.subject === 'answer' && (locked.rubric.some(x => x.check !== undefined) || locked.checker.checkers?.length)) {
        const checks = e.checks ?? []
        if (checks.length !== locked.rubric.length || !same(checks.map(c => [c.itemId, c.criterionId]), locked.rubric.map(i => [i.id, i.criterionId]))) error('INTEGRITY', 'saved check results do not match the frozen rubric')
        for (const check of checks) {
          const v = this.runCheck(() => ({ status: check.status, detail: check.detail, observed: check.observed, reproduced: check.reproduced }), '', check.criterionId)
          if (!same(v, { status: check.status, detail: check.detail, observed: check.observed ?? false, reproduced: check.reproduced ?? false })) error('INTEGRITY', 'check result contains fields outside the verdict schema')
        }
      }
      for (const ev of [...(e.evidence ?? []), ...(e.results ?? []).flatMap(x => x.evidence ?? [])]) if (ev.source) this.checkSource(s, ev.source)
    }
    for (const a of s.audits) {
      const { hash: recordedHash, ...audit } = a
      if (hash(audit) !== recordedHash) error('INTEGRITY', 'audit hash differs from its binding')
      const answer = s.answers[key(a.round, a.slot)]?.[0]
      if (!answer) error('INTEGRITY', 'audit does not match its sealed answer')
      const round = this.findRound(s, a.round)
      if (!answer || a.id !== s.audits.indexOf(a) + 1 || a.roundHash !== round.roundHash || a.slot !== slotOf(a.slot)) error('INTEGRITY', 'audit does not match its sealed answer')
      this.checkAuditDisposition(s, a, answer as SolveAnswer)
      if (!same(a.challenges.map(c => c.id), [...new Set(a.challenges.map(c => c.id))])) error('INTEGRITY', 'duplicate audit challenge ids')
      for (const c of a.challenges) for (const ev of c.evidence) if (ev.source) this.checkSource(s, ev.source)
    }
    for (const res of s.resolutions) {
      if (!same(res, this.resolveHistory(res, s)) || res.authority !== 'captain' && (res.authority !== 'user' || !res.userDecision
        || (s.rules?.decisionRef !== undefined && res.userDecision.decisionRef !== s.rules.decisionRef))) error('INTEGRITY', 'unverified resolution history')
    }
    if (!same(s.resolutions.at(-1) ?? this.unresolved(0, '', 'No solving round yet', 'captain'), s.resolution)) error('INTEGRITY', 'resolution history is inconsistent')
    if (!Number.isInteger(s.budget.calls) || s.budget.calls < 0 || !Number.isFinite(s.budget.inputChars) || s.budget.inputChars < 0) error('INTEGRITY', 'malformed local budget records')
    return s as SolveState
  }
}

// Interface refinements used by implementation; intentionally not separate
// persisted ledger files.
/** Captain-side status projection omits answer text, but not resolution details. */
export function compactStatus(s: SolveState): object {
  return { meetingId: s.meetingId, rulesHash: s.rules?.hash, rounds: s.rounds.map(r => ({ round: r.number, sealed: r.seal !== undefined, roundHash: r.roundHash, slots: Object.keys(r.seal?.hashes ?? {}) })),
    evaluations: s.evaluations.length, audits: s.audits.length, resolution: s.resolution, budget: s.budget }
}
function phase(s: SolveState): string {
  const r = s.rounds.at(-1)
  if (!s.rules) return 'define-rules'
  if (!r) return 'claim-round'
  if (!r.seal) return 'collect-answers'
  if (s.evaluations.length === 0) return 'lock-and-evaluate'
  return s.resolution.round === r.number && s.resolution.state === 'recommended' ? 'recommended' : s.resolutions.some(x => x.round === r.number) ? 'resolved-' + s.resolution.state : 'resolve'
}

export function createSolveEngine(runtime: SolveRuntime): PureSolveEngine {
  return new PureSolveEngine(runtime)
}
