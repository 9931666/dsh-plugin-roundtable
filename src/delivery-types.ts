/** Private delivery contracts; trusted-host state, not external access control. */
import type { Meeting } from './types.ts'
export const DELIVERY_SCHEMA_VERSION = 1 as const
export type DeliveryExpr =
  | { kind: 'string'; minLength?: number; maxLength?: number; pattern?: string }
  | { kind: 'number'; minimum?: number; maximum?: number; integer?: boolean }
  | { kind: 'boolean'; const?: boolean }
  | { kind: 'literal'; value: string | number | boolean | null }
  | { kind: 'object'; properties: Record<string, DeliveryExpr>; required?: string[]; additionalProperties?: boolean }
  | { kind: 'array'; items: DeliveryExpr; minItems?: number; maxItems?: number }
export type DeliveryStatus = 'not-started' | 'in-progress' | 'pending-verification' | 'passed' | 'failed' | 'out-of-scope' | 'cancelled'
export interface DeliveryScope { id: string; goal: string; criteria: Array<{ id: string; description: string; check: DeliveryExpr }> }
export interface DeliveryChange { summary: string; files?: string[]; paths?: string[]; tests?: Array<{ command: string; result: string; artifact?: string }>; commit?: string }
export interface DeliverySubmission { id: string; round: number; author: string; authorActor: string; at: number; changes: DeliveryChange; notes?: string; consent?: string }
export interface DeliveryApproval { id: string; round: number; scope: DeliveryScope; changes: DeliveryChange; decisionId: string; choice: string; at: number }
export interface DeliveryCreate { name?: string; scope: DeliveryScope; changes?: DeliveryChange; author: string; verifier: string }
export interface DeliverySubmit { round?: number; author: string; changes: DeliveryChange; notes?: string; consent?: string }
export interface DeliveryAuthorization extends DeliveryApproval { submissionId?: string; grantedBy: 'user'; state: 'open' | 'spent' | 'revoked'; decisionAt: number; decisionOptions: string[]; grantorActor: string; grantedAt: number }
export interface DeliveryDecisionGrant { decisionId: string; round: number; scope: DeliveryScope; changes: DeliveryChange; choice: string; at: number; id: string; decisionAt: number; decisionOptions: string[]; grantorActor: string; grantedAt: number; grantedBy: 'user' }
export interface DeliveryBreakdown { criterionId: string; status: 'passed' | 'failed' | 'out-of-scope' | 'untested'; observation: string; evidence?: string }
export interface DeliveryReview { id: string; round: number; author: string; verifier: string; verifierActor: string; at: number; status: 'passed' | 'failed' | 'out-of-scope'; breakdown: DeliveryBreakdown[]; selfReported?: boolean }
export interface DeliveryEvidence { id: string; round: number; reportId: string; submissionId: string; scopeId: string; scopeAuthorized: string; scope: DeliveryScope; author: string; authorActor: string; verifier: string; verifierActor: string; decisionId: string; submissionAt: number; result: 'passed' | 'failed'; observedAt: number; witnessId: string }
export interface DeliveryCancellation { round: number; by: string; cancellationId: string; at: number; reason: string }
export interface DeliveryRound {
  round: number
  submissionId: string
  status: 'pending-verification' | 'passed' | 'failed' | 'out-of-scope' | 'cancelled'
  assignedVerifier?: string
  reviews: DeliveryReview[]
  witness?: DeliveryEvidence
  cancellation?: DeliveryCancellation
  history: Array<{ at: number; status: DeliveryStatus; round: number; by: string }>
}
export interface DeliveryAssignmentRecord { round: number; submissionId: string; verifier: string; verifierActor: string; byActor: string; at: number; nonce: string; signature: string; cancelToken?: never }
/** Authored for one host registry revision; a file writer can modify it unless integrated with durable host authorization. */
export interface DeliveryRecord {
  schemaVersion: typeof DELIVERY_SCHEMA_VERSION
  meetingRevision?: number
  seq: number
  meetingId: string
  createdAt: number
  updatedAt: number
  status: DeliveryStatus
  scope?: DeliveryScope
  scopeHistory: Array<{ round: number; scope: DeliveryScope }>
  roundRoster?: Array<{ round: number; author: string; authorActor: string; verifier: string }>
  promised?: Array<{ round: number; id: string }>
  changes: DeliveryChange
  submissions: DeliverySubmission[]
  author?: string
  verifier?: string
  rounds: DeliveryRound[]
  authorizations: DeliveryAuthorization[]
  assignments: DeliveryAssignmentRecord[]
  journals: Array<{ operation: 'grant' | 'revoke'; at: number; id: string }>
  witnesses?: Array<{ id: string; sha256: string }>
  reviews: DeliveryReview[]
  evidence: DeliveryEvidence[]
  cancellations: DeliveryCancellation[]
}
/** Private module integration surface: raw tool arguments must not supply actor or decisionGrant. */
export interface DeliveryLock { stateRoot: string; meetingId: string; actor: string }
export interface DeliveryControls extends DeliveryLock {
  /** In-memory-only test fixture. Production constructs a complete locked host adapter. */
  meeting?: Meeting
  now?: () => number
  readRecord?: (initial: DeliveryRecord) => Promise<DeliveryRecord>
  writeRecord?: (record: DeliveryRecord) => Promise<void>
  /** Host-authenticated proof for one user choice, entire scope, changes, round and deadline. Required on every grant. */
  decisionGrant?: (request: { id: string; decisionId: string; round: number; choice: string; scope: DeliveryScope; changes: DeliveryChange; at: number }) => Promise<DeliveryDecisionGrant | null>
  /** Host-maintained durable journal, used to prevent replay if the meeting / JSON record is restored or deleted after settlement. */
  readJournal?: () => Promise<{ operation: 'grant' | 'revoke'; decisionId: string; at: number }[]>
  writeJournal?: (entry: { operation: 'grant' | 'revoke'; decisionId: string; at: number }) => Promise<void>
}
export interface DeliveryAssignment { round: number; verifier: string }
export interface DeliveryReviewInput { round: number; verifier: string; status: DeliveryReview['status']; breakdown: DeliveryBreakdown[]; selfReported?: boolean }
export interface DeliveryWitness { round: number; reportId: string; verifier: string; submissionId?: string }
export interface DeliveryCancel { round?: number; reason: string }
