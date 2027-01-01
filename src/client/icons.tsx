/**
 * 内联 SVG 图标（零依赖、零资源、随主题变色）。
 *
 * 与针锋 `icons.tsx` 同一套几何规格（16×16、1.4px 描边、currentColor），但按圆桌
 * 自己的设置页需要收窄到六个图标 —— 两个插件各自独立打包，不跨包共享源码。
 *
 * @module dsh-plugin-roundtable/client/icons
 */

import type * as React from 'react'

/** 圆桌设置页用到的图标名。新增图标必须同时加进 {@link SHAPES}。 */
export type IconName = 'panel' | 'panelLeft' | 'skill' | 'role' | 'squad' | 'gauge' | 'message' | 'entry' | 'roundtable' | 'refresh' | 'folder' | 'trash' | 'setup'

const SHAPES: Record<IconName, React.JSX.Element> = {
  // 右栏面板：带分隔的窗口。
  panel: (
    <>
      <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="2" />
      <path d="M6.2 3.2v9.6" />
    </>
  ),
  // 收起左侧栏：与 DSH 侧栏开关同语言的分栏方框（左栏内收，右栏保留）。
  panelLeft: (
    <>
      <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="2" />
      <path d="M6.2 3.2v9.6" />
      <path d="M4.3 6.4v3.2" />
    </>
  ),
  // skill：闪电。
  skill: <path d="M9.2 2 4.6 8.8h3L6.8 14l4.6-6.8h-3L9.2 2Z" />,
  // 角色预设：证件卡。
  role: (
    <>
      <rect x="2.2" y="3.2" width="11.6" height="9.6" rx="2" />
      <circle cx="6" cy="7.2" r="1.4" />
      <path d="M8.6 6.4h3.2M8.6 8.4h2.4" />
    </>
  ),
  // 阵容预设：两人。
  squad: (
    <>
      <circle cx="6" cy="6" r="2" />
      <path d="M2.6 13c.3-2.1 1.7-3.2 3.4-3.2s3.1 1.1 3.4 3.2" />
      <circle cx="11.4" cy="6.6" r="1.5" />
      <path d="M11.4 9.4c1.5 0 2.5 1 2.8 2.6" />
    </>
  ),
  // 预算 / 限额：半圆仪表 + 指针。
  gauge: (
    <>
      <path d="M2.2 11.5a5.8 5.8 0 1 1 11.6 0" />
      <path d="M8 11.5 10.8 6.5" />
      <circle cx="8" cy="11.5" r="0.9" />
    </>
  ),
  // 用户反馈：对话气泡。
  message: (
    <path d="M3 3.4h10a1.6 1.6 0 0 1 1.6 1.6v5.2A1.6 1.6 0 0 1 13 11.8H8.4L5 14v-2.2H3A1.6 1.6 0 0 1 1.4 10.2V5A1.6 1.6 0 0 1 3 3.4Z" />
  ),
  // 入口开关：一个向右进入的箭头 + 右侧目标框。
  entry: (
    <>
      <path d="M9.4 3.2h2.9a1.2 1.2 0 0 1 1.2 1.2v7.2a1.2 1.2 0 0 1-1.2 1.2H9.4" />
      <path d="M2.2 8h7" />
      <path d="M7 5.6 9.4 8 7 10.4" />
    </>
  ),
  // 侧边栏主导航图标：圆桌 + 三位与会者（中心圆、外圈小圆与连线）。
  roundtable: (
    <>
      <circle cx="8" cy="8" r="2.1" />
      <circle cx="8" cy="2.6" r="1.3" />
      <circle cx="3.3" cy="11.7" r="1.3" />
      <circle cx="12.7" cy="11.7" r="1.3" />
      <path d="M8 5.9V3.9" />
      <path d="M6.2 9.2 4.3 10.9" />
      <path d="M9.8 9.2l1.9 1.7" />
    </>
  ),
  // 工作区筛选：文件夹。
  folder: (
    <path d="M2.2 4.4a1.3 1.3 0 0 1 1.3-1.3h2.7l1.4 1.5h5.9a1.3 1.3 0 0 1 1.3 1.3v5.7a1.3 1.3 0 0 1-1.3 1.3H3.5a1.3 1.3 0 0 1-1.3-1.3Z" />
  ),
  // 刷新：两条首尾相接的弧线。
  refresh: (
    <>
      <path d="M13.2 6.4A5.5 5.5 0 0 0 3.4 5.4L2.4 6.8" />
      <path d="M2.4 3.8v3h3" />
      <path d="M2.8 9.6a5.5 5.5 0 0 0 9.8 1l1-1.4" />
      <path d="M13.6 12.2v-3h-3" />
    </>
  ),
  // 删除：带盖的垃圾桶。
  trash: (
    <>
      <path d="M2.8 4.4h10.4M6.2 4.4V3.1h3.6v1.3" />
      <path d="M4.1 4.4 4.7 12a1.3 1.3 0 0 0 1.3 1.2h4a1.3 1.3 0 0 0 1.3-1.2l.6-7.6" />
      <path d="M6.7 6.9v3.7M9.3 6.9v3.7" />
    </>
  ),
  // 会议设置入口：三条滑杆。
  setup: (
    <>
      <path d="M2.4 4.2h11.2M2.4 8h11.2M2.4 11.8h11.2" />
      <circle cx="5.6" cy="4.2" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="10.2" cy="8" r="1.2" fill="currentColor" stroke="none" />
      <circle cx="6.8" cy="11.8" r="1.2" fill="currentColor" stroke="none" />
    </>
  ),
}

/** 渲染一个 16×16 线性图标，颜色跟随 `currentColor`。 */
export function InlineIcon({ name, size = 14 }: { name: IconName; size?: number }): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {SHAPES[name]}
    </svg>
  )
}

/**
 * 侧边栏主导航入口的图标组件。
 *
 * 宿主 `sidebar.panellist` 的 owner share 是 `{ size, active }`：宽栏传 16、
 * 窄栏（56px 轨道）传 18，所以这里跟随 owner.size（缺省 16），不能写死 ——
 * 写死会在折叠态里明显偏小。颜色走 currentColor，随主题与选中态变化。
 *
 * 图形：六个实心圆球均匀围成一圈（圆桌的六个席位）。圆心位于半径 5 的
 * 正六边形上，球半径 1.9，相邻球心距 5，间距一致；16×16 网格与宿主图标对齐。
 */
export function RoundTableSidebarIcon(owner: { size?: number } = {}): React.JSX.Element {
  const size = typeof owner.size === 'number' && owner.size > 0 ? owner.size : 16
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="8" cy="3" r="1.9" />
      <circle cx="12.33" cy="5.5" r="1.9" />
      <circle cx="12.33" cy="10.5" r="1.9" />
      <circle cx="8" cy="13" r="1.9" />
      <circle cx="3.67" cy="10.5" r="1.9" />
      <circle cx="3.67" cy="5.5" r="1.9" />
    </svg>
  )
}
