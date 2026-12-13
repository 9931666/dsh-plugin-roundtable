/**
 * 发言的「思考路径」拆解：把一段发言切成 推理过程 / 结论 / 下一步。
 *
 * ## 为什么需要
 *
 * 协议要求专家这样发言：
 *
 * ```
 * [当前状态] …            ← 它现在在做什么
 * 正文…                    ← 它**怎么想出来的**（这才是价值所在）
 * [核心产出] …             ← 结论（网关只抓这段，账本也只用这段）
 * [下一步建议] …           ← 它建议接下来做什么
 * ```
 *
 * 但界面上此前只显示 `[核心产出]` 的压缩版 —— 结论有了，**推理过程被整个丢掉**。
 * 用户看到的是"专家说 X"，却看不到"专家为什么这么说"。
 * 对一场会议来说，后者往往比前者更值得看：结论可以错，推理过程才让人判断它错在哪。
 *
 * ## 与账本的分工（别混）
 *
 * - **账本**只关心 `[核心产出]`：那是要裁决的东西，一条一条追去向；
 * - **思考路径**只关心正文：那是要理解的东西，不裁决、不记账。
 *
 * 两者读同一段文本，但服务于不同问题。所以这个模块**不产生任何主张**。
 *
 * ## 为什么解析在客户端
 *
 * 它纯展示用，不参与任何决策；放在客户端就少了来回传输。
 * 唯一需要穿过边界的原始信息是 `content`（快照里已有），因此不需要改协议。
 *
 * @module dsh-plugin-roundtable/client/speech
 */

/** 一段发言被拆出的三个部分。任何一段都可能为空。 */
export interface SpeechParts {
  /** `[当前状态]` 的内容（它在做什么）。 */
  status: string
  /** 正文：结论之前的推理过程。**这就是「思考路径」的主体。** */
  reasoning: string
  /** `[核心产出]` 的内容（结论）。 */
  core: string
  /** `[下一步建议]` 的内容。 */
  next: string
}

const MARKERS = ['当前状态', '核心产出', '下一步建议'] as const
type Marker = typeof MARKERS[number]

/** 一行是否是段标记的起点（允许行首空白）。 */
function markerOfLine(line: string): Marker | undefined {
  const trimmed = line.trim()
  return MARKERS.find((marker) => trimmed.startsWith(`[${marker}]`))
}

/**
 * 哪些段**只占标记所在的那一行**。
 *
 * `[当前状态]` 的语义是"我现在在做什么"——一句状态摘要。真实发言里紧接着的
 * 往往是推理正文，中间没有空行。如果把它当成"可以吃多行的段"，推理就会被
 * 整段并进 status、`reasoning` 变成空 —— 这正是"结论有了、推理看不见"的
 * 同一个毛病换了个地方复发。
 *
 * `[核心产出]` 相反，它经常挂一串 `-` 列表项，**必须**能吃多行。
 */
const SINGLE_LINE_MARKERS: ReadonlySet<Marker> = new Set<Marker>(['当前状态'])

/**
 * 把一条发言拆成四段。
 *
 * ## 规则
 *
 * - 一行若以 `[标记]` 开头，它开启一个新段；该行标记之后的文字属于这个段；
 * - `[当前状态]` **只占一行**：它之后的普通行立刻回到正文；
 * - `[核心产出]` / `[下一步建议]` 可以吃多行，直到下一个标记或空行；
 * - 不属于任何段的行，全部归入**正文**（也就是「思考路径」）。
 *
 * 最后一条是刻意的：正文用排除法得到，所以专家没按格式写时，推理也不会丢。
 */
export function parseSpeech(content: string): SpeechParts {
  const text = content ?? ''
  const lines = text.split(/\r?\n/)
  const buckets: Record<Marker, string[]> = { 当前状态: [], 核心产出: [], 下一步建议: [] }
  const reasoningLines: string[] = []
  let current: Marker | undefined

  for (const line of lines) {
    const marker = markerOfLine(line)
    if (marker !== undefined) {
      current = marker
      const inline = line.slice(line.indexOf(']') + 1).trim()
      if (inline !== '') buckets[marker].push(inline)
      // 单行段：标记行处理完就关段，后续行回到正文。
      if (SINGLE_LINE_MARKERS.has(marker)) current = undefined
      continue
    }
    if (line.trim() === '') {
      // 空行结束当前段；空行本身不进正文（避免正文开头多余空行）。
      current = undefined
      continue
    }
    if (current !== undefined) {
      buckets[current].push(line)
      continue
    }
    reasoningLines.push(line)
  }

  return {
    status: buckets['当前状态'].join('\n').trim(),
    reasoning: reasoningLines.join('\n').replace(/\n{3,}/g, '\n\n').trim(),
    core: buckets['核心产出'].join('\n').trim(),
    next: buckets['下一步建议'].join('\n').trim(),
  }
}

/**
 * 这段发言里是否**真的有可看的推理**。
 *
 * 判据刻意宽松（有正文就算），因为"有没有推理"是模型自己的选择，
 * 不该由插件替它判断长短。界面只在 true 时渲染展开按钮。
 */
export function hasReasoning(parts: SpeechParts): boolean {
  return parts.reasoning.trim().length > 0
}
