/**
 * RoundTable durable state: atomic file persistence under
 * `<workspace>/<stateDir>/<meetingId>/` with per-meeting process-local locks.
 *
 * - `meeting.json`     — the Meeting record (nodes, edges, decisions, budget).
 * - `transcript.jsonl` — append-only utterance log (torn-tail tolerant on read).
 * - `review.json`      — 针锋相对评审记录（议题/方案/观点/支持标记）。
 * - `user-actions.jsonl` — UI 行为记录（主持人下轮执行）。
 * - `kb-digest.json`   — 知识库摘要缓存（C2：命中即免去重读）。
 * @module dsh-plugin-roundtable/state
 */

import { appendFile, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { dirname, join } from 'node:path'
import type { FeedbackEntry, KbDigestEntry, KbDigestFile, Meeting, MeetingClaim, MeetingUtterance, ReviewRecord, UserAction } from './types.ts'

/** Stable directory id from a display name (keeps CJK, lowercases latin). */
export function sanitizeKey(value: string): string {
  const cleaned = value.trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, '-').replace(/^-+|-+$/g, '')
  return cleaned === '' ? 'meeting' : cleaned
}

/** Process-local mutex chain keyed by an arbitrary lock key. */
const locks = new Map<string, Promise<unknown>>()

/** Serialize async operations sharing one key inside this process. */
export async function withMeetingLock<T>(key: string, operation: () => Promise<T>): Promise<T> {
  const previous = locks.get(key) ?? Promise.resolve()
  const current = previous.then(operation, operation)
  locks.set(key, current.then(() => undefined, () => undefined))
  return current
}

/** Absolute state root under a workspace. */
export function stateRootOf(workspace: string, stateDir: string): string {
  return join(workspace, stateDir)
}

/** Absolute directory of one meeting. */
export function meetingDirOf(stateRoot: string, meetingId: string): string {
  return join(stateRoot, meetingId)
}

/**
 * Drop every persisted record belonging to one meeting directory.
 *
 * `roundtable_create` reuses the id of a finished meeting (the id IS the
 * sanitized name), and while `meeting.json` gets rewritten, `transcript.jsonl`
 * is append-only and `review.json` / `user-actions.jsonl` / `export.md` /
 * `kb-digest.json` simply stay behind. Without this reset a brand-new meeting
 * inherits the previous one's utterances and review verbatim: the user is shown
 * a review window for a plan that belongs to an entirely different meeting and
 * is asked to endorse or reject flaws of a plan that is not the one on the
 * table (P3).
 *
 * Idempotent — a missing directory is not an error.
 */
export async function resetMeetingDirectory(stateRoot: string, meetingId: string): Promise<void> {
  await rm(meetingDirOf(stateRoot, meetingId), { recursive: true, force: true })
  // 同名会议重建时必须清掉 transcript 缓存：否则快照会读到上一场的发言，
  // 而这正是 P3 想防的那类"对着另一份方案点支持/驳回"。
  forgetTranscriptCache(stateRoot, meetingId)
}

/** Cached host atomic writer: `null` = not resolved yet, `undefined` = unavailable. */
let hostAtomicWriter: ((file: string, text: string) => Promise<void>) | undefined | null = null
/** 只在第一次降级时记一行，避免每次写盘都刷屏。 */
let hostWriterWarned = false

/**
 * Resolve the host's atomic writer **without making it a load gate**.
 *
 * A static import would mean a composition that lacks
 * `@deepseek-ai/dsh-atomic-write` fails to load this whole module — the same
 * "optional capability became a hard gate" failure v0.2.36 fixed for cordis
 * `inject`. So it is resolved once, lazily, and absence falls back to the local
 * implementation below.
 */
async function resolveHostWriter(): Promise<((file: string, text: string) => Promise<void>) | undefined> {
  if (hostAtomicWriter !== null) return hostAtomicWriter
  try {
    const host = await import('@deepseek-ai/dsh-atomic-write') as {
      writeFileAtomic?: (file: string, content: string, options: { mode: number }) => Promise<void>
    }
    const write = host.writeFileAtomic
    hostAtomicWriter = typeof write === 'function'
      ? (file: string, text: string) => write(file, text, { mode: 0o644 })
      : undefined
  } catch (error: unknown) {
    // 降级本身是对的（最小 profile 必须能跑），但**要留痕**：早先这里是空
    // catch，于是"写入一直走本地实现、没有宿主的跨进程原子保证"这件事
    // 在任何地方都查不到（L2）。只在第一次记，避免刷屏。
    if (!hostWriterWarned) {
      hostWriterWarned = true
      console.warn(`[roundtable] host atomic writer unavailable, using the local one: ${String(error)}`)
    }
    hostAtomicWriter = undefined
  }
  return hostAtomicWriter
}

/**
 * Atomically publish a UTF-8 text file.
 *
 * Prefers the host's `@deepseek-ai/dsh-atomic-write`: same-directory
 * random-suffix temp + rename, plus the bounded retry for transient Windows
 * `EACCES`/`EBUSY`/`EPERM` rename failures that our hand-rolled version lacked —
 * it moved the temp aside as `.stale-*` and threw, so **that write was simply
 * lost**. The host version removes its temp and rethrows instead.
 *
 * When the host does not provide that package, the local fallback keeps every
 * state write working (same tmp + rename, minus the Windows retry) rather than
 * failing the whole plugin.
 */
export async function writeTextAtomic(file: string, text: string): Promise<void> {
  const hostWrite = await resolveHostWriter()
  if (hostWrite !== undefined) {
    await hostWrite(file, text)
    return
  }
  const tmp = join(dirname(file), `.${randomUUID()}.tmp`)
  await writeFile(tmp, text, 'utf8')
  await rename(tmp, file)
}

/** Atomically publish a JSON file (same-directory tmp + rename). */
async function writeJsonAtomic(file: string, value: unknown): Promise<void> {
  await writeTextAtomic(file, JSON.stringify(value, null, 2))
}

/** Lock key serializing append (UI) against clear (captain) for one meeting's
 *  `user-actions.jsonl`. Without it a clear could rename over a line the UI
 *  was midway through appending, orphaning a user action (A2). */
function userActionsLockKey(stateRoot: string, meetingId: string): string {
  return `user-actions:${stateRoot}:${meetingId}`
}

/** Read one meeting record; undefined when absent.
 *
 *  与 {@link readReview} 对齐：读出来的记录一律先过 {@link normalizeMeeting}
 *  升级到当前 schema 版本。v0.2.36 之前这里是全插件唯一的「裸
 *  `JSON.parse(...) as Meeting`」——形状一变老会议就静默读坏，而且没有任何
 *  版本号可供分支。 */
export async function readMeeting(stateRoot: string, meetingId: string): Promise<Meeting | undefined> {
  try {
    // stat 缓存（P1-3）：快照路由 1s 一次、每场会议都读它，而它只有在
    // 主持人/专家改会议时才变 —— 这正是 stat 缓存最理想的形态。
    const raw = await readJsonCached<Meeting>(join(stateRoot, meetingId, 'meeting.json'))
    return raw === undefined ? undefined : normalizeMeeting(raw)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Persist one meeting record (atomic). 写入前同样过一遍 normalize：这样
 *  「读时升级 + 下次写入顺带落盘」形成一个闭环，老文件不会永远停在旧版本。 */
export async function writeMeeting(stateRoot: string, meeting: Meeting): Promise<void> {
  const dir = meetingDirOf(stateRoot, meeting.id)
  await mkdir(dir, { recursive: true })
  const normalized = normalizeMeeting(meeting)
  normalized.updatedAt = Date.now()
  await writeJsonAtomic(join(dir, 'meeting.json'), normalized)
}

/* ------------------------------------------------------------------ *
 * meeting.json 的 schema 版本与迁移通道
 *  与 review.json 的 normalizeReview 同款设计，但写成「版本 → 迁移函数」
 *  的表，因为 meeting.json 是本插件最核心的持久化文件，可见的版本会更多。
 * ------------------------------------------------------------------ */

/** 当前 `meeting.json` 的形状版本。加字段/改语义时递增，并在
 *  {@link MEETING_MIGRATIONS} 补一条从「前一版」升上来的函数。 */
/**
 * 当前数据格式版本。
 *
 * - **1**：初版（`meeting.json` 形状由 v0.2.36 之前定下）。
 * - **2**（2026-12-06）：决策账本。新增 `MeetingDecision.claimIds` 与
 *   `<meetingDir>/claims.jsonl`。两者都是**可选/追加**形状：v1 文件里既没有
 *   `claimIds` 也没有 `claims.jsonl`，读出来就是"账本为空"，语义正确，
 *   所以 v1→v2 的迁移函数是恒等（不改任何字段）——但版本号仍然递增，
 *   因为它如实记录了"这份文件由支持账本的版本写出"。
 * - **3**（2027-01-01，rc.21 M1）：单场高级设置 `advanced`、创建时冻结的
 *   `promptSnapshot`、节点显式切模型留痕 `routeHistory`，以及会议目录下的
 *   `kb-reads.json` / `tool-calls.jsonl`。全部是可选/追加字段，旧会议缺失
 *   时按"未启用/旧行为"处理，所以 2→3 同样是恒等迁移。
 */
export const CURRENT_MEETING_SCHEMA_VERSION = 3

/**
 * 相邻版本迁移表：键 = 源版本，值 = 把该版本升到「源版本 + 1」的函数。
 *
 * 1→2 是**恒等迁移**，这是刻意的：账本是纯追加形状，老会议不需要被改写
 * 一个字节，只需要一个版本号让后续代码能判断"这份数据来自哪个世代"。
 * 真正的形状补齐发生在 {@link withMeetingDefaults}（幂等、只补不改）。
 */
const MEETING_MIGRATIONS: Readonly<Record<number, (meeting: Meeting) => Meeting>> = {
  1: (meeting) => meeting,
  2: (meeting) => meeting,
}

/** 每个会话只播报一次迁移告警，避免 1 秒轮询的快照把日志刷爆。 */
const notifiedMeetingMigrations = new Set<string>()

/** 把「字段缺失/类型不符」的最小集合补成合法缺省值（幂等）。
 *
 *  只处理**不改语义**的兼容补齐，绝不猜测用户的意图，也绝不让缺失字段变成
 *  `undefined` 混进后续计算（那正是「静默读坏」的样子）。 */
function withMeetingDefaults(meeting: Meeting): Meeting {
  if (!Array.isArray(meeting.nodes)) meeting.nodes = []
  if (!Array.isArray(meeting.edges)) meeting.edges = []
  if (!Array.isArray(meeting.decisions)) meeting.decisions = []
  if (typeof meeting.round !== 'number' || !Number.isFinite(meeting.round)) meeting.round = 0
  if (typeof meeting.charter !== 'string') meeting.charter = ''
  // v2：决策卡的 `claimIds` 可能缺失或含脏值；滤掉非字符串，避免脏 id 进裁决匹配。
  for (const decision of meeting.decisions) {
    if (Array.isArray(decision.claimIds)) {
      decision.claimIds = decision.claimIds.filter((id) => typeof id === 'string' && id !== '')
      if (decision.claimIds.length === 0) delete decision.claimIds
    }
    if (decision.scope !== undefined && decision.scope !== 'direction' && decision.scope !== 'review') {
      delete decision.scope
    }
  }
  const budget = meeting.budget as Partial<Meeting['budget']> | undefined
  meeting.budget = {
    maxRounds: typeof budget?.maxRounds === 'number' ? budget.maxRounds : 10,
    maxTokens: typeof budget?.maxTokens === 'number' ? budget.maxTokens : 200000,
    usedRounds: typeof budget?.usedRounds === 'number' ? budget.usedRounds : 0,
    usedTokens: typeof budget?.usedTokens === 'number' ? budget.usedTokens : 0,
    ...(typeof budget?.usedTokensReal === 'number' ? { usedTokensReal: budget.usedTokensReal } : {}),
  }
  return meeting
}

/**
 * Idempotently upgrade one meeting record to
 * {@link CURRENT_MEETING_SCHEMA_VERSION}（**内存内**，不写回；下次
 * {@link writeMeeting} 落盘时顺带升级）。
 *
 * 缺失 `schemaVersion` 视为 1（v0.2.36 及之前的文件都是这个形状），然后
 * 依次跑迁移表。三条防御：
 *   - 迁移函数抛错 → 保留原记录并告警，**绝不让读会议失败**（读不出来比读得
 *     不完美严重得多，那会让整场会议从界面上消失）；
 *   - 版本高于当前（用户从新版本回退到老版本）→ 原样返回并告警，不做降级
 *     猜测；
 *   - 版本非法（非整数 / < 1）→ 归一到 1 再走迁移。
 */
export function normalizeMeeting(meeting: Meeting): Meeting {
  const declared = meeting.schemaVersion
  const from = typeof declared === 'number' && Number.isInteger(declared) && declared >= 1 ? declared : 1
  if (declared !== from) meeting.schemaVersion = from

  if (from > CURRENT_MEETING_SCHEMA_VERSION) {
    const key = `future:${meeting.id}:${from}`
    if (!notifiedMeetingMigrations.has(key)) {
      notifiedMeetingMigrations.add(key)
      console.warn(
        `[roundtable] meeting "${meeting.id}" was written by a newer plugin (schemaVersion ${from} > ${CURRENT_MEETING_SCHEMA_VERSION}); reading it as-is`,
      )
    }
    return withMeetingDefaults(meeting)
  }

  let current = meeting
  let migrated = false
  for (let version = from; version < CURRENT_MEETING_SCHEMA_VERSION; version += 1) {
    const step = MEETING_MIGRATIONS[version]
    if (step === undefined) continue
    try {
      current = step(current)
      migrated = true
    } catch (error: unknown) {
      // 迁移失败必须降级为「原样读」，不能让整场会议读不出来。
      const key = `failed:${meeting.id}:${version}`
      if (!notifiedMeetingMigrations.has(key)) {
        notifiedMeetingMigrations.add(key)
        console.warn(
          `[roundtable] meeting "${meeting.id}" schema migration ${version}→${version + 1} failed:`,
          error instanceof Error ? error.message : String(error),
        )
      }
      break
    }
  }

  current = withMeetingDefaults(current)
  if (migrated || from < CURRENT_MEETING_SCHEMA_VERSION || declared !== from) {
    current.schemaVersion = CURRENT_MEETING_SCHEMA_VERSION
  }
  return current
}

/** Lock key serializing transcript appends for one meeting (A3).
 *
 *  `O_APPEND` already makes a single short line atomic, but this closes the
 *  remaining interleaving window (long lines, lifecycle-event races) so two
 *  utterances can never end up written into each other. */
function transcriptLockKey(stateRoot: string, meetingId: string): string {
  return `transcript:${stateRoot}:${meetingId}`
}

/** Append one utterance to the meeting transcript (JSONL). */
export async function appendUtterance(stateRoot: string, meetingId: string, utterance: MeetingUtterance): Promise<void> {
  await withMeetingLock(transcriptLockKey(stateRoot, meetingId), async () => {
    const dir = meetingDirOf(stateRoot, meetingId)
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'transcript.jsonl'), JSON.stringify(utterance) + '\n', 'utf8')
  })
}

/**
 * Transcript 读取缓存（M6）。
 *
 * ## 为什么需要
 *
 * `/state` 快照路由每 1s 被前端拉一次，后端每轮会对**每个工作区的每场会议**
 * 执行 `readTranscript`：全量读文件 + 全量 `split` + 全量 `JSON.parse`，而调用方
 * 往往只用到最后 8/20 条（`messages` / `recent`）。实测 8 场会议/341 KB 约
 * 3 ms（当前无感），但耗时与 transcript 字节**线性**：单场到 5 MB 时单次轮询
 * 就是几百毫秒，且全部压在 host 事件循环上。
 *
 * ## 做法
 *
 * 用 `stat` 的 `size + mtimeMs` 作失效键：文件没变就直接返回上一次解析好的
 * 数组（**零新增 IO**——append-only 的 JSONL 只要大小没变内容就不会变）。
 * 缓存按 `stateRoot + meetingId` 分桶，并限制条目数，避免长跑进程累积。
 *
 * 返回值是共享数组，调用方**只读**（内部各条 utterance 也按只读对待）。
 */
const TRANSCRIPT_CACHE_LIMIT = 64
const transcriptCache = new Map<string, { size: number; mtimeMs: number; utterances: MeetingUtterance[] }>()

/** 读某一会议的 transcript（带 stat 缓存）。 */
export async function readTranscriptCached(stateRoot: string, meetingId: string): Promise<MeetingUtterance[]> {
  const file = join(stateRoot, meetingId, 'transcript.jsonl')
  const key = `${stateRoot}::${meetingId}`
  let info
  try {
    info = await stat(file)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      transcriptCache.delete(key)
      return []
    }
    throw error
  }
  const hit = transcriptCache.get(key)
  if (hit !== undefined && hit.size === info.size && hit.mtimeMs === info.mtimeMs) return hit.utterances
  const utterances = await readTranscript(stateRoot, meetingId)
  // 简单 FIFO 淘汰：超过上限就丢最早插入的那一条（Map 保持插入序）。
  if (transcriptCache.size >= TRANSCRIPT_CACHE_LIMIT) {
    const oldest = transcriptCache.keys().next()
    if (!oldest.done) transcriptCache.delete(oldest.value)
  }
  transcriptCache.set(key, { size: info.size, mtimeMs: info.mtimeMs, utterances })
  return utterances
}

/** 会议被删除/重建时清掉对应缓存（否则会读到上一场的内容）。 */
export function forgetTranscriptCache(stateRoot: string, meetingId: string): void {
  transcriptCache.delete(`${stateRoot}::${meetingId}`)
}

/** Read the full transcript, skipping torn tails and malformed lines. */
export async function readTranscript(stateRoot: string, meetingId: string): Promise<MeetingUtterance[]> {
  try {
    const raw = await readFile(join(stateRoot, meetingId, 'transcript.jsonl'), 'utf8')
    const out: MeetingUtterance[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        out.push(JSON.parse(line) as MeetingUtterance)
      } catch {
        // Torn or malformed tail line: ignore and keep reading.
      }
    }
    return out
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** List every meeting id under a state root (missing root = empty). */
export async function listMeetings(stateRoot: string): Promise<string[]> {
  try {
    const entries = await readdir(stateRoot, { withFileTypes: true })
    return entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Append one user action to the meeting's `user-actions.jsonl` (JSONL).
 *  Serialized against {@link clearUserActions} so an append can never race a
 *  clear (A2). A single short line stays atomic under `O_APPEND`. */
export async function appendUserAction(stateRoot: string, meetingId: string, action: UserAction): Promise<void> {
  await withMeetingLock(userActionsLockKey(stateRoot, meetingId), async () => {
    const dir = meetingDirOf(stateRoot, meetingId)
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'user-actions.jsonl'), JSON.stringify(action) + '\n', 'utf8')
  })
}

/** Result of parsing `user-actions.jsonl`: the usable actions plus the number
 *  of lines that were NOT valid JSON. The count exists so a torn tail is
 *  *reported* instead of silently vanishing (A2). */
export interface UserActionsReport {
  actions: UserAction[]
  /** Unparseable lines (torn tail / half-written JSON) that were dropped. */
  malformed: number
}

// ------------------------------------------------------- 决策账本（claims）

/** Lock key serializing `claims.jsonl` appends for one meeting. */
function claimsLockKey(stateRoot: string, meetingId: string): string {
  return `claims:${stateRoot}:${meetingId}`
}

/** Result of parsing `claims.jsonl`. */
export interface ClaimsReport {
  claims: MeetingClaim[]
  /** Unparseable lines that were dropped — must be surfaced, never hidden. */
  malformed: number
}

/**
 * Read every claim of one meeting (newest last).
 *
 * **坏行被计数而不是被吞掉**：账本的全部价值是"每一条都有人负责"，
 * 一条主张因为半行 JSON 而消失、且没人知道，正好是这个功能要防的事。
 * 与 `user-actions.jsonl` 同一套纪律（A2）。
 */
export async function readClaims(stateRoot: string, meetingId: string): Promise<ClaimsReport> {
  try {
    const raw = await readFile(join(meetingDirOf(stateRoot, meetingId), 'claims.jsonl'), 'utf8')
    const claims: MeetingClaim[] = []
    let malformed = 0
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        const parsed = JSON.parse(line) as MeetingClaim
        // 形状校验只到"能不能用"为止：id/status 不对的条目等于坏行。
        if (typeof parsed?.id !== 'string' || typeof parsed?.status !== 'string') {
          malformed += 1
          continue
        }
        claims.push(parsed)
      } catch {
        malformed += 1
      }
    }
    return { claims, malformed }
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { claims: [], malformed: 0 }
    throw error
  }
}

/** 只读的账本（忽略坏行计数）—— 给快照/状态用。 */
export async function readClaimList(stateRoot: string, meetingId: string): Promise<MeetingClaim[]> {
  return (await readClaims(stateRoot, meetingId)).claims
}

/**
 * 通用 JSON 读盘缓存：以 `stat(size + mtimeMs)` 为失效键。
 *
 * ## 为什么需要
 *
 * 快照路由每 1s 被拉一次，而 `collectMeetingSnapshots` 对**每场会议**要读
 * `meeting.json` + `transcript.jsonl` + `user-actions.jsonl` + `review.json` 四份文件。
 * 三周前只给 transcript 补了 stat 缓存（M6），另外三份至今仍是"每次全量读 + 全量 parse"
 * —— 同一个洞、不同的文件。这里把它抽成通用件，四份共用一个失效语义。
 *
 * ## 为什么只缓存**解析结果**，不缓存 io 本身
 *
 * `stat` 仍然每次都发（一次 syscall，纳秒级）；被省掉的是 readFile + JSON.parse。
 * 会议文件普遍小于几十 KB，但 transcript 可以到 MB 级，`parse` 才是主线程上
 * 真正贵的那一步。
 *
 * ## 失效键为什么是 size + mtimeMs
 *
 * 原子写（tmp + rename）会改变 mtime，append 会改变 size —— 两种写入路径都会
 * 落到至少一个键上。**只**依赖 mtime 的做法在"同一毫秒内既读又写"的边缘会漏，
 * 加上 size 后那类漏检几乎不可能同时发生。
 */
interface JsonCacheEntry {
  size: number
  mtimeMs: number
  value: unknown
}

const JSON_CACHE_LIMIT = 128
const jsonCache = new Map<string, JsonCacheEntry>()

/** Read + parse one JSON file with a stat-keyed cache; `undefined` when the file is gone. */
export async function readJsonCached<T>(file: string): Promise<T | undefined> {
  let info
  try {
    info = await stat(file)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      jsonCache.delete(file)
      return undefined
    }
    throw error
  }
  const hit = jsonCache.get(file)
  if (hit !== undefined && hit.size === info.size && hit.mtimeMs === info.mtimeMs) {
    return hit.value as T
  }
  let raw: string
  try {
    raw = await readFile(file, 'utf8')
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      jsonCache.delete(file)
      return undefined
    }
    throw error
  }
  // 解析失败**不缓存**，也不在这里吞掉：调用方（readMeeting 等）有自己的
  // "坏文件该怎么降级"策略，缓存层不该替它决定。
  const value = JSON.parse(raw) as T
  if (jsonCache.size >= JSON_CACHE_LIMIT) {
    const oldest = jsonCache.keys().next()
    if (!oldest.done) jsonCache.delete(oldest.value)
  }
  jsonCache.set(file, { size: info.size, mtimeMs: info.mtimeMs, value })
  return value
}

/** Drop one cached entry (meeting deleted / rewritten). */
export function forgetJsonCache(file: string): void {
  jsonCache.delete(file)
}

/** 读取「已解析结果」缓存（jsonl 等多行文件用）；文件不存在或已变 → undefined。 */
async function readParsedCached<T>(file: string): Promise<T | undefined> {
  let info
  try {
    info = await stat(file)
  } catch {
    jsonCache.delete(file)
    return undefined
  }
  const hit = jsonCache.get(file)
  if (hit === undefined || hit.size !== info.size || hit.mtimeMs !== info.mtimeMs) return undefined
  return hit.value as T
}

/** 写入「已解析结果」缓存（调用方刚 stat 过并解析完）。 */
async function rememberParsed<T>(file: string, value: T): Promise<void> {
  try {
    const info = await stat(file)
    if (jsonCache.size >= JSON_CACHE_LIMIT) {
      const oldest = jsonCache.keys().next()
      if (!oldest.done) jsonCache.delete(oldest.value)
    }
    jsonCache.set(file, { size: info.size, mtimeMs: info.mtimeMs, value })
  } catch {
    // stat 失败（文件刚被删）→ 不缓存，下次重新解析即可。
  }
}

/** 追加一条主张，返回是否真的写入（同 id 已存在则不重复写）。 */
export async function appendClaim(stateRoot: string, meetingId: string, claim: MeetingClaim): Promise<boolean> {
  return withMeetingLock(claimsLockKey(stateRoot, meetingId), async () => {
    const existing = await readClaims(stateRoot, meetingId)
    if (existing.claims.some((item) => item.id === claim.id)) return false
    const dir = meetingDirOf(stateRoot, meetingId)
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'claims.jsonl'), JSON.stringify(claim) + '\n', 'utf8')
    return true
  })
}

/** 批量追加（派生主张用）：一次锁内完成，避免 N 次读盘去重。 */
export async function appendClaims(
  stateRoot: string,
  meetingId: string,
  claims: readonly MeetingClaim[],
): Promise<number> {
  if (claims.length === 0) return 0
  return withMeetingLock(claimsLockKey(stateRoot, meetingId), async () => {
    const existing = await readClaims(stateRoot, meetingId)
    const seen = new Set(existing.claims.map((item) => item.id))
    const fresh = claims.filter((claim) => {
      if (seen.has(claim.id)) return false
      seen.add(claim.id)
      return true
    })
    if (fresh.length === 0) return 0
    const dir = meetingDirOf(stateRoot, meetingId)
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'claims.jsonl'), fresh.map((claim) => `${JSON.stringify(claim)}\n`).join(''), 'utf8')
    return fresh.length
  })
}

/** 裁决结论：去向 + 裁决者 + 依据。 */
export interface ClaimVerdict {
  status: Exclude<MeetingClaim['status'], 'open'>
  adjudgedBy: NonNullable<MeetingClaim['adjudgedBy']>
  reason?: string
}

/**
 * 给一条主张记上裁决（**整体重写文件**，因为 JSONL 是追加语义而这里是修改）。
 *
 * 重写走 `writeTextAtomic`（同目录 tmp + rename），并全程持锁：
 * 账本是最不该被写坏的文件之一。找不到该 id 时返回 `undefined`，
 * 由调用方如实告诉用户"这条主张不存在"，而不是假装成功。
 */
export async function adjudicateClaim(
  stateRoot: string,
  meetingId: string,
  claimId: string,
  verdict: ClaimVerdict,
  now = Date.now(),
): Promise<MeetingClaim | undefined> {
  return withMeetingLock(claimsLockKey(stateRoot, meetingId), async () => {
    const report = await readClaims(stateRoot, meetingId)
    const target = report.claims.find((claim) => claim.id === claimId)
    if (target === undefined) return undefined
    // 账本只前进：已经裁决过的主张不能被再次覆盖（包括旧客户端重复提交）。
    // 这条不变量必须由持久化层统一执行，不能只靠调用方/提示词自觉。
    if (target.status !== 'open') {
      throw new Error(`claim "${claimId}" is already settled (${target.status}) — the ledger only moves forward`)
    }
    target.status = verdict.status
    target.adjudgedBy = verdict.adjudgedBy
    target.adjudgedAt = now
    if (verdict.reason !== undefined && verdict.reason !== '') target.reason = verdict.reason
    else delete target.reason
    const text = report.claims.map((claim) => `${JSON.stringify(claim)}\n`).join('')
    await writeTextAtomic(join(meetingDirOf(stateRoot, meetingId), 'claims.jsonl'), text)
    return target
  })
}

/** Read every pending user action, counting rather than hiding bad lines. */
export async function readUserActionsReport(stateRoot: string, meetingId: string): Promise<UserActionsReport> {
  const file = join(stateRoot, meetingId, 'user-actions.jsonl')
  try {
    // stat 缓存（P1-3）：缓存的是**解析结果**（actions + malformed 计数），
    // 文件没变时两者当然都不变。这里不能直接套 readJsonCached —— 那是"整文件
    // 一个 JSON"的语义，而 jsonl 是多行。
    const cached = await readParsedCached<UserActionsReport>(file)
    if (cached !== undefined) return cached
    const raw = await readFile(file, 'utf8')
    const actions: UserAction[] = []
    let malformed = 0
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        actions.push(JSON.parse(line) as UserAction)
      } catch {
        malformed += 1
      }
    }
    const report: UserActionsReport = { actions, malformed }
    await rememberParsed(file, report)
    return report
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { actions: [], malformed: 0 }
    throw error
  }
}

/** Read every pending user action, skipping torn tails and malformed lines. */
export async function readUserActions(stateRoot: string, meetingId: string): Promise<UserAction[]> {
  return (await readUserActionsReport(stateRoot, meetingId)).actions
}

/**
 * Clear every pending user action, atomically and under the append lock.
 *
 * Returns both how many actions were cleared and how many unparseable lines
 * were dropped, so the captain can tell the user the truth about a loss
 * instead of reporting a clean sweep that never happened (A2).
 */
export async function clearUserActions(
  stateRoot: string,
  meetingId: string,
): Promise<{ cleared: number; malformed: number }> {
  return withMeetingLock(userActionsLockKey(stateRoot, meetingId), async () => {
    const dir = meetingDirOf(stateRoot, meetingId)
    await mkdir(dir, { recursive: true })
    const { actions, malformed } = await readUserActionsReport(stateRoot, meetingId)
    await writeTextAtomic(join(dir, 'user-actions.jsonl'), '')
    return { cleared: actions.length, malformed }
  })
}

/** Read the 针锋相对 review record; undefined when absent. Migrates old
 *  schemaVersion-1 records (endorsed boolean, whole-utterance viewpoints) to
 *  the current shape in memory — idempotent, no write-back (next writeReview
 *  persists the upgraded shape). */
export async function readReview(stateRoot: string, meetingId: string): Promise<ReviewRecord | undefined> {
  try {
    const raw = await readJsonCached<ReviewRecord>(join(meetingDirOf(stateRoot, meetingId), 'review.json'))
    return raw === undefined ? undefined : normalizeReview(raw)
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

/** Idempotently upgrade a review record to schemaVersion 2 (in-memory only).
 *  v1: viewpoint = {id(utterance id), nodeKey, content, endorsed, ts} →
 *  v2: {id: `${utteranceId}#${seq}`, utteranceId, nodeKey, content,
 *       status, quote?, dimension, ts, seq}. v2 records created before the
 *  C3 复审轮次 fields existed are given reviewPass=1 / maxReviewPass=3. */
export function normalizeReview(review: ReviewRecord): ReviewRecord {
  const base = (review.schemaVersion ?? 1) === 2 ? review : undefined
  if (base !== undefined) {
    if (typeof review.reviewPass !== 'number' || review.reviewPass < 1) review.reviewPass = 1
    if (typeof review.maxReviewPass !== 'number' || review.maxReviewPass < 1) review.maxReviewPass = 3
    if (!Array.isArray(review.history)) review.history = []
    return review
  }
  const migrated: ReviewRecord = {
    meetingId: review.meetingId,
    question: review.question,
    plan: review.plan,
    status: review.status,
    reviewPass: 1,
    maxReviewPass: 3,
    history: [],
    schemaVersion: 2,
    viewpoints: review.viewpoints.map((viewpoint) => {
      const legacy = viewpoint as unknown as {
        id?: unknown
        nodeKey?: unknown
        content?: unknown
        endorsed?: unknown
        ts?: unknown
      }
      const utteranceId = typeof legacy.id === 'string' ? legacy.id : ''
      const content = typeof legacy.content === 'string' ? legacy.content : ''
      return {
        id: `${utteranceId}#0`,
        utteranceId,
        nodeKey: typeof legacy.nodeKey === 'string' ? legacy.nodeKey : '',
        content,
        status: legacy.endorsed === true ? 'endorsed' : 'pending',
        dimension: '其他',
        ts: typeof legacy.ts === 'number' ? legacy.ts : Date.now(),
        seq: 0,
      }
    }),
    startedAt: review.startedAt,
    updatedAt: review.updatedAt,
  }
  return migrated
}

/** Persist the review record (atomic). */
export async function writeReview(stateRoot: string, meetingId: string, review: ReviewRecord): Promise<void> {
  const dir = meetingDirOf(stateRoot, meetingId)
  await mkdir(dir, { recursive: true })
  review.updatedAt = Date.now()
  await writeJsonAtomic(join(dir, 'review.json'), review)
}

/** Set one viewpoint's three-state status (pending/endorsed/rejected);
 *  when rejecting, the caller must supply a non-empty reason (C2).
 *  Returns true when the value changed. */
export async function setViewpointStatus(
  stateRoot: string,
  meetingId: string,
  viewpointId: string,
  status: 'pending' | 'endorsed' | 'rejected',
  rejectReason?: string,
): Promise<boolean> {
  const review = await readReview(stateRoot, meetingId)
  if (review === undefined) return false
  const viewpoint = review.viewpoints.find((candidate) => candidate.id === viewpointId)
  if (viewpoint === undefined || viewpoint.status === status) return false
  if (status === 'rejected') {
    const reason = rejectReason?.trim() ?? ''
    if (reason === '') throw new Error('rejecting a viewpoint requires a non-empty reject_reason (驳回必填理由)')
    viewpoint.rejectReason = reason.slice(0, 500)
  }
  viewpoint.status = status
  await writeReview(stateRoot, meetingId, review)
  return true
}

/* ------------------------------------------------------------------ *
 * 知识库摘要缓存（C2）：<meetingDir>/kb-digest.json
 * 独立文件（沿用 review.json 的同级惯例），避免 meeting.json 竞态。
 * ------------------------------------------------------------------ */

/** Structural guard: only well-formed entries survive a hand-edited cache file. */
function isKbDigestEntry(value: unknown): value is KbDigestEntry {
  if (value === null || typeof value !== 'object') return false
  const entry = value as Partial<KbDigestEntry>
  return typeof entry.path === 'string' && entry.path !== ''
    && typeof entry.size === 'number'
    && typeof entry.mtimeMs === 'number'
    && typeof entry.digest === 'string'
    && typeof entry.ts === 'number'
}

/** Read the knowledge-base digest cache.
 *
 *  A missing OR corrupt file reads as empty: a bad cache must never block a
 *  meeting — the worst case is that the captain re-reads a file, which is
 *  exactly the behaviour that existed before the cache. */
export async function readKbDigest(stateRoot: string, meetingId: string): Promise<KbDigestFile> {
  const empty: KbDigestFile = { meetingId, entries: [], updatedAt: 0 }
  let raw: string
  try {
    raw = await readFile(join(meetingDirOf(stateRoot, meetingId), 'kb-digest.json'), 'utf8')
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return empty
    throw error
  }
  try {
    const parsed = JSON.parse(raw) as Partial<KbDigestFile>
    return {
      meetingId,
      entries: Array.isArray(parsed.entries) ? parsed.entries.filter(isKbDigestEntry) : [],
      updatedAt: typeof parsed.updatedAt === 'number' ? parsed.updatedAt : 0,
    }
  } catch {
    return empty
  }
}

/** Persist the knowledge-base digest cache (atomic). */
export async function writeKbDigest(
  stateRoot: string,
  meetingId: string,
  entries: readonly KbDigestEntry[],
): Promise<void> {
  const dir = meetingDirOf(stateRoot, meetingId)
  await mkdir(dir, { recursive: true })
  const file: KbDigestFile = { meetingId, entries: [...entries], updatedAt: Date.now() }
  await writeJsonAtomic(join(dir, 'kb-digest.json'), file)
}

/* ------------------------------------------------------------------ *
 * 工作区级匿名反馈（E1/E3）：feedback.jsonl 放在 stateRoot 下（跨会议聚合）。
 * 只记录结构化使用事实 + 用户主动填写的一句说明，绝不记录对话内容。
 * ------------------------------------------------------------------ */

/** Lock key serializing every `feedback.jsonl` writer of one workspace (P11).
 *
 *  The file is workspace-scoped, so a meeting-scoped lock is not enough: one
 *  meeting's "clear then append" used to rewrite the whole file while another
 *  meeting was appending, silently dropping that entry. */
function feedbackLockKey(stateRoot: string): string {
  return `feedback:${stateRoot}`
}

/** Append one feedback entry to `<stateRoot>/feedback.jsonl`. */
export async function appendFeedback(stateRoot: string, entry: FeedbackEntry): Promise<void> {
  return withMeetingLock(feedbackLockKey(stateRoot), async () => {
    await mkdir(stateRoot, { recursive: true })
    await appendFile(join(stateRoot, 'feedback.jsonl'), JSON.stringify(entry) + '\n', 'utf8')
  })
}

/** Read every feedback entry (newest last), skipping torn tails. */
export async function readFeedback(stateRoot: string): Promise<FeedbackEntry[]> {
  try {
    const raw = await readFile(join(stateRoot, 'feedback.jsonl'), 'utf8')
    const out: FeedbackEntry[] = []
    for (const line of raw.split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        out.push(JSON.parse(line) as FeedbackEntry)
      } catch {
        // Torn or malformed tail line: ignore and keep reading.
      }
    }
    return out
  } catch (error: unknown) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
    throw error
  }
}

/** Remove every feedback entry for one meeting id (dedupe); returns count removed. */
export async function clearFeedbackForMeeting(stateRoot: string, meetingId: string): Promise<number> {
  return withMeetingLock(feedbackLockKey(stateRoot), async () => {
    const before = await readFeedback(stateRoot)
    const remaining = before.filter((entry) => entry.meetingId !== meetingId)
    await writeTextAtomic(
      join(stateRoot, 'feedback.jsonl'),
      remaining.map((entry) => JSON.stringify(entry)).join('\n') + (remaining.length > 0 ? '\n' : ''),
    )
    return before.length - remaining.length
  })
}

/** Remove every feedback entry; returns how many were dropped. */
export async function clearFeedback(stateRoot: string): Promise<number> {
  return withMeetingLock(feedbackLockKey(stateRoot), async () => {
    const before = await readFeedback(stateRoot)
    await writeTextAtomic(join(stateRoot, 'feedback.jsonl'), '')
    return before.length
  })
}
