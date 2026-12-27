/**
 * Pure, bounded in-memory index for receipts supplied by a trusted consumer.
 * A receipt is a typed value, NOT a signature or a claim of verified truth.
 * It only covers the exact claim version to which the host pinned it. This module
 * does not authenticate callers, write sessions, grade proof, or decide outcomes.
 */
export const EVIDENCE_SCHEMA = 1 as const
export type CheckResult = 'passed' | 'failed' | 'inconclusive'
export type EvidenceStatus = 'supported' | 'contradicted' | 'unknown'

export interface EvidenceScope {
  readonly id: string
  /** Exact checked artifact/snapshot identifier. The source must bind this to its contents. */
  readonly digest: string
  readonly revision?: string
}

/** The assertion being tested. A scope or check variant is a new version, not a retry. */
export interface Claim {
  readonly id: string
  readonly versionId: string
  readonly assertion: string
  readonly scope: EvidenceScope
  readonly check: string
}

/** Bookkeeping only. This is deliberately not part of status' match key. */
export interface ClaimRecord {
  readonly claim: Claim
  readonly version: 1
  readonly identity: string
}

/**
 * A result already bound by the consuming runtime to this claim, scope, and check.
 * Concrete hosts provide validation and immutable storage when they vouch for one.
 * Neither this module nor a model may promote ordinary text into an EvidenceReceipt.
 */
export interface EvidenceReceipt {
  readonly kind: 'evidence-receipt'
  readonly receiptId: string
  readonly claim: Claim
  /** The source's typed outcome, not a proof of its origin or of the assertion. */
  readonly result: CheckResult
  readonly output?: string
}

interface UntestedCoverage {
  readonly versionId: string
  readonly identity: string
  readonly claim?: Claim
  readonly receipts: readonly Readonly<EvidenceReceipt>[]
}
interface TestedCoverage extends UntestedCoverage {
  readonly claim: Claim
}
export type NotTestedReason = 'no-receipts' | 'claim-mismatch' | 'scope-mismatch' | 'runner-mismatch' | 'untrusted-check'
export interface UntestedStatus extends UntestedCoverage { readonly status: 'not-tested'; readonly reason: NotTestedReason }
export interface PartialTrustStatus extends TestedCoverage { readonly status: 'not-tested'; readonly reason: 'untrusted-check' }
export type ValidRejection = 'no-result' | 'only-inconclusive' | 'results-cancel' | 'untrusted-check'
interface RejectedStatus extends TestedCoverage {
  readonly status: 'unknown'
  readonly reason: ValidRejection
}
interface ResolvedStatus extends TestedCoverage {
  readonly status: 'supported' | 'contradicted'
}
export type EvidenceStatusReport = UntestedStatus | PartialTrustStatus | RejectedStatus | ResolvedStatus

export type ReceiptDisposition =
  | 'indexed' | 'duplicate' | 'untrusted-check' | 'not-test-result' | 'claim-mismatch'

export interface ReceiptResult {
  readonly disposition: ReceiptDisposition
  readonly indexed: boolean
}

export interface EvidenceIndexOptions {
  /** A host-selected trust boundary for one receipt. Do not default to every receipt. */
  readonly isTrustedReceipt: (receipt: Readonly<EvidenceReceipt>) => boolean
  /** Host-supplied, previously verified records for this in-memory view. */
  readonly initialReceipts?: Iterable<Readonly<EvidenceReceipt>>
}

export interface EvidenceIndex {
  readonly receipts: readonly Readonly<EvidenceReceipt>[]
  readonly claims: readonly ClaimRecord[]
  register(claim: Readonly<Claim>): ClaimRecord
  record(receipt: Readonly<EvidenceReceipt>): ReceiptResult
  status(claimId: string, versionId?: string): EvidenceStatusReport
}

const wellFormed = (text: string): boolean => !/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(text)

function bound(value: unknown, name: string, limit = 1024): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > limit ||
      !wellFormed(value) || /[\p{Cc}\p{Cs}]/u.test(value)) {
    throw new TypeError(`Invalid evidence ${name}`)
  }
  return value
}

function object<const K extends string>(value: unknown, keys: readonly K[], name: string): Record<K, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value) ||
      Object.getPrototypeOf(value) !== Object.prototype) {
    throw new TypeError(`Invalid evidence ${name}`)
  }
  const own = Object.keys(value)
  for (const key of own) {
    if (!keys.includes(key as K) || !Object.hasOwn(value, key)) throw new TypeError(`Invalid evidence ${name}`)
  }
  return value as Record<K, unknown>
}

/** Own a copy, checking the actual typed values. Omitted optional fields stay omitted. */
export function parseEvidenceClaim(value: unknown): Claim {
  const c = object(value, ['id', 'versionId', 'assertion', 'scope', 'check'] as const, 'claim')
  const s = object(c.scope, ['id', 'digest', 'revision'] as const, 'scope')
  const revision = s.revision === undefined ? undefined : bound(s.revision, 'scope revision')
  return Object.freeze({
    id: bound(c.id, 'claim id'),
    versionId: bound(c.versionId, 'claim versionId'),
    assertion: bound(c.assertion, 'assertion', 16384),
    scope: Object.freeze({ id: bound(s.id, 'scope id'), digest: bound(s.digest, 'scope digest'), ...(revision === undefined ? {} : { revision }) }),
    check: bound(c.check, 'check'),
  })
}

// JSON only encodes compared strings. Check the owned values' own data
// properties before encoding, without relying on native TS comparison lowering.
function sameClaimValue(left: Claim, right: Claim): boolean {
  const canonical = (claim: Claim): string => JSON.stringify({
    id: claim.id, versionId: claim.versionId, assertion: claim.assertion,
    scope: { id: claim.scope.id, digest: claim.scope.digest, revision: claim.scope.revision },
    check: claim.check,
  })
  const equal = canonical(left) === canonical(right)
  return equal
}

function freeReceipt(claim: Claim, receiptId: string, result: CheckResult, output?: string): Readonly<EvidenceReceipt> {
  const fields = { id: claim.id, versionId: claim.versionId, assertion: claim.assertion, scope: Object.freeze({
    id: claim.scope.id, digest: claim.scope.digest, ...(claim.scope.revision === undefined ? {} : { revision: claim.scope.revision }),
  }), check: claim.check }
  return Object.freeze({
    kind: 'evidence-receipt' as const, receiptId, claim: Object.freeze(fields), result, ...(output === undefined ? {} : { output }),
  })
}

function validateReceiptShape(value: unknown): { readonly receiptId: string; readonly claim: Claim; readonly result: CheckResult; readonly output?: string } {
  const r = object(value, ['kind', 'receiptId', 'claim', 'result', 'output'] as const, 'receipt')
  const receiptId = bound(r.receiptId, 'receipt id')
  if (r.kind !== 'evidence-receipt' || typeof r.result !== 'string' ||
      !(r.result === 'passed' || r.result === 'failed' || r.result === 'inconclusive') ||
      (r.output !== undefined && (typeof r.output !== 'string' || r.output.length > 65536 || !wellFormed(r.output)))) {
    throw new TypeError('Invalid evidence receipt')
  }
  return { receiptId, claim: parseEvidenceClaim(r.claim), result: r.result, ...(r.output === undefined ? {} : { output: r.output }) }
}

/**
 * The host supplies actual outcomes. A model can run a host's tools but cannot
 * impersonate its receipt channel. Valid receipts are frozen snapshots and do not
 * reauthenticate later (e.g. after revocation, replacement or deletion).
 */
export function createEvidenceIndex(options: EvidenceIndexOptions): EvidenceIndex {
  if (options === null || typeof options !== 'object' ||
      typeof options.isTrustedReceipt !== 'function') {
    throw new TypeError('Trusted receipt validator required')
  }
  const claims = new Map<string, ClaimRecord>()
  const versions = new Map<string, ClaimRecord>()
  const identities = new Map<string, string>()
  const receipts = new Map<string, Readonly<EvidenceReceipt>>()
  let total = 0
  const counts = new Map<string, number>()
  const defaultLimit = 2048
  const maxPerClaim = 64
  const initialCount = (input: unknown): void => {
    const r = validateReceiptShape(input)
    const id = r.claim.id
    const n = (counts.get(id) ?? 0) + 1
    counts.set(id, n)
    if (n > maxPerClaim) {
      counts.set(id, n - 1)
      throw new RangeError('Evidence receipt limit reached')
    }
    total++
    if (total > defaultLimit) {
      counts.set(id, n - 1)
      throw new RangeError('Too many evidence receipts')
    }
  }
  if (options.initialReceipts !== undefined) {
    const supplied = options.initialReceipts
    if (supplied === null || typeof supplied !== 'object') throw new TypeError('Invalid initial evidence receipts')
    const initial = Array.from(supplied, (copy) => structuredClone(copy))
    for (const item of initial) {
      initialCount(item)
      recordReceipt(item)
    }
  }

  /** Register one stable claim version. Conflicting identities and versions are refused. */
  function register(claimInput: Readonly<Claim>): ClaimRecord {
    const claim = parseEvidenceClaim(claimInput)
    const identity = JSON.stringify([claim.id, claim.versionId])
    const known = versions.get(identity)
    if (known !== undefined) {
      if (!sameClaimValue(known.claim, claim)) throw new Error('Claim version already registered with different content')
      return known
    }
    if (claims.has(claim.id)) throw new Error('Claim already registered with a different versionId')
    if (identities.has(claim.versionId)) throw new Error('versionId already used by a different claim')
    const record: ClaimRecord = Object.freeze({ claim: Object.freeze(claim), version: 1, identity })
    claims.set(claim.id, record)
    versions.set(identity, record)
    identities.set(claim.versionId, identity)
    return record
  }

  /** Trust an owned snapshot, not an object reference from the model or browser. */
  function accepts(receipt: Readonly<EvidenceReceipt>): boolean {
    try { return options.isTrustedReceipt(receipt) === true }
    catch { return false }
  }

  function originalClaim(claim: Claim): ClaimRecord | undefined {
    return versions.get(JSON.stringify([claim.id, claim.versionId]))
  }

  /**
   * Index a receipt only if it is bound to a registered claim. Unknown claims do
   * not get created implicitly. Re-submission is exact idempotence; an altered or
   * newly untrusted receipt under an existing receiptId is refused, never upgraded.
   */
  function recordReceipt(inputReceipt: Readonly<EvidenceReceipt>): ReceiptResult {
    // Read the ID once, validate it before any equality/trust operation.
    const r = validateReceiptShape(inputReceipt)
    const receiptId = r.receiptId
    const receipt = freeReceipt(r.claim, receiptId, r.result, r.output)
    const existing = receipts.get(receiptId)
    const known = originalClaim(receipt.claim)
    if (known === undefined) return { disposition: 'claim-mismatch', indexed: false }
    if (!sameClaimValue(known.claim, receipt.claim)) return { disposition: 'not-test-result', indexed: false }
    if (existing !== undefined) {
      if (!sameClaimValue(existing.claim, receipt.claim) || existing.result !== receipt.result ||
          existing.output !== receipt.output) throw new Error('Receipt id already used for different contents')
      // A prior failed trust attempt or a withdrawn receipt is not evidence.
      // Re-check the supplied receipt and require trust again; never upgrade a
      // held snapshot or an unknown attempt into a durable duplicate.
      const accepted = accepts(receipt)
      return accepted === true
        ? { disposition: 'duplicate', indexed: false }
        : { disposition: 'untrusted-check', indexed: false }
    }
    const accepted = accepts(receipt)
    if (accepted !== true) return { disposition: 'untrusted-check', indexed: false }
    // The validator runs before insertion; if it re-entered this index, the count
    // and ID rechecks reject conflicting writes rather than overwriting them.
    if (total >= defaultLimit || (counts.get(receipt.claim.id) ?? 0) >= maxPerClaim) {
      throw new RangeError('Evidence receipt limit reached')
    }
    if (receipts.has(receiptId)) throw new Error('Receipt id was claimed during validation')
    receipts.set(receiptId, receipt)
    total++
    counts.set(receipt.claim.id, (counts.get(receipt.claim.id) ?? 0) + 1)
    return { disposition: 'indexed', indexed: true }
  }

  /**
   * Return a frozen, isolated result for the claim's CURRENT version and exact scope/check.
   * The index checks the host's supplied outcomes, not whose model wrote them.
   * An unresolved result never becomes a pass; passing the same result twice is not proof.
   * Trust is checked again on read. Missing trust cannot veto a trusted receipt.
   */
  function status(claimId: string, versionId?: string): EvidenceStatusReport {
    const known = claims.get(claimId)
    if (known === undefined || (versionId !== undefined && versionId !== known.claim.versionId)) {
      return Object.freeze({ status: 'not-tested', reason: 'claim-mismatch', identity: JSON.stringify([known?.claim.id ?? claimId, versionId ?? known?.claim.versionId ?? '']), versionId: versionId ?? known?.claim.versionId ?? '', receipts: Object.freeze([]) })
    }
    const claim = known.claim
    // The identity key deduplicates receipts, NOT results: hosts can apply their own
    // execution uniqueness policy before handing results to this index.
    const matching = [...receipts.values()].filter((r) => r.claim.id === claim.id)
    const sameVersion = matching.filter((r) => r.claim.versionId === claim.versionId)
    const scoped = sameVersion.filter((r) => r.claim.scope.id === claim.scope.id && r.claim.check === claim.check)
    const applied = scoped.filter((r) =>
      r.claim.assertion === claim.assertion && r.claim.scope.digest === claim.scope.digest &&
      r.claim.scope.revision === claim.scope.revision)
    // Recheck only exact same-version/scope/check receipts for eligibility. A
    // result for a different scope cannot veto this one without a known link.
    const validated = applied.filter((r) => accepts(r))
    const base = { versionId: claim.versionId, identity: known.identity, claim }
    if (applied.length === 0) {
      const reason: NotTestedReason = matching.length === 0 ? 'no-receipts'
        : sameVersion.length === 0 || matching.some((r) => !r.claim.versionId.trim()) ? 'claim-mismatch'
        : scoped.every((r) => r.claim.assertion !== claim.assertion) ? 'runner-mismatch'
        : scoped.some((r) => r.claim.assertion === claim.assertion) ? 'scope-mismatch' : 'runner-mismatch'
      return Object.freeze({ status: 'not-tested', reason, ...base, receipts: Object.freeze([]) })
    }
    if (validated.length !== applied.length) {
      return Object.freeze({ status: 'not-tested', reason: 'untrusted-check', ...base, receipts: Object.freeze(validated) })
    }
    const passed = validated.filter((r) => r.result === 'passed')
    const failed = validated.filter((r) => r.result === 'failed')
    if (passed.length > 0 && failed.length === 0) return Object.freeze({ status: 'supported', ...base, receipts: Object.freeze(validated) })
    if (failed.length > 0 && passed.length === 0) return Object.freeze({ status: 'contradicted', ...base, receipts: Object.freeze(validated) })
    return Object.freeze({ status: 'unknown', reason: validated.some((r) => r.result === 'inconclusive') ? 'only-inconclusive' : 'results-cancel', ...base, receipts: Object.freeze(validated) })
  }

  return {
    get receipts() { return Object.freeze([...receipts.values()]) },
    get claims() { return Object.freeze([...claims.values()]) },
    register, record: recordReceipt, status,
  }
}
