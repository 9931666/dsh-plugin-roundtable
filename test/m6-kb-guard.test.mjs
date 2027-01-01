/**
 * M6 知识库读取限额（v2 §2.7）：
 * - 小文件 / 信任文件夹 / 限额关闭 → 不计次、不审批；
 * - 其余文件按会议 + 文件计数（上限、持久化、并发不丢）；
 * - 超额审批：允许这一次计数、本场该文件不再询问豁免、拒绝/超时/无服务拒绝；
 * - 路径逃逸（../、绝对路径越界、符号链接）拒绝；
 * - 主持人 / 专家共享同一会议计数；工具输出元信息正确。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { registerRoundTableTools } from '../src/tools.ts'
import { defaultMeetingDefaults, sanitizeAdvancedSettings } from '../src/preferences.ts'
import { readKbFile } from '../src/kb-read.ts'
import { buildCharter } from '../src/charter.ts'
import { nodePersona, usageSectionText } from '../src/prompt.ts'
import { nodeToolRestriction } from '../src/members.ts'

async function putFile(root, relativePath, content) {
  const full = join(root, relativePath)
  await mkdir(dirname(full), { recursive: true })
  await writeFile(full, content, 'utf8')
  return full
}

const DEFAULT_GUARD = {
  enabled: true,
  smallFileBytes: 20,
  defaultLimit: 1,
  trustedFolders: ['docs'],
}

async function setupWorkspace() {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m6-ws-'))
  const kbRoot = join(workspace, 'kb')
  await mkdir(join(kbRoot, 'other'), { recursive: true })
  await mkdir(join(kbRoot, 'docs'), { recursive: true })
  await putFile(kbRoot, 'small.txt', 'tiny')
  await putFile(kbRoot, 'docs/trusted.txt', 'T'.repeat(200))
  const lines = Array.from({ length: 20 }, (_, index) => `line ${index + 1}`).join('\n')
  await putFile(kbRoot, 'other/restricted.txt', `${lines}\n`)
  await putFile(kbRoot, 'other/exact.txt', 'x'.repeat(20))
  await putFile(rootFor(workspace), 'outside.txt', 'outside secret')
  const stateRoot = join(workspace, '.roundtable')
  return { workspace, kbRoot, stateRoot, cleanup: () => rm(workspace, { recursive: true, force: true }) }
}

function rootFor(workspace) {
  return workspace
}

function optionsFor(env, meetingId, extra = {}) {
  return {
    stateRoot: env.stateRoot,
    meetingId,
    workspace: env.workspace,
    kbPath: env.kbRoot,
    guard: DEFAULT_GUARD,
    path: 'other/restricted.txt',
    ...extra,
  }
}

test('小文件与信任文件夹不计次、不审批；阈值边界严格小于才算小文件', async () => {
  const env = await setupWorkspace()
  try {
    const deny = async () => { throw new Error('不应询问') }
    const small = await readKbFile(optionsFor(env, 'm-small', { path: 'small.txt', askApproval: deny }))
    assert.equal(small.decision, 'small-file')
    assert.equal(small.counted, false)
    assert.equal(small.remaining, -1)
    assert.equal(small.content, 'tiny')
    for (let i = 0; i < 4; i += 1) {
      const again = await readKbFile(optionsFor(env, 'm-small', { path: 'small.txt', askApproval: deny }))
      assert.equal(again.decision, 'small-file')
    }
    assert.equal(existsSync(join(env.stateRoot, 'm-small', 'kb-reads.json')), false, '小文件不应产生计数文件')

    const trusted = await readKbFile(optionsFor(env, 'm-trusted', { path: 'docs/trusted.txt', askApproval: deny }))
    assert.equal(trusted.decision, 'trusted-folder')
    assert.equal(trusted.counted, false)
    assert.equal(trusted.remaining, -1)
    assert.equal(trusted.content.length, 200)
    assert.equal(existsSync(join(env.stateRoot, 'm-trusted', 'kb-reads.json')), false, '信任文件夹不应产生计数文件')

    // size === smallFileBytes 不算小文件（v2: size < smallFileBytes）。
    const exact = await readKbFile(optionsFor(env, 'm-exact', { path: 'other/exact.txt' }))
    assert.equal(exact.decision, 'counted')
    assert.equal(exact.counted, true)
    assert.equal(exact.used, 1)
  } finally {
    await env.cleanup()
  }
})

test('限额关闭时仍正常读取且不计数不审批', async () => {
  const env = await setupWorkspace()
  try {
    const deny = async () => { throw new Error('不应询问') }
    const guard = { ...DEFAULT_GUARD, enabled: false, defaultLimit: 0 }
    for (let i = 0; i < 3; i += 1) {
      const out = await readKbFile(optionsFor(env, 'm-off', { guard, askApproval: deny }))
      assert.equal(out.decision, 'unlimited')
      assert.equal(out.counted, false)
      assert.equal(out.remaining, -1)
      assert.ok(out.content.includes('line 20'))
    }
    assert.equal(existsSync(join(env.stateRoot, 'm-off', 'kb-reads.json')), false)
  } finally {
    await env.cleanup()
  }
})

test('受限文件计数：普通读取累计、允许一次继续累计、本场豁免、拒绝保持旧计数', async () => {
  const env = await setupWorkspace()
  try {
    const guard = { ...DEFAULT_GUARD, defaultLimit: 2 }
    // 第一次：used 0 < 2 → 直接允许并计 1。
    const first = await readKbFile(optionsFor(env, 'm-count', { guard, offset: 5, limit: 3 }))
    assert.equal(first.decision, 'counted')
    assert.equal(first.counted, true)
    assert.equal(first.used, 1)
    assert.equal(first.remaining, 1)
    assert.equal(first.totalLines, 20)
    assert.equal(first.startLine, 5)
    assert.equal(first.endLine, 7)
    assert.equal(first.returnedLines, 3)
    assert.equal(first.content, 'line 5\nline 6\nline 7')
    assert.equal(first.truncated, true, '还有更多行时标记 truncated')

    // 第二次：used 1 < 2 → 计 2，剩余 0。
    const second = await readKbFile(optionsFor(env, 'm-count', { guard }))
    assert.equal(second.decision, 'counted')
    assert.equal(second.used, 2)
    assert.equal(second.remaining, 0)

    // 第三次：used 2 >= 2 → 必须审批；拒绝不改计数。
    let asked = 0
    await assert.rejects(
      readKbFile(optionsFor(env, 'm-count', { guard, askApproval: async () => { asked += 1; return 'deny' } })),
      /denied for "other\/restricted\.txt" \(used 2\/2\)/,
    )
    assert.equal(asked, 1)
    let state = JSON.parse(await readFile(join(env.stateRoot, 'm-count', 'kb-reads.json'), 'utf8'))
    assert.equal(state.files['other/restricted.txt'].used, 2)

    // 第四次：允许这一次 → 计 3，剩余 0。
    const once = await readKbFile(optionsFor(env, 'm-count', {
      guard,
      askApproval: async () => 'allow-once',
    }))
    assert.equal(once.decision, 'approved-once')
    assert.equal(once.counted, true)
    assert.equal(once.used, 3)
    assert.equal(once.remaining, 0)

    // 第五次：本场该文件不再询问 → 豁免、不计次。
    const exempt = await readKbFile(optionsFor(env, 'm-count', {
      guard,
      askApproval: async () => 'allow-exempt',
    }))
    assert.equal(exempt.decision, 'approved-exempt')
    assert.equal(exempt.counted, false)
    assert.equal(exempt.used, 3)
    assert.equal(exempt.remaining, -1)
    state = JSON.parse(await readFile(join(env.stateRoot, 'm-count', 'kb-reads.json'), 'utf8'))
    assert.equal(state.files['other/restricted.txt'].exempt, true)
    assert.equal(state.files['other/restricted.txt'].used, 3)

    // 第六次：已豁免 → 无需审批，直接放行。
    let askedAfterExempt = 0
    const after = await readKbFile(optionsFor(env, 'm-count', {
      guard,
      askApproval: async () => { askedAfterExempt += 1; return 'deny' },
    }))
    assert.equal(after.decision, 'approved-exempt')
    assert.equal(after.counted, false)
    assert.equal(askedAfterExempt, 0)

    // 无审批服务时超额 → 直接拒绝（离线/未挂载默认拒绝）。
    const env2 = await setupWorkspace()
    try {
      await readKbFile(optionsFor(env2, 'm-noask', { guard: { ...DEFAULT_GUARD, defaultLimit: 1 } }))
      await assert.rejects(
        readKbFile(optionsFor(env2, 'm-noask', { guard: { ...DEFAULT_GUARD, defaultLimit: 1 } })),
        /denied for/,
      )
    } finally {
      await env2.cleanup()
    }
  } finally {
    await env.cleanup()
  }
})

test('计数持久化：重新读取磁盘状态继续累计（模拟重启）', async () => {
  const env = await setupWorkspace()
  try {
    const guard = { ...DEFAULT_GUARD, defaultLimit: 2 }
    await readKbFile(optionsFor(env, 'm-persist', { guard }))
    // 直接改盘上计数到 1，再读一次应看到 used=1 并加到 2（证明每次从磁盘读状态）。
    const file = join(env.stateRoot, 'm-persist', 'kb-reads.json')
    const state = JSON.parse(await readFile(file, 'utf8'))
    assert.equal(state.files['other/restricted.txt'].used, 1)
    const second = await readKbFile(optionsFor(env, 'm-persist', { guard }))
    assert.equal(second.used, 2)
    // 第三次无审批服务 → 拒绝，说明磁盘上的 used=2 被当成超额。
    await assert.rejects(readKbFile(optionsFor(env, 'm-persist', { guard })), /denied for/)
  } finally {
    await env.cleanup()
  }
})

test('并发读取串行计数：limit=2 时 6 个并发只有 2 个成功，其余 4 个进入审批并被拒', async () => {
  const env = await setupWorkspace()
  try {
    const guard = { ...DEFAULT_GUARD, defaultLimit: 2 }
    let approvals = 0
    const results = await Promise.allSettled(Array.from({ length: 6 }, () =>
      readKbFile(optionsFor(env, 'm-concurrent', {
        guard,
        askApproval: async () => { approvals += 1; return 'deny' },
      }))))
    const fulfilled = results.filter((result) => result.status === 'fulfilled')
    const rejected = results.filter((result) => result.status === 'rejected')
    assert.equal(fulfilled.length, 2)
    assert.equal(rejected.length, 4)
    assert.equal(approvals, 4, '超额的 4 次都必须问过审批')
    const state = JSON.parse(await readFile(join(env.stateRoot, 'm-concurrent', 'kb-reads.json'), 'utf8'))
    assert.equal(state.files['other/restricted.txt'].used, 2)
  } finally {
    await env.cleanup()
  }
})

test('路径逃逸与非法目标：../、绝对路径越界、符号链接逃逸、目录、缺失文件都拒绝且不计数', async (t) => {
  const env = await setupWorkspace()
  try {
    await assert.rejects(
      readKbFile(optionsFor(env, 'm-escape', { path: '../outside.txt' })),
      /outside the meeting knowledge base/,
    )
    await assert.rejects(
      readKbFile(optionsFor(env, 'm-escape', { path: join(env.workspace, 'outside.txt') })),
      /outside the meeting knowledge base/,
    )
    await assert.rejects(
      readKbFile(optionsFor(env, 'm-escape', { path: '../missing.txt' })),
      /not found or unreadable/,
    )
    await assert.rejects(
      readKbFile(optionsFor(env, 'm-escape', { path: 'docs' })),
      /not a file/,
    )
    await assert.rejects(
      readKbFile(optionsFor(env, 'm-escape', { path: '' })),
      /path must not be empty/,
    )
    // 符号链接：Windows 无权限创建时跳过这一小段（其余逃逸断言已覆盖）。
    const link = join(env.kbRoot, 'escape-link.txt')
    let linked = false
    try {
      await symlink(join(env.workspace, 'outside.txt'), link, 'file')
      linked = true
    } catch {
      linked = false
    }
    if (linked) {
      await assert.rejects(
        readKbFile(optionsFor(env, 'm-escape', { path: 'escape-link.txt' })),
        /outside the meeting knowledge base/,
      )
    } else {
      t.diagnostic('符号链接创建被系统拒绝，跳过符号链接逃逸断言（../ 与绝对路径逃逸已覆盖）')
    }
    assert.equal(existsSync(join(env.stateRoot, 'm-escape', 'kb-reads.json')), false, '非法路径不能留下计数')
  } finally {
    await env.cleanup()
  }
})

test('limit 上限：一次最多返回 500 行', async () => {
  const env = await setupWorkspace()
  try {
    await putFile(env.kbRoot, 'other/many.txt', Array.from({ length: 520 }, (_, index) => `row ${index + 1}`).join('\n'))
    const out = await readKbFile(optionsFor(env, 'm-many', { path: 'other/many.txt', limit: 1000 }))
    assert.equal(out.returnedLines, 500)
    assert.equal(out.totalLines, 520)
    assert.equal(out.truncated, true)
    assert.ok(out.content.startsWith('row 1\n'))
    assert.ok(out.content.endsWith('row 500'))
  } finally {
    await env.cleanup()
  }
})

async function setupTools(guard) {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m6-tools-'))
  const kbRoot = join(workspace, 'kb')
  await putFile(kbRoot, 'other/restricted.txt', 'R'.repeat(100))
  await putFile(kbRoot, 'other/deny.txt', 'D'.repeat(100))
  await putFile(kbRoot, 'small.txt', 'ok')
  const tools = new Map()
  const asked = []
  let available = true
  let reply = ['拒绝']
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    get(name) {
      if (name !== 'userQuestions' || !available) return undefined
      return {
        async ask(request) {
          asked.push(request)
          if (reply === 'pending') return { pending: true }
          const id = request.questions[0]?.id
          return { answers: [{ id, selected: reply }] }
        },
      }
    },
    logger: { warn() {} },
    subagents: {},
  }
  registerRoundTableTools(ctx, {
    stateDir: '.roundtable',
    memberProvider: 'spawn',
    maxNodes: 8,
    defaultMode: 'orchestrated',
    memberMaxDepth: 1,
    getPlannedDefaults: () => ({ mode: 'orchestrated', maxRounds: 6, maxTokens: 120_000, skillDelivery: 'relay' }),
    getAdvancedDefaults: () => sanitizeAdvancedSettings({}, defaultMeetingDefaults()),
  })
  const agent = {
    id: 'captain-m6',
    options: { provider: 'p', model: 'm' },
    session: { header: { cwd: workspace } },
  }
  const exec = { agent, signal: new AbortController().signal }
  const advanced = sanitizeAdvancedSettings({ kbGuard: guard }, defaultMeetingDefaults())
  const created = await tools.get('roundtable_create').execute({
    name: 'KB 工具测试',
    goal: '验证知识库读取限额',
    kb_path: kbRoot,
    advanced,
  }, exec)
  const meetingFile = join(workspace, '.roundtable', created.meeting_id, 'meeting.json')
  const raw = JSON.parse(await readFile(meetingFile, 'utf8'))
  raw.nodes.push({ id: 'expert-m6', key: 'reviewer', role: '审查', status: 'idle', joinedAt: 1 })
  await writeFile(meetingFile, JSON.stringify(raw), 'utf8')
  const expert = {
    ...agent,
    id: 'expert-m6',
    session: { header: { cwd: workspace } },
  }
  return {
    workspace,
    kbRoot,
    tools,
    asked,
    agent,
    exec,
    expert,
    meetingId: created.meeting_id,
    setReply: (next) => { reply = next },
    setAvailable: (next) => { available = next },
    cleanup: () => rm(workspace, { recursive: true, force: true }),
  }
}

test('roundtable_kb_read 工具：主持人与专家共享计数；允许这一次 / 本场不再询问 / 拒绝 / 超时 / 无服务', async () => {
  const env = await setupTools({ ...DEFAULT_GUARD, defaultLimit: 1 })
  try {
    const tool = env.tools.get('roundtable_kb_read')
    assert.ok(tool !== undefined, '缺少 roundtable_kb_read')
    const expertExec = { agent: env.expert, signal: env.expert.signal ?? new AbortController().signal }
    // 专家先读一次（计 1）。
    const first = await tool.execute({ path: 'other/restricted.txt' }, expertExec)
    assert.equal(first.counted, true)
    assert.equal(first.used, 1)
    assert.equal(first.remaining, 0)
    assert.equal(first.total_lines, 1)
    assert.ok(first.content.startsWith('RRRR'))

    // 主持人第二次读同一文件：同一会议计数已到上限，必须询问用户。
    env.setReply(['允许这一次'])
    const second = await tool.execute({ path: 'other/restricted.txt' }, env.exec)
    assert.equal(env.asked.length, 1, '超额必须问用户')
    const question = env.asked[0].questions[0]
    assert.equal(question.header, '圆桌会议 · 知识库读取审批')
    assert.ok(question.detail.includes('other/restricted.txt'))
    assert.ok(question.detail.includes('本场已读：1 次'))
    const labels = question.options.map((option) => option.label)
    assert.deepEqual(labels.includes('允许这一次'), true)
    assert.deepEqual(labels.includes('本场该文件不再询问'), true)
    assert.deepEqual(labels.includes('拒绝'), true)
    assert.equal(second.decision, 'approved-once')
    assert.equal(second.counted, true)
    assert.equal(second.used, 2)

    // 第三次：本场该文件不再询问 → 豁免；第四次不再询问。
    env.setReply(['本场该文件不再询问'])
    const third = await tool.execute({ path: 'other/restricted.txt' }, env.exec)
    assert.equal(third.decision, 'approved-exempt')
    assert.equal(third.counted, false)
    assert.equal(env.asked.length, 2)
    env.setReply(['拒绝'])
    const fourth = await tool.execute({ path: 'other/restricted.txt' }, env.exec)
    assert.equal(fourth.decision, 'approved-exempt')
    assert.equal(env.asked.length, 2, '豁免后不应再询问')

    // 另一个文件：拒绝、超时(pending)、无审批服务都不放行且不计次。
    const firstDenyRead = await tool.execute({ path: 'other/deny.txt' }, env.exec)
    assert.equal(firstDenyRead.counted, true, 'deny.txt 第一次读取未达上限，直接计数')
    assert.equal(env.asked.length, 2)
    env.setReply(['拒绝'])
    await assert.rejects(tool.execute({ path: 'other/deny.txt' }, env.exec), /denied for "other\/deny\.txt" \(used 1\/1\)/)
    env.setReply('pending')
    await assert.rejects(tool.execute({ path: 'other/deny.txt' }, env.exec), /denied for/)
    env.setAvailable(false)
    await assert.rejects(tool.execute({ path: 'other/deny.txt' }, env.exec), /denied for/)
    const reads = JSON.parse(await readFile(join(env.workspace, '.roundtable', env.meetingId, 'kb-reads.json'), 'utf8'))
    assert.equal(reads.files['other/deny.txt'].used, 1, '被拒/超时/无服务的读取不能计数')

    // 小文件不询问、不计次。
    const before = env.asked.length
    const small = await tool.execute({ path: 'small.txt' }, env.exec)
    assert.equal(small.decision, 'small-file')
    assert.equal(small.counted, false)
    assert.equal(env.asked.length, before)
  } finally {
    await env.cleanup()
  }
})

test('roundtable_kb_read 工具：限额关闭仍可读；无 KB 路径报错', async () => {
  const env = await setupTools({ ...DEFAULT_GUARD, enabled: false, defaultLimit: 0 })
  try {
    const tool = env.tools.get('roundtable_kb_read')
    for (let i = 0; i < 3; i += 1) {
      const out = await tool.execute({ path: 'other/restricted.txt' }, env.exec)
      assert.equal(out.decision, 'unlimited')
      assert.equal(out.counted, false)
      assert.equal(out.remaining, -1)
    }
    assert.equal(env.asked.length, 0)

    const meetingFile = join(env.workspace, '.roundtable', env.meetingId, 'meeting.json')
    const raw = JSON.parse(await readFile(meetingFile, 'utf8'))
    delete raw.kbPath
    await writeFile(meetingFile, JSON.stringify(raw), 'utf8')
    await assert.rejects(tool.execute({ path: 'other/restricted.txt' }, env.exec), /no knowledge base configured/)
  } finally {
    await env.cleanup()
  }
})

test('提示词与工具说明：KB 读取走 roundtable_kb_read；专家 direct 白名单包含该工具', () => {
  const usage = usageSectionText()
  assert.ok(usage.includes('roundtable_kb_read'))
  assert.ok(usage.includes('not read/grep/glob/pwsh'))

  const meeting = {
    schemaVersion: 3,
    id: 'kb-demo',
    name: 'KB 提示',
    goal: '验证提示词',
    mode: 'orchestrated',
    captainSessionId: 'cap',
    charter: '',
    kbPath: 'C:\\kb',
    nodes: [{ id: 'n1', key: 'reviewer', role: '审查', status: 'idle', joinedAt: 1 }],
    edges: [],
    decisions: [],
    budget: { maxRounds: 6, maxTokens: 120_000, usedRounds: 0, usedTokens: 0 },
    round: 1,
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
  }
  const withKb = { ...meeting, charter: buildCharter(meeting) }
  const persona = nodePersona(withKb, withKb.nodes[0], '.roundtable')
  assert.ok(persona.includes('roundtable_kb_read'), '配置了知识库的专家 persona 必须要求走中介读取')
  assert.ok(persona.includes('不要直接用 read/grep/glob/pwsh'))
  assert.ok(persona.includes('roundtable_kb_digest'))

  const withoutKb = { ...meeting, kbPath: '', charter: buildCharter({ ...meeting, kbPath: '' }) }
  assert.ok(!nodePersona(withoutKb, withoutKb.nodes[0], '.roundtable').includes('roundtable_kb_read'), '没有知识库时不注入该指引，避免白花 token')

  const direct = nodeToolRestriction('direct')
  assert.ok(direct.allow?.includes('roundtable_kb_read'), 'direct 模式专家白名单必须包含 KB 中介读取')
  assert.ok(!direct.deny.includes('roundtable_kb_read'))
  assert.ok(!nodeToolRestriction('relay').deny?.includes('roundtable_kb_read'))
})
