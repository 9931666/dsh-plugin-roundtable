/**
 * M2 工具调用流程（工具层端到端）：
 * roundtable_tool_save 保存 → roundtable_create(advanced.tools) →
 * roundtable_tool_call 审批（允许本场/拒绝/超时/高风险每次询问）→ 适配器子进程
 * → tool-calls.jsonl 审计。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { registerRoundTableTools } from '../src/tools.ts'
import { ToolLibrary } from '../src/tool-library.ts'
import { defaultMeetingDefaults, sanitizeAdvancedSettings } from '../src/preferences.ts'

const ECHO_SCRIPT = [
  "import { writeFileSync } from 'node:fs'",
  "let raw = ''",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.on('data', (chunk) => { raw += chunk })",
  "process.stdin.on('end', () => {",
  '  const payload = JSON.parse(raw)',
  "  writeFileSync('ran.txt', '1')",
  '  process.stdout.write(JSON.stringify({ ok: true, result: { echo: payload.arguments } }))',
  '})',
].join('\n')

function manifest(id, overrides = {}) {
  return {
    schemaVersion: 1,
    id,
    name: id,
    description: `${id} 测试工具`,
    command: ['node', 'adapter.mjs'],
    parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    risk: 'read',
    timeoutMs: 5000,
    ...overrides,
  }
}

async function setup() {
  const workspace = await mkdtemp(join(tmpdir(), 'roundtable-m2-ws-'))
  const home = await mkdtemp(join(tmpdir(), 'roundtable-m2-home-'))
  const tools = new Map()
  const asked = []
  let approvalMode = 'allow-meeting'
  const ctx = {
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => {}
      },
    },
    get(name) {
      if (name !== 'userQuestions') return undefined
      return {
        async ask(request) {
          asked.push(request)
          if (approvalMode === 'pending') return { pending: true }
          const id = request.questions[0]?.id
          const selected = approvalMode === 'deny'
            ? ['拒绝']
            : approvalMode === 'always'
              ? ['始终允许该版本']
              : approvalMode === 'allow-once'
                ? ['允许这一次']
                : ['允许本场']
          return { answers: [{ id, selected }] }
        },
      }
    },
  }
  const library = new ToolLibrary({ homeDir: home })
  registerRoundTableTools(ctx, {
    stateDir: '.roundtable',
    memberProvider: 'spawn',
    maxNodes: 8,
    defaultMode: 'orchestrated',
    memberMaxDepth: 1,
    toolLibrary: library,
    getPlannedDefaults: () => ({ mode: 'orchestrated', maxRounds: 6, maxTokens: 120_000, skillDelivery: 'relay' }),
    getAdvancedDefaults: () => sanitizeAdvancedSettings({}, defaultMeetingDefaults()),
  })
  const agent = {
    id: 'session-m2',
    options: { provider: 'deepseek', model: 'deepseek-chat' },
    session: { header: { cwd: workspace } },
  }
  const signal = new AbortController().signal
  const exec = { agent, signal }
  return {
    workspace,
    home,
    library,
    tools,
    asked,
    agent,
    exec,
    setMode: (mode) => { approvalMode = mode },
    cleanup: () => Promise.all([
      rm(workspace, { recursive: true, force: true }),
      rm(home, { recursive: true, force: true }),
    ]),
  }
}

async function createMeeting(ctx, selectedIds, risk = 'read') {
  const saveTool = ctx.tools.get('roundtable_tool_save')
  const createTool = ctx.tools.get('roundtable_create')
  const saved = await saveTool.execute({
    manifest: manifest('echo', { risk }),
    script: ECHO_SCRIPT,
  }, ctx.exec)
  assert.equal(saved.status, 'draft')
  const created = await createTool.execute({
    name: '工具测试',
    goal: '测试工具调用',
    advanced: sanitizeAdvancedSettings({
      tools: { enabled: true, selectedIds, perExpert: {} },
    }, defaultMeetingDefaults()),
  }, ctx.exec)
  return { created, meetingDir: join(ctx.workspace, '.roundtable', created.meeting_id) }
}

test('tool_save 保存草稿 → 首次调用询问“允许本场” → 第二次不再询问 → 审计两条', async () => {
  const ctx = await setup()
  try {
    await createMeeting(ctx, ['echo'])
    const callTool = ctx.tools.get('roundtable_tool_call')
    const first = await callTool.execute({ name: 'echo', arguments: { text: 'hello' } }, ctx.exec)
    assert.equal(first.tool, 'echo')
    assert.deepEqual(first.result, { echo: { text: 'hello' } })
    assert.equal(ctx.asked.length, 1)
    assert.match(ctx.asked[0].questions[0].detail, /风险：read/)

    const second = await callTool.execute({ name: 'echo', arguments: { text: 'again' } }, ctx.exec)
    assert.deepEqual(second.result, { echo: { text: 'again' } })
    assert.equal(ctx.asked.length, 1, '允许本场后同一版本不应重复询问')

    const auditPath = join(ctx.workspace, '.roundtable', '工具测试', 'tool-calls.jsonl')
    const lines = (await readFile(auditPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line))
    assert.equal(lines.length, 2)
    assert.equal(lines[0].by, 'captain')
    assert.equal(lines[0].tool, 'echo')
    assert.equal(lines[0].ok, true)
    assert.equal(typeof lines[0].durationMs, 'number')
    assert.equal('arguments' in lines[0], false, '审计不记录参数原文')
  } finally {
    await ctx.cleanup()
  }
})

test('拒绝/超时：适配器不执行，返回明确错误并写失败审计', async () => {
  const ctx = await setup()
  try {
    const { meetingDir } = await createMeeting(ctx, ['echo'])
    const callTool = ctx.tools.get('roundtable_tool_call')
    ctx.setMode('deny')
    await assert.rejects(
      callTool.execute({ name: 'echo', arguments: { text: 'no' } }, ctx.exec),
      /denied by the user/,
    )
    const ran = join(ctx.home, 'roundtable', 'tools', 'echo', 'ran.txt')
    assert.equal(existsSync(ran), false, '用户拒绝后适配器不能被启动')

    ctx.setMode('pending')
    await assert.rejects(
      callTool.execute({ name: 'echo', arguments: { text: 'no' } }, ctx.exec),
      /timed out after 60s/,
    )
    assert.equal(existsSync(ran), false)
    const lines = (await readFile(join(meetingDir, 'tool-calls.jsonl'), 'utf8')).trim().split('\n')
    assert.equal(lines.length, 2)
    for (const line of lines) {
      const entry = JSON.parse(line)
      assert.equal(entry.ok, false)
      assert.match(entry.error, /denied|timed out/)
    }
  } finally {
    await ctx.cleanup()
  }
})

test('write 风险每次调用都询问；第一次允许一次后可执行，第二次拒绝则失败', async () => {
  const ctx = await setup()
  try {
    await createMeeting(ctx, ['echo'], 'write')
    const callTool = ctx.tools.get('roundtable_tool_call')
    ctx.setMode('allow-once')
    const first = await callTool.execute({ name: 'echo', arguments: { text: 'write' } }, ctx.exec)
    assert.deepEqual(first.result, { echo: { text: 'write' } })
    assert.equal(ctx.asked.length, 1)
    assert.equal(ctx.asked[0].questions[0].options.some((option) => option.label === '始终允许该版本'), false)

    ctx.setMode('deny')
    await assert.rejects(
      callTool.execute({ name: 'echo', arguments: { text: 'write2' } }, ctx.exec),
      /denied by the user/,
    )
    assert.equal(ctx.asked.length, 2, 'write 风险下一次调用必须再次询问')
  } finally {
    await ctx.cleanup()
  }
})

test('未选中工具 / 工具库未启用：调用被拒（工具自身二次校验）', async () => {
  const ctx = await setup()
  try {
    await createMeeting(ctx, [])
    const callTool = ctx.tools.get('roundtable_tool_call')
    await assert.rejects(
      callTool.execute({ name: 'echo', arguments: { text: 'x' } }, ctx.exec),
      /not selected for the captain/,
    )
  } finally {
    await ctx.cleanup()
  }
})

test('“始终允许该版本”：跨调用不再询问，并写入全局审批文件', async () => {
  const ctx = await setup()
  try {
    await createMeeting(ctx, ['echo'])
    const callTool = ctx.tools.get('roundtable_tool_call')
    ctx.setMode('always')
    await callTool.execute({ name: 'echo', arguments: { text: 'one' } }, ctx.exec)
    assert.equal(ctx.asked.length, 1)
    assert.equal(ctx.asked[0].questions[0].options.some((option) => option.label === '始终允许该版本'), true)
    const fingerprint = await ctx.library.fingerprint('echo')
    assert.equal(await ctx.library.isVersionApproved('echo', fingerprint), true)
    await callTool.execute({ name: 'echo', arguments: { text: 'two' } }, ctx.exec)
    assert.equal(ctx.asked.length, 1)
  } finally {
    await ctx.cleanup()
  }
})
