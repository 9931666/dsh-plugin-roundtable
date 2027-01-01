/**
 * 提示词资产（rc.21 M4，v2 §2.5.2）。
 *
 * 官方：插件包内 `prompts/official/manifest.json` + `*.md`，只读，随版本发布。
 * 用户：`<DSH_HOME>/roundtable/prompts/user/manifest.json` + `*.md`。
 *
 * 用户修改官方片段时，**首次自动**把官方元数据与正文复制到用户目录；之后
 * 以用户副本为准。官方文件永不被改写。恢复初始 = 删除用户副本，重新回落到
 * 官方条目。自定义片段可直接新增/删除。
 *
 * @module dsh-plugin-roundtable/prompt-assets
 */

import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, stat } from 'node:fs/promises'
import { dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { dshHomeDir } from './preferences.ts'
import { buildPromptSnapshot, composePromptPreview, type PromptSelection } from './prompt-compose.ts'
import { writeTextAtomic } from './state.ts'
import type { MeetingMode, PromptSnapshot } from './types.ts'

export type PromptCategory = 'persona' | 'charter' | 'redteam'
export type PromptSource = 'official' | 'user'

export interface PromptFragmentMeta {
  id: string
  name: string
  description: string
  category: PromptCategory
  defaultOn: boolean
  locked: boolean
  /** all / redteam / 某个专家 key */
  appliesTo: string
  order: number
  file: string
}

export interface PromptFragment extends PromptFragmentMeta {
  source: PromptSource
  text: string
  /** 是否覆盖了同名官方片段（用户副本存在）。 */
  hasUserCopy?: boolean
}

export interface PromptSaveInput {
  id?: string
  name?: string
  description?: string
  category?: unknown
  defaultOn?: unknown
  appliesTo?: unknown
  order?: unknown
  /** 正文（兼容 `text` 别名）。 */
  body?: string
  text?: string
}

export interface PromptAssetServiceOptions {
  homeDir?: string
  /** 测试用：覆盖官方目录。 */
  officialRoot?: string
  /** 测试用：覆盖用户目录。 */
  userRoot?: string
  now?: () => number
}

export interface PromptAssetService {
  list(): Promise<PromptFragment[]>
  preview(selection: PromptSelection, options?: { mode?: MeetingMode; expertKey?: string }): Promise<string>
  freeze(selection: PromptSelection, options: { mode: MeetingMode }): Promise<PromptSnapshot>
  save(input: PromptSaveInput): Promise<PromptFragment>
  restore(id: string): Promise<{ restored: boolean }>
  delete(id: string): Promise<{ deleted: boolean }>
}

const MAX_TEXT = 8000
const MAX_DESCRIPTION = 500

export function sanitizePromptId(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().toLowerCase() : ''
  return raw.replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64)
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function text(value: unknown, max = MAX_TEXT): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function categoryOf(value: unknown, fallback: PromptCategory = 'persona'): PromptCategory {
  return value === 'persona' || value === 'charter' || value === 'redteam' ? value : fallback
}

function safeRelativeFile(root: string, file: unknown, id: string): string | undefined {
  const raw = typeof file === 'string' && file.trim() !== '' ? file.trim().replaceAll('\\', '/') : `${id}.md`
  if (isAbsolute(raw) || raw.startsWith('/') || /^[a-zA-Z]:/.test(raw) || raw.split('/').includes('..')) return undefined
  const full = resolve(root, raw)
  const rel = relative(resolve(root), full)
  if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) return undefined
  return rel.replaceAll('\\', '/')
}

function normalizeMeta(
  raw: Record<string, unknown>,
  fallbackId: string,
  root: string,
): PromptFragmentMeta | undefined {
  const id = sanitizePromptId(raw.id ?? fallbackId)
  if (id === '') return undefined
  const category = categoryOf(raw.category)
  const file = safeRelativeFile(root, raw.file, id)
  if (file === undefined) return undefined
  const orderValue = typeof raw.order === 'number' && Number.isFinite(raw.order) ? Math.trunc(raw.order) : 0
  const appliesTo = text(raw.appliesTo, 128)
  return {
    id,
    name: text(raw.name, 120) || id,
    description: text(raw.description, MAX_DESCRIPTION),
    category,
    defaultOn: raw.defaultOn === true,
    locked: raw.locked === true,
    appliesTo: appliesTo === '' ? (category === 'redteam' ? 'redteam' : 'all') : appliesTo,
    order: orderValue,
    file,
  }
}

function officialRootDefault(): string {
  return resolve(dirname(fileURLToPath(import.meta.url)), '..', 'prompts', 'official')
}

function userRootDefault(homeDir?: string): string {
  return join(homeDir ?? dshHomeDir(), 'roundtable', 'prompts', 'user')
}

/** 默认用户目录（设置页/诊断用）。 */
export function promptUserRoot(homeDir?: string): string {
  return userRootDefault(homeDir)
}

export function createPromptAssetService(options: PromptAssetServiceOptions = {}): PromptAssetService {
  const officialRoot = resolve(options.officialRoot ?? officialRootDefault())
  const userRoot = resolve(options.userRoot ?? userRootDefault(options.homeDir))
  const now = options.now ?? (() => Date.now())

  async function readMetaEntries(root: string): Promise<Array<{ meta: PromptFragmentMeta; text: string }>> {
    let raw: unknown
    try {
      raw = JSON.parse(await readFile(join(root, 'manifest.json'), 'utf8'))
    } catch {
      return []
    }
    const record = asRecord(raw)
    const entries = Array.isArray(record?.fragments) ? record.fragments : []
    const out: Array<{ meta: PromptFragmentMeta; text: string }> = []
    const seen = new Set<string>()
    for (const entry of entries) {
      const item = asRecord(entry)
      if (item === undefined) continue
      const meta = normalizeMeta(item, '', root)
      if (meta === undefined || seen.has(meta.id)) continue
      seen.add(meta.id)
      let body = ''
      const full = safeRelativeFile(root, meta.file, meta.id)
      if (full !== undefined) {
        try {
          body = await readFile(resolve(root, full), 'utf8')
        } catch {
          // 正文缺失仍保留卡片，方便用户重新保存/恢复。
        }
      }
      out.push({ meta, text: body.slice(0, MAX_TEXT) })
    }
    return out
  }

  async function userEntriesRaw(): Promise<Array<{ meta: PromptFragmentMeta; text: string }>> {
    return readMetaEntries(userRoot)
  }

  async function writeManifest(entries: readonly PromptFragmentMeta[]): Promise<void> {
    await mkdir(userRoot, { recursive: true })
    const manifest = {
      schemaVersion: 1,
      fragments: entries.map((meta) => ({
        id: meta.id,
        name: meta.name,
        description: meta.description,
        category: meta.category,
        defaultOn: meta.defaultOn,
        locked: meta.locked,
        appliesTo: meta.appliesTo,
        order: meta.order,
        file: meta.file,
      })),
    }
    await writeTextAtomic(join(userRoot, 'manifest.json'), JSON.stringify(manifest, null, 2))
  }

  async function removeUserFile(file: string): Promise<void> {
    const safe = safeRelativeFile(userRoot, file, '')
    if (safe === undefined) return
    await rm(resolve(userRoot, safe), { force: true })
  }

  let queue: Promise<unknown> = Promise.resolve()
  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const next = queue.then(task, task)
    queue = next.then(() => undefined, () => undefined)
    return next
  }

  async function listUnlocked(): Promise<PromptFragment[]> {
    const official = await readMetaEntries(officialRoot)
    const user = await readMetaEntries(userRoot)
    const officialIds = new Set(official.map((entry) => entry.meta.id))
    const userById = new Map(user.map((entry) => [entry.meta.id, entry]))
    const out: PromptFragment[] = []
    for (const entry of official) {
      const copy = userById.get(entry.meta.id)
      const chosen = copy ?? entry
      out.push({
        ...chosen.meta,
        source: copy === undefined ? 'official' : 'user',
        text: chosen.text,
        ...(copy === undefined ? {} : { hasUserCopy: true }),
      })
      userById.delete(entry.meta.id)
    }
    for (const entry of userById.values()) {
      out.push({
        ...entry.meta,
        source: 'user',
        text: entry.text,
        ...(officialIds.has(entry.meta.id) ? { hasUserCopy: true } : {}),
      })
    }
    return out.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
  }

  const service: PromptAssetService = {
    async list() {
      await queue.catch(() => undefined)
      return listUnlocked()
    },

    async preview(selection, previewOptions = {}) {
      const fragments = await service.list()
      const snapshot = buildPromptSnapshot({
        selection,
        fragments,
        mode: previewOptions.mode ?? 'orchestrated',
        now: now(),
      })
      return composePromptPreview(snapshot, previewOptions.expertKey)
    },

    async freeze(selection, freezeOptions) {
      const fragments = await service.list()
      return buildPromptSnapshot({ selection, fragments, mode: freezeOptions.mode, now: now() })
    },

    async save(input) {
      return enqueue(async () => {
        const official = await readMetaEntries(officialRoot)
        const officialById = new Map(official.map((entry) => [entry.meta.id, entry]))
        const user = await userEntriesRaw()
        const userById = new Map(user.map((entry) => [entry.meta.id, entry]))
        const requestedId = input.id === undefined || input.id === '' ? undefined : input.id
        let id: string
        if (requestedId !== undefined) {
          id = sanitizePromptId(requestedId)
          if (id === '') throw new Error('invalid prompt id')
        } else {
          const fromName = sanitizePromptId(input.name)
          id = fromName === '' ? `fragment-${randomUUID().slice(0, 8)}` : fromName
          while (officialById.has(id) || userById.has(id)) id = `${id.replace(/-[a-z0-9]{4}$/, '')}-${randomUUID().slice(0, 4)}`
        }
        const existing = userById.get(id) ?? officialById.get(id)
        const base = existing?.meta
        if (base?.locked === true) throw new Error(`prompt "${id}" is locked`)
        const name = text(input.name, 120) || base?.name || id
        const description = input.description === undefined
          ? (base?.description ?? '')
          : text(input.description, MAX_DESCRIPTION)
        const category = categoryOf(input.category ?? base?.category, base?.category ?? 'persona')
        const defaultOn = typeof input.defaultOn === 'boolean' ? input.defaultOn : (base?.defaultOn ?? false)
        const appliesToRaw = input.appliesTo === undefined ? base?.appliesTo : text(input.appliesTo, 128)
        const appliesTo = appliesToRaw === undefined || appliesToRaw === ''
          ? (category === 'redteam' ? 'redteam' : 'all')
          : appliesToRaw
        const order = typeof input.order === 'number' && Number.isFinite(input.order)
          ? Math.trunc(input.order)
          : (base?.order ?? 100)
        const body = input.body !== undefined
          ? String(input.body).slice(0, MAX_TEXT)
          : input.text !== undefined
            ? String(input.text).slice(0, MAX_TEXT)
            : (existing?.text ?? '')
        const meta: PromptFragmentMeta = {
          id,
          name,
          description,
          category,
          defaultOn,
          locked: base?.locked ?? false,
          appliesTo,
          order,
          file: `${id}.md`,
        }
        await mkdir(userRoot, { recursive: true })
        await writeTextAtomic(join(userRoot, meta.file), body)
        const nextEntries: PromptFragmentMeta[] = []
        let replaced = false
        for (const entry of user) {
          if (entry.meta.id === id) {
            nextEntries.push(meta)
            replaced = true
          } else {
            nextEntries.push(entry.meta)
          }
        }
        if (!replaced) nextEntries.push(meta)
        await writeManifest(nextEntries)
        return {
          ...meta,
          source: 'user' as const,
          text: body,
          ...(officialById.has(id) ? { hasUserCopy: true } : {}),
        }
      })
    },

    async restore(idInput) {
      return enqueue(async () => {
        const id = sanitizePromptId(idInput)
        if (id === '') return { restored: false }
        const user = await userEntriesRaw()
        const existing = user.find((entry) => entry.meta.id === id)
        if (existing === undefined) return { restored: false }
        await removeUserFile(existing.meta.file)
        await writeManifest(user.filter((entry) => entry.meta.id !== id).map((entry) => entry.meta))
        return { restored: true }
      })
    },

    async delete(idInput) {
      return enqueue(async () => {
        const id = sanitizePromptId(idInput)
        if (id === '') return { deleted: false }
        const user = await userEntriesRaw()
        const existing = user.find((entry) => entry.meta.id === id)
        if (existing === undefined) return { deleted: false }
        await removeUserFile(existing.meta.file)
        await writeManifest(user.filter((entry) => entry.meta.id !== id).map((entry) => entry.meta))
        return { deleted: true }
      })
    },
  }
  return service
}

/** 删除用户副本后，确认官方文件仍在（测试/诊断辅助）。 */
export async function promptOfficialExists(officialRoot: string, id: string): Promise<boolean> {
  try {
    const info = await stat(join(officialRoot, 'manifest.json'))
    if (!info.isFile()) return false
    const raw = JSON.parse(await readFile(join(officialRoot, 'manifest.json'), 'utf8')) as { fragments?: Array<{ id?: string }> }
    return Array.isArray(raw.fragments) && raw.fragments.some((entry) => entry.id === id)
  } catch {
    return false
  }
}
