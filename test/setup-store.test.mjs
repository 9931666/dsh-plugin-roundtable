/**
 * 客户端设置卡纯函数（rc.21 M1）：“保存为默认”只映射会议无关默认项。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { advancedToMeetingDefaults } from '../src/client/setup-store.ts'

test('advancedToMeetingDefaults：补齐默认值、保留开关与全局配置', () => {
  const defaults = advancedToMeetingDefaults(undefined)
  assert.equal(defaults.tools.enabled, false)
  assert.deepEqual(defaults.tools.selectedIds, [])
  assert.equal(defaults.directionGate, true)
  assert.equal(defaults.kbGuard.enabled, false)
  assert.equal(defaults.kbGuard.smallFileBytes, 1_048_576)
  assert.equal(defaults.kbGuard.defaultLimit, 5)
  assert.deepEqual(defaults.kbGuard.trustedFolders, [])
  assert.equal(defaults.prompts.enabled, false)
  assert.equal(defaults.routing.enabled, false)
  assert.equal(defaults.redteamStyle, 'objective')
  assert.equal(defaults.kbReminder, true)
  assert.equal(defaults.feedbackEnabled, true)
})

test('advancedToMeetingDefaults：会议无关默认项随卡片改动，逐专家覆盖不写回', () => {
  const mapped = advancedToMeetingDefaults({
    tools: { enabled: true, selectedIds: ['weather', 'search'], perExpert: { reviewer: ['weather'] } },
    directionGate: false,
    kbGuard: { enabled: true, smallFileBytes: 2048, defaultLimit: 9, trustedFolders: ['notes'] },
    prompts: { enabled: true, answerFormat: 'concise', fragmentIds: ['role-expert'], perExpert: { reviewer: [] } },
    routing: { enabled: true },
    redteamStyle: 'emotional',
    kbReminder: false,
    feedbackEnabled: false,
  })
  assert.equal(mapped.tools.enabled, true)
  assert.deepEqual(mapped.tools.selectedIds, ['weather', 'search'])
  assert.equal('perExpert' in mapped.tools, false)
  assert.equal(mapped.directionGate, false)
  assert.equal(mapped.kbGuard.smallFileBytes, 2048)
  assert.equal(mapped.kbGuard.defaultLimit, 9)
  assert.deepEqual(mapped.kbGuard.trustedFolders, ['notes'])
  assert.equal(mapped.prompts.enabled, true)
  assert.equal(mapped.prompts.answerFormat, 'concise')
  assert.deepEqual(mapped.prompts.fragmentIds, ['role-expert'])
  assert.equal('perExpert' in mapped.prompts, false)
  assert.equal(mapped.routing.enabled, true)
  assert.equal(mapped.redteamStyle, 'emotional')
  assert.equal(mapped.kbReminder, false)
  assert.equal(mapped.feedbackEnabled, false)
})
