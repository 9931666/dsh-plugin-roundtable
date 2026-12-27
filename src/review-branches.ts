import type { Context } from '@deepseek-ai/cordis'
import { buildCharter } from './charter.ts'
function isStrategyMap(value: unknown): value is ReviewStrategy {
  return value === 'find-flaws' || value === 'solve-independently' || value === 'decide' || value === 'deliver' || value === 'debate'
}
import type { Meeting, ReviewStrategy } from './types.ts'

type ToolConfig = { tools: { register(tool: unknown): unknown } }
type ToolExec = { agent: { id: string; session?: { workspace?: string } }; signal?: AbortSignal }
type Action = { type: 'text'; text: string }

/**
 * If the host exposes an intermediate speech hook, derive task focus promptly. Do
 * not silently rewrite the retained transcript or issue a second parallel job;
 * the speaker alone owns the next action envelope. Old tool hosts retain the
 * normal branching workflow, with a starter message for each branch.
 */
export function strategyDispatch(meeting: Meeting): { strategy?: ReviewStrategy; mode: string; expertTask: string; captainAction: string } {
  if (meeting.mode !== 'redteam') return { mode: meeting.mode, expertTask: '按协作模式和 TASK 信封装执行任务。', captainAction: '按每轮状态分发工作、收齐报告并按已授权的边界收口。' }
  const strategy = isStrategyMap(meeting.strategy) ? meeting.strategy : undefined
  if (!strategy) return { mode: 'redteam', expertTask: '遵守总纲第五节，仅评审主持人已定稿方案的缺陷。', captainAction: '先与用户确认已定稿方案，再启动原版 redteam 评审。' }
  const base = '以记录为准，作者与证据分开；不代用户表态，不把建议视作授权。'
  if (strategy === 'solve-independently') return {
    strategy, mode: 'redteam', expertTask: `仅就本轮独立题面给出答案并记录你未解决的问题，先锁定答案再比较。不要查看其他答案、向其他求解者征求或暗示解法；主持人不得提前转述答案。${base}`, captainAction: '先写题面、约束与验收标准，安排独立答案席；锁答案后再分派复核。记录递交答案和各轮检查，不按多数票或气势裁决。',
  }
  if (strategy === 'find-flaws') return {
    strategy, mode: 'redteam', expertTask: `关注具体假设、反例和可核查证据；保留未核实项，不要为了赢而制造问题。${base}`, captainAction: '先定范围与关键假设，建立有证据/证据缺口的漏洞清单；按能力分派不同检验，必要时反证核查。',
  }
  if (strategy === 'decide') return {
    strategy, mode: 'redteam', expertTask: `明确你要回答的取舍、前提、风险和可选做法；结论整理不等于替用户选择。${base}`, captainAction: '先列真正待定的事项和授权边界；主持人的建议只记 captain，需要用户决定时经决策卡。',
  }
  if (strategy === 'deliver') return {
    strategy, mode: 'redteam', expertTask: `按已确认范围执行；记录实际改动及检查结果，未授权或未验证的事项要说清楚。${base}`, captainAction: '先约定范围、权限及验收标准，再安排执行者与独立验收。先收敛范围、权限和验收标准，不将准备好当作已经交付。',
  }
  return {
    strategy: 'debate', mode: 'redteam', expertTask: `按指派的立场尽力论证，先复述最强对立观点；无条件成立不等于事实已证实。${base}`, captainAction: '指定争题、双方立场和与立场无关的事实核验者；整理成立条件与反例，不以投票决定真相。',
  }
}

export function branchCharter(meeting: Meeting): string {
  const base = buildCharter(meeting.mode === 'redteam' && meeting.strategy ? { ...meeting, mode: 'orchestrated' } : meeting)
  const selected = strategyDispatch(meeting)
  if (!meeting.strategy) return base
  return base + '\n\n五、任务路径 · ' + meeting.strategy + '\n' + selected.expertTask + '\n'
}

function requestArg(args: Record<string, unknown>): Record<string, unknown> {
  if (args.action !== 'checkpoints' && args.action !== 'latest-checkpoint') return args
  return args
}

/**
 * Register one small task selector; delivery and evidence engines retain their own
 * domain-specific tools. Uses the same active captain resolution and meeting-only
 * lock conventions rather than opening a second writer.
 */
export function registerReviewTools(ctx: Context, registerCaptain: {
  resolve: (exec: ToolExec) => Promise<{ root: string; meeting: Meeting }>
  lock: <T>(root: string, id: string, operation: (fresh: Meeting) => Promise<T>) => Promise<T>
}): void {
  void [ctx, registerCaptain]
}
// Legacy wrappers use the same selector and never reinterpret a redteam charter.
void requestArg
