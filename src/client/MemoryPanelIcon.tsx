/**
 * 侧栏"记忆"入口图标；按钮、标签与选中态由侧栏自身渲染。
 * 1.3.0：换用几何折线电路大脑造型（外框硬朗对称 + 单中轴 + 内部细折线与方形节点），
 * 16×16 尺寸下轮廓与电路细节均清晰锐利，自动跟随侧栏 currentColor 配色。
 */

import type { ReactNode } from 'react'
import type { PropsRuntime } from '@deepseek-ai/dsh-client-ui-slots'
import type {} from '@deepseek-ai/dsh-client-ui-sidebar/client'

export function MemoryPanelIcon(_props: PropsRuntime<'sidebar.panellist'>): ReactNode {
  return (
    <svg
      aria-hidden
      width="16"
      height="16"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="square"
      strokeLinejoin="miter"
      strokeMiterlimit="3"
      style={{ display: 'block', margin: 'auto' }}
    >
      {/* 几何对称大脑外轮廓与单条中轴 */}
      <path d="M12 6.2 10.5 4.6 H8.3 L6.2 6.7 V7.8 L4.2 9.8 V11.7 L3.4 12.7 V15 L5.6 17.2 H6.9 L8.1 19.3 H10.5 L12 17.7" />
      <path d="M12 6.2 13.5 4.6 H15.7 L17.8 6.7 V7.8 L19.8 9.8 V11.7 L20.6 12.7 V15 L18.4 17.2 H17.1 L15.9 19.3 H13.5 L12 17.7" />
      <line x1="12" y1="6.2" x2="12" y2="17.7" />
      {/* 内部电路折线（略细一档，16px 下清爽不粘连） */}
      <path d="M4.2 11.6 6.3 11.3 8.8 8.5" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 11.4 H9.9 L7.1 14.8" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 12.5 14.1 12.2 16.3 9.7" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M12 14 H15.3 L16.9 15.6 19.8 12.7" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
      {/* 四个电路方形节点 */}
      <rect x="7.8" y="7.5" width="2.1" height="2.1" fill="currentColor" stroke="none" />
      <rect x="6.1" y="13.8" width="2.1" height="2.1" fill="currentColor" stroke="none" />
      <rect x="15.3" y="8.7" width="2.1" height="2.1" fill="currentColor" stroke="none" />
      <rect x="15.8" y="14.5" width="2.1" height="2.1" fill="currentColor" stroke="none" />
    </svg>
  )
}
