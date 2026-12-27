/**
 * RoundTable for DeepSeek Harness — host plugin entry.
 *
 * A host-plane plugin that registers the `roundtable_*` tools and one usage
 * section into the global system prompt. After installation any session can
 * run a visualized round-table meeting through natural language: the model
 * creates a meeting (it becomes the captain), adds expert nodes as durable
 * continuable subagents, wires directed edges, collects contributions through
 * the aggregation gateway, and asks the human when a decision is needed.
 * The Web GUI shows the meeting as a topology tab via the `conversation.view`
 * slot, fed by the `/plugins/dsh-plugin-roundtable/state` snapshot route.
 *
 * @module dsh-plugin-roundtable
 */

import type { Context } from '@deepseek-ai/cordis'
import z from '@deepseek-ai/schemastery'
// Declaration merge only: makes ctx.llm, ctx.subagents and ctx.systemPrompt visible.
import type {} from '@deepseek-ai/dsh-llm'
import type {} from '@deepseek-ai/dsh-subagent'
import type {} from '@deepseek-ai/dsh-system-prompt'
// Declaration merge only: makes ctx.userQuestions visible.
import type {} from '@deepseek-ai/dsh-user-questions'
// Declaration merge only: makes ctx.skills visible (R2: DSH 原生 skill 能力).
import type {} from '@deepseek-ai/dsh-skill'
import { registerRoundTableTools } from './tools.ts'
import { usageSectionText } from './prompt.ts'
import { attachNodeEvents } from './node-events.ts'
import { connectionFenceOf, MAX_RPC_BODY_BYTES, rejectWebRequest } from './web-guard.ts'
import { collectMeetingSnapshots } from './snapshot.ts'
import { registerRpc, RPC_ROUTE, type RoundTableRuntime } from './rpc.ts'
import {
  WEB_SERVER_KEYS,
  WORKSPACE_KEYS,
  webRouteHostOf,
  workspaceRegistryOf,
} from './harness-compat.ts'
import {
  createPreferenceStore,
  defaultPreferences,
  type RoundTablePreferences,
} from './preferences.ts'
import { setWorkspaceCandidates, workspaceCandidates } from './workspace-candidates.ts'
import { join } from 'node:path'
import { installModelMeter, ModelMeter } from './model-meter.ts'
import { setModelMeterBridge } from './model-meter-bridge.ts'

export const name = 'roundtable'

/**
 * REQUIRED services only — and the list is load-gating, which is why it is
 * short. cordis has no "optional inject" form (`Inject` is `string[] | Record`
 * and the record form is only intercept config), so every name listed here
 * keeps the whole plugin fiber PENDING until that service exists: no
 * `roundtable_*` tools, no `/plugins/dsh-plugin-roundtable/*` routes and no GUI
 * tab. A missing OPTIONAL capability listed here therefore presents to the user
 * as "圆桌会议整个不见了 / 无法调用界面" with no error anywhere.
 *
 * `userQuestions` and `skills` are deliberately NOT listed: both are optional
 * capabilities that the plugin reads live through `ctx.get(...)`:
 *   - skills.ts hard constraint #1 — the plugin MUST load in a profile without
 *     the skill service and degrade to an empty catalog;
 *   - tools.ts falls back to `decision: 'unavailable'` when the userQuestions
 *     service is absent (the captain then states the draft in words).
 * v0.2.36 removed both from this list; v0.2.21 had already fixed the mirrored
 * over-constraint on the browser half (`connection`).
 */
export const inject = ['tools', 'subagents', 'agents', 'systemPrompt']

/** Plugin configuration. */
export interface Config {
  /** State directory name under the captain's workspace (default `.roundtable`). */
  stateDir?: string
  /** `ctx.subagents` provider used to spawn nodes (default `spawn`). */
  memberProvider?: string
  /** Meeting size cap in nodes (default `8`). */
  maxNodes?: number
  /** Default collaboration mode (default `orchestrated`; `redteam` = 针锋相对评审). */
  defaultMode?: 'orchestrated' | 'egalitarian' | 'redteam'
  /** Node delegation depth cap (default `1`). */
  memberMaxDepth?: number
  /** Prompt-section order for the usage policy (default `116`). */
  promptSectionOrder?: number
}

export const Config: z<Config> = z.object({
  stateDir: z.string().default('.roundtable'),
  memberProvider: z.string().default('spawn'),
  maxNodes: z.natural().min(1).default(8),
  defaultMode: z.union(['orchestrated', 'egalitarian', 'redteam']).default('orchestrated'),
  memberMaxDepth: z.natural().default(1),
  promptSectionOrder: z.natural().default(116),
})

// 偏好默认值与净化规则已迁往 `preferences.ts`（`defaultPreferences()` /
// `normalizePreferences()`）。宿主 0.2.0-rc.2 的 `SettingsForms` 只投影 profile
// 配置，不再接受插件注册自己的命名空间，`PreferenceSchema` 因此失去宿主侧
// 落点；默认值也随之从"schemastery 默认 + 手写兜底"两处收敛为一处，不会再漂移。

// 主持人 usage 段已迁往 prompt.ts（纯文本模块，体积可被测试断言）。


export function apply(ctx: Context, config: Config): void {
  const resolved = {
    stateDir: config.stateDir ?? '.roundtable',
    memberProvider: config.memberProvider ?? 'spawn',
    maxNodes: config.maxNodes ?? 8,
    defaultMode: config.defaultMode ?? 'orchestrated',
    memberMaxDepth: config.memberMaxDepth ?? 1,
  }

  // Usage policy into the global system prompt. The text lives in prompt.ts so
  // that test/prompt-budget.test.mjs can assert its size.
  ctx.systemPrompt.section({
    name: 'roundtable:usage',
    order: config.promptSectionOrder ?? 116,
    text: usageSectionText(),
  })

  // 偏好存储（模式默认值、预算默认值、专家回答上限）。插件 Config 是组合基准，
  // 用户偏好赢。偏好由客户端设置页经 RPC 读写，也被各工具的默认值消费；在工具
  // 注册之前创建，这样它们的惰性闭包能读到实时值。
  //
  // 0.2.0-rc.2 起偏好不再寄存在宿主的 settings 命名空间：该服务被重构成
  // `SettingsForms`（只把 profile 配置投影成表单），插件没有"注册自己的命名
  // 空间"这个动作了。改为 preferences.ts 的自持久化 JSON —— 顺带的好处是这条
  // 路径没有任何可选能力可缺，设置页不会再因宿主服务缺席而退化。
  const runtime: RoundTableRuntime = {
    prefs: createPreferenceStore({
      base: defaultPreferences(resolved.defaultMode),
      log: (message, error) => {
        if (error === undefined) ctx.logger.warn(message)
        else ctx.logger.warn(message, error)
      },
    }),
    stateDir: resolved.stateDir,
  }
  const modelMeter = new ModelMeter(join(process.cwd(), resolved.stateDir, 'roundtable-model-meter.jsonl'))
  const llm = ctx.get('llm') as Parameters<typeof installModelMeter>[0] | undefined
  if (llm !== undefined && typeof ctx.on === 'function' && typeof llm.stream === 'function') {
    ctx.effect(() => installModelMeter(llm, (event, listener) => ctx.on(event as never, listener as never), modelMeter), 'roundtable: model usage meter')
  }
  ctx.effect(() => setModelMeterBridge(modelMeter), 'roundtable: model usage routing')

  // 偏好里的 defaultMode 就是"设置页那一层"：用户一改，后续新建会议立即采用。
  const applyDefaultMode = (preference: RoundTablePreferences): void => {
    if (
      preference.defaultMode === 'orchestrated'
      || preference.defaultMode === 'egalitarian'
      || preference.defaultMode === 'redteam'
    ) {
      resolved.defaultMode = preference.defaultMode
    }
  }
  runtime.prefs.watch(applyDefaultMode)
  // 读盘是异步的：首次加载完成后补同步一次 —— 用户上次选定的模式不该等到他
  // 再动一次设置才生效。
  void runtime.prefs.ready().then(() => {
    applyDefaultMode(runtime.prefs.get())
  }).catch(() => {
    // ready() 内部已把读失败降级为默认值，这里无事可做。
  })

  registerRoundTableTools(ctx, {
    stateDir: resolved.stateDir,
    memberProvider: resolved.memberProvider,
    maxNodes: resolved.maxNodes,
    defaultMode: resolved.defaultMode,
    memberMaxDepth: resolved.memberMaxDepth,
    // 观点拆分 LLM 路由：默认 deepseek-official/deepseek-v4-flash（实测可用），
    // 后续可配置化；不可用时 collect 自动整条兜底（三道防线②）。
    reviewSplit: {
      provider: 'deepseek-official',
      model: 'deepseek-v4-flash',
      maxOpinions: 3,
    },
    // Read live every spawn so a settings change applies to newly added
    // experts without a restart.
    getExpertLimits: () => {
      const prefs = runtime.prefs.get()
      return {
        maxTokens: prefs.expertMaxTokens ?? 0,
        maxOpinions: prefs.expertMaxOpinions ?? 0,
      }
    },
    // R2.2/D5：skill 传递方式的默认值，读设置页（实时）。
    getSkillDelivery: () => (runtime.prefs.get()).skillDelivery ?? 'relay',
    getDefaultStrategy: () => runtime.prefs.get().defaultStrategy ?? 'find-flaws',
    // R1 第 3 条：卡片默认值的设置页那一层。
    getPlannedDefaults: () => {
      const prefs = runtime.prefs.get()
      return {
        mode: prefs.defaultMode,
        maxRounds: prefs.maxRounds,
        maxTokens: prefs.maxTokens,
        skillDelivery: prefs.skillDelivery ?? 'relay',
      }
    },
  })
  // 第 1 批：接入宿主子代理生命周期 —— 专家产出自动落盘（即使它没调
  // roundtable_speak 或中途中断），失败原因写进 node.lastError。
  attachNodeEvents(ctx)
  // 偏好的注册点已随宿主 settings 服务重构而移除：0.2.0-rc.2 的
  // `SettingsForms` 只投影 profile 配置，插件不再能注册自己的命名空间。
  // 偏好的创建与订阅见上方 runtime 构造处（preferences.ts 自持久化）。

  // Browser RPC (preferences, edge edits, KB path, review 表态 …). The same
  // dispatch body is mounted on the plugin's own web route below.
  const dispatchRpc = registerRpc(ctx, runtime)

  // Web surface: the snapshot route AND the RPC route (browser settings page +
  // topology tab edits). Both ride the plugin's own `webServer` registration —
  // the transport that is reliably reachable — instead of depending on the
  // host's generic connection channel. Headless profiles may not mount the web
  // server: register lazily on service availability.
  // 注册标记 + 对应的 disposer。
  //
  // 早先只有两个布尔（`webRegistered` / `rpcRouteRegistered`），置真后**永不复位**。
  // 而 `internal/service` 监听器在宿主服务重新挂载时会再调 `registerWebSurface`：
  // 那时布尔已是 true，直接 return —— **新 webServer 上根本没有我们的路由**，
  // 界面却一直转圈，且没有任何日志（M10）。所以这里把 disposer 也存下来：
  // 服务被替换时先撤销旧注册，再往新服务上重新注册。
  let webDisposer: (() => void) | undefined
  let rpcDisposer: (() => void) | undefined
  const registerWebSurface = (): void => {
    // 服务解析统一走 harness-compat：候选键探测 + 探测结果留痕（诊断用），
    // 且**绝不成为加载门禁** —— 取不到就静默降级，插件其余部分照常工作。
    const webServer = webRouteHostOf(ctx)
    if (webServer === undefined) return
    // 第 2 批（P5）：宿主 webserver 不会自动施加 Host/Origin + 浏览器认证栅栏，
    // 必须由路由自己调 `connection.requestRejection`。取不到该服务时放行（最小
    // profile 不能因此瘫痪），但只要能取到就一定要用。
    const fence = connectionFenceOf(ctx.get('connection'))

    // RPC route: needs only the web server, so it mounts on its own.
    if (rpcDisposer === undefined) {
      let dispose: unknown
      ctx.effect(() => {
        dispose = webServer.register({
          kind: 'exact',
          path: RPC_ROUTE,
          handler: async (req, res) => {
            const send = (status: number, body: unknown): void => {
              res.writeHead(status, {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store',
              })
              res.end(JSON.stringify(body))
            }
          const rejection = rejectWebRequest(fence, req.headers)
          if (rejection !== undefined) {
            send(rejection, { ok: false, error: { code: 'forbidden', message: 'connection trust check failed' } })
            return
          }
          if ((req.method ?? 'GET').toUpperCase() !== 'POST') {
            send(405, { ok: false, error: { code: 'internal', message: 'this route accepts POST only' } })
            return
          }
          let body: unknown
          try {
            const chunks: Buffer[] = []
            let size = 0
            for await (const chunk of req) {
              size += (chunk as Buffer).length
              // 第 2 批：无上限的请求体等于让任何本机页面把整包塞进内存。
              if (size > MAX_RPC_BODY_BYTES) {
                send(413, { ok: false, error: { code: 'internal', message: 'request body too large' } })
                return
              }
              chunks.push(chunk as Buffer)
            }
            body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown
          } catch {
            send(400, { ok: false, error: { code: 'internal', message: 'body must be JSON' } })
            return
          }
          const message = body as { endpoint?: unknown; payload?: unknown } | null
          if (message === null || typeof message !== 'object' || typeof message.endpoint !== 'string') {
            send(400, { ok: false, error: { code: 'internal', message: 'body must be { endpoint, payload? }' } })
            return
          }
          // dispatch 自身绝不抛错（见 rpc.ts）。
          send(200, await dispatchRpc(message.endpoint, message.payload))
        },
        })
        rpcDisposer = typeof dispose === 'function' ? dispose as () => void : () => {}
        // `ctx.effect` 的返回值必须是一个合法的清理器；宿主没给 disposer 时
        // 交一个空函数（无害），不要把 undefined 传出去。
        return rpcDisposer
      }, 'roundtable: rpc route')
    }

    // 快照路由：需要 workspace 注册表，缺它就先不挂（服务后到时由
    // `internal/service` 监听器再调本函数）。
    if (webDisposer === undefined) {
      const workspaceRegistry = workspaceRegistryOf(ctx)
      if (workspaceRegistry === undefined) return
      const refreshCandidates = (): void => {
        setWorkspaceCandidates(workspaceRegistry.list().map((workspace) => ({
          title: workspace.title,
          path: workspace.path,
        })))
      }
      refreshCandidates()
      let disposeWeb: unknown
      ctx.effect(() => {
        disposeWeb = webServer.register({
          kind: 'exact',
          path: '/plugins/dsh-plugin-roundtable/state',
          handler: async (req, res) => {
            // 第 2 批（P5）：这条 GET 会吐出所有会议的摘要、评审方案与发言。
            const rejection = rejectWebRequest(fence, req.headers)
            if (rejection !== undefined) {
              res.writeHead(rejection, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
              res.end(JSON.stringify({ meetings: [] }))
              return
            }
            const url = new URL(req.url ?? '/', 'http://x')
            const roots = workspaceCandidates().map((workspace) => ({
              workspace: workspace.title,
              stateRoot: join(workspace.path, resolved.stateDir),
            }))
            const sessionFilter = url.searchParams.get('session') ?? undefined
            const snapshots = await collectMeetingSnapshots(ctx, roots, sessionFilter)
            res.writeHead(200, {
              'content-type': 'application/json; charset=utf-8',
              'cache-control': 'no-store',
            })
            res.end(JSON.stringify({ meetings: snapshots }))
          },
        })
        webDisposer = typeof disposeWeb === 'function' ? disposeWeb as () => void : () => {}
        return webDisposer
      }, 'roundtable: snapshot route')
    }
  }
  registerWebSurface()
  ctx.on('internal/service', (serviceName) => {
    if (WEB_SERVER_KEYS.includes(serviceName as (typeof WEB_SERVER_KEYS)[number])
      || WORKSPACE_KEYS.includes(serviceName as (typeof WORKSPACE_KEYS)[number])) {
      // 服务重新挂载时，旧路由挂在一个已经消失的 webServer 上：先撤销再重挂，
      // 否则布尔锁会让"重注册"变成空操作，界面永久转圈（M10）。
      webDisposer?.()
      webDisposer = undefined
      rpcDisposer?.()
      rpcDisposer = undefined
      registerWebSurface()
    }
  })
}
