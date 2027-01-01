/**
 * 知识库受控读取（rc.21 M6，v2 §2.7）。
 *
 * 只服务 `roundtable_kb_read` 这一个中介工具：
 * - 校验真实路径在会议知识库内（防 `..` 与符号链接逃逸）；
 * - 小文件（< smallFileBytes）与信任文件夹内的文件无限读取、不计次；
 * - 其余文件按「会议共享 + 文件」计数，超过次数上限时请求人工审批；
 * - 计数落 `<工作区>/.roundtable/<meetingId>/kb-reads.json`，重启保留；
 * - 读、判定、审批、计数在同一把**专用**串行锁内完成（不占用会议锁），
 *   每次只有成功读取才计数。审批期间会占用该会议的 KB 读取锁，避免并发
 *   读取同时越过上限。
 *
 * 注意：本模块只约束走 `roundtable_kb_read` 的读取；宿主 `read/grep/glob`
 * 没有被硬拦截（v2 明确接受的边界）。
 *
 * @module dsh-plugin-roundtable/kb-read
 */

import { createReadStream } from 'node:fs'
import { readFile, realpath, stat, mkdir } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { meetingDirOf, writeTextAtomic, withMeetingLock } from './state.ts'

/** 本场 KB 限额设置（与 MeetingAdvancedSettings.kbGuard 同形）。 */
export interface KbGuardSettings {
  enabled: boolean
  smallFileBytes: number
  defaultLimit: number
  trustedFolders: string[]
}

/** 审批结论：允许这一次 / 本场该文件不再询问 / 拒绝。 */
export type KbApprovalDecision = 'allow-once' | 'allow-exempt' | 'deny'

/** 审批上下文（供宿主 userQuestions 卡片展示）。 */
export interface KbApprovalContext {
  relativePath: string
  size: number
  used: number
  limit: number
}

/** 读取判定结果（写入输出元信息）。 */
export type KbReadDecision =
  | 'unlimited'
  | 'small-file'
  | 'trusted-folder'
  | 'counted'
  | 'approved-once'
  | 'approved-exempt'

export interface KbReadOptions {
  stateRoot: string
  meetingId: string
  workspace: string
  kbPath: string
  guard: KbGuardSettings
  /** 相对知识库根的路径；也接受落在知识库内的绝对路径（仍会校验包含关系）。 */
  path: string
  /** 起始行（1-based，默认 1）。 */
  offset?: number
  /** 最多返回行数（默认 200，上限 500）。 */
  limit?: number
  askApproval?: (context: KbApprovalContext) => Promise<KbApprovalDecision>
  signal?: AbortSignal
}

export interface KbReadResult {
  path: string
  kbRoot: string
  size: number
  content: string
  totalLines: number
  startLine: number
  endLine: number
  returnedLines: number
  truncated: boolean
  decision: KbReadDecision
  counted: boolean
  limit: number
  used: number
  remaining: number
}

const KB_READ_DEFAULT_LINES = 200
const KB_READ_MAX_LINES = 500
const KB_READ_MAX_CHARS = 32_000

interface KbReadRecord {
  used: number
  exempt?: boolean
  lastReadAt?: number
}

interface KbReadsState {
  version: 1
  files: Record<string, KbReadRecord>
}

function kbReadsPath(stateRoot: string, meetingId: string): string {
  return join(meetingDirOf(stateRoot, meetingId), 'kb-reads.json')
}

function kbReadsLockKey(stateRoot: string, meetingId: string): string {
  return `kb-reads:${stateRoot}:${meetingId}`
}

/** 读计数文件；损坏/缺失一律退回空状态（不能让 KB 读取本身被坏文件拖死）。 */
async function readKbReads(stateRoot: string, meetingId: string): Promise<KbReadsState> {
  try {
    const raw = JSON.parse(await readFile(kbReadsPath(stateRoot, meetingId), 'utf8')) as unknown
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { version: 1, files: {} }
    const filesRaw = (raw as { files?: unknown }).files
    const files: Record<string, KbReadRecord> = {}
    if (filesRaw !== null && typeof filesRaw === 'object' && !Array.isArray(filesRaw)) {
      for (const [key, value] of Object.entries(filesRaw as Record<string, unknown>)) {
        if (value === null || typeof value !== 'object') continue
        const entry = value as { used?: unknown; exempt?: unknown; lastReadAt?: unknown }
        const used = typeof entry.used === 'number' && Number.isFinite(entry.used) && entry.used >= 0
          ? Math.floor(entry.used)
          : 0
        files[key] = {
          used,
          ...(entry.exempt === true ? { exempt: true } : {}),
          ...(typeof entry.lastReadAt === 'number' && Number.isFinite(entry.lastReadAt)
            ? { lastReadAt: entry.lastReadAt }
            : {}),
        }
      }
    }
    return { version: 1, files }
  } catch {
    return { version: 1, files: {} }
  }
}

async function writeKbReads(stateRoot: string, meetingId: string, state: KbReadsState): Promise<void> {
  const file = kbReadsPath(stateRoot, meetingId)
  await mkdir(dirname(file), { recursive: true })
  await writeTextAtomic(file, JSON.stringify(state, null, 2))
}

function normalizeFolder(folder: string): string {
  return folder.trim().replaceAll('\\', '/').replace(/^\.\//, '').replace(/\/+$/, '')
}

/** 相对路径是否位于任一信任文件夹内（含文件夹自身；递归）。 */
function insideTrustedFolder(relativePath: string, trustedFolders: readonly string[]): boolean {
  for (const raw of trustedFolders) {
    const folder = normalizeFolder(raw)
    if (folder === '') continue
    if (relativePath === folder || relativePath.startsWith(`${folder}/`)) return true
  }
  return false
}

function comparablePath(path: string): string {
  return process.platform === 'win32' ? path.toLowerCase() : path
}

/** target 是否在 root 内（两者都应是 realpath 结果）。 */
function isInsideRoot(root: string, target: string): boolean {
  const rel = relative(comparablePath(root), comparablePath(target))
  if (rel === '') return true
  return !rel.startsWith('..') && !isAbsolute(rel)
}

interface LinesResult {
  content: string
  totalLines: number
  startLine: number
  endLine: number
  returnedLines: number
  truncated: boolean
}

/** 按行流式读取：避免为 200 行输出把超大文件整份读进内存。 */
async function readLines(file: string, offset: number, maxLines: number): Promise<LinesResult> {
  const startLine = Math.max(1, Math.floor(Number.isFinite(offset) ? offset : 1))
  const lineLimit = Math.max(1, Math.min(KB_READ_MAX_LINES, Math.floor(Number.isFinite(maxLines) ? maxLines : KB_READ_DEFAULT_LINES)))
  const stream = createReadStream(file, { encoding: 'utf8' })
  const rl = createInterface({ input: stream, crlfDelay: Infinity })
  const selected: string[] = []
  let totalLines = 0
  let chars = 0
  let truncated = false
  try {
    for await (const line of rl) {
      totalLines += 1
      if (totalLines < startLine) continue
      if (selected.length >= lineLimit) {
        truncated = true
        continue
      }
      if (chars >= KB_READ_MAX_CHARS) {
        truncated = true
        continue
      }
      const room = KB_READ_MAX_CHARS - chars
      const piece = line.length > room ? line.slice(0, room) : line
      if (piece.length < line.length) truncated = true
      selected.push(piece)
      chars += piece.length + 1
    }
  } finally {
    rl.close()
    stream.destroy()
  }
  const returnedLines = selected.length
  return {
    content: selected.join('\n'),
    totalLines,
    startLine,
    endLine: returnedLines === 0 ? startLine - 1 : startLine + returnedLines - 1,
    returnedLines,
    truncated,
  }
}

/**
 * 受控读取一个知识库文件。
 *
 * 判定顺序严格按 v2 §2.7.2：真实路径包含校验 → 小文件 → 信任文件夹 → 计数
 * → 超额审批。只有读取成功才更新计数/豁免；被拒绝、超时、路径非法或文件
 * 不存在时不计数。
 */
export async function readKbFile(options: KbReadOptions): Promise<KbReadResult> {
  options.signal?.throwIfAborted()
  const input = options.path.trim()
  if (input === '') throw new Error('path must not be empty')
  const kbPath = options.kbPath.trim()
  if (kbPath === '') throw new Error('this meeting has no knowledge base configured — set kb_path first')
  const configuredRoot = isAbsolute(kbPath) ? kbPath : resolve(options.workspace, kbPath)
  let root: string
  try {
    root = await realpath(configuredRoot)
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    throw new Error(`knowledge-base directory not found or unreadable: ${kbPath}${code === undefined ? '' : ` (${code})`}`)
  }
  const requested = isAbsolute(input) ? input : resolve(root, input)
  let realTarget: string
  try {
    realTarget = await realpath(requested)
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    throw new Error(`knowledge-base file not found or unreadable: ${input}${code === undefined ? '' : ` (${code})`}`)
  }
  if (!isInsideRoot(root, realTarget)) {
    throw new Error(`path is outside the meeting knowledge base: ${input}`)
  }
  const info = await stat(realTarget)
  if (!info.isFile()) throw new Error(`not a file: ${input}`)
  const relativePath = relative(root, realTarget).split(sep).join('/')
  const size = info.size
  const offset = options.offset ?? 1
  const limit = options.limit ?? KB_READ_DEFAULT_LINES
  const guard = options.guard

  return withMeetingLock(kbReadsLockKey(options.stateRoot, options.meetingId), async () => {
    options.signal?.throwIfAborted()
    const state = await readKbReads(options.stateRoot, options.meetingId)
    const record: KbReadRecord = state.files[relativePath] ?? { used: 0 }
    const limitPerFile = Math.max(0, Math.floor(guard.defaultLimit))
    let decision: KbReadDecision
    let shouldCount = false
    let stateChanged = false

    if (guard.enabled !== true) {
      decision = 'unlimited'
    } else if (size < guard.smallFileBytes) {
      decision = 'small-file'
    } else if (insideTrustedFolder(relativePath, guard.trustedFolders)) {
      decision = 'trusted-folder'
    } else if (record.exempt === true) {
      decision = 'approved-exempt'
    } else if (record.used < limitPerFile) {
      decision = 'counted'
      shouldCount = true
    } else {
      const approval = options.askApproval === undefined
        ? 'deny'
        : await options.askApproval({ relativePath, size, used: record.used, limit: limitPerFile })
      if (approval === 'deny') {
        throw new Error(`knowledge-base read denied for "${relativePath}" (used ${record.used}/${limitPerFile}) — the user refused, timed out, or no approval service is available`)
      }
      if (approval === 'allow-exempt') {
        decision = 'approved-exempt'
        record.exempt = true
        stateChanged = true
      } else {
        decision = 'approved-once'
        shouldCount = true
      }
    }

    // 先成功读出内容，再落计数/豁免：读取失败不计数。
    const lines = await readLines(realTarget, offset, limit)
    if (shouldCount) {
      record.used += 1
      record.lastReadAt = Date.now()
      state.files[relativePath] = record
      await writeKbReads(options.stateRoot, options.meetingId, state)
    } else if (stateChanged) {
      record.lastReadAt = Date.now()
      state.files[relativePath] = record
      await writeKbReads(options.stateRoot, options.meetingId, state)
    }

    const used = record.used
    const counted = shouldCount
    const remaining = counted || (guard.enabled === true && decision === 'counted')
      ? Math.max(0, limitPerFile - used)
      : -1
    return {
      path: relativePath,
      kbRoot: root,
      size,
      content: lines.content,
      totalLines: lines.totalLines,
      startLine: lines.startLine,
      endLine: lines.endLine,
      returnedLines: lines.returnedLines,
      truncated: lines.truncated,
      decision,
      counted,
      limit: guard.enabled === true ? limitPerFile : 0,
      used,
      remaining,
    }
  })
}
