import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { STRATEGIES, getStrategy, type StrategyKey } from './review-strategies.ts'
import styles from './ReviewStrategyPicker.module.css'

/** 父级关闭时用 unmount 重置，避免焦点留在隐藏元素上。 */
export function branchName(key: string): string {
  return key === 'redteam' ? '原版方案评审' : getStrategy(key as StrategyKey).title
}

export function StrategyHint({ topic, label = '说明这个选项的含义、适用场景和限制' }: { topic: StrategyKey | 'redteam' | 'default'; label?: string }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const timer = useRef<number | undefined>(undefined)
  const clear = () => { if (timer.current !== undefined) window.clearTimeout(timer.current); timer.current = undefined }
  useEffect(() => clear, [])
  const reveal = () => { clear(); setOpen(true) }
  const wait = () => { clear(); timer.current = window.setTimeout(() => setOpen(false), 180) }
  const definition = topic === 'default' ? undefined : topic === 'redteam' ? undefined : getStrategy(topic)
  return <span className={styles.hintWrap} onMouseEnter={reveal} onMouseLeave={wait}>
    <button type="button" className={styles.hint} aria-label={`${label}${definition ? `：${definition.title}` : ''}`} aria-expanded={open}
      aria-controls={open ? id : undefined} onClick={() => setOpen((value) => !value)} onFocus={reveal}
      onBlur={(event) => setOpen(event.currentTarget.parentElement?.contains(event.relatedTarget as Node | null) ?? false)}><span aria-hidden="true">?</span></button>
    {open ? <span id={id} role="tooltip" className={styles.tooltip} onMouseEnter={reveal} onMouseLeave={wait}>
      {definition ? <>
        <strong>{definition.title}</strong>
        <span>{definition.purpose}</span>
        <span><b>结果：</b>{definition.promise}</span>
        <span><b>边界：</b>{definition.boundary}</span>
      </> : topic === 'redteam' ? <>
        <strong>原版方案评审</strong>
        <span>已有定案？请专家只找缺陷，你再认定哪些要修，复审时核对已认定的缺陷。</span>
        <span><b>边界：</b>意见需由你认定；“支持”用于标记问题，不会自动修改方案。想独立求解或有授权地修改，请选上面的分支。</span>
      </> : <>
        <strong>模式与具体做法是两回事</strong>
        <span>「主持人统筹」由主持人转达工作；「多模型平等」允许专家直接沟通；「针锋相对」按你要的结果选具体做法。</span>
      </>}
    </span> : null}
  </span>
}

/** 场景卡片、单选语义、Esc/方向键可由 roving tabindex 逐步导航。 */
export function ReviewStrategyPicker({ value, onSelect, onCancel }: {
  value: string
  onSelect: (key: StrategyKey | 'redteam') => void
  onCancel: () => void
}) {
  const titleId = useId()
  const all = [
    { key: 'redteam' as const, title: '原版方案评审', purpose: '只找缺陷并逐条审阅，保留原有认定与复审流程。', example: '已有定案，找专家挑毛病后由你决定哪些要改。', boundary: '不改方案；复审核对旧问题。' },
    ...STRATEGIES.map(({ key, title, purpose, example, boundary }) => ({ key, title, purpose, example, boundary })),
  ]
  const selected = all.find((item) => item.key === value)
  return <section className={styles.picker} aria-labelledby={titleId}>
    <div className={styles.heading}><div><h3 id={titleId}>这次想拿回什么？</h3><p>选一种做法。它会改变专家的任务和交付，而不只是换个名称。</p></div>
      <button type="button" className={styles.close} onClick={onCancel} aria-label="关闭分支选择">取消</button></div>
    <div className={styles.grid} role="radiogroup" aria-labelledby={titleId} onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
      const keys = all.map((item) => item.key); let index = keys.indexOf(value as StrategyKey); if (index < 0) index = 0
      if (event.key === 'Escape') { event.preventDefault(); onCancel(); return }
      if (!['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
      event.preventDefault()
      if (event.key === 'Home') index = 0
      else if (event.key === 'End') index = keys.length - 1
      else index = (index + (['ArrowRight', 'ArrowDown'].includes(event.key) ? 1 : -1) + keys.length) % keys.length
      onSelect(keys[index]!); event.currentTarget.querySelector<HTMLButtonElement>(`[data-strategy="${keys[index]}"]`)?.focus()
    }}>
      {all.map((item) => <button type="button" key={item.key} role="radio" aria-checked={value === item.key}
        data-strategy={item.key} className={styles.card} tabIndex={value === item.key ? 0 : -1}
        aria-label={`${item.title}。${item.purpose}`} onClick={() => onSelect(item.key as StrategyKey | 'redteam')}>
        <span className={styles.cardTitle}><i aria-hidden="true">{value === item.key ? '●' : '○'}</i>{item.title}</span>
        <span className={styles.cardPurpose}>{item.purpose}</span>
      </button>)}
    </div>
    {selected ? <div className={styles.detail} aria-live="polite">
      <strong>{selected.title}</strong><p>{selected.example}</p><p className={styles.limit}>{selected.boundary}</p>
    </div> : null}
  </section>
}
