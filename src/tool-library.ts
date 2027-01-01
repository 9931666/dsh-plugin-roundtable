/**
 * 用户工具库（rc.21 M2，v2 §2.2）。
 *
 * 一个工具 = `<DSH_HOME>/roundtable/tools/<toolId>/` 下的一个文件夹：
 *   - `manifest.json`  工具卡片 + 参数 JSON Schema + 运行入口 + 风险等级
 *   - 适配器脚本        由 `command` 指定（默认 `node adapter.mjs`）
 *   - 可选 `README.md`
 *
 * 调用协议：子进程 `shell:false`，工作目录 = 工具文件夹，stdin 传 UTF-8 JSON
 * `{ tool, arguments, context }`，stdout 输出 `{ ok: true, result: ... }`（整段
 * 或最后一行）。非零退出、超时、`ok:false` 都算失败，stderr 截断后作为错误详情。
 * 环境变量只透传 manifest `env` 中声明的名字（外加运行必需的系统变量）。
 *
 * @module dsh-plugin-roundtable/tool-library
 */

import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { appendFile, mkdir, readFile, readdir, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { dshHomeDir } from './preferences.ts'
import { meetingDirOf, withMeetingLock, writeTextAtomic } from './state.ts'

export type ToolRisk = 'read' | 'network' | 'write' | 'destructive'
export type ToolStatus = 'draft' | 'verified' | 'invalid'

/** 工具 manifest（`manifest.json` 的落盘形状）。 */
export interface ToolManifest {
  schemaVersion: number
  id: string
  name: string
  description: string
  interfaceSummary?: string
  source: string
  command: string[]
  parameters: Record<string, unknown>
  risk: ToolRisk
  timeoutMs: number
  /** 允许透传给适配器的环境变量名（不存值、不打印值）。 */
  env?: string[]
  /** 可选：只在列出的工作区可用（空/缺省 = 全部工作区）。 */
  workspaces?: string[]
  status: ToolStatus
  lastVerifiedAt: number
  lastError?: string
}

/** 工具详情（设置页编辑用）。 */
export interface ToolDetail {
  manifest: ToolManifest
  dir: string
  scriptName: string
  script: string
  readme: string
  /** 磁盘上的原始 manifest 文本（无效 JSON 时仍能展示给用户修复）。 */
  rawManifest: string
  error?: string
}

export interface ToolSaveInput {
  id?: string
  manifest?: unknown
  script?: string
  scriptName?: string
  readme?: string
}

export interface ToolRunContext {
  meetingId: string
  agent: string
  workspace: string
  round: number
}

export interface ToolRunResult {
  ok: boolean
  result?: unknown
  error?: string
  durationMs: number
  stdoutTruncated?: boolean
  stderr?: string
}

export interface ToolCallAuditEntry {
  ts: number
  /** 发起者：captain 或专家节点 key。 */
  by: string
  tool: string
  durationMs: number
  ok: boolean
  error?: string
}

export interface ToolLibraryOptions {
  /** 覆盖 DSH_HOME（测试用）；默认读 `$DSH_HOME` / `~/.dsh`。 */
  homeDir?: string
  /** 测试用：覆盖工具库根目录。 */
  toolsRoot?: string
}

const MAX_STDOUT_BYTES = 2 * 1024 * 1024
const MAX_STDERR_BYTES = 64 * 1024
const ERROR_DETAIL_MAX = 4000

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

/** 工具 id 归一化（小写、只保留 a-z0-9_-）。 */
export function sanitizeToolId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
}

function sanitizeEnvNames(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (out.length >= 32) break
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || out.includes(name)) continue
    out.push(name)
  }
  return out
}

function sanitizeWorkspaces(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const out: string[] = []
  for (const item of value) {
    if (out.length >= 20) break
    if (typeof item !== 'string') continue
    const name = item.trim()
    if (name === '' || out.includes(name)) continue
    out.push(name.slice(0, 512))
  }
  return out
}

/**
 * 校验/归一化一份 manifest（不读盘、不保留 status/lastVerifiedAt）。
 * 返回的 manifest 一定完整、字段类型正确。
 */
export function normalizeToolManifest(
  rawInput: unknown,
  options: { id?: string } = {},
): { ok: true; manifest: ToolManifest } | { ok: false; error: string } {
  let raw = rawInput
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw) as unknown
    } catch (error: unknown) {
      return { ok: false, error: `manifest 不是合法 JSON：${error instanceof Error ? error.message : String(error)}` }
    }
  }
  const obj = asRecord(raw)
  if (obj === undefined) return { ok: false, error: 'manifest 必须是一个 JSON 对象' }
  const id = sanitizeToolId(options.id ?? obj.id)
  if (id === '') return { ok: false, error: 'manifest.id 缺失或不合法（只允许小写字母、数字、-、_）' }
  if (obj.id !== undefined && sanitizeToolId(obj.id) !== id) {
    return { ok: false, error: 'manifest.id 与保存目标 id 不一致' }
  }
  const name = text(obj.name)
  if (name === '') return { ok: false, error: 'manifest.name 不能为空' }
  const description = text(obj.description)
  if (description === '') return { ok: false, error: 'manifest.description 不能为空' }
  const interfaceSummary = text(obj.interfaceSummary)
  let command: string[] = []
  if (!Array.isArray(obj.command) || obj.command.length === 0) {
    return { ok: false, error: 'manifest.command 必须是非空字符串数组，例如 ["node", "adapter.mjs"]' }
  }
  for (const part of obj.command) {
    if (typeof part !== 'string') return { ok: false, error: 'manifest.command 只能包含字符串' }
    const trimmed = part.trim()
    if (trimmed === '' || trimmed.includes('\0') || trimmed.includes('\n')) {
      return { ok: false, error: 'manifest.command 含空项或非法字符' }
    }
    command.push(trimmed)
  }
  if (command.length > 16) return { ok: false, error: 'manifest.command 过长（最多 16 项）' }
  const risk = obj.risk
  if (risk !== 'read' && risk !== 'network' && risk !== 'write' && risk !== 'destructive') {
    return { ok: false, error: 'manifest.risk 必须是 read / network / write / destructive 之一' }
  }
  let parameters: Record<string, unknown> = { type: 'object', properties: {}, additionalProperties: true }
  if (obj.parameters !== undefined) {
    const record = asRecord(obj.parameters)
    if (record === undefined) return { ok: false, error: 'manifest.parameters 必须是 JSON Schema 对象' }
    if (record.type !== undefined && record.type !== 'object') {
      return { ok: false, error: 'manifest.parameters.type 必须是 object' }
    }
    parameters = record
  }
  const timeoutRaw = obj.timeoutMs
  const timeoutMs = typeof timeoutRaw === 'number' && Number.isFinite(timeoutRaw)
    ? Math.min(300_000, Math.max(100, Math.floor(timeoutRaw)))
    : 30_000
  const manifest: ToolManifest = {
    schemaVersion: 1,
    id,
    name: name.slice(0, 80),
    description: description.slice(0, 500),
    ...(interfaceSummary === '' ? {} : { interfaceSummary: interfaceSummary.slice(0, 500) }),
    source: text(obj.source) === '' ? 'custom' : text(obj.source).slice(0, 64),
    command,
    parameters,
    risk,
    timeoutMs,
    ...(sanitizeEnvNames(obj.env).length === 0 ? {} : { env: sanitizeEnvNames(obj.env) }),
    ...(sanitizeWorkspaces(obj.workspaces).length === 0 ? {} : { workspaces: sanitizeWorkspaces(obj.workspaces) }),
    status: 'draft',
    lastVerifiedAt: 0,
  }
  return { ok: true, manifest }
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value)
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(',')}]`
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return `{${keys.map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`).join(',')}}`
}

/** 一个工具在某个工作区是否可用（未声明 workspaces = 全部可用）。 */
export function toolAvailableInWorkspace(manifest: ToolManifest, workspace: string): boolean {
  const list = manifest.workspaces ?? []
  if (list.length === 0) return true
  const normalize = (value: string): string => value.trim().replaceAll('\\', '/').replace(/\/+$/, '').toLowerCase()
  const target = normalize(workspace)
  return list.some((item) => {
    const value = normalize(item)
    return value === '*' || value === target || (!isAbsolute(value) && target.endsWith(`/${value}`))
  })
}

function scriptNameFromCommand(command: string[]): string {
  for (const arg of command.slice(1)) {
    if (arg.startsWith('-') || isAbsolute(arg)) continue
    const normalized = arg.replaceAll('\\', '/')
    if (normalized.includes('..') || normalized.startsWith('/')) continue
    if (normalized === 'manifest.json' || normalized === 'README.md') continue
    return normalized
  }
  return 'adapter.mjs'
}

function safeScriptPath(toolDir: string, scriptName: string): { ok: true; path: string; name: string } | { ok: false; error: string } {
  const normalized = scriptName.trim().replaceAll('\\', '/')
  if (normalized === '' || normalized.startsWith('/') || isAbsolute(normalized) || normalized.includes('\0')) {
    return { ok: false, error: 'scriptName 必须是工具目录内的相对路径' }
  }
  if (normalized.split('/').some((part) => part === '' || part === '.' || part === '..')) {
    return { ok: false, error: 'scriptName 不能包含空段、. 或 ..' }
  }
  if (normalized === 'manifest.json' || normalized === 'README.md') {
    return { ok: false, error: 'scriptName 不能覆盖 manifest.json / README.md' }
  }
  const path = resolve(toolDir, normalized)
  const rel = relative(toolDir, path)
  if (rel.startsWith('..') || isAbsolute(rel)) return { ok: false, error: 'scriptName 越出工具目录' }
  return { ok: true, path, name: normalized }
}

function buildToolEnv(manifest: ToolManifest): Record<string, string> {
  const env: Record<string, string> = {}
  // 启动可执行文件/Node 所需的非敏感系统变量；其余一律不继承。
  for (const key of ['PATH', 'Path', 'PATHEXT', 'SystemRoot', 'SystemDrive', 'ComSpec', 'WINDIR', 'TEMP', 'TMP', 'LANG', 'LC_ALL']) {
    const value = process.env[key]
    if (value !== undefined) env[key] = value
  }
  for (const name of manifest.env ?? []) {
    const value = process.env[name]
    if (value !== undefined) env[name] = value
  }
  return env
}

function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max)}…[truncated]`
}

function parseToolStdout(stdout: string): { ok: true; result: unknown } | { ok: false; error: string } {
  const trimmed = stdout.trim()
  if (trimmed === '') return { ok: false, error: 'tool produced no stdout' }
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    const lines = trimmed.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
    const last = lines[lines.length - 1]
    if (last === undefined) return { ok: false, error: 'tool produced no JSON on stdout' }
    try {
      parsed = JSON.parse(last)
    } catch {
      return { ok: false, error: `tool stdout is not JSON: ${truncate(trimmed, 500)}` }
    }
  }
  const record = asRecord(parsed)
  if (record === undefined || typeof record.ok !== 'boolean') {
    return { ok: false, error: 'tool stdout must be a JSON object with a boolean "ok"' }
  }
  if (record.ok) return { ok: true, result: record.result ?? null }
  const error = record.error
  return { ok: false, error: typeof error === 'string' && error.trim() !== '' ? error : 'tool returned ok:false' }
}

/** 内置的工具库服务（一个插件实例一份）。 */
export class ToolLibrary {
  private readonly homeDir: string
  private readonly rootOverride: string | undefined
  private readonly meetingApprovals = new Map<string, Map<string, string>>()
  private approvalsLoaded: Promise<Map<string, string[]>> | undefined
  private approvalsWrite: Promise<void> = Promise.resolve()

  constructor(options: ToolLibraryOptions = {}) {
    this.homeDir = options.homeDir ?? dshHomeDir()
    this.rootOverride = options.toolsRoot
  }

  /** 工具库根目录（`<DSH_HOME>/roundtable/tools`）。 */
  toolsRoot(): string {
    return this.rootOverride ?? join(this.homeDir, 'roundtable', 'tools')
  }

  private toolDir(id: string): string {
    return join(this.toolsRoot(), id)
  }

  private approvalsFile(): string {
    return join(this.homeDir, 'roundtable', 'tool-approvals.json')
  }

  /** 列出全部工具（无效 manifest 也以占位卡片返回，方便在设置页删除）。 */
  async list(): Promise<ToolDetail[]> {
    const root = this.toolsRoot()
    let names: string[]
    try {
      names = (await readdir(root, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
    const out: ToolDetail[] = []
    for (const name of names) {
      const detail = await this.readDetail(name)
      if (detail !== undefined) out.push(detail)
    }
    out.sort((left, right) => left.manifest.name.localeCompare(right.manifest.name))
    return out
  }

  async get(idInput: string): Promise<ToolDetail | undefined> {
    const id = sanitizeToolId(idInput)
    if (id === '') return undefined
    return this.readDetail(id)
  }

  /** 只返回 manifest 合法的工具（策略/提示词用）。 */
  async listManifests(): Promise<ToolManifest[]> {
    return (await this.list())
      .filter((detail) => detail.error === undefined)
      .map((detail) => detail.manifest)
  }

  private async readDetail(id: string): Promise<ToolDetail | undefined> {
    const dir = this.toolDir(id)
    let manifestText: string
    try {
      manifestText = await readFile(join(dir, 'manifest.json'), 'utf8')
    } catch (error: unknown) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
    let raw: unknown
    let error: string | undefined
    try {
      raw = JSON.parse(manifestText) as unknown
    } catch (parseError: unknown) {
      error = `manifest.json 不是合法 JSON：${parseError instanceof Error ? parseError.message : String(parseError)}`
      raw = undefined
    }
    let manifest: ToolManifest
    if (error === undefined) {
      const normalized = normalizeToolManifest(raw, { id })
      if (normalized.ok) {
        manifest = {
          ...normalized.manifest,
          // 保留落盘状态（normalize 会把 status 重置为 draft）
          status: (raw as { status?: unknown } | undefined)?.status === 'verified'
            || (raw as { status?: unknown } | undefined)?.status === 'invalid'
            ? (raw as { status: ToolStatus }).status
            : 'draft',
          lastVerifiedAt: typeof (raw as { lastVerifiedAt?: unknown } | undefined)?.lastVerifiedAt === 'number'
            ? (raw as { lastVerifiedAt: number }).lastVerifiedAt
            : 0,
          ...(typeof (raw as { lastError?: unknown } | undefined)?.lastError === 'string'
            ? { lastError: (raw as { lastError: string }).lastError }
            : {}),
        }
      } else {
        error = normalized.error
        manifest = this.fallbackManifest(id, error)
      }
    } else {
      manifest = this.fallbackManifest(id, error)
    }
    const scriptName = scriptNameFromCommand(manifest.command)
    let script = ''
    let readme = ''
    try {
      script = await readFile(join(dir, scriptName), 'utf8')
    } catch { /* 脚本缺失/自定义命令：详情里留空 */ }
    try {
      readme = await readFile(join(dir, 'README.md'), 'utf8')
    } catch { /* 可选 */ }
    return { manifest, dir, scriptName, script, readme, rawManifest: manifestText, ...(error === undefined ? {} : { error }) }
  }

  private fallbackManifest(id: string, error: string): ToolManifest {
    return {
      schemaVersion: 1,
      id,
      name: id,
      description: '',
      source: 'custom',
      command: [],
      parameters: { type: 'object', properties: {}, additionalProperties: true },
      risk: 'read',
      timeoutMs: 30_000,
      status: 'invalid',
      lastVerifiedAt: 0,
      lastError: error,
    }
  }

  /** 保存/覆盖一个工具（manifest + 脚本 + 可选 README）。保存后状态重置为 draft。 */
  async save(input: ToolSaveInput): Promise<{ manifest: ToolManifest; dir: string }> {
    const manifestInput = input.manifest
    if (manifestInput === undefined) throw new Error('manifest is required')
    const manifestId = asRecord(typeof manifestInput === 'string' ? undefined : manifestInput)?.id
    const rawId = input.id !== undefined
      ? input.id
      : (typeof manifestId === 'string' ? manifestId : undefined)
    const normalized = normalizeToolManifest(manifestInput, rawId === undefined ? {} : { id: rawId })
    if (!normalized.ok) throw new Error(normalized.error)
    const manifest = normalized.manifest
    const dir = this.toolDir(manifest.id)
    const root = resolve(this.toolsRoot())
    const rel = relative(root, resolve(dir))
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('invalid tool id')
    await mkdir(dir, { recursive: true })
    if (input.script !== undefined) {
      const scriptName = input.scriptName !== undefined ? input.scriptName : scriptNameFromCommand(manifest.command)
      const safe = safeScriptPath(dir, scriptName)
      if (!safe.ok) throw new Error(safe.error)
      await mkdir(dirname(safe.path), { recursive: true })
      await writeTextAtomic(safe.path, String(input.script))
    }
    if (input.readme !== undefined) {
      await writeTextAtomic(join(dir, 'README.md'), String(input.readme))
    }
    await writeTextAtomic(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2))
    return { manifest, dir }
  }

  /** 删除工具目录（不存在时幂等返回 deleted:false）。 */
  async delete(idInput: string): Promise<{ deleted: boolean }> {
    const id = sanitizeToolId(idInput)
    if (id === '') return { deleted: false }
    const dir = this.toolDir(id)
    const root = resolve(this.toolsRoot())
    const rel = relative(root, resolve(dir))
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) throw new Error('invalid tool id')
    let existed = true
    try {
      await stat(dir)
    } catch {
      existed = false
    }
    await rm(dir, { recursive: true, force: true })
    return { deleted: existed }
  }

  /** 计算工具版本指纹：规范化 manifest + 相对路径脚本/数据文件内容。 */
  async fingerprint(idInput: string): Promise<string> {
    const id = sanitizeToolId(idInput)
    const detail = await this.get(id)
    if (detail === undefined) throw new Error(`tool "${id}" not found`)
    const manifest = detail.manifest
    const stable = {
      schemaVersion: manifest.schemaVersion,
      id: manifest.id,
      name: manifest.name,
      description: manifest.description,
      interfaceSummary: manifest.interfaceSummary,
      source: manifest.source,
      command: manifest.command,
      parameters: manifest.parameters,
      risk: manifest.risk,
      timeoutMs: manifest.timeoutMs,
      env: manifest.env,
      workspaces: manifest.workspaces,
    }
    const hash = createHash('sha256')
    hash.update(stableStringify(stable))
    for (const arg of manifest.command.slice(1)) {
      if (arg.startsWith('-') || isAbsolute(arg)) continue
      const normalized = arg.replaceAll('\\', '/')
      if (normalized.includes('..') || normalized.startsWith('/')) continue
      try {
        const content = await readFile(join(detail.dir, normalized))
        hash.update(`\0file:${normalized}\0`)
        hash.update(content)
      } catch { /* 非文件参数 */ }
    }
    return hash.digest('hex')
  }

  /** 运行一次适配器（不做审批/选择校验；调用方必须先过 guard + 审批）。 */
  async run(
    idInput: string,
    args: Record<string, unknown>,
    context: ToolRunContext,
    signal?: AbortSignal,
  ): Promise<ToolRunResult> {
    const detail = await this.get(idInput)
    if (detail === undefined) throw new Error(`tool "${sanitizeToolId(idInput)}" not found`)
    if (detail.error !== undefined) throw new Error(detail.error)
    const manifest = detail.manifest
    if (manifest.command.length === 0) throw new Error(`tool "${manifest.id}" has no command`)
    if (signal?.aborted === true) return { ok: false, error: 'aborted', durationMs: 0 }
    const startedAt = Date.now()
    const input = JSON.stringify({ tool: manifest.id, arguments: args ?? {}, context })
    const timeoutMs = manifest.timeoutMs
    return await new Promise<ToolRunResult>((resolveResult) => {
      let settled = false
      let timedOut = false
      let stdoutSize = 0
      let stderrSize = 0
      let stdoutTruncated = false
      let stderrTruncated = false
      const stdoutChunks: Buffer[] = []
      const stderrChunks: Buffer[] = []
      let timer: ReturnType<typeof setTimeout> | undefined
      const child = spawn(manifest.command[0] as string, manifest.command.slice(1), {
        cwd: detail.dir,
        env: buildToolEnv(manifest),
        shell: false,
        windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'],
      })
      const finish = (result: Omit<ToolRunResult, 'durationMs'>): void => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        resolveResult({ ...result, durationMs: Date.now() - startedAt })
      }
      const onAbort = (): void => {
        try { child.kill() } catch { /* best effort */ }
        finish({ ok: false, error: 'aborted' })
      }
      timer = setTimeout(() => {
        timedOut = true
        try { child.kill() } catch { /* best effort */ }
        finish({ ok: false, error: `tool timed out after ${timeoutMs}ms` })
      }, timeoutMs)
      timer.unref?.()
      if (signal !== undefined) {
        if (signal.aborted) onAbort()
        else signal.addEventListener('abort', onAbort, { once: true })
      }
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutSize += chunk.length
        if (stdoutSize > MAX_STDOUT_BYTES) {
          stdoutTruncated = true
          return
        }
        stdoutChunks.push(chunk)
      })
      child.stderr.on('data', (chunk: Buffer) => {
        stderrSize += chunk.length
        if (stderrSize > MAX_STDERR_BYTES) {
          stderrTruncated = true
          return
        }
        stderrChunks.push(chunk)
      })
      child.on('error', (error: Error) => {
        finish({ ok: false, error: `failed to start tool: ${error.message}` })
      })
      child.stdin.on('error', () => { /* 进程提前退出/超时时的 EPIPE，不影响结果 */ })
      child.on('close', (code: number | null) => {
        if (settled || timedOut) return
        const stderr = trimStderr(Buffer.concat(stderrChunks).toString('utf8'), stderrTruncated)
        if (stdoutTruncated) {
          finish({ ok: false, error: `tool stdout exceeded ${MAX_STDOUT_BYTES} bytes`, ...(stderr === '' ? {} : { stderr }) })
          return
        }
        if (code !== 0) {
          finish({
            ok: false,
            error: truncate(`tool exited with code ${code ?? 'null'}${stderr === '' ? '' : `: ${stderr}`}`, ERROR_DETAIL_MAX),
            ...(stderr === '' ? {} : { stderr }),
          })
          return
        }
        const parsed = parseToolStdout(Buffer.concat(stdoutChunks).toString('utf8'))
        if (!parsed.ok) {
          finish({ ok: false, error: truncate(parsed.error, ERROR_DETAIL_MAX), ...(stderr === '' ? {} : { stderr }) })
          return
        }
        finish({ ok: true, result: parsed.result, ...(stderr === '' ? {} : { stderr }) })
      })
      try {
        child.stdin.end(input, 'utf8')
      } catch {
        // 子进程启动失败会通过 error/close 事件结束。
      }
    })
  }

  /** 验证工具：运行一次适配器，并把 status / lastVerifiedAt / lastError 写回 manifest。 */
  async verify(idInput: string, args: Record<string, unknown> = {}, workspace = ''): Promise<{
    verified: boolean
    result?: unknown
    error?: string
    durationMs: number
  }> {
    const detail = await this.get(idInput)
    if (detail === undefined) throw new Error(`tool "${sanitizeToolId(idInput)}" not found`)
    if (detail.error !== undefined) throw new Error(detail.error)
    const run = await this.run(detail.manifest.id, args, {
      meetingId: 'verify',
      agent: 'verify',
      workspace,
      round: 0,
    })
    const manifest = detail.manifest
    const next: ToolManifest = {
      ...manifest,
      status: run.ok ? 'verified' : 'invalid',
      lastVerifiedAt: run.ok ? Date.now() : manifest.lastVerifiedAt,
      ...(run.ok ? {} : { lastError: truncate(run.error ?? 'verification failed', 1000) }),
    }
    if (run.ok) delete next.lastError
    await writeTextAtomic(join(detail.dir, 'manifest.json'), JSON.stringify(next, null, 2))
    return {
      verified: run.ok,
      ...(run.ok ? { result: run.result } : { error: run.error ?? 'verification failed' }),
      durationMs: run.durationMs,
    }
  }

  /** 本次会议内允许该工具版本（内存级；会议结束/进程重启失效）。 */
  allowForMeeting(meetingId: string, toolId: string, fingerprint: string): void {
    let map = this.meetingApprovals.get(meetingId)
    if (map === undefined) {
      map = new Map()
      this.meetingApprovals.set(meetingId, map)
    }
    map.set(toolId, fingerprint)
  }

  isAllowedForMeeting(meetingId: string, toolId: string, fingerprint: string): boolean {
    return this.meetingApprovals.get(meetingId)?.get(toolId) === fingerprint
  }

  private async loadVersionApprovals(): Promise<Map<string, string[]>> {
    if (this.approvalsLoaded !== undefined) return this.approvalsLoaded
    this.approvalsLoaded = (async () => {
      const map = new Map<string, string[]>()
      try {
        const raw = JSON.parse(await readFile(this.approvalsFile(), 'utf8')) as unknown
        const record = asRecord(raw)
        if (record !== undefined) {
          for (const [id, value] of Object.entries(record)) {
            if (!Array.isArray(value)) continue
            const list = value.filter((item): item is string => typeof item === 'string')
            if (list.length > 0) map.set(id, list)
          }
        }
      } catch { /* 文件不存在/损坏 = 没有持久审批 */ }
      return map
    })()
    return this.approvalsLoaded
  }

  async isVersionApproved(toolId: string, fingerprint: string): Promise<boolean> {
    const map = await this.loadVersionApprovals()
    return (map.get(toolId) ?? []).includes(fingerprint)
  }

  /** 全局允许该工具版本（持久化到 `<DSH_HOME>/roundtable/tool-approvals.json`）。 */
  async approveVersion(toolId: string, fingerprint: string): Promise<void> {
    const map = await this.loadVersionApprovals()
    const previous = map.get(toolId) ?? []
    const next = [fingerprint, ...previous.filter((item) => item !== fingerprint)].slice(0, 20)
    map.set(toolId, next)
    const record: Record<string, string[]> = {}
    for (const [id, list] of map) record[id] = list
    this.approvalsWrite = this.approvalsWrite.then(async () => {
      await mkdir(dirname(this.approvalsFile()), { recursive: true })
      await writeTextAtomic(this.approvalsFile(), JSON.stringify(record, null, 2))
    })
    await this.approvalsWrite
  }
}

function trimStderr(value: string, truncated: boolean): string {
  const trimmed = value.trim()
  const textValue = trimmed === '' ? '' : truncate(trimmed, ERROR_DETAIL_MAX)
  return truncated ? `${textValue}${textValue === '' ? '' : ' '}[stderr truncated]` : textValue
}

/** 创建工具库服务。 */
export function createToolLibrary(options: ToolLibraryOptions = {}): ToolLibrary {
  return new ToolLibrary(options)
}

/** 追加一条工具调用审计（`<meetingDir>/tool-calls.jsonl`）。 */
export async function appendToolCallAudit(
  stateRoot: string,
  meetingId: string,
  entry: ToolCallAuditEntry,
): Promise<void> {
  await withMeetingLock(`tool-calls:${stateRoot}:${meetingId}`, async () => {
    const dir = meetingDirOf(stateRoot, meetingId)
    await mkdir(dir, { recursive: true })
    const record: ToolCallAuditEntry = {
      ...entry,
      ...(entry.error === undefined || entry.error === '' ? {} : { error: truncate(entry.error, 500) }),
    }
    await appendFile(join(dir, 'tool-calls.jsonl'), JSON.stringify(record) + '\n', 'utf8')
  })
}
