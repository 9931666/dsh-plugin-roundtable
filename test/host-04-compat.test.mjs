/**
 * DSH 0.4.0-rc.2 适配回归测试（零宿主、零模型）。
 *
 * 锁死两处"不会在 tsc 里报错、但运行期会坏"的断点：
 *   1. workspace 形状：0.4 移除了 `Workspace.path`，必须用
 *      `environments.mainDirectory(defaultEnvironmentId)` 取主目录；旧形状
 *      仍应兼容。
 *   2. `agent/request-error` 被 `agent/request-finish` 取代：插件必须监听
 *      新事件，并始终把 control 交回 `next()`。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { adaptWorkspaceHost } from '../src/harness-compat.ts'
import { attachNodeEvents } from '../src/node-events.ts'

test('adaptWorkspaceHost：0.4 形状按 defaultEnvironmentId 解析主目录', () => {
  const host = {
    list: () => [
      { title: '项目A', defaultEnvironmentId: 'env-a' },
      { title: '项目B', defaultEnvironmentId: 'env-b' },
    ],
    environments: {
      mainDirectory: (id) => {
        if (id === 'env-a') return 'F:/work/a'
        if (id === 'env-b') return 'F:/work/b'
        throw new Error('unknown environment')
      },
    },
  }
  assert.deepEqual(adaptWorkspaceHost(host).list(), [
    { title: '项目A', path: 'F:/work/a' },
    { title: '项目B', path: 'F:/work/b' },
  ])
})

test('adaptWorkspaceHost：旧形状自带 path 时直接采用（向后兼容）', () => {
  const host = { list: () => [{ title: '旧', path: 'F:/legacy' }] }
  assert.deepEqual(adaptWorkspaceHost(host).list(), [{ title: '旧', path: 'F:/legacy' }])
})

test('adaptWorkspaceHost：解析不出主目录的工作区被跳过，不阻断其余工作区', () => {
  const host = {
    list: () => [
      { title: '坏', defaultEnvironmentId: 'env-missing' },
      { title: '好', defaultEnvironmentId: 'env-ok' },
    ],
    environments: {
      mainDirectory: (id) => {
        if (id === 'env-ok') return 'F:/ok'
        throw new Error('EnvironmentUnknownError')
      },
    },
  }
  assert.deepEqual(adaptWorkspaceHost(host).list(), [{ title: '好', path: 'F:/ok' }])
})

test('attachNodeEvents：监听 agent/request-finish（不是已移除的 agent/request-error）', async () => {
  const listeners = new Map()
  const ctx = {
    on(name, fn) {
      listeners.set(name, fn)
      return () => {}
    },
    logger: { warn() {} },
  }
  attachNodeEvents(ctx)
  assert.ok(listeners.has('subagent/end'), '必须监听 subagent/end')
  assert.ok(listeners.has('agent/request-finish'), '0.4 必须监听 agent/request-finish')
  assert.ok(!listeners.has('agent/request-error'), 'agent/request-error 已从宿主 Events 移除')

  const finish = listeners.get('agent/request-finish')
  let nextCalls = 0
  const next = () => {
    nextCalls += 1
    return Promise.resolve(undefined)
  }
  // 成功结束（stop）也必须把 control 交回 next()，不得吞掉 retry 链。
  const okPayload = { agent: { id: 'unindexed-child' }, config: { provider: 'p' }, reason: { kind: 'stop' } }
  await finish(okPayload, next)
  assert.equal(nextCalls, 1)
})

test('attachNodeEvents：失败 reason（error）也只观察、始终 next()', async () => {
  const listeners = new Map()
  const ctx = {
    on(name, fn) {
      listeners.set(name, fn)
      return () => {}
    },
    logger: { warn() {} },
  }
  attachNodeEvents(ctx)
  const finish = listeners.get('agent/request-finish')
  let nextCalls = 0
  const result = await finish(
    {
      agent: { id: 'unindexed-child' },
      config: { provider: 'zai-coding-cn' },
      reason: { kind: 'error', failure: { message: 'insufficient balance', code: 'insufficient_quota', status: 402 } },
    },
    () => {
      nextCalls += 1
      return Promise.resolve(undefined)
    },
  )
  assert.equal(nextCalls, 1)
  assert.equal(result, undefined)
})
