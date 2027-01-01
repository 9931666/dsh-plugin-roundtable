/**
 * 知识库索引检测、模板与草稿生成（rc.21 M6，v2 §2.9）。
 *
 * - 识别 `AI-INDEX.md` / `INDEX.md` / `index.json` 任一即视为已整理；
 * - 草稿只由插件扫描目录生成（不调用 LLM、零 token），只新增/覆盖
 *   `AI-INDEX.md`，不动其他资料；
 * - 草稿含相对路径、大小、行数、首个标题；不读取二进制内容；
 * - 写入前必须由上层（RPC/UI）确认；本模块的 `generateKbIndexDraft` 只在
 *   `confirm: true` 时落盘。
 *
 * @module dsh-plugin-roundtable/kb-index
 */

import { createReadStream } from 'node:fs'
import { mkdir, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { writeTextAtomic } from './state.ts'
import { KB_INDEX_DRAFT_FILE, KB_INDEX_FILE_NAMES } from './kb-index-template.ts'

const MAX_INDEX_FILES = 500
const MAX_INDEX_DEPTH = 10
const PREFIX_BYTES = 64 * 1024

export interface KbIndexStatus {
  root: string
  hasIndex: boolean
  existing: string[]
}

export interface KbIndexDraft {
  content: string
  root: string
  existing: string[]
  fileCount: number
  truncated: boolean
}

export interface KbIndexDraftResult extends KbIndexDraft {
  written: boolean
  indexFile: string
  indexPath: string
}

function configuredRoot(kbPath: string, workspace: string): string {
  const raw = kbPath.trim()
  return isAbsolute(raw) ? raw : resolve(workspace, raw)
}

/** 识别知识库根目录已有的索引文件。目录不存在时按「无索引」返回。 */
export async function detectKbIndex(kbPath: string, workspace: string): Promise<KbIndexStatus> {
  const root = configuredRoot(kbPath, workspace)
  const existing: string[] = []
  for (const name of KB_INDEX_FILE_NAMES) {
    try {
      const info = await stat(join(root, name))
      if (info.isFile()) existing.push(name)
    } catch {
      // 缺失是常态：继续检查下一个候选名。
    }
  }
  return { root, hasIndex: existing.length > 0, existing }
}

/** 是否已有任一可识别索引（供设置卡的 `kbHasIndex` 非阻断提醒使用）。 */
export async function hasKbIndex(kbPath: string, workspace: string): Promise<boolean> {
  if (kbPath.trim() === '') return false
  return (await detectKbIndex(kbPath, workspace)).hasIndex
}

interface InspectedFile {
  lines: number
  heading: string
}

/** 流式统计行数并抓取首个 Markdown 标题；二进制文件不读入标题。 */
async function inspectFile(file: string): Promise<InspectedFile> {
  const stream = createReadStream(file)
  let newlines = 0
  let bytes = 0
  let lastByte = 10
  let binary = false
  let prefix = ''
  try {
    for await (const chunk of stream) {
      const buffer = chunk as Buffer
      if (buffer.length === 0) continue
      if (bytes === 0 && buffer.includes(0)) binary = true
      if (!binary && prefix.length < PREFIX_BYTES) {
        prefix += buffer.toString('utf8', 0, Math.min(buffer.length, PREFIX_BYTES - prefix.length))
      }
      for (let index = 0; index < buffer.length; index += 1) {
        if (buffer[index] === 10) newlines += 1
      }
      lastByte = buffer[buffer.length - 1] ?? lastByte
      bytes += buffer.length
    }
  } finally {
    stream.destroy()
  }
  if (binary) return { lines: 0, heading: '（二进制文件）' }
  const lines = bytes === 0 ? 0 : newlines + (lastByte === 10 ? 0 : 1)
  let heading = ''
  for (const line of prefix.split(/\r?\n/)) {
    const trimmed = line.trim()
    const match = /^#{1,6}\s+(.+)$/.exec(trimmed)
    if (match !== null) {
      heading = match[1]?.trim().slice(0, 120) ?? ''
      break
    }
  }
  return { lines, heading }
}

interface WalkEntry {
  relativePath: string
  fullPath: string
  size: number
}

/** 递归列出目录内普通文件（跳过符号链接、隐藏目录与索引文件自身）。 */
async function walkFiles(
  root: string,
  dir: string,
  depth: number,
  out: WalkEntry[],
  state: { truncated: boolean },
): Promise<void> {
  if (depth > MAX_INDEX_DEPTH || out.length >= MAX_INDEX_FILES) {
    state.truncated = true
    return
  }
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return
  }
  entries.sort((left, right) => left.name.localeCompare(right.name))
  for (const entry of entries) {
    if (out.length >= MAX_INDEX_FILES) {
      state.truncated = true
      break
    }
    if (entry.name.startsWith('.')) continue
    if (entry.name === 'node_modules') continue
    const fullPath = join(dir, entry.name)
    if (entry.isSymbolicLink()) continue
    if (entry.isDirectory()) {
      await walkFiles(root, fullPath, depth + 1, out, state)
      continue
    }
    if (!entry.isFile()) continue
    const relativePath = relative(root, fullPath).split(sep).join('/')
    if (KB_INDEX_FILE_NAMES.includes(entry.name) && !relativePath.includes('/')) continue
    let info
    try {
      info = await stat(fullPath)
    } catch {
      continue
    }
    if (!info.isFile()) continue
    out.push({ relativePath, fullPath, size: info.size })
  }
}

function escapeCell(value: string): string {
  return value.replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim()
}

/** 只扫描生成草稿文本，不写盘。 */
export async function buildKbIndexDraft(kbPath: string, workspace: string): Promise<KbIndexDraft> {
  const configured = configuredRoot(kbPath, workspace)
  const status = await detectKbIndex(kbPath, workspace)
  let root: string
  try {
    root = await realpath(configured)
  } catch (error: unknown) {
    const code = (error as NodeJS.ErrnoException).code
    throw new Error(`knowledge-base directory not found or unreadable: ${kbPath}${code === undefined ? '' : ` (${code})`}`)
  }
  const info = await stat(root)
  if (!info.isDirectory()) throw new Error(`knowledge base path is not a directory: ${kbPath}`)

  const entries: WalkEntry[] = []
  const state = { truncated: false }
  await walkFiles(root, root, 0, entries, state)
  entries.sort((left, right) => left.relativePath.localeCompare(right.relativePath))

  const rows: string[] = []
  for (const entry of entries) {
    let inspected: InspectedFile
    try {
      inspected = await inspectFile(entry.fullPath)
    } catch {
      inspected = { lines: 0, heading: '（无法读取）' }
    }
    rows.push(`| ${escapeCell(entry.relativePath)} | ${entry.size} | ${inspected.lines} | ${escapeCell(inspected.heading === '' ? '—' : inspected.heading)} |`)
  }

  const lines: string[] = [
    '# AI-INDEX（知识库索引草稿）',
    '',
    '> 由圆桌会议插件扫描生成（不调用 LLM，零 token）。只写入本文件，不改动其他资料。',
    '> 请补充用途、标签、建议读取顺序与信任说明（整理模板见 docs/KB-INDEX-TEMPLATE.md）。',
    '',
    `- 生成时间：${new Date().toISOString()}`,
    `- 文件数：${entries.length}${state.truncated ? `（已达上限 ${MAX_INDEX_FILES} 个文件或深度上限，仅列出前 ${entries.length} 个）` : ''}`,
    ...(status.existing.length > 0 ? [`- 生成前检测到的已有索引：${status.existing.join('、')}（本草稿不会改动它们）`] : []),
    '',
    '| 相对路径 | 大小（字节） | 行数 | 首个标题 |',
    '|---|---:|---:|---|',
    ...rows,
    '',
  ]
  return {
    content: lines.join('\n'),
    root,
    existing: status.existing,
    fileCount: entries.length,
    truncated: state.truncated,
  }
}

/**
 * 生成（并在 `confirm: true` 时写入）`AI-INDEX.md` 草稿。
 * 未确认时只返回预览文本；确认时也只新增/覆盖 AI-INDEX.md 这一个文件。
 */
export async function generateKbIndexDraft(
  kbPath: string,
  workspace: string,
  options: { confirm?: boolean } = {},
): Promise<KbIndexDraftResult> {
  const draft = await buildKbIndexDraft(kbPath, workspace)
  const indexPath = join(draft.root, KB_INDEX_DRAFT_FILE)
  if (options.confirm !== true) {
    return { ...draft, written: false, indexFile: KB_INDEX_DRAFT_FILE, indexPath }
  }
  await mkdir(dirname(indexPath), { recursive: true })
  await writeTextAtomic(indexPath, draft.content)
  return { ...draft, written: true, indexFile: KB_INDEX_DRAFT_FILE, indexPath }
}
