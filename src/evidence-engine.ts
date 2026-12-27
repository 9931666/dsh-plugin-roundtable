/** Pure, in-memory hypothesis/evidence ledger for the leader (no IO, tools, models or DSH imports).
 * Host supplies authenticated tool captures and captured user answers, plus optional scoring policy.
 * Host persists `ledger.journal` as JSON and replays it on reopen; native typed flags are derived.
 * @module dsh-plugin-roundtable/evidence-engine
 */
export const HYPOTHESIS_SCHEMA = 1 as const
export const EVIDENCE_PATH = 'hypotheses.json'
export const DECISION_OPTIONS = Object.freeze({accepted:'确认采纳（风险处置）',rejected:'确认驳回（风险处置）',parked:'确认搁置（风险处置）',open:'保持待决（不处置）'})
export type Verdict='supported'|'unverified'|'contradicted'
export type Outcome='passed'|'failed'|'inconclusive'
export type Disposition='open'|'accepted'|'rejected'|'parked'
export type Importance='low'|'medium'|'high'|'critical'
export type ActorRole='user'|'expert'|'captain'|'tool'
export interface Actor {by:string;role:ActorRole}
export interface Snapshot {id:string;digest:string;revision?:string}
export interface Assertion {kind:'bug'|'hypothesis';title:string;claim:string;falsifier:string;scope:Snapshot;references:readonly string[]}
export type Hypothesis=Assertion&{id:string;versionId:string;version:number;author:string;disposition:Disposition;importance:Importance;history:readonly Revision[];proposalRounds:readonly {versionId:string;round:number}[];eliminated?:readonly {versionId:string;reason:string}[];classification?:{versionId:string;round:number;rationale:string;by:Actor}}
export interface CreateInput extends Assertion {id?:string;versionId?:string;importance:Importance;disposition?:Disposition;author:string;round:number}
export interface ReviseInput {versionId:string;by:Actor;round:number;rationale:string;disposition?:Disposition;importance?:Importance;result?:'maintained'|'amended'|'eliminated'|'merged';mergedInto?:string;change?:Partial<Assertion>}
export type RevisionChange=Partial<Assertion>
export interface Revision {id:string;versionId:string;from:string;by:Actor;round:number;rationale:string;result?:'maintained'|'amended'|'eliminated'|'merged';mergedInto?:string;change:RevisionChange;before:Hypothesis}
export interface TestPlan {runner:string;check:string;expectation:string;revision:string;provenance:string}
export interface PlanInput extends TestPlan {versionId:string;author:string}
export interface Trace {
  runId:string;reviewer:string;boundary:'independent-tool'|'independent-reviewer'
  expect:{runner:string;check:string;expectation:string;revision:string;provenance:string;author:string;versionId:string;claim:string}
  outcome:Outcome;output?:string;references:readonly string[]
}
/** The trusted host's evidence channel attests this already-captured payload, never a model's claim. */
export interface Observation {versionId:string;author:Actor;plan:TestPlan;trace:Trace}
export interface VerifyInput extends Observation {round:number}
export interface Finding extends Observation {id:string;planId:string;round:number;capturedBy:Actor;accepted:boolean;independent:boolean;reason:string}
export interface VerifyResult {finding:Finding;recorded:boolean;reason:string}
export interface UserAnswer {receiptId:string;questionId:string;option:string;question:string;options:readonly string[];multiSelect:false}
export interface DecisionRequest {hypothesisId:string;versionId:string;round:number;disposition:Disposition;importance?:Importance;reason:string}
/** Structurally compatible with existing roundtable_claim with an explicit user adjudication link. */
export interface MeetingClaim {id:string;utteranceId:string;by:string;round:number;text:string;kind:'risk';status:Disposition;adjudgedBy:'user';adjudgedAt:number;reason:string;ts:number;claimIds:readonly string[]}
export interface Decision extends DecisionRequest {
  id:string;ts:number;disposition:Disposition;importance:Importance;beforeDisposition:Disposition;beforeImportance:Importance
  answer:UserAnswer;claim:MeetingClaim;claimKey:string;reconciled?:boolean
}
export type DecisionResult={claim:MeetingClaim;evidence:Decision}
export interface Score {status:Verdict;reason:string[];acceptedEvidence:readonly Finding[];decisions:readonly Decision[]}
export interface CapturedAdapters {
  /** Must authenticate the original completed capture, not echo a supplied boolean flag. */
  verify(observation:Readonly<Observation>):boolean|Promise<boolean>
  /** Authenticate the ENTIRE original user answer in the existing user-question host. */
  validateAnswer(answer:Readonly<UserAnswer>,request:Readonly<DecisionRequest>):boolean|Promise<boolean>
  /** Existing claim ledger check: accept an adopted/rejected/parked claim only when user-attributed. */
  reconcile?(claim:Readonly<MeetingClaim>):boolean|Promise<boolean>
}
export interface HypothesisOptions {
  now?:()=>number
  capture:CapturedAdapters
  /** Pure caller-defined grading policy on a captured observation once independence is established. */
  reviewPolicy?:(finding:Readonly<Finding>,hypothesis:Readonly<Hypothesis>)=>boolean
}
export type JournalAction=
  |{kind:'add';input:CreateInput}
  |{kind:'revise';hid:string;input:ReviseInput}
  |{kind:'plan';hid:string;input:PlanInput}
  |{kind:'verify';hid:string;input:VerifyInput}
  |{kind:'decide'|'adjudicate';hid:string;request:DecisionRequest;answer:UserAnswer;capturedBy:Actor}
export interface EvidenceLedger {
  schemaVersion:typeof HYPOTHESIS_SCHEMA;meetingId:string;rev:number
  hypotheses:Record<string,Hypothesis>;revisions:Record<string,Revision>
  tests:Record<string,TestPlan&{id:string;versionId:string;author:Actor}>
  findings:Record<string,Finding>;decisions:Decision[];journal:JournalAction[]
}
export interface Report extends EvidenceLedger {counts:Record<Disposition,number>;awaitingVerification:string[];statuses:Record<string,Score>}
export interface HypothesisEngine {
  readonly meetingId:string
  /** Frozen structural snapshot. Serialize `.journal` to a JSON array; never trust native statuses on import. */
  readonly snapshot:Readonly<EvidenceLedger>
  status(id:string,versionId?:string):Score
  report():Report
  add(input:CreateInput):Promise<Hypothesis>
  revise(hid:string,input:ReviseInput):Promise<Hypothesis>
  plan(hid:string,input:PlanInput):Promise<TestPlan>
  verify(hid:string,input:VerifyInput):Promise<VerifyResult>
  decide(hid:string,request:DecisionRequest,answer:UserAnswer):Promise<DecisionResult>
  adjudicate(hid:string,request:DecisionRequest,answer:UserAnswer):Promise<DecisionResult>
  reconcile(hid:string,versionId:string,receiptId:string,claim:MeetingClaim):Promise<Decision>
  restore(journal:readonly JournalAction[]):Promise<void>
}

export class EngineError extends Error {readonly code:string;constructor(message:string,code='INVALID'){super(message);this.code=code}}
const DES:readonly Disposition[]=['open','accepted','rejected','parked']
const IMP:readonly Importance[]=['low','medium','high','critical']
const OUT:readonly Outcome[]=['passed','failed','inconclusive']
function plain(v:unknown):v is Record<string,unknown>{return v!==null&&typeof v==='object'&&!Array.isArray(v)}
function has(o:object,k:string):boolean{return Object.prototype.hasOwnProperty.call(o,k)}
function only(v:unknown,keys:readonly string[],name:string):asserts v is Record<string,unknown>{if(!plain(v)||Object.keys(v).some(k=>!keys.includes(k)))throw new EngineError(`Invalid ${name}`)}
function str(v:unknown,name:string,max=65536):string{if(typeof v!=='string'||!v.trim()||v.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(v))throw new EngineError(`Invalid ${name}`);return v}
function id(v:unknown,name:string):string{const value=str(v,name,128);if(/[\\/:*?"<>|]|[\r\n]/u.test(value))throw new EngineError(`Invalid ${name}`);return value}
function num(v:unknown,name='round'):number{if(!Number.isSafeInteger(v)||(v as number)<0)throw new EngineError(`Invalid ${name}`);return v as number}
function one<T extends string>(v:unknown,values:readonly T[],name:string):T{if(typeof v!=='string'||!values.includes(v as T))throw new EngineError(`Invalid ${name}`);return v as T}
function copy<T>(v:T):T{return structuredClone(v)}
function freeze<T>(v:T):Readonly<T>{if(v!==null&&typeof v==='object'&&!Object.isFrozen(v)){Object.freeze(v);for(const x of Object.values(v as object))freeze(x)}return v}
function plainValue(v:unknown):unknown{return plain(v)?Object.fromEntries(Object.entries(v).map(([k,x])=>[k,plainValue(x)])):Array.isArray(v)?v.map(plainValue):v}
function eq(a:unknown,b:unknown):boolean{return JSON.stringify(plainValue(a))===JSON.stringify(plainValue(b))}
function strings(v:unknown,name:string):readonly string[]{if(!Array.isArray(v)||v.length>100)throw new EngineError(`Invalid ${name}`);return v.map((x,i)=>id(x,`${name}[${i}]`))}
function actor(v:unknown,role?:ActorRole):Actor{only(v,role?['by']:['by','role'],'actor');return {by:id(v.by,'actor'),role:role??one(v.role,['expert','captain','tool'] as const,'role')}}
function scope(v:unknown):Snapshot{only(v,['id','digest','revision'],'scope');const revision=v.revision===undefined?undefined:id(v.revision,'revision');return {id:id(v.id,'scope id'),digest:id(v.digest,'scope digest'),...(revision===undefined?{}:{revision})}}
function assertion(v:unknown):Assertion{only(v,['kind','title','claim','falsifier','scope','references'],'assertion');return {kind:one(v.kind,['bug','hypothesis'] as const,'kind'),title:str(v.title,'title'),claim:str(v.claim,'claim',16384),falsifier:str(v.falsifier,'falsifier'),scope:scope(v.scope),references:strings(v.references,'references')}}
function planValue(v:unknown):TestPlan{only(v,['runner','check','expectation','revision','provenance'],'plan');return {runner:id(v.runner,'runner'),check:id(v.check,'check'),expectation:str(v.expectation,'expectation'),revision:id(v.revision,'revision'),provenance:id(v.provenance,'provenance')}}
function observation(v:unknown):Observation{
  only(v,['versionId','author','plan','trace'],'observation');only(v.trace,['runId','reviewer','boundary','expect','outcome','output','references'],'trace')
  only(v.trace.expect,['runner','check','expectation','revision','provenance','author','versionId','claim'],'trace predicates')
  const e=v.trace.expect,planValueIn:Record<string,unknown>={runner:e.runner,check:e.check,expectation:e.expectation,revision:e.revision,provenance:e.provenance}
  return {versionId:id(v.versionId,'version'),author:actor(v.author),plan:planValue(v.plan),trace:{runId:id(v.trace.runId,'runId'),reviewer:id(v.trace.reviewer,'reviewer'),boundary:one(v.trace.boundary,['independent-tool','independent-reviewer'] as const,'boundary'),expect:{...planValue(planValueIn),author:id(e.author,'trace author'),versionId:id(e.versionId,'trace version'),claim:str(e.claim,'trace claim',16384)},outcome:one(v.trace.outcome,OUT,'outcome'),...(v.trace.output===undefined?{}:{output:str(v.trace.output,'output',1048576)}),references:strings(v.trace.references,'references')}}
}
function request(v:unknown):DecisionRequest{only(v,['hypothesisId','versionId','round','disposition','importance','reason'],'decision request');return {hypothesisId:id(v.hypothesisId,'hypothesisId'),versionId:id(v.versionId,'versionId'),round:num(v.round),disposition:one(v.disposition,DES,'disposition'),...(v.importance===undefined?{}:{importance:one(v.importance,IMP,'importance')}),reason:str(v.reason,'reason')}}
const question=(r:DecisionRequest):string=>`漏洞 ${r.hypothesisId} 版本 ${r.versionId}（第 ${r.round} 轮）\n${r.reason}\n${DES.map(d=>DECISION_OPTIONS[d]).join(' / ')}`
/** Bind the original question shown to the human; never manufacture an answer in the engine. */
export function decisionQuestion(r:DecisionRequest,h:Readonly<Hypothesis>){const q=request(r);if(q.hypothesisId!==h.id||q.versionId!==h.versionId)throw new EngineError('Use current version','STALE');return {question:question(q),options:DES.map(d=>DECISION_OPTIONS[d]),expected:DECISION_OPTIONS[q.disposition]}}
function answer(v:unknown,r:DecisionRequest):UserAnswer{only(v,['receiptId','questionId','option','question','options','multiSelect'],'answer');const options=strings(v.options,'options');const sorry='Answer does not match original question';if(v.multiSelect!==false||!eq(options,DES.map(d=>DECISION_OPTIONS[d]))||v.question!==question(r)||!options.includes(str(v.option,'answer option')))throw new EngineError(sorry);return {receiptId:id(v.receiptId,'receipt'),questionId:id(v.questionId,'questionId'),option:v.option as string,question:v.question as string,options,multiSelect:false}}
const blank=(meetingId:string):EvidenceLedger=>{id(meetingId,'meetingId');return {schemaVersion:HYPOTHESIS_SCHEMA,meetingId,rev:0,hypotheses:{},revisions:{},tests:{},findings:{},decisions:[],journal:[]}}

export function createEvidenceEngine(meetingId:string,options:HypothesisOptions,storedJournal:readonly JournalAction[]=[]):HypothesisEngine{
  id(meetingId,'meetingId');if(!plain(options?.capture)||typeof options.capture.verify!=='function'||typeof options.capture.validateAnswer!=='function')throw new EngineError('Trusted capture adapters required');if(options.reviewPolicy!==undefined&&typeof options.reviewPolicy!=='function')throw new EngineError('Policy must be a function');if(!Array.isArray(storedJournal))throw new EngineError('Journal must be an array')
  let l=blank(meetingId);let clock=0
  const now=():number=>{const t=options.now?.()??clock;if(!Number.isFinite(t))throw new EngineError('Invalid clock');clock=Math.max(clock,Math.floor(t));return clock}
  function own(hid:string,vid?:string):Hypothesis{if(!has(l.hypotheses,hid))throw new EngineError('Unknown hypothesis');const h=l.hypotheses[hid]!;if(vid!==undefined&&vid!==h.versionId)throw new EngineError('Use current version','STALE');return h}
  function score(h:Readonly<Hypothesis>):Score{
    const decisions=l.decisions.filter(d=>d.id.startsWith(`${h.id}@`)&&d.versionId===h.versionId)
    const rejectedByUser=decisions.at(-1)?.disposition==='rejected'||decisions.at(-1)?.disposition==='parked'||h.disposition==='rejected'||h.disposition==='parked'
    if(rejectedByUser)return {status:'unverified',reason:['user-rejected-or-parked'],acceptedEvidence:[],decisions}
    if(h.eliminated?.some(e=>e.versionId===h.versionId))return {status:'unverified',reason:['case-eliminated'],acceptedEvidence:[],decisions}
    const all=Object.values(l.findings).filter(f=>f.versionId===h.versionId&&f.id.startsWith(`${h.id}@`)),tests=Object.values(l.tests).filter(t=>t.versionId===h.versionId&&t.id.startsWith(`${h.id}@`))
    const confirmed=all.filter(f=>f.accepted&&f.independent&&f.reason==='capture-authenticated')
    if(confirmed.some(f=>f.trace.outcome==='failed'))return {status:'contradicted',reason:['captured-counterexample'],acceptedEvidence:confirmed.filter(f=>f.trace.outcome==='failed'),decisions}
    const supported=confirmed.filter(f=>f.trace.outcome==='passed'&&f.trace.boundary==='independent-tool'&&f.trace.output?.trim())
    if(supported.length)return {status:'supported',reason:['actual-independent-tool'],acceptedEvidence:supported,decisions}
    const reasons:string[]=[];if(all.some(f=>f.trace.outcome==='inconclusive'))reasons.push('inconclusive-observation');if(all.some(f=>!f.accepted))reasons.push('capture-unverified');if(all.some(f=>f.accepted&&!f.independent))reasons.push('not-independent');if(tests.length&&!all.length)reasons.push('awaiting-actual-run');if(!reasons.length)reasons.push('no-certified-verification')
    return {status:'unverified',reason:reasons,acceptedEvidence:[],decisions}
  }
  async function apply(action:JournalAction):Promise<unknown>{
    if(!plain(action)||!one(action.kind,['add','revise','plan','verify','decide','adjudicate'] as const,'action'))throw new EngineError('Invalid journal action')
    switch(action.kind){
      case 'add':{
        only(action.input,['id','versionId','author','round','kind','title','claim','falsifier','scope','references','importance','disposition'],'case');const h=action.input
        const hid=id(h.id??`H${Object.keys(l.hypotheses).length+1}`,'hypothesisId');if(has(l.hypotheses,hid))throw new EngineError('Hypothesis already exists','CONFLICT')
        const vid=id(h.versionId??`${hid}@v1`,'version');const round=num(h.round);if(round<l.rev+1)throw new EngineError('New input must use next round');const by=id(h.author,'author'),importance=one(h.importance,IMP,'importance'),disposition=h.disposition===undefined?'open':one(h.disposition,DES,'disposition');if(disposition==='accepted')throw new EngineError('User decision required for adoption')
        const result:Hypothesis={...assertion({kind:h.kind,title:h.title,claim:h.claim,falsifier:h.falsifier,scope:h.scope,references:h.references}),id:hid,versionId:vid,version:1,author:by,importance,disposition,history:[],proposalRounds:[{versionId:vid,round}]}
        l.hypotheses[hid]=result;l.journal.push(copy(action));l.rev=round;return copy(result)
      }
      case 'revise':{
        only(action.input,['versionId','by','round','rationale','disposition','importance','result','mergedInto','change'],'revision');const i=action.input;const old=own(action.hid);id(i.versionId,'version');const vid=i.versionId;if(vid===old.versionId)throw new EngineError('Revision requires a new version');if(Object.values(l.hypotheses).some(h=>h.versionId===vid)||Object.values(l.revisions).some(r=>r.versionId===vid))throw new EngineError('Version already used','CONFLICT')
        const by=actor(i.by),round=num(i.round);if(round<old.proposalRounds.at(-1)!.round)throw new EngineError('Rounds cannot go backwards');str(i.rationale,'rationale');const importance=i.importance===undefined?old.importance:one(i.importance,IMP,'importance'),disposition=i.disposition===undefined?old.disposition:one(i.disposition,DES,'disposition');if(disposition==='accepted'&&old.disposition!=='accepted')throw new EngineError('User decision required for adoption');if(disposition==='rejected'||disposition==='parked')throw new EngineError('Use captured user disposition')
        const upstream:unknown=i.change??{};only(upstream,['kind','title','claim','falsifier','scope','references'],'change');const change=copy(i.change??{});if(i.change&&!Object.keys(change).length)throw new EngineError('Empty change')
        const res=i.result===undefined?undefined:one(i.result,['maintained','amended','eliminated','merged'] as const,'result');if(res==='eliminated'||res==='merged'){if(!res||res!=='merged'&&i.mergedInto===undefined){ } const target=id(i.mergedInto,'merged target');if(target===old.id||!has(l.hypotheses,target))throw new EngineError('Target must be another existing case');if(res==='merged'&&(disposition==='open'||disposition==='accepted'))throw new EngineError('Merged case requires user rejection or parking')}else if(i.mergedInto!==undefined)throw new EngineError('Only merged/eliminated has target')
        const body=assertion({...old,...change,...(change.scope===undefined?{scope:old.scope}:{}),...(change.references===undefined?{references:old.references}:{}),...(change.kind===undefined?{kind:old.kind}:{}),...(change.title===undefined?{title:old.title}:{}),...(change.claim===undefined?{claim:old.claim}:{}),...(change.falsifier===undefined?{falsifier:old.falsifier}:{}),scope:change.scope??old.scope,references:change.references??old.references,kind:change.kind??old.kind,title:change.title??old.title,claim:change.claim??old.claim,falsifier:change.falsifier??old.falsifier})
        if(!Object.keys(change).length&&res===undefined&&importance===old.importance&&disposition===old.disposition)throw new EngineError('No substantive revision')
        const before=copy(old);const rev:Revision={id:`${old.id}:revision:${String(l.revisions ? Object.keys(l.revisions).length+1 : 0).padStart(6,'0')}`,versionId:vid,from:old.versionId,by,round,rationale:i.rationale,change,result:res,mergedInto:i.mergedInto,before}
        if(Object.keys(change).length){
          const next:Hypothesis={...body,id:old.id,versionId:vid,version:old.version+1,author:by.by,importance,disposition,history:[...copy(old.history),rev],proposalRounds:[...copy(old.proposalRounds),{versionId:vid,round}],...(old.eliminated?{eliminated:copy(old.eliminated)}:{}),...(res==='eliminated'?{eliminated:[...copy(old.eliminated??[]),{versionId:old.versionId,reason:i.rationale}]}:{})};l.hypotheses[old.id]=next;l.revisions[rev.id]=rev;l.rev++;return copy(next)
        }
        // Importance/disposition or justification-only changes do not make a new assertion version.
        const next:Hypothesis={...old,importance,disposition,history:[...copy(old.history),rev],classification:{versionId:old.versionId,round,rationale:i.rationale,by},...(old.eliminated?{eliminated:copy(old.eliminated)}:{}),...(res==='eliminated'?{eliminated:[...copy(old.eliminated??[]),{versionId:old.versionId,reason:i.rationale}]}:{})};l.hypotheses[old.id]=next;l.revisions[rev.id]=rev;l.rev++;return copy(next)
      }
      case 'plan':{
        only(action.input,['versionId','author','runner','check','expectation','revision','provenance'],'plan');const h=own(action.hid,id(action.input.versionId,'version')),by=actor(action.input.author,'tool'),plan=planValue(action.input);if(plan.provenance===plan.revision||plan.runner===by.by)throw new EngineError('Need captured independent tool run, not a revision or same-runner assertion');if(Object.values(l.tests).some(t=>t.versionId===h.versionId||t.id===`${h.id}@${h.versionId}:${plan.check}`)||Object.values(l.findings).some(f=>f.versionId===h.versionId))throw new EngineError('Current version already has a test or evidence; revise to retest','CONFLICT');const stored={...plan,id:`${h.id}@${h.versionId}:${plan.check}`,versionId:h.versionId,author:by};l.tests[stored.id]=stored;l.journal.push(copy(action));l.rev++;return copy(stored)
      }
      case 'verify':{
        only(action.input,['versionId','author','round','plan','trace'],'observation');const v=action.input,obs=observation(v),h=own(action.hid,obs.versionId),round=num(v.round),pin=Object.values(l.tests).find(t=>t.id.startsWith(`${h.id}@`)&&t.versionId===h.versionId);if(!pin||round<h.proposalRounds.at(-1)!.round)throw new EngineError('Need current planned test');if(!eq(pin,obs.plan))throw new EngineError('Observation differs from planned tool/check/revision');const independence=obs.author.by!==h.author&&obs.author.by===pin.author.by&&obs.plan.runner!==obs.author.by&&obs.trace.reviewer!==pin.author.by&&obs.plan.provenance!==obs.trace.runId&&obs.plan.provenance!==obs.plan.revision&&eq(obs.trace.expect,{runner:obs.plan.runner,check:obs.plan.check,expectation:obs.plan.expectation,revision:obs.plan.revision,provenance:obs.plan.provenance,author:obs.author.by,versionId:h.versionId,claim:h.claim})&&(obs.author.role==='tool'?obs.trace.boundary==='independent-tool'&&pin.author.role==='tool':obs.author.role==='expert'&&obs.trace.boundary==='independent-reviewer'&&obs.trace.reviewer!==obs.author.by&&pin.author.role==='expert'&&obs.trace.reviewer!==obs.plan.runner)
        l.journal.push(copy(action));l.rev++;
        let verified=false;try{verified=await options.capture.verify(freeze(copy(obs)))===true}catch{verified=false}
        const f:Finding={...copy(obs),id:`${h.id}@${h.versionId}:evidence:${obs.trace.runId}`,planId:pin.id,round,capturedBy:copy(pin.author),accepted:verified,independent:verified&&independence,reason:verified?(independence?'capture-authenticated':'not-independent'):'capture-unverified'}
        if(f.independent&&options.reviewPolicy){try{if(options.reviewPolicy(freeze(copy(f)),freeze(copy(h)))!==true){f.independent=false;f.reason='policy-not-satisfied'}}catch{f.independent=false;f.reason='policy-error'}}
        if(f.independent&&f.trace.outcome==='passed'&&!f.trace.output?.trim())f.reason='empty-pass'
        l.findings[f.id]=f;return {recorded:verified,finding:copy(f),reason:f.reason}
      }
      case 'decide':case 'adjudicate':{
        only(action.request,['hypothesisId','versionId','round','disposition','importance','reason'],'decision request');only(action.answer,['receiptId','questionId','option','question','options','multiSelect'],'answer');const r=request(action.request),h=own(action.hid);if(r.hypothesisId!==h.id)throw new EngineError('Wrong decision hypothesis');if(r.versionId!==h.versionId)throw new EngineError('Use current version','STALE');const a=answer(action.answer,r),from=actor(action.capturedBy,action.kind==='decide'?'user':'captain');const proposed=l.decisions.find(d=>d.answer.receiptId===a.receiptId);if(proposed){if(proposed.id===`${h.id}@${h.versionId}:decision:${a.receiptId}`&&proposed.hypothesisId===h.id&&proposed.versionId===h.versionId&&proposed.reason===r.reason&&proposed.disposition===r.disposition&&proposed.round===r.round)return {claim:copy(proposed.claim),evidence:copy(proposed)};throw new EngineError('Receipt already used for another request','CONFLICT')}
        let valid=false;try{valid=(await options.capture.validateAnswer(freeze(copy(a)),freeze(copy(r))))===true}catch{valid=false}if(!valid)throw new EngineError('Trusted user-answer adapter rejected response')
        const disposition=DES.find(k=>DECISION_OPTIONS[k]===a.option)!,importance=r.importance??h.importance,ts=now(),claimKey=`hypothesis:${JSON.stringify([h.id,h.versionId,disposition,importance,r.reason])}`,utteranceId=`${claimKey}:receipt:${a.receiptId}`,claimText=`${r.reason} — ${h.versionId}`
        const claim:MeetingClaim={id:claimKey,utteranceId,by:from.by,round:r.round,text:claimText,kind:'risk',status:disposition,adjudgedBy:'user',reason:r.reason,adjudgedAt:ts,ts,claimIds:[claimKey]}
        let reconciled=false
        if(action.kind==='adjudicate'&&disposition!=='accepted'){try{reconciled=typeof options.capture.reconcile==='function'&&(await options.capture.reconcile(freeze(copy(claim))))===true}catch{reconciled=false}if(!reconciled)throw new EngineError('Existing ledger did not confirm user disposition')}
        const decision:Decision={...r,id:`${h.id}@${h.versionId}:decision:${a.receiptId}`,ts,disposition,importance,beforeDisposition:h.disposition,beforeImportance:h.importance,answer:a,claimKey,claim,...(action.kind==='adjudicate'&&disposition!=='accepted'?{reconciled}:{})}
        l.hypotheses[h.id]={...copy(h),disposition,importance};l.decisions.push(decision);l.journal.push(copy(action));l.rev++;return {claim:copy(claim),evidence:copy(decision)}
      }
    }
  }
  const engine:HypothesisEngine={
    get meetingId(){return meetingId},get snapshot(){return freeze(l)},
    async add(input){return await apply({kind:'add',input:copy(input)}) as Hypothesis},
    async revise(hid,input){id(hid,'hypothesisId');return await apply({kind:'revise',hid,input:copy(input)}) as Hypothesis},
    async plan(hid,input){id(hid,'hypothesisId');return await apply({kind:'plan',hid,input:copy(input)}) as TestPlan},
    async verify(hid,input){id(hid,'hypothesisId');return await apply({kind:'verify',hid,input:copy(input)}) as VerifyResult},
    async decide(hid,r,a){id(hid,'hypothesisId');return await apply({kind:'decide',hid,request:copy(r),answer:copy(a),capturedBy:{by:'question-host',role:'user'}}) as DecisionResult},
    async adjudicate(hid,r,a){id(hid,'hypothesisId');return await apply({kind:'adjudicate',hid,request:copy(r),answer:copy(a),capturedBy:{by:'question-host',role:'captain'}}) as DecisionResult},
    async reconcile(hid,versionId,receiptId,claim){id(hid,'hypothesisId');id(versionId,'version');id(receiptId,'receipt');only(claim,['id','utteranceId','by','round','text','kind','status','adjudgedBy','reason','adjudgedAt','ts','claimIds'],'existing claim');const d=l.decisions.find(d=>d.id===`${hid}@${versionId}:decision:${receiptId}`);if(!d)throw new EngineError('Decision not found');if(claim.id!==d.claim.id||claim.utteranceId!==d.claim.utteranceId||claim.by!==d.claim.by||claim.text!==d.claim.text||claim.round!==d.round||claim.ts!==d.ts||claim.status!==d.disposition||claim.reason!==d.reason||claim.kind!=='risk'||claim.adjudgedBy!=='user'||!Number.isFinite(claim.adjudgedAt))throw new EngineError('Existing ledger entry did not match original user answer');if(typeof options.capture.reconcile!=='function'||(await options.capture.reconcile(freeze(copy(claim))))!==true)throw new EngineError('Host could not confirm ledger adjudication');d.reconciled=true;return copy(d)},
    async restore(actions){if(actions===l.journal)throw new EngineError('Use a separate journal copy');const seen=copy(l.journal),old=copy(l),offset=l.journal.length,rev=l.rev;l=blank(meetingId);try{for(const a of seen)await apply(a);if(l.rev!==rev)throw new EngineError('Journal replay mismatch');for(const a of actions)await apply(a)}catch(e){l=old;throw e}},
    status(hid,vid?){return copy(score(own(hid,vid)))},
    report(){const counts={open:0,accepted:0,rejected:0,parked:0},statuses:Record<string,Score>={},awaitingVerification:string[]=[];for(const h of Object.values(l.hypotheses)){const s=score(h);statuses[h.id]=s;counts[h.disposition]++;if(s.status==='unverified'&&Object.values(l.tests).some(t=>t.id.startsWith(`${h.id}@`)&&t.versionId===h.versionId))awaitingVerification.push(h.id)}return copy({...l,counts,statuses,awaitingVerification}) as Report},
  }
  if(storedJournal.length){engine.restore(storedJournal).catch(error=>{throw error})}
  return engine
}
export default createEvidenceEngine
