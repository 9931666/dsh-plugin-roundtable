/**
 * M6 知识库索引提醒（v2 §2.9）：
 * - 识别 AI-INDEX.md / INDEX.md / index.json；
 * - 整理模板可复制且与 docs/KB-INDEX-TEMPLATE.md 一致；
 * - 草稿只由插件扫描生成（无 LLM），含相对路径/大小/行数/首个标题；
 * - 未确认不写盘；确认后只新增/覆盖 AI-INDEX.md，其他文件不动；
 * - RPC roundtable/kb.indexDraft 已登记并支持设置卡（kbPath）与会议（meetingId）入口；
 * - 设置卡与知识库面板都接入提醒组件。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  buildKbIndexDraft,
  detectKbIndex,
  generateKbIndexDraft,
  hasKbIndex,
} from '../src/kb-index.ts'
import { KB_INDEX_FILE_NAMES, KB_INDEX_TEMPLATE } from '../src/kb-index-template.ts'
import { ENDPOINT_INDEX } from '../src/rpc-endpoints.ts'
import { registerRpc } from '../src/rpc.ts'
import { stateRootOf, writeMeeting } from '../src/state.ts'

async function putFile(root, relativePath, content, encoding = 'utf8') {
  const full = join(root, relativePath)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, content, encoding)
  return full
}

async function listFiles(root, prefix = '') {
  const out = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const relativePath = prefix === '' ? entry.name : `${prefix}/${entry.name}`
    if (entry.isDirectory()) out.push(...await listFiles(join(root, entry.name), relativePath))
    else out.push(relativePath)
  }
  return out.sort()
}

const BASE_MEETING = {
  schemaVersion: 3,
  id: 'kb-index-m6',
  name: '索引测试',
  goal: 'g',
  mode: 'orchestrated',
  captainSessionId: 'cap',
  charter: '',
  nodes: [],
  edges: [],
  decisions: [],
  budget: { maxRounds: 6, maxTokens: 120_000, usedRounds: 0, usedTokens: 0 },
  round: 0,
  status: 'active',
  createdAt: 1,
  updatedAt: 1,
}

test('模板与 docs/KB-INDEX-TEMPLATE.md 逐字一致；索引文件名约定固定', async () => {
  assert.deepEqual([...KB_INDEX_FILE_NAMES], ['AI-INDEX.md', 'INDEX.md', 'index.json'])
  const doc = await readFile(new URL('../docs/KB-INDEX-TEMPLATE.md', import.meta.url), 'utf8')
  assert.equal(doc.replace(/\r\n/g, '\n'), KB_INDEX_TEMPLATE.replace(/\r\n/g, '\n'))
  for (const needle of ['用途', '标签', '建议读取顺序', '最后更新时间', '信任说明', 'AI-INDEX.md']) {
    assert.ok(KB_INDEX_TEMPLATE.includes(needle), `模板缺少字段：${needle}`)
  }
})

test('detectKbIndex：三个候选名任一存在即视为已整理；缺失目录按无索引', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m6-index-'))
  try {
    const kb = join(workspace, 'kb')
    await mkdir(kb, { recursive: true })
    assert.equal(await hasKbIndex(kb, workspace), false)
    assert.deepEqual((await detectKbIndex(kb, workspace)).existing, [])

    await putFile(kb, 'INDEX.md', '# Index\n')
    assert.equal(await hasKbIndex(kb, workspace), true)
    assert.deepEqual((await detectKbIndex(kb, workspace)).existing, ['INDEX.md'])

    await putFile(kb, 'AI-INDEX.md', '# AI Index\n')
    assert.deepEqual((await detectKbIndex(kb, workspace)).existing, ['AI-INDEX.md', 'INDEX.md'])

    const other = join(workspace, 'only-json')
    await putFile(other, 'index.json', '{}\n')
    assert.equal(await hasKbIndex('only-json', workspace), true, '相对工作区的路径也应识别')
    assert.equal(await hasKbIndex(join(workspace, 'missing'), workspace), false)
    assert.equal(await hasKbIndex('', workspace), false)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('草稿扫描：含相对路径/大小/行数/首个标题；二进制不读内容；已有索引提示但不列出自身', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m6-draft-'))
  try {
    const kb = join(workspace, 'kb')
    await putFile(kb, 'a.md', '# Title A\nsecond line\n')
    await putFile(kb, 'sub/b.txt', 'plain text\nmore')
    await putFile(kb, 'sub/deep/c.md', '# Deep | Pipe\nbody\n')
    await putFile(kb, 'bin.dat', Buffer.from([0, 1, 2, 3, 4]))
    await putFile(kb, 'INDEX.md', '# Existing index\n')

    const draft = await buildKbIndexDraft(kb, workspace)
    assert.equal(draft.fileCount, 4, '根级 INDEX.md 不应列进草稿')
    assert.equal(draft.truncated, false)
    assert.deepEqual(draft.existing, ['INDEX.md'])
    assert.ok(draft.content.startsWith('# AI-INDEX（知识库索引草稿）'))
    assert.ok(draft.content.includes('不调用 LLM'))
    assert.ok(draft.content.includes('已有索引：INDEX.md'))
    assert.ok(draft.content.includes('| a.md | 22 | 2 | Title A |'), '应含相对路径/大小/行数/首个标题')
    assert.ok(draft.content.includes('| sub/b.txt | 15 | 2 | — |'))
    assert.ok(draft.content.includes('| bin.dat | 5 | 0 | （二进制文件） |'))
    assert.ok(draft.content.includes('| sub/deep/c.md | 19 | 2 | Deep \\| Pipe |'), '标题里的 | 必须转义')
    assert.ok(!draft.content.includes('| INDEX.md |'), '已有索引文件不应列入文件清单')
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('generateKbIndexDraft：未确认不写盘；确认后只新增/覆盖 AI-INDEX.md，其他文件原样', async () => {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m6-write-'))
  try {
    const kb = join(workspace, 'kb')
    await putFile(kb, 'a.md', '# A\nbody\n')
    await putFile(kb, 'notes.md', 'keep me\n')
    await putFile(kb, 'INDEX.md', '# Existing index\n')
    const before = await listFiles(kb)
    const notesBefore = await readFile(join(kb, 'notes.md'), 'utf8')
    const indexBefore = await readFile(join(kb, 'INDEX.md'), 'utf8')

    const preview = await generateKbIndexDraft(kb, workspace, { confirm: false })
    assert.equal(preview.written, false)
    assert.equal(preview.indexFile, 'AI-INDEX.md')
    assert.equal(preview.indexPath, join(await realpathOrSelf(kb), 'AI-INDEX.md'))
    assert.equal(existsSync(join(kb, 'AI-INDEX.md')), false, '未确认不能写盘')
    assert.equal(preview.content.includes('| notes.md |'), true)

    const written = await generateKbIndexDraft(kb, workspace, { confirm: true })
    assert.equal(written.written, true)
    assert.equal(existsSync(join(kb, 'AI-INDEX.md')), true)
    const after = await listFiles(kb)
    assert.deepEqual(after, [...before, 'AI-INDEX.md'].sort(), '只允许新增 AI-INDEX.md')
    assert.equal(await readFile(join(kb, 'notes.md'), 'utf8'), notesBefore, '其他资料不得改动')
    assert.equal(await readFile(join(kb, 'INDEX.md'), 'utf8'), indexBefore, '已有 INDEX.md 不得改动')
    const saved = await readFile(join(kb, 'AI-INDEX.md'), 'utf8')
    assert.ok(saved.includes('| a.md |'))
    assert.ok(saved.includes('| notes.md |'))
    assert.equal(await hasKbIndex(kb, workspace), true)

    // 重新生成：只覆盖 AI-INDEX.md，新增文件会出现在新草稿里。
    await putFile(kb, 'new.md', '# New\n')
    const regenerated = await generateKbIndexDraft(kb, workspace, { confirm: true })
    assert.equal(regenerated.written, true)
    const again = await readFile(join(kb, 'AI-INDEX.md'), 'utf8')
    assert.ok(again.includes('| new.md |'))
    assert.equal(await readFile(join(kb, 'notes.md'), 'utf8'), notesBefore)
    assert.equal(await readFile(join(kb, 'INDEX.md'), 'utf8'), indexBefore)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

async function realpathOrSelf(path) {
  try {
    const { realpath } = await import('node:fs/promises')
    return await realpath(path)
  } catch {
    return path
  }
}

test('kb.indexDraft 已登记为不强制 active 的写入端点，设置卡与会议两种入口都可用', async () => {
  const spec = ENDPOINT_INDEX.get('roundtable/kb.indexDraft')
  assert.ok(spec !== undefined, 'rpc-endpoints 未登记 kb.indexDraft')
  assert.equal(spec.kind, 'meeting-write')
  assert.equal(spec.requireActive, false, '设置卡阶段会议尚未创建，不能强制 active')

  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m6-rpc-'))
  try {
    const kb = join(workspace, 'kb')
    await putFile(kb, 'a.md', '# A\n')
    const dispatch = registerRpc(
      { logger: { warn() {} }, get() { return undefined }, inject() {} },
      { stateDir: '.roundtable' },
    )
    // 设置卡入口：只有 kbPath + workspace。
    const preview = await dispatch('roundtable/kb.indexDraft', { kbPath: kb, workspace, confirm: false })
    assert.equal(preview.ok, true, JSON.stringify(preview))
    assert.equal(preview.value.written, false)
    assert.equal(preview.value.index_file, 'AI-INDEX.md')
    assert.equal(existsSync(join(kb, 'AI-INDEX.md')), false)
    assert.equal(preview.value.file_count, 1)

    // 会议入口：按 meetingId 读取会议 kbPath。
    const stateRoot = stateRootOf(workspace, '.roundtable')
    await writeMeeting(stateRoot, { ...BASE_MEETING, kbPath: kb })
    const throughMeeting = await dispatch('roundtable/kb.indexDraft', {
      meetingId: BASE_MEETING.id,
      workspace,
      confirm: true,
    })
    assert.equal(throughMeeting.ok, true, JSON.stringify(throughMeeting))
    assert.equal(throughMeeting.value.written, true)
    assert.equal(existsSync(join(kb, 'AI-INDEX.md')), true)

    const missing = await dispatch('roundtable/kb.indexDraft', { meetingId: 'nope', workspace })
    assert.equal(missing.ok, false)
    const unnamed = await dispatch('roundtable/kb.indexDraft', {})
    assert.equal(unnamed.ok, false)
  } finally {
    await rm(workspace, { recursive: true, force: true })
  }
})

test('客户端接入：设置卡与知识库面板渲染提醒；组件先预览确认再写入', async () => {
  const reminder = await readFile(new URL('../src/client/KbIndexReminder.tsx', import.meta.url), 'utf8')
  assert.ok(reminder.includes("'roundtable/kb.indexDraft'"))
  assert.ok(reminder.includes('confirm: false'), '必须先用 confirm=false 取预览')
  assert.ok(reminder.includes('confirm: true'), '用户确认后才 confirm=true 写入')
  assert.ok(reminder.includes('KB_INDEX_TEMPLATE'), '复制模板复用同一份模板')
  assert.ok(reminder.includes('kbIndexRegenArm'), '已有索引时进入重新生成二次确认')

  const setup = await readFile(new URL('../src/client/SetupCard.tsx', import.meta.url), 'utf8')
  assert.ok(setup.includes("import { KbIndexReminder } from './KbIndexReminder.tsx'"))
  assert.ok(setup.includes('kbReminder && pendingPlan !== null'), '设置卡提醒受 kbReminder 开关控制')
  assert.ok(setup.includes('kbHasIndex={false}'), '设置卡在 kbHasIndex=false 时显示提醒')

  const view = await readFile(new URL('../src/client/RoundTableView.tsx', import.meta.url), 'utf8')
  assert.ok(view.includes("import { KbIndexReminder } from './KbIndexReminder.tsx'"))
  assert.ok(view.includes('KB_INDEX_FILE_NAMES'), '知识库面板按一级目录识别索引文件')
  assert.ok(view.includes('meeting.kbReminder !== false'), '知识库面板提醒受 kbReminder 开关控制')
  assert.ok(view.includes('data-rt-panel="kb"') && view.includes('<KbIndexReminder'), '右栏知识库面板已渲染提醒组件')

  const snapshot = await readFile(new URL('../src/snapshot.ts', import.meta.url), 'utf8')
  assert.ok(snapshot.includes('kbReminder: meeting.advanced?.kbReminder !== false'), '快照需携带知识库提醒开关')
})
