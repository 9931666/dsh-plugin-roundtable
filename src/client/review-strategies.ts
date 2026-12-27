/**
 * 针锋相对的四种任务策略。模式决定协作与权限边界；策略决定这一场的产物，
 * 二者正交。保留五个 wire 值，持久化名字不因界面文案变化而漂移。
 *
 * @module dsh-plugin-roundtable/client/review-strategies
 */
export type StrategyKey = 'find-flaws' | 'solve-independently' | 'decide' | 'deliver' | 'debate'
export type ReviewBranch = 'redteam' | StrategyKey

export interface StrategyDefinition {
  key: StrategyKey
  title: string
  purpose: string
  suitable: string
  boundary: string
  promise: string
  /** 一个具体可验收的交付形态，不是额外从未实现的自动能力。 */
  example: string
  firstStep: string
  success: string
}

export const REVIEW_BRANCHES: readonly ReviewBranch[] = ['redteam', ...['find-flaws', 'solve-independently', 'decide', 'deliver', 'debate'] as const]
export const STRATEGY_KEYS: readonly StrategyKey[] = ['find-flaws', 'solve-independently', 'decide', 'deliver', 'debate']

export function isStrategy(value: unknown): value is StrategyKey {
  return typeof value === 'string' && STRATEGY_KEYS.includes(value as StrategyKey)
}
export function isReviewBranch(value: unknown): value is ReviewBranch {
  return value === 'redteam' || isStrategy(value)
}

export function getStrategy(key: StrategyKey): StrategyDefinition {
  return STRATEGIES.find((item) => item.key === key) ?? STRATEGIES[0]!
}

export const STRATEGIES: readonly StrategyDefinition[] = [
  {
    key: 'find-flaws',
    title: '找漏洞',
    purpose: '找出方案最可能失败的地方，用证据或实验判断要不要改。',
    suitable: '准备做一个方案，但关键假设还没确认。',
    boundary: '推断和已核实要分开；尚无反例不等于方案成立，关键不确定性需要记录或留待验证。',
    promise: '让一个关键假设被检验：保留、修正或因反例放弃；拿不出证据的仍标为未核实。',
    example: '假设“并发递增够用”，用边界输入和竞态测试找到可复现的反例，再决定是否改用原子操作。',
    firstStep: '先说明方案、范围和假设，共建“漏洞账本”，再指定对立的检验与独立核查者。',
    success: '留下假设的去向与反证。没有被证实的假设明确标注，不用辩论气势代替证据。',
  },
  {
    key: 'solve-independently',
    title: '独立求解',
    purpose: '让专家各自给出答案，用证据找出最好的解法。',
    suitable: '有明确任务和验收标准，例如根因诊断、方案选型。',
    boundary: '不出示别人的答案，不投多数票。答案先锁定，再审题；复查者独立提出问题，不替原考生改分。',
    promise: '拿到有比较依据的推荐解法和未解决的分歧；用验收结果而不是多数票判断。',
    example: '三位专家各自定位一个故障，先锁定答案，再按可复现测试逐项验收，比较耗时、风险与适用范围。',
    firstStep: '先写任务、约束与验收标准，分派独立题面和答案栏；主持人不向求解者透露对方答案。',
    success: '每个入选答案有对应标准、证据和归属；只靠声势胜出或尚未验收的答案不计为胜出。',
  },
  {
    key: 'decide',
    title: '做决定',
    purpose: '帮你把要定的事说清楚，保留理由，以后也能查为什么这样定。',
    suitable: '还需要选择范围、承担风险或授权一项工作。',
    boundary: '整理不等于代做。主持人可按授权范围和证据给出建议；范围扩展、接受风险、一项需要人拍板的取舍仍由用户决定。',
    promise: '一张决策记录：选定什么、谁选的、为什么、还有什么没决定。',
    example: '把“是否支持离线使用”拆成限制、代价和选择；记录“暂不采用”的理由，以及之后满足什么条件可以复议。',
    firstStep: '列出真正需要定的取舍，区分已经拍板与主持人建议；只把确有授权的主张写为用户决定。',
    success: '决定有所有者、理由和适用前提；未定与搁置分开，不把沉默当作批准。',
  },
  {
    key: 'deliver',
    title: '修改并验收',
    purpose: '按批准的方案实际修改、检查，交接可用的结果。',
    suitable: '已经准备开工，并允许专家改动文件或系统。',
    boundary: '开工前写清改动范围、文件或系统及验收办法；正式修改仍需相应权限。未获准就只准备移交，不能宣称已完成。',
    promise: '有可检查的改动和验收结果；检查通过、未通过及未验证的情况分得清。',
    example: '修复重复提交的问题，提交改动与回归测试，由另一位专家验收；未覆盖的生产路径明确保留为未验证。',
    firstStep: '冻结具体范围与成功标准，安排修改者和验收者，移交时附文件、改动说明与可复查证据。',
    success: '没有实际改动就不写“已完成”；验收者不把自己的报告当成用户授权或生产环境的验证。',
  },
  {
    key: 'debate',
    title: '正反辩论',
    purpose: '双方按立场检验一个想法，让你看清它的成立条件和弱点。',
    suitable: '想比较观点，或通过辩论发现设计中的问题。',
    boundary: '可分配支持或反对立场，不伪造对方论点；适用条件有人说清不代表事实已验证。个人立场不是事实担保。',
    promise: '一张论证对照：双方最强理由、成立条件与反例，方便你判断。',
    example: '假设“应默认启用缓存”作一次强度检验：缓存能降低哪些延迟，失效、隐私或成本在何时抵消收益？',
    firstStep: '写清争题与角色，要求双方先复述最强对立观点，再给出论证、适用条件和可核查依据。',
    success: '即使一方听起来更有气势，也不按比分裁决真相；尚未达到证据门槛的结论说明不确定性。',
  },
]

/** 独立于界面语言的值，用于持久化恢复；不把用户原文当自由文本解析。 */
export function wireBranch(definition: StrategyDefinition | undefined): ReviewBranch {
  return definition?.key && isReviewBranch(definition.key) ? definition.key : 'redteam'
}

export function findStrategy(value: unknown): StrategyDefinition | undefined {
  return isStrategy(value) ? getStrategy(value) : undefined
}
