/**
 * 工具库（rc.21 M2）：manifest 校验、保存/删除、子进程 JSON 协议成功/失败/
 * 超时、env 白名单、验证状态、指纹变化、版本审批持久化。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  ToolLibrary,
  normalizeToolManifest,
  toolAvailableInWorkspace,
} from '../src/tool-library.ts'

const ECHO_SCRIPT = [
  "let raw = ''",
  "process.stdin.setEncoding('utf8')",
  "process.stdin.on('data', (chunk) => { raw += chunk })",
  "process.stdin.on('end', () => {",
  '  const payload = JSON.parse(raw)',
  '  process.stdout.write(JSON.stringify({ ok: true, result: { tool: payload.tool, args: payload.arguments, ctx: payload.context } }))',
  '})',
].join('\n')

async function makeLibrary() {
  const home = await mkdtemp(join(tmpdir(), 'roundtable-tool-library-'))
  return {
    home,
    library: new ToolLibrary({ homeDir: home }),
    cleanup: () => rm(home, { recursive: true, force: true }),
  }
}

function manifest(overrides = {}) {
  return {
    schemaVersion: 1,
    id: 'echo',
    name: '回显',
    description: '测试回显',
    interfaceSummary: '输入 text，返回同样内容',
    command: ['node', 'adapter.mjs'],
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', description: '文本' } },
      required: ['text'],
    },
    risk: 'read',
    timeoutMs: 5000,
    ...overrides,
  }
}

function context() {
  return { meetingId: 'm1', agent: 'captain', workspace: 'C:/ws', round: 2 }
}

test('normalizeToolManifest：必填/枚举/命令校验与默认值', () => {
  const ok = normalizeToolManifest(manifest())
  assert.equal(ok.ok, true)
  assert.equal(ok.manifest.id, 'echo')
  assert.equal(ok.manifest.risk, 'read')
  assert.equal(ok.manifest.status, 'draft')
  assert.equal(ok.manifest.lastVerifiedAt, 0)
  assert.equal(ok.manifest.timeoutMs, 5000)

  for (const bad of [
    manifest({ id: '!!!' }),
    manifest({ name: '' }),
    manifest({ description: '' }),
    manifest({ command: [] }),
    manifest({ command: ['node', ''] }),
    manifest({ risk: 'unknown' }),
    manifest({ parameters: { type: 'string' } }),
  ]) {
    const result = normalizeToolManifest(bad)
    assert.equal(result.ok, false, `应拒绝：${JSON.stringify(bad)}`)
  }

  const json = normalizeToolManifest(JSON.stringify(manifest()))
  assert.equal(json.ok, true)
  const badJson = normalizeToolManifest('{oops')
  assert.equal(badJson.ok, false)
})

test('manifest id 归一化与 id 冲突保护', () => {
  const spaced = normalizeToolManifest(manifest({ id: '  My Tool  ' }))
  assert.equal(spaced.ok, true)
  assert.equal(spaced.manifest.id, 'my-tool')
  const mismatch = normalizeToolManifest(manifest({ id: 'other' }), { id: 'echo' })
  assert.equal(mismatch.ok, false)
})

test('工具库保存/列表/删除：status 重置为 draft，脚本与 README 落盘', async () => {
  const { library, cleanup } = await makeLibrary()
  try {
    const saved = await library.save({
      manifest: manifest(),
      script: ECHO_SCRIPT,
      readme: '# echo',
    })
    assert.equal(saved.manifest.status, 'draft')
    assert.equal(saved.dir, join(library.toolsRoot(), 'echo'))
    const list = await library.list()
    assert.equal(list.length, 1)
    assert.equal(list[0].manifest.id, 'echo')
    assert.equal(list[0].script, ECHO_SCRIPT)
    assert.equal(list[0].readme, '# echo')
    const onDisk = JSON.parse(await readFile(join(saved.dir, 'manifest.json'), 'utf8'))
    assert.equal(onDisk.status, 'draft')

    const deleted = await library.delete('echo')
    assert.equal(deleted.deleted, true)
    assert.deepEqual(await library.list(), [])
    assert.equal((await library.delete('echo')).deleted, false)
  } finally {
    await cleanup()
  }
})

test('run：stdin 传 {tool,arguments,context}，stdout 返回 result', async () => {
  const { library, cleanup } = await makeLibrary()
  try {
    await library.save({ manifest: manifest(), script: ECHO_SCRIPT })
    const run = await library.run('echo', { text: '你好' }, context())
    assert.equal(run.ok, true)
    assert.equal(run.result.tool, 'echo')
    assert.deepEqual(run.result.args, { text: '你好' })
    assert.deepEqual(run.result.ctx, context())
    assert.equal(typeof run.durationMs, 'number')
  } finally {
    await cleanup()
  }
})

test('run：stdout 最后一行 JSON 也可解析', async () => {
  const { library, cleanup } = await makeLibrary()
  try {
    await library.save({
      manifest: manifest(),
      script: [
        "console.log('starting adapter')",
        "process.stdin.resume()",
        "process.stdin.on('end', () => process.stdout.write('log line\\n' + JSON.stringify({ ok: true, result: 'last' }) + '\\n'))",
      ].join('\n'),
    })
    const run = await library.run('echo', {}, context())
    assert.equal(run.ok, true)
    assert.equal(run.result, 'last')
  } finally {
    await cleanup()
  }
})

test('run：非零退出、ok:false、超时都算失败并带错误详情', async () => {
  const { library, cleanup } = await makeLibrary()
  try {
    await library.save({
      manifest: manifest({ id: 'crash' }),
      script: "process.stdin.resume(); process.stderr.write('boom'); process.exit(3)",
    })
    const crash = await library.run('crash', {}, context())
    assert.equal(crash.ok, false)
    assert.match(crash.error ?? '', /code 3/)
    assert.match(crash.error ?? '', /boom/)

    await library.save({
      manifest: manifest({ id: 'bizfail' }),
      script: "process.stdin.resume(); process.stdin.on('end', () => process.stdout.write(JSON.stringify({ ok: false, error: 'bad input' })))",
    })
    const business = await library.run('bizfail', {}, context())
    assert.equal(business.ok, false)
    assert.equal(business.error, 'bad input')

    await library.save({
      manifest: manifest({ id: 'slow', timeoutMs: 150 }),
      script: 'setTimeout(() => {}, 5000)',
    })
    const slow = await library.run('slow', {}, context())
    assert.equal(slow.ok, false)
    assert.match(slow.error ?? '', /timed out after 150ms/)
    assert.ok(slow.durationMs >= 100)
  } finally {
    await cleanup()
  }
})

test('run：env 只透传 manifest 声明的名字（外加运行必需系统变量）', async () => {
  const { library, cleanup } = await makeLibrary()
  process.env.RT_TEST_DECLARED_SECRET = 'declared-value'
  process.env.RT_TEST_UNDECLARED_SECRET = 'undeclared-value'
  try {
    await library.save({
      manifest: manifest({ id: 'envtest', env: ['RT_TEST_DECLARED_SECRET'] }),
      script: [
        "process.stdin.resume()",
        "process.stdin.on('end', () => {",
        "  process.stdout.write(JSON.stringify({ ok: true, result: {",
        '    declared: process.env.RT_TEST_DECLARED_SECRET === "declared-value",',
        '    undeclared: process.env.RT_TEST_UNDECLARED_SECRET !== undefined,',
        '  } }))',
        '})',
      ].join('\n'),
    })
    const run = await library.run('envtest', {}, context())
    assert.equal(run.ok, true)
    assert.deepEqual(run.result, { declared: true, undeclared: false })
  } finally {
    delete process.env.RT_TEST_DECLARED_SECRET
    delete process.env.RT_TEST_UNDECLARED_SECRET
    await cleanup()
  }
})

test('verify：成功记 verified + lastVerifiedAt；失败记 invalid + lastError', async () => {
  const { library, cleanup } = await makeLibrary()
  try {
    await library.save({ manifest: manifest(), script: ECHO_SCRIPT })
    const verified = await library.verify('echo', { text: 'ok' }, 'C:/ws')
    assert.equal(verified.verified, true)
    assert.equal(verified.result.args.text, 'ok')
    const good = await library.get('echo')
    assert.equal(good.manifest.status, 'verified')
    assert.ok(good.manifest.lastVerifiedAt > 0)
    assert.equal(good.manifest.lastError, undefined)

    await library.save({
      manifest: manifest({ id: 'bad' }),
      script: "process.stdin.resume(); process.exit(2)",
    })
    const failed = await library.verify('bad', {}, '')
    assert.equal(failed.verified, false)
    assert.match(failed.error ?? '', /code 2/)
    const bad = await library.get('bad')
    assert.equal(bad.manifest.status, 'invalid')
    assert.match(bad.manifest.lastError ?? '', /code 2/)
  } finally {
    await cleanup()
  }
})

test('fingerprint 随脚本内容变化；版本审批可跨实例持久化', async () => {
  const { home, library, cleanup } = await makeLibrary()
  try {
    await library.save({ manifest: manifest(), script: ECHO_SCRIPT })
    const first = await library.fingerprint('echo')
    await library.save({ manifest: manifest(), script: `${ECHO_SCRIPT}\n// changed` })
    const second = await library.fingerprint('echo')
    assert.notEqual(first, second)
    await library.save({ manifest: manifest(), script: `${ECHO_SCRIPT}\n// changed` })
    assert.equal(await library.fingerprint('echo'), second, '相同内容应得到相同指纹')

    await library.approveVersion('echo', second)
    const another = new ToolLibrary({ homeDir: home })
    assert.equal(await another.isVersionApproved('echo', second), true)
    assert.equal(await another.isVersionApproved('echo', first), false)
  } finally {
    await cleanup()
  }
})

test('工作区可用性过滤与逐专家覆盖的 allowed 由 policy 测试覆盖；此处只测 manifest 过滤', () => {
  const onlyA = normalizeToolManifest(manifest({ workspaces: ['C:/ws-a', 'name-b'] }))
  assert.equal(onlyA.ok, true)
  assert.equal(toolAvailableInWorkspace(onlyA.manifest, 'C:/ws-a'), true)
  assert.equal(toolAvailableInWorkspace(onlyA.manifest, 'C:/ws-b'), false)
  assert.equal(toolAvailableInWorkspace(onlyA.manifest, 'D:/other/name-b'), true)
  const everywhere = normalizeToolManifest(manifest())
  assert.equal(everywhere.ok, true)
  assert.equal(toolAvailableInWorkspace(everywhere.manifest, 'D:/any'), true)
})
