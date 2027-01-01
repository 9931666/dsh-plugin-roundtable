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
// Declaration merge only: makes ctx.tools.guard visible for the M2 tool guard.
import type {} from '@deepseek-ai/dsh-tools'
import { registerRoundTableTools } from './tools.ts'
import { usageSectionText } from './prompt.ts'
import { attachNodeEvents } from './node-events.ts'
import { isAdmittedPeer, MAX_RPC_BODY_BYTES, ROUTE_AUTH } from './web-guard.ts'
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
  meetingAdvancedFromPreferences,
  type RoundTablePreferences,
} from './preferences.ts'
import { setWorkspaceCandidates, workspaceCandidates } from './workspace-candidates.ts'
import { join } from 'node:path'
import { createPlanSession } from './plan-session.ts'
import { createToolLibrary } from './tool-library.ts'
import { ToolPolicyRegistry, createToolGuard } from './tool-policy.ts'
import { createPromptAssetService } from './prompt-assets.ts'
import { listMeetings, readMeeting } from './state.ts'
import { renderRoutingPreferencesPrompt } from './routing-preferences.ts'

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
  // rc.21 M1：待确认草案服务。工具调用与浏览器 RPC 共享同一个实例；
  // 卸载时让仍在等待的工具调用立刻结束，不留下悬挂 Promise/定时器。
  const plans = createPlanSession()
  ctx.effect(() => () => plans.dispose(), 'roundtable: plan session cleanup')
  const toolLibrary = createToolLibrary()
  const promptAssets = createPromptAssetService()
  const toolPolicy = new ToolPolicyRegistry()
  ctx.effect(() => ctx.tools.guard(createToolGuard(toolPolicy)), 'roundtable: tool guard')

  // M2：把活跃会议的工具选择写成同步策略（guard 用），并给主持人注册一个
  // 动态提示段（只在该主持人有可用工具时返回文本）。扫描/读盘都在锁外。
  let policyRefresh: Promise<void> | undefined
  const refreshToolPolicies = async (): Promise<void> => {
    if (policyRefresh !== undefined) return policyRefresh
    policyRefresh = (async () => {
      try {
        const manifests = await toolLibrary.listManifests()
        for (const workspaceInfo of workspaceCandidates()) {
          const stateRoot = join(workspaceInfo.path, resolved.stateDir)
          let meetingIds: string[] = []
          try {
            meetingIds = await listMeetings(stateRoot)
          } catch {
            continue
          }
          for (const meetingId of meetingIds) {
            const meeting = await readMeeting(stateRoot, meetingId)
            if (meeting === undefined) continue
            if (meeting.status === 'ended' || meeting.status === 'archived') {
              toolPolicy.remove(meeting.id, workspaceInfo.path)
            } else {
              toolPolicy.update(meeting, workspaceInfo.path, manifests)
            }
          }
        }
      } catch (error: unknown) {
        ctx.logger.warn(`roundtable: tool policy refresh failed: ${error instanceof Error ? error.message : String(error)}`)
      } finally {
        policyRefresh = undefined
      }
    })()
    return policyRefresh
  }
  ctx.systemPrompt.section({
    name: 'roundtable:tools',
    order: (config.promptSectionOrder ?? 116) + 1,
    text: (context) => {
      const sessionId = context.session?.id
      return sessionId === undefined ? '' : toolPolicy.promptFor(String(sessionId))
    },
  })
  const runtime: RoundTableRuntime = {
    prefs: createPreferenceStore({
      base: defaultPreferences(resolved.defaultMode),
      log: (message, error) => {
        if (error === undefined) ctx.logger.warn(message)
        else ctx.logger.warn(message, error)
      },
    }),
    stateDir: resolved.stateDir,
    plans,
    toolLibrary,
    promptAssets,
    toolPolicy,
    refreshToolPolicies,
  }

  // M5：路由偏好只在本场高级开关开启时注入主持人提示；规则列表实时读取偏好，
  // 因此会议中改设置页即可生效。关闭时返回空串（零 token）。专家看不到这一段。
  ctx.systemPrompt.section({
    name: 'roundtable:routing',
    order: (config.promptSectionOrder ?? 116) + 2,
    text: (context) => {
      const sessionId = context.session?.id
      if (sessionId === undefined) return ''
      if (!toolPolicy.routingEnabledFor(String(sessionId))) return ''
      return renderRoutingPreferencesPrompt(runtime.prefs.get().routingPreferences)
    },
  })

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
    plans,
    toolLibrary,
    promptAssets,
    toolPolicy,
    refreshToolPolicies,
    getAdvancedDefaults: () => meetingAdvancedFromPreferences(runtime.prefs.get()),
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
    // 0.4.0-rc.2：路由鉴权交给宿主 WebServer + Connection ——
    // `auth: 'required'` 触发 `webserver/authorize`（Host/Origin 检查 +
    // 浏览器 Cookie 凭据验证），handler 收到认证后的 `peer`。旧的
    // `connection.requestRejection()` 已被移除，插件不再手工做栅栏；
    // handler 仍会用 `isAdmittedPeer(peer)` 做防御性检查，绝不 fail-open。

    // RPC route: needs only the web server, so it mounts on its own.
    if (rpcDisposer === undefined) {
      let dispose: unknown
      ctx.effect(() => {
        dispose = webServer.register({
          kind: 'exact',
          path: RPC_ROUTE,
          auth: ROUTE_AUTH,
          handler: async (req, res, peer) => {
            const send = (status: number, body: unknown): void => {
              res.writeHead(status, {
                'content-type': 'application/json; charset=utf-8',
                'cache-control': 'no-store',
              })
              res.end(JSON.stringify(body))
            }
          if (!isAdmittedPeer(peer)) {
            send(401, { ok: false, error: { code: 'forbidden', message: 'authentication required' } })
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
          auth: ROUTE_AUTH,
          handler: async (req, res, peer) => {
            // 这条 GET 会吐出所有会议的摘要、评审方案与发言：鉴权由宿主的
            // `auth: 'required'` 保证，这里再防御性确认已认证 peer 存在。
            if (!isAdmittedPeer(peer)) {
              res.writeHead(401, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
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
  void refreshToolPolicies()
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
      void refreshToolPolicies()
    }
  })
}
