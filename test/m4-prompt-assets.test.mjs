/**
 * M4 提示词系统 + 红队风格（v2 §2.5 / §2.8）：
 * - 官方/用户双文件夹、首次修改自动复制、恢复初始、自定义片段；
 * - 合成顺序、协议基线保留、回答格式、红队风格只在 redteam 生效；
 * - 会议创建时冻结快照，之后改提示词库不影响已开会议；
 * - promptDefaults 偏好与会议卡默认值同步；
 * - 新提示词 RPC 端点登记为 global 且不需要会议闸门。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPromptAssetService } from '../src/prompt-assets.ts'
import {
  PROTOCOL_BASELINE_TEXT,
  buildPromptSnapshot,
  composeNodePromptAddon,
  composePromptPreview,
} from '../src/prompt-compose.ts'
import { buildCharter } from '../src/charter.ts'
import { nodePersona, REPORT_ENVELOPE } from '../src/prompt.ts'
import {
  defaultMeetingDefaults,
  defaultPreferences,
  meetingAdvancedFromPreferences,
  normalizePreferences,
  sanitizeAdvancedSettings,
} from '../src/preferences.ts'
import { registerRoundTableTools } from '../src/tools.ts'
import { readMeeting } from '../src/state.ts'
import { ENDPOINT_INDEX } from '../src/rpc-endpoints.ts'

async function withTempDir(prefix, run) {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  try {
    return await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

function makeMeeting(snapshot, overrides = {}) {
  return {
    schemaVersion: 3,
    id: 'prompt-demo',
    name: '提示词测试',
    goal: '验证提示词系统',
    mode: 'redteam',
    captainSessionId: 'session-1',
    charter: '',
    nodes: [
      { id: 'n1', key: 'analyst', role: '分析', status: 'idle', joinedAt: 1 },
      { id: 'n2', key: 'reviewer', role: '审查', status: 'idle', joinedAt: 2 },
    ],
    edges: [],
    decisions: [],
    budget: { maxRounds: 6, maxTokens: 120_000, usedRounds: 0, usedTokens: 0 },
    round: 1,
    promptSnapshot: snapshot,
    status: 'active',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

test('提示词资产：官方只读；首次修改自动写用户副本；恢复初始与自定义删除', async () => {
  await withTempDir('roundtable-m4-home-', async (userRoot) => {
    const service = createPromptAssetService({ userRoot })
    const before = await service.list()
    const official = before.find((fragment) => fragment.id === 'conclusion-first')
    assert.ok(official, '官方 manifest 应包含 conclusion-first')
    assert.equal(official.source, 'official')
    assert.ok(official.text.includes('一句话判断'))
    assert.equal(official.hasUserCopy, undefined)

    const officialFile = join(process.cwd(), 'prompts', 'official', 'conclusion-first.md')
    const officialTextBefore = await readFile(officialFile, 'utf8')
    const saved = await service.save({ id: 'conclusion-first', body: '用户副本：先说结论。' })
    assert.equal(saved.source, 'user')
    assert.equal(saved.hasUserCopy, true)
    assert.equal(await readFile(officialFile, 'utf8'), officialTextBefore, '保存用户副本不得改写官方文件')

    const afterSave = await service.list()
    const overridden = afterSave.find((fragment) => fragment.id === 'conclusion-first')
    assert.equal(overridden.source, 'user')
    assert.equal(overridden.hasUserCopy, true)
    assert.equal(overridden.text, '用户副本：先说结论。')

    const custom = await service.save({
      name: 'custom-check',
      description: '自定义片段',
      category: 'persona',
      appliesTo: 'all',
      defaultOn: false,
      order: 55,
      body: '自定义正文。',
    })
    assert.equal(custom.id, 'custom-check')
    assert.equal(custom.source, 'user')
    assert.equal((await service.list()).some((fragment) => fragment.id === 'custom-check'), true)

    const restored = await service.restore('conclusion-first')
    assert.deepEqual(restored, { restored: true })
    const afterRestore = await service.list()
    const backToOfficial = afterRestore.find((fragment) => fragment.id === 'conclusion-first')
    assert.equal(backToOfficial.source, 'official')
    assert.equal(backToOfficial.text, officialTextBefore.slice(0, 8000))
    assert.equal(afterRestore.some((fragment) => fragment.id === 'custom-check'), true, '恢复官方片段不影响自定义片段')

    assert.deepEqual(await service.delete('custom-check'), { deleted: true })
    assert.equal((await service.list()).some((fragment) => fragment.id === 'custom-check'), false)
    assert.deepEqual(await service.delete('conclusion-first'), { deleted: false }, '没有用户副本时不能删除官方片段')
    assert.equal((await service.list()).some((fragment) => fragment.id === 'conclusion-first'), true)
  })
})

test('合成顺序与协议基线：基线→公共→总纲→回答格式→红队风格；专家覆盖替换公共片段', async () => {
  await withTempDir('roundtable-m4-home-', async (userRoot) => {
    const service = createPromptAssetService({ userRoot })
    const snapshot = await service.freeze({
      enabled: true,
      answerFormat: 'evidence',
      fragmentIds: ['conclusion-first', 'redteam-self-check'],
      charterFragmentIds: ['charter-glossary'],
      redteamStyle: 'emotional',
      perExpert: { reviewer: [] },
    }, { mode: 'redteam' })

    assert.equal(snapshot.enabled, true)
    assert.equal(snapshot.answerFormat, 'evidence')
    assert.ok(snapshot.text.startsWith(PROTOCOL_BASELINE_TEXT), '预览必须以不可取消的协议基线开头')
    const preview = composePromptPreview(snapshot)
    const at = (needle) => preview.indexOf(needle)
    assert.ok(at('一句话判断') >= 0)
    assert.ok(at('会议总纲片段') > at('一句话判断'), '总纲片段在公共片段之后')
    assert.ok(at('回答格式（证据加强）') > at('会议总纲片段'), '回答格式在总纲片段之后')
    assert.ok(at('红队表达风格（情绪化）') > at('回答格式（证据加强）'), '红队风格在回答格式之后')
    assert.ok(at('【专家专属片段：reviewer】') > at('【公共片段】'), '共享预览要显示逐专家覆盖')

    const meeting = makeMeeting(snapshot)
    const analystPersona = nodePersona(meeting, meeting.nodes[0], '.roundtable')
    assert.ok(analystPersona.includes('一句话判断'), '专家应拿到公共片段')
    assert.ok(analystPersona.includes('回答格式（证据加强）'))
    assert.ok(analystPersona.includes(REPORT_ENVELOPE), '协议信封不可被自定义片段取消')
    assert.ok(analystPersona.includes('redteam-self-check') === false || analystPersona.includes('提出每条缺陷前先自查'))

    const reviewerPersona = nodePersona(meeting, meeting.nodes[1], '.roundtable')
    assert.equal(reviewerPersona.includes('一句话判断'), false, '逐专家覆盖为空数组时不应注入公共 persona 片段')
    assert.ok(reviewerPersona.includes('回答格式（证据加强）'), '回答格式仍按本场选择生效')

    const charter = buildCharter(meeting)
    assert.ok(charter.includes('项目专有名词'), '总纲片段注入 charter')
    assert.ok(charter.includes('红队表达风格（情绪化）'), '情绪化风格注入 redteam 总纲')
    assert.ok(charter.includes('五、针锋相对评审协议'))
  })
})

test('冻结隔离：会议创建后改提示词库，旧会议快照与 persona 不变', async () => {
  await withTempDir('roundtable-m4-home-', async (userRoot) => {
    const service = createPromptAssetService({ userRoot })
    const snapshot = await service.freeze({
      enabled: true,
      answerFormat: 'concise',
      fragmentIds: ['conclusion-first'],
      redteamStyle: 'objective',
    }, { mode: 'orchestrated' })
    const before = snapshot.text
    assert.ok(before.includes('一句话判断'))

    await service.save({ id: 'conclusion-first', body: '冻结之后的新用户正文。' })
    const meeting = makeMeeting(snapshot, { mode: 'orchestrated' })
    meeting.charter = buildCharter(meeting)
    const persona = nodePersona(meeting, meeting.nodes[0], '.roundtable')
    assert.ok(persona.includes('一句话判断'), '已开会议仍使用创建时冻结的正文')
    assert.equal(persona.includes('冻结之后的新用户正文。'), false)

    const next = await service.freeze({
      enabled: true,
      answerFormat: 'concise',
      fragmentIds: ['conclusion-first'],
    }, { mode: 'orchestrated' })
    assert.ok(next.text.includes('冻结之后的新用户正文。'), '新会议读取最新用户副本')
  })
})

test('未启用自定义：标准格式、无片段；红队风格仍生效；redteam 片段不进入普通会议', async () => {
  await withTempDir('roundtable-m4-home-', async (userRoot) => {
    const service = createPromptAssetService({ userRoot })
    const disabled = await service.freeze({
      enabled: false,
      answerFormat: 'concise',
      fragmentIds: ['conclusion-first'],
      redteamStyle: 'emotional',
    }, { mode: 'redteam' })
    assert.equal(disabled.answerFormat, 'standard')
    assert.deepEqual(disabled.fragments, [])
    assert.equal(composeNodePromptAddon(disabled, 'analyst'), '')
    const meeting = makeMeeting(disabled)
    assert.ok(buildCharter(meeting).includes('红队表达风格（情绪化）'), '关闭自定义不应关闭红队风格')
    assert.equal(nodePersona(meeting, meeting.nodes[0], '.roundtable').includes('一句话判断'), false)

    const normal = await service.freeze({
      enabled: true,
      answerFormat: 'standard',
      fragmentIds: ['redteam-self-check', 'conclusion-first'],
    }, { mode: 'orchestrated' })
    const normalMeeting = makeMeeting(normal, { mode: 'orchestrated' })
    const persona = nodePersona(normalMeeting, normalMeeting.nodes[0], '.roundtable')
    assert.ok(persona.includes('一句话判断'))
    assert.equal(persona.includes('提出每条缺陷前先自查'), false, '红队片段只在 redteam 模式生效')
  })
})

test('promptDefaults 偏好：默认值、净化、会议卡默认值同步、卡片保存不丢逐专家覆盖', () => {
  const base = defaultPreferences('orchestrated')
  assert.equal(base.promptDefaults.answerFormat, 'standard')
  assert.equal(base.promptDefaults.redteamStyle, 'objective')
  assert.equal(base.meetingDefaults.prompts.enabled, false)
  assert.equal('fragmentIds' in base.meetingDefaults.prompts, false, '未选择时不用 [] 冒充“一个都不选”')

  const next = normalizePreferences({
    promptDefaults: {
      answerFormat: 'concise',
      customAnswerFormat: '只给三点。',
      fragmentIds: ['conclusion-first', 'conclusion-first', ' '],
      charterFragmentIds: ['charter-glossary'],
      redteamStyle: 'emotional',
      perExpert: { reviewer: [], analyst: ['actionable-advice'] },
    },
  }, base)
  assert.equal(next.promptDefaults.answerFormat, 'concise')
  assert.equal(next.promptDefaults.customAnswerFormat, '只给三点。')
  assert.deepEqual(next.promptDefaults.fragmentIds, ['conclusion-first'])
  assert.deepEqual(next.promptDefaults.perExpert, { reviewer: [], analyst: ['actionable-advice'] })
  assert.equal(next.meetingDefaults.prompts.answerFormat, 'concise')
  assert.deepEqual(next.meetingDefaults.prompts.fragmentIds, ['conclusion-first'])
  assert.equal(next.meetingDefaults.redteamStyle, 'emotional')

  const advanced = meetingAdvancedFromPreferences(next)
  assert.equal(advanced.prompts.enabled, false)
  assert.equal(advanced.prompts.answerFormat, 'concise')
  assert.deepEqual(advanced.prompts.perExpert, { reviewer: [], analyst: ['actionable-advice'] })
  assert.equal(advanced.redteamStyle, 'emotional')

  // 会议卡“保存为默认”只带 meetingDefaults：promptDefaults 的提示词字段随之更新，
  // 但不能把全局逐专家覆盖一并清空。
  const cardSaved = normalizePreferences({
    meetingDefaults: {
      ...next.meetingDefaults,
      prompts: { ...next.meetingDefaults.prompts, enabled: true, answerFormat: 'evidence', fragmentIds: ['actionable-advice'] },
      redteamStyle: 'objective',
    },
  }, next)
  assert.equal(cardSaved.meetingDefaults.prompts.enabled, true)
  assert.equal(cardSaved.promptDefaults.answerFormat, 'evidence')
  assert.deepEqual(cardSaved.promptDefaults.fragmentIds, ['actionable-advice'])
  assert.equal(cardSaved.promptDefaults.redteamStyle, 'objective')
  assert.deepEqual(cardSaved.promptDefaults.perExpert, { reviewer: [], analyst: ['actionable-advice'] })

  // 旧偏好没有 promptDefaults：从 meetingDefaults 推导，不丢旧选择。
  const legacy = normalizePreferences({
    meetingDefaults: {
      ...defaultMeetingDefaults(),
      prompts: { enabled: true, answerFormat: 'custom', customAnswerFormat: '旧格式', fragmentIds: ['conclusion-first'] },
      redteamStyle: 'emotional',
    },
  }, { ...base, promptDefaults: undefined })
  assert.equal(legacy.promptDefaults.answerFormat, 'custom')
  assert.equal(legacy.promptDefaults.customAnswerFormat, '旧格式')
  assert.deepEqual(legacy.promptDefaults.fragmentIds, ['conclusion-first'])
  assert.equal(legacy.promptDefaults.redteamStyle, 'emotional')

  // 非法回答格式回退，不写坏值。
  const bad = normalizePreferences({ promptDefaults: { answerFormat: 'verbose' } }, base)
  assert.equal(bad.promptDefaults.answerFormat, 'standard')
})

test('roundtable_create 冻结提示词；新提示词 RPC 已登记为 global 无闸门', async () => {
  await withTempDir('roundtable-m4-home-', async (userRoot) => {
    await withTempDir('roundtable-m4-ws-', async (workspace) => {
      const service = createPromptAssetService({ userRoot })
      const tools = new Map()
      const ctx = {
        tools: {
          register(definition) {
            tools.set(definition.name, definition)
            return () => {}
          },
        },
        get() { return undefined },
      }
      registerRoundTableTools(ctx, {
        stateDir: '.roundtable',
        memberProvider: 'spawn',
        maxNodes: 8,
        defaultMode: 'redteam',
        memberMaxDepth: 1,
        promptAssets: service,
        getPlannedDefaults: () => ({ mode: 'redteam', maxRounds: 6, maxTokens: 120_000, skillDelivery: 'relay' }),
        getAdvancedDefaults: () => sanitizeAdvancedSettings({}, defaultMeetingDefaults()),
      })
      const agent = {
        id: 'session-m4',
        options: { provider: 'deepseek', model: 'deepseek-chat' },
        session: { header: { cwd: workspace } },
      }
      const exec = { agent, signal: new AbortController().signal }
      const advanced = sanitizeAdvancedSettings({
        prompts: {
          enabled: true,
          answerFormat: 'concise',
          fragmentIds: ['conclusion-first'],
          charterFragmentIds: ['charter-glossary'],
        },
        redteamStyle: 'emotional',
      }, defaultMeetingDefaults())
      const created = await tools.get('roundtable_create').execute({
        name: '冻结测试',
        goal: '验证 promptSnapshot',
        mode: 'redteam',
        advanced,
      }, exec)
      const meeting = await readMeeting(join(workspace, '.roundtable'), created.meeting_id)
      assert.ok(meeting.promptSnapshot, '新会议必须写入 promptSnapshot')
      assert.equal(meeting.promptSnapshot.enabled, true)
      assert.equal(meeting.promptSnapshot.answerFormat, 'concise')
      assert.ok(meeting.promptSnapshot.text.includes('一句话判断'))
      assert.ok(meeting.promptSnapshot.text.includes('项目专有名词'))
      assert.ok(meeting.charter.includes('项目专有名词'))
      assert.ok(meeting.charter.includes('红队表达风格（情绪化）'))

      // 创建后修改用户提示词库：已写会议快照不变。
      await service.save({ id: 'conclusion-first', body: '创建后改掉。' })
      const reread = await readMeeting(join(workspace, '.roundtable'), created.meeting_id)
      assert.ok(reread.promptSnapshot.text.includes('一句话判断'))
      assert.equal(reread.promptSnapshot.text.includes('创建后改掉。'), false)
    })
  })

  for (const endpoint of [
    'roundtable/prompts.list',
    'roundtable/prompts.preview',
    'roundtable/prompts.save',
    'roundtable/prompts.restore',
    'roundtable/prompts.delete',
  ]) {
    const spec = ENDPOINT_INDEX.get(endpoint)
    assert.ok(spec !== undefined, `${endpoint} 未登记`)
    assert.equal(spec.kind, 'global')
    assert.equal(spec.requireActive, false)
  }
})
